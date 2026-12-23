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

function dailyData() {
  const day = today()
  const daily = readDaily(day)
  if (!daily) {
    return {
      itemCount: '—',
      summary: `今天（${day}）的总结还没生成。点「立即总结」或等中午 12 点的定时总结。`,
      rowsNote: '',
      rows: [],
      updatedAt: '',
    }
  }
  const rows = []
  for (const section of daily.sections || []) {
    for (const item of section.items || []) {
      rows.push({
        title: `【${section.title}】${item.title}`,
        subtitle: item.action ? `${item.summary} · 下一步：${item.action}` : item.summary,
      })
      if (rows.length >= 40) break
    }
    if (rows.length >= 40) break
  }
  const extra = []
  if (daily.highlights?.length) extra.push(`亮点：${daily.highlights.join('；')}`)
  if (daily.todos?.length) extra.push(`待办：${daily.todos.join('；')}`)
  return {
    itemCount: `${daily.itemCount ?? 0} 条`,
    summary: daily.summary || '（模型没有给出总结）',
    rowsNote: extra.join('\n') || (daily.error ? `注意：${daily.error}` : ''),
    rows,
    updatedAt: `生成于 ${formatTime(daily.generatedAt)}`,
  }
}

function inboxData() {
  const items = readInbox()
  const rows = []
  const sourceNames = {
    dsh: 'DSH Go',
    dedao: '得到大脑',
    deepseek: 'DeepSeek',
    grok: 'Grok',
    douyin: '抖音2',
    manual: '手动',
  }
  for (const item of items.slice(-40).reverse()) {
    const source = sourceNames[item.source] || item.source
    rows.push({
      title: item.title || '未命名记录',
      subtitle: `${source} · ${formatTime(item.createdAt)}`,
    })
  }
  return {
    total: `${items.length} 条`,
    rows,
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

function runPython(args, timeoutMs = 55_000) {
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
          emit(zh ? { text: `今日大脑：${count} 条`, icon: 'lightbulb' } : { text: `Mind today: ${count}`, icon: 'lightbulb' })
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
      view: (scope, caps) => {
        const zh = !String(caps?.locale || '').startsWith('en')
        return {
          type: 'stack',
          title: zh ? '今日大脑' : "Today's mind",
          children: [
            { type: 'metric', label: zh ? '今日记录' : 'Items', value: { $: 'data.itemCount' } },
            { type: 'text', text: { $: 'data.summary' } },
            { type: 'text', text: { $: 'data.rowsNote' }, tone: 'muted' },
            { type: 'list', items: { $: 'data.rows' } },
            { type: 'text', text: { $: 'data.updatedAt' }, tone: 'muted' },
            {
              type: 'actions',
              items: [
                { label: zh ? '立即总结' : 'Summarize', action: 'summarize', style: 'primary' },
                { label: zh ? '刷新' : 'Refresh', action: 'refresh' },
              ],
            },
          ],
        }
      },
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
        refresh: () => ({ type: 'refresh', id: 'mind-daily' }),
      },
    })

    // 收件箱面板
    ctx.dshGo.panel('mind-inbox', {
      view: (scope, caps) => {
        const zh = !String(caps?.locale || '').startsWith('en')
        return {
          type: 'stack',
          title: zh ? '收件箱' : 'Inbox',
          children: [
            { type: 'metric', label: zh ? '累计记录' : 'Total', value: { $: 'data.total' } },
            { type: 'list', items: { $: 'data.rows' } },
            {
              type: 'actions',
              items: [
                { label: zh ? '立即采集' : 'Collect', action: 'collect', style: 'primary' },
                { label: zh ? '刷新' : 'Refresh', action: 'refresh' },
              ],
            },
          ],
        }
      },
      data: (scope, emit) => {
        emit(inboxData())
        return () => {}
      },
      actions: {
        collect: () => {
          const ok = startCollect()
          return { toast: ok ? '正在后台采集，稍后刷新' : '启动采集失败' }
        },
        refresh: () => ({ type: 'refresh', id: 'mind-inbox' }),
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
            return { open: 'panel:mind-sources', toast: '已保存' }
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
            return { open: 'panel:mind-sources', toast: '已删除' }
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
          return { open: 'panel:mind-sources' }
        },
      },
    })
  })
}
