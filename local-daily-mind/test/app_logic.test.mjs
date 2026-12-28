// 每日大脑前端纯逻辑离线测试：分享、返回键、温度 0、输入保留、对话解析
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

// share_logic.js 在浏览器里是普通脚本；local-daily-mind 包声明了 "type": "module"，
// 直接 require 会被 Node 当 ESM。这里用 vm 按 CommonJS 方式执行，贴近浏览器行为。
const code = readFileSync(new URL('../backend/app/share_logic.js', import.meta.url), 'utf8')
const sandbox = { module: { exports: {} }, exports: {} }
vm.runInNewContext(code, sandbox, { filename: 'share_logic.js' })
const Logic = sandbox.module.exports

test('只有标题的分享也能保存，正文和标题都为空才放弃', () => {
  const onlyTitle = Logic.buildShareItem({ subject: '只有标题的分享', text: '' })
  assert.ok(onlyTitle, '只有标题应该生成条目')
  assert.equal(onlyTitle.title, '只有标题的分享')
  assert.equal(onlyTitle.source, 'share')

  const onlyText = Logic.buildShareItem({ subject: '', text: '只有正文的内容\n第二行' })
  assert.ok(onlyText, '只有正文应该生成条目')
  assert.equal(onlyText.title, '只有正文的内容')

  assert.equal(Logic.buildShareItem({ subject: '', text: '   ' }), null)
  assert.equal(Logic.buildShareItem({}), null)
  assert.equal(Logic.buildShareItem(null), null)
})

test('返回键：先关弹层，再回今日，离线页退出', () => {
  assert.equal(Logic.backAction({ sheetOpen: true, tab: 'inbox' }), 'close-sheet')
  assert.equal(Logic.backAction({ sheetOpen: false, tab: 'inbox' }), 'switch-today')
  assert.equal(Logic.backAction({ sheetOpen: false, tab: 'today' }), 'exit')
  assert.equal(Logic.backAction({ sheetOpen: true, tab: 'today', offline: true }), 'exit')
})

test('温度 0 可以保存（0 不再被当成 0.3）', () => {
  assert.equal(Logic.parseTemperature('0'), 0)
  assert.equal(Logic.parseTemperature(0), 0)
  assert.equal(Logic.parseTemperature('0.3'), 0.3)
  assert.equal(Logic.parseTemperature(''), NaN)
  assert.equal(Logic.parseTemperature(null), NaN)
  assert.equal(Logic.parseTemperature('abc'), NaN)
  assert.equal(Logic.parseTemperature('2.5'), 2) // 夹到上限
  assert.equal(Logic.parseTemperature('-1'), 0) // 夹到下限
})

test('输入保留：快照后重绘再恢复，值不丢', () => {
  const els = [
    { id: 'add-text', value: '还没保存的想法', checked: false, type: 'textarea' },
    { id: 'set-temp', value: '0', checked: false, type: 'number' },
    { id: 'set-clear', value: 'on', checked: true, type: 'checkbox' }
  ]
  const doc = {
    querySelectorAll: (sel) => (sel === 'input, textarea, select' ? els : []),
    getElementById: (id) => els.find((el) => el.id === id) || null
  }
  const snap = Logic.snapshotInputs(doc)
  assert.equal(snap.length, 3)
  // 模拟重绘：值被清空
  els[0].value = ''
  els[1].value = '0.3'
  els[2].checked = false
  const restored = Logic.restoreInputs(doc, snap)
  assert.equal(restored, 3)
  assert.equal(els[0].value, '还没保存的想法')
  assert.equal(els[1].value, '0')
  assert.equal(els[2].checked, true)
})

test('模型错误：401/未配置密钥 → 中文提示，不展示原始 JSON', () => {
  assert.equal(
    Logic.friendlyModelMessage({ kind: 'model-missing', message: 'x' }),
    '还没配置可用的模型，去设置里填写 API Key'
  )
  assert.equal(Logic.friendlyModelMessage(null, {}, 401), '还没配置可用的模型，去设置里填写 API Key')
  assert.equal(
    Logic.friendlyModelMessage({ kind: '', message: '模型服务返回 500，请检查接口地址和模型名是否正确' }),
    '模型服务返回 500，请检查接口地址和模型名是否正确'
  )
  const rawJson = Logic.friendlyModelMessage({ kind: '', message: '{"error":{"message":"Authentication Fails"}}' })
  assert.ok(!rawJson.includes('{"error"'), '不能把原始 JSON 给用户看')
})

test('对话解析：我/助手 分开，摘要取第一句用户消息', () => {
  const turns = Logic.parseConversation('【用户】第一个问题\n【助手】回答一\n【用户】第二个问题')
  assert.equal(turns.length, 3)
  assert.equal(turns[0].role, 'me')
  assert.equal(turns[1].role, 'assistant')
  assert.equal(Logic.conversationSnippet({ text: '【用户】今天学什么\n【助手】可以学 Python' }), '今天学什么')
})

test('AI 助手：三种模式的名称、说明与工具能力限制', () => {
  assert.equal(Logic.agentModeMeta('qa').label, '问答')
  assert.equal(Logic.agentModeMeta('operate').label, '帮我操作')
  assert.equal(Logic.agentModeMeta('teach').label, '教我使用')
  assert.equal(Logic.agentModeMeta('operate').write, true)
  assert.equal(Logic.agentModeMeta('qa').write, false)
  assert.equal(Logic.agentModeMeta('unknown').label, '问答')
  // 不支持工具调用的模型只能用问答
  assert.equal(Logic.agentModeAllowed('qa', false), true)
  assert.equal(Logic.agentModeAllowed('operate', false), false)
  assert.equal(Logic.agentModeAllowed('teach', false), false)
  assert.equal(Logic.agentModeAllowed('operate', true), true)
  assert.equal(Logic.agentModeAllowed('operate', 'unknown'), true)
})

test('AI 助手：模型是否可用（无 Key 时本地功能照常）', () => {
  assert.equal(Logic.agentReadyFromModel(null), false)
  assert.equal(Logic.agentReadyFromModel({ baseUrl: '', hasApiKey: true, effectiveAuth: 'bearer' }), false)
  assert.equal(Logic.agentReadyFromModel({ baseUrl: 'https://x/v1', hasApiKey: true, effectiveAuth: 'bearer' }), true)
  assert.equal(Logic.agentReadyFromModel({ baseUrl: 'http://127.0.0.1:8080/v1', hasApiKey: false, effectiveAuth: 'none' }), false)
  assert.equal(Logic.agentReadyFromModel({ baseUrl: 'https://x/v1', hasApiKey: false, effectiveAuth: 'dsh-account' }), true)
})

test('AI 助手：确认卡文案统一为 需要你确认 / 同意 / 取消', () => {
  const view = Logic.agentPendingView({ id: 'p-1', title: '保存这条记录：测试', detail: '会写入收件库', consequences: ['会写入收件库'] })
  assert.equal(view.heading, '需要你确认')
  assert.equal(view.confirmLabel, '同意')
  assert.equal(view.cancelLabel, '取消')
  assert.equal(view.title, '保存这条记录：测试')
  assert.equal(view.validity, '2 分钟内有效')
  assert.equal(Logic.agentPendingView(null), null)
  assert.equal(Logic.agentPendingView({}), null)
})

test('AI 助手：工具步骤摘要与错误文案', () => {
  const s = Logic.agentToolsSummary([
    { level: 1, status: 'ok' },
    { level: 1, status: 'error' },
    { level: 2, status: 'ok' },
    { level: 2, status: 'cancelled' }
  ])
  assert.equal(s.read, 2)
  assert.equal(s.write, 1)
  assert.equal(s.failed, 1)
  assert.equal(s.cancelled, 1)
  assert.ok(s.text.includes('已查看 2 项信息'))
  assert.ok(s.text.includes('已处理 1 项操作'))
  assert.ok(s.text.includes('1 项已取消'))
  assert.equal(Logic.agentToolsSummary([]).text, '已处理')
  assert.equal(Logic.agentErrorText('model-missing', ''), '还没连接 AI 助手。连接后就能继续对话。')
  assert.equal(Logic.agentErrorText('unsupported-tools', '').includes('只支持问答'), true)
  assert.equal(Logic.agentErrorText('', '{"error":"x"}'), '这次没处理成功，可以换个说法再试一次。')
  assert.equal(Logic.agentErrorText('', '没查到'), '没查到')
})

test('AI 助手：当前页面上下文（用于提问时带上）', () => {
  const c1 = Logic.agentPageContext('today', null, '')
  assert.equal(c1.page, 'today'); assert.equal(c1.pageItemId, '')
  const c2 = Logic.agentPageContext('inbox', 'item', 'abc')
  assert.equal(c2.page, 'item'); assert.equal(c2.pageItemId, 'abc')
  const c3 = Logic.agentPageContext('action', 'settings', '')
  assert.equal(c3.page, 'settings'); assert.equal(c3.pageItemId, '')
  const c4 = Logic.agentPageContext('reports', 'import', '')
  assert.equal(c4.page, 'import'); assert.equal(c4.pageItemId, '')
  const c5 = Logic.agentPageContext('action', 'sources', '')
  assert.equal(c5.page, 'sources'); assert.equal(c5.pageItemId, '')
  assert.deepEqual(Logic.agentExamples('operate').length > 0, true)
  assert.equal(Logic.agentExamples('teach').length, 3)
})

test('AI 助手：模式胶囊点击行为默认在当前页直接切换', () => {
  // 默认（没有存过 / 空值 / 无效值）一律是“在当前页直接切换”
  assert.equal(Logic.parseAgentPillBehavior(''), 'inline')
  assert.equal(Logic.parseAgentPillBehavior(null), 'inline')
  assert.equal(Logic.parseAgentPillBehavior(undefined), 'inline')
  assert.equal(Logic.parseAgentPillBehavior('inline'), 'inline')
  assert.equal(Logic.parseAgentPillBehavior(' PAGE '), 'page')
  assert.equal(Logic.parseAgentPillBehavior('page'), 'page')
  assert.equal(Logic.parseAgentPillBehavior('weird'), 'inline')

  const opts = Logic.agentPillOptions()
  assert.equal(opts.length, 2)
  assert.equal(opts[0].value, 'inline')
  assert.equal(opts[1].value, 'page')
  assert.equal(opts[0].label, '在当前页直接切换')
  assert.equal(opts[1].label, '跳转到独立页面')
  assert.ok(opts[0].desc.includes('不跳转'))
  assert.ok(opts[1].desc.includes('全屏页'))

  assert.equal(Logic.agentPillBehaviorLabel(''), '在当前页直接切换')
  assert.equal(Logic.agentPillBehaviorLabel('page'), '跳转到独立页面')
  assert.ok(Logic.agentPillBehaviorDesc('inline').includes('不跳转'))
  assert.ok(Logic.agentPillBehaviorDesc('page').includes('独立全屏页'))
})
