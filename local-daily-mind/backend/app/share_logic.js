/* 每日大脑 · 前端纯逻辑（不依赖 DOM，便于离线测试） */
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
    s = s.replace(/^#{1,6}\s+(.+)$/gm, '<strong>$1</strong>');
    s = s.replace(/^\s*[-*]\s+(.+)$/gm, '• $1');
    s = s.replace(/\n/g, '<br>');
    s = s.replace(/\u0001(\d+)\u0001/g, function (m, i) { return codes[Number(i)] || ''; });
    return s;
  }

  return {
    mdLite: mdLite,
    normalizeLinkUrl: normalizeLinkUrl,
    isHttpLink: isHttpLink,
    linkSnippet: linkSnippet,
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
    rollDigits: rollDigits
  };
});
