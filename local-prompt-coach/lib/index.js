import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { analyzeDraft, habitSatisfied } from './analysis.js'
import { HABIT_IDS, HABIT_BY_ID } from './habits.js'
import {
  chooseIssue,
  effectiveFocus,
  loadState,
  rollWeek,
  saveState,
} from './state.js'
import { coachData, coachView, settingsView } from './presentation.js'

export const name = 'local-prompt-coach'

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const settingsPath = process.env.DSH_GO_PROMPT_COACH_SETTINGS
  || path.join(packageDir, 'settings.json')

// 只在内存里放本次点按的草稿与反馈；重启后从「没有草稿」开始，不把未采纳的草稿写盘。
const sessions = new Map()
let lastKey = null

function keyOf(scope) {
  return scope?.sessionId || '__global__'
}

function runtimeFor(key) {
  let runtime = sessions.get(key)
  if (runtime === undefined) {
    runtime = { pending: null }
    sessions.set(key, runtime)
  }
  return runtime
}

function findPending(scope) {
  const directKey = keyOf(scope)
  const direct = sessions.get(directKey)?.pending
  if (direct) return { key: directKey, pending: direct }
  if (!scope?.sessionId) {
    const last = lastKey ? sessions.get(lastKey)?.pending : undefined
    if (last) return { key: lastKey, pending: last }
    const global = sessions.get('__global__')?.pending
    if (global) return { key: '__global__', pending: global }
  } else {
    const global = sessions.get('__global__')?.pending
    if (global) return { key: '__global__', pending: global }
  }
  return { key: directKey, pending: null }
}

function langOf(locale) {
  return String(locale ?? '').toLowerCase().startsWith('en') ? 'en' : 'zh'
}

function trySave(state) {
  try {
    saveState(settingsPath, state)
    return true
  } catch (error) {
    console.warn(`[${name}] could not save settings: ${error?.message ?? error}`)
    return false
  }
}

function offerEffects(lang, saved) {
  const effects = [
    { type: 'refresh', id: 'coach-panel' },
    { type: 'open', page: 'panel:coach-panel' },
  ]
  if (!saved) {
    effects.push({
      type: 'toast',
      text: lang === 'en' ? 'Local progress was not saved' : '本地记录没有保存上',
    })
  }
  return effects
}

export function apply(ctx) {
  ctx.inject(['dshGo'], (ctx) => {
    ctx.dshGo.on('coach', (scope, event) => {
      const lang = langOf(event?.locale)
      const rawDraft = typeof scope.draft === 'string' ? scope.draft : ''
      const draft = rawDraft.trim()
      if (draft === '') {
        return { toast: lang === 'en' ? 'Write a draft first' : '先在输入框写点内容' }
      }

      const now = Date.now()
      const state = loadState(settingsPath, now)
      rollWeek(state, now)
      const analysis = analyzeDraft(draft)
      const focus = effectiveFocus(state, now)
      if (habitSatisfied(analysis, focus)) state.weekly.saved += 1

      const issue = chooseIssue(analysis, state, now)
      const key = keyOf(scope)
      const runtime = runtimeFor(key)
      if (issue) {
        state.habits[issue.id].triggered += 1
        runtime.pending = {
          draft: rawDraft,
          habit: issue.id,
          reason: issue.reason,
          suggestion: issue.suggestion,
          insertText: issue.insertText,
          status: 'offered',
          offeredAt: now,
        }
      } else {
        runtime.pending = {
          draft: rawDraft,
          habit: null,
          reason: null,
          suggestion: null,
          insertText: null,
          status: 'none',
          offeredAt: now,
        }
      }
      lastKey = key
      return offerEffects(lang, trySave(state))
    })

    ctx.dshGo.panel('coach-panel', {
      view: (scope, caps) => coachView({
        pending: findPending(scope).pending,
        caps,
      }),
      data: (scope, emit, caps) => {
        const state = loadState(settingsPath)
        emit(coachData({
          pending: findPending(scope).pending,
          state,
          caps,
        }))
        return () => {}
      },
      actions: {
        adopt: (scope, event) => {
          const lang = langOf(event?.locale)
          const { pending } = findPending(scope)
          if (!pending || pending.status !== 'offered' || !pending.habit) {
            return { toast: lang === 'en' ? 'Nothing to adopt now' : '这次没有可采纳的建议' }
          }
          const now = Date.now()
          const state = loadState(settingsPath, now)
          rollWeek(state, now)
          state.habits[pending.habit].adopted += 1
          // 采纳前原文只在采纳时保存，用于「撤销」的复制回退。
          state.lastDraft = pending.draft
          state.lastAdopt = { habit: pending.habit, at: now }
          pending.status = 'adopted'
          pending.adoptedAt = now
          const saved = trySave(state)
          const insert = String(pending.insertText?.[lang] ?? pending.insertText?.zh ?? '').slice(0, 2000)
          if (insert === '') {
            return { toast: lang === 'en' ? 'The insert text is empty' : '没有可填入的内容' }
          }
          const effects = [
            { type: 'insert', text: insert },
            { type: 'refresh', id: 'coach-panel' },
            { type: 'toast', text: lang === 'en' ? 'Added to input, not sent' : '已填入输入框，未发送' },
          ]
          if (!saved) {
            effects.push({
              type: 'toast',
              text: lang === 'en' ? 'Local progress was not saved' : '本地记录没有保存上',
            })
          }
          return effects
        },

        dismiss: (scope, event) => {
          const lang = langOf(event?.locale)
          const { pending } = findPending(scope)
          if (!pending || pending.status !== 'offered' || !pending.habit) {
            return { toast: lang === 'en' ? 'Nothing to dismiss now' : '这次没有可放弃的建议' }
          }
          const now = Date.now()
          const state = loadState(settingsPath, now)
          rollWeek(state, now)
          state.habits[pending.habit].dismissed += 1
          state.dismissed[pending.habit] = now
          // 如果主攻的正是这个被拒绝的习惯，先让自动推荐接手；冷却结束后它仍可回来。
          if (state.currentFocus === pending.habit) state.currentFocus = null
          pending.status = 'dismissed'
          pending.dismissedAt = now
          const saved = trySave(state)
          const effects = [
            { type: 'refresh', id: 'coach-panel' },
            { type: 'toast', text: lang === 'en' ? 'Noted, trying another habit next time' : '已记下，换一个习惯试试' },
          ]
          if (!saved) {
            effects.push({
              type: 'toast',
              text: lang === 'en' ? 'Local progress was not saved' : '本地记录没有保存上',
            })
          }
          return effects
        },

        undo: (scope, event) => {
          const lang = langOf(event?.locale)
          const state = loadState(settingsPath)
          const original = state.lastDraft
          if (typeof original !== 'string' || original === '') {
            return { toast: lang === 'en' ? 'No earlier draft to restore' : '没有可撤销的原稿' }
          }
          return [
            { type: 'copy', text: original.slice(0, 8000) },
            {
              type: 'toast',
              text: lang === 'en' ? 'Copied the earlier draft' : '原稿已复制，清空后粘贴恢复',
            },
          ]
        },

        ack: (scope, event) => ({
          toast: langOf(event?.locale) === 'en' ? 'Okay' : '好',
        }),
      },
    })

    ctx.dshGo.panel('coach-settings', {
      view: (scope, caps) => settingsView(loadState(settingsPath), caps),
      actions: {
        focus: (scope, event) => {
          const lang = langOf(event?.locale)
          const value = event?.value?.value
          const state = loadState(settingsPath)
          state.currentFocus = HABIT_IDS.includes(value) ? value : null
          const saved = trySave(state)
          const effects = [{ type: 'refresh', id: 'coach-settings' }]
          const focus = effectiveFocus(state)
          const name = HABIT_BY_ID[focus]?.name[lang] ?? focus
          effects.push({
            type: 'toast',
            text: state.currentFocus
              ? (lang === 'en' ? `Focus: ${name}` : `当前在练：${name}`)
              : (lang === 'en' ? 'Switched to auto' : '已改为自动推荐'),
          })
          if (!saved) {
            effects.push({
              type: 'toast',
              text: lang === 'en' ? 'Local progress was not saved' : '本地记录没有保存上',
            })
          }
          return effects
        },
      },
    })
  })
}
