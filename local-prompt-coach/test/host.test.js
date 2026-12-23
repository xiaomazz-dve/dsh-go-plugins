import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const kitRoot = process.env.DSH_GO_KIT || path.join(os.homedir(), '.dsh', 'skills', 'dsh-go-plugin', 'kit')
const kitTesting = path.join(kitRoot, 'lib', 'testing.js')
const kitView = path.join(kitRoot, 'lib', 'view-check.js')
const hasKit = fs.existsSync(kitTesting) && fs.existsSync(kitView)

// 让插件使用临时 settings.json；导入 index.js 之前设置，模块在加载时确定路径。
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-coach-host-'))
const settingsFile = path.join(tempDir, 'settings.json')
process.env.DSH_GO_PROMPT_COACH_SETTINGS = settingsFile

// CI 等没有本机 DSH 插件工具包的环境里，宿主测试会跳过；不要在这里提前导入 kit。
let createTestHost = null
let checkView = null
if (hasKit) {
  const testing = await import(pathToFileURL(kitTesting).href)
  const viewCheck = await import(pathToFileURL(kitView).href)
  createTestHost = testing.createTestHost
  checkView = viewCheck.checkView
}

function findNode(view, type) {
  if (!view || typeof view !== 'object') return null
  if (Array.isArray(view)) {
    for (const child of view) {
      const found = findNode(child, type)
      if (found) return found
    }
    return null
  }
  if (view.type === type) return view
  return findNode(view.children, type)
}

async function panelData(host, scope) {
  const feed = host.subscribe('coach-panel', scope)
  await feed.settled
  const data = feed.data
  feed.stop()
  return data
}

test('宿主流程：按钮→面板→采纳→撤销→拒绝→冷却→换习惯', { skip: !hasKit }, async () => {
  const plugin = await import(`${pathToFileURL(path.join(pluginDir, 'lib', 'index.js')).href}?flow=1`)
  const host = createTestHost({ dir: pluginDir })
  plugin.apply(host.ctx)

  const regs = host.registrations()
  assert.deepEqual(regs.handlers, ['coach'])
  assert.deepEqual(regs.panels, ['coach-panel', 'coach-settings'])

  const draft = '帮我写个周报'
  const tapped = await host.invoke('coach', {
    surface: 'composer.actions',
    scope: { sessionId: 's1' },
    context: { draft },
    locale: 'zh-CN',
  })
  const types = tapped.effects.map((effect) => effect.type)
  assert.equal(types.includes('open'), true)
  assert.equal(types.includes('command'), false)

  const offered = await panelData(host, { sessionId: 's1' })
  assert.match(offered.status, /^当前在练：.+ · 已采纳 0 次 · 本周少点按钮 0 次$/)
  assert.match(offered.habitLine, /^输出格式 · /)
  assert.equal(offered.draftPreview, draft)
  assert.equal(offered.suggestion.split('\n').length <= 3, true)

  const view = await host.view('coach-panel', { sessionId: 's1' })
  const checked = checkView(view.view, { budget: 'panel', lang: 'zh' })
  assert.equal(checked.ok, true)
  const actions = findNode(view.view, 'actions')
  assert.deepEqual(actions.items.map((item) => item.action), ['adopt', 'dismiss'])
  assert.deepEqual(actions.items.map((item) => item.label), ['采纳，填入输入框', '这次不要'])
  const more = JSON.stringify(view.view).match(/"label":"还想多给一点？→"/gu)
  assert.equal(more?.length, 1)
  assert.equal(/"expanded":true/u.test(JSON.stringify(view.view)), false)

  const adopted = await host.invoke('coach-panel', {
    surface: 'panel',
    action: 'adopt',
    scope: { sessionId: 's1' },
    locale: 'zh-CN',
  })
  const insert = adopted.effects.find((effect) => effect.type === 'insert')
  assert.equal(insert.text, '请用 3 条要点列出，先给结论。')
  assert.deepEqual(adopted.effects.map((effect) => effect.type), ['insert', 'refresh', 'toast'])

  const afterAdopt = await panelData(host, { sessionId: 's1' })
  assert.match(afterAdopt.status, /已采纳 1 次/)
  const adoptedView = await host.view('coach-panel', { sessionId: 's1' })
  const undoActions = findNode(adoptedView.view, 'actions')
  assert.deepEqual(undoActions.items.map((item) => item.action), ['undo'])
  assert.equal(checkView(adoptedView.view, { budget: 'panel', lang: 'zh' }).ok, true)

  const undo = await host.invoke('coach-panel', {
    surface: 'panel',
    action: 'undo',
    scope: { sessionId: 's1' },
    locale: 'zh-CN',
  })
  const copied = undo.effects.find((effect) => effect.type === 'copy')
  assert.equal(copied.text, draft)
  assert.equal(undo.effects.some((effect) => effect.type === 'insert'), false)

  await host.invoke('coach', {
    surface: 'composer.actions',
    scope: { sessionId: 's1' },
    context: { draft },
    locale: 'zh-CN',
  })
  const dismissed = await host.invoke('coach-panel', {
    surface: 'panel',
    action: 'dismiss',
    scope: { sessionId: 's1' },
    locale: 'zh-CN',
  })
  assert.equal(dismissed.effects.some((effect) => effect.type === 'toast'), true)

  const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
  assert.equal(saved.habits.format.adopted, 1)
  assert.equal(saved.habits.format.dismissed, 1)
  assert.equal(saved.lastDraft, draft)
  assert.equal(Number.isFinite(saved.dismissed.format), true)

  await host.invoke('coach', {
    surface: 'composer.actions',
    scope: { sessionId: 's1' },
    context: { draft },
    locale: 'zh-CN',
  })
  const afterDismiss = await panelData(host, { sessionId: 's1' })
  assert.equal(afterDismiss.habitLine.startsWith('输出格式'), false)
  assert.match(afterDismiss.habitLine, /^对象范围 · /)

  // 顺序场景：只插入顺序骨架，不假装有 setDraft（当前协议没有整段替换）。
  const logicDraft = '帮我写一封邮件，如果客户同意就尽快发'
  await host.invoke('coach', {
    surface: 'composer.actions',
    scope: { sessionId: 's2' },
    context: { draft: logicDraft },
    locale: 'zh-CN',
  })
  const logicData = await panelData(host, { sessionId: 's2' })
  assert.match(logicData.habitLine, /^逻辑顺序 · /)
  assert.match(logicData.suggestion, /^建议顺序：/)
  const logicAdopt = await host.invoke('coach-panel', {
    surface: 'panel',
    action: 'adopt',
    scope: { sessionId: 's2' },
    locale: 'zh-CN',
  })
  assert.match(logicAdopt.effects.find((effect) => effect.type === 'insert').text, /^建议顺序：/)

  // 设置里手动选主攻习惯。
  const focus = await host.invoke('coach-settings', {
    surface: 'panel',
    action: 'focus',
    scope: {},
    value: { value: 'role' },
    locale: 'zh-CN',
  })
  assert.equal(focus.effects.some((effect) => effect.type === 'refresh' && effect.id === 'coach-settings'), true)
  assert.equal(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).currentFocus, 'role')
  const settingsView = await host.view('coach-settings', {})
  const options = findNode(settingsView.view, 'options')
  assert.equal(options.selected, 'role')
  assert.equal(checkView(settingsView.view, { budget: 'panel', lang: 'zh' }).ok, true)
  assert.equal(host.violations.length, 0)
})

test('重启后习惯记录还在', { skip: !hasKit }, async () => {
  const plugin = await import(`${pathToFileURL(path.join(pluginDir, 'lib', 'index.js')).href}?restart=1`)
  const host = createTestHost({ dir: pluginDir })
  plugin.apply(host.ctx)
  const view = await host.view('coach-settings', {})
  const table = findNode(view.view, 'table')
  const formatRow = table.rows.find((row) => row[0] === '输出格式')
  assert.equal(formatRow[1] >= 2, true)
  assert.equal(formatRow[2], 1)
  assert.equal(formatRow[3], 1)
})
