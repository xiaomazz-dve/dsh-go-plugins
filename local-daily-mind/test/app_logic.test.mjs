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
    { id: 'set-clear', value: 'on', checked: true, type: 'checkbox' },
    { id: 'bk-restore-file', value: 'C:\\fakepath\\x.dmbackup', checked: false, type: 'file' }
  ]
  const doc = {
    querySelectorAll: (sel) => (sel === 'input, textarea, select' ? els : []),
    getElementById: (id) => els.find((el) => el.id === id) || null
  }
  const snap = Logic.snapshotInputs(doc)
  assert.equal(snap.length, 3) // 文件框不参与输入保留
  // 模拟重绘：值被清空
  els[0].value = ''
  els[1].value = '0.3'
  els[2].checked = false
  els[3].value = ''
  const restored = Logic.restoreInputs(doc, snap)
  assert.equal(restored, 3)
  assert.equal(els[0].value, '还没保存的想法')
  assert.equal(els[1].value, '0')
  assert.equal(els[2].checked, true)
  assert.equal(els[3].value, '') // 文件框不被脚本恢复，也不会报错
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

test('语音：识别错误码 → 人话，且都引导可打字兜底', () => {
  assert.equal(Logic.voiceErrorText('7'), '没听清，再说一次，或直接打字。')
  assert.equal(Logic.voiceErrorText('9').includes('麦克风权限'), true)
  assert.equal(Logic.voiceErrorText('12').includes('不支持中文'), true)
  assert.equal(Logic.voiceErrorText('1').includes('网络'), true)
  assert.equal(Logic.voiceErrorText('999'), '语音识别出错了，请直接打字。')
})

test('语音播报：去 Markdown / 链接，截断到 280 字', () => {
  const t = Logic.voiceSpeakText('这是**重点**，看[链接](https://a.b/c)和 `代码`。\n```js\nvar x=1\n```')
  assert.ok(!t.includes('**'), '不应残留加粗符号')
  assert.ok(!t.includes('https://'), '不应残留链接')
  assert.ok(!t.includes('`'), '不应残留代码块符号')
  assert.ok(t.includes('重点'), '正文文字要保留')
  assert.equal(Logic.voiceSpeakText(''), '')
  assert.equal(Logic.voiceSpeakText(null), '')
  const long = Logic.voiceSpeakText('长'.repeat(400))
  assert.equal(long.length <= 290, true)
  assert.ok(long.includes('更多内容请看屏幕'))
})

test('语音：识别后问答自动发送，帮我操作/教我使用先确认', () => {
  assert.equal(Logic.voiceAutoSend('qa'), true)
  assert.equal(Logic.voiceAutoSend('operate'), false)
  assert.equal(Logic.voiceAutoSend('teach'), false)
})

test('首次打开的一句式欢迎：人话，不用技术术语，尊重自定义名字', () => {
  const w = Logic.agentWelcomeText('AI 助手')
  assert.equal(w, '你好，我是你的AI 助手，可以帮你导入记录、整理内容、管理待办，不会操作直接问我。')
  assert.ok(w.includes('不会操作直接问我'))
  assert.ok(!w.includes('API') && !w.includes('JSON') && !w.includes('CLI'), '不能出现技术术语')
  assert.equal(Logic.agentWelcomeText('小脑').includes('小脑'), true)
  assert.equal(Logic.agentWelcomeText(null).includes('AI 助手'), true)
})

test('离线语音：播报引擎选项与默认值（默认系统语音）', () => {
  const opts = Logic.voiceEngineOptions()
  assert.equal(opts.length, 2)
  assert.equal(opts[0].value, 'system')
  assert.equal(opts[0].label, '系统语音')
  assert.equal(opts[1].value, 'pack')
  assert.equal(opts[1].label, '离线语音包')
  assert.equal(Logic.parseVoiceEngine('pack'), 'pack')
  assert.equal(Logic.parseVoiceEngine('PACK'), 'pack')
  assert.equal(Logic.parseVoiceEngine('system'), 'system')
  assert.equal(Logic.parseVoiceEngine(''), 'system')
  assert.equal(Logic.parseVoiceEngine(null), 'system')
  assert.equal(Logic.parseVoiceEngine('xxx'), 'system')
  assert.equal(Logic.voiceEngineLabel('pack'), '离线语音包')
  assert.equal(Logic.voiceEngineLabel('system'), '系统语音')
})

test('离线语音：语速选项与归一化（慢 0.8 / 正常 1.0 / 快 1.2）', () => {
  const opts = Logic.voiceSpeedOptions()
  assert.equal(opts.length, 3)
  assert.equal(opts[0].value, '0.8')
  assert.equal(opts[0].label, '慢一点')
  assert.equal(opts[1].value, '1.0')
  assert.equal(opts[1].label, '正常')
  assert.equal(opts[2].value, '1.2')
  assert.equal(opts[2].label, '快一点')
  assert.equal(Logic.parseVoiceSpeed('0.8'), '0.8')
  assert.equal(Logic.parseVoiceSpeed('1.2'), '1.2')
  assert.equal(Logic.parseVoiceSpeed('1.0'), '1.0')
  assert.equal(Logic.parseVoiceSpeed(''), '1.0')
  assert.equal(Logic.parseVoiceSpeed(null), '1.0')
  assert.equal(Logic.parseVoiceSpeed('9.9'), '1.0')
  assert.equal(Logic.voiceSpeedLabel('0.8'), '慢一点')
  assert.equal(Logic.voiceSpeedLabel('1.2'), '快一点')
  assert.equal(Logic.voiceSpeedLabel('1.0'), '正常')
})

test('离线语音：音色列表解析，native 返回为准，拿不到回退默认 4 个', () => {
  const d = Logic.defaultVoicePacks()
  assert.equal(d.length, 4)
  assert.equal(d[0].id, '0')
  assert.equal(d[0].name, '温柔女声')
  assert.equal(d[0].sid, 10)
  assert.equal(d[1].name, '知性女声')
  assert.equal(d[2].name, '沉稳男声')
  assert.equal(d[3].name, '元气男声')

  const fromJson = Logic.parseVoicePacks('[{"id":"0","name":"温柔女声","sid":10},{"id":"1","name":"知性女声","sid":33}]')
  assert.equal(fromJson.length, 2)
  assert.equal(fromJson[0].id, '0')
  assert.equal(fromJson[0].name, '温柔女声')
  assert.equal(fromJson[0].sid, 10)
  assert.equal(fromJson[1].sid, 33)

  assert.equal(Logic.parseVoicePacks('').length, 4)
  assert.equal(Logic.parseVoicePacks(null).length, 4)
  assert.equal(Logic.parseVoicePacks('not json').length, 4)
  assert.equal(Logic.parseVoicePacks('[]').length, 4)

  const partial = Logic.parseVoicePacks([{ id: '5' }])
  assert.equal(partial.length, 1)
  assert.equal(partial[0].id, '5')
  assert.equal(partial[0].name, '音色 1')
  assert.equal(partial[0].sid, 0)
})

test('离线语音：音色 id 归一化（非法/不存在回退第一个）', () => {
  const packs = Logic.defaultVoicePacks()
  assert.equal(Logic.normalizeVoicePackId('2', packs), '2')
  assert.equal(Logic.normalizeVoicePackId('999', packs), '0')
  assert.equal(Logic.normalizeVoicePackId('', packs), '0')
  assert.equal(Logic.normalizeVoicePackId(null, packs), '0')
  assert.equal(Logic.normalizeVoicePackId('x', []), '0')
})

test('模型服务商：预置 7 家（含自定义），默认 DeepSeek 与常用模型保留', () => {
  const list = Logic.modelProviderList()
  assert.equal(list.length, 7)
  const ids = ['deepseek', 'dashscope', 'moonshot', 'zhipu', 'siliconflow', 'openai', 'custom']
  for (let i = 0; i < ids.length; i++) assert.equal(list[i].id, ids[i])
  assert.equal(list[0].name, 'DeepSeek')
  assert.equal(list[0].baseUrl, 'https://api.deepseek.com/v1')
  assert.equal(list[0].models.length, 3)
  assert.equal(list[0].models[0], 'deepseek-flash') // 当前默认模型放第一位
  assert.equal(list[0].models.includes('deepseek-chat'), true)
  assert.equal(list[0].models.includes('deepseek-reasoner'), true)
  assert.equal(list[1].name, '通义千问')
  assert.equal(list[1].baseUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1')
  assert.equal(list[1].models.includes('qwen-plus'), true)
  assert.equal(list[1].models.includes('qwen-max'), true)
  assert.equal(list[1].models.includes('qwen-turbo'), true)
  assert.equal(list[2].baseUrl, 'https://api.moonshot.cn/v1')
  assert.equal(list[3].baseUrl, 'https://open.bigmodel.cn/api/paas/v4')
  assert.equal(list[4].baseUrl, 'https://api.siliconflow.cn/v1')
  assert.equal(list[5].baseUrl, 'https://api.openai.com/v1')
  assert.equal(list[6].name, '自定义')
  assert.equal(list[6].baseUrl, '')
  assert.equal(list[6].models.length, 0)
  // 每个服务商都要有一句「Key 去哪申请」的提示
  for (let i = 0; i < list.length; i++) {
    assert.equal(typeof list[i].keyHint, 'string')
    assert.ok(list[i].keyHint.length > 0)
  }
  assert.equal(list[0].keyHint.includes('platform.deepseek.com'), true)
  assert.equal(list[1].keyHint.includes('bailian'), true)
})

test('模型服务商：按 baseUrl 自动识别，匹配不到回自定义', () => {
  assert.equal(Logic.matchModelProvider('https://api.deepseek.com/v1'), 'deepseek')
  assert.equal(Logic.matchModelProvider('https://api.deepseek.com/v1/'), 'deepseek')
  assert.equal(Logic.matchModelProvider(' https://api.deepseek.com/v1 '), 'deepseek')
  assert.equal(Logic.matchModelProvider('HTTPS://API.DEEPSEEK.COM/V1'), 'deepseek')
  assert.equal(Logic.matchModelProvider('https://api.deepseek.com'), 'deepseek')
  assert.equal(Logic.matchModelProvider('https://dashscope.aliyuncs.com/compatible-mode/v1'), 'dashscope')
  assert.equal(Logic.matchModelProvider('https://api.moonshot.cn/v1'), 'moonshot')
  assert.equal(Logic.matchModelProvider('https://open.bigmodel.cn/api/paas/v4'), 'zhipu')
  assert.equal(Logic.matchModelProvider('https://api.siliconflow.cn/v1'), 'siliconflow')
  assert.equal(Logic.matchModelProvider('https://api.openai.com/v1'), 'openai')
  // 空地址按默认 DeepSeek（默认配置不变）
  assert.equal(Logic.matchModelProvider(''), 'deepseek')
  assert.equal(Logic.matchModelProvider(null), 'deepseek')
  // 匹配不到（本机模型、第三方代理、别的路径）→ 自定义
  assert.equal(Logic.matchModelProvider('http://127.0.0.1:8080/v1'), 'custom')
  assert.equal(Logic.matchModelProvider('https://my-proxy.example.com/v1'), 'custom')
  assert.equal(Logic.matchModelProvider('https://api.deepseek.com/beta'), 'custom')
  assert.equal(Logic.matchModelProvider('https://api.openai.com/v1/chat'), 'custom')
  assert.equal(Logic.matchModelProvider('not a url'), 'custom')
  assert.equal(Logic.normalizeBaseUrl(' https://a.b/v1/ '), 'https://a.b/v1')
})

test('模型服务商：id 查找、模型下拉保留当前模型、Key 提示', () => {
  assert.equal(Logic.modelProviderById('deepseek').name, 'DeepSeek')
  assert.equal(Logic.modelProviderById('DASHSCOPE').id, 'dashscope')
  assert.equal(Logic.modelProviderById('unknown').id, 'custom')
  assert.equal(Logic.modelNameOptions('deepseek', 'deepseek-flash').length, 3)
  assert.equal(Logic.modelNameOptions('deepseek', 'deepseek-flash')[0], 'deepseek-flash')
  const extra = Logic.modelNameOptions('deepseek', 'deepseek-v9')
  assert.equal(extra.length, 4)
  assert.equal(extra[0], 'deepseek-v9')
  assert.equal(extra[1], 'deepseek-flash')
  assert.equal(Logic.modelNameOptions('custom', 'my-model').length, 1)
  assert.equal(Logic.modelNameOptions('custom', 'my-model')[0], 'my-model')
  assert.equal(Logic.modelNameOptions('custom', '').length, 0)
  assert.equal(Logic.modelKeyHint('deepseek').includes('platform.deepseek.com'), true)
  assert.equal(Logic.modelKeyHint('custom').includes('可以留空'), true)
  assert.equal(Logic.modelKeyHint('nope').includes('可以留空'), true)
})

test('模型列表：合并/去重，服务商列表替换预置，当前模型保留', () => {
  const preset = ['deepseek-flash', 'deepseek-chat', 'deepseek-reasoner']
  const fetched = ['gpt-6', 'deepseek-chat', 'gpt-6', 'o9']
  // 拉到列表后用服务商的列表（替换预置）；重复项去重；当前模型已在列表里就保持原位
  const m1 = Logic.mergeModelOptions(preset, fetched, 'deepseek-chat')
  assert.equal(m1.length, 3)
  assert.equal(m1[0], 'gpt-6')
  assert.equal(m1[1], 'deepseek-chat')
  assert.equal(m1[2], 'o9')
  assert.equal(m1.includes('deepseek-flash'), false) // 预置列表被替换，不再出现
  const m2 = Logic.mergeModelOptions(preset, fetched, 'gpt-6')
  assert.equal(m2.length, 3)
  assert.equal(m2[0], 'gpt-6')
  // 当前填的模型名不在拉到的列表里：保留在最前，避免保存丢失
  const m3 = Logic.mergeModelOptions(preset, fetched, 'gpt-5.5')
  assert.equal(m3.length, 4)
  assert.equal(m3[0], 'gpt-5.5')
  assert.equal(m3[1], 'gpt-6')
  // 失败/无拉到列表时回退预置
  const fallback = Logic.mergeModelOptions(preset, [], 'deepseek-flash')
  assert.equal(fallback.length, 3)
  assert.equal(fallback[0], 'deepseek-flash')
  const blank = Logic.mergeModelOptions([], [], '   ')
  assert.equal(blank.length, 0)
  const withSpaces = Logic.mergeModelOptions([], ['  a ', 'a', '', 'b'], '')
  assert.equal(withSpaces.length, 2)
  assert.equal(withSpaces[0], 'a')
  assert.equal(withSpaces[1], 'b')
  const viaProvider = Logic.modelOptionsFor('dashscope', 'qwen-plus', ['qwen-plus', 'qwen3-max'])
  assert.equal(viaProvider.length, 2)
  assert.equal(viaProvider[0], 'qwen-plus')
  assert.equal(viaProvider[1], 'qwen3-max')
})

test('模型列表：刷新失败提示带「可以手动填写模型名」兜底', () => {
  assert.equal(Logic.modelListErrorText(''), '没有拿到模型列表，可以手动填写模型名')
  assert.equal(Logic.modelListErrorText(null), '没有拿到模型列表，可以手动填写模型名')
  assert.equal(Logic.modelListErrorText('还没有填写 API Key'), '还没有填写 API Key，可以手动填写模型名')
  assert.equal(Logic.modelListErrorText('这个服务商不支持获取模型列表，可以手动填写模型名'), '这个服务商不支持获取模型列表，可以手动填写模型名')
  assert.equal(Logic.modelListErrorText('现在没网').includes('可以手动填写'), true)
})

test('悬浮球位置：解析、边界、clamp 与左右吸附', () => {
  const pos = Logic.parseAiFabPos('{"x":12,"y":34,"side":"left"}')
  assert.equal(pos.x, 12); assert.equal(pos.y, 34); assert.equal(pos.side, 'left')
  assert.equal(Logic.parseAiFabPos('not json'), null)
  assert.equal(Logic.parseAiFabPos('{}'), null)
  assert.equal(Logic.parseAiFabPos('{"x":1}'), null)
  assert.equal(Logic.parseAiFabPos(null), null)
  const noSide = Logic.parseAiFabPos({ x: 5, y: 6 })
  assert.equal(noSide.side, 'right') // 缺失时默认右侧
  const b = Logic.fabBounds(360, 780, 120, 48, { top: 24, bottom: 0, left: 0, right: 0 }, 700)
  assert.equal(b.minX, 8)
  assert.equal(b.maxX, 232)
  assert.equal(b.minY, 32)
  assert.equal(b.maxY, 644)
  const noBar = Logic.fabBounds(360, 780, 48, 48, null, 0)
  assert.equal(noBar.minX, 8)
  assert.equal(noBar.maxX, 304)
  assert.equal(noBar.minY, 8)
  assert.equal(noBar.maxY, 660) // 取不到 tabbar 时按底部 64 估
  const c = Logic.clampFabPos(999, -5, b)
  assert.equal(c.x, 232); assert.equal(c.y, 32)
  const c2 = Logic.clampFabPos(-50, 9999, b)
  assert.equal(c2.x, 8); assert.equal(c2.y, 644)
  const sLeft = Logic.snapFabPos(100, 500, 120, b, 360)
  assert.equal(sLeft.x, 8); assert.equal(sLeft.y, 500); assert.equal(sLeft.side, 'left')
  const sRight = Logic.snapFabPos(180, 9999, 120, b, 360)
  assert.equal(sRight.x, 232); assert.equal(sRight.y, 644); assert.equal(sRight.side, 'right')
  const sBig = Logic.snapFabPos(10, 10, 48, b, 360)
  assert.equal(sBig.x, 8); assert.equal(sBig.side, 'left')
  // 安全区：顶部/底部/左右都留出空间
  const b2 = Logic.fabBounds(400, 800, 100, 48, { top: 30, bottom: 20, left: 16, right: 16 }, 720)
  assert.equal(b2.minX, 24)
  assert.equal(b2.maxX, 276)
  assert.equal(b2.minY, 38)
  assert.equal(b2.maxY, 664)
})

test('链接导入：网址补全/校验与正文摘要截取', () => {
  assert.equal(Logic.normalizeLinkUrl('  https://example.com/a  '), 'https://example.com/a')
  assert.equal(Logic.normalizeLinkUrl('http://example.com'), 'http://example.com')
  assert.equal(Logic.normalizeLinkUrl('example.com/article'), 'https://example.com/article')
  assert.equal(Logic.normalizeLinkUrl('sub.example.com'), 'https://sub.example.com')
  assert.equal(Logic.normalizeLinkUrl(''), '')
  assert.equal(Logic.normalizeLinkUrl(null), '')
  assert.equal(Logic.normalizeLinkUrl('5.20 复制打开抖音，看看这个视频 https://v.douyin.com/abc/ 复制此链接'), 'https://v.douyin.com/abc/')
  assert.equal(Logic.normalizeLinkUrl('看看这个 https://chat.deepseek.com/share/xyz，推荐'), 'https://chat.deepseek.com/share/xyz')

  assert.equal(Logic.isHttpLink('https://example.com/a'), true)
  assert.equal(Logic.isHttpLink('http://example.com'), true)
  assert.equal(Logic.isHttpLink('example.com/article'), false)
  assert.equal(Logic.isHttpLink('ftp://example.com/a'), false)
  assert.equal(Logic.isHttpLink('javascript:alert(1)'), false)
  assert.equal(Logic.isHttpLink(''), false)

  assert.equal(Logic.linkSnippet('  a\n\nb   c  ', 100), 'a b c')
  assert.equal(Logic.linkSnippet('abcdef', 3), 'abc…')
  assert.equal(Logic.linkSnippet('abcdef', 6), 'abcdef')
  assert.equal(Logic.linkSnippet(null, 10), '')
  const long = Logic.linkSnippet('x'.repeat(1200), 100)
  assert.equal(long.length, 101)
  assert.equal(long.slice(-1), '…')
})

test('AI 回复 Markdown 渲染（** 加粗等）', () => {
  assert.equal(Logic.mdLite('**你好**'), '<strong>你好</strong>')
  assert.equal(Logic.mdLite('第一行\n第二行'), '第一行<br>第二行')
  assert.equal(Logic.mdLite('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;')
  assert.equal(Logic.mdLite('`a**b**`'), '<code>a**b**</code>')
  assert.equal(Logic.mdLite('### 标题'), '<strong>标题</strong>')
  assert.equal(Logic.mdLite('- 项目'), '• 项目')
  assert.equal(Logic.mdLite('普通 *星号* 文字'), '普通 *星号* 文字')
  assert.equal(Logic.mdLite('**先做** 再 **后做**'), '<strong>先做</strong> 再 <strong>后做</strong>')
  assert.equal(Logic.mdLite('引号"和\'单引号\''), '引号&quot;和&#39;单引号&#39;')
})

test('数字滚动：位数一致时从上一次滚入，位数不同或首次从 0 开始', () => {
  const same = Logic.rollDigits('12', '15')
  assert.equal(same.changed, true)
  assert.equal(same.from.join(''), '12')
  assert.equal(same.to.join(''), '15')
  assert.equal(Logic.rollDigits('15', '15').changed, false)
  const first = Logic.rollDigits('', '286')
  assert.equal(first.from.join(''), '000')
  assert.equal(first.to.join(''), '286')
  assert.equal(first.changed, true)
  const grow = Logic.rollDigits('9', '100')
  assert.equal(grow.from.join(''), '000')
  assert.equal(grow.to.join(''), '100')
  assert.equal(Logic.rollDigits('5', 'abc'), null)
  assert.equal(Logic.rollDigits(null, '7').from.join(''), '0')
  assert.equal(Logic.rollDigits('1', ''), null)
})

// ------------------------------------------------------------ 采集面板升级（内置 / 自建）
test('采集面板：独立版自建来源全部未配置时，首页进度不再说来源都齐了', () => {
  assert.equal(Logic.isSelfBuiltSource('dsh'), true)
  assert.equal(Logic.isSelfBuiltSource('dedao'), true)
  assert.equal(Logic.isSelfBuiltSource('deepseek-1a2b3c'), true)
  assert.equal(Logic.isSelfBuiltSource('grok'), true)
  assert.equal(Logic.isSelfBuiltSource('link'), false)
  assert.equal(Logic.isSelfBuiltSource('unknown'), false)
  assert.equal(Logic.selfBuiltSourceTypeOf({ source: 'grok-1a2b' }), 'grok')
  assert.equal(Logic.selfBuiltSourceTypeOf({ type: 'dedao', id: 'custom-name' }), 'dedao')

  const allUnavailable = Logic.collectionStatusText({
    standalone: true,
    enabled: [
      { source: 'dsh', ok: true, available: false },
      { source: 'dedao-abc123', ok: true, unavailable: true }
    ]
  })
  assert.equal(allUnavailable, '内置采集可用 · 自建来源未配置')

  // 非独立版（插件共用配置）保持原有文案
  assert.equal(
    Logic.collectionStatusText({ standalone: false, enabled: [{ source: 'dsh', ok: true, available: false }] }),
    '来源都齐了'
  )
  // 独立版里有一个自建来源可用时，仍按原逻辑
  assert.equal(
    Logic.collectionStatusText({ standalone: true, enabled: [{ source: 'dsh', type: 'dsh', ok: true, available: true }] }),
    '来源都齐了'
  )
  // 失败 / 待读 仍保持原样（非独立版）
  assert.equal(
    Logic.collectionStatusText({ standalone: false, enabled: [{ source: 'dsh', ok: false }, { source: 'dedao', ok: true }] }),
    '1 个来源失败'
  )
  assert.equal(
    Logic.collectionStatusText({ standalone: false, enabled: [{ source: 'dsh', pending: true }] }),
    '1 个来源还没读'
  )
  // 没有配置来源时不显示状态
  assert.equal(Logic.collectionStatusText({ standalone: true, enabled: [] }), '')
  assert.equal(Logic.collectionStatusText({ standalone: false, enabled: [] }), '')
  assert.equal(Logic.collectionStatusText(null), '')
})

test('采集面板：粘贴链接与剪贴板监听已移除，内置采集 3 张卡片，自建兜底与 Grok 需 VPN', () => {
  const cards = Logic.builtinCollectionCards()
  assert.equal(cards.length, 3)
  assert.equal(cards[0].id, 'import-file')
  assert.equal(cards[0].title, '导出文件导入')
  assert.equal(cards[0].sourceLabel, 'DeepSeek / Grok')
  assert.equal(cards[0].status, '可用')
  assert.equal(cards[0].action, 'open-import')
  assert.equal(cards[1].id, 'share')
  assert.equal(cards[1].title, '系统分享')
  assert.equal(cards[1].status, '可用')
  assert.equal(cards[2].id, 'manual')
  assert.equal(cards[2].title, '手动记录')
  assert.equal(cards.some((c) => c.id === 'link' || c.id === 'clipboard'), false)

  assert.equal(Logic.selfBuiltCollectionMeta('dsh').title, 'DSH Go 对话')
  assert.equal(Logic.selfBuiltCollectionMeta('dedao').title, '得到大脑')
  assert.equal(Logic.selfBuiltCollectionMeta('deepseek').title, 'DeepSeek 读屏')
  assert.equal(Logic.selfBuiltCollectionMeta('grok').title, 'Grok 读屏')
  assert.equal(Logic.selfBuiltCollectionMeta('grok').needsVpn, true)
  assert.equal(Logic.selfBuiltCollectionMeta('dsh').needsVpn, false)
  assert.equal(Logic.selfBuiltCollectionMeta('unknown').title, 'unknown')
  assert.equal(Logic.requirementLabel('dsh_sessions_dir'), 'DSH Go 会话目录')
  assert.equal(Logic.requirementLabel('getnote_cli'), 'getnote 命令行')
  assert.equal(Logic.requirementLabel('vpn'), 'VPN')
  assert.equal(Logic.requirementLabel('custom_tool'), 'custom_tool')
})

test('自建采集：每张卡片显示软件类型与配置类型（固定 5 类 + 自定义统称）', () => {
  const dsh = Logic.selfBuiltTypes({ standalone: { softwareCategory: 'work_agent', configType: 'local_directory' } })
  assert.equal(dsh.softwareTypeLabel, '工作类 Agent')
  assert.equal(dsh.configTypeLabel, '本机目录直读')
  assert.equal(dsh.text, '软件类型：工作类 Agent · 配置类型：本机目录直读')

  const dedao = Logic.selfBuiltTypes({ standalone: { softwareCategory: 'knowledge_base', configType: 'official_cli' } })
  assert.equal(dedao.text, '软件类型：知识笔记库 · 配置类型：官方 CLI')

  const deepseek = Logic.selfBuiltTypes({ standalone: { softwareCategory: 'ai_chat', configType: 'virtual_screen_a11y' } })
  assert.equal(deepseek.text, '软件类型：AI 聊天软件 · 配置类型：虚拟屏 + 无障碍读屏')

  const grok = Logic.selfBuiltTypes({ standalone: { softwareCategory: 'ai_chat', softwareTypeCustom: 'AI 聊天软件（海外）', configType: 'virtual_screen_vpn' } })
  assert.equal(grok.softwareTypeLabel, 'AI 聊天软件（海外）')
  assert.equal(grok.configTypeLabel, '虚拟屏读屏 + VPN')
  assert.equal(grok.text, '软件类型：AI 聊天软件（海外） · 配置类型：虚拟屏读屏 + VPN')

  // 后端返回的 label / 依赖摘要优先
  const backend = Logic.selfBuiltTypes({ standalone: { softwareCategory: 'ai_chat', softwareTypeLabel: 'AI 聊天软件', configType: 'virtual_screen_a11y', configTypeLabel: '虚拟屏 + 无障碍读屏', dependencySummary: 'vdisplay、wxui.jar、无障碍权限' } })
  assert.equal(backend.configTypeLabel, '虚拟屏 + 无障碍读屏')
  assert.equal(backend.dependencySummary, 'vdisplay、wxui.jar、无障碍权限')

  // 每个来源可选填 softwareTypeCustom（配置覆盖）时优先展示
  const override = Logic.selfBuiltTypes({ standalone: { softwareCategory: 'work_agent', configType: 'local_directory', softwareTypeCustom: '' } }, '我的工作助手')
  assert.equal(override.softwareTypeLabel, '我的工作助手')
  assert.equal(override.text, '软件类型：我的工作助手 · 配置类型：本机目录直读')

  // 未覆盖的类别归到固定兜底
  const unknown = Logic.selfBuiltTypes({ standalone: { softwareCategory: 'weird' } })
  assert.equal(unknown.softwareTypeLabel, '本地/系统及其他')

  // meta 兜底（接口还没回来时）
  const fallback = Logic.selfBuiltTypes(Logic.selfBuiltCollectionMeta('grok'))
  assert.equal(fallback.softwareTypeLabel, 'AI 聊天软件（海外）')
  assert.equal(fallback.configTypeLabel, '虚拟屏读屏 + VPN')
})

test('自建采集：检测结果文案（已就绪 / 缺 xxx / 版本不匹配 + message）', () => {
  const ok = Logic.sourceCheckText({ ok: true, type: 'dsh', available: true, missing: [], versionOk: true, message: '检测通过' })
  assert.equal(ok.ok, true)
  assert.equal(ok.label, '已就绪')
  assert.equal(ok.tone, 'good')
  assert.equal(ok.text, '已就绪：检测通过')

  const missing = Logic.sourceCheckText({ ok: false, available: false, missing: ['getnote', 'node'], versionOk: true, message: '请先安装' })
  assert.equal(missing.ok, false)
  assert.equal(missing.label, '缺 getnote、node')
  assert.ok(missing.text.includes('请先安装'))

  const version = Logic.sourceCheckText({ ok: false, available: false, missing: [], versionOk: false, message: '版本太低' })
  assert.equal(version.label, '版本不匹配')
  assert.ok(version.text.includes('版本太低'))

  const both = Logic.sourceCheckText({ ok: false, available: false, missing: ['adb'], versionOk: false, message: '' })
  assert.equal(both.label, '缺 adb') // 有缺失项时只说缺什么，不误导成版本问题

  // 后台 message 已经是一句完整的话时，直接展示，不重复拼「缺 xxx」
  const real = Logic.sourceCheckText({
    ok: false, available: false,
    missing: ['DSH Go 会话目录（/root/.dsh/sessions）'],
    versionOk: true,
    message: '缺少 DSH Go 会话目录（/root/.dsh/sessions），读不到 DSH Go 的本地会话'
  })
  assert.equal(real.label, '缺 DSH Go 会话目录（/root/.dsh/sessions）')
  assert.equal(real.text, '缺少 DSH Go 会话目录（/root/.dsh/sessions），读不到 DSH Go 的本地会话')

  const empty = Logic.sourceCheckText(null)
  assert.equal(empty.ok, false)
  assert.equal(empty.label, '还没就绪')
  assert.equal(empty.text, '还没就绪')

  const norm = Logic.normalizeSourceCheck({ ok: true, missing: ['a', ' ', 'b'], message: 'ok' })
  assert.equal(norm.available, true)
  assert.equal(norm.ok, true)
  assert.equal(norm.missing.length, 2)
  assert.equal(norm.missing[0], 'a')
  assert.equal(norm.versionOk, true)
  const fromError = Logic.normalizeSourceCheck({ error: '出错了', versionOK: false })
  assert.equal(fromError.message, '出错了')
  assert.equal(fromError.versionOk, false)
})

test('链接导入：得到大脑官方接口设置默认关闭，开启状态文案清晰', () => {
  const off = Logic.linkSettingsView(null)
  assert.equal(off.dedaoOfficial, false)
  assert.equal(off.getnotePath, '')
  assert.equal(off.stateText, '未开启（使用通用网页读取）')

  const on = Logic.linkSettingsView({ dedaoOfficial: true, getnotePath: '/data/bin/getnote', getnoteAvailable: true })
  assert.equal(on.dedaoOfficial, true)
  assert.equal(on.getnotePath, '/data/bin/getnote')
  assert.equal(on.getnoteAvailable, true)
  assert.equal(on.stateText, '已开启 · getnote 可用')

  const onNo = Logic.linkSettingsView({ dedaoOfficial: true, getnoteAvailable: false })
  assert.equal(onNo.stateText, '已开启 · 未找到 getnote')
})

test('剪贴板监听：只识别 http/https 链接，哈希去重与 200 条上限', () => {
  assert.equal(Logic.extractClipboardUrl('看看这个 https://example.com/a?x=1，好'), 'https://example.com/a?x=1')
  assert.equal(Logic.extractClipboardUrl('https://example.com/a'), 'https://example.com/a')
  assert.equal(Logic.extractClipboardUrl('javascript:alert(1)'), '')
  assert.equal(Logic.extractClipboardUrl('只是一段文字'), '')
  assert.equal(Logic.extractClipboardUrl(''), '')
  assert.equal(Logic.extractClipboardUrl(null), '')

  const h1 = Logic.clipboardHash('https://example.com/a')
  const h2 = Logic.clipboardHash('https://example.com/a')
  const h3 = Logic.clipboardHash('https://example.com/b')
  assert.equal(h1.length, 8)
  assert.equal(h1, h2)
  assert.notEqual(h1, h3)
  assert.equal(Logic.clipboardHash(''), '')

  const short = Logic.shortUrlText('https://example.com/very/long/link/path', 20)
  assert.equal(short.length, 20)
  assert.ok(short.endsWith('…'))
  assert.equal(Logic.shortUrlText('https://a.b', 20), 'https://a.b')

  const p1 = Logic.clipboardPrompt({ url: 'https://example.com/a', enabled: true, seen: [], ignored: [] })
  assert.ok(p1)
  assert.equal(p1.url, 'https://example.com/a')
  assert.equal(p1.hash, h1)
  assert.ok(p1.short.length > 0)
  // 关闭时、已见、已忽略、纯文本都不弹
  assert.equal(Logic.clipboardPrompt({ url: 'https://example.com/a', enabled: false, seen: [], ignored: [] }), null)
  assert.equal(Logic.clipboardPrompt({ url: 'https://example.com/a', enabled: true, seen: [h1], ignored: [] }), null)
  assert.equal(Logic.clipboardPrompt({ url: 'https://example.com/a', enabled: true, seen: [], ignored: [h1] }), null)
  assert.equal(Logic.clipboardPrompt({ url: '普通文字', enabled: true, seen: [], ignored: [] }), null)

  // 哈希列表去重并保留最近 200 条
  let list = []
  for (let i = 0; i < 205; i++) list = Logic.rememberClipboardHash(list, 'h' + i, 200)
  assert.equal(list.length, 200)
  assert.equal(list[0], 'h5')
  assert.equal(list[199], 'h204')
  const updated = Logic.rememberClipboardHash(['a', 'b', 'c'], 'a', 3)
  assert.equal(updated.length, 3)
  assert.equal(updated[2], 'a')
  const cleaned = Logic.clipboardHashList(['x', '', 'x', ' y '], 2)
  assert.equal(cleaned.length, 2)
})

test('导出文件预览：只用前 50 条渲染，统计与省略提示正确，确认仍按全部选中导入', () => {
  const items = []
  for (let i = 0; i < 120; i++) items.push({ title: 'T' + i, status: i < 5 ? 'dup' : 'new', _selected: i >= 5 })
  const stats = { new: 115, dup: 5, failed: 0, total: 120 }
  const view = Logic.importPreviewView({ items, stats, limit: 50, source: 'deepseek', detectedSource: 'grok', label: 'Grok' })
  assert.equal(view.total, 120)
  assert.equal(view.newCount, 115)
  assert.equal(view.dupCount, 5)
  assert.equal(view.failedCount, 0)
  assert.equal(view.shownCount, 50)
  assert.equal(view.hiddenCount, 70)
  assert.equal(view.shown.length, 50)
  assert.equal(view.shown[0].title, 'T0')
  assert.equal(view.shown[49].title, 'T49')
  assert.ok(view.note.includes('前 50'))
  assert.ok(view.note.includes('70'))
  assert.equal(view.label, 'Grok')
  assert.equal(view.detectedSource, 'grok')

  // 没有 stats 时从条目回退统计，失败数从 failed/error 统计
  const fallback = Logic.importPreviewView({
    items: [
      { status: 'new' }, { status: 'dup' }, { status: 'failed' }, { status: 'error' }, { status: 'new' }
    ],
    limit: 3
  })
  assert.equal(fallback.total, 5)
  assert.equal(fallback.newCount, 2)
  assert.equal(fallback.dupCount, 1)
  assert.equal(fallback.failedCount, 2)
  assert.equal(fallback.shownCount, 3)
  assert.equal(fallback.hiddenCount, 2)
  assert.ok(fallback.note.includes('2'))

  // 不超过 50 条不显示省略提示
  const small = Logic.importPreviewView({ items: [{ status: 'new' }] })
  assert.equal(small.shownCount, 1)
  assert.equal(small.hiddenCount, 0)
  assert.equal(small.note, '')
  assert.equal(small.limit, 50)
})

test('记一条粘贴剪贴板：纯链接进链接框，文字进内容框', () => {
  const a = Logic.addFieldsFromClipboard('https://example.com/a')
  assert.equal(a.url, 'https://example.com/a')
  assert.equal(a.text, '')
  const b = Logic.addFieldsFromClipboard('今天想到一件事')
  assert.equal(b.text, '今天想到一件事')
  assert.equal(b.url, '')
  const c = Logic.addFieldsFromClipboard('看看这篇 https://example.com/post 不错')
  assert.equal(c.text, '看看这篇 https://example.com/post 不错')
  assert.equal(c.url, 'https://example.com/post')
  const d = Logic.addFieldsFromClipboard('   ')
  assert.equal(d.text, '')
  assert.equal(d.url, '')
})

test('链接导入结果：已知 App 对话链接才提示查看自建采集教程', () => {
  assert.equal(Logic.appConversationLink('https://chat.deepseek.com/share/abc'), 'deepseek')
  assert.equal(Logic.appConversationLink('https://grok.com/share/xyz'), 'grok')
  assert.equal(Logic.appConversationLink('https://x.com/i/grok/share/xyz'), 'grok')
  assert.equal(Logic.appConversationLink('https://www.dedao.cn/article/abc'), 'dedao')
  assert.equal(Logic.appConversationLink('https://example.com/article'), '')
  assert.equal(Logic.appConversationLink(''), '')
  assert.equal(Logic.appConversationLink('不是链接'), '')
})

test('自建采集教程：Markdown 渲染标题/列表/段落/代码/链接并转义', () => {
  const md = '# 安装教程\n\n先准备好环境。\n\n- 第一步\n- 第二步\n\n1. 打开设置\n2. 填入路径\n\n```\ncmd --run <x>\n```\n\n看 [官方文档](https://example.com/doc)，**提醒**，`code` 和 <script>alert(1)</script>'
  const html = Logic.tutorialHtml(md)
  assert.ok(html.includes('<h3>安装教程</h3>'))
  assert.ok(html.includes('<p>先准备好环境。</p>'))
  assert.ok(html.includes('<ul><li>第一步</li><li>第二步</li></ul>'))
  assert.ok(html.includes('<ol><li>打开设置</li><li>填入路径</li></ol>'))
  assert.ok(html.includes('<pre><code>cmd --run &lt;x&gt;</code></pre>'))
  assert.ok(html.includes('<strong>提醒</strong>'))
  assert.ok(html.includes('<code>code</code>'))
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
  assert.ok(!html.includes('<script>'))
  assert.ok(html.includes('href="https://example.com/doc"'))
  assert.equal(Logic.tutorialHtml(''), '')
  assert.equal(Logic.tutorialHtml(null), '')
})

// ------------------------------------------------------------ 链接显示与 AI 跳屏修复
test('链接显示：站点友好名与不裸露原始长网址的标题', () => {
  assert.equal(Logic.linkHost('https://v.douyin.com/abc?u_code=1&did=2'), 'v.douyin.com')
  assert.equal(Logic.linkHost('https://www.douyin.com/video/123'), 'douyin.com')
  assert.equal(Logic.linkHost('chat.deepseek.com/share/xyz'), 'chat.deepseek.com')
  assert.equal(Logic.linkHost('http://example.com:8080/a'), 'example.com')
  assert.equal(Logic.linkHost(''), '')
  assert.equal(Logic.linkHost('不是网址'), '')

  assert.equal(Logic.linkSiteLabel('https://v.douyin.com/abc?u_code=1'), '抖音')
  assert.equal(Logic.linkSiteLabel('iesdouyin.com'), '抖音')
  assert.equal(Logic.linkSiteLabel('chat.deepseek.com'), 'DeepSeek')
  assert.equal(Logic.linkSiteLabel('www.dedao.cn'), '得到大脑')
  assert.equal(Logic.linkSiteLabel('mp.weixin.qq.com'), '微信公众号')
  assert.equal(Logic.linkSiteLabel('b23.tv'), '哔哩哔哩')
  assert.equal(Logic.linkSiteLabel('www.example.com/article'), 'example.com')
  assert.equal(Logic.linkSiteLabel(''), '')

  assert.equal(
    Logic.linkDisplayTitle('https://v.douyin.com/abc?u_code=1', 'https://v.douyin.com/abc', 'v.douyin.com'),
    '来自抖音的链接'
  )
  assert.equal(Logic.linkDisplayTitle('正常标题', 'https://example.com', 'example.com'), '正常标题')
  assert.equal(Logic.linkDisplayTitle('', 'https://example.com', 'example.com'), '')
  assert.equal(Logic.linkDisplayTitle('http://unknown.example/abc', '', ''), '来自unknown.example的链接')
})

test('AI 助手滚动：只在底部或刚发送时跟随，读旧消息时不跳', () => {
  assert.equal(Logic.assistantAtBottom({ scrollHeight: 1000, scrollTop: 600, clientHeight: 400 }), true)
  assert.equal(Logic.assistantAtBottom({ scrollHeight: 1000, scrollTop: 570, clientHeight: 400 }), true) // 30px 内算底部
  assert.equal(Logic.assistantAtBottom({ scrollHeight: 1000, scrollTop: 550, clientHeight: 400 }), false) // 50px 不算
  assert.equal(Logic.assistantAtBottom({ scrollHeight: 1000, scrollTop: 0, clientHeight: 400 }), false)
  assert.equal(Logic.assistantAtBottom(null), false)

  assert.equal(Logic.assistantScrollTarget({ stick: true, showHistory: false, atBottom: false }), 'bottom')
  assert.equal(Logic.assistantScrollTarget({ stick: false, showHistory: false, atBottom: true }), 'bottom')
  assert.equal(Logic.assistantScrollTarget({ stick: false, showHistory: false, atBottom: false }), 'preserve')
  assert.equal(Logic.assistantScrollTarget({ stick: false, showHistory: true, atBottom: true }), 'top')
  assert.equal(Logic.assistantScrollTarget({ stick: true, showHistory: true, atBottom: false }), 'bottom')
  assert.equal(Logic.assistantScrollTarget(null), 'preserve')
})

// 源码级回归：链接卡片不再把原始长网址写进用户可见文本；AI 流程只走增量重绘。
const appSource = readFileSync(new URL('../backend/app/app.js', import.meta.url), 'utf8')

function appFunctionBody(name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{')
  const match = re.exec(appSource)
  if (!match) return ''
  let depth = 0
  for (let i = match.index + match[0].length - 1; i < appSource.length; i++) {
    const ch = appSource[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return appSource.slice(match.index, i + 1)
    }
  }
  return ''
}

test('旧链接记录仍不输出原始长网址，只显示来源友好名和打开原链接按钮', () => {
  assert.equal(appSource.includes('class="small muted link-url"'), false)
  assert.equal(appSource.includes("esc(linkPreview.url || '')"), false)
  assert.equal(appSource.includes('rel="noopener" class="break small">' + "' + esc(item.url)"), false)
  assert.ok(appSource.includes('function openLinkBtnHtml'))
  assert.ok(appSource.includes('function linkSiteText'))
  assert.ok(appSource.includes('linkDisplayTitle'))
  const itemSheet = appFunctionBody('itemSheetHtml')
  assert.ok(itemSheet.includes('openLinkBtnHtml(item.url)'))
  assert.equal(itemSheet.includes("esc(item.url) + '</a>"), false)
})

test('AI 面板：发送/回复/确认/元数据只走 renderAssistant，不整页 render()', () => {
  const aiFns = [
    'loadAssistantMeta', 'openAssistant', 'closeAssistant', 'doAgentSend', 'doAgentConfirm',
    'doAgentStop', 'doAgentNew', 'doAgentSetMode', 'doAgentOpenConversation',
    'doAgentDeleteConversation', 'doAgentClearConversations', 'agentHeaderBack'
  ]
  for (const name of aiFns) {
    const body = appFunctionBody(name)
    assert.ok(body.length > 0, name + ' 函数不存在')
    assert.equal(/\brender\s*\(/.test(body), false, name + ' 不应再整页 render()')
  }
  assert.ok(appFunctionBody('doAgentSend').includes('renderAssistant()'))
  assert.ok(appFunctionBody('doAgentConfirm').includes('renderAssistant()'))
  assert.ok(appFunctionBody('loadAssistantMeta').includes('renderAssistant()'))
  assert.ok(appFunctionBody('openAssistant').includes('renderAssistant()'))
  assert.ok(appFunctionBody('closeAssistant').includes('renderAssistant()'))
  // 工具改了数据时刷新主页面数据，但刷新路径通过 renderAssistant 保住 AI 面板
  assert.ok(appFunctionBody('doAgentSend').includes('refreshCurrent()'))
  assert.ok(appFunctionBody('doAgentConfirm').includes('refreshCurrent()'))
  assert.ok(appSource.includes('function agentRunsChangedData'))

  const assistantRender = appFunctionBody('renderAssistant')
  assert.ok(assistantRender.includes("getElementById('assistant-root')"))
  assert.ok(assistantRender.includes('#assistant-head'))
  assert.ok(assistantRender.includes('#assistant-pillbar'))
  assert.ok(assistantRender.includes('#agent-input'))
  assert.ok(assistantRender.includes('assistantAtBottom'))
  assert.ok(assistantRender.includes('assistantScrollTarget'))
  assert.ok(assistantRender.includes('panel-enter'))

  // 整页 render 只把 AI 面板交给增量路径，不再自己重建 #assistant-root
  const fullRender = appFunctionBody('render')
  assert.ok(fullRender.includes('renderAssistant()'))
  assert.equal(fullRender.includes('agentRoot.innerHTML'), false)
  assert.equal(fullRender.includes("getElementById('assistant-root')"), false)
})

test('链接导入入口已移除：导入向导不再有链接步骤，采集面板不再有链接/剪贴板卡片', () => {
  const wizard = appFunctionBody('importWizardHtml')
  assert.ok(wizard.length > 0)
  assert.equal(wizard.includes('import-link-start'), false)
  assert.equal(wizard.includes('链接 / 网页'), false)
  assert.equal(wizard.includes('linkpreview'), false)
  assert.equal(wizard.includes('linkresult'), false)
  assert.equal(appSource.includes('data-act="link-fetch"'), false)
  assert.equal(appSource.includes('data-act="link-save"'), false)
  assert.equal(appSource.includes('data-act="collection-open-link"'), false)
  assert.equal(appSource.includes('data-act="import-link-start"'), false)
  assert.equal(appSource.includes('clipwatch-toggle'), false)
  assert.equal(appSource.includes('clipboard-banner'), false)
  assert.equal(appSource.includes('检测到剪贴板链接'), false)
  assert.equal(appSource.includes('/link/fetch'), false)
  assert.equal(appSource.includes('/link/import'), false)
  assert.equal(appSource.includes('/link/settings'), false)
  assert.equal(appSource.includes('得到大脑官方接口（'), false)
  assert.equal(appSource.includes('link-dedao-official'), false)
  assert.equal(appSource.includes('link-dedao-path'), false)
  // 旧版原生剪贴板监听在启动时关闭，避免入口移除后仍在读剪贴板
  assert.ok(appFunctionBody('init').includes('setClipboardWatch(false)'))
})

test('得到大脑连接：可选 Client ID 可回填并随保存提交，API Key 只显示掩码且不存前端', () => {
  const off = Logic.dedaoSettingsView(null)
  assert.equal(off.hasApiKey, false)
  assert.equal(off.sourceReady, false)
  assert.equal(off.badgeText, '需配置 API Key')
  assert.equal(off.keyUrl, 'https://www.biji.com/openapi?tab=keys')
  assert.equal(off.baseUrl, 'https://openapi.biji.com')
  assert.equal(off.apiKeyHint, '')
  assert.equal(off.clientId, '')
  assert.equal(off.defaultClientId, '')
  assert.equal(off.sourceReady, false)

  const saved = Logic.dedaoSettingsView({
    hasApiKey: true,
    apiKeyHint: '••••1234',
    sourceReady: false,
    message: 'API Key 已保存，尚未验证',
    clientId: 'cli_custom_1234',
    defaultClientId: 'cli_default_app'
  })
  assert.equal(saved.hasApiKey, true)
  assert.equal(saved.sourceReady, false)
  assert.equal(saved.apiKeyHint, '••••1234')
  assert.equal(saved.clientId, 'cli_custom_1234')
  assert.equal(saved.defaultClientId, 'cli_default_app')
  assert.equal(saved.badgeText, '已保存 API Key')
  assert.equal(saved.message, 'API Key 已保存，尚未验证')

  const ready = Logic.dedaoSettingsView({
    hasApiKey: true,
    apiKeyHint: '••••1234',
    sourceReady: true,
    message: '连接正常',
    keyUrl: 'https://example.com/keys',
    clientId: 'cli_custom_1234'
  })
  assert.equal(ready.sourceReady, true)
  // 只保存了 Key 不代表连接成功，必须等测试连接真正成功
  assert.equal(ready.badgeText, '已保存 API Key')
  assert.equal(ready.connected, false)
  assert.equal(ready.tone, 'warn')
  assert.equal(ready.keyUrl, 'https://example.com/keys')
  assert.equal(ready.message, '连接正常')
  assert.equal(ready.clientId, 'cli_custom_1234')

  const ui = appFunctionBody('dedaoConnectionCardHtml')
  assert.ok(ui.length > 0)
  assert.ok(ui.includes('连接得到大脑'))
  assert.ok(ui.includes('id="dedao-api-key"'))
  assert.ok(ui.includes('type="password"'))
  assert.ok(ui.includes('autocomplete="off"'))
  assert.ok(ui.includes('data-act="dedao-save"'))
  assert.ok(ui.includes('data-act="dedao-clear"'))
  assert.ok(ui.includes('data-act="dedao-test"'))
  assert.ok(ui.includes('去获取 API Key'))
  assert.ok(ui.includes('view.keyUrl'))
  assert.ok(ui.includes('view.apiKeyHint'))
  assert.ok(ui.includes('view.tone'))
  assert.ok(ui.includes('view.message'))
  assert.ok(ui.includes('Key ID'))
  assert.ok(ui.indexOf('data-scroll-anchor="dedao-actions"') < ui.indexOf('测试连接失败：'))
  // Client ID 是普通文本框，可回填已保存值；API Key 仍是密码框且不预填
  assert.ok(ui.includes('id="dedao-client-id"'))
  assert.ok(/id="dedao-client-id"[^>]*type="text"/.test(ui))
  assert.ok(/id="dedao-client-id"[^>]*value=/.test(ui))
  assert.ok(ui.includes("esc(view.clientId || '')"))
  assert.ok(ui.includes('留空使用默认应用'))
  assert.ok(ui.includes('cli_ 开头的 Client ID'))
  assert.ok(ui.includes('view.defaultClientId'))
  assert.ok(ui.includes('getnote 命令行登录拿到的 Key'))
  assert.ok(ui.includes('Client ID 不是密钥'))
  assert.equal(/id="dedao-api-key"[^>]*\bvalue=/.test(ui), false)
  // 流程提示先添加来源，再立即导入
  assert.ok(ui.includes('添加来源（如还没加）→ 立即导入'))

  const save = appFunctionBody('saveDedaoSettings')
  assert.ok(save.includes("api('/dedao/settings'"))
  assert.ok(save.includes('clientId: clientId'))
  assert.ok(save.includes('body: payload'))
  assert.ok(save.includes("getElementById('dedao-client-id')"))
  assert.ok(save.includes('savedClientEl.value = ' + "String((ds.data && ds.data.clientId) || '')"))
  assert.ok(save.includes('savedKeyEl.value = ' + "''"))
  assert.ok(save.includes("getElementById('dedao-api-key')"))
  // 已保存 API Key 时，允许只保存/清除 Client ID（不重复提交明文 Key）
  assert.ok(save.includes('if (!key && !view.hasApiKey)'))
  assert.ok(save.includes('if (key) payload.apiKey = key'))
  assert.equal(save.includes('refreshDedaoAfterChange'), false)
  assert.ok(save.includes('Key ID'))
  assert.equal(save.includes('localStorage'), false)
  assert.equal(save.includes('ds.data.apiKey'), false)
  const testFn = appFunctionBody('testDedaoConnection')
  assert.ok(testFn.includes("api('/dedao/test'"))
  assert.ok(testFn.includes("method: 'POST'"))
  assert.ok(testFn.includes('toast('))
  assert.ok(testFn.includes('dedao-client-id'))
  assert.ok(testFn.includes('保存 API Key / Client ID'))
  assert.equal(testFn.includes('refreshDedaoAfterChange'), false)
  assert.ok(testFn.includes("testBtn.textContent = '测试中…'"))
  const clear = appFunctionBody('clearDedaoSettings')
  assert.ok(clear.includes('clearApiKey: true'))
  assert.ok(clear.includes('clearedKeyEl.value = ' + "''"))
  assert.ok(clear.includes('clearedClientEl.value = ' + "String((ds.data && ds.data.clientId) || '')"))
  const refresh = appFunctionBody('refreshDedaoAfterChange')
  assert.ok(refresh.includes('loadSources()'))
  assert.ok(refresh.includes("api('/source/check'"))
  assert.ok(refresh.includes("type: 'dedao'"))
})

test('得到大脑卡片：显示连接状态，未连接时不走看教程/检测环境 CLI 流程', () => {
  const card = appFunctionBody('selfBuiltCardHtml')
  assert.ok(card.includes('dedaoConnectionCardHtml()'))
  assert.ok(card.includes("type === 'dedao'"))
  assert.ok(card.includes("'需配置 API Key'") || card.includes('dedaoConn.badgeText'))
  const dedaoBlock = card.slice(card.indexOf("if (isDedao) {"), card.indexOf('var reqText = types.dependencySummary'))
  assert.ok(dedaoBlock.length > 0)
  assert.equal(dedaoBlock.includes('tutorial-open'), false)
  assert.equal(dedaoBlock.includes('source-check'), false)
  assert.ok(dedaoBlock.includes('sourceRowHtml(src, { available: true, description:'))
  assert.ok(dedaoBlock.includes('sourceCompactRowHtml(src, '))
  const sheet = appFunctionBody('sourcesSheetHtml')
  assert.ok(sheet.includes('自建采集 / 连接'))
  // 打开采集面板时加载 /dedao/settings，不再加载 /link/settings
  const opener = appFunctionBody('openCollectionPanel')
  assert.ok(opener.includes('loadDedaoSettings()'))
  assert.equal(opener.includes('loadLinkSettings'), false)
})

test('得到大脑笔记：收件箱详情按 Markdown 渲染，标题/来源/标签保留', () => {
  assert.equal(Logic.isMarkdownItem({ source: 'dedao', text: '### 标题' }), true)
  assert.equal(Logic.isMarkdownItem({ source: 'manual', meta: { format: 'markdown' } }), true)
  assert.equal(Logic.isMarkdownItem({ source: 'manual', meta: { contentFormat: 'md' } }), true)
  assert.equal(Logic.isMarkdownItem({ source: 'manual' }), false)
  assert.equal(Logic.isMarkdownItem(null), false)
  const rendered = Logic.mdLite('### 今日要点\n\n**重点**\n\n- 第一条\n- 第二条')
  assert.ok(rendered.includes('<strong>今日要点</strong>'))
  assert.ok(rendered.includes('<strong>重点</strong>'))
  assert.ok(rendered.includes('• 第一条'))
  assert.equal(rendered.includes('###'), false)
  assert.equal(rendered.includes('**'), false)
  assert.ok(Logic.mdLite('<img src=x onerror=alert(1)>').includes('&lt;img'))
  const plain = Logic.markdownPlainText('### 今日要点\n\n**重点**\n\n- 第一条\n- 第二条', 100)
  assert.equal(plain.includes('###'), false)
  assert.equal(plain.includes('**'), false)
  assert.ok(plain.includes('今日要点'))
  assert.ok(plain.includes('重点'))
  assert.ok(plain.includes('• 第一条'))
  assert.ok(Logic.markdownPlainText('x'.repeat(200), 10).endsWith('…'))

  const sheet = appFunctionBody('itemSheetHtml')
  assert.ok(sheet.includes('Logic.isMarkdownItem(item)'))
  assert.ok(sheet.includes('md(item.text)'))
  assert.ok(sheet.includes('item-md'))
  assert.ok(sheet.includes('item.tags'))
  assert.ok(sheet.includes('（这条记录没有正文）'))
  const card = appFunctionBody('itemCardHtml')
  assert.ok(card.includes('Logic.markdownPlainText(item.text, 180)'))
})
