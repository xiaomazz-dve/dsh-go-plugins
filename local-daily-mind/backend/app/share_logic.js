/* 今日大脑 · 前端纯逻辑（不依赖 DOM，便于离线测试） */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DailyMindLogic = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function buildShareItem(share) {
    share = share || {};
    var text = String(share.text || '').trim();
    var subject = String(share.subject || '').trim();
    if (!text && !subject) return null; // 正文和标题都为空才放弃
    var urlMatch = text.match(/https?:\/\/[^\s]+/);
    var title = subject || (text ? text.split(/\n/)[0].slice(0, 60) : '');
    return {
      source: 'share',
      kind: urlMatch && text && text.length < 300 ? 'link' : 'note',
      title: title || '未命名分享',
      text: text,
      url: urlMatch ? urlMatch[0] : ''
    };
  }

  function backAction(state) {
    // state: {sheetOpen, tab, offline}
    if (state && state.offline) return 'exit';
    if (state && state.sheetOpen) return 'close-sheet';
    if (state && state.tab !== 'today') return 'switch-today';
    return 'exit';
  }

  function parseTemperature(raw) {
    if (raw === '' || raw === null || raw === undefined) return NaN;
    var n = Number(raw);
    if (isNaN(n)) return NaN;
    return Math.max(0, Math.min(2, n));
  }

  function modelErrorKind(data, status) {
    if (data && data.errorKind) return String(data.errorKind);
    if (status === 401) return 'model-missing';
    return '';
  }

  function friendlyModelMessage(err, data, status) {
    var kind = (err && err.kind) || modelErrorKind(data, status);
    if (kind === 'model-missing') return '还没配置可用的模型，去设置里填写 API Key';
    var msg = (err && err.message) || (data && data.error) || '';
    msg = String(msg);
    // 防御：绝不把原始 JSON 响应展示给用户
    if (msg.indexOf('{"error"') !== -1 || msg.indexOf('{ "error"') !== -1) {
      return '模型服务出错，请到设置里检查接口地址、模型名和 API Key';
    }
    return msg || '生成失败，请稍后重试';
  }

  function snapshotInputs(doc) {
    var out = [];
    var els = doc && doc.querySelectorAll ? doc.querySelectorAll('input, textarea, select') : [];
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!el.id) continue;
      if (el.type === 'file') continue; // 文件框的值不能由脚本恢复，不参与输入保留
      out.push({
        id: el.id,
        value: el.value == null ? '' : String(el.value),
        checked: !!el.checked,
        type: el.type || ''
      });
    }
    return out;
  }

  function restoreInputs(doc, snap) {
    if (!doc || !doc.getElementById || !snap) return 0;
    var n = 0;
    for (var i = 0; i < snap.length; i++) {
      var el = doc.getElementById(snap[i].id);
      if (!el) continue;
      if (el.type === 'file') continue;
      if (snap[i].type === 'checkbox') el.checked = snap[i].checked;
      else if (String(el.value) !== snap[i].value) el.value = snap[i].value;
      n++;
    }
    return n;
  }

  var ROLE_LABELS = { '用户': 'me', '助手': 'assistant', DeepSeek: 'assistant', Grok: 'assistant' };

  function parseConversation(text) {
    var turns = [];
    var lines = String(text || '').split('\n');
    var current = null;
    for (var i = 0; i < lines.length; i++) {
      var m = /^【(.+?)】(.*)$/.exec(lines[i]);
      if (m && ROLE_LABELS[m[1]]) {
        current = { role: ROLE_LABELS[m[1]], text: m[2] };
        turns.push(current);
      } else if (current) {
        current.text += '\n' + lines[i];
      }
    }
    return turns;
  }

  function conversationSnippet(item) {
    var turns = parseConversation(item && item.text);
    for (var i = 0; i < turns.length; i++) {
      if (turns[i].role === 'me' && turns[i].text.trim()) {
        return turns[i].text.replace(/\s+/g, ' ').slice(0, 120);
      }
    }
    return String((item && item.text) || '').replace(/\s+/g, ' ').slice(0, 120);
  }

  function dayKey(iso) {
    var m = /^(\d{4}-\d{2}-\d{2})/.exec(String(iso || ''));
    return m ? m[1] : '';
  }

  // ------------------------------------------------------------ AI 助手纯逻辑
  function agentModeMeta(mode) {
    var map = {
      qa: { label: '问答', hint: '问它问题，它查给你看', write: false },
      operate: { label: '帮我操作', hint: '让它帮你把事做了，做之前会问你', write: true },
      teach: { label: '教我使用', hint: '一步步教你怎么用', write: false }
    };
    return map[mode] || map.qa;
  }

  function agentModeAllowed(mode, capabilitySupported) {
    if (mode === 'qa') return true;
    return capabilitySupported !== false;
  }

  function agentReadyFromModel(model) {
    if (!model) return false;
    if (!model.baseUrl) return false;
    if (model.hasApiKey) return true;
    return !!(model.effectiveAuth && model.effectiveAuth !== 'none');
  }

  function agentExamples(mode) {
    var map = {
      qa: ['今天收了哪些？', '我最近记过关于什么？', '帮我看看哪个来源失败了'],
      operate: ['帮我记一条：今天想到的一个点子', '把今天待办里的第一条标为完成', '重新生成今天的总结'],
      teach: ['怎么添加一个学习计划？', '怎么导入聊天记录？', '怎么添加一个导入来源？']
    };
    return (map[mode] || map.qa).slice();
  }

  function agentErrorText(kind, message) {
    var map = {
      'model-missing': '还没连接 AI 助手。连接后就能继续对话。',
      'unsupported-tools': '当前模型只支持问答，不能帮你改数据或操作 App；可以在设置里换一个支持工具调用的模型。',
      'network': '现在没网，或连不上模型服务；请检查网络或接口地址后再试一次。',
      'http': '模型服务现在有点忙，过一会儿再试。',
      'format': '模型返回的内容格式不对，请换一个模型试试。',
      'busy': '上一条还在处理，请稍等。',
      'pending': '上一个操作还在等你确认，请先点「同意」或「取消」。',
      'pending-missing': '这个操作已经过期或不存在，请重新说一次。',
      'ai-disabled': 'AI 助手已关闭。你仍然可以记录、查看和编辑本地内容；可在「设置」里重新打开。',
      'consent-required': '使用 AI 前，请先在「设置 → 隐私与 AI」确认：记录内容会发给你配置的模型服务。',
      'offline': '现在没网：AI 功能暂时用不了，记录、查看和编辑不受影响。'
    };
    if (map[kind]) return map[kind];
    var msg = String(message || '').trim();
    if (!msg || msg.indexOf('{"error"') !== -1) return '这次没处理成功，可以换个说法再试一次。';
    return msg;
  }

  function agentToolsSummary(tools) {
    var rows = Array.isArray(tools) ? tools : [];
    var read = 0, write = 0, failed = 0, cancelled = 0;
    for (var i = 0; i < rows.length; i++) {
      var t = rows[i] || {};
      if (t.status === 'cancelled') {
        cancelled++;
      } else if (t.level === 2) {
        write++;
      } else {
        read++;
      }
      if (t.status === 'error') failed++;
    }
    var parts = [];
    if (read) parts.push('已查看 ' + read + ' 项信息');
    if (write) parts.push('已处理 ' + write + ' 项操作');
    if (failed) parts.push(failed + ' 项没成功');
    if (cancelled) parts.push(cancelled + ' 项已取消');
    return { read: read, write: write, failed: failed, cancelled: cancelled, text: parts.join('，') || '已处理' };
  }

  function agentPendingView(pending) {
    if (!pending || !pending.id) return null;
    return {
      heading: '需要你确认',
      title: String(pending.title || '执行操作'),
      detail: String(pending.detail || ''),
      consequences: Array.isArray(pending.consequences) ? pending.consequences.slice(0, 5) : [],
      validity: '2 分钟内有效',
      confirmLabel: '同意',
      cancelLabel: '取消'
    };
  }

  function agentPageContext(tab, sheetType, sheetItemId) {
    if (sheetType === 'item' && sheetItemId) return { page: 'item', pageItemId: sheetItemId };
    if (sheetType === 'settings') return { page: 'settings', pageItemId: '' };
    if (sheetType === 'sources' || sheetType === 'source-add') return { page: 'sources', pageItemId: '' };
    if (sheetType === 'import') return { page: 'import', pageItemId: '' };
    var map = { today: 'today', inbox: 'inbox', reports: 'reports', action: 'action' };
    return { page: map[tab] || 'today', pageItemId: '' };
  }

  // 模式胶囊的点击行为：默认在当前页直接切换（不跳转）；可选跳转到该模式的独立页面。
  function agentPillOptions() {
    return [
      { value: 'inline', label: '在当前页直接切换', desc: '点胶囊后留在当前对话里切换模式，不跳转' },
      { value: 'page', label: '跳转到独立页面', desc: '每个模式有自己的全屏页，点胶囊进入该模式的页面' }
    ];
  }

  function parseAgentPillBehavior(raw) {
    var s = String(raw == null ? '' : raw).trim().toLowerCase();
    return s === 'page' ? 'page' : 'inline';
  }

  function agentPillBehaviorLabel(value) {
    return parseAgentPillBehavior(value) === 'page' ? '跳转到独立页面' : '在当前页直接切换';
  }

  function agentPillBehaviorDesc(value) {
    return parseAgentPillBehavior(value) === 'page'
      ? '点胶囊会进入该模式的独立全屏页（每个模式各保留一页）'
      : '点胶囊会在当前对话里直接切换模式，不跳转';
  }

  // ------------------------------------------------------------ 语音纯逻辑（阶段 4）
  // 语音识别错误码 → 人话（与 Android VoiceController 保持一致；兜底用）
  function voiceErrorText(code) {
    var map = {
      '1': '语音识别连不上服务，请检查网络；也可以直接打字。',
      '2': '语音识别连不上网络服务，请检查网络；也可以直接打字。',
      '3': '没有录到声音，请再试一次，或直接打字。',
      '4': '语音识别服务出错，请稍后再试，或直接打字。',
      '5': '语音服务异常，请重开应用再试，或直接打字。',
      '6': '没听清（没等到声音），再说一次，或直接打字。',
      '7': '没听清，再说一次，或直接打字。',
      '8': '语音服务正忙，稍后再试，或直接打字。',
      '9': '没有麦克风权限，请到设置里打开，或直接打字。',
      '10': '语音识别不支持中文，请直接打字。',
      '12': '这台手机的语音识别不支持中文，请直接打字。'
    };
    return map[String(code)] || '语音识别出错了，请直接打字。';
  }

  // 把 AI 回复整理成可朗读文本：去 Markdown / 链接 / 代码块，截断到约 280 字
  function voiceSpeakText(reply) {
    var s = String(reply == null ? '' : reply).trim();
    if (!s) return '';
    s = s
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`[^`]*`/g, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*_~#>|\-]/g, ' ')
      .replace(/\bhttps?:\/\/\S+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (s.length > 280) s = s.slice(0, 280) + '，更多内容请看屏幕。';
    return s;
  }

  // 语音识别出结果后是否自动发送：问答模式自动发送；帮我操作/教我使用先填到输入框等用户确认
  function voiceAutoSend(mode) {
    return mode === 'qa';
  }

  // 首次打开的一句式欢迎（尊重用户自定义的 AI 名字，默认「AI 助手」）
  function agentWelcomeText(name) {
    return '你好，我是你的' + (name || 'AI 助手') + '，可以帮你导入记录、整理内容、管理待办，不会操作直接问我。';
  }

  // ------------------------------------------------------------ AI 面板增量渲染纯逻辑
  // 消息列表是否已经在底部（留一点余量，避免滚动位置差几像素就判定为“不在底部”）。
  function assistantAtBottom(input, threshold) {
    if (!input) return false;
    var h = Number(input.scrollHeight) || 0;
    var top = Number(input.scrollTop) || 0;
    var vh = Number(input.clientHeight) || 0;
    var gap = Number(threshold);
    if (!isFinite(gap) || gap < 0) gap = 48;
    return (h - top - vh) <= gap;
  }

  // 增量重绘后消息列表的滚动目标：底部 / 顶部（历史列表） / 保持原位置（用户在读旧消息）。
  function assistantScrollTarget(input) {
    input = input || {};
    if (input.stick) return 'bottom';
    if (input.showHistory) return 'top';
    if (input.atBottom) return 'bottom';
    return 'preserve';
  }

  // ------------------------------------------------------------ 离线语音包（阶段 4.2）
  // 播报引擎：系统语音 / 离线语音包
  function voiceEngineOptions() {
    return [
      { value: 'system', label: '系统语音' },
      { value: 'pack', label: '离线语音包' }
    ];
  }

  function parseVoiceEngine(raw) {
    var s = String(raw == null ? '' : raw).trim().toLowerCase();
    return s === 'pack' ? 'pack' : 'system';
  }

  function voiceEngineLabel(value) {
    return parseVoiceEngine(value) === 'pack' ? '离线语音包' : '系统语音';
  }

  // 语速：慢一点 0.8 / 正常 1.0 / 快一点 1.2
  function voiceSpeedOptions() {
    return [
      { value: '0.8', label: '慢一点' },
      { value: '1.0', label: '正常' },
      { value: '1.2', label: '快一点' }
    ];
  }

  function parseVoiceSpeed(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (s === '0.8' || s === '1.2') return s;
    return '1.0';
  }

  function voiceSpeedLabel(value) {
    var s = parseVoiceSpeed(value);
    if (s === '0.8') return '慢一点';
    if (s === '1.2') return '快一点';
    return '正常';
  }

  // 默认 4 个音色（与 Android OfflineTtsEngine 顶部常量一致；native 的 voicePackList() 为准）
  function defaultVoicePacks() {
    return [
      { id: '0', name: '温柔女声', sid: 10 },
      { id: '1', name: '知性女声', sid: 33 },
      { id: '2', name: '沉稳男声', sid: 21 },
      { id: '3', name: '元气男声', sid: 45 }
    ];
  }

  // 解析 native 返回的音色 JSON（逐字段校验，不信任外部数据；拿不到就回退默认 4 个）
  function parseVoicePacks(raw) {
    var arr = raw;
    if (typeof raw === 'string') {
      try { arr = JSON.parse(raw); } catch (e) { arr = null; }
    }
    if (!Array.isArray(arr) || !arr.length) return defaultVoicePacks();
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var p = arr[i] || {};
      var id = String(p.id == null ? i : p.id).trim() || String(i);
      var name = String(p.name || '').trim() || ('音色 ' + (i + 1));
      var sid = Number(p.sid);
      if (!isFinite(sid)) sid = i;
      out.push({ id: id, name: name, sid: sid });
    }
    return out.length ? out : defaultVoicePacks();
  }

  // 归一化音色 id：非法或不在列表里时回退到第一个
  function normalizeVoicePackId(raw, packs) {
    var list = (Array.isArray(packs) && packs.length) ? packs : defaultVoicePacks();
    var id = String(raw == null ? '' : raw).trim();
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].id) === id) return String(list[i].id);
    }
    return String(list[0].id);
  }

  // ------------------------------------------------------------ 模型服务商预置（选服务商 → 选模型 → 填 Key）
  // 说明：模型列表是常用清单，不是全集；需要别的模型时可选「自定义」手填接口地址和模型名。
  function modelProviderList() {
    return [
      {
        id: 'deepseek',
        name: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/v1',
        models: ['deepseek-flash', 'deepseek-chat', 'deepseek-reasoner'],
        keyHint: '去 platform.deepseek.com 注册登录 →「API keys」创建一个 Key。'
      },
      {
        id: 'dashscope',
        name: '通义千问',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        models: ['qwen-plus', 'qwen-max', 'qwen-turbo'],
        keyHint: '去阿里云百炼 bailian.console.aliyun.com →「API-KEY」创建一个 Key。'
      },
      {
        id: 'moonshot',
        name: 'Kimi',
        baseUrl: 'https://api.moonshot.cn/v1',
        models: ['kimi-latest', 'kimi-k2-0905-preview', 'kimi-k2-turbo-preview', 'moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'],
        keyHint: '去 platform.moonshot.cn →「API Key 管理」创建一个 Key。'
      },
      {
        id: 'zhipu',
        name: '智谱 GLM',
        baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        models: ['glm-4.5', 'glm-4.5-air', 'glm-4-plus', 'glm-4-flash', 'glm-4-long'],
        keyHint: '去 open.bigmodel.cn →「API 密钥」创建一个 Key。'
      },
      {
        id: 'siliconflow',
        name: '硅基流动',
        baseUrl: 'https://api.siliconflow.cn/v1',
        models: ['deepseek-ai/DeepSeek-V3', 'deepseek-ai/DeepSeek-R1', 'Qwen/Qwen3-8B', 'Qwen/Qwen2.5-72B-Instruct'],
        keyHint: '去 cloud.siliconflow.cn →「API 密钥」创建一个 Key。'
      },
      {
        id: 'openai',
        name: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1', 'o4-mini'],
        keyHint: '去 platform.openai.com →「API keys」创建一个 Key（需要能访问该服务）。'
      },
      {
        id: 'custom',
        name: '自定义',
        baseUrl: '',
        models: [],
        keyHint: '按你的模型服务商要求填写；不需要 Key 的本机模型可以留空。'
      }
    ];
  }

  function normalizeBaseUrl(url) {
    var s = String(url == null ? '' : url).trim().replace(/\s+/g, '');
    if (!s) return '';
    while (s.length > 1 && s.charAt(s.length - 1) === '/') s = s.slice(0, -1);
    return s;
  }

  // 按接口地址识别服务商：空地址按默认 DeepSeek；匹配不到返回 custom。
  function matchModelProvider(baseUrl) {
    var raw = normalizeBaseUrl(baseUrl);
    if (!raw) return 'deepseek';
    var lower = raw.toLowerCase();
    var list = modelProviderList();
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (p.id === 'custom') continue;
      if (normalizeBaseUrl(p.baseUrl).toLowerCase() === lower) return p.id;
    }
    // 容错：只填了服务商的域名（如 https://api.deepseek.com），也算识别到
    var m = /^https?:\/\/([^\/]+)(\/.*)?$/i.exec(lower);
    if (!m) return 'custom';
    var host = m[1];
    var path = (m[2] || '').replace(/\/+$/, '');
    for (var j = 0; j < list.length; j++) {
      var q = list[j];
      if (q.id === 'custom') continue;
      var qm = /^https?:\/\/([^\/]+)(\/.*)?$/i.exec(normalizeBaseUrl(q.baseUrl).toLowerCase());
      if (!qm || qm[1] !== host) continue;
      var qpath = (qm[2] || '').replace(/\/+$/, '');
      if (!path || path === qpath || (qpath && qpath.indexOf(path + '/') === 0)) return q.id;
    }
    return 'custom';
  }

  function modelProviderById(id) {
    var key = String(id == null ? '' : id).trim().toLowerCase();
    var list = modelProviderList();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === key) return list[i];
    }
    for (var j = 0; j < list.length; j++) {
      if (list[j].id === 'custom') return list[j];
    }
    return list[list.length - 1];
  }

  // 模型下拉选项：预置常用模型；当前模型不在清单里时保留在最前面，避免保存时丢模型名。
  function modelNameOptions(providerId, currentName) {
    return modelOptionsFor(providerId, currentName, []);
  }

  // 合并模型来源：优先用从服务商拉到的列表（替换预置），为空则回退预置；
  // 去重并保留当前已填的模型名（即使它不在列表里），避免保存时丢失。
  function mergeModelOptions(preset, fetched, currentName) {
    var source = (Array.isArray(fetched) && fetched.length) ? fetched : (Array.isArray(preset) ? preset : []);
    var out = [];
    for (var i = 0; i < source.length; i++) {
      var name = String(source[i] == null ? '' : source[i]).trim();
      if (name && out.indexOf(name) === -1) out.push(name);
    }
    var cur = String(currentName == null ? '' : currentName).trim();
    if (cur && out.indexOf(cur) === -1) out.unshift(cur);
    return out;
  }

  function modelOptionsFor(providerId, currentName, fetchedModels) {
    var p = modelProviderById(providerId);
    return mergeModelOptions(p.models || [], fetchedModels || [], currentName);
  }

  // 刷新模型列表失败时的提示：保证包含「可以手动填写模型名」的兜底说明。
  function modelListErrorText(raw) {
    var msg = String(raw == null ? '' : raw).trim();
    if (!msg) msg = '没有拿到模型列表';
    if (msg.indexOf('可以手动填写') === -1) msg += '，可以手动填写模型名';
    return msg;
  }

  function modelKeyHint(providerId) {
    var p = modelProviderById(providerId);
    return p.keyHint || '';
  }

  // ------------------------------------------------------------ 悬浮球拖动/吸附几何（纯计算）
  function parseAiFabPos(raw) {
    var data = raw;
    if (typeof raw === 'string') {
      try { data = JSON.parse(raw); } catch (e) { return null; }
    }
    if (!data || typeof data !== 'object') return null;
    var x = Number(data.x);
    var y = Number(data.y);
    if (!isFinite(x) || !isFinite(y)) return null;
    var side = data.side === 'left' ? 'left' : 'right';
    return { x: x, y: y, side: side };
  }

  function fabBounds(vw, vh, fabW, fabH, insets, tabbarTop) {
    var safe = insets || {};
    var top = Number(safe.top) || 0;
    var bottom = Number(safe.bottom) || 0;
    var left = Number(safe.left) || 0;
    var right = Number(safe.right) || 0;
    vw = Number(vw) || 360;
    vh = Number(vh) || 640;
    fabW = Number(fabW) || 48;
    fabH = Number(fabH) || 48;
    var minX = left + 8;
    var maxX = vw - right - fabW - 8;
    if (maxX < minX) {
      minX = Math.max(0, left + 4);
      maxX = Math.max(minX, vw - right - fabW - 4);
    }
    var barTop = Number(tabbarTop);
    if (!isFinite(barTop) || barTop <= 0) barTop = vh - 64 - bottom;
    var minY = top + 8;
    var maxY = barTop - fabH - 8;
    if (maxY < minY) maxY = Math.max(minY, vh - bottom - fabH - 8);
    return { minX: minX, maxX: maxX, minY: minY, maxY: maxY };
  }

  function clampFabPos(x, y, bounds) {
    var b = bounds || {};
    var minX = Number(b.minX) || 0;
    var maxX = Number(b.maxX) || 0;
    var minY = Number(b.minY) || 0;
    var maxY = Number(b.maxY) || 0;
    var px = Number(x);
    var py = Number(y);
    if (!isFinite(px)) px = minX;
    if (!isFinite(py)) py = minY;
    return {
      x: Math.max(minX, Math.min(maxX, px)),
      y: Math.max(minY, Math.min(maxY, py))
    };
  }

  // 松手吸附：按悬浮球中心点离哪边近，吸到左/右边缘；纵向只做 clamp。
  function snapFabPos(x, y, fabW, bounds, vw) {
    var b = bounds || {};
    var width = Number(fabW) || 48;
    var viewW = Number(vw) || 360;
    var p = clampFabPos(x, y, b);
    var side = (p.x + width / 2) < (viewW / 2) ? 'left' : 'right';
    var sx = side === 'left' ? (Number(b.minX) || 0) : (Number(b.maxX) || 0);
    return { x: sx, y: p.y, side: side };
  }

  // ------------------------------------------------------------ 数字滚动纯逻辑
  // 比较上一次和本次显示的数字：位数不同或首次出现从 0 开始；相同则不动。
  function rollDigits(prev, next) {
    var to = String(next == null ? '' : next);
    if (!/^\d+$/.test(to)) return null;
    var from = String(prev == null ? '' : prev);
    if (!/^\d+$/.test(from) || from.length !== to.length) {
      from = new Array(to.length + 1).join('0');
    }
    return { from: from.split(''), to: to.split(''), changed: from !== to };
  }

  // ------------------------------------------------------------ 链接导入纯逻辑
  // 用户只粘贴域名/路径时默认补 https://；其它情况原样返回，交给后端/校验处理。
  function normalizeLinkUrl(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    // 抖音/微信分享口令里带链接：取出第一个 http(s) 地址
    var m = s.match(/https?:\/\/[^\s\u4e00-\u9fff"'<>]+/i);
    if (m) return m[0].replace(/[，。；：！？、,.;:!?）)】\]]+$/, '');
    if (/^https?:\/\//i.test(s)) return s;
    if (/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?::\d+)?(?:\/[^\s]*)?$/.test(s)) return 'https://' + s;
    return s;
  }

  function isHttpLink(raw) {
    var s = String(raw == null ? '' : raw).trim();
    return /^https?:\/\/[^\s\/]+(?:\/[^\s]*)?$/i.test(s);
  }

  // 链接预览用的正文摘要：压缩空白并截断，超长加省略号。
  function linkSnippet(text, limit) {
    var s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    var n = Number(limit) > 0 ? Math.floor(Number(limit)) : 600;
    if (s.length <= n) return s;
    return s.slice(0, n) + '…';
  }

  // ------------------------------------------------------------ 链接显示的友好信息
  // 从完整网址或站点名里取出主机名（去掉协议、路径参数、www.）；取不到返回空字符串。
  function linkHost(value) {
    var s = String(value == null ? '' : value).trim();
    if (!s) return '';
    var host = '';
    var m = /^[a-z][a-z0-9+.-]*:\/\/([^\/?#]+)/i.exec(s);
    if (m) {
      host = m[1];
    } else if (/^[A-Za-z0-9.-]+(?::\d+)?(?:[\/?#]|$)/.test(s)) {
      host = s.split(/[\/?#]/)[0];
    } else {
      return '';
    }
    host = host.replace(/^[^@]*@/, '').replace(/:\d+$/, '').toLowerCase();
    while (host.indexOf('www.') === 0) host = host.slice(4);
    if (!host || host.indexOf('.') === -1) return '';
    return host;
  }

  // 站点/域名 → 手机上好认的名字；未知域名只显示去掉 www. 的主机名（不带路径和追踪参数）。
  function linkSiteLabel(value) {
    var host = linkHost(value);
    if (!host) return '';
    var rules = [
      { suffix: ['douyin.com', 'iesdouyin.com', 'douyin.cn'], label: '抖音' },
      { suffix: ['deepseek.com'], label: 'DeepSeek' },
      { suffix: ['grok.com'], label: 'Grok' },
      { suffix: ['x.com', 'twitter.com'], label: 'X' },
      { suffix: ['dedao.cn', 'biji.com'], label: '得到大脑' },
      { suffix: ['mp.weixin.qq.com'], label: '微信公众号' },
      { suffix: ['weixin.qq.com'], label: '微信' },
      { suffix: ['bilibili.com', 'b23.tv'], label: '哔哩哔哩' },
      { suffix: ['zhihu.com'], label: '知乎' },
      { suffix: ['xiaohongshu.com', 'xhslink.com'], label: '小红书' },
      { suffix: ['youtube.com', 'youtu.be'], label: 'YouTube' },
      { suffix: ['github.com'], label: 'GitHub' }
    ];
    for (var i = 0; i < rules.length; i++) {
      for (var j = 0; j < rules[i].suffix.length; j++) {
        var suffix = rules[i].suffix[j];
        if (host === suffix || host.slice(-(suffix.length + 1)) === '.' + suffix) return rules[i].label;
      }
    }
    return host;
  }

  // 链接记录的标题若是原始网址，不直接展示（会把追踪参数露出来），改成来源说明。
  function linkDisplayTitle(title, url, site) {
    var t = String(title == null ? '' : title).trim();
    if (!t) return '';
    if (!/^https?:\/\//i.test(t)) return t;
    var label = linkSiteLabel(site || url || t);
    return label ? ('来自' + label + '的链接') : '网页链接';
  }

  // 把 AI 回复里的轻量 Markdown 转成安全 HTML：先整体转义，再只转换少量安全标记。
  function mdLite(text) {
    var s = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    s = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    var codes = [];
    s = s.replace(/`([^`\n]+)`/g, function (m, code) {
      codes.push('<code>' + code + '</code>');
      return '\u0001' + (codes.length - 1) + '\u0001';
    });
    s = s.replace(/\*\*([^\s*][^*\n]*?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/^[ \t]*#{1,6}\s+(.+)$/gm, '<strong>$1</strong>');
    s = s.replace(/^\s*[-*]\s+(.+)$/gm, '• $1');
    s = s.replace(/\n/g, '<br>');
    s = s.replace(/\u0001(\d+)\u0001/g, function (m, i) { return codes[Number(i)] || ''; });
    return s;
  }

  // 收件箱列表摘要用：去掉 Markdown 标记，保留可读文字（不生成 HTML）。
  function markdownPlainText(text, limit) {
    var s = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    s = s.replace(/```[^\n]*\n?/g, ' ');
    s = s.replace(/^[ \t]*#{1,6}\s+/gm, '');
    s = s.replace(/^[ \t]*[-*+]\s+/gm, '• ');
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '$1');
    s = s.replace(/`([^`\n]+)`/g, '$1');
    s = s.replace(/\s+/g, ' ').trim();
    var n = Number(limit) > 0 ? Math.floor(Number(limit)) : 180;
    if (s.length <= n) return s;
    return s.slice(0, n) + '…';
  }

  // ------------------------------------------------------------ 采集面板（内置 / 自建）纯逻辑
  // 自建采集（Group B）：App 不内置，需要用户自己准备环境。固定 4 个，顺序不变。
  var SELF_BUILT_TYPES = ['dsh', 'dedao', 'deepseek', 'grok'];

  function isSelfBuiltSource(type) {
    var key = String(type == null ? '' : type).trim().toLowerCase();
    if (!key) return false;
    if (SELF_BUILT_TYPES.indexOf(key) !== -1) return true;
    // 旧配置迁移过来的 id 可能带后缀，例如 deepseek-1a2b3c
    for (var i = 0; i < SELF_BUILT_TYPES.length; i++) {
      var t = SELF_BUILT_TYPES[i];
      if (key.indexOf(t + '-') === 0 || key.indexOf(t + '_') === 0) return true;
    }
    return false;
  }

  function selfBuiltSourceTypeOf(row) {
    row = row || {};
    var raws = [row.type, row.source, row.id];
    var fallback = '';
    for (var i = 0; i < raws.length; i++) {
      var raw = String(raws[i] == null ? '' : raws[i]).trim().toLowerCase();
      if (!raw) continue;
      if (!fallback) fallback = raw;
      for (var j = 0; j < SELF_BUILT_TYPES.length; j++) {
        var t = SELF_BUILT_TYPES[j];
        if (raw === t || raw.indexOf(t + '-') === 0 || raw.indexOf(t + '_') === 0) return t;
      }
    }
    return fallback;
  }

  // 首页「今天进度」副标题里的来源状态。仅在独立版、且配置的自建来源全部「需自建/不可用」时，
  // 把旧文案「来源都齐了」换成不误导的「内置采集可用 · 自建来源未配置」；其它情况保持原样。
  function collectionStatusText(input) {
    input = input || {};
    var enabled = Array.isArray(input.enabled) ? input.enabled : [];
    if (!enabled.length) return '';
    var allSelfBuiltUnavailable = enabled.every(function (row) {
      if (!row) return false;
      var type = selfBuiltSourceTypeOf(row);
      if (!isSelfBuiltSource(type)) return false;
      return row.unavailable === true || row.available === false || row.needSelfBuilt === true;
    });
    if (input.standalone && allSelfBuiltUnavailable) return '内置采集可用 · 自建来源未配置';
    var failed = enabled.filter(function (row) { return row && row.ok === false; });
    if (failed.length) return failed.length + ' 个来源失败';
    var pending = enabled.filter(function (row) { return row && row.pending === true; });
    if (pending.length) return pending.length + ' 个来源还没读';
    var done = enabled.filter(function (row) { return row && row.ok === true; });
    if (done.length === enabled.length) return '来源都齐了';
    return '';
  }

  // 内置采集（Group A）：默认可用、零配置。
  function builtinCollectionCards() {
    return [
      {
        id: 'import-file',
        title: '导出文件导入',
        sources: ['DeepSeek', 'Grok'],
        sourceLabel: 'DeepSeek / Grok',
        status: '可用',
        desc: '导入 DeepSeek / Grok 导出的聊天记录文件，解析后自动识别来源。',
        action: 'open-import'
      },
      {
        id: 'share',
        title: '系统分享',
        sources: ['系统分享'],
        sourceLabel: '系统分享',
        status: '可用',
        desc: '在其它 App 里把文字分享到今日大脑，内容会进入收件箱；链接先交给得到大脑 App 生成笔记。',
        action: ''
      },
      {
        id: 'manual',
        title: '手动记录',
        sources: ['手动记录'],
        sourceLabel: '手动记录',
        status: '可用',
        desc: '点右上角「＋」或下面的按钮，手写一条记录。',
        action: 'open-add'
      }
    ];
  }

  // 自建来源的兜底标题/说明/需要 VPN（接口返回 catalog 时以接口为准）。
  function selfBuiltCollectionMeta(type) {
    var map = {
      dsh: {
        title: 'DSH Go 对话',
        desc: '从这台手机上的 DSH Go（工作类 Agent）本地会话里读取对话。',
        needsVpn: false,
        softwareCategory: 'work_agent',
        configType: 'local_directory',
        dependencySummary: 'DSH Go 本机环境 + /root/.dsh/sessions 目录'
      },
      dedao: {
        title: '得到大脑',
        desc: '先在你的得到大脑 App 里把链接/内容整理成笔记；填好 API Key 后，今日大脑只采集得到大脑笔记。',
        needsVpn: false,
        softwareCategory: 'knowledge_base',
        configType: 'official_api',
        dependencySummary: '得到大脑 API Key'
      },
      deepseek: {
        title: 'DeepSeek 读屏',
        desc: '通过隐藏虚拟屏读屏，采集 DeepSeek（AI 聊天软件）历史对话全文。',
        needsVpn: false,
        softwareCategory: 'ai_chat',
        configType: 'virtual_screen_a11y',
        dependencySummary: 'vdisplay、wxui.jar、无障碍权限'
      },
      grok: {
        title: 'Grok 读屏',
        desc: '通过隐藏虚拟屏读屏采集 Grok（海外 AI 聊天软件）对话，需自备 VPN。',
        needsVpn: true,
        softwareCategory: 'ai_chat',
        softwareTypeCustom: 'AI 聊天软件（海外）',
        configType: 'virtual_screen_vpn',
        dependencySummary: 'vdisplay、wxui.jar、无障碍权限、可用 VPN'
      }
    };
    var key = String(type == null ? '' : type).trim().toLowerCase();
    if (map[key]) {
      return {
        title: map[key].title,
        desc: map[key].desc,
        needsVpn: map[key].needsVpn,
        softwareCategory: map[key].softwareCategory || '',
        softwareTypeCustom: map[key].softwareTypeCustom || '',
        configType: map[key].configType || '',
        dependencySummary: map[key].dependencySummary || ''
      };
    }
    return { title: key || '自建来源', desc: '', needsVpn: false };
  }

  // 软件类型固定 5 类；配置类型说明“需要自建什么”。后端会返回中文标签，这里只做兜底。
  var SOFTWARE_CATEGORY_LABELS = {
    work_agent: '工作类 Agent',
    ai_chat: 'AI 聊天软件',
    knowledge_base: '知识笔记库',
    content_feed: '内容/信息流平台',
    local_system_other: '本地/系统及其他'
  };
  var CONFIG_TYPE_LABELS = {
    local_directory: '本机目录直读',
    official_cli: '官方 CLI',
    virtual_screen_a11y: '虚拟屏 + 无障碍读屏',
    virtual_screen_vpn: '虚拟屏读屏 + VPN',
    official_api: '官方 API / Token',
    file_export: '导出文件导入',
    link_share: '链接 / 分享 / 剪贴板',
    lan_service: '局域网 / 自建服务'
  };

  // 把来源元数据整理成「软件类型 · 配置类型」显示信息。
  // meta 可以带 .standalone，也可以是兜底对象直接带 softwareCategory/configType。
  function selfBuiltTypes(meta, sourceOverride) {
    var m = meta || {};
    var st = (m.standalone && typeof m.standalone === 'object') ? m.standalone : m;
    var override = String(sourceOverride == null ? '' : sourceOverride).trim();
    var custom = override || String(st.softwareTypeCustom || '').trim();
    var category = String(st.softwareCategory || '').trim();
    var softwareLabel = custom || String(st.softwareTypeLabel || '').trim()
      || SOFTWARE_CATEGORY_LABELS[category] || SOFTWARE_CATEGORY_LABELS.local_system_other;
    var configKey = String(st.configType || '').trim();
    var configLabel = String(st.configTypeLabel || '').trim() || CONFIG_TYPE_LABELS[configKey] || '';
    var dependency = String(st.dependencySummary || '').trim();
    var line = '';
    if (softwareLabel) line = '软件类型：' + softwareLabel + (configLabel ? ' · 配置类型：' + configLabel : '');
    return {
      softwareCategory: category,
      softwareTypeCustom: custom,
      softwareTypeLabel: softwareLabel,
      configType: configKey,
      configTypeLabel: configLabel,
      dependencySummary: dependency,
      text: line
    };
  }

  // adapter META.standalone.requires 里的技术代号 → 手机上好懂的说法。
  function requirementLabel(raw) {
    var key = String(raw == null ? '' : raw).trim();
    var map = {
      dsh_sessions_dir: 'DSH Go 会话目录',
      getnote_cli: 'getnote 命令行',
      dedao_api_key: '得到大脑 API Key',
      api_key: '得到大脑 API Key',
      dedao_key: '得到大脑 API Key',
      vdisplay: '隐藏虚拟屏工具（vdisplay）',
      wxui: '读屏组件（wxui.jar）',
      vpn: 'VPN'
    };
    return map[key] || map[key.toLowerCase()] || key;
  }

  // 归一化 POST /source/check 的结果（容忍缺字段；错误消息字段用 error 兜底）。
  function normalizeSourceCheck(raw) {
    raw = raw || {};
    var missing = [];
    if (Array.isArray(raw.missing)) {
      for (var i = 0; i < raw.missing.length; i++) {
        var m = String(raw.missing[i] == null ? '' : raw.missing[i]).trim();
        if (m) missing.push(m);
      }
    } else if (raw.missing != null && String(raw.missing).trim()) {
      missing.push(String(raw.missing).trim());
    }
    var versionOk = raw.versionOk !== false && raw.versionOK !== false;
    var ok = raw.ok === true || raw.available === true;
    var available = raw.available === true || ok;
    var message = String(raw.message || raw.error || '').trim();
    return { ok: ok, available: available, missing: missing, versionOk: versionOk, message: message };
  }

  // 检测结果文案：已就绪 / 缺 xxx / 版本不匹配 + message。
  function sourceCheckText(raw) {
    var res = normalizeSourceCheck(raw);
    var label = '';
    if (res.ok) label = '已就绪';
    else if (res.missing.length) label = '缺 ' + res.missing.join('、');
    else if (!res.versionOk) label = '版本不匹配';
    else label = '还没就绪';
    // 后台的 message 通常已经是一句完整的话（缺什么 / 版本问题 / 已就绪），
    // 出错时直接展示 message，避免再拼一遍「缺 xxx」造成重复；没有 message 才退回 label。
    var text = res.ok ? (label + (res.message ? '：' + res.message : '')) : (res.message || label);
    return {
      ok: res.ok,
      tone: res.ok ? 'good' : 'warn',
      label: label,
      message: res.message,
      text: text
    };
  }

  // 得到大脑官方接口设置（GET/POST /link/settings）的展示值；默认关闭。
  function linkSettingsView(raw) {
    raw = raw || {};
    var on = raw.dedaoOfficial === true || raw.dedaoOfficial === 1 || String(raw.dedaoOfficial).toLowerCase() === 'true';
    var path = String(raw.getnotePath == null ? '' : raw.getnotePath);
    var available = raw.getnoteAvailable === true;
    var stateText = on
      ? (available ? '已开启 · getnote 可用' : '已开启 · 未找到 getnote')
      : '未开启（使用通用网页读取）';
    return { dedaoOfficial: on, getnotePath: path, getnoteAvailable: available, stateText: stateText };
  }

  // 得到大脑官方接口连接（GET/POST /dedao/settings、POST /dedao/test）的展示值。
  // 明文 API Key 只提交给后端，不进入这里；这里只有掩码提示和连接状态。
  function dedaoSettingsView(raw) {
    raw = raw || {};
    var hasApiKey = raw.hasApiKey === true || raw.hasApiKey === 1 || String(raw.hasApiKey).toLowerCase() === 'true';
    var sourceReady = raw.sourceReady === true || raw.sourceReady === 1 || String(raw.sourceReady).toLowerCase() === 'true';
    var hint = String(raw.apiKeyHint == null ? '' : raw.apiKeyHint).trim();
    var keyUrl = String(raw.keyUrl == null ? '' : raw.keyUrl).trim() || 'https://www.biji.com/openapi?tab=keys';
    var baseUrl = String(raw.baseUrl == null ? '' : raw.baseUrl).trim() || 'https://openapi.biji.com';
    // Client ID 不是密钥：可回填显示；未配置时为空串（使用默认应用）。
    var clientId = String(raw.clientId == null ? '' : raw.clientId).trim();
    var defaultClientId = String(raw.defaultClientId == null ? '' : raw.defaultClientId).trim();
    var message = String(raw.message == null ? '' : raw.message).trim();
    // 有 Key 只表示“已保存”；真正连通要等「测试连接」成功，不能把有 Key 当成已连接。
    var configured = hasApiKey || sourceReady;
    var badgeText = configured ? '已保存 API Key' : '需配置 API Key';
    var statusText = configured
      ? 'API Key 已保存，点「测试连接」确认能不能用'
      : '还没有连接得到大脑';
    return {
      hasApiKey: hasApiKey,
      sourceReady: sourceReady,
      connected: false,
      apiKeyHint: hint,
      keyUrl: keyUrl,
      baseUrl: baseUrl,
      clientId: clientId,
      defaultClientId: defaultClientId,
      message: message,
      badgeText: badgeText,
      statusText: statusText,
      tone: 'warn'
    };
  }

  // 收件箱记录详情是否按 Markdown 渲染正文：得到大脑笔记的正文本身是 Markdown 总结。
  function isMarkdownItem(item) {
    item = item || {};
    if (String(item.source || '').trim().toLowerCase() === 'dedao') return true;
    var meta = (item.meta && typeof item.meta === 'object') ? item.meta : {};
    if (meta.markdown === true || meta.isMarkdown === true || meta.dedaoNote === true || meta.summaryMarkdown === true) return true;
    var fmt = String(meta.format || meta.contentFormat || meta.bodyFormat || meta.sourceFormat || meta.summaryFormat || meta.render || '').trim().toLowerCase();
    return fmt === 'markdown' || fmt === 'md';
  }

  // ------------------------------------------------------------ 剪贴板监听纯逻辑
  // 从剪贴板文字里取出第一个 http/https 链接；纯文本返回空字符串。
  function extractClipboardUrl(text) {
    var s = String(text == null ? '' : text).trim();
    if (!s) return '';
    var m = s.match(/https?:\/\/[^\s\u4e00-\u9fff"'<>]+/i);
    if (!m) return '';
    var url = m[0].replace(/[，。；：！？、,.;:!?）)】\]]+$/, '');
    return isHttpLink(url) ? url : '';
  }

  // URL 的稳定短哈希（FNV-1a 32 位，8 位十六进制）；只用于去重，不参与网络请求。
  function clipboardHash(url) {
    var s = String(url == null ? '' : url).trim();
    if (!s) return '';
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  // 横幅上短显链接：超过 limit 就从尾部截断加省略号。
  function shortUrlText(url, limit) {
    var s = String(url == null ? '' : url).trim();
    if (!s) return '';
    var n = Number(limit) > 0 ? Math.floor(Number(limit)) : 42;
    if (s.length <= n) return s;
    return s.slice(0, Math.max(1, n - 1)) + '…';
  }

  // 规整已见/已忽略哈希列表：去空、去重、只保留最近 cap 条。
  function clipboardHashList(list, cap) {
    var max = Number(cap) > 0 ? Math.floor(Number(cap)) : 200;
    var out = [];
    if (!Array.isArray(list)) return out;
    for (var i = 0; i < list.length; i++) {
      var h = String(list[i] == null ? '' : list[i]).trim();
      if (!h) continue;
      if (out.indexOf(h) === -1) out.push(h);
    }
    if (out.length > max) out = out.slice(out.length - max);
    return out;
  }

  function rememberClipboardHash(list, hash, cap) {
    var max = Number(cap) > 0 ? Math.floor(Number(cap)) : 200;
    var out = clipboardHashList(list, max);
    var h = String(hash == null ? '' : hash).trim();
    if (!h) return out;
    var at = out.indexOf(h);
    if (at !== -1) out.splice(at, 1);
    out.push(h);
    if (out.length > max) out = out.slice(out.length - max);
    return out;
  }

  // 是否应该弹出「检测到剪贴板链接」横幅：未开启、纯文本、已见/已忽略都返回 null。
  function clipboardPrompt(input) {
    input = input || {};
    if (!input.enabled) return null;
    var seen = clipboardHashList(input.seen, 200);
    var ignored = clipboardHashList(input.ignored, 200);
    var raw = input.url != null ? input.url : input.text;
    var url = extractClipboardUrl(raw);
    if (!url) return null;
    var hash = clipboardHash(url);
    if (!hash) return null;
    if (seen.indexOf(hash) !== -1 || ignored.indexOf(hash) !== -1) return null;
    return { url: url, hash: hash, short: shortUrlText(url, input.shortLimit || 42) };
  }

  // ------------------------------------------------------------ 导出文件预览纯逻辑
  function importStatsNumber(value, fallback) {
    if (value === null || value === undefined || value === '') return fallback;
    var n = Number(value);
    return isFinite(n) ? n : fallback;
  }

  function importStatusCount(items, statuses) {
    var n = 0;
    for (var i = 0; i < items.length; i++) {
      var it = items[i] || {};
      if (statuses.indexOf(it.status) !== -1) n++;
    }
    return n;
  }

  // 预览页只渲染前 limit 条（默认 50），并给出统计与省略提示；确认导入仍导入全部选中的新条目。
  function importPreviewView(input) {
    input = input || {};
    var items = Array.isArray(input.items) ? input.items : [];
    var stats = (input.stats && typeof input.stats === 'object') ? input.stats : {};
    var limit = Number(input.limit) > 0 ? Math.floor(Number(input.limit)) : 50;
    var newCount = importStatsNumber(stats['new'], importStatusCount(items, ['new']));
    var dupCount = importStatsNumber(stats.dup, importStatusCount(items, ['dup']));
    var failedCount = importStatsNumber(stats.failed, importStatusCount(items, ['failed', 'error']));
    var total = importStatsNumber(stats.total, items.length);
    var shown = items.slice(0, limit);
    var hiddenCount = Math.max(0, items.length - limit);
    var note = hiddenCount
      ? ('只显示前 ' + limit + ' 条，还有 ' + hiddenCount + ' 条未显示；确认导入仍会导入所有选中的新条目，不会丢掉大文件里的记录。')
      : '';
    return {
      total: total,
      newCount: newCount,
      dupCount: dupCount,
      failedCount: failedCount,
      limit: limit,
      shown: shown,
      shownCount: shown.length,
      hiddenCount: hiddenCount,
      note: note,
      source: String(input.source || ''),
      detectedSource: String(input.detectedSource || ''),
      label: String(input.label || '')
    };
  }

  // 「记一条」弹层里点「粘贴剪贴板」后的填充：纯链接进链接框，其它文字进内容框。
  function addFieldsFromClipboard(text) {
    var s = String(text == null ? '' : text).trim();
    if (!s) return { text: '', url: '' };
    var link = extractClipboardUrl(s);
    if (link && s === link) return { text: '', url: link };
    if (isHttpLink(s)) return { text: '', url: s };
    return { text: s, url: link || '' };
  }

  // 已知 App 的对话链接：用来自建采集教程的非强制入口。
  function appConversationLink(url) {
    var s = String(url == null ? '' : url).trim();
    if (!isHttpLink(s)) return '';
    if (/^https?:\/\/chat\.deepseek\.com\/share\//i.test(s)) return 'deepseek';
    if (/^https?:\/\/(?:www\.)?grok\.com\/share\//i.test(s)) return 'grok';
    if (/^https?:\/\/x\.com\/i\/grok\/share\//i.test(s)) return 'grok';
    if (/^https?:\/\/(?:www\.|m\.)?dedao\.cn\//i.test(s)) return 'dedao';
    return '';
  }

  // ------------------------------------------------------------ 教程 Markdown 渲染（安全、轻量）
  function escapeHtmlText(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // 行内格式：先整体转义，再处理 `代码`、[文字](http 链接)、**加粗**。
  function tutorialInline(raw) {
    var s = escapeHtmlText(raw);
    var codes = [];
    s = s.replace(/`([^`\n]+)`/g, function (m, code) {
      codes.push('<code>' + code + '</code>');
      return '\u0001' + (codes.length - 1) + '\u0001';
    });
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, function (m, label, href) {
      return '<a href="' + href + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
    });
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\u0001(\d+)\u0001/g, function (m, i) { return codes[Number(i)] || ''; });
    return s;
  }

  // 手机端可读的教程 Markdown：标题、列表、段落、代码块；其它字符一律转义。
  function tutorialHtml(markdown) {
    var lines = String(markdown == null ? '' : markdown).replace(/\r\n?/g, '\n').split('\n');
    var out = [];
    var para = [];
    var listTag = '';
    var code = [];
    var inCode = false;

    function flushPara() {
      if (!para.length) return;
      out.push('<p>' + tutorialInline(para.join(' ')) + '</p>');
      para = [];
    }
    function flushList() {
      if (!listTag) return;
      out.push('</' + listTag + '>');
      listTag = '';
    }
    function flushCode() {
      if (!inCode && !code.length) return;
      out.push('<pre><code>' + escapeHtmlText(code.join('\n')) + '</code></pre>');
      code = [];
      inCode = false;
    }

    for (var i = 0; i < lines.length; i++) {
      var line = String(lines[i] == null ? '' : lines[i]);
      var t = line.trim();
      if (/^```/.test(t)) {
        if (inCode) flushCode();
        else { flushPara(); flushList(); inCode = true; code = []; }
        continue;
      }
      if (inCode) { code.push(line); continue; }
      if (!t) { flushPara(); flushList(); continue; }
      var h = /^(#{1,6})\s+(.+)$/.exec(t);
      if (h) {
        flushPara();
        flushList();
        var level = Math.min(6, h[1].length + 2);
        out.push('<h' + level + '>' + tutorialInline(h[2]) + '</h' + level + '>');
        continue;
      }
      var ul = /^[-*+]\s+(.+)$/.exec(t);
      if (ul) {
        flushPara();
        if (listTag !== 'ul') { flushList(); out.push('<ul>'); listTag = 'ul'; }
        out.push('<li>' + tutorialInline(ul[1]) + '</li>');
        continue;
      }
      var ol = /^(\d+)[.)]\s+(.+)$/.exec(t);
      if (ol) {
        flushPara();
        if (listTag !== 'ol') { flushList(); out.push('<ol>'); listTag = 'ol'; }
        out.push('<li>' + tutorialInline(ol[2]) + '</li>');
        continue;
      }
      // 列表项下面的缩进续行：并到上一条列表项里，手机上更连贯
      if (listTag && /^\s+/.test(line) && out.length && /^<li>/.test(out[out.length - 1])) {
        out[out.length - 1] = out[out.length - 1].replace(/<\/li>$/, ' ' + tutorialInline(t) + '</li>');
        continue;
      }
      flushList();
      para.push(t);
    }
    if (inCode) flushCode();
    flushPara();
    flushList();
    return out.join('');
  }

  return {
    mdLite: mdLite,
    markdownPlainText: markdownPlainText,
    tutorialHtml: tutorialHtml,
    normalizeLinkUrl: normalizeLinkUrl,
    isHttpLink: isHttpLink,
    linkSnippet: linkSnippet,
    linkHost: linkHost,
    linkSiteLabel: linkSiteLabel,
    linkDisplayTitle: linkDisplayTitle,
    buildShareItem: buildShareItem,
    backAction: backAction,
    parseTemperature: parseTemperature,
    modelErrorKind: modelErrorKind,
    friendlyModelMessage: friendlyModelMessage,
    snapshotInputs: snapshotInputs,
    restoreInputs: restoreInputs,
    parseConversation: parseConversation,
    conversationSnippet: conversationSnippet,
    dayKey: dayKey,
    agentModeMeta: agentModeMeta,
    agentModeAllowed: agentModeAllowed,
    agentReadyFromModel: agentReadyFromModel,
    agentExamples: agentExamples,
    agentErrorText: agentErrorText,
    agentToolsSummary: agentToolsSummary,
    agentPendingView: agentPendingView,
    agentPageContext: agentPageContext,
    agentPillOptions: agentPillOptions,
    parseAgentPillBehavior: parseAgentPillBehavior,
    agentPillBehaviorLabel: agentPillBehaviorLabel,
    agentPillBehaviorDesc: agentPillBehaviorDesc,
    voiceErrorText: voiceErrorText,
    voiceSpeakText: voiceSpeakText,
    voiceAutoSend: voiceAutoSend,
    agentWelcomeText: agentWelcomeText,
    assistantAtBottom: assistantAtBottom,
    assistantScrollTarget: assistantScrollTarget,
    voiceEngineOptions: voiceEngineOptions,
    parseVoiceEngine: parseVoiceEngine,
    voiceEngineLabel: voiceEngineLabel,
    voiceSpeedOptions: voiceSpeedOptions,
    parseVoiceSpeed: parseVoiceSpeed,
    voiceSpeedLabel: voiceSpeedLabel,
    defaultVoicePacks: defaultVoicePacks,
    parseVoicePacks: parseVoicePacks,
    normalizeVoicePackId: normalizeVoicePackId,
    modelProviderList: modelProviderList,
    normalizeBaseUrl: normalizeBaseUrl,
    matchModelProvider: matchModelProvider,
    modelProviderById: modelProviderById,
    modelNameOptions: modelNameOptions,
    mergeModelOptions: mergeModelOptions,
    modelOptionsFor: modelOptionsFor,
    modelListErrorText: modelListErrorText,
    modelKeyHint: modelKeyHint,
    parseAiFabPos: parseAiFabPos,
    fabBounds: fabBounds,
    clampFabPos: clampFabPos,
    snapFabPos: snapFabPos,
    rollDigits: rollDigits,
    isSelfBuiltSource: isSelfBuiltSource,
    selfBuiltSourceTypeOf: selfBuiltSourceTypeOf,
    collectionStatusText: collectionStatusText,
    builtinCollectionCards: builtinCollectionCards,
    selfBuiltCollectionMeta: selfBuiltCollectionMeta,
    selfBuiltTypes: selfBuiltTypes,
    requirementLabel: requirementLabel,
    normalizeSourceCheck: normalizeSourceCheck,
    sourceCheckText: sourceCheckText,
    linkSettingsView: linkSettingsView,
    dedaoSettingsView: dedaoSettingsView,
    isMarkdownItem: isMarkdownItem,
    extractClipboardUrl: extractClipboardUrl,
    clipboardHash: clipboardHash,
    shortUrlText: shortUrlText,
    clipboardHashList: clipboardHashList,
    rememberClipboardHash: rememberClipboardHash,
    clipboardPrompt: clipboardPrompt,
    importPreviewView: importPreviewView,
    addFieldsFromClipboard: addFieldsFromClipboard,
    appConversationLink: appConversationLink
  };
});
