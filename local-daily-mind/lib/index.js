// 每日大脑：dsh-go 原生插件。运行时在 DSH 引擎（Node），App 只负责画清单与视图。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const name = 'local-daily-mind'

const BASE_DIR = process.env.DAILY_MIND_DIR || '/sdcard/Download/DSH-Go/DailyMind'
const INBOX_PATH = path.join(BASE_DIR, 'inbox.jsonl')
const DAILY_DIR = path.join(BASE_DIR, 'daily')
const STATUS_PATH = path.join(BASE_DIR, 'status.json')
const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))
const BUNDLED_BACKEND = path.resolve(PLUGIN_DIR, '..', 'backend')
const SCRIPT = process.env.DAILY_MIND_SCRIPT
  || (fs.existsSync(path.join(BUNDLED_BACKEND, 'daily_mind.py'))
    ? path.join(BUNDLED_BACKEND, 'daily_mind.py')
    : '/root/DSH/daily-mind/daily_mind.py')
const ENSURE_HELPER = process.env.DAILY_MIND_ENSURE
  || (fs.existsSync(path.join(BUNDLED_BACKEND, 'ensure_daemon.sh'))
    ? path.join(BUNDLED_BACKEND, 'ensure_daemon.sh')
    : '/root/DSH/daily-mind/ensure_daemon.sh')
const ENGINE_DIR = path.dirname(SCRIPT)
const TZ = 'Asia/Shanghai'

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
  for (const item of items.slice(-40).reverse()) {
    const source = item.source === 'dsh' ? 'DSH Go' : item.source === 'dedao' ? '得到大脑' : item.source === 'manual' ? '手动' : item.source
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
  return { items, note: '来源开关与采集频率由 config.json 控制；状态来自 status.json。' }
}

function runPython(args, timeoutMs = 55_000) {
  return new Promise((resolve, reject) => {
    let out = ''
    let err = ''
    let done = false
    const child = spawn('python3', [SCRIPT, ...args], {
      cwd: ENGINE_DIR,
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
      cwd: path.dirname(ENSURE_HELPER),
      env: { ...process.env, DAILY_MIND_DIR: BASE_DIR },
    })
    child.unref()
    return true
  } catch {
    return false
  }
}

function startCollect() {
  try {
    const child = spawn('python3', [SCRIPT, 'collect'], {
      cwd: ENGINE_DIR,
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

    // 采集状态面板
    ctx.dshGo.panel('mind-status', {
      view: (scope, caps) => {
        const zh = !String(caps?.locale || '').startsWith('en')
        return {
          type: 'stack',
          title: zh ? '采集状态' : 'Collection status',
          children: [
            { type: 'keyValue', items: { $: 'data.items' } },
            { type: 'callout', text: { $: 'data.note' }, tone: 'info' },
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
        emit(statusData())
        return () => {}
      },
      actions: {
        collect: () => {
          const ok = startCollect()
          return { toast: ok ? '正在后台采集，稍后刷新' : '启动采集失败' }
        },
        refresh: () => ({ type: 'refresh', id: 'mind-status' }),
      },
    })
  })
}
