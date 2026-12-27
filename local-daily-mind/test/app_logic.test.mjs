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
