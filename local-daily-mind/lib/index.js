// 每日大脑：dsh-go 原生插件。运行时在 DSH 引擎（Node），App 只负责画清单与视图。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'

export const name = 'local-daily-mind'

const BASE_DIR = process.env.DAILY_MIND_DIR || '/sdcard/Download/DSH-Go/DailyMind'
const INBOX_PATH = path.join(BASE_DIR, 'inbox.jsonl')
const DAILY_DIR = path.join(BASE_DIR, 'daily')
const STATUS_PATH = path.join(BASE_DIR, 'status.json')
const SCRIPT = '/root/DSH/daily-mind/daily_mind.py'
const ENSURE_HELPER = '/root/DSH/daily-mind/ensure_daemon.sh'
const TZ = 'Asia/Shanghai'

let lastSourcesPayload = null
let editState = null

function pad(n) {
  return String(n).padStart(2, '0')
}

function today() {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date())
    const pick = (type) => parts.find((p) => p.type === type)?.value ?? ''
    return `${pick('year')}-${pick('month')}-${pick('day')}`
  } catch {
    const d = new Date()
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }
}

function nowIso() {
  return new Date().toISOString()
}

function formatTime(value) {
  const t = Date.parse(value || '')
  if (!Number.isFinite(t)) return ''
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: TZ,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(t))
  } catch {
    return new Date(t).toISOString().slice(5, 16).replace('T', ' ')
  }
}

function readInbox() {
  const items = []
  try {
    const text = fs.readFileSync(INBOX_PATH, 'utf8')
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const item = JSON.parse(line)
        if (item && typeof item === 'object' && item.id) items.push(item)
      } catch {
        // 跳过损坏的行
      }
    }
  } catch {
    // 收件库还没有创建
  }
  return items
}

function makeId(source, url, text) {
  return crypto.createHash('sha1').update(`${source}|${url || ''}|${text || ''}`).digest('hex').slice(0, 20)
}

function appendItem(input) {
  const source = String(input.source || 'manual')
  const text = String(input.text || '').trim()
  if (!text) return { ok: false, reason: 'empty' }
  const url = String(input.url || '')
  const id = makeId(source, url, text)
  const items = readInbox()
  if (items.some((it) => it.id === id)) return { ok: false, reason: 'duplicate' }
  const firstLine = text.split('\n').find((line) => line.trim()) || text
  const item = {
    id,
    source,
    kind: String(input.kind || 'thought'),
    title: (String(input.title || firstLine).trim().slice(0, 60) || '灵感记录'),
    text: text.slice(0, 8000),
    url,
    tags: Array.isArray(input.tags) ? input.tags.slice(0, 20) : [],
    createdAt: nowIso(),
    capturedAt: nowIso(),
    meta: {},
  }
  try {
    fs.mkdirSync(BASE_DIR, { recursive: true })
    fs.appendFileSync(INBOX_PATH, JSON.stringify(item) + '\n', 'utf8')
  } catch (err) {
    return { ok: false, reason: String(err?.message || err) }
  }
  return { ok: true, item }
}

function readDaily(day = today()) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DAILY_DIR, `${day}.json`), 'utf8'))
  } catch {
    return null
  }
}

function readStatus() {
  try {
    return JSON.parse(fs.readFileSync(STATUS_PATH, 'utf8'))
  } catch {
    return {}
  }
}

// ------------------------------------------------------- actions / review
const ACTIONS_PATH = path.join(BASE_DIR, 'actions.json')
const REVIEW_DAYS = 7
const REVIEW_LIMIT = 3
const REVIEW_SECTION_KEYS = new Set(['actions', 'later'])
const SOURCE_NAMES = {
  dsh: 'DSH Go',
  dedao: '得到大脑',
  deepseek: 'DeepSeek',
  grok: 'Grok',
  douyin: '抖音',
  manual: '手动',
}
const detailSelections = new Map()

function sourceName(id) {
  return SOURCE_NAMES[id] || String(id || '未知来源')
}

function sha1short(value, len = 16) {
  return crypto.createHash('sha1').update(String(value ?? '')).digest('hex').slice(0, len)
}

function readActions() {
  try {
    const data = JSON.parse(fs.readFileSync(ACTIONS_PATH, 'utf8'))
    if (data && typeof data === 'object' && data.items && typeof data.items === 'object') return data
  } catch {
    // 还没有状态文件
  }
  return { version: 1, items: {} }
}

function writeActions(data) {
  try {
    fs.mkdirSync(BASE_DIR, { recursive: true })
    const tmp = `${ACTIONS_PATH}.tmp`
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 1)}\n`, 'utf8')
    fs.renameSync(tmp, ACTIONS_PATH)
    return true
  } catch {
    return false
  }
}

function stateLabel(state) {
  if (!state || !state.status || state.status === 'open') {
    return state?.pinned ? '已置顶' : '未处理'
  }
  if (state.status === 'done') return '已完成'
  if (state.status === 'dismissed') return '已标记误识别'
  if (state.status === 'snoozed') {
    const when = Date.parse(state.snoozeUntil || '')
    if (Number.isFinite(when)) {
      const label = new Intl.DateTimeFormat('zh-CN', {
        timeZone: TZ,
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(when))
      return `已推迟到 ${label}`
    }
    return '已推迟'
  }
  return String(state.status)
}

function resolveOrigins(daily, origin) {
  if (!Array.isArray(origin)) return []
  const items = Array.isArray(daily?.items) ? daily.items : []
  const out = []
  for (const n of origin) {
    const it = items[Number(n) - 1]
    if (!it) continue
    out.push({
      id: String(it.id || ''),
      title: String(it.title || ''),
      source: String(it.source || ''),
      url: String(it.url || ''),
      createdAt: String(it.createdAt || ''),
    })
  }
  return out
}

function sectionEntryKey(daily, section, item) {
  const origins = resolveOrigins(daily, item.origin)
  const ids = [...new Set(origins.map((o) => o.id).filter(Boolean))].sort().join(',')
  const basis = ids || `${section.key}|${String(item.title || '').trim()}`
  return `sec:${section.key}:${sha1short(basis)}`
}

function entriesFromDaily(daily) {
  const day = String(daily?.date || '')
  const out = []
  for (const section of Array.isArray(daily?.sections) ? daily.sections : []) {
    for (const item of Array.isArray(section.items) ? section.items : []) {
      if (!item || typeof item !== 'object') continue
      out.push({
        key: sectionEntryKey(daily, section, item),
        kind: 'section',
        sectionKey: String(section.key || ''),
        sectionTitle: String(section.title || ''),
        day,
        title: String(item.title || ''),
        summary: String(item.summary || ''),
        action: String(item.action || ''),
        origins: resolveOrigins(daily, item.origin),
      })
    }
  }
  for (const todo of Array.isArray(daily?.todos) ? daily.todos : []) {
    const text = String(todo || '').trim()
    if (!text) continue
    out.push({
      key: `todo:${sha1short(text)}`,
      kind: 'todo',
      sectionKey: 'todos',
      sectionTitle: '待办',
      day,
      title: text,
      summary: '',
      action: '',
      origins: [],
    })
  }
  const learning = daily?.learning && typeof daily.learning === 'object' ? daily.learning : {}
  for (const cand of Array.isArray(learning.candidates) ? learning.candidates : []) {
    if (!cand || !cand.title) continue
    out.push({
      key: `cand:${sha1short(String(cand.title).trim())}`,
      kind: 'candidate',
      sectionKey: 'learning',
      sectionTitle: '学习候选',
      day,
      title: String(cand.title),
      summary: String(cand.goal || ''),
      action: String(cand.why || ''),
      origins: resolveOrigins(daily, cand.origin),
    })
  }
  return out
}

function recentReportDays(days = REVIEW_DAYS) {
  let names = []
  try {
    names = fs.readdirSync(DAILY_DIR)
  } catch {
    return []
  }
  const out = []
  for (const name of names) {
    const m = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(name)
    if (m && m[1] <= today()) out.push(m[1])
  }
  out.sort()
  return out.slice(-days)
}

function entryIndex(days = REVIEW_DAYS) {
  const inbox = new Map(readInbox().map((it) => [String(it.id), it]))
  const byKey = new Map()
  for (const day of recentReportDays(days)) {
    const daily = readDaily(day)
    if (!daily) continue
    for (const entry of entriesFromDaily(daily)) {
      const existing = byKey.get(entry.key)
      if (!existing) {
        byKey.set(entry.key, { ...entry, firstDay: entry.day, latestDay: entry.day })
      } else {
        if (entry.day < existing.firstDay) existing.firstDay = entry.day
        if (entry.day >= existing.latestDay) {
          existing.latestDay = entry.day
          existing.title = entry.title
          existing.summary = entry.summary
          existing.action = entry.action
          existing.origins = entry.origins
          existing.kind = entry.kind
          existing.sectionKey = entry.sectionKey
          existing.sectionTitle = entry.sectionTitle
        }
      }
    }
  }
  for (const entry of byKey.values()) entry.inbox = inbox
  return { byKey, inbox }
}

function isReviewable(entry) {
  if (!entry) return false
  if (entry.kind === 'todo' || entry.kind === 'candidate') return true
  return entry.kind === 'section' && REVIEW_SECTION_KEYS.has(entry.sectionKey)
}

function ageInDays(day) {
  const start = Date.parse(`${day}T00:00:00+08:00`)
  const now = Date.parse(`${today()}T00:00:00+08:00`)
  if (!Number.isFinite(start) || !Number.isFinite(now)) return 0
  return Math.max(0, Math.round((now - start) / 86400000))
}

function reviewQueue() {
  const { byKey } = entryIndex()
  const states = readActions().items || {}
  const now = Date.now()
  const rows = []
  for (const entry of byKey.values()) {
    if (!isReviewable(entry)) continue
    const state = states[entry.key] || {}
    if (state.status === 'done' || state.status === 'dismissed') continue
    const pinned = Boolean(state.pinned)
    let reason = ''
    if (state.status === 'snoozed') {
      const when = Date.parse(state.snoozeUntil || '')
      if (Number.isFinite(when) && when > now) continue
      reason = '推迟到期'
    } else if (!pinned) {
      const age = ageInDays(entry.firstDay)
      reason = age > 0 ? `已放 ${age} 天` : '今天新增'
    }
    if (pinned) reason = '置顶'
    rows.push({ entry, state, reason, pinned })
  }
  rows.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    const aDue = a.state.status === 'snoozed' ? 1 : 0
    const bDue = b.state.status === 'snoozed' ? 1 : 0
    if (aDue !== bDue) return bDue - aDue
    if (a.entry.firstDay !== b.entry.firstDay) return a.entry.firstDay < b.entry.firstDay ? -1 : 1
    return a.entry.key < b.entry.key ? -1 : a.entry.key > b.entry.key ? 1 : 0
  })
  return rows.slice(0, REVIEW_LIMIT)
}

function findEntry(key) {
  if (!key) return null
  const { byKey, inbox } = entryIndex()
  const found = byKey.get(key)
  if (found) return { ...found, inbox }
  const state = (readActions().items || {})[key]
  if (!state) return null
  return {
    key,
    kind: state.kind || 'section',
    sectionKey: state.sectionKey || '',
    sectionTitle: state.kind === 'todo' ? '待办' : state.kind === 'candidate' ? '学习候选' : '记录',
    day: state.day || '',
    latestDay: state.day || '',
    title: state.title || '已归档条目',
    summary: state.summary || '',
    action: '',
    origins: [],
    inbox,
  }
}

function detailKeyOf(scope) {
  return scope?.sessionId || '__global__'
}

function getDetailKey(scope) {
  return detailSelections.get(detailKeyOf(scope)) || ''
}

function setDetailKey(scope, key) {
  if (key) detailSelections.set(detailKeyOf(scope), key)
  else detailSelections.delete(detailKeyOf(scope))
}

function itemLabelOf(entry) {
  if (!entry) return '记录'
  if (entry.kind === 'todo') return '待办'
  if (entry.kind === 'candidate') return '学习候选'
  return entry.sectionTitle || '记录'
}

function formatWeeklyReport(report) {
  if (!report || typeof report !== 'object') return ''
  const label = Number(report.days) >= 30 ? '月报' : '周报'
  const from = String(report.window?.from || '').slice(0, 10)
  const to = String(report.window?.to || '').slice(0, 10)
  const parts = [`${label}（${from} → ${to}，${report.itemCount ?? 0} 条）`]
  if (report.summary) parts.push(report.summary)
  if (Array.isArray(report.patterns) && report.patterns.length) parts.push(`反复出现：${report.patterns.join('；')}`)
  if (Array.isArray(report.progress) && report.progress.length) parts.push(`进展：${report.progress.join('；')}`)
  if (Array.isArray(report.themes) && report.themes.length) {
    parts.push(`主题：${report.themes.map((t) => `${t.theme}${t.summary ? `（${t.summary}）` : ''}`).join('；')}`)
  }
  if (Array.isArray(report.next) && report.next.length) parts.push(`下一步：${report.next.join('；')}`)
  if (report.error) parts.push(`注意：${report.error}`)
  return parts.join('\n').slice(0, 2600)
}

function latestWeeklyText(days) {
  try {
    const dir = path.join(BASE_DIR, 'weekly')
    const pattern = new RegExp(`^\\d{4}-\\d{2}-\\d{2}-${days}d\\.json$`)
    const files = fs.readdirSync(dir).filter((name) => pattern.test(name)).sort()
    if (!files.length) return ''
    const report = JSON.parse(fs.readFileSync(path.join(dir, files[files.length - 1]), 'utf8'))
    return formatWeeklyReport(report)
  } catch {
    return ''
  }
}

function todayAskText(day) {
  try {
    const entries = JSON.parse(fs.readFileSync(path.join(BASE_DIR, 'replies', `${day}.json`), 'utf8'))
    if (!Array.isArray(entries) || !entries.length) return ''
    const last = entries[entries.length - 1]
    if (!last || !last.answer) return ''
    return `问：${last.question}\n答：${String(last.answer).slice(0, 1600)}`
  } catch {
    return ''
  }
}

function dailyData() {
  const day = today()
  const daily = readDaily(day)
  const states = readActions().items || {}
  const queue = reviewQueue()
  const reviewRows = queue.map(({ entry, reason, pinned }) => ({
    title: `${pinned ? '📌 ' : ''}${entry.sectionTitle ? `【${entry.sectionTitle}】` : ''}${entry.title}`,
    subtitle: [reason, entry.summary || entry.action].filter(Boolean).join(' · ').slice(0, 140),
    icon: pinned ? 'pin' : entry.kind === 'candidate' ? 'video' : 'todo',
    action: { id: 'open_detail', args: { key: entry.key } },
  }))
  const reviewNote = reviewRows.length ? '今天顺手回顾这几条（最多 3 条）：' : '今天没有需要回顾的。'
  if (!daily) {
    return {
      itemCount: '—',
      summary: `今天（${day}）的总结还没生成。点「立即总结」或等中午 12 点的定时总结。`,
      rowsNote: '',
      rows: [],
      updatedAt: '',
      reviewNote,
      reviewRows,
      todoNote: '今日待办',
      todoRows: [],
      rowsHeading: '今日记录',
      learningNote: '今日学习',
      learningRows: [],
      candidateNote: '可学的主题（先生成今日总结后显示）',
      candidateRows: [],
      askQuestion: '',
      askAnswer: todayAskText(day) || '在下面的输入框问今天的记录，回答会显示在这里并保存。',
      weeklyText: latestWeeklyText(7),
      monthlyText: latestWeeklyText(30),
    }
  }
  const rows = []
  for (const section of daily.sections || []) {
    for (const item of section.items || []) {
      rows.push({
        title: `【${section.title}】${item.title}`,
        subtitle: item.action ? `${item.summary} · 下一步：${item.action}` : item.summary,
        action: { id: 'open_detail', args: { key: sectionEntryKey(daily, section, item) } },
      })
      if (rows.length >= 40) break
    }
    if (rows.length >= 40) break
  }
  const extra = []
  if (daily.highlights?.length) extra.push(`亮点：${daily.highlights.join('；')}`)
  if (daily.error) extra.push(`注意：${daily.error}`)
  const todoRows = []
  for (const todo of (Array.isArray(daily.todos) ? daily.todos : []).slice(0, 10)) {
    const text = String(todo || '').trim()
    if (!text) continue
    const key = `todo:${sha1short(text)}`
    todoRows.push({
      title: text,
      subtitle: stateLabel(states[key]),
      icon: 'todo',
      action: { id: 'open_detail', args: { key } },
    })
  }
  const learning = daily.learning && typeof daily.learning === 'object' ? daily.learning : {}
  const nextRows = Array.isArray(learning.next) ? learning.next : []
  const learningRows = []
  for (const row of nextRows.slice(0, 6)) {
    if (!row || !row.topic) continue
    if (row.next) {
      learningRows.push({
        title: `《${row.topic}》${row.next}`,
        subtitle: `已确认 ${row.done ?? 0}/${row.total ?? 0} · 视频优先，点一下继续学`,
        icon: 'school',
        action: { id: 'study_next', args: { topic: String(row.topic), node: String(row.next) } },
      })
    } else {
      learningRows.push({
        title: `《${row.topic}》已学完`,
        subtitle: `已确认 ${row.done ?? 0}/${row.total ?? 0}`,
        icon: 'check',
        tone: 'good',
      })
    }
  }
  if (!learningRows.length) {
    learningRows.push({
      title: '学习空间还没有课程或计划',
      subtitle: '在下面的「可学的主题」点一个，或去对话里开一门课',
      icon: 'school',
    })
  }
  const candidates = Array.isArray(learning.candidates) ? learning.candidates : []
  const candidateRows = []
  for (const cand of candidates.slice(0, 3)) {
    if (!cand || !cand.title) continue
    const parts = []
    if (cand.goal) parts.push(String(cand.goal))
    if (cand.why) parts.push(`为什么：${cand.why}`)
    candidateRows.push({
      title: String(cand.title),
      subtitle: parts.join(' · ') || '点开看详情，可制定计划或先放着',
      icon: 'video',
      action: {
        id: 'open_detail',
        args: { key: `cand:${sha1short(String(cand.title).trim())}` },
      },
    })
  }
  if (!candidateRows.length) {
    candidateRows.push({
      title: '今天没有推荐的学习主题',
      subtitle: '想学什么可以随时直接和我说',
      icon: 'lightbulb',
    })
  }
  return {
    itemCount: `${daily.itemCount ?? 0} 条`,
    summary: daily.summary || '（模型没有给出总结）',
    rowsNote: extra.join('\n'),
    rows,
    updatedAt: `生成于 ${formatTime(daily.generatedAt)}`,
    reviewNote,
    reviewRows,
    todoNote: todoRows.length ? '今日待办（点开可完成/推迟）' : '今日待办：今天没有',
    todoRows,
    rowsHeading: '今日记录（点开看详情与来源）',
    learningNote: '今日学习（来自学习空间）',
    learningRows,
    candidateNote: '可学的主题（点开看详情；制定计划仍由对话确认）',
    candidateRows,
    askQuestion: '',
    askAnswer: todayAskText(day) || '在下面的输入框问今天的记录，回答会显示在这里并保存。',
    weeklyText: latestWeeklyText(7),
    monthlyText: latestWeeklyText(30),
  }
}

function inboxRow(item) {
  const snippet = String(item.text || '').replace(/\s+/g, ' ').trim().slice(0, 60)
  return {
    title: item.title || '未命名记录',
    subtitle: `${sourceName(item.source)} · ${formatTime(item.createdAt)}${snippet ? ` · ${snippet}` : ''}`,
    action: { id: 'open_item', args: { id: String(item.id) } },
  }
}

function inboxData(scope) {
  const items = readInbox()
  const query = inboxQueryOf(scope)
  const matched = query ? searchInboxItems(items, query) : null
  const list = matched ? matched.slice(0, 20) : items.slice(-40).reverse()
  return {
    total: matched ? `${matched.length} / ${items.length} 条` : `${items.length} 条`,
    query,
    note: matched
      ? matched.length
        ? `找到 ${matched.length} 条，点开看全文（最多显示 20 条）`
        : '没有匹配的记录，换个关键词试试'
      : '点开任何一条可以看全文和来源链接；搜索支持标题、正文、标签、来源。',
    rows: list.map(inboxRow),
  }
}

function statusData() {
  const status = readStatus()
  const items = []
  const collected = status.collected && typeof status.collected === 'object' ? status.collected : {}
  for (const [source, entry] of Object.entries(collected)) {
    const label = source === 'dsh' ? 'DSH Go' : source === 'dedao' ? '得到大脑' : source
    if (entry?.ok) {
      items.push([label, `成功 · 新增 ${entry.added ?? 0} 条 · ${formatTime(entry.at)}`])
    } else {
      items.push([label, `失败 · ${String(entry?.error || '未知错误').slice(0, 50)}`])
    }
  }
  if (status.lastSummary) {
    items.push([
      '上次总结',
      `${status.lastSummary.date || ''} · ${status.lastSummary.itemCount ?? 0} 条 · ${formatTime(status.lastSummary.at)}`,
    ])
  }
  if (status.heartbeatAt) items.push(['服务心跳', formatTime(status.heartbeatAt)])
  if (!items.length) items.push(['状态', '还没有采集记录'])
  return { items, note: '每个来源按自己的调度自动采集；Grok 会自动开关闪电猫。' }
}

function shortError(error, max = 36) {
  return String(error?.message || error || '未知错误').replace(/\s+/g, ' ').trim().slice(0, max)
}

function runPythonSync(args, input, timeoutMs = 5000) {
  const child = spawnSync('python3', [SCRIPT, ...args], {
    cwd: '/root/DSH/daily-mind',
    env: { ...process.env, DAILY_MIND_DIR: BASE_DIR },
    input: input === undefined ? undefined : JSON.stringify(input),
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 2 * 1024 * 1024,
  })
  if (child.error) throw child.error
  if (child.status !== 0) {
    const message = (child.stderr || child.stdout || '').trim().split('\n').pop() || `退出码 ${child.status}`
    throw new Error(message)
  }
  const text = (child.stdout || '').trim()
  try {
    return text ? JSON.parse(text) : null
  } catch {
    throw new Error('来源服务返回了无法识别的内容')
  }
}

function readSourcesSync() {
  try {
    const payload = runPythonSync(['sources'])
    if (payload && payload.ok) lastSourcesPayload = payload
    return payload
  } catch (error) {
    return {
      ok: false,
      error: shortError(error),
      summaryTime: '12:00',
      sources: [],
      catalog: [],
    }
  }
}

function formatNumber(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return String(value ?? '')
  return Number.isInteger(number) ? String(number) : String(Math.round(number * 100) / 100)
}

function scheduleText(source) {
  if (source.scheduleMode === 'daily') return `每天 ${source.scheduleTime || '12:00'}`
  if (source.scheduleMode === 'days') return `每 ${source.scheduleDays || 1} 天 ${source.scheduleTime || '12:00'}`
  return `每 ${formatNumber(source.intervalHours)} 小时`
}

function sourceNextText(source) {
  if (!source.enabled) return '已停用'
  if (source.due) return '等待采集'
  if (source.nextRunAt) return `下次 ${formatTime(source.nextRunAt)}`
  return ''
}

function sourceStatusText(source) {
  if (!source.lastAt) return '尚未采集'
  if (source.lastOk) {
    const added = source.lastAdded ? ` +${source.lastAdded}` : ''
    return `上次成功${added} · ${formatTime(source.lastAt)}`
  }
  const message = String(source.lastError || '未知错误').replace(/\s+/g, ' ').slice(0, 26)
  return `上次失败：${message} · ${formatTime(source.lastAt)}`
}

function sourcesPanelData() {
  const payload = readSourcesSync()
  if (!payload?.ok) {
    return {
      enabledCount: '—',
      summaryTime: '12:00',
      summaryLabel: '每日总结时间',
      rows: [],
      note: `来源服务没读出来：${shortError(payload?.error)}`,
    }
  }
  const sources = Array.isArray(payload.sources) ? payload.sources : []
  const rows = sources.map((source) => {
    const parts = []
    if (source.meta?.needsVpn) {
      parts.push(source.fields?.autoVpn === false ? '需手动 VPN' : '自动 VPN')
    }
    parts.push(scheduleText(source))
    const next = sourceNextText(source)
    if (next) parts.push(next)
    parts.push(sourceStatusText(source))
    return {
      title: `${source.enabled ? '●' : '○'} ${source.name}`,
      subtitle: parts.join(' · '),
      action: { id: 'open_source', args: { id: source.id } },
    }
  })
  const summaryTime = payload.summaryTime || '12:00'
  const enabled = sources.filter((source) => source.enabled).length
  return {
    enabledCount: `${enabled} / ${sources.length}`,
    summaryTime,
    summaryLabel: `每日总结时间（当前 ${summaryTime}）`,
    rows,
    note: sources.length
      ? '点下面的软件可以改时间和其他设置；列表里没有的新软件，需要先接入适配器。'
      : '还没有采集软件，点上方「＋ 添加软件」开始。',
  }
}

function defaultFieldValue(field) {
  if (Object.prototype.hasOwnProperty.call(field, 'default')) return field.default
  if (field.type === 'toggle') return false
  if (field.type === 'number') return field.min ?? 0
  if (field.type === 'select') {
    const first = Array.isArray(field.options) ? field.options[0] : undefined
    if (first && typeof first === 'object') return first.value ?? first.label ?? ''
    return first ?? ''
  }
  return ''
}

function fieldInputNode(field) {
  const key = String(field?.key || '')
  if (!key) return null
  const label = String(field.label || key)
  const bind = `data.${key}`
  switch (String(field.type || 'text')) {
    case 'toggle':
      return { type: 'toggle', label, bind }
    case 'number': {
      const node = { type: 'number', label, bind }
      if (field.min !== undefined) node.min = field.min
      if (field.max !== undefined) node.max = field.max
      if (field.step !== undefined) node.step = field.step
      else if (field.integer) node.step = 1
      return node
    }
    case 'select': {
      const options = (field.options || []).map((option) =>
        option && typeof option === 'object'
          ? { label: String(option.label ?? option.value ?? ''), value: String(option.value ?? option.label ?? '') }
          : { label: String(option), value: String(option) },
      )
      return { type: 'select', label, bind, options }
    }
    default: {
      const node = { type: 'textField', label, bind }
      if (field.maxLength) node.maxLength = field.maxLength
      if (field.required) node.required = true
      return node
    }
  }
}

function editValuesFor(source, meta, payload) {
  const values = {
    name: source?.name || meta?.defaultName || meta?.title || '',
    enabled: source ? source.enabled !== false : true,
    scheduleMode: source?.scheduleMode || 'interval',
    intervalHours: source?.intervalHours ?? meta?.defaultIntervalHours ?? 24,
    scheduleTime: source?.scheduleTime || payload?.summaryTime || '12:00',
    scheduleDays: source?.scheduleDays || 1,
  }
  for (const field of meta?.fields || []) {
    if (!field?.key) continue
    const has = source?.fields && Object.prototype.hasOwnProperty.call(source.fields, field.key)
    values[field.key] = has ? source.fields[field.key] : defaultFieldValue(field)
  }
  return values
}

function startEditSource(id) {
  const payload = readSourcesSync()
  if (!payload?.ok) return false
  const source = (payload.sources || []).find((item) => item.id === id)
  if (!source) return false
  const meta = source.meta || (payload.catalog || []).find((item) => item.type === source.type)
  if (!meta) return false
  editState = {
    stage: 'form',
    isNew: false,
    id: source.id,
    type: source.type,
    meta,
    values: editValuesFor(source, meta, payload),
  }
  return true
}

function startAddSource(type) {
  const payload = readSourcesSync()
  if (!payload?.ok) return false
  const meta = (payload.catalog || []).find((item) => item.type === type)
  if (!meta) return false
  const existing = (payload.sources || []).filter((source) => source.type === meta.type)
  const values = editValuesFor(null, meta, payload)
  values.name = `${meta.defaultName || meta.title || meta.type}${existing.length ? ` ${existing.length + 1}` : ''}`
  editState = { stage: 'form', isNew: true, id: null, type: meta.type, meta, values }
  return true
}

function startAddSoftwareFlow() {
  const payload = readSourcesSync()
  if (!payload?.ok) return false
  const catalog = Array.isArray(payload.catalog) ? payload.catalog : []
  if (!catalog.length) return false
  editState = { stage: 'choose', isNew: true, catalog }
  return true
}

function eventArgs(event) {
  const raw = event?.value
  if (typeof raw === 'string') return { value: raw }
  if (raw && typeof raw === 'object') {
    if (raw.args && typeof raw.args === 'object') return raw.args
    return raw
  }
  return {}
}

function eventId(event) {
  const args = eventArgs(event)
  if (typeof args.id === 'string' || typeof args.id === 'number') return String(args.id)
  if (typeof args.value === 'string') return args.value
  return ''
}

function eventOption(event) {
  const raw = event?.value
  if (typeof raw === 'string') return raw
  const args = eventArgs(event)
  if (typeof args.value === 'string') return args.value
  if (typeof args.label === 'string' && args.value === undefined) return args.label
  return ''
}

function eventConfirmed(event) {
  const args = eventArgs(event)
  return args.confirmed === true || args.value?.confirmed === true || args.value === true
}

function formValues(event) {
  const raw = event?.value
  let source = raw && typeof raw === 'object' ? raw : {}
  if (source.values && typeof source.values === 'object' && !Array.isArray(source.values)) {
    source = source.values
  }
  const values = {}
  for (const [key, value] of Object.entries(source)) {
    if (key === 'values') continue
    const clean = key.startsWith('data.') ? key.slice(5) : key
    values[clean] = value
  }
  return values
}

function sourcePayloadFromValues(values) {
  const meta = editState.meta || {}
  const merged = { ...editState.values, ...values }
  const fields = {}
  for (const field of meta.fields || []) {
    if (field?.key) fields[field.key] = merged[field.key]
  }
  return {
    ...(editState.isNew ? {} : { id: editState.id }),
    type: editState.type,
    name: merged.name,
    enabled: Boolean(merged.enabled),
    scheduleMode: merged.scheduleMode,
    intervalHours: merged.intervalHours,
    scheduleTime: merged.scheduleTime,
    scheduleDays: merged.scheduleDays,
    fields,
  }
}

function editPanelData() {
  return editState ? { ...editState.values } : {}
}

function sourcesView(caps) {
  return {
    v: 2,
    type: 'stack',
    title: '采集源',
    children: [
      { type: 'metric', label: '启用软件', value: { $: 'data.enabledCount' } },
      {
        type: 'actions',
        items: [
          { label: '＋ 添加软件', action: 'add_software', style: 'primary' },
          { label: '立即采集全部', action: 'collect_all' },
          { label: '刷新', action: 'refresh' },
        ],
      },
      { type: 'text', text: '已接入的软件（点开可改采集时间）', tone: 'muted' },
      { type: 'list', items: { $: 'data.rows' } },
      {
        type: 'collapsible',
        label: { $: 'data.summaryLabel' },
        expanded: false,
        children: [
          {
            type: 'form',
            submit: 'save_summary_time',
            submitLabel: '保存总结时间',
            children: [{ type: 'time', label: '总结时刻', bind: 'data.summaryTime' }],
          },
        ],
      },
      { type: 'callout', text: { $: 'data.note' }, tone: 'info' },
    ],
  }
}

function editView(caps) {
  if (!editState) {
    return {
      v: 2,
      type: 'stack',
      title: '添加/编辑软件',
      children: [
        { type: 'callout', text: '请从「采集源」面板点「＋ 添加软件」，或点开已有软件。', tone: 'info' },
      ],
    }
  }
  if (editState.stage === 'choose') {
    const catalog = Array.isArray(editState.catalog) ? editState.catalog : []
    return {
      v: 2,
      type: 'stack',
      title: '添加软件',
      children: [
        { type: 'text', text: '先选要添加的软件。下面这些已经有适配器，选中后下一步填名称和采集时间。', tone: 'muted' },
        {
          type: 'list',
          items: catalog.map((item) => ({
            title: item.title,
            subtitle: String(item.description || '').slice(0, 80),
            action: { id: 'choose_software', args: { type: item.type } },
          })),
        },
        { type: 'callout', text: '列表里没有你要的软件？点下面按钮，会回到对话框，模板直接放进输入框；补上软件名发给我就行。', tone: 'info' },
        {
          type: 'actions',
          items: [
            { label: '申请新软件（去对话框）', action: 'request_software' },
            { label: '返回', action: 'back' },
          ],
        },
      ],
    }
  }
  const meta = editState.meta || {}
  const fields = [
    { type: 'textField', label: '名称', bind: 'data.name', required: true, maxLength: 60 },
    { type: 'toggle', label: '启用这个软件', bind: 'data.enabled' },
    {
      type: 'select',
      label: '调度方式',
      bind: 'data.scheduleMode',
      options: [
        { label: '间隔（每 N 小时）', value: 'interval' },
        { label: '每天固定时刻', value: 'daily' },
        { label: '每 N 天固定时刻', value: 'days' },
      ],
    },
    { type: 'number', label: '间隔小时（间隔方式用）', bind: 'data.intervalHours', min: 1, max: 8760, step: 1 },
    { type: 'time', label: '固定时刻（每天/每 N 天用）', bind: 'data.scheduleTime' },
    { type: 'number', label: '间隔天数（每 N 天用）', bind: 'data.scheduleDays', min: 1, max: 365, step: 1 },
  ]
  for (const field of meta.fields || []) {
    const node = fieldInputNode(field)
    if (node) fields.push(node)
  }
  const children = [
    { type: 'text', text: `${meta.title || editState.type}${meta.description ? ` · ${meta.description}` : ''}`, tone: 'muted' },
    {
      type: 'text',
      text: '间隔方式看间隔小时；每天或每 N 天看固定时刻和间隔天数。修改后先保存，再立即采集才会用新设置。',
      tone: 'muted',
    },
    { type: 'form', label: editState.isNew ? '添加软件' : '软件设置', submit: 'save_source', submitLabel: '保存', children: fields },
  ]
  if (!editState.isNew) {
    children.push({
      type: 'actions',
      items: [
        { label: '立即采集', action: 'collect_source' },
        { label: '返回', action: 'back' },
      ],
    })
    children.push({ type: 'callout', text: '删除只移除采集设置，不会删除已经收进收件库的内容。', tone: 'warn' })
    children.push({ type: 'confirm', id: 'delete_source', confirmLabel: '删除软件', cancelLabel: '取消' })
  } else {
    children.push({ type: 'actions', items: [{ label: '返回', action: 'back' }] })
  }
  return { v: 2, type: 'stack', title: editState.isNew ? '添加软件' : '编辑软件', children }
}

function dailyPanelView(scope, caps) {
  const zh = !String(caps?.locale || '').startsWith('en')
  const key = getDetailKey(scope)
  if (key) return detailPanelView(key, zh)
  return {
    v: 2,
    type: 'stack',
    title: zh ? '今日大脑' : "Today's mind",
    children: [
      { type: 'metric', label: zh ? '今日记录' : 'Items', value: { $: 'data.itemCount' } },
      { type: 'text', text: { $: 'data.summary' } },
      { type: 'text', text: { $: 'data.rowsNote' }, tone: 'muted' },
      { type: 'text', text: { $: 'data.reviewNote' }, tone: 'muted' },
      { type: 'list', items: { $: 'data.reviewRows' } },
      { type: 'text', text: { $: 'data.todoNote' }, tone: 'muted' },
      { type: 'list', items: { $: 'data.todoRows' } },
      { type: 'text', text: { $: 'data.learningNote' }, tone: 'muted' },
      { type: 'list', items: { $: 'data.learningRows' } },
      { type: 'text', text: { $: 'data.candidateNote' }, tone: 'muted' },
      { type: 'list', items: { $: 'data.candidateRows' } },
      { type: 'text', text: { $: 'data.rowsHeading' }, tone: 'muted' },
      { type: 'list', items: { $: 'data.rows' } },
      {
        type: 'form',
        submit: 'ask',
        submitLabel: zh ? '问一下' : 'Ask',
        children: [
          {
            type: 'textField',
            label: zh ? '关于今天的记录，想问什么？' : 'Ask about today',
            bind: 'data.askQuestion',
          },
        ],
      },
      { type: 'text', text: { $: 'data.askAnswer' } },
      { type: 'text', text: { $: 'data.weeklyText' } },
      { type: 'text', text: { $: 'data.monthlyText' } },
      { type: 'text', text: { $: 'data.updatedAt' }, tone: 'muted' },
      {
        type: 'actions',
        items: [
          { label: zh ? '立即总结' : 'Summarize', action: 'summarize', style: 'primary' },
          { label: zh ? '生成周报' : 'Weekly', action: 'weekly' },
          { label: zh ? '生成月报' : 'Monthly', action: 'monthly' },
          { label: zh ? '刷新' : 'Refresh', action: 'refresh' },
        ],
      },
    ],
  }
}

function detailPanelView(key, zh) {
  const entry = findEntry(key)
  if (!entry) {
    return {
      v: 2,
      type: 'stack',
      title: zh ? '条目' : 'Item',
      children: [
        {
          type: 'callout',
          text: zh ? '这条记录已经不在最近 7 天的日报里。' : 'This item is no longer in the last 7 days of reports.',
          tone: 'info',
        },
        { type: 'actions', items: [{ label: zh ? '返回' : 'Back', action: 'close_detail' }] },
      ],
    }
  }
  const state = (readActions().items || {})[key] || {}
  const children = [
    { type: 'text', text: `${entry.latestDay || entry.day || ''} · ${itemLabelOf(entry)}`, tone: 'muted' },
    { type: 'text', text: entry.title || '', style: { size: 'title', weight: 'bold' } },
  ]
  if (entry.summary) children.push({ type: 'text', text: entry.summary })
  if (entry.action) children.push({ type: 'text', text: `下一步：${entry.action}`, tone: 'muted' })
  children.push({
    type: 'callout',
    text: `当前状态：${stateLabel(state)}${state.pinned ? ' · 置顶今日焦点' : ''}`,
    tone: state.status === 'done' ? 'good' : state.status === 'dismissed' ? 'warn' : 'info',
  })
  const origins = Array.isArray(entry.origins) ? entry.origins : []
  if (origins.length) {
    children.push({ type: 'text', text: `依据来源 ${origins.length} 条（点开看原文）`, tone: 'muted' })
    const rows = []
    for (const o of origins.slice(0, 5)) {
      const input = entry.inbox?.get?.(o.id)
      const text = String(input?.text || '').replace(/\s+/g, ' ').trim()
      const snippet = text.length > 200 ? `${text.slice(0, 200)}…` : text
      const subtitle = `${sourceName(o.source || input?.source)} · ${formatTime(o.createdAt || input?.createdAt)}${snippet ? ` · ${snippet}` : ''}`
      const row = { title: String(o.title || input?.title || '原始记录'), subtitle }
      if (o.id) row.action = { id: 'open_source_item', args: { id: o.id } }
      rows.push(row)
    }
    children.push({ type: 'list', items: rows })
  }
  children.push({
    type: 'actions',
    items: [
      { label: zh ? '完成' : 'Done', action: 'mark_done', style: 'primary' },
      { label: zh ? '推迟3天' : 'Snooze 3d', action: 'snooze_3' },
      { label: zh ? '推迟一周' : 'Snooze 7d', action: 'snooze_7' },
      { label: state.pinned ? (zh ? '取消置顶' : 'Unpin') : (zh ? '置顶' : 'Pin'), action: 'toggle_pin' },
    ],
  })
  children.push({
    type: 'actions',
    items: [
      { label: zh ? '误识别' : 'Dismiss', action: 'dismiss_item' },
      { label: zh ? '撤销' : 'Undo', action: 'undo_action' },
      { label: zh ? '返回' : 'Back', action: 'close_detail' },
    ],
  })
  if (entry.kind === 'candidate') {
    children.push({
      type: 'actions',
      items: [{ label: zh ? '制定学习计划' : 'Make study plan', action: 'plan_candidate' }],
    })
  }
  return { v: 2, type: 'stack', title: zh ? '条目详情' : 'Item detail', children }
}

function applyDetailAction(scope, patch, toast) {
  const key = getDetailKey(scope)
  if (!key) return { toast: '先打开一个条目' }
  const state = readActions()
  const cur = state.items[key] || { status: 'open', pinned: false }
  const prev = { status: cur.status || 'open', pinned: Boolean(cur.pinned) }
  if (cur.snoozeUntil) prev.snoozeUntil = cur.snoozeUntil
  const entry = findEntry(key)
  const next = { ...cur, ...patch, updatedAt: nowIso(), prev }
  if (!('status' in patch)) next.status = cur.status || 'open'
  if (entry) {
    next.kind = entry.kind
    next.day = entry.latestDay || entry.day || today()
    next.title = String(entry.title || '').slice(0, 160)
    next.sectionKey = entry.sectionKey || ''
    next.summary = String(entry.summary || '').slice(0, 240)
  }
  state.items[key] = next
  if (!writeActions(state)) return { toast: '保存失败，检查存储目录' }
  return [
    { type: 'patch', id: 'mind-daily', data: dailyData() },
    { type: 'refresh', id: 'mind-daily' },
    { toast },
  ]
}

// ------------------------------------------------------------ inbox search
const inboxQueries = new Map()
const inboxSelections = new Map()

function inboxQueryOf(scope) {
  return inboxQueries.get(detailKeyOf(scope)) || ''
}

function setInboxQuery(scope, value) {
  const key = detailKeyOf(scope)
  const text = String(value || '').trim()
  if (text) inboxQueries.set(key, text)
  else inboxQueries.delete(key)
}

function inboxSelectionOf(scope) {
  return inboxSelections.get(detailKeyOf(scope)) || ''
}

function setInboxSelection(scope, id) {
  const key = detailKeyOf(scope)
  if (id) inboxSelections.set(key, String(id))
  else inboxSelections.delete(key)
}

function findInboxItem(id) {
  if (id === undefined || id === null) return null
  return readInbox().find((it) => String(it.id) === String(id)) || null
}

function searchInboxItems(items, query) {
  const tokens = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
  if (!tokens.length) return []
  return items
    .filter((it) => {
      const hay = [it.title, it.text, it.source, sourceName(it.source), ...(Array.isArray(it.tags) ? it.tags : [])]
        .join(' ')
        .toLowerCase()
      return tokens.every((token) => hay.includes(token))
    })
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
}

function inboxRefreshEffects(scope) {
  return [
    { type: 'patch', id: 'mind-inbox', data: inboxData(scope) },
    { type: 'refresh', id: 'mind-inbox' },
  ]
}

function inboxPanelView(scope, caps) {
  const zh = !String(caps?.locale || '').startsWith('en')
  const id = inboxSelectionOf(scope)
  if (id) {
    const item = findInboxItem(id)
    if (!item) {
      return {
        v: 2,
        type: 'stack',
        title: zh ? '原文' : 'Original',
        children: [
          {
            type: 'callout',
            text: zh ? '这条记录已经不在收件库里了。' : 'This record is no longer in the inbox.',
            tone: 'info',
          },
          { type: 'actions', items: [{ label: zh ? '返回' : 'Back', action: 'back_inbox' }] },
        ],
      }
    }
    const text = String(item.text || '')
    const shown = text.length > 4000 ? `${text.slice(0, 4000)}…` : text
    const children = [
      {
        type: 'text',
        text: `${sourceName(item.source)} · ${formatTime(item.createdAt)}${item.kind ? ` · ${item.kind}` : ''}`,
        tone: 'muted',
      },
      { type: 'text', text: item.title || (zh ? '未命名记录' : 'Untitled'), style: { size: 'title', weight: 'bold' } },
      { type: 'text', text: shown || (zh ? '（没有正文）' : '(no text)') },
    ]
    if (item.url) children.push({ type: 'text', text: `链接：${item.url}`, tone: 'muted' })
    if (Array.isArray(item.tags) && item.tags.length) {
      children.push({ type: 'text', text: `标签：${item.tags.join('、')}`, tone: 'muted' })
    }
    children.push({
      type: 'actions',
      items: [
        { label: zh ? '复制全文' : 'Copy text', action: 'copy_item' },
        { label: zh ? '返回' : 'Back', action: 'back_inbox' },
      ],
    })
    return { v: 2, type: 'stack', title: zh ? '原文' : 'Original', children }
  }
  return {
    v: 2,
    type: 'stack',
    title: zh ? '收件箱' : 'Inbox',
    children: [
      { type: 'metric', label: zh ? '累计记录' : 'Total', value: { $: 'data.total' } },
      {
        type: 'form',
        submit: 'search',
        submitLabel: zh ? '搜索' : 'Search',
        children: [
          {
            type: 'textField',
            label: zh ? '搜索标题、正文、标签或来源' : 'Search title, text, tags or source',
            bind: 'data.query',
          },
        ],
      },
      { type: 'text', text: { $: 'data.note' }, tone: 'muted' },
      { type: 'list', items: { $: 'data.rows' } },
      {
        type: 'actions',
        items: [
          { label: zh ? '立即采集' : 'Collect', action: 'collect', style: 'primary' },
          { label: zh ? '刷新' : 'Refresh', action: 'refresh' },
          { label: zh ? '清除搜索' : 'Clear search', action: 'clear_search' },
        ],
      },
    ],
  }
}

function runPython(args, timeoutMs = 55_000, input) {
  return new Promise((resolve, reject) => {
    let out = ''
    let err = ''
    let done = false
    const child = spawn('python3', [SCRIPT, ...args], {
      cwd: '/root/DSH/daily-mind',
      env: { ...process.env, DAILY_MIND_DIR: BASE_DIR },
    })
    const timer = setTimeout(() => {
      if (!done) {
        done = true
        child.kill('SIGKILL')
        reject(new Error('执行超时'))
      }
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      out += String(chunk)
    })
    child.stderr.on('data', (chunk) => {
      err += String(chunk)
    })
    child.on('error', (e) => {
      if (done) return
      done = true
      clearTimeout(timer)
      reject(e)
    })
    if (input !== undefined) {
      try {
        child.stdin.on('error', () => {})
        child.stdin.write(typeof input === 'string' ? input : JSON.stringify(input))
        child.stdin.end()
      } catch {
        // 后台可能很快退出，忽略写入错误
      }
    }
    child.on('close', (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (code === 0) resolve(out)
      else reject(new Error((err || out || `退出码 ${code}`).trim().slice(0, 300)))
    })
  })
}

function startDaemon() {
  try {
    const child = spawn('/bin/bash', [ENSURE_HELPER], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, DAILY_MIND_DIR: BASE_DIR },
    })
    child.unref()
    return true
  } catch {
    return false
  }
}

function startCollect(only) {
  try {
    const args = [SCRIPT, 'collect']
    if (Array.isArray(only) && only.length) args.push('--only', ...only)
    const child = spawn('python3', args, {
      cwd: '/root/DSH/daily-mind',
      env: { ...process.env, DAILY_MIND_DIR: BASE_DIR },
      detached: true,
      stdio: 'ignore',
    })
    child.unref()
    return true
  } catch {
    return false
  }
}

export function apply(ctx) {
  ctx.inject(['dshGo'], (ctx) => {
    // 手动把输入框里的想法存进收件库
    ctx.dshGo.on('mind-save-draft', (scope) => {
      const text = String(scope.draft || '').trim()
      if (!text) return { toast: '输入框里还没有文字' }
      const result = appendItem({ source: 'manual', kind: 'thought', text })
      if (result.ok) return { toast: '已存入今日灵感库' }
      if (result.reason === 'duplicate') return { toast: '这条已经在灵感库里了' }
      return { toast: '保存失败，检查存储目录' }
    })

    // 长按助手回复，把内容存入收件库
    ctx.dshGo.on('mind-save-message', (scope) => {
      const text = String(scope.message || '').trim()
      if (!text) return { toast: '没有可保存的文字' }
      const result = appendItem({ source: 'manual', kind: 'note', text })
      if (result.ok) return { toast: '已存入灵感库' }
      if (result.reason === 'duplicate') return { toast: '这条已经存过了' }
      return { toast: '保存失败，检查存储目录' }
    })

    // 输入框上方状态条：今日条数 + 点开今日面板 + 保活后台服务
    ctx.dshGo.strip('mind-today', (scope, emit, caps) => {
      const zh = !String(caps?.locale || '').startsWith('en')
      const tick = () => {
        try {
          const day = today()
          const count = readInbox().filter((it) => {
            const t = Date.parse(it.createdAt || '')
            if (!Number.isFinite(t)) return false
            const localDate = new Intl.DateTimeFormat('en-CA', {
              timeZone: TZ,
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
            }).format(new Date(t))
            return localDate === day
          }).length
          let review = 0
          try {
            review = reviewQueue().length
          } catch {
            review = 0
          }
          const base = zh ? `今日大脑：${count} 条` : `Mind today: ${count}`
          const text = review
            ? zh
              ? `${base} · ${review} 回顾`
              : `${base} · ${review} review`
            : base
          emit({ text: text.slice(0, 24), icon: 'lightbulb' })
        } catch {
          emit({ text: zh ? '今日大脑' : 'Daily mind', icon: 'lightbulb' })
        }
      }
      tick()
      startDaemon()
      const timer = setInterval(tick, 60_000)
      const keepAlive = setInterval(startDaemon, 5 * 60_000)
      return () => {
        clearInterval(timer)
        clearInterval(keepAlive)
      }
    })

    // 今日总结面板
    ctx.dshGo.panel('mind-daily', {
      view: (scope, caps) => dailyPanelView(scope, caps),
      data: (scope, emit) => {
        emit(dailyData())
        return () => {}
      },
      actions: {
        summarize: () => ({
          pending: { label: '正在采集并总结', timeoutMs: 60_000 },
          result: async () => {
            try {
              await runPython(['summarize', '--no-collect'])
              return { type: 'patch', id: 'mind-daily', data: dailyData(), toast: '今日总结已生成' }
            } catch (err) {
              return { toast: `总结失败：${String(err?.message || err).slice(0, 28)}` }
            }
          },
        }),
        refresh: () => [
          { type: 'patch', id: 'mind-daily', data: dailyData() },
          { type: 'refresh', id: 'mind-daily' },
        ],
        weekly: () => ({
          pending: { label: '正在生成周报', timeoutMs: 60_000 },
          result: async () => {
            try {
              await runPython(['weekly', '--days', '7'], 50_000)
              return { type: 'patch', id: 'mind-daily', data: dailyData(), toast: '周报已生成' }
            } catch (err) {
              return { toast: `周报生成失败：${String(err?.message || err).slice(0, 24)}` }
            }
          },
        }),
        monthly: () => ({
          pending: { label: '正在生成月报', timeoutMs: 60_000 },
          result: async () => {
            try {
              await runPython(['weekly', '--days', '30'], 50_000)
              return { type: 'patch', id: 'mind-daily', data: dailyData(), toast: '月报已生成' }
            } catch (err) {
              return { toast: `月报生成失败：${String(err?.message || err).slice(0, 24)}` }
            }
          },
        }),
        ask: (scope, event) => {
          const question = String(formValues(event).askQuestion || '').trim()
          if (!question) return { toast: '先写一个问题' }
          return {
            pending: { label: '正在查今天的记录', timeoutMs: 45_000 },
            result: async () => {
              try {
                const out = await runPython(['ask'], 40_000, { question })
                let data = null
                try {
                  data = JSON.parse(String(out || '').trim())
                } catch {
                  data = null
                }
                if (data && data.ok === false) {
                  return { toast: `没答上：${String(data.error || '模型没有返回').slice(0, 26)}` }
                }
                return { type: 'patch', id: 'mind-daily', data: dailyData(), toast: '已回答' }
              } catch (err) {
                return { toast: `提问失败：${String(err?.message || err).slice(0, 24)}` }
              }
            },
          }
        },
        open_detail: (scope, event) => {
          const key = String(eventArgs(event).key || '')
          if (!key) return { toast: '没有找到条目' }
          setDetailKey(scope, key)
          return { type: 'refresh', id: 'mind-daily' }
        },
        close_detail: (scope) => {
          setDetailKey(scope, '')
          return { type: 'refresh', id: 'mind-daily' }
        },
        open_source_item: (scope, event) => {
          const id = String(eventArgs(event).id || '')
          if (!id || !findInboxItem(id)) return { toast: '这条原始记录已经不在收件库里' }
          setInboxSelection(scope, id)
          return { open: 'panel:mind-inbox' }
        },
        mark_done: (scope) => applyDetailAction(scope, { status: 'done', pinned: false }, '已完成'),
        snooze_3: (scope) =>
          applyDetailAction(
            scope,
            { status: 'snoozed', pinned: false, snoozeUntil: new Date(Date.now() + 3 * 86400000).toISOString() },
            '已推迟 3 天',
          ),
        snooze_7: (scope) =>
          applyDetailAction(
            scope,
            { status: 'snoozed', pinned: false, snoozeUntil: new Date(Date.now() + 7 * 86400000).toISOString() },
            '已推迟一周',
          ),
        toggle_pin: (scope) => {
          const key = getDetailKey(scope)
          if (!key) return { toast: '先打开一个条目' }
          const state = readActions().items?.[key] || {}
          return applyDetailAction(
            scope,
            { pinned: !state.pinned },
            state.pinned ? '已取消置顶' : '已置顶今日焦点',
          )
        },
        dismiss_item: (scope) => applyDetailAction(scope, { status: 'dismissed', pinned: false }, '已标记误识别'),
        undo_action: (scope) => {
          const key = getDetailKey(scope)
          if (!key) return { toast: '先打开一个条目' }
          const state = readActions()
          const cur = state.items[key]
          if (!cur || !cur.prev) return { toast: '没有可撤销的操作' }
          const prev = cur.prev
          const restored = { ...cur, status: prev.status || 'open', pinned: Boolean(prev.pinned), updatedAt: nowIso() }
          if (prev.snoozeUntil) restored.snoozeUntil = prev.snoozeUntil
          else delete restored.snoozeUntil
          delete restored.prev
          state.items[key] = restored
          if (!writeActions(state)) return { toast: '保存失败，检查存储目录' }
          return [
            { type: 'patch', id: 'mind-daily', data: dailyData() },
            { type: 'refresh', id: 'mind-daily' },
            { toast: '已撤销上一步' },
          ]
        },
        study_next: (scope, event) => {
          const args = eventArgs(event)
          const topic = String(args.topic || '').trim()
          const node = String(args.node || '').trim()
          if (!topic || !node) return { toast: '找不到这个学习节点' }
          const text = `请用 teach 的方法教我《${topic}》里的节点「${node}」。学习方式优先看视频：先找 1–2 个最值得看的视频（B站/YouTube 等，给出标题、链接、时长和看哪几段），我挑好后再按「看视频 → 复述或做小练习 → 写笔记」来学；笔记写入 curriculum/${topic}/notes/${node}.md，资料在 materials/${topic}/。`
          return { insert: text.slice(0, 2000), toast: '已放进输入框，视频优先' }
        },
        plan_candidate: (scope, event) => {
          const args = eventArgs(event)
          let title = String(args.title || '').trim()
          let goal = String(args.goal || '').trim()
          let why = String(args.why || '').trim()
          if (!title) {
            const entry = findEntry(getDetailKey(scope))
            if (entry && entry.kind === 'candidate') {
              title = entry.title
              goal = entry.summary
              why = entry.action
            }
          }
          if (!title) return { toast: '没有找到学习主题' }
          const text = `请用 teach 流程帮我制定学习计划：《${title}》。${goal ? `目标：${goal}。` : ''}${why ? `起因：${why}。` : ''}学习方式优先看视频：每个节点先给 1–2 个视频（搜索 B站/YouTube，给出标题、链接、时长和看哪几段）；先做摸底并出节点依赖图让我确认，视频资料放在 plan.md 的「视频资料」区或节点笔记里，不要改动学习空间面板能解析的节点标题。先调用 learn_guide 和 learn_status。`
          return { insert: text.slice(0, 2000), toast: '已放进输入框，确认后发送' }
        },
      },
    })

    // 收件箱面板
    ctx.dshGo.panel('mind-inbox', {
      view: (scope, caps) => inboxPanelView(scope, caps),
      data: (scope, emit) => {
        emit(inboxData(scope))
        return () => {}
      },
      actions: {
        collect: () => {
          const ok = startCollect()
          return { toast: ok ? '正在后台采集，稍后刷新' : '启动采集失败' }
        },
        refresh: (scope) => inboxRefreshEffects(scope),
        search: (scope, event) => {
          const values = formValues(event)
          setInboxQuery(scope, values.query ?? '')
          setInboxSelection(scope, '')
          return inboxRefreshEffects(scope)
        },
        clear_search: (scope) => {
          setInboxQuery(scope, '')
          return inboxRefreshEffects(scope)
        },
        open_item: (scope, event) => {
          const id = eventId(event)
          if (!id || !findInboxItem(id)) return { toast: '找不到这条记录' }
          setInboxSelection(scope, id)
          return { type: 'refresh', id: 'mind-inbox' }
        },
        back_inbox: (scope) => {
          setInboxSelection(scope, '')
          return { type: 'refresh', id: 'mind-inbox' }
        },
        copy_item: (scope) => {
          const item = findInboxItem(inboxSelectionOf(scope))
          if (!item) return { toast: '先打开一条记录' }
          return { copy: String(item.text || '').slice(0, 8000), toast: '已复制全文' }
        },
      },
    })

    // 采集源列表：顶部＋添加软件，点已有软件进入编辑
    ctx.dshGo.panel('mind-sources', {
      view: (scope, caps) => sourcesView(caps),
      data: (scope, emit) => {
        emit(sourcesPanelData())
        return () => {}
      },
      actions: {
        open_source: (scope, event) => {
          const id = eventId(event)
          if (!id || !startEditSource(id)) return { toast: '没有找到这个采集源' }
          return { open: 'panel:mind-source-edit' }
        },
        add_software: () => {
          if (!startAddSoftwareFlow()) return { toast: '软件目录读取失败' }
          return { open: 'panel:mind-source-edit' }
        },
        collect_all: () => {
          const ok = startCollect()
          return { toast: ok ? '正在后台采集' : '启动采集失败' }
        },
        refresh: () => ({ type: 'refresh', id: 'mind-sources' }),
        save_summary_time: (scope, event) => {
          const values = formValues(event)
          const summaryTime = String(values.summaryTime || '').trim()
          if (!summaryTime) return { toast: '请先填总结时间' }
          try {
            runPythonSync(['set-summary-time'], { summaryTime })
            return { type: 'patch', id: 'mind-sources', data: sourcesPanelData(), toast: '总结时间已保存' }
          } catch (error) {
            return { toast: `保存失败：${shortError(error, 28)}` }
          }
        },
      },
    })

    // 添加/编辑来源：由采集源面板带 editState 打开
    ctx.dshGo.panel('mind-source-edit', {
      view: (scope, caps) => editView(caps),
      data: (scope, emit) => {
        emit(editPanelData())
        return () => {}
      },
      actions: {
        choose_software: (scope, event) => {
          const type = String(eventArgs(event).type || '')
          if (!type || !startAddSource(type)) return { toast: '没有这个软件类型' }
          return { type: 'refresh', id: 'mind-source-edit' }
        },
        request_software: () => ({
          insert: '请帮我把这个软件接入每日大脑：\n软件名：\n要采集的内容（例如收藏/稍后再看/历史记录）：\n主号还是分身：\n想多久采集一次：',
          toast: '已回到对话框，填好发送',
        }),
        save_source: (scope, event) => {
          if (!editState) return { toast: '没有正在编辑的软件' }
          try {
            runPythonSync(['source-save'], sourcePayloadFromValues(formValues(event)))
            editState = null
            return [
              { type: 'patch', id: 'mind-sources', data: sourcesPanelData() },
              { open: 'panel:mind-sources', toast: '已保存' },
            ]
          } catch (error) {
            return { toast: `保存失败：${shortError(error, 28)}` }
          }
        },
        delete_source: (scope, event) => {
          if (!editState || editState.isNew) return { toast: '没有可删除的来源' }
          if (!eventConfirmed(event)) return { toast: '已取消' }
          try {
            runPythonSync(['source-delete'], { id: editState.id })
            editState = null
            return [
              { type: 'patch', id: 'mind-sources', data: sourcesPanelData() },
              { open: 'panel:mind-sources', toast: '已删除' },
            ]
          } catch (error) {
            return { toast: `删除失败：${shortError(error, 28)}` }
          }
        },
        collect_source: () => {
          if (!editState || editState.isNew) return { toast: '先保存软件' }
          const ok = startCollect([editState.id])
          return { toast: ok ? '正在后台采集' : '启动采集失败' }
        },
        back: () => {
          editState = null
          return [
            { type: 'patch', id: 'mind-sources', data: sourcesPanelData() },
            { open: 'panel:mind-sources' },
          ]
        },
      },
    })
  })
}
