import fs from 'node:fs'
import path from 'node:path'
import { COOLDOWN_MS, HABIT_IDS, PRIORITY } from './habits.js'

const DRAFT_LIMIT = 16000

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function int(value, fallback = 0) {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : fallback
}

function pad(value) {
  return String(value).padStart(2, '0')
}

export function weekKey(now = Date.now()) {
  const date = new Date(now)
  const mondayOffset = (date.getDay() + 6) % 7
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate() - mondayOffset)
  return `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())}`
}

export function createDefaultState(now = Date.now()) {
  return {
    version: 1,
    habits: Object.fromEntries(
      HABIT_IDS.map((id) => [id, { triggered: 0, adopted: 0, dismissed: 0 }]),
    ),
    currentFocus: null,
    lastDraft: '',
    dismissed: {},
    weekly: { start: weekKey(now), saved: 0 },
    lastAdopt: null,
  }
}

export function normalizeState(raw, now = Date.now()) {
  const base = createDefaultState(now)
  if (!isObject(raw)) return base

  const rawHabits = isObject(raw.habits) ? raw.habits : {}
  for (const id of HABIT_IDS) {
    const entry = isObject(rawHabits[id]) ? rawHabits[id] : {}
    base.habits[id] = {
      triggered: int(entry.triggered),
      adopted: int(entry.adopted),
      dismissed: int(entry.dismissed),
    }
  }

  if (HABIT_IDS.includes(raw.currentFocus)) base.currentFocus = raw.currentFocus
  if (typeof raw.lastDraft === 'string') base.lastDraft = raw.lastDraft.slice(0, DRAFT_LIMIT)

  if (isObject(raw.dismissed)) {
    for (const id of HABIT_IDS) {
      const at = raw.dismissed[id]
      if (Number.isFinite(at) && at > 0) base.dismissed[id] = at
    }
  }

  if (isObject(raw.weekly)) {
    if (typeof raw.weekly.start === 'string' && raw.weekly.start !== '') {
      base.weekly.start = raw.weekly.start
    }
    base.weekly.saved = int(raw.weekly.saved)
  }

  if (isObject(raw.lastAdopt) && HABIT_IDS.includes(raw.lastAdopt.habit)
      && Number.isFinite(raw.lastAdopt.at)) {
    base.lastAdopt = { habit: raw.lastAdopt.habit, at: raw.lastAdopt.at }
  }

  return base
}

export function loadState(file, now = Date.now()) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return normalizeState(parsed, now)
  } catch {
    return createDefaultState(now)
  }
}

export function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp`
  fs.writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  fs.renameSync(temp, file)
}

export function rollWeek(state, now = Date.now()) {
  if (!isObject(state.weekly)) state.weekly = { start: weekKey(now), saved: 0 }
  if (state.weekly.start !== weekKey(now)) {
    state.weekly.start = weekKey(now)
    state.weekly.saved = 0
  }
  return state
}

export function weeklySaved(state, now = Date.now()) {
  if (!isObject(state.weekly)) return 0
  return state.weekly.start === weekKey(now) ? int(state.weekly.saved) : 0
}

export function coolingHabits(state, now = Date.now()) {
  const cooling = new Set()
  if (!isObject(state.dismissed)) return cooling
  for (const [id, at] of Object.entries(state.dismissed)) {
    if (HABIT_IDS.includes(id) && Number.isFinite(at) && now - at < COOLDOWN_MS) cooling.add(id)
  }
  return cooling
}

export function effectiveFocus(state, now = Date.now()) {
  if (HABIT_IDS.includes(state.currentFocus)) return state.currentFocus
  const cooling = coolingHabits(state, now)
  const pool = HABIT_IDS.filter((id) => !cooling.has(id))
  const choices = pool.length > 0 ? pool : HABIT_IDS
  let best = choices[0]
  let bestCount = -1
  for (const id of HABIT_IDS) {
    if (!choices.includes(id)) continue
    const count = state.habits[id]?.triggered ?? 0
    if (count > bestCount) {
      best = id
      bestCount = count
    }
  }
  return best
}

export function totalAdopted(state) {
  return HABIT_IDS.reduce((sum, id) => sum + (state.habits[id]?.adopted ?? 0), 0)
}

export function chooseIssue(analysis, state, now = Date.now()) {
  const cooling = coolingHabits(state, now)
  const byId = new Map(analysis.issues.map((issue) => [issue.id, issue]))

  // 明显顺序问题优先；唯一例外是这个习惯正在冷却。
  const logic = byId.get('logic')
  if (logic && !cooling.has('logic')) return logic

  // 用户手动选的主攻习惯优先，但不能绕过「这次不要」的冷却。
  if (HABIT_IDS.includes(state.currentFocus) && !cooling.has(state.currentFocus)) {
    const focus = byId.get(state.currentFocus)
    if (focus) return focus
  }

  for (const id of PRIORITY) {
    const issue = byId.get(id)
    if (issue && !cooling.has(id)) return issue
  }
  return null
}
