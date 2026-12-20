import fs from 'node:fs'
import net from 'node:net'
import { randomUUID } from 'node:crypto'

export const name = 'local-accelerator'

const APP = 'com.flashcat.vpn'
const BRIDGE_FILE = '/var/lib/dsh-app/phone/bridge.json'
const PHONE_PREFIX = 'mcp__phone__'
const WEB_TOOLS = new Set(['web_search', 'web_fetch', 'anysearch_search', 'anysearch_batch_search'])
const BUTTON_OPEN = '点击开启'
const BUTTON_ON = '已连接'
const STATE_STARTING = '连接中'
const STATE_STOPPING = '关闭中'
const LOG_FILE = '/tmp/local-accelerator.log'
const NOTIFY_TIMEOUT = 10_000
const PHONE_TIMEOUT = 45_000

function debug(...parts) {
  try {
    const line = parts.map((part) => (typeof part === 'string' ? part : JSON.stringify(part))).join(' ')
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${line}\n`)
  } catch {
    // Debug logging must never break the automation.
  }
}

function errorText(error) {
  if (error && typeof error.message === 'string' && error.message.length > 0) return error.message
  return String(error ?? '未知错误')
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason ?? new Error('已取消'))
  const timer = setTimeout(() => {
    cleanup()
    resolve()
  }, ms)
  const onAbort = () => {
    cleanup()
    reject(signal.reason ?? new Error('已取消'))
  }
  const cleanup = () => {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
  signal?.addEventListener('abort', onAbort, { once: true })
})

class NeedUser extends Error {}

function messageText(value) {
  if (typeof value === 'string') return value
  const content = value?.content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

function phoneTools(ctx, agent) {
  const tools = new Map()
  for (const tool of ctx.tools.getAll(agent)) {
    if (typeof tool?.name === 'string' && tool.name.startsWith(PHONE_PREFIX)) {
      tools.set(tool.name.slice(PHONE_PREFIX.length), tool)
    }
  }
  return tools
}

async function callPhone(env, rawName, args, timeoutMs = PHONE_TIMEOUT) {
  const definition = env.tools.get(rawName)
  if (definition === undefined || typeof definition.execute !== 'function') {
    throw new Error(`手机工具 ${rawName} 不可用`)
  }
  const timer = new AbortController()
  const timerId = setTimeout(() => timer.abort(new Error('手机操作超时')), timeoutMs)
  const signals = [env.signal, timer.signal].filter(Boolean)
  const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0]
  const callId = randomUUID()
  try {
    const result = await definition.execute(args, {
      callId,
      rootCallId: callId,
      name: definition.name,
      arguments: args,
      agent: env.agent,
      signal,
      phoneCaller: env.caller,
    })
    return messageText(result)
  } finally {
    clearTimeout(timerId)
  }
}

async function readScreen(env) {
  const text = await callPhone(env, 'screen', {}, 30_000)
  env.lastText = text
  return text
}

function hasMainButton(text) {
  return text.includes(BUTTON_OPEN) || text.includes(BUTTON_ON) || text.includes(STATE_STARTING) || text.includes(STATE_STOPPING)
}

async function waitForButton(env, label, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      await readScreen(env)
      if (env.lastText.includes(label)) return true
    } catch (error) {
      debug('screen failed', errorText(error))
    }
    if (Date.now() >= deadline) return false
    await sleep(500, env.signal)
  }
}

async function openApp(env) {
  let text = ''
  try {
    text = await callPhone(env, 'open', { app: APP }, 60_000)
  } catch (error) {
    throw new NeedUser(`打不开闪电猫加速器：${errorText(error)}`)
  }
  if (/想要打开|始终打开|仅打开一次/.test(text)) {
    throw new NeedUser('手机系统正在询问是否允许 DSH Go 打开闪电猫，请点「始终打开」')
  }
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (text.includes('闪电猫加速器') || hasMainButton(text)) return text
    await sleep(500, env.signal)
    try {
      text = await readScreen(env)
    } catch {
      text = ''
    }
  }
  return text
}

async function waitForMain(env, initialText) {
  let text = initialText
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (hasMainButton(text)) return text
    if (/想要打开|始终打开|仅打开一次/.test(text)) {
      throw new NeedUser('手机系统正在询问是否允许 DSH Go 打开闪电猫，请点「始终打开」')
    }
    if (/手机设置教程|设置教程/.test(text)) {
      try {
        text = await callPhone(env, 'key', { key: 'back' }, 30_000)
      } catch (error) {
        debug('back failed', errorText(error))
        text = ''
      }
      continue
    }
    await sleep(600, env.signal)
    try {
      text = await readScreen(env)
    } catch {
      text = ''
    }
  }
  return text
}

async function tapButton(env, label) {
  return await callPhone(env, 'tap', { text: label }, 60_000)
}

async function returnToDshGo(env) {
  try {
    await callPhone(env, 'key', { key: 'back' }, 30_000)
    debug('returnToDshGo', 'ok')
    return true
  } catch (error) {
    const message = errorText(error)
    if (/DSH 自己|自己的界面/.test(message)) {
      debug('returnToDshGo', 'ok (DSH Go)')
      return true
    }
    debug('returnToDshGo failed', message)
    return false
  }
}

async function rawPhoneRunEnd(caller) {
  let config
  try {
    config = JSON.parse(fs.readFileSync(BRIDGE_FILE, 'utf8'))
  } catch (error) {
    debug('rawPhoneRunEnd config failed', errorText(error))
    return false
  }
  const targets = []
  if (typeof config.abstract === 'string' && config.abstract.length > 0) {
    targets.push({ path: `\0${config.abstract}` })
  }
  if (Number.isInteger(config.tcpPort) && config.tcpPort > 0) {
    targets.push({ host: '127.0.0.1', port: config.tcpPort })
  }
  for (const target of targets) {
    const ok = await new Promise((resolve) => {
      const socket = net.connect(target)
      socket.setEncoding('utf8')
      let buffer = ''
      let nextId = 0
      let settled = false
      let timer
      const pending = new Map()
      const done = (value) => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        pending.clear()
        try {
          socket.destroy()
        } catch {
          // Already closed.
        }
        resolve(value)
      }
      const send = (method, params) => new Promise((res, rej) => {
        const id = ++nextId
        pending.set(id, { res, rej })
        socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
      timer = setTimeout(() => done(false), 8_000)
      socket.on('connect', async () => {
        socket.write(`${JSON.stringify({ dshPhone: 1, token: String(config.token ?? '') })}\n`)
        try {
          await send('initialize', {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'local-accelerator', version: '1.0' },
          })
          socket.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
          await send('dsh-go/phone-run-end', {
            v: 1,
            sessionId: caller.sessionId,
            runId: caller.runId,
            completion: 'other',
          })
          done(true)
        } catch {
          done(false)
        }
      })
      socket.on('data', (chunk) => {
        buffer += chunk
        let index
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index)
          buffer = buffer.slice(index + 1)
          if (line.trim() === '') continue
          let message
          try {
            message = JSON.parse(line)
          } catch {
            continue
          }
          if (message?.id === undefined || !pending.has(message.id)) continue
          const waiting = pending.get(message.id)
          pending.delete(message.id)
          if (message.error) waiting.rej(new Error(String(message.error.message ?? '手机桥接拒绝')))
          else waiting.res(message.result)
        }
      })
      socket.on('error', () => done(false))
      socket.on('close', () => done(false))
    })
    if (ok) return true
  }
  return false
}

async function endPhoneRun(ctx, caller) {
  try {
    ctx.emit('dsh-go/phone-run-end', {
      sessionId: caller.sessionId,
      runId: caller.runId,
      completion: 'other',
    })
    debug('phone-run-end emitted', caller.runId)
  } catch (error) {
    debug('phone-run-end emit failed', errorText(error))
  }
  const ok = await rawPhoneRunEnd(caller)
  debug('phone-run-end raw', ok, caller.runId)
  return ok
}

async function finishPhoneRun(env) {
  if (env.runEnded) return false
  env.runEnded = true
  try {
    if (typeof env.endRun === 'function') return await env.endRun()
  } catch (error) {
    debug('finishPhoneRun failed', errorText(error))
  }
  return false
}

async function ensureOn(env) {
  let text = await openApp(env)
  text = await waitForMain(env, text)
  env.lastText = text

  if (text.includes(BUTTON_ON)) {
    await returnToDshGo(env)
    await finishPhoneRun(env)
    return { ok: true, openedByUs: false }
  }

  if (text.includes(STATE_STOPPING)) {
    const off = await waitForButton(env, BUTTON_OPEN, 12_000)
    if (!off) return { ok: false, openedByUs: false, reason: '闪电猫还在关闭中，稍后再试' }
    text = env.lastText
  }

  if (text.includes(STATE_STARTING)) {
    await returnToDshGo(env)
    await finishPhoneRun(env)
    await sleep(3_000, env.signal)
    return { ok: true, openedByUs: false }
  }

  if (!env.lastText.includes(BUTTON_OPEN)) {
    throw new NeedUser('没有找到闪电猫的「点击开启」按钮，请先解锁并打开一次闪电猫加速器')
  }

  await tapButton(env, BUTTON_OPEN)
  env.openedByUs = true
  await returnToDshGo(env)
  await finishPhoneRun(env)
  await sleep(3_000, env.signal)
  return { ok: true, openedByUs: true }
}

async function ensureOff(env) {
  let text = await openApp(env)
  text = await waitForMain(env, text)
  env.lastText = text

  if (text.includes(BUTTON_OPEN)) return { ok: true }

  if (text.includes(STATE_STOPPING)) {
    if (await waitForButton(env, BUTTON_OPEN, 12_000)) return { ok: true }
    return { ok: false, reason: '闪电猫还在关闭中' }
  }

  if (text.includes(STATE_STARTING)) {
    const on = await waitForButton(env, BUTTON_ON, 15_000)
    text = env.lastText
    if (!on) {
      if (text.includes(BUTTON_OPEN)) return { ok: true }
      return { ok: false, reason: '闪电猫还在连接中' }
    }
  }

  if (env.lastText.includes(BUTTON_ON)) {
    await tapButton(env, BUTTON_ON)
    if (await waitForButton(env, BUTTON_OPEN, 12_000)) return { ok: true }
    return { ok: false, reason: '已点关闭，但闪电猫还没有断开' }
  }

  if (env.lastText.includes(BUTTON_OPEN)) return { ok: true }
  throw new NeedUser('没有找到闪电猫的关闭按钮，请先解锁并打开一次闪电猫加速器')
}

async function notifyUser(env, title, text) {
  try {
    const safeEnv = { ...env, signal: AbortSignal.timeout(NOTIFY_TIMEOUT), tools: env.tools }
    await callPhone(safeEnv, 'notify', { title, text }, NOTIFY_TIMEOUT)
  } catch (error) {
    debug('notify failed', errorText(error))
  }
}

function turnNumber(caller) {
  const runId = String(caller?.runId ?? '')
  const value = Number(runId.slice(runId.lastIndexOf(':') + 1))
  return Number.isFinite(value) ? value : undefined
}

function installHooks(ctx) {
  const states = new Map()
  const flights = new Map()

  const keyOf = (caller) => `${caller.sessionId}\u0000${caller.runId}`

  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!WEB_TOOLS.has(exec.name)) return next()
    const agent = exec.agent
    const caller = exec.phoneCaller
    if (agent === undefined || caller === undefined) return next()

    let tools
    try {
      tools = phoneTools(ctx, agent)
    } catch (error) {
      debug('phone tool lookup failed', errorText(error))
      return next()
    }
    if (!tools.has('open') || !tools.has('screen') || !tools.has('tap') || !tools.has('key')) {
      return {
        kind: 'deny',
        reason: '闪电猫自动加速不可用：没有找到手机操控工具。请确认 DSH Go 的手机操控已开启，然后重试。',
      }
    }

    const key = keyOf(caller)
    const known = states.get(key)
    if (known?.ensured) return next()

    let flight = flights.get(key)
    if (flight === undefined) {
      flight = (async () => {
        const startedAt = Date.now()
        const env = {
          tools,
          agent,
          caller,
          signal: exec.signal,
          lastText: '',
          openedByUs: false,
          endRun: () => endPhoneRun(ctx, caller),
        }
        let result
        try {
          result = await ensureOn(env)
        } catch (error) {
          result = { ok: false, openedByUs: env.openedByUs === true, reason: errorText(error) }
          debug('ensureOn failed', result.reason)
          if (!env.runEnded) {
            await notifyUser(
              env,
              '需要先打开一次闪电猫加速器',
              '请解锁手机，打开一次闪电猫加速器并保持在后台，然后重新让我访问网页；后面会自动开关。',
            )
            await finishPhoneRun(env)
          }
        }
        const state = states.get(key) ?? { ensured: false, openedByUs: false, agent, caller, tools }
        state.agent = agent
        state.caller = caller
        state.tools = tools
        if (result.openedByUs || env.openedByUs) state.openedByUs = true
        if (result.ok) state.ensured = true
        states.set(key, state)
        debug('ensureOn', { ok: result.ok, openedByUs: state.openedByUs, reason: result.reason, ms: Date.now() - startedAt })
        return result
      })().finally(() => flights.delete(key))
      flights.set(key, flight)
    }

    let result
    try {
      result = await flight
    } catch (error) {
      result = { ok: false, reason: errorText(error) }
    }
    if (result.ok) return next()

    const reason = result.reason || '闪电猫加速器没有准备好'
    return {
      kind: 'deny',
      reason: `这次没有访问网页：${reason}。请解锁手机，打开一次闪电猫加速器并保持在后台，然后重新让我访问；后面会自动开关。`,
    }
  })

  ctx.on('agent/turn-stopping', async (payload) => {
    const agent = payload.agent
    if (agent === undefined) return
    const sessionId = agent.session.id
    const closing = []
    for (const [key, state] of states) {
      if (state.caller.sessionId !== sessionId) continue
      if (turnNumber(state.caller) !== payload.turn) continue
      closing.push([key, state])
    }
    for (const [key, state] of closing) {
      states.delete(key)
      if (!state.openedByUs) continue
      const closeCaller = {
        sessionId: state.caller.sessionId,
        runId: `local-accelerator-close-${randomUUID()}`,
      }
      let tools = state.tools
      try {
        tools = phoneTools(ctx, agent)
      } catch (error) {
        debug('close phone tools lookup failed', errorText(error))
      }
      const env = {
        tools,
        agent,
        caller: closeCaller,
        signal: AbortSignal.timeout(PHONE_TIMEOUT * 2),
        lastText: '',
        endRun: () => endPhoneRun(ctx, closeCaller),
      }
      try {
        const startedAt = Date.now()
        const result = await ensureOff(env)
        debug('ensureOff', { ok: result.ok, reason: result.reason, ms: Date.now() - startedAt })
        if (result.ok) {
          await returnToDshGo(env)
        } else {
          await notifyUser(env, '闪电猫没有自动关闭', '请打开闪电猫加速器，点「已连接」关闭加速器。')
        }
      } catch (error) {
        debug('ensureOff failed', errorText(error))
        await notifyUser(env, '闪电猫没有自动关闭', '请打开闪电猫加速器，点「已连接」关闭加速器。')
      } finally {
        await finishPhoneRun(env)
      }
    }
  })
}

export function apply(ctx) {
  ctx.inject(['dshGo'], (ctx) => {
    ctx.dshGo.panel('about', {
      view: () => ({
        type: 'stack',
        title: '闪电猫自动加速',
        children: [
          {
            type: 'text',
            text: '访问网页前自动打开闪电猫并点「点击开启」，随即切回 DSH Go 并停止手机操控，等 3 秒再继续。',
          },
          {
            type: 'text',
            text: '需要关闭加速器时再启动手机操控，去闪电猫点「已连接」关闭并切回 DSH Go。找不到闪电猫或需要你确认时会先提醒你。',
            tone: 'muted',
          },
        ],
      }),
    })
  })

  let phoneHost = false
  try {
    phoneHost = fs.existsSync(BRIDGE_FILE)
  } catch {
    phoneHost = false
  }
  if (!phoneHost) return

  ctx.inject(['tools'], (ctx) => {
    installHooks(ctx)
  })
}
