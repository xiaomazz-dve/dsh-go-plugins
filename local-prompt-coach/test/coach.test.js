import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { analyzeDraft, habitSatisfied } from '../lib/analysis.js'
import {
  chooseIssue,
  createDefaultState,
  effectiveFocus,
  loadState,
  rollWeek,
  saveState,
} from '../lib/state.js'

const NOW = Date.UTC(2026, 11, 18, 8, 0, 0)
const DAY = 24 * 60 * 60 * 1000

test('含混草稿只选一个习惯：输出格式', () => {
  const analysis = analyzeDraft('帮我写个周报')
  const issue = chooseIssue(analysis, createDefaultState(NOW), NOW)
  assert.equal(issue.id, 'format')
  assert.equal(issue.suggestion.zh.split('\n').length, 2)
  assert.match(issue.suggestion.zh, /^加一句就行：/)
  assert.equal(issue.suggestion.zh.split('\n').length <= 3, true)
})

test('明显顺序问题优先推逻辑顺序，并给顺序骨架', () => {
  const text = '帮我写一封邮件，如果客户同意就尽快发'
  const analysis = analyzeDraft(text)
  const issue = chooseIssue(analysis, createDefaultState(NOW), NOW)
  assert.equal(issue.id, 'logic')
  assert.equal(issue.suggestion.zh.split('\n').length, 3)
  assert.match(issue.suggestion.zh, /^建议顺序：/)
  assert.match(issue.insertText.zh, /^建议顺序：/)
  assert.equal(habitSatisfied(analysis, 'logic'), false)
})

test('这次不要：冷却期内不优先推，冷却后恢复', () => {
  const analysis = analyzeDraft('帮我写个周报')
  const state = createDefaultState(NOW)
  state.habits.format.triggered = 3
  state.dismissed.format = NOW

  const cooled = chooseIssue(analysis, state, NOW + 1000)
  assert.notEqual(cooled.id, 'format')
  assert.equal(cooled.id, 'scope')
  assert.equal(effectiveFocus(state, NOW + 1000), 'scope')

  const after = chooseIssue(analysis, state, NOW + DAY + 1)
  assert.equal(after.id, 'format')
  assert.equal(effectiveFocus(state, NOW + DAY + 1), 'format')
})

test('手动主攻习惯优先于默认顺序，但仍受冷却限制', () => {
  const analysis = analyzeDraft('帮我写个周报')
  const state = createDefaultState(NOW)
  state.currentFocus = 'role'
  assert.equal(chooseIssue(analysis, state, NOW).id, 'role')

  state.dismissed.role = NOW
  assert.equal(chooseIssue(analysis, state, NOW + 1).id, 'format')
})

test('本地记录可写可读，跨周清零，只保留最小字段', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-coach-state-'))
  const file = path.join(dir, 'settings.json')
  const state = createDefaultState(NOW)
  state.habits.format.triggered = 4
  state.habits.format.adopted = 2
  state.habits.format.dismissed = 1
  state.currentFocus = 'role'
  state.lastDraft = '采纳前的原稿'
  state.dismissed.format = NOW
  state.weekly.saved = 5
  saveState(file, state)

  const loaded = loadState(file, NOW)
  assert.equal(loaded.habits.format.adopted, 2)
  assert.equal(loaded.currentFocus, 'role')
  assert.equal(loaded.lastDraft, '采纳前的原稿')
  assert.equal(loaded.dismissed.format, NOW)
  assert.equal(loaded.weekly.saved, 5)

  rollWeek(loaded, NOW + 8 * DAY)
  assert.equal(loaded.weekly.saved, 0)
})
