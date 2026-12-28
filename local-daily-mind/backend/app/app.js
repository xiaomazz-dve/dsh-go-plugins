/* 每日大脑 · 独立应用前端（由本机 Python 后台提供） */
(function () {
  'use strict';

  var Logic = window.DailyMindLogic || {};

  var SOURCE_NAMES = {
    dsh: 'DSH Go',
    dedao: '得到大脑',
    deepseek: 'DeepSeek',
    grok: 'Grok',
    manual: '手动记录',
    share: '系统分享',
    douyin: '抖音（历史）',
    unknown: '未知来源'
  };

  var state = {
    tab: 'today',
    todayDate: todayStr(),
    today: null,
    todayError: '',
    todayLoading: false,
    generating: false,
    sources: null,
    sourcesLoading: false,
    collecting: false,
    collectingSource: '',
    collectResult: null,
    ask: { question: '', loading: false, result: null, error: '', errorKind: '' },
    inbox: { q: '', source: '', want: false, items: [], total: 0, totalAll: 0, totalWanted: 0, offset: 0, hasMore: false, sources: [], loaded: false, loading: false, error: '' },
    reports: null,
    reportType: 'daily',
    reportDate: todayStr(),
    report: null,
    reportMissing: false,
    reportLoading: false,
    reportError: '',
    actionData: null,
    learning: null,
    actionError: '',
    actionLoading: false,
    sheet: null,
    detail: null,
    detailLoading: false,
    summarizeLoading: false,
    thinkMode: 'followup',
    thinkText: '',
    thinkLoading: false,
    model: null,
    modelTest: null,
    assistant: {
      open: false,
      mode: 'qa',
      conversationId: '',
      messages: [],
      input: '',
      loading: false,
      sending: false,
      pending: null,
      error: '',
      errorKind: '',
      capability: null,
      conversations: [],
      showHistory: false,
      delConfirm: '',
      clearConfirm: false,
      lastUserMessage: '',
      stick: false,
      cancelRequested: false,
      logs: [],
      reqSeq: 0
    },
    showAllCandidates: false,
    showAllTodos: false,
    _renderedTab: '',
    _renderedSheetKey: ''
  };

  var inboxSeq = 0;
  var searchTimer = null;
  var toastTimer = null;

  // ------------------------------------------------------------ helpers
  function todayStr() {
    var d = new Date();
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function sourceLabel(id) {
    return SOURCE_NAMES[id] || id || '未知来源';
  }

  function humanError(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    var t = s.replace(/^(RuntimeError|ValueError|Exception|OSError|TypeError|KeyError)\s*:\s*/i, '').trim() || s;
    if (/隐藏虚拟屏没有启动/.test(t)) return '没读到：隐藏虚拟屏（后台辅助屏）没启动';
    if (/没有在虚拟屏前台/.test(t)) return '没读到：App 没在隐藏虚拟屏前台';
    if (/没能打开.*侧边栏|打不开.*侧边栏/.test(t)) return '没读到：打不开历史对话列表';
    if (/没读到.*历史对话标题/.test(t)) return '没读到：历史列表是空的，或没读出来';
    if (/闪电猫/.test(t)) return '没读到：VPN（闪电猫）没连上，请手动连好再重试';
    if (/getnote|得到大脑/.test(t)) return '没读到：得到大脑读取失败，稍后重试';
    if (/zstandard/.test(t)) return '没读到：缺依赖，重启服务后再试';
    if (/时间用尽|没来得及读/.test(t)) return '没读到：时间不够，只记了标题';
    if (/没能打开对话页|页面结构变了|没读到对话正文/.test(t)) return '没读到对话正文，只记了标题';
    if (/在历史列表里没找到/.test(t)) return '没读到：这条对话已不在历史里';
    return t;
  }

  function authLabel(value) {
    return ({ 'dsh-account': 'DSH 账号', bearer: 'API Key', none: '不认证', auto: '自动' })[value] || value || '';
  }

  function fmtDateCN(day) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
    if (!m) return String(day || '');
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    var week = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
    return Number(m[2]) + '月' + Number(m[3]) + '日 周' + week;
  }

  function fmtDateTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(0, 16).replace('T', ' ');
    var now = new Date();
    var p = function (n) { return String(n).padStart(2, '0'); };
    var prefix = d.getFullYear() === now.getFullYear() ? '' : d.getFullYear() + '年';
    return prefix + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function fmtTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(0, 16).replace('T', ' ');
    var now = new Date();
    var p = function (n) { return String(n).padStart(2, '0'); };
    if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
      return p(d.getHours()) + ':' + p(d.getMinutes());
    }
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function toast(message, isError) {
    var el = document.getElementById('toast');
    if (!el) return;
    el.textContent = message;
    el.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'toast'; }, 2600);
  }

  function fallbackCopy(s) {
    try {
      var ta = document.createElement('textarea');
      ta.value = s;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }

  function copyText(text) {
    var s = String(text == null ? '' : text);
    function done() { toast('已复制'); }
    function fail() { toast('复制失败，请长按手动复制', true); }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(s).then(done, function () { fallbackCopy(s) ? done() : fail(); });
    } else if (fallbackCopy(s)) {
      done();
    } else {
      fail();
    }
  }

  function sanitizeError(text) {
    return String(text == null ? '' : text).replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[已脱敏]');
  }

  function currentToken() {
    if (window.__dailyMindToken) return window.__dailyMindToken;
    var m = /[?&]t=([^&#]+)/.exec(location.search || '');
    return m ? decodeURIComponent(m[1]) : '';
  }

  async function api(path, opts) {
    opts = opts || {};
    var init = { method: opts.method || 'GET', headers: {} };
    var token = currentToken();
    if (token) init.headers['X-DailyMind-Token'] = token;
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    }
    var res;
    try {
      res = await fetch(path, init);
    } catch (e) {
      throw new Error('连不上本机每日大脑后台');
    }
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) {
      var msg = (data && data.error) || ('请求失败 ' + res.status);
      var err = new Error(msg);
      err.status = res.status;
      err.data = data;
      err.kind = (data && data.errorKind) || '';
      throw err;
    }
    return data;
  }

  // 模型错误的中文展示；model-missing 时给出设置入口
  function modelErrorPrimary(err) {
    var kind = (err && err.kind) || '';
    if (!kind && err && err.status === 401) kind = 'model-missing';
    if (kind === 'model-missing') return '还没配置可用的模型，去设置里填写 API Key';
    var msg = (err && err.message) || '';
    if (msg.indexOf('{"error"') !== -1 || msg.indexOf('{ "error"') !== -1) {
      return '模型服务出错，请到设置里检查接口地址、模型名和 API Key';
    }
    return msg || '生成失败，请稍后重试';
  }

  function modelNoticeHtml(err, extra) {
    var kind = (err && err.kind) || (err && err.status === 401 ? 'model-missing' : '');
    var primary = modelErrorPrimary(err);
    var btn = kind === 'model-missing'
      ? ' <button class="btn-link" data-act="open-settings">去设置</button>'
      : '';
    var copyBtn = ' <button class="btn-link" data-act="copy-error" data-text="' + esc(primary) + '">复制</button>';
    return '<div class="notice warn"><div class="grow">' + esc(primary) + btn + copyBtn + '</div></div>' + (extra || '');
  }

  // ------------------------------------------------------------ loading
  async function loadToday() {
    state.todayLoading = true;
    state.todayError = '';
    render();
    try {
      state.today = await api('/today?date=' + encodeURIComponent(state.todayDate));
    } catch (e) {
      state.todayError = e.message;
    }
    state.todayLoading = false;
    loadSources();
    render();
  }

  async function loadSources() {
    try {
      state.sources = await api('/sources');
    } catch (e) {
      state.sources = null;
    }
    render();
  }

  async function loadInbox(reset) {
    var seq = ++inboxSeq;
    state.inbox.loading = true;
    if (reset) { state.inbox.offset = 0; state.inbox.error = ''; }
    render();
    try {
      var params = new URLSearchParams({
        q: state.inbox.q || '',
        source: state.inbox.source || '',
        want: state.inbox.want ? '1' : '0',
        limit: '40',
        offset: String(state.inbox.offset || 0)
      });
      var data = await api('/inbox?' + params.toString());
      if (seq !== inboxSeq) return;
      state.inbox.items = reset ? data.items : state.inbox.items.concat(data.items);
      state.inbox.total = data.total;
      state.inbox.totalAll = data.totalAll;
      state.inbox.totalWanted = data.totalWanted || 0;
      state.inbox.hasMore = data.hasMore;
      state.inbox.sources = data.sources || [];
      state.inbox.loaded = true;
      state.inbox.offset = data.offset + data.items.length;
    } catch (e) {
      if (seq === inboxSeq) state.inbox.error = e.message;
    }
    if (seq === inboxSeq) {
      state.inbox.loading = false;
      render();
    }
  }

  async function fetchReport(type, date) {
    state.reportType = type;
    state.reportDate = date || todayStr();
    state.reportError = '';
    var params = new URLSearchParams({ type: state.reportType, date: state.reportDate });
    try {
      state.report = await api('/report?' + params.toString());
      state.reportMissing = false;
    } catch (e) {
      if (e.status === 404) {
        state.report = null;
        state.reportMissing = true;
      } else {
        state.reportError = e.message;
      }
    }
    render();
  }

  async function loadReports() {
    state.reportLoading = true;
    state.reportError = '';
    render();
    try {
      state.reports = await api('/reports');
      var rows = state.reports[state.reportType] || [];
      var date = state.reportDate;
      if (rows.length && !rows.some(function (r) { return r.date === date; })) {
        date = rows[0].date;
      }
      await fetchReport(state.reportType, date);
    } catch (e) {
      state.reportError = e.message;
    }
    state.reportLoading = false;
    render();
  }

  async function loadAction() {
    state.actionLoading = true;
    state.actionError = '';
    render();
    try {
      var results = await Promise.all([api('/action-items?days=14'), api('/learning')]);
      state.actionData = results[0];
      state.learning = results[1];
    } catch (e) {
      state.actionError = e.message;
    }
    state.actionLoading = false;
    render();
  }

  async function loadModel() {
    try {
      state.model = await api('/model');
    } catch (e) {
      state.model = null;
      toast('读取模型配置失败：' + e.message, true);
    }
    render();
  }

  // ------------------------------------------------------------ AI 助手
  function agentMeta(mode) {
    return Logic.agentModeMeta ? Logic.agentModeMeta(mode) : { label: mode || '问答', hint: '', write: false };
  }

  function agentModelReady() {
    if (Logic.agentReadyFromModel) return Logic.agentReadyFromModel(state.model);
    var m = state.model;
    return !!(m && m.baseUrl && (m.hasApiKey || (m.effectiveAuth && m.effectiveAuth !== 'none')));
  }

  function agentDecisionLabel(decision) {
    var map = { auto: '自动', approved: '已同意', denied: '已取消', expired: '已过期', cancelled: '已取消', blocked: '未执行' };
    return map[decision] || decision || '';
  }

  function agentModeAllowed(mode) {
    if (!Logic.agentModeAllowed) return true;
    var cap = state.assistant.capability;
    return Logic.agentModeAllowed(mode, cap ? cap.supported : 'unknown');
  }

  function agentPageContext() {
    var sheetType = state.sheet ? state.sheet.type : '';
    var itemId = state.sheet && state.sheet.type === 'item' ? (state.sheet.id || '') : '';
    if (Logic.agentPageContext) return Logic.agentPageContext(state.tab, sheetType, itemId);
    return { page: state.tab || 'today', pageItemId: '' };
  }

  async function loadAssistantMeta() {
    var a = state.assistant;
    try { state.model = await api('/model'); } catch (e) { /* 保留上次结果 */ }
    try { a.capability = await api('/agent/capability'); } catch (e) { a.capability = null; }
    try {
      var res = await api('/agent/conversations');
      a.conversations = (res && res.conversations) || [];
    } catch (e) { /* 保留上次结果 */ }
    try {
      var lr = await api('/agent/logs?limit=8');
      a.logs = (lr && lr.logs) || [];
    } catch (e) { /* 保留上次结果 */ }
    render();
  }

  function openAssistant() {
    var a = state.assistant;
    a.open = true;
    a.showHistory = false;
    a.delConfirm = '';
    a.clearConfirm = false;
    a.stick = true;
    render();
    loadAssistantMeta();
  }

  function closeAssistant() {
    state.assistant.open = false;
    state.assistant.showHistory = false;
    state.assistant.delConfirm = '';
    state.assistant.clearConfirm = false;
    render();
  }

  function agentOpenSettings() {
    state.modelTest = null;
    openSheet({ type: 'settings' });
    loadModel();
  }

  function assistantHtml() {
    var a = state.assistant;
    var meta = agentMeta(a.mode);
    var html = '<div class="assistant-panel">';
    html += '<header class="assistant-head">' +
      '<button class="icon-btn" data-act="agent-close" aria-label="关闭 AI 助手">←</button>' +
      '<div class="grow"><h2>' + (a.showHistory ? '历史对话' : 'AI 助手 · ' + esc(meta.label)) + '</h2>' +
      '<p class="tiny muted">' + esc(a.showHistory ? '只保存在这台手机上' : meta.hint) + '</p></div>' +
      (a.messages.length && !a.showHistory ? '<button class="btn small ghost" data-act="agent-new">＋ 新对话</button>' : '') +
      '<button class="btn small ghost" data-act="agent-history">' + (a.showHistory ? '返回' : '历史') + '</button>' +
      '</header>';
    if (a.showHistory) {
      html += assistantHistoryHtml();
    } else {
      html += '<div class="assistant-body">' + assistantBodyHtml() + '</div>';
      html += assistantComposerHtml();
    }
    html += '</div>';
    return html;
  }

  function assistantBodyHtml() {
    var a = state.assistant;
    var html = '';
    if (!agentModelReady()) {
      return assistantNoModelHtml();
    }
    html += assistantModeHtml();
    if (!a.messages.length) {
      html += assistantWelcomeHtml();
    } else {
      html += assistantMessagesHtml();
    }
    if (a.error) html += assistantErrorHtml();
    return html;
  }

  function assistantModeHtml() {
    var a = state.assistant;
    var modes = ['qa', 'operate', 'teach'];
    var html = '<div class="segmented assistant-modes" role="tablist" aria-label="选择 AI 模式">';
    for (var i = 0; i < modes.length; i++) {
      var m = modes[i];
      var on = a.mode === m;
      var allowed = agentModeAllowed(m);
      html += '<button type="button" role="tab" aria-selected="' + (on ? 'true' : 'false') + '" class="' + (on ? 'active' : '') + '" data-act="agent-mode" data-mode="' + m + '"' +
        (allowed ? '' : ' disabled aria-disabled="true" title="当前模型只支持问答"') + '>' + esc(agentMeta(m).label) + '</button>';
    }
    html += '</div>';
    if (a.capability && a.capability.supported === false) {
      html += '<div class="notice warn"><div class="grow">当前模型只支持问答，不能帮你改待办、学习计划或操作 App。<button class="btn-link" data-act="agent-open-settings">去换模型</button></div></div>';
    }
    html += '<p class="agent-mode-hint tiny muted">' + esc(agentMeta(a.mode).hint) + '</p>';
    return html;
  }

  function assistantNoModelHtml() {
    return '<div class="assistant-welcome">' +
      '<div class="assistant-orb" aria-hidden="true">✦</div>' +
      '<h3>先连接一个 AI 助手</h3>' +
      '<p class="muted">连接后，它能帮你查记录、整理小结、改待办、制定学习计划；改数据前一定会先问你。<br>不连接也可以记录、查看和整理（本地功能照常）。</p>' +
      '<button class="btn primary block" data-act="agent-open-settings">去配置模型</button>' +
      '<p class="tiny muted mt-8">模型密钥只保存在这台手机上。</p>' +
      '</div>';
  }

  function assistantWelcomeHtml() {
    var a = state.assistant;
    var ex = Logic.agentExamples ? Logic.agentExamples(a.mode) : [];
    var modeLine = a.mode === 'operate' ? '改数据前都会先问你。' : a.mode === 'teach' ? '只教你怎么做，不会改你的数据。' : '只查资料回答问题，不会改数据。';
    var html = '<div class="assistant-welcome">' +
      '<h3>今天想一起做点什么？</h3>' +
      '<p class="muted small">' + esc(modeLine) + '</p>' +
      '<div class="agent-examples">' + ex.map(function (t) {
        return '<button class="agent-example" data-act="agent-example" data-text="' + esc(t) + '">' + esc(t) + '</button>';
      }).join('') + '</div>';
    if (a.conversations && a.conversations.length) {
      html += '<div class="section-label"><h3>最近对话</h3><button class="btn-link" data-act="agent-history">查看全部</button></div>';
      html += a.conversations.slice(0, 4).map(function (c) {
        return '<button class="agent-conv-row" data-act="agent-open-conv" data-id="' + esc(c.id) + '">' +
          '<span class="badge accent">' + esc(agentMeta(c.mode).label) + '</span>' +
          '<span class="grow agent-conv-title">' + esc(c.title || '新对话') + '</span>' +
          '<span class="tiny muted">' + esc(fmtTime(c.updatedAt)) + '</span></button>';
      }).join('');
    }
    html += '<p class="tiny muted agent-privacy">对话和查到的相关记录会发给你配置的模型服务；对话只保存在这台手机。</p>';
    if (a.logs && a.logs.length) {
      html += '<details class="agent-tools agent-logs"><summary>助手最近做过的操作</summary><div class="agent-tool-list">' +
        a.logs.slice(0, 6).map(function (l) {
          return '<div class="agent-tool-item"><span class="grow">' + esc(l.title || l.tool || '操作') + '</span>' +
            '<span class="tiny muted">' + esc(fmtTime(l.at)) + ' · ' + esc(agentDecisionLabel(l.decision)) + '</span></div>';
        }).join('') + '</div></details>';
    }
    html += '</div>';
    return html;
  }

  function assistantMessagesHtml() {
    var a = state.assistant;
    var html = '';
    (a.messages || []).forEach(function (m) {
      if (!m) return;
      if (m.role === 'user') {
        html += '<div class="agent-msg user"><div class="agent-bubble">' + esc(m.content || '') + '</div></div>';
        return;
      }
      html += '<div class="agent-msg assistant"><div class="agent-role">AI 助手</div>';
      if (m.tools && m.tools.length) html += assistantToolsHtml(m.tools);
      if (m.content) html += '<div class="agent-bubble">' + esc(m.content) + '</div>';
      html += '</div>';
    });
    if (a.loading) {
      html += '<div class="agent-msg assistant"><div class="agent-role">AI 助手</div><div class="agent-bubble"><span class="loading"></span> ' + (a.pending ? '正在处理…' : '正在思考…') + '</div></div>';
    }
    if (a.pending) html += assistantPendingHtml(a.pending);
    return html;
  }

  function assistantToolsHtml(tools) {
    var s = Logic.agentToolsSummary ? Logic.agentToolsSummary(tools) : { text: '已处理' };
    var items = (tools || []).map(function (t) {
      var mark = t.status === 'ok' ? '✓' : (t.status === 'cancelled' ? '·' : '!');
      return '<div class="agent-tool-item"><span class="agent-tool-mark ' + esc(t.status || '') + '">' + esc(mark) + '</span>' +
        '<span class="grow">' + esc(t.title || t.tool || '操作') + '</span></div>';
    }).join('');
    return '<details class="agent-tools"><summary>' + esc(s.text) + '</summary><div class="agent-tool-list">' + items + '</div></details>';
  }

  function assistantPendingHtml(pending) {
    var v = Logic.agentPendingView ? Logic.agentPendingView(pending) : null;
    if (!v) return '';
    var busy = !!state.assistant.loading;
    var cons = v.consequences.length
      ? '<ul class="agent-cons">' + v.consequences.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>'
      : '';
    return '<div class="agent-confirm" role="group" aria-label="需要你确认">' +
      '<div class="agent-confirm-head">🔒 ' + esc(v.heading) + '</div>' +
      '<div class="agent-confirm-title">' + esc(v.title) + '</div>' +
      (v.detail ? '<div class="agent-confirm-detail">' + esc(v.detail) + '</div>' : '') +
      cons +
      '<div class="tiny muted">' + esc(v.validity) + '</div>' +
      '<div class="row" style="gap:8px;margin-top:8px">' +
      '<button class="btn grow" data-act="agent-deny"' + (busy ? ' disabled' : '') + '>' + esc(v.cancelLabel) + '</button>' +
      '<button class="btn primary grow" data-act="agent-confirm"' + (busy ? ' disabled' : '') + '>' + esc(v.confirmLabel) + '</button>' +
      '</div></div>';
  }

  function assistantErrorHtml() {
    var a = state.assistant;
    var text = Logic.agentErrorText ? Logic.agentErrorText(a.errorKind, a.error) : (a.error || '这次没处理成功');
    var btn = '';
    if (a.errorKind === 'model-missing') {
      btn = '<button class="btn small primary" data-act="agent-open-settings">去配置模型</button>';
    } else if (a.lastUserMessage && !a.loading && !a.pending) {
      btn = '<button class="btn small" data-act="agent-retry">重试</button>';
    }
    return '<div class="notice danger agent-error"><div class="grow">' + esc(text) + '</div>' + btn + '</div>';
  }

  function assistantComposerHtml() {
    var a = state.assistant;
    if (!agentModelReady()) return '';
    var disabled = a.loading || !!a.pending;
    var placeholder = a.pending ? '请先确认或取消上面的操作' : '问点什么，或说说想做什么…';
    var btn = a.loading && !a.pending
      ? '<button class="agent-send stop" data-act="agent-stop" aria-label="停止">■</button>'
      : '<button class="agent-send" data-act="agent-send" aria-label="发送"' + (a.pending ? ' disabled' : '') + '>↑</button>';
    return '<div class="assistant-composer">' +
      '<textarea id="agent-input" rows="1" maxlength="4000" placeholder="' + esc(placeholder) + '"' + (a.pending ? ' disabled' : '') + '>' + esc(a.input || '') + '</textarea>' +
      btn + '</div>' +
      '<p class="tiny muted agent-composer-hint">对话和查到的相关记录会发给你配置的模型服务；对话只保存在这台手机。</p>';
  }

  function assistantHistoryHtml() {
    var a = state.assistant;
    var list = a.conversations || [];
    var html = '<div class="assistant-body"><div class="agent-history">';
    if (!list.length) {
      html += '<div class="empty"><div class="empty-icon">🗂️</div><div class="empty-title">还没有对话</div><div class="empty-text">和 AI 助手聊过之后，记录会出现在这里，只保存在这台手机上。</div></div>';
    } else {
      html += list.map(function (c) {
        var del = a.delConfirm === c.id;
        return '<div class="agent-history-row' + (c.id === a.conversationId ? ' current' : '') + '">' +
          '<button class="agent-history-open" data-act="agent-open-conv" data-id="' + esc(c.id) + '">' +
          '<span class="badge accent">' + esc(agentMeta(c.mode).label) + '</span>' +
          '<span class="agent-history-title">' + esc(c.title || '新对话') + '</span>' +
          '<span class="tiny muted">' + esc(fmtTime(c.updatedAt)) + '</span></button>' +
          (del
            ? '<div class="agent-history-confirm"><span class="small">删除这段对话？</span><button class="btn small" data-act="agent-del-cancel">取消</button><button class="btn small danger" data-act="agent-del-confirm" data-id="' + esc(c.id) + '">删除</button></div>'
            : '<button class="btn small ghost" data-act="agent-del-conv" data-id="' + esc(c.id) + '" aria-label="删除这段对话">删除</button>') +
          '</div>';
      }).join('');
    }
    html += '</div>';
    if (list.length) {
      if (a.clearConfirm) {
        html += '<div class="agent-clear-confirm"><div class="small">清空全部历史对话？只删除对话记录，不会删你的记录和报告。</div>' +
          '<div class="row" style="gap:8px;margin-top:8px"><button class="btn small grow" data-act="agent-clear-cancel">取消</button><button class="btn small danger grow" data-act="agent-clear-confirm">清空</button></div></div>';
      } else {
        html += '<button class="btn block danger mt-8" data-act="agent-clear-ask">清空历史对话</button>';
      }
    }
    html += '<p class="tiny muted mt-8">历史对话只保存在这台手机上。</p>';
    html += '</div>';
    return html;
  }

  function applyAgentUiActions(runs) {
    var action = null;
    (runs || []).forEach(function (r) {
      if (!action && r && r.uiAction) action = r.uiAction;
    });
    if (!action) return;
    var a = state.assistant;
    if (action.type === 'open_import') {
      a.open = false;
      render();
      openImportWizard();
      return;
    }
    if (action.type === 'open_page') {
      var page = action.page;
      if (page === 'assistant') return;
      a.open = false;
      if (page === 'item') { render(); openItem(action.itemId || ''); return; }
      if (page === 'settings') { render(); state.modelTest = null; openSheet({ type: 'settings' }); loadModel(); return; }
      if (page === 'sources') { render(); openSheet({ type: 'sources' }); loadSources(); return; }
      if (page === 'import') { render(); openImportWizard(); return; }
      if (page === 'learning' || page === 'action') { switchTab('action'); return; }
      if (page === 'today' || page === 'inbox' || page === 'reports') { switchTab(page); return; }
      render();
    }
  }

  async function doAgentSend(text, isRetry) {
    var a = state.assistant;
    var content = String(text == null ? a.input : text) || '';
    content = content.trim();
    if (!content || a.loading || a.sending) return;
    if (a.pending) { toast('请先确认或取消上面的操作'); return; }
    if (content.length > 4000) { toast('内容太长了，请分成几次发', true); return; }
    if (!agentModelReady()) {
      a.error = '还没连接 AI 助手。'; a.errorKind = 'model-missing';
      render();
      return;
    }
    if (!isRetry) a.messages.push({ role: 'user', content: content });
    a.lastUserMessage = content;
    a.input = '';
    var inputEl = document.getElementById('agent-input');
    if (inputEl) inputEl.value = '';
    a.loading = true; a.sending = true; a.error = ''; a.errorKind = '';
    a.stick = true; a.cancelRequested = false;
    var seq = (a.reqSeq || 0) + 1;
    a.reqSeq = seq;
    render();
    var payload = { message: content, mode: a.mode };
    if (a.conversationId) payload.conversationId = a.conversationId;
    var ctx = agentPageContext();
    if (ctx && ctx.page) payload.page = ctx.page;
    if (ctx && ctx.pageItemId) payload.pageItemId = ctx.pageItemId;
    try {
      var res = await api('/agent/chat', { method: 'POST', body: payload });
      if (seq !== a.reqSeq) return;
      a.loading = false; a.sending = false;
      if (a.cancelRequested) { a.cancelRequested = false; render(); return; }
      if (res.conversationId) a.conversationId = res.conversationId;
      if (res.mode) a.mode = res.mode;
      if (res.ok) {
        var runs = res.toolRuns || [];
        if (res.reply || runs.length) a.messages.push({ role: 'assistant', content: res.reply || '', tools: runs });
        a.pending = res.pending || null;
        a.error = ''; a.errorKind = '';
        a.stick = true;
        render();
        applyAgentUiActions(runs);
      } else {
        if (res.toolRuns && res.toolRuns.length) a.messages.push({ role: 'assistant', content: '', tools: res.toolRuns });
        a.error = res.error || ''; a.errorKind = res.errorKind || '';
        if (res.errorKind === 'unsupported-tools' && a.capability) a.capability.supported = false;
        render();
      }
    } catch (e) {
      if (seq !== a.reqSeq) return;
      a.loading = false; a.sending = false;
      if (a.cancelRequested) { a.cancelRequested = false; render(); return; }
      a.error = e.message || ''; a.errorKind = e.kind || '';
      render();
    }
  }

  async function doAgentConfirm(approve) {
    var a = state.assistant;
    if (!a.pending || a.loading) return;
    var pid = a.pending.id;
    a.loading = true; a.error = ''; a.errorKind = ''; a.stick = true;
    render();
    try {
      var res = await api('/agent/confirm', { method: 'POST', body: { pendingId: pid, approve: !!approve } });
      a.loading = false;
      a.pending = null;
      if (res.conversationId) a.conversationId = res.conversationId;
      if (res.ok) {
        var runs = res.toolRuns || [];
        if (res.reply || runs.length) a.messages.push({ role: 'assistant', content: res.reply || '', tools: runs });
        if (res.pending) a.pending = res.pending;
        a.stick = true;
        render();
        applyAgentUiActions(runs);
      } else {
        a.error = res.error || ''; a.errorKind = res.errorKind || '';
        render();
      }
    } catch (e) {
      a.loading = false; a.pending = null;
      a.error = e.message || ''; a.errorKind = e.kind || '';
      render();
    }
  }

  async function doAgentStop() {
    var a = state.assistant;
    if (!a.loading) return;
    a.cancelRequested = true;
    a.reqSeq = (a.reqSeq || 0) + 1;
    try {
      await api('/agent/cancel', { method: 'POST', body: { conversationId: a.conversationId || '' } });
    } catch (e) { /* 忽略取消失败 */ }
    a.loading = false; a.sending = false; a.pending = null;
    a.error = ''; a.errorKind = '';
    render();
  }

  function doAgentNew() {
    var a = state.assistant;
    if (a.loading) return;
    if (a.pending) { toast('请先确认或取消上面的操作'); return; }
    a.conversationId = ''; a.messages = []; a.pending = null;
    a.error = ''; a.errorKind = ''; a.mode = 'qa'; a.input = '';
    a.showHistory = false; a.lastUserMessage = ''; a.stick = true;
    render();
    loadAssistantMeta();
    toast('已开始新对话');
  }

  function doAgentSetMode(mode) {
    var a = state.assistant;
    if (a.loading) return;
    if (!agentModeAllowed(mode)) {
      toast('当前模型只支持问答；去设置里换一个支持工具调用的模型', true);
      return;
    }
    if (a.pending) { toast('请先确认或取消上面的操作'); return; }
    if (a.mode === mode) return;
    a.mode = mode;
    render();
  }

  async function doAgentOpenConversation(id) {
    var a = state.assistant;
    if (!id || a.loading) return;
    a.loading = true; a.showHistory = false; a.error = ''; a.errorKind = '';
    a.delConfirm = ''; a.clearConfirm = false; a.stick = true;
    render();
    try {
      var res = await api('/agent/conversation?id=' + encodeURIComponent(id));
      var conv = (res && res.conversation) || {};
      a.conversationId = conv.id || id;
      a.mode = conv.mode || 'qa';
      a.messages = (conv.messages || []).map(function (m) { return { role: m.role, content: m.content || '' }; });
      if (!agentModeAllowed(a.mode)) a.mode = 'qa';
      a.pending = null;
    } catch (e) {
      a.error = e.message || '历史对话加载失败';
      a.errorKind = '';
    }
    a.loading = false;
    render();
  }

  async function doAgentDeleteConversation(id, confirmed) {
    var a = state.assistant;
    if (!id || a.loading) return;
    if (!confirmed) { a.delConfirm = id; a.clearConfirm = false; render(); return; }
    a.delConfirm = '';
    try {
      await api('/agent/conversation/delete', { method: 'POST', body: { id: id } });
      if (a.conversationId === id) {
        a.conversationId = ''; a.messages = []; a.pending = null; a.mode = 'qa';
      }
      a.conversations = (a.conversations || []).filter(function (c) { return c.id !== id; });
      toast('已删除这段对话');
      render();
      loadAssistantMeta();
    } catch (e) {
      toast(e.message || '删除失败', true);
    }
  }

  async function doAgentClearConversations(confirmed) {
    var a = state.assistant;
    if (!confirmed) { a.clearConfirm = true; a.delConfirm = ''; render(); return; }
    a.clearConfirm = false;
    try {
      await api('/agent/conversation/delete', { method: 'POST', body: { all: true } });
      a.conversations = [];
      a.conversationId = ''; a.messages = []; a.pending = null; a.mode = 'qa';
      toast('已清空历史对话');
      render();
      loadAssistantMeta();
    } catch (e) {
      toast(e.message || '清空失败', true);
    }
  }

  async function loadTab(tab) {
    if (tab === 'today') return loadToday();
    if (tab === 'inbox') return loadInbox(true);
    if (tab === 'reports') return loadReports();
    if (tab === 'action') return loadAction();
  }

  async function refreshCurrent() {
    if (state.tab === 'today') return loadToday();
    if (state.tab === 'inbox') return loadInbox(true);
    if (state.tab === 'reports') return loadReports();
    if (state.tab === 'action') return loadAction();
  }

  function switchTab(tab) {
    state.tab = tab;
    render();
    loadTab(tab);
  }

  // ------------------------------------------------------------ sheets
  function openSheet(sheet) {
    state.sheet = sheet;
    render();
  }

  function closeSheet() {
    state.sheet = null;
    state.detail = null;
    state.detailLoading = false;
    state.thinkText = '';
    state.thinkMode = 'followup';
    state.thinkLoading = false;
    state.summarizeLoading = false;
    render();
    if (state.assistant && state.assistant.open) loadAssistantMeta();
  }

  function confirmAction(title, text, confirmLabel, onConfirm) {
    state.sheet = { type: 'confirm', title: title, text: text, confirmLabel: confirmLabel, onConfirm: onConfirm };
    render();
  }

  async function runConfirm() {
    var s = state.sheet;
    if (!s || !s.onConfirm) return;
    var fn = s.onConfirm;
    state.sheet = null;
    render();
    try {
      await fn();
    } catch (e) {
      toast(e.message || '操作失败', true);
      render();
    }
  }

  async function openItem(id) {
    state.sheet = { type: 'item', id: id };
    state.detail = null;
    state.detailLoading = true;
    state.thinkMode = 'followup';
    state.thinkText = '';
    render();
    try {
      state.detail = await api('/thinking?itemId=' + encodeURIComponent(id));
    } catch (e) {
      state.detail = { error: e.message };
    }
    state.detailLoading = false;
    render();
  }

  async function submitThink() {
    if (state.thinkLoading || !state.detail) return;
    var item = state.detail.item || (state.detail.session && state.detail.session.item);
    if (!item || !item.id) { toast('这条记录已经不见了', true); return; }
    var mode = state.thinkMode || 'followup';
    var text = (state.thinkText || '').trim();
    if (mode !== 'organize' && !text) {
      toast(mode === 'context' ? '先补充一点背景' : '先写下想问的问题', true);
      return;
    }
    state.thinkLoading = true;
    render();
    try {
      var res = await api('/think', { method: 'POST', body: { itemId: item.id, mode: mode, text: text } });
      if (state.detail) state.detail.session = res.session;
      state.thinkText = '';
      if (!res.ok) toast(modelErrorPrimary({ kind: (res && res.errorKind) || '', message: res.error || '未知错误' }), true);
      else toast('已保存这次思考');
    } catch (e) {
      toast(modelErrorPrimary(e), true);
    }
    state.thinkLoading = false;
    render();
  }

  async function doAction(key, op, days) {
    if (!key) return;
    try {
      await api('/action', { method: 'POST', body: { key: key, action: op, days: Number(days) || 3 } });
      var labels = { done: '已完成', snooze: '已推迟 ' + (Number(days) || 3) + ' 天', pin: '已置顶', unpin: '已取消置顶', dismiss: '已标记误识别', undo: '已撤销' };
      toast(labels[op] || '已更新');
      if (state.tab === 'today') await loadToday();
      else if (state.tab === 'action') await loadAction();
    } catch (e) {
      toast('操作失败：' + e.message, true);
    }
  }

  function dismissWithConfirm(key, days) {
    confirmAction('标记误识别', '这条会从回顾和待办里移走，不删除原始记录。', '标记误识别', async function () {
      await doAction(key, 'dismiss', days);
    });
  }

  async function generateDaily() {
    if (state.generating) return;
    state.generating = true;
    render();
    try {
      await api('/report/generate', { method: 'POST', body: { type: 'daily', date: state.todayDate } });
      toast('今天的总结已生成');
      state.generating = false;
      await loadToday();
      return;
    } catch (e) {
      toast(modelErrorPrimary(e), true);
    }
    state.generating = false;
    render();
  }

  async function generateReport() {
    if (state.generating) return;
    state.generating = true;
    render();
    try {
      await api('/report/generate', { method: 'POST', body: { type: state.reportType, date: state.reportDate } });
      toast('报告已生成');
      state.reports = await api('/reports');
      state.generating = false;
      await fetchReport(state.reportType, state.reportDate);
      return;
    } catch (e) {
      toast(modelErrorPrimary(e), true);
    }
    state.generating = false;
    render();
  }

  async function askToday() {
    if (state.ask.loading) return;
    var q = (state.ask.question || '').trim();
    if (!q) { toast('先写下想问的问题', true); return; }
    state.ask.loading = true;
    state.ask.result = null;
    state.ask.error = '';
    state.ask.errorKind = '';
    render();
    try {
      var res = await api('/ask', { method: 'POST', body: { question: q, date: state.todayDate } });
      if (res.ok) state.ask.result = res;
      else { state.ask.error = res.error || '没有答上来'; state.ask.errorKind = res.errorKind || ''; }
    } catch (e) {
      state.ask.error = modelErrorPrimary(e);
      state.ask.errorKind = e.kind || '';
    }
    state.ask.loading = false;
    render();
  }

  // ------------------------------------------------------------ sources / collect
  async function collectSource(id) {
    if (state.collecting) return;
    state.collecting = true;
    state.collectingSource = '';
    state.collectResult = null;
    render();
    var pollTimer = setInterval(function () {
      if (!state.collecting) { clearInterval(pollTimer); return; }
      api('/status').then(function (st) {
        if (st && st.collecting && state.collecting) {
          var label = st.collecting.label || sourceLabel(st.collecting.source);
          if (state.collectingSource !== label) {
            state.collectingSource = label;
            render();
          }
        }
      }).catch(function () { /* ignore */ });
    }, 1500);
    try {
      var body = id ? { only: [id] } : {};
      var res = await api('/collect', { method: 'POST', body: body });
      var results = res.results || {};
      var lines = Object.keys(results).map(function (key) {
        var r = results[key] || {};
        return (r.ok ? '✓ ' : '✗ ') + sourceLabel(key) + '：' +
          (r.ok ? '导入 ' + (r.fetched || 0) + ' 条，新增 ' + (r.added || 0) + ' 条' : (humanError(r.error) || '失败'));
      });
      state.collectResult = {
        ok: lines.every(function (l) { return l.indexOf('✓') === 0; }),
        lines: lines,
        summarized: res.summarized || null
      };
      toast(lines.length ? (res.summarized && res.summarized.summarized ? '导入完成，并为 ' + res.summarized.summarized + ' 条对话生成了总结' : '导入完成') : '没有要导入的来源');
    } catch (e) {
      state.collectResult = { ok: false, lines: ['导入失败：' + (humanError(e.message) || e.message)], summarized: null };
      toast('导入失败：' + (humanError(e.message) || e.message), true);
    }
    clearInterval(pollTimer);
    state.collecting = false;
    state.collectingSource = '';
    await loadToday();
    await loadSources();
  }

  function sourceById(id) {
    return ((state.sources && state.sources.sources) || []).filter(function (s) { return s.id === id; })[0] || null;
  }

  async function saveSourceRow(id) {
    var src = sourceById(id);
    if (!src) return;
    var nameEl = document.getElementById('srcname-' + id);
    var modeEl = document.getElementById('srcmode-' + id);
    var timeEl = document.getElementById('srctime-' + id);
    var daysEl = document.getElementById('srcdays-' + id);
    var hoursEl = document.getElementById('srchours-' + id);
    var enabledEl = document.getElementById('srcen-' + id);
    var payload = {
      id: id,
      name: nameEl ? nameEl.value.trim() : src.name,
      enabled: !enabledEl || enabledEl.checked,
      scheduleMode: modeEl ? modeEl.value : src.scheduleMode,
      scheduleTime: timeEl ? timeEl.value : (src.scheduleTime || '12:00'),
      scheduleDays: daysEl ? Number(daysEl.value) || 1 : (src.scheduleDays || 1),
      intervalHours: hoursEl ? Number(hoursEl.value) || 24 : (src.intervalHours || 24),
      fields: {}
    };
    var meta = src.meta || {};
    (meta.fields || []).forEach(function (f) {
      var el = document.getElementById('srcf-' + id + '-' + f.key);
      if (!el) return;
      payload.fields[f.key] = f.type === 'toggle' ? !!el.checked : el.value;
    });
    try {
      await api('/sources/save', { method: 'POST', body: payload });
      toast('导入来源已保存');
      await loadSources();
    } catch (e) {
      toast('保存失败：' + e.message, true);
    }
  }

  function deleteSourceAsk(id) {
    var src = sourceById(id);
    if (!src) return;
    confirmAction('删除导入来源', '删除「' + (src.name || src.id) + '」？已导入的记录不会删除。', '删除', async function () {
      try {
        await api('/sources/delete', { method: 'POST', body: { id: id } });
        toast('已删除导入来源');
        await loadSources();
        await loadToday();
      } catch (e) {
        toast('删除失败：' + e.message, true);
      }
    });
  }

  async function saveNewSource(type) {
    var meta = sourceMetaOf(type);
    if (!meta) return;
    var nameEl = document.getElementById('ns-name');
    var modeEl = document.getElementById('ns-mode');
    var timeEl = document.getElementById('ns-time');
    var daysEl = document.getElementById('ns-days');
    var hoursEl = document.getElementById('ns-hours');
    var payload = {
      type: type,
      name: nameEl ? nameEl.value.trim() : '',
      enabled: true,
      scheduleMode: modeEl ? modeEl.value : 'daily',
      scheduleTime: timeEl ? timeEl.value : '12:00',
      scheduleDays: daysEl ? Number(daysEl.value) || 1 : 1,
      intervalHours: hoursEl ? Number(hoursEl.value) || 24 : 24,
      fields: {}
    };
    (meta.fields || []).forEach(function (f) {
      var el = document.getElementById('nsf-' + f.key);
      if (!el) return;
      payload.fields[f.key] = f.type === 'toggle' ? !!el.checked : el.value;
    });
    try {
      var res = await api('/sources/save', { method: 'POST', body: payload });
      toast('已添加导入来源');
      state.sheet = null;
      await loadSources();
    } catch (e) {
      toast('保存失败：' + e.message, true);
    }
  }

  function sourceMetaOf(type) {
    var catalog = (state.sources && state.sources.catalog) || [];
    for (var i = 0; i < catalog.length; i++) {
      if (catalog[i].type === type) return catalog[i];
    }
    return null;
  }

  // ------------------------------------------------------------ item manage
  async function summarizeItem(itemId, force) {
    if (state.summarizeLoading) return;
    state.summarizeLoading = true;
    render();
    try {
      var res = await api('/item/summarize', { method: 'POST', body: { itemId: itemId, force: !!force } });
      if (res.ok) {
        toast('总结已附到这条记录');
        if (state.detail && state.detail.item && state.detail.item.id === itemId) {
          if (!state.detail.item.meta) state.detail.item.meta = {};
          state.detail.item.meta.aiSummary = { text: res.summary, at: new Date().toISOString() };
          delete state.detail.item.meta.aiSummaryError;
        }
      } else {
        toast(modelErrorPrimary({ kind: res.errorKind || '', message: res.error || '总结失败' }), true);
      }
    } catch (e) {
      toast(modelErrorPrimary(e), true);
    }
    state.summarizeLoading = false;
    render();
  }

  function openEditItem(id) {
    var item = null;
    if (state.detail && state.detail.item && state.detail.item.id === id) item = state.detail.item;
    else item = (state.inbox.items || []).filter(function (x) { return x.id === id; })[0] || null;
    if (!item) { toast('这条记录已经不见了', true); return; }
    state.sheet = { type: 'item-edit', id: id, item: item };
    render();
  }

  async function saveItemEdit() {
    var titleEl = document.getElementById('edit-title');
    var textEl = document.getElementById('edit-text');
    var id = state.sheet && state.sheet.id;
    if (!id) return;
    var title = titleEl ? titleEl.value.trim() : '';
    if (!title) { toast('标题不能为空', true); return; }
    try {
      await api('/item/update', { method: 'POST', body: { id: id, title: title, text: textEl ? textEl.value : '' } });
      toast('已保存修改');
      state.sheet = null;
      if (state.detail && state.detail.item && state.detail.item.id === id) {
        state.detail.item.title = title;
        state.detail.item.text = textEl ? textEl.value : '';
      }
      render();
      if (state.tab === 'inbox') await loadInbox(true);
      else if (state.tab === 'today') await loadToday();
    } catch (e) {
      toast('保存失败：' + e.message, true);
    }
  }

  function deleteItemAsk(id, title) {
    confirmAction('删除记录', '删除「' + (title || '这条记录') + '」？原始记录会从收件库移除，无法撤销。', '删除', async function () {
      try {
        await api('/item/delete', { method: 'POST', body: { id: id } });
        toast('已删除');
        state.sheet = null;
        render();
        if (state.tab === 'inbox') await loadInbox(true);
        else await refreshCurrent();
      } catch (e) {
        toast('删除失败：' + e.message, true);
      }
    });
  }

  async function toggleWant(id, want) {
    try {
      var res = await api('/item/want', { method: 'POST', body: { id: id, want: want } });
      toast(want ? '已标成想学' : '已取消想学');
      (state.inbox.items || []).forEach(function (x) { if (x.id === id) x.wanted = res.wanted; });
      if (state.detail && state.detail.item && state.detail.item.id === id) state.detail.item.wanted = res.wanted;
      render();
    } catch (e) {
      toast('操作失败：' + e.message, true);
    }
  }

  // ------------------------------------------------------------ topics / plans
  async function submitManualAdd() {
    var textEl = document.getElementById('add-text');
    var titleEl = document.getElementById('add-title');
    var urlEl = document.getElementById('add-url');
    var text = textEl ? textEl.value.trim() : '';
    var title = titleEl ? titleEl.value.trim() : '';
    var url = urlEl ? urlEl.value.trim() : '';
    if (!text && !url && !title) { toast('写点什么再存', true); return; }
    try {
      await api('/ingest', { method: 'POST', body: { source: 'manual', kind: 'note', title: title, text: text, url: url } });
      toast('已存进收件箱');
      closeSheet();
      await refreshCurrent();
    } catch (e) {
      toast('保存失败：' + e.message, true);
    }
  }

  async function submitTopicAdd() {
    var titleEl = document.getElementById('topic-title');
    var goalEl = document.getElementById('topic-goal');
    var whyEl = document.getElementById('topic-why');
    var title = titleEl ? titleEl.value.trim() : '';
    if (!title) { toast('先写一个主题', true); return; }
    try {
      await api('/topic', { method: 'POST', body: { action: 'add', title: title, goal: goalEl ? goalEl.value.trim() : '', why: whyEl ? whyEl.value.trim() : '' } });
      toast('已加入想学');
      closeSheet();
      await loadAction();
    } catch (e) {
      toast('保存失败：' + e.message, true);
    }
  }

  async function updateTopic(id, status) {
    try {
      await api('/topic', { method: 'POST', body: { action: 'update', id: id, status: status } });
      toast(status === 'done' ? '已标记学完' : '已重新想学');
      await loadAction();
    } catch (e) {
      toast(e.message, true);
    }
  }

  async function addTopicFromCandidate(idx) {
    var c = (state.learning && state.learning.candidates || [])[idx];
    if (!c) return;
    try {
      await api('/topic', { method: 'POST', body: { action: 'add', title: c.title, goal: c.goal || '', why: c.why || '' } });
      toast('已加入想学');
      await loadAction();
    } catch (e) {
      toast(e.message, true);
    }
  }

  async function generatePlan(spec) {
    state.sheet = { type: 'plan', loading: true, draft: null, related: [], topic: spec, error: '', errorKind: '' };
    render();
    try {
      var res = await api('/plan/generate', { method: 'POST', body: { topic: spec.title, goal: spec.goal || '', why: spec.why || '', topicId: spec.topicId || '', origin: spec.origin || [] } });
      state.sheet.loading = false;
      state.sheet.related = res.related || [];
      if (res.ok) state.sheet.draft = res.draft;
      else { state.sheet.error = res.error || '模型没有生成计划'; state.sheet.errorKind = res.errorKind || ''; }
    } catch (e) {
      state.sheet.loading = false;
      state.sheet.error = modelErrorPrimary(e);
      state.sheet.errorKind = e.kind || '';
    }
    render();
  }

  function generatePlanFromTopicId(id) {
    var t = (state.learning && state.learning.topics || []).filter(function (x) { return x.id === id; })[0];
    if (!t) return;
    generatePlan({ title: t.title, goal: t.goal || '', why: t.why || '', topicId: t.id });
  }

  function generatePlanFromCandidate(idx) {
    var c = (state.learning && state.learning.candidates || [])[idx];
    if (!c) return;
    generatePlan({ title: c.title, goal: c.goal || '', why: c.why || '', origin: c.origin || [] });
  }

  async function savePlanDraft() {
    var s = state.sheet;
    if (!s || !s.draft) return;
    try {
      await api('/plan/save', { method: 'POST', body: { plan: s.draft, topicId: (s.topic && s.topic.topicId) || '' } });
      toast('学习计划已保存');
      closeSheet();
      await loadAction();
    } catch (e) {
      toast('保存失败：' + e.message, true);
    }
  }

  function findPlan(id) {
    var plans = (state.learning && state.learning.plans) || [];
    return plans.filter(function (p) { return p.id === id; })[0] || null;
  }

  async function updatePlanStatus(id, status) {
    try {
      await api('/plan/update', { method: 'POST', body: { id: id, status: status } });
      toast(status === 'done' ? '已标记完成' : '已重新打开');
      closeSheet();
      await loadAction();
    } catch (e) {
      toast(e.message, true);
    }
  }

  async function updatePlanStep(id, idx, done) {
    try {
      var res = await api('/plan/update', { method: 'POST', body: { id: id, action: 'step', index: Number(idx), done: done } });
      if (state.sheet && state.sheet.view && state.sheet.draft) state.sheet.draft = res;
      toast(done ? '已勾选这一步' : '已取消勾选');
      await loadAction();
    } catch (e) {
      toast(e.message, true);
    }
  }

  async function saveSettings(withTest) {
    var baseEl = document.getElementById('set-base');
    var nameEl = document.getElementById('set-name');
    var keyEl = document.getElementById('set-key');
    var authEl = document.getElementById('set-auth');
    var maxEl = document.getElementById('set-maxtokens');
    var tempEl = document.getElementById('set-temp');
    var thinkingEl = document.getElementById('set-thinking');
    var clearEl = document.getElementById('set-clear');
    var tempVal = tempEl ? Logic.parseTemperature(tempEl.value) : NaN;
    var payload = {
      baseUrl: baseEl ? baseEl.value.trim() : '',
      name: nameEl ? nameEl.value.trim() : '',
      auth: authEl ? authEl.value : 'auto',
      maxTokens: maxEl && Number(maxEl.value) > 0 ? Number(maxEl.value) : 2000,
      temperature: isNaN(tempVal) ? 0.3 : tempVal,
      disableThinking: !!(thinkingEl && thinkingEl.checked)
    };
    if (keyEl && keyEl.value.trim()) payload.apiKey = keyEl.value.trim();
    if (clearEl && clearEl.checked) payload.clearApiKey = true;
    try {
      var res = await api('/model', { method: 'POST', body: payload });
      state.model = res.model;
      state.modelTest = withTest ? { loading: true } : null;
      render();
      if (withTest) {
        try {
          var result = await api('/model/test', { method: 'POST', body: {} });
          state.modelTest = result;
          toast(result.ok ? '连接正常' : '连接失败：' + (result.errorKind ? modelErrorPrimary({ kind: result.errorKind, message: result.error }) : (result.error || '')), !result.ok);
        } catch (e) {
          state.modelTest = { ok: false, error: e.message };
          toast('测试失败：' + modelErrorPrimary(e), true);
        }
        render();
      } else {
        toast('模型设置已保存');
      }
      if (state.assistant && state.assistant.open) loadAssistantMeta();
    } catch (e) {
      toast('保存失败：' + e.message, true);
    }
  }

  // ------------------------------------------------------------ shares
  function getLocalShares() {
    try {
      var raw = localStorage.getItem('dm_pending_shares');
      var data = raw ? JSON.parse(raw) : [];
      return Array.isArray(data) ? data : [];
    } catch (e) { return []; }
  }

  function saveLocalShares(list) {
    try { localStorage.setItem('dm_pending_shares', JSON.stringify(list.slice(-100))); } catch (e) { /* ignore */ }
  }

  async function flushLocalShares() {
    var queue = getLocalShares();
    if (!queue.length) return 0;
    var rest = [];
    var added = 0;
    for (var i = 0; i < queue.length; i++) {
      try {
        await api('/ingest', { method: 'POST', body: queue[i] });
        added++;
      } catch (e) {
        rest.push(queue[i]);
      }
    }
    saveLocalShares(rest);
    return added;
  }

  async function consumeNativeShares() {
    var bridge = window.DailyMindAndroid;
    var changed = false;
    if (bridge && typeof bridge.consumeShares === 'function') {
      var raw = '[]';
      try { raw = bridge.consumeShares() || '[]'; } catch (e) { raw = '[]'; }
      var shares = [];
      try { shares = JSON.parse(raw); } catch (e) { shares = []; }
      if (Array.isArray(shares)) {
        var rest = [];
        for (var i = 0; i < shares.length; i++) {
          var item = Logic.buildShareItem ? Logic.buildShareItem(shares[i]) : null;
          if (!item) continue;
          try {
            await api('/ingest', { method: 'POST', body: item });
            changed = true;
          } catch (e) {
            rest.push(shares[i]); // 保存成功前不清掉原生队列
          }
        }
        if (typeof bridge.commitShares === 'function') {
          try { bridge.commitShares(JSON.stringify(rest)); } catch (e) { /* ignore */ }
        }
      }
    }
    var flushed = await flushLocalShares();
    if (flushed) {
      changed = true;
      toast('已同步 ' + flushed + ' 条之前分享的内容');
    }
    if (changed) {
      await refreshCurrent();
    }
  }

  // ------------------------------------------------------------ render
  function render() {
    var view = document.getElementById('view');
    var sheetRoot = document.getElementById('sheet-root');
    if (!view || !sheetRoot) return;
    var snap = Logic.snapshotInputs ? Logic.snapshotInputs(document) : [];
    var active = document.activeElement;
    var activeId = active && active.id ? active.id : '';
    var selStart = active && typeof active.selectionStart === 'number' ? active.selectionStart : null;
    var prevTab = state._renderedTab;
    var scrollY = window.scrollY;
    var prevSheetKey = state._renderedSheetKey;
    var oldSheet = document.querySelector('.sheet');
    var oldSheetScroll = oldSheet ? oldSheet.scrollTop : 0;
    var oldAgentBody = document.querySelector('.assistant-body');
    var oldAgentScroll = oldAgentBody ? oldAgentBody.scrollTop : null;

    var sub = document.getElementById('header-sub');
    if (sub) sub.textContent = headerSubtitle();
    var tabs = document.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].classList.toggle('active', tabs[i].dataset.tab === state.tab);
    }

    view.innerHTML = viewHtml();
    var sheetKey = state.sheet ? sheetKeyOf(state.sheet) : '';
    sheetRoot.innerHTML = state.sheet ? sheetHtml() : '';
    var agentRoot = document.getElementById('assistant-root');
    if (agentRoot) {
      agentRoot.className = 'assistant-root' + (state.assistant.open ? ' open' : '');
      agentRoot.innerHTML = state.assistant.open ? assistantHtml() : '';
    }
    state._renderedSheetKey = sheetKey;
    state._renderedTab = state.tab;

    // 回到前台或数据刷新时，保留还没保存的输入（记一条/主题/模型设置等）
    if (Logic.restoreInputs) Logic.restoreInputs(document, snap);

    var newSheet = document.querySelector('.sheet');
    if (newSheet && sheetKey && sheetKey === prevSheetKey) newSheet.scrollTop = oldSheetScroll;
    if (state.assistant.open) {
      var newAgentBody = document.querySelector('.assistant-body');
      if (newAgentBody) {
        if (state.assistant.stick) {
          newAgentBody.scrollTop = newAgentBody.scrollHeight;
          state.assistant.stick = false;
        } else if (oldAgentScroll != null) {
          newAgentBody.scrollTop = oldAgentScroll;
        }
      }
    }
    if (prevTab === state.tab) window.scrollTo(0, scrollY);
    else window.scrollTo(0, 0);

    if (activeId) {
      var el = document.getElementById(activeId);
      if (el) {
        try {
          el.focus({ preventScroll: true });
          if (selStart !== null && typeof el.setSelectionRange === 'function') el.setSelectionRange(selStart, selStart);
        } catch (e) { /* ignore */ }
      }
    }
  }

  function sheetKeyOf(sheet) {
    var test = state.modelTest;
    return [
      sheet.type || '',
      sheet.id || '',
      sheet.view ? 'view' : '',
      sheet.loading ? 'loading' : '',
      sheet.draft ? (sheet.draft.id || sheet.draft.topic || '') : '',
      sheet.error || '',
      state.thinkLoading ? 'think' : '',
      state.thinkMode || '',
      state.summarizeLoading ? 'sum' : '',
      test ? (test.loading ? 'tloading' : test.ok ? 'tok' : 'terr') : ''
    ].join('|');
  }

  function headerSubtitle() {
    var labels = { today: '今日', inbox: '收件箱', reports: '报告', action: '行动' };
    return fmtDateCN(state.tab === 'today' ? state.todayDate : todayStr()) + ' · ' + (labels[state.tab] || '');
  }

  function viewHtml() {
    if (state.tab === 'today') return todayHtml();
    if (state.tab === 'inbox') return inboxHtml();
    if (state.tab === 'reports') return reportsHtml();
    if (state.tab === 'action') return actionHtml();
    return '';
  }

  // ------------------------------------------------------------ 今日
  function todayHtml() {
    var t = state.today;
    if (!t) {
      if (state.todayError) {
        return '<div class="card empty"><div class="empty-icon">⚠️</div><div class="empty-title">读取失败</div><div class="empty-text">' + esc(state.todayError) + '</div><div class="row" style="gap:8px;justify-content:center"><button class="btn primary" data-act="refresh-today">重试</button><button class="btn" data-act="copy-error" data-text="' + esc(state.todayError) + '">复制</button></div></div>';
      }
      return '<div class="card empty"><span class="loading"></span> <span class="muted small">正在读取今天的记录…</span></div>';
    }
    var daily = t.daily;
    var html = '';
    if (t.failedSources && t.failedSources.length) {
      html += '<div class="notice warn"><span>⚠️</span><div class="grow">来源导入失败：' + t.failedSources.map(function (s) {
        return '<b>' + esc(s.label || sourceLabel(s.source)) + '</b>' + (s.error ? '（' + esc(humanError(s.error)) + '）' : '');
      }).join('、') + '</div></div>';
    }
    if (state.todayError) html += '<div class="notice danger"><div class="grow">刷新失败：' + esc(state.todayError) + '</div></div>';

    html += todayProgressHtml();

    html += '<div class="card hero" id="today-summary">';
    if (daily) {
      html += '<div class="card-head"><div><h3 class="card-title">今天的总结</h3><p class="card-sub">' + esc(fmtDateTime(daily.generatedAt)) + ' · ' + (daily.itemCount || 0) + ' 条记录</p></div><button class="btn-link" data-act="gen-today" ' + (state.generating ? 'disabled' : '') + '>' + (state.generating ? '生成中…' : '重新生成') + '</button></div>';
      if (daily.error) {
        html += modelNoticeHtml({ kind: daily.errorKind || '', message: daily.error }) + '<div class="muted tiny">模型失败时下面按来源列出原始记录。</div>';
      }
      html += '<p class="summary-text">' + esc(daily.summary || '（暂无总结）') + '</p>';
      if (daily.highlights && daily.highlights.length) {
        html += '<ul class="highlight-list">' + daily.highlights.slice(0, 3).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>';
      }
      var extraDaily = dailySectionsHtml(daily) + dailyLearningHtml(daily);
      if (extraDaily) {
        if (daily.fallback || daily.error) {
          html += extraDaily;
        } else {
          html += '<details style="margin-top:10px"><summary>按分类展开（' + ((daily.sections || []).length) + ' 个分类）</summary>' + extraDaily + '</details>';
        }
      }
    } else {
      html += '<div class="empty" style="padding:14px 4px 8px"><div class="empty-icon">🌤️</div><div class="empty-title">' + esc(fmtDateCN(t.date)) + ' 还没有总结</div><div class="empty-text">今天已有 ' + (t.counts.today || 0) + ' 条记录。点下面的按钮生成今天的总结。</div><button class="btn primary" data-act="gen-today" ' + (state.generating ? 'disabled' : '') + '>' + (state.generating ? '正在生成…' : '生成今日总结') + '</button></div>';
    }
    html += '</div>';

    html += askCardHtml();

    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">回顾</h3><p class="card-sub">最近 7 天里值得回看的，最多 3 条</p></div></div>';
    if (!t.review || !t.review.length) {
      html += '<p class="muted small mb-0">今天没有需要回顾的条目。</p>';
    } else {
      html += t.review.map(reviewHtml).join('');
    }
    html += '</div>';
    return html;
  }

  function todayProgressHtml() {
    var t = state.today;
    var counts = (t && t.counts) || {};
    var todayCount = counts.today || 0;
    var rows = [];
    if (t && t.sources && t.sources.length) rows = t.sources.slice();
    else if (state.sources && state.sources.sources) rows = state.sources.sources.slice();

    var enabled = rows.filter(function (s) { return s.enabled !== false; });
    var failedToday = enabled.filter(function (s) { return s.ok === false; });
    var pendingToday = enabled.filter(function (s) { return s.pending === true; });
    var doneToday = enabled.filter(function (s) { return s.ok === true; });

    var parts = ['今天已导入 ' + todayCount + ' 条记录'];
    if (enabled.length) {
      if (failedToday.length) parts.push(failedToday.length + ' 个来源失败');
      else if (pendingToday.length) parts.push(pendingToday.length + ' 个来源还没读');
      else if (doneToday.length === enabled.length) parts.push('来源都齐了');
    }
    var subtitle = parts.join(' · ');

    var html = '<div class="card" id="today-progress"><div class="card-head"><div><h3 class="card-title">今天进度</h3><p class="card-sub">' + esc(subtitle) + '</p></div>' +
      '<button class="btn small" data-act="open-sources">管理来源</button></div>';
    if (!rows.length) {
      html += '<p class="muted small mb-0">还没有导入来源。点「管理来源」添加，再用下面的「导入聊天记录」导进来。</p>';
    } else {
      html += '<div class="source-list">' + rows.map(function (s) {
        var name = s.name || s.label || s.id || s.source || '';
        var sid = s.source || s.id || '';
        var badges = '';
        var failed = false;
        if (s.enabled === false) badges += ' <span class="badge warn">已停用</span>';
        else if (s.ok === false) { badges += ' <span class="badge danger">失败</span>'; failed = true; }
        else if (s.pending === true) badges += ' <span class="badge warn">还没读</span>';
        else if (s.ok === true) badges += ' <span class="badge good">已齐</span>';
        else if (s.lastOk === true) badges += ' <span class="badge good">已齐</span>';
        else if (s.lastOk === false) { badges += ' <span class="badge danger">失败</span>'; failed = true; }
        else badges += ' <span class="badge">未导入</span>';

        var detail = '';
        if (s.ok === false) detail = esc(humanError(s.error) || '导入失败');
        else if (s.lastOk === false) detail = esc(humanError(s.lastError) || '导入失败');
        else if (s.ok === true) {
          detail = (s.added || 0) > 0 ? '今天新增 ' + (s.added || 0) + ' 条' : '今天读过了，没有新增';
          if (s.at) detail += ' · ' + fmtTime(s.at);
        }
        else if (s.lastOk === true) {
          detail = (s.lastAdded || 0) > 0 ? '上次新增 ' + (s.lastAdded || 0) + ' 条' : '上次读过了，没有新增';
          if (s.lastAt) detail += ' · ' + fmtTime(s.lastAt);
        }
        else if (s.pending === true) detail = '今天还没读';
        else detail = '还没有导入过';
        if (s.nextRunAt) detail += ' · 下次 ' + fmtDateTime(s.nextRunAt);

        var retryBtn = failed && sid
          ? '<button class="btn tiny" data-act="collect-one" data-id="' + esc(sid) + '" ' + (state.collecting ? 'disabled' : '') + '>重试</button>'
          : '';
        return '<div class="source-row"><div class="grow"><div class="source-name">' + esc(name) + badges + '</div>' +
          '<div class="muted tiny">' + detail + '</div></div>' + retryBtn + '</div>';
      }).join('') + '</div>';
    }
    if (state.collectResult && state.collectResult.lines && state.collectResult.lines.length) {
      html += '<div class="notice ' + (state.collectResult.ok ? 'good' : 'danger') + '" style="margin-top:8px"><div class="grow">' +
        state.collectResult.lines.map(function (l) { return esc(l); }).join('<br>') + '</div></div>';
    }
    if (state.collecting) {
      html += '<div class="notice info" style="margin-top:8px"><div class="grow"><span class="loading"></span> ' +
        (state.collectingSource ? '正在读 ' + esc(state.collectingSource) + '…' : '正在导入…') + '</div></div>';
    }
    html += '<div class="row mt-8" style="gap:8px">' +
      '<button class="btn primary grow" data-act="import-open" ' + (state.collecting ? 'disabled' : '') + '>导入聊天记录</button>' +
      '<button class="btn grow" data-act="scroll-summary">看今日总结</button></div></div>';
    return html;
  }

  function askCardHtml() {
    var a = state.ask;
    var html = '<div class="card"><div class="card-head"><div><h3 class="card-title">问今天</h3><p class="card-sub">基于今天的日报和记录回答，只引用已有的内容</p></div><button class="btn small soft" data-act="open-assistant">AI 助手</button></div>';
    html += '<div class="row" style="gap:8px"><input id="ask-question" type="text" placeholder="例如：今天我主要在学什么？" value="' + esc(a.question) + '">' +
      '<button class="btn primary" data-act="ask-submit" ' + (a.loading ? 'disabled' : '') + '>' + (a.loading ? '…' : '问') + '</button></div>';
    if (a.error) {
      html += '<div style="margin-top:8px">' + modelNoticeHtml({ kind: a.errorKind, message: a.error }) + '</div>';
    } else if (a.result) {
      html += '<div class="ask-answer"><div class="q">' + esc(a.result.question || '') + '</div><div class="a">' + esc(a.result.answer || '') + '</div></div>';
    }
    html += '</div>';
    return html;
  }

  function reviewHtml(row) {
    var e = row.entry || {};
    var st = row.state || {};
    var pinned = !!row.pinned;
    var originId = e.origins && e.origins[0] && e.origins[0].id;
    var status = st.status || 'open';
    var undoable = status !== 'open' && !!st.prev;
    return '<div class="review-row">' +
      '<div class="row top"><div class="grow"><div class="review-title">' + (pinned ? '📌 ' : '') + esc(e.title || '') + '</div>' +
      '<div class="row wrap gap-6 mt-4"><span class="badge accent">' + esc(e.sectionTitle || '记录') + '</span>' + (row.reason ? '<span class="badge">' + esc(row.reason) + '</span>' : '') + (status === 'snoozed' ? '<span class="badge warn">已推迟</span>' : '') + '</div>' +
      (e.summary ? '<div class="small muted mt-4">' + esc(e.summary) + '</div>' : '') + '</div>' +
      (originId ? '<button class="btn small ghost" data-act="open-item" data-id="' + esc(originId) + '">原文</button>' : '') + '</div>' +
      '<div class="review-actions">' +
      '<button class="btn small soft" data-act="action" data-key="' + esc(e.key) + '" data-op="done">完成</button>' +
      '<details class="more-menu"><summary class="btn small">更多</summary><div class="more-pop">' +
      '<button class="btn small" data-act="action" data-key="' + esc(e.key) + '" data-op="snooze" data-days="3">推迟3天</button>' +
      '<button class="btn small" data-act="action" data-key="' + esc(e.key) + '" data-op="' + (pinned ? 'unpin' : 'pin') + '">' + (pinned ? '取消置顶' : '置顶') + '</button>' +
      '<button class="btn small ghost" data-act="dismiss-confirm" data-key="' + esc(e.key) + '">误识别</button>' +
      (undoable ? '<button class="btn small ghost" data-act="action" data-key="' + esc(e.key) + '" data-op="undo">撤销</button>' : '') +
      '</div></details>' +
      '</div></div>';
  }

  function dailySectionsHtml(daily) {
    if (!daily.sections || !daily.sections.length) return '';
    var items = daily.items || [];
    return daily.sections.map(function (section) {
      return '<div class="section-card"><h4>' + esc(section.title || '') + '</h4>' + (section.items || []).map(function (item) {
        var origins = (item.origin || []).map(function (n) { return items[Number(n) - 1]; }).filter(Boolean);
        var chips = origins.map(function (o) {
          return '<button class="origin-chip" data-act="open-item" data-id="' + esc(o.id) + '">' + esc(sourceLabel(o.source)) + ' · ' + esc(String(o.title || '').slice(0, 14)) + '</button>';
        }).join('');
        return '<div class="section-item"><div class="t">' + esc(item.title || '') + '</div>' +
          (item.summary ? '<div class="s">' + esc(item.summary) + '</div>' : '') +
          (item.action ? '<div class="s">下一步：' + esc(item.action) + '</div>' : '') +
          (chips ? '<div class="origin-chips">' + chips + '</div>' : '') + '</div>';
      }).join('') + '</div>';
    }).join('');
  }

  function dailyLearningHtml(daily) {
    var learning = daily.learning || {};
    var next = learning.next || [];
    var cands = learning.candidates || [];
    if (!next.length && !cands.length) return '';
    var out = '';
    if (next.length) {
      out += '<div class="section-card"><h4>学习空间进度</h4>' + next.map(function (n) {
        return '<div class="section-item"><div class="t">' + esc(n.topic) + '</div><div class="s">' + (n.next ? '下一个：' + esc(n.next) + '（已确认 ' + (n.done || 0) + '/' + (n.total || 0) + '）' : '已完成（' + (n.done || 0) + '/' + (n.total || 0) + '）') + '</div></div>';
      }).join('') + '</div>';
    }
    if (cands.length) {
      out += '<div class="section-card"><h4>学习候选</h4>' + cands.map(function (c) {
        return '<div class="section-item"><div class="t">' + esc(c.title || '') + '</div>' +
          (c.goal ? '<div class="s">' + esc(c.goal) + '</div>' : '') +
          (c.why ? '<div class="s muted">' + esc(c.why) + '</div>' : '') + '</div>';
      }).join('') + '</div>';
    }
    return out;
  }

  // ------------------------------------------------------------ 收件箱
  function inboxHtml() {
    var ib = state.inbox;
    var html = '<div class="page-meta">' + (ib.totalAll || 0) + ' 条 · 当前 ' + (ib.total || 0) + ' 条' + (ib.legacyTotal ? ' · ' + ib.legacyTotal + ' 条旧提问已并入对话' : '') + '</div>';
    html += '<div class="search-box"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/></svg><input id="inbox-search" type="search" placeholder="搜索原文、标题或标签" value="' + esc(ib.q) + '" autocomplete="off">' + (ib.q ? '<button class="btn-link" data-act="search-clear">清空</button>' : '') + '</div>';
    html += '<div class="chip-scroll-wrap"><div class="chips chip-scroll" id="chip-scroll">' +
      '<button class="chip ' + (!ib.source && !ib.want ? 'active' : '') + '" data-act="inbox-source" data-source="">全部 <span class="count">' + (ib.totalAll || 0) + '</span></button>' +
      '<button class="chip ' + (ib.want ? 'active' : '') + '" data-act="inbox-want">想学 <span class="count">' + (ib.totalWanted || 0) + '</span></button>' +
      (ib.sources || []).map(function (s) {
        return '<button class="chip ' + (ib.source === s.id && !ib.want ? 'active' : '') + '" data-act="inbox-source" data-source="' + esc(s.id) + '">' + esc(s.label || sourceLabel(s.id)) + ' <span class="count">' + s.count + '</span></button>';
      }).join('') + '</div><div class="chip-fade" id="chip-fade"></div></div>';
    if (ib.error) html += '<div class="notice danger"><div class="grow">' + esc(ib.error) + ' <button class="btn-link" data-act="load-more">重试</button> <button class="btn-link" data-act="copy-error" data-text="' + esc(ib.error) + '">复制</button></div></div>';
    if (!ib.loaded && ib.loading) {
      html += '<div class="card empty"><span class="loading"></span> <span class="muted small">正在读收件箱…</span></div>';
    } else if (!ib.items.length) {
      html += '<div class="card empty"><div class="empty-icon">📭</div><div class="empty-title">' + (ib.q || ib.source || ib.want ? '没有符合条件的记录' : '收件箱还是空的') + '</div><div class="empty-text">' + (ib.q || ib.source || ib.want ? '换个关键词或筛选看看。' : '从别的 App 分享内容进来，或手动记一条。') + '</div>' + (ib.q || ib.source || ib.want ? '' : '<button class="btn primary mt-8" data-act="open-add">＋ 记一条</button>') + '</div>';
    } else {
      html += groupByDayHtml(ib.items);
      if (ib.hasMore) html += '<div style="text-align:center;margin:8px 0 4px"><button class="btn" data-act="load-more" ' + (ib.loading ? 'disabled' : '') + '>' + (ib.loading ? '<span class="loading"></span>' : '加载更多') + '</button></div>';
      else html += '<div class="muted tiny" style="text-align:center;padding:8px 0">已经到底了 · 共 ' + ib.total + ' 条</div>';
    }
    return html;
  }

  function groupByDayHtml(items) {
    var html = '';
    var current = '';
    items.forEach(function (item) {
      var day = (Logic.dayKey ? Logic.dayKey(item.createdAt || item.capturedAt) : '') || '更早';
      if (day !== current) {
        current = day;
        var label = /^\d{4}-\d{2}-\d{2}$/.test(day) ? fmtDateCN(day) : '更早';
        html += '<div class="day-group">' + esc(label) + '</div>';
      }
      html += itemCardHtml(item);
    });
    return html;
  }

  function itemCardHtml(item) {
    var meta = item.meta || {};
    var snippet = item.kind === 'conversation' && Logic.conversationSnippet
      ? Logic.conversationSnippet(item)
      : String(item.text || '').replace(/\s+/g, ' ').slice(0, 180);
    var kind = item.kind === 'conversation' ? '<span class="badge accent">对话' + (meta.messageCount ? ' · ' + meta.messageCount + ' 条消息' : '') + '</span>' : item.kind === 'video' ? '<span class="badge">视频</span>' : item.kind === 'question' ? '<span class="badge">提问</span>' : item.kind === 'link' ? '<span class="badge">链接</span>' : '';
    var warn = meta.truncated ? '<span class="badge warn">中间内容已截断</span>' : '';
    if (meta.contentError && !meta.contentFetched) warn += '<span class="badge danger">只存了标题：' + esc(meta.contentError) + '</span>';
    var summary = meta.aiSummary && meta.aiSummary.text ? '<div class="item-ai-summary">' + esc(String(meta.aiSummary.text).slice(0, 120)) + '</div>' : '';
    var wantBtn = '<button class="btn tiny ' + (item.wanted ? 'soft' : 'ghost') + '" data-act="item-want" data-id="' + esc(item.id) + '" data-want="' + (item.wanted ? '0' : '1') + '">' + (item.wanted ? '★ 想学' : '☆ 想学') + '</button>';
    return '<div class="item-card" data-id="' + esc(item.id) + '">' +
      '<div class="item-main" data-act="open-item" data-id="' + esc(item.id) + '" role="button">' +
      '<div class="item-meta"><span class="badge" data-source="' + esc(item.source) + '">' + esc(sourceLabel(item.source)) + '</span>' + kind + warn + '<span class="time">' + esc(fmtTime(item.createdAt || item.capturedAt)) + '</span></div>' +
      '<div class="item-title">' + esc(item.title || '未命名记录') + '</div>' +
      '<p class="item-snippet">' + esc(snippet) + '</p>' + summary + '</div>' +
      '<div class="item-actions">' + wantBtn +
      '<button class="btn tiny ghost" data-act="item-edit" data-id="' + esc(item.id) + '">编辑</button>' +
      '<button class="btn tiny ghost danger-text" data-act="item-delete" data-id="' + esc(item.id) + '" data-title="' + esc(item.title || '') + '">删除</button></div></div>';
  }

  // ------------------------------------------------------------ 报告
  function reportsHtml() {
    var labels = { daily: '日报', weekly: '周报', monthly: '月报' };
    var type = state.reportType;
    var rows = (state.reports && state.reports[type]) || [];
    var html = '<div class="page-meta">日报 · 周报 · 月报</div>';
    html += '<div class="segmented">' + ['daily', 'weekly', 'monthly'].map(function (t) {
      return '<button class="' + (type === t ? 'active' : '') + '" data-act="report-type" data-type="' + t + '">' + labels[t] + '</button>';
    }).join('') + '</div>';
    html += '<div class="date-controls">' +
      '<button class="btn small" data-act="report-prev" aria-label="前一天">◀</button>' +
      '<button class="date-picker-btn" data-act="report-pick">' + esc(fmtDateCN(state.reportDate)) + '</button>' +
      '<input id="report-date" type="date" value="' + esc(state.reportDate) + '" tabindex="-1" aria-hidden="true">' +
      '<button class="btn small" data-act="report-next" aria-label="后一天">▶</button>' +
      '<button class="btn small primary" data-act="report-gen" ' + (state.generating ? 'disabled' : '') + '>' + (state.generating ? '生成中…' : '生成') + '</button></div>';
    if (rows.length) {
      html += '<div class="chips">' + rows.map(function (r) {
        return '<button class="chip ' + (r.date === state.reportDate ? 'active' : '') + '" data-act="report-chip" data-date="' + esc(r.date) + '">' + esc(fmtDateCN(r.date)) + (r.error ? ' ⚠' : '') + '</button>';
      }).join('') + '</div>';
    } else {
      html += '<p class="muted tiny" style="margin:0 2px 8px">还没有' + labels[type] + '文件，点“生成”会按所选日期生成一份。</p>';
    }
    if (state.reportError) html += '<div class="notice danger"><div class="grow">' + esc(state.reportError) + ' <button class="btn-link" data-act="copy-error" data-text="' + esc(state.reportError) + '">复制</button></div></div>';
    if (state.reportLoading && !state.report && !state.reportMissing) {
      html += '<div class="card empty"><span class="loading"></span> <span class="muted small">正在读取报告…</span></div>';
    } else if (state.report) {
      html += reportHtml(state.report, type);
    } else if (state.reportMissing) {
      html += '<div class="card empty"><div class="empty-icon">📄</div><div class="empty-title">' + esc(fmtDateCN(state.reportDate)) + ' 还没有' + labels[type] + '</div><div class="empty-text">可以点上面的“生成”按所选日期生成一份。</div></div>';
    }
    return html;
  }

  function reportHtml(report, type) {
    var label = type === 'daily' ? '日报' : type === 'monthly' ? '月报' : '周报';
    var html = '<div class="card">';
    html += '<div class="card-head"><div><h3 class="card-title">' + esc(label) + ' · ' + esc(fmtDateCN(report.date || state.reportDate)) + '</h3><p class="card-sub">' + (report.generatedAt ? esc(fmtDateTime(report.generatedAt)) + ' 生成' : '') + (report.itemCount != null ? ' · ' + report.itemCount + ' 条记录' : '') + '</p></div></div>';
    if (report.error) html += modelNoticeHtml({ kind: report.errorKind || '', message: report.error }) + '<div class="muted tiny">模型失败时下面保留原始记录或按来源汇总。</div>';
    html += '<p class="summary-text">' + esc(report.summary || '（暂无总结）') + '</p>';
    if (type === 'daily') {
      if (report.highlights && report.highlights.length) {
        html += '<div class="small muted" style="margin-bottom:6px">今日亮点</div><ul class="highlight-list">' + report.highlights.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>';
      }
      if (report.todos && report.todos.length) {
        html += '<div class="section-card"><h4>待办</h4>' + report.todos.map(function (t) { return '<div class="section-item"><div class="t">' + esc(t) + '</div></div>'; }).join('') + '</div>';
      }
      html += dailySectionsHtml(report);
      html += dailyLearningHtml(report);
    } else {
      if (report.patterns && report.patterns.length) html += '<div class="section-card"><h4>反复出现</h4><ul class="legend-list">' + report.patterns.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></div>';
      if (report.progress && report.progress.length) html += '<div class="section-card"><h4>这段时间的进展</h4><ul class="legend-list">' + report.progress.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></div>';
      if (report.themes && report.themes.length) {
        html += '<div class="section-card"><h4>主题</h4>' + report.themes.map(function (t) {
          return '<div class="section-item"><div class="t">' + esc(t.theme || '') + '</div>' + (t.summary ? '<div class="s">' + esc(t.summary) + '</div>' : '') + '</div>';
        }).join('') + '</div>';
      }
      if (report.next && report.next.length) html += '<div class="section-card"><h4>下一步</h4><ul class="legend-list">' + report.next.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></div>';
      if (report.fallbackBySource && report.fallbackBySource.length) {
        html += '<div class="section-card"><h4>按来源列出的原始记录</h4>' + report.fallbackBySource.map(function (g) {
          return '<div class="section-item"><div class="t">' + esc(g.label || sourceLabel(g.source)) + ' · ' + g.items.length + ' 条</div>' + g.items.map(function (it) {
            return '<div class="s">' + esc(it.title || '') + '</div>';
          }).join('') + '</div>';
        }).join('') + '</div>';
      }
    }
    html += '</div>';
    return html;
  }

  // ------------------------------------------------------------ 行动
  function actionHtml() {
    if (!state.actionData || !state.learning) {
      if (state.actionError) {
        return '<div class="card empty"><div class="empty-icon">⚠️</div><div class="empty-title">读取失败</div><div class="empty-text">' + esc(state.actionError) + '</div><div class="row" style="gap:8px;justify-content:center"><button class="btn primary" data-act="refresh-action">重试</button><button class="btn" data-act="copy-error" data-text="' + esc(state.actionError) + '">复制</button></div></div>';
      }
      return '<div class="card empty"><span class="loading"></span> <span class="muted small">正在读取行动清单…</span></div>';
    }
    var todos = state.actionData.todos || [];
    var learning = state.learning;
    var html = '<div class="page-meta">待办 · 想学的主题 · 学习计划</div>';
    if (state.actionError) html += '<div class="notice danger"><div class="grow">' + esc(state.actionError) + '</div></div>';
    var openTodos = todos.filter(function (t) { var st = (t.state && t.state.status) || 'open'; return st !== 'done' && st !== 'dismissed'; });
    var closedTodos = todos.filter(function (t) { var st = (t.state && t.state.status) || 'open'; return st === 'done' || st === 'dismissed'; });
    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">待办</h3><p class="card-sub">' + openTodos.length + ' 条进行中</p></div></div>';
    if (!openTodos.length && !closedTodos.length) html += '<p class="muted small mb-0">最近 14 天的日报里还没有待办。生成今天的总结后，这里会出现待办。</p>';
    var visibleTodos = state.showAllTodos ? openTodos : openTodos.slice(0, 5);
    html += visibleTodos.map(todoHtml).join('');
    if (openTodos.length > 5) {
      html += '<div style="text-align:center;margin-top:8px"><button class="btn small" data-act="todo-toggle">' + (state.showAllTodos ? '收起' : '查看全部 ' + openTodos.length + ' 条') + '</button></div>';
    }
    if (closedTodos.length) html += '<details><summary>已完成 / 已归档（' + closedTodos.length + '）</summary>' + closedTodos.map(todoHtml).join('') + '</details>';
    html += '</div>';

    var topics = learning.topics || [];
    var candidates = learning.candidates || [];
    var visibleCandidates = state.showAllCandidates ? candidates : candidates.slice(0, 3);
    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">想学的主题</h3><p class="card-sub">' + topics.length + ' 个主题 · 先确认再生成计划</p></div><button class="btn small" data-act="topic-add-open">＋ 加一个</button></div>';
    if (!topics.length) html += '<p class="muted small">还没有想学的主题。可以从下面的学习候选里挑一个，或手动加一个。</p>';
    html += topics.map(topicHtml).join('');
    if (candidates.length) {
      html += '<div class="section-label" style="margin-top:12px"><h3 style="font-size:13px">来自最近日报的学习候选</h3>' + (candidates.length > 3 ? '<button class="btn-link" data-act="candidate-toggle">' + (state.showAllCandidates ? '收起' : '查看全部') + '</button>' : '') + '</div>';
      html += visibleCandidates.map(function (c, idx) { return candidateHtml(c, idx); }).join('');
    }
    html += '</div>';

    var plans = learning.plans || [];
    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">学习计划</h3><p class="card-sub">' + plans.length + ' 份已保存</p></div></div>';
    if (!plans.length) html += '<p class="muted small mb-0">还没有学习计划。点主题上的“制定计划”，生成后先预览，确认才会保存。</p>';
    html += plans.map(planCardHtml).join('');
    html += '</div>';

    var space = learning.space || [];
    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">学习空间进度</h3><p class="card-sub">只读同步，应用不会自动改学习计划</p></div></div>';
    if (!space.length) html += '<p class="muted small mb-0">学习空间里还没有课程。</p>';
    else html += space.map(function (row) {
      return '<div class="section-item"><div class="t">' + esc(row.topic) + '</div><div class="s">' + (row.next ? '下一个节点：' + esc(row.next) + '（已确认 ' + (row.done || 0) + '/' + (row.total || 0) + '）' : '已完成（' + (row.done || 0) + '/' + (row.total || 0) + '）') + '</div></div>';
    }).join('');
    html += '</div>';
    return html;
  }

  function todoHtml(t) {
    var st = t.state || {};
    var status = st.status || 'open';
    var done = status === 'done';
    var pinned = !!st.pinned;
    var open = status !== 'done' && status !== 'dismissed';
    var undoable = !open && !!st.prev;
    var statusText = status === 'done' ? '已完成' : status === 'dismissed' ? '已标记误识别' : status === 'snoozed' ? '已推迟' : (pinned ? '已置顶' : '');
    var more = '';
    if (open) {
      more = '<button class="btn small" data-act="action" data-key="' + esc(t.key) + '" data-op="snooze" data-days="3">推迟3天</button>' +
        '<button class="btn small" data-act="action" data-key="' + esc(t.key) + '" data-op="' + (pinned ? 'unpin' : 'pin') + '">' + (pinned ? '取消置顶' : '置顶') + '</button>' +
        '<button class="btn small ghost" data-act="dismiss-confirm" data-key="' + esc(t.key) + '">误识别</button>' +
        (st.prev ? '<button class="btn small ghost" data-act="action" data-key="' + esc(t.key) + '" data-op="undo">撤销上一步</button>' : '');
    } else if (undoable) {
      more = '<button class="btn small ghost" data-act="action" data-key="' + esc(t.key) + '" data-op="undo">撤销</button>';
    }
    return '<div class="todo-row">' +
      '<button class="check-btn ' + (done ? 'done' : '') + '" data-act="action" data-key="' + esc(t.key) + '" data-op="' + (done ? 'undo' : 'done') + '" aria-label="' + (done ? '撤销完成' : '完成') + '">✓</button>' +
      '<div class="grow"><div class="todo-title ' + (done ? 'done' : '') + '">' + (pinned ? '📌 ' : '') + esc(t.title || '') + '</div>' +
      '<div class="row wrap gap-6 mt-4">' + (statusText ? '<span class="badge ' + (status === 'done' ? 'good' : status === 'dismissed' ? 'danger' : 'warn') + '">' + esc(statusText) + '</span>' : '') + '<span class="muted tiny">' + esc(t.day || '') + ' 起</span></div>' +
      (more ? '<details class="more-menu inline-more"><summary class="btn small">更多</summary><div class="more-pop">' + more + '</div></details>' : '') +
      '</div></div>';
  }

  function topicHtml(t) {
    var status = t.status || 'want';
    var statusText = status === 'learning' ? '学习中' : status === 'done' ? '已学完' : '想学';
    var badgeClass = status === 'learning' ? 'accent' : status === 'done' ? 'good' : '';
    return '<div class="topic-card"><div class="topic-title">' + esc(t.title || '') + '</div>' +
      (t.goal ? '<div class="small muted">' + esc(t.goal) + '</div>' : '') +
      (t.why ? '<div class="small muted">' + esc(t.why) + '</div>' : '') +
      '<div class="row wrap gap-6 mt-8"><span class="badge ' + badgeClass + '">' + statusText + '</span>' + (t.planId ? '<span class="badge">已有计划</span>' : '') + '</div>' +
      '<div class="todo-actions">' +
      '<button class="btn small soft" data-act="topic-plan" data-id="' + esc(t.id) + '">制定计划</button>' +
      (status !== 'done' ? '<button class="btn small" data-act="topic-done" data-id="' + esc(t.id) + '">标记学完</button>' : '<button class="btn small" data-act="topic-want" data-id="' + esc(t.id) + '">重新想学</button>') +
      '<button class="btn small ghost" data-act="topic-delete" data-id="' + esc(t.id) + '">删除</button>' +
      '</div></div>';
  }

  function candidateHtml(c, idx) {
    return '<div class="topic-card"><div class="topic-title">' + esc(c.title || '') + (c.saved ? ' <span class="badge good">已加入</span>' : '') + '</div>' +
      (c.goal ? '<div class="small muted">' + esc(c.goal) + '</div>' : '') +
      (c.why ? '<div class="small muted">' + esc(c.why) + '</div>' : '') +
      '<div class="tiny muted">' + esc(c.day || '') + '</div>' +
      '<div class="todo-actions">' +
      (!c.saved ? '<button class="btn small soft" data-act="topic-add-candidate" data-idx="' + idx + '">加入想学</button>' : '') +
      '<button class="btn small" data-act="candidate-plan" data-idx="' + idx + '">直接制定计划</button>' +
      '</div></div>';
  }

  function planProgress(p) {
    var nodes = Array.isArray(p.nodes) ? p.nodes : [];
    var done = 0;
    nodes.forEach(function (n) { if (n && n.done) done++; });
    return done + '/' + nodes.length;
  }

  function planCardHtml(p) {
    var nodes = Array.isArray(p.nodes) ? p.nodes.length : 0;
    return '<div class="plan-list-item"><div class="row between top"><div class="grow"><div class="topic-title">' + esc(p.topic || '未命名计划') + '</div>' +
      (p.goal ? '<div class="small muted">' + esc(p.goal) + '</div>' : '') + '</div>' +
      '<span class="badge ' + (p.status === 'done' ? 'good' : 'accent') + '">' + (p.status === 'done' ? '已完成' : '已保存') + '</span></div>' +
      '<div class="plan-meta mt-8"><span class="badge">' + nodes + ' 个节点 · 已勾 ' + planProgress(p) + '</span><span class="badge">' + esc(String(p.updatedAt || p.createdAt || '').slice(0, 10)) + '</span></div>' +
      '<div class="todo-actions"><button class="btn small soft" data-act="plan-view" data-id="' + esc(p.id) + '">查看</button>' +
      (p.status === 'done' ? '<button class="btn small" data-act="plan-reopen" data-id="' + esc(p.id) + '">重新打开</button>' : '<button class="btn small" data-act="plan-done" data-id="' + esc(p.id) + '">标记完成</button>') +
      '<button class="btn small ghost" data-act="plan-delete" data-id="' + esc(p.id) + '">删除</button></div></div>';
  }

  // ------------------------------------------------------------ sheets
  function sheetHeader(title, extra) {
    return '<div class="sheet-head"><h2>' + esc(title) + '</h2><button class="sheet-close" data-act="close-sheet" aria-label="关闭">✕</button></div>' + (extra || '');
  }

  function sheetHtml() {
    var s = state.sheet;
    var body = '';
    if (s.type === 'add') body = addSheetHtml();
    else if (s.type === 'settings') body = settingsSheetHtml();
    else if (s.type === 'item') body = itemSheetHtml();
    else if (s.type === 'item-edit') body = itemEditSheetHtml();
    else if (s.type === 'plan') body = planSheetHtml();
    else if (s.type === 'topic-add') body = topicAddSheetHtml();
    else if (s.type === 'sources') body = sourcesSheetHtml();
    else if (s.type === 'source-add') body = sourceAddSheetHtml();
    else if (s.type === 'import') body = importWizardHtml();
    else if (s.type === 'confirm') body = confirmSheetHtml();
    return '<div class="sheet-backdrop" data-act="sheet-backdrop"><div class="sheet" role="dialog" aria-modal="true"><div class="sheet-handle"></div>' + body + '</div></div>';
  }

  function addSheetHtml() {
    return sheetHeader('记一条') +
      '<div class="field"><label>内容</label><textarea id="add-text" placeholder="想法、看到的一句话、想查的问题…"></textarea></div>' +
      '<div class="field"><label>标题（可选）</label><input id="add-title" type="text" placeholder="不填会自动取开头"></div>' +
      '<div class="field"><label>链接（可选）</label><input id="add-url" type="text" placeholder="https://…" inputmode="url"></div>' +
      '<button class="btn primary block" data-act="add-save">存进收件箱</button>';
  }

  function topicAddSheetHtml() {
    return sheetHeader('加一个想学的主题') +
      '<div class="field"><label>主题</label><input id="topic-title" type="text" placeholder="例如：用 Python 做自动化"></div>' +
      '<div class="field"><label>目标（可选）</label><input id="topic-goal" type="text" placeholder="学到什么程度算学会"></div>' +
      '<div class="field"><label>为什么想学（可选）</label><textarea id="topic-why" placeholder="是从哪条记录或哪件事想到的"></textarea></div>' +
      '<button class="btn primary block" data-act="topic-add-save">加入想学</button>';
  }

  function settingsSheetHtml() {
    var m = state.model;
    if (!m) return sheetHeader('模型设置') + '<div class="empty"><span class="loading"></span> <span class="muted small">正在读取模型配置…</span></div>';
    var authOptions = isStandalone()
      ? [['bearer', '只用 API Key'], ['none', '不认证（本机模型）']]
      : [['auto', '自动（优先复用 DSH 登录）'], ['dsh-account', '只复用 DSH 账号'], ['bearer', '只用 API Key'], ['none', '不认证（本机模型）']];
    var test = state.modelTest;
    var testHtml = '';
    if (test) {
      var capLine = '';
      if (test.ok && test.toolsSupported === true) capLine = '<br>支持 AI 助手操作（可以帮你查、帮你改，改前会确认）。';
      else if (test.ok && test.toolsSupported === false) capLine = '<br>仅支持问答：可以聊天和查资料，不能帮你改待办、学习计划或操作 App。';
      testHtml = '<div class="notice ' + (test.loading ? 'info' : test.ok ? 'good' : 'danger') + '"><div class="grow">' +
        (test.loading ? '正在测试连接…' : test.ok ? '连接正常：' + esc(test.reply || '') + capLine : '连接失败：' + esc(test.error || '')) + '</div></div>';
    }
    var tempDisplay = (m.temperature === null || m.temperature === undefined || m.temperature === '') ? 0.3 : m.temperature;
    var keyHint = isStandalone()
      ? 'Key 只保存在手机的安全存储（Android Keystore），不写进代码仓库，接口也不会返回明文。'
      : 'Key 只保存在本机 DSH 目录（权限 600），不写进代码仓库，接口也不会返回明文。';
    var dataNotice = isStandalone()
      ? '数据保存在应用私有目录，其它应用读不到。'
      : '数据默认保存在共享目录 /sdcard/Download/DSH-Go/DailyMind，其他能读这个目录的应用也可能看到你的记录。';
    return sheetHeader('模型设置') +
      '<div class="notice ' + (m.dshAvailable ? 'good' : 'warn') + '"><div class="grow">' +
      (isStandalone() ? '独立版用你自己的 API Key，不依赖 DSH 账号；生成总结、报告、计划或深入思考前需要填写 API Key。' : (m.dshAvailable ? '检测到本机 DSH 已登录，' + (m.effectiveAuth === 'dsh-account' ? '当前优先复用 DSH 账号。' : '可在下面选择复用。') : '没有检测到可用的 DSH 登录；生成总结、报告、计划或深入思考前需要填写 API Key。')) + '</div></div>' +
      '<button class="btn block mt-8" data-act="pin-shortcut">＋ 添加到主屏幕</button>' +
      '<div class="field"><label>接口地址</label><input id="set-base" type="text" value="' + esc(m.baseUrl || '') + '" placeholder="https://api.deepseek.com/v1" inputmode="url"></div>' +
      '<div class="field"><label>模型名</label><input id="set-name" type="text" value="' + esc(m.name || '') + '" placeholder="deepseek-chat"></div>' +
      '<div class="field"><label>API Key</label><input id="set-key" type="password" placeholder="' + (m.hasApiKey ? '已保存 ' + esc(m.apiKeyHint) + '，留空不改' : '填写 API Key') + '" autocomplete="off"><div class="hint">' + keyHint + '</div></div>' +
      '<div class="switch-row"><span class="small">清除已保存的 API Key</span><input id="set-clear" type="checkbox"></div>' +
      '<div class="field"><label>认证方式</label><select id="set-auth">' + authOptions.map(function (pair) {
        return '<option value="' + pair[0] + '" ' + (m.auth === pair[0] ? 'selected' : '') + '>' + pair[1] + '</option>';
      }).join('') + '</select><div class="hint">当前实际使用：' + esc(authLabel(m.effectiveAuth)) + '</div></div>' +
      '<details class="adv"><summary>高级</summary>' +
      '<div class="field"><label>max_tokens</label><input id="set-maxtokens" type="number" min="64" max="16000" value="' + (Number(m.maxTokens) || 2000) + '"></div>' +
      '<div class="field"><label>temperature</label><input id="set-temp" type="number" min="0" max="2" step="0.1" value="' + tempDisplay + '"><div class="hint">填 0 可以保存。</div></div>' +
      '<div class="switch-row"><span class="small">关闭思考模式（disableThinking）</span><input id="set-thinking" type="checkbox" ' + (m.disableThinking ? 'checked' : '') + '></div>' +
      '</details>' +
      '<div class="notice info" style="margin-top:10px"><div class="grow">' + dataNotice + '</div></div>' +
      testHtml +
      '<div class="row" style="gap:8px"><button class="btn primary grow" data-act="settings-save">保存</button><button class="btn grow" data-act="settings-test">保存并测试</button></div>' +
      '<button class="btn ghost block mt-8" data-act="close-sheet">完成</button>';
  }

  function conversationTurnsHtml(text) {
    var turns = Logic.parseConversation ? Logic.parseConversation(text) : [];
    if (!turns.length) return '';
    return '<div class="conv">' + turns.map(function (t) {
      var isMe = t.role === 'me';
      return '<div class="conv-turn ' + (isMe ? 'me' : 'assistant') + '"><div class="conv-role">' + esc(isMe ? '我' : '助手') + '</div><div class="conv-text">' + esc(t.text) + '</div></div>';
    }).join('') + '</div>';
  }

  function itemSheetHtml() {
    if (state.detailLoading) return sheetHeader('记录') + '<div class="empty"><span class="loading"></span> <span class="muted small">正在读取记录…</span></div>';
    var d = state.detail;
    if (!d) return sheetHeader('记录') + '<div class="empty"><div class="empty-title">打不开这条记录</div></div>';
    if (d.error) return sheetHeader('记录') + '<div class="notice danger"><div class="grow">' + esc(d.error) + '</div></div>';
    var item = d.item || (d.session && d.session.item) || {};
    var session = d.session || { turns: [] };
    var turns = session.turns || [];
    var mode = state.thinkMode || 'followup';
    var modes = [['followup', '追问'], ['context', '补充背景'], ['organize', '整理成问题']];
    var meta = item.meta || {};
    var html = sheetHeader(item.title || '记录',
      '<div class="row wrap gap-6" style="margin-bottom:10px"><span class="badge" data-source="' + esc(item.source) + '">' + esc(sourceLabel(item.source)) + '</span>' +
      (item.kind === 'conversation' ? '<span class="badge accent">对话</span>' : '') +
      (meta.truncated ? '<span class="badge warn">中间内容已截断</span>' : '') +
      '<span class="badge">' + esc(fmtDateTime(item.createdAt)) + '</span>' +
      (item.wanted ? '<span class="badge accent">想学</span>' : '') + '</div>');
    if (meta.contentError && !meta.contentFetched) {
      html += '<div class="notice warn"><div class="grow">这次只存到了标题：' + esc(meta.contentError) + '</div></div>';
    }
    html += '<div class="card">' + (item.kind === 'conversation' ? (conversationTurnsHtml(item.text) || '<div class="pre break">' + esc(item.text || '（这条记录没有正文）') + '</div>') : '<div class="pre break" style="font-size:14px;line-height:1.7">' + esc(item.text || '（这条记录没有正文）') + '</div>') +
      (item.url ? '<div class="mt-8"><a href="' + esc(item.url) + '" target="_blank" rel="noopener" class="break small">' + esc(item.url) + '</a></div>' : '') + '</div>';

    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">这条记录的总结</h3><p class="card-sub">把全文发给已配置的模型，总结附在这条记录上，原文保留</p></div>' +
      '<button class="btn small soft" data-act="item-summarize" data-id="' + esc(item.id) + '" ' + (state.summarizeLoading ? 'disabled' : '') + '>' + (state.summarizeLoading ? '总结中…' : (meta.aiSummary ? '重新总结' : '总结这条记录')) + '</button></div>';
    if (meta.aiSummary && meta.aiSummary.text) {
      html += '<div class="ai-summary">' + esc(meta.aiSummary.text) + '<div class="tiny muted mt-4">' + esc(fmtDateTime(meta.aiSummary.at)) + ' 生成</div></div>';
    }
    if (meta.aiSummaryError) {
      html += '<div class="notice warn"><div class="grow">上次总结没成功：' + esc(meta.aiSummaryError) + '</div></div>';
    }
    html += '</div>';

    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">深入思考</h3><p class="card-sub">这一步会把这条记录和相关思考发给已配置的模型</p></div></div>';
    html += '<div class="tabs-mini">' + modes.map(function (pair) {
      return '<button class="' + (mode === pair[0] ? 'active' : '') + '" data-act="think-mode" data-mode="' + pair[0] + '">' + pair[1] + '</button>';
    }).join('') + '</div>';
    var placeholder = mode === 'organize' ? '可以补一句想围绕哪方面继续想（可留空）' : mode === 'context' ? '补充你的背景、经历或看到的相关内容…' : '写下你想追问的问题…';
    html += '<div class="field"><textarea id="think-text" placeholder="' + placeholder + '">' + esc(state.thinkText || '') + '</textarea></div>';
    html += '<button class="btn primary block" data-act="think-submit" ' + (state.thinkLoading ? 'disabled' : '') + '>' + (state.thinkLoading ? '正在思考…' : '开始思考并保存') + '</button></div>';
    if (turns.length) {
      html += '<div class="section-label"><h3 style="font-size:13px">之前的思考（' + turns.length + '）</h3></div><div class="card">' + turns.slice().reverse().map(turnHtml).join('') + '</div>';
    }
    html += '<div class="row mt-8" style="gap:8px">' +
      '<button class="btn small grow" data-act="item-want-sheet" data-id="' + esc(item.id) + '" data-want="' + (item.wanted ? '0' : '1') + '">' + (item.wanted ? '★ 取消想学' : '☆ 标成想学') + '</button>' +
      '<button class="btn small grow" data-act="item-edit" data-id="' + esc(item.id) + '">编辑</button>' +
      '<button class="btn small ghost danger-text grow" data-act="item-delete" data-id="' + esc(item.id) + '" data-title="' + esc(item.title || '') + '">删除</button></div>';
    return html;
  }

  function itemEditSheetHtml() {
    var item = state.sheet.item || {};
    return sheetHeader('编辑记录') +
      '<div class="field"><label>标题</label><input id="edit-title" type="text" value="' + esc(item.title || '') + '"></div>' +
      '<div class="field"><label>正文</label><textarea id="edit-text" style="min-height:160px">' + esc(item.text || '') + '</textarea></div>' +
      '<button class="btn primary block" data-act="item-edit-save">保存修改</button>';
  }

  // ------------------------------------------------------------ import wizard
  function openImportWizard() {
    state.sheet = { type: 'import', step: 'source', source: '', text: '', zip: '', items: [], result: null, loading: false, error: '', fileName: '' };
    render();
  }

  function sourceIdByType(type) {
    var list = (state.sources && state.sources.sources) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].type === type && list[i].enabled !== false) return list[i].id;
    }
    return '';
  }

  function adapterAvailable(type) {
    var catalog = (state.sources && state.sources.catalog) || [];
    for (var i = 0; i < catalog.length; i++) {
      if (catalog[i].type === type) return catalog[i].available !== false;
    }
    return true;
  }

  function isStandalone() {
    return !!(state.sources && state.sources.standalone);
  }

  function importWizardHtml() {
    var w = state.sheet;
    var stepIndex = { source: 0, guide: 1, input: 2, preview: 3, result: 4 };
    var titles = { source: '导入聊天记录', guide: '怎么导出', input: '选择文件', preview: '预览', result: '导入完成' };
    var idx = stepIndex[w.step] || 0;
    var html = sheetHeader(titles[w.step] || '导入聊天记录',
      '<div class="row" style="gap:6px;margin-bottom:10px">' + [0, 1, 2, 3, 4].map(function (i) {
        return '<span class="badge ' + (i <= idx ? 'accent' : '') + '">' + (i + 1) + '</span>';
      }).join('') + '</div>');
    if (w.step === 'source') {
      html += '<p class="small muted">选要导入哪个 App 的聊天记录。</p>' +
        '<div class="row" style="gap:8px"><button class="btn primary grow" data-act="import-source" data-source="deepseek">DeepSeek</button>' +
        '<button class="btn primary grow" data-act="import-source" data-source="grok">Grok</button></div>' +
        '<p class="tiny muted mt-8">一次选一个。导出后在这里选文件，会自动区分新增和重复，重复的可以一键跳过。</p>' +
        '<button class="btn ghost block mt-8" data-act="close-sheet">取消</button>';
      return html;
    }
    if (w.step === 'guide') {
      var name = w.source === 'grok' ? 'Grok' : 'DeepSeek';
      var guide = w.source === 'grok'
        ? ['在电脑浏览器打开 Grok 网页版，或 Grok App 的账号设置，找「导出数据 / Export data」；部分版本没有官方导出，可用浏览器扩展导出。',
           '导出后会得到一个文件夹或压缩包，里面有 prod-grok-backend.json（或导出的 JSON）。',
           '回到这里点「我已导出，去选文件」，把它选出来，或把内容粘贴进去。']
        : ['打开 DeepSeek App，点左上角头像 → 设置 → 数据管理 → 导出所有历史对话。',
           '等它准备好，把下载到的文件（通常是 .zip 或 .json）保存到手机。',
           '回到这里点「我已导出，去选文件」，把它选出来，或把内容粘贴进去。'];
      html += '<div class="small muted">从 ' + esc(name) + ' 导出：</div><ol class="method-list">' +
        guide.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>';
      var sid = sourceIdByType(w.source);
      if (adapterAvailable(w.source) && sid) {
        html += '<button class="btn block mt-8" data-act="import-auto" data-source="' + esc(w.source) + '">不用导出，自动读屏导入 ' + esc(name) + '</button>';
      } else if (!adapterAvailable(w.source)) {
        html += '<p class="tiny muted">当前版本不支持自动读屏导入 ' + esc(name) + '，用文件导入即可。</p>';
      } else {
        html += '<p class="tiny muted">还没有配置 ' + esc(name) + ' 来源，自动读屏导入不可用，用文件导入即可。</p>';
      }
      html += '<button class="btn primary block mt-8" data-act="import-to-input">我已导出，去选文件</button>' +
        '<button class="btn ghost block mt-8" data-act="import-back">← 重选 App</button>';
      return html;
    }
    if (w.step === 'input') {
      html += '<p class="small muted">选 ' + (w.source === 'grok' ? 'Grok' : 'DeepSeek') + ' 导出的文件（.zip / .json / .txt），或把内容粘贴到下面。</p>' +
        '<div class="field"><label>选择文件</label><input type="file" data-import-file accept=".zip,.json,.txt,.md"></div>' +
        '<div class="field"><label>或者粘贴导出的内容</label><textarea id="import-text" style="min-height:120px" placeholder="把导出的 JSON / 文本粘贴到这里">' + esc(w.text || '') + '</textarea></div>' +
        (w.fileName ? '<div class="tiny muted">已选：' + esc(w.fileName) + '</div>' : '') +
        (w.error ? '<div class="notice danger"><div class="grow">' + esc(w.error) + '</div></div>' : '') +
        '<button class="btn primary block mt-8" data-act="import-preview" ' + (w.loading ? 'disabled' : '') + '>' + (w.loading ? '解析中…' : '解析并预览') + '</button>' +
        '<button class="btn ghost block mt-8" data-act="import-back">← 返回</button>';
      return html;
    }
    if (w.step === 'preview') {
      var items = w.items || [];
      var news = items.filter(function (it) { return it.status === 'new'; });
      var dups = items.filter(function (it) { return it.status === 'dup'; });
      var chosen = items.filter(function (it) { return it._selected; });
      html += '<div class="notice ' + (news.length ? 'info' : 'warn') + '"><div class="grow">共解析 ' + items.length + ' 条 · 新增 ' + news.length + ' 条 · 重复 ' + dups.length + ' 条</div></div>';
      if (dups.length) {
        html += '<button class="btn small block mt-8" data-act="import-skip-dup">一键跳过重复（' + dups.length + ' 条）</button>';
      }
      html += '<div class="source-list" style="margin-top:8px">' + items.map(function (it, i) {
        var badge = it.status === 'dup' ? '<span class="badge warn">重复</span>' : '<span class="badge good">新增</span>';
        return '<div class="source-row"><div class="grow"><div class="source-name">' + esc(it.title || '未命名') + ' ' + badge + '</div>' +
          '<div class="muted tiny">' + esc(String(it.preview || '').slice(0, 80)) + '</div></div>' +
          '<input type="checkbox" data-act="import-toggle" data-idx="' + i + '" ' + (it._selected ? 'checked' : '') + '></div>';
      }).join('') + '</div>';
      if (w.error) html += '<div class="notice danger"><div class="grow">' + esc(w.error) + '</div></div>';
      html += '<button class="btn primary block mt-8" data-act="import-commit" ' + (w.loading || !chosen.length ? 'disabled' : '') + '>' +
        (w.loading ? '导入中…' : '确认导入 ' + chosen.length + ' 条') + '</button>' +
        '<button class="btn ghost block mt-8" data-act="import-back">← 返回</button>';
      return html;
    }
    var r = w.result || {};
    html += '<div class="empty" style="padding:14px 4px 8px"><div class="empty-icon">✅</div><div class="empty-title">导入完成</div>' +
      '<div class="empty-text">新增 ' + (r.added || 0) + ' 条，重复跳过 ' + (r.skipped || 0) + ' 条。</div></div>' +
      '<button class="btn primary block" data-act="close-sheet">完成</button>';
    return html;
  }

  function readImportFile(file) {
    var w = state.sheet;
    if (!w || !file) return;
    w.fileName = file.name || '';
    w.error = '';
    var isZip = /\.zip$/i.test(file.name || '');
    var reader = new FileReader();
    reader.onload = function () {
      if (isZip) {
        var data = String(reader.result || '');
        var comma = data.indexOf(',');
        w.zip = comma >= 0 ? data.slice(comma + 1) : data;
        w.text = '';
      } else {
        w.text = String(reader.result || '');
        w.zip = '';
      }
      var ta = document.getElementById('import-text');
      if (ta) ta.value = w.text;
      render();
    };
    reader.onerror = function () { w.error = '读不了这个文件'; render(); };
    if (isZip) reader.readAsDataURL(file);
    else reader.readAsText(file);
  }

  async function runImportPreview() {
    var w = state.sheet;
    if (!w || w.loading) return;
    var ta = document.getElementById('import-text');
    if (ta) w.text = ta.value;
    if (!w.text && !w.zip) { toast('先选文件，或把导出内容粘贴进来', true); return; }
    w.loading = true;
    w.error = '';
    render();
    try {
      var res = await api('/import/preview', { method: 'POST', body: { source: w.source || 'deepseek', text: w.text || '', zip: w.zip || '' } });
      w.items = (res.items || []).map(function (it) { it._selected = it.status === 'new'; return it; });
      w.step = 'preview';
    } catch (e) {
      w.error = humanError(e.message) || e.message;
    }
    w.loading = false;
    render();
  }

  async function runImportCommit() {
    var w = state.sheet;
    if (!w || w.loading) return;
    var chosen = (w.items || []).filter(function (it) { return it._selected; });
    if (!chosen.length) { toast('没有选中要导入的记录', true); return; }
    w.loading = true;
    w.error = '';
    render();
    try {
      var res = await api('/import/commit', { method: 'POST', body: { items: chosen } });
      var skipped = (w.items || []).filter(function (it) { return !it._selected; }).length;
      w.result = { added: res.added || 0, skipped: skipped };
      w.step = 'result';
      toast('导入完成，新增 ' + (res.added || 0) + ' 条');
    } catch (e) {
      w.error = humanError(e.message) || e.message;
    }
    w.loading = false;
    render();
    loadToday();
    loadSources();
  }

  function runImportAuto(sourceType) {
    var sid = sourceIdByType(sourceType);
    if (!sid) { toast('还没有配置 ' + sourceLabel(sourceType) + ' 来源，去「管理来源」添加', true); return; }
    closeSheet();
    collectSource(sid);
  }

  function sourcesSheetHtml() {
    var s = state.sources;
    if (!s) return sheetHeader('导入来源') + '<div class="empty"><span class="loading"></span> <span class="muted small">正在读取导入来源…</span></div>';
    var standalone = isStandalone();
    var subtitle = standalone
      ? '独立版不包含自动采集，用「文件导入 / 系统分享 / 手动记录」即可。'
      : '和 DSH Go 插件共用同一份配置，两边改的是同一份。';
    var html = sheetHeader('导入来源', '<div class="muted tiny" style="margin-bottom:8px">' + subtitle + '</div>');
    var sources = s.sources || [];
    if (!sources.length) {
      html += standalone
        ? '<div class="empty"><div class="empty-title">不需要配置来源</div><div class="empty-text">从其它 App 分享内容进来，点右上角「＋」手动记一条，或用「导入聊天记录」导入导出的文件。</div></div>'
        : '<div class="empty"><div class="empty-title">还没有导入来源</div><div class="empty-text">点下面的按钮添加一个。</div></div>';
    }
    sources.forEach(function (src) {
      html += sourceRowHtml(src);
    });
    html += '<details class="adv"><summary>每日总结时间（' + esc(s.summaryTime || '12:00') + '）</summary>' +
      '<div class="row" style="gap:8px"><input id="summ-time" type="time" value="' + esc(s.summaryTime || '12:00') + '"><button class="btn small" data-act="summ-time-save">保存</button></div></details>';
    if (!standalone) {
      html += '<button class="btn block mt-8" data-act="collect-all" ' + (state.collecting ? 'disabled' : '') + '>' +
        (state.collecting ? (state.collectingSource ? '正在读 ' + esc(state.collectingSource) + '…' : '导入中…') : '全部立即导入（自动读屏）') + '</button>';
      html += '<button class="btn primary block mt-8" data-act="source-add-open">＋ 添加导入来源</button>';
    }
    html += '<button class="btn ghost block mt-8" data-act="close-sheet">完成</button>';
    return html;
  }

  function sourceRowHtml(src) {
    var meta = src.meta || {};
    var unavailable = src.available === false;
    var actionBtn = unavailable
      ? '<span class="badge warn">不可用</span>'
      : '<button class="btn tiny" data-act="collect-one" data-id="' + esc(src.id) + '" ' + (state.collecting ? 'disabled' : '') + '>立即导入</button>';
    var html = '<div class="source-edit-card"><div class="row between top"><div class="grow"><div class="source-name">' + esc(src.name || src.id) + '</div>' +
      '<div class="tiny muted">' + esc(meta.title || src.type) + '</div></div>' +
      '<div class="row" style="gap:6px">' + actionBtn +
      '<button class="btn tiny ghost danger-text" data-act="source-delete" data-id="' + esc(src.id) + '">删除</button></div></div>';
    if (unavailable) {
      html += '<div class="tiny muted">' + esc(src.unavailableReason || meta.unavailableReason || '这个来源在独立版不可用') + '</div>';
    }
    var last = '';
    if (src.lastOk === true) last = '上次导入 ' + (src.lastFetched || 0) + ' 条 · 新增 ' + (src.lastAdded || 0) + (src.lastAt ? ' · ' + fmtDateTime(src.lastAt) : '');
    else if (src.lastOk === false) last = '上次导入失败：' + esc(humanError(src.lastError) || '失败');
    else last = '还没有导入过';
    html += '<div class="tiny muted">' + esc(last) + (src.nextRunAt ? ' · 下次 ' + fmtDateTime(src.nextRunAt) : '') + '</div>';
    if (meta.description) html += '<div class="small muted mt-4">' + esc(meta.description) + '</div>';
    if (meta.method && meta.method.length) {
      html += '<details class="adv tiny"><summary>实际怎么导入</summary><ol class="method-list">' + meta.method.map(function (m) { return '<li>' + esc(m) + '</li>'; }).join('') + '</ol></details>';
    }
    html += '<div class="src-form">' +
      '<div class="switch-row"><span class="small">启用</span><input id="srcen-' + esc(src.id) + '" type="checkbox" ' + (src.enabled === false ? '' : 'checked') + '></div>' +
      '<div class="field"><label>名称</label><input id="srcname-' + esc(src.id) + '" type="text" value="' + esc(src.name || '') + '"></div>' +
      '<div class="field"><label>导入时间</label><input id="srctime-' + esc(src.id) + '" type="time" value="' + esc(src.scheduleTime || '12:00') + '"></div>' +
      '<div class="field"><label>调度方式</label><select id="srcmode-' + esc(src.id) + '">' +
      [['interval', '每隔 N 小时'], ['daily', '每天一次'], ['days', '每隔 N 天']].map(function (pair) {
        return '<option value="' + pair[0] + '" ' + (src.scheduleMode === pair[0] ? 'selected' : '') + '>' + pair[1] + '</option>';
      }).join('') + '</select></div>' +
      '<div class="row" style="gap:8px"><div class="field grow"><label>间隔小时</label><input id="srchours-' + esc(src.id) + '" type="number" min="1" max="8760" value="' + esc(src.intervalHours || 24) + '"></div>' +
      '<div class="field grow"><label>间隔天数</label><input id="srcdays-' + esc(src.id) + '" type="number" min="1" max="365" value="' + esc(src.scheduleDays || 1) + '"></div></div>';
    (meta.fields || []).forEach(function (f) {
      var val = (src.fields && src.fields[f.key] !== undefined) ? src.fields[f.key] : f.default;
      if (f.type === 'toggle') {
        html += '<div class="switch-row"><span class="small">' + esc(f.label || f.key) + '</span><input id="srcf-' + esc(src.id) + '-' + esc(f.key) + '" type="checkbox" ' + (val ? 'checked' : '') + '></div>';
      } else {
        html += '<div class="field"><label>' + esc(f.label || f.key) + '</label><input id="srcf-' + esc(src.id) + '-' + esc(f.key) + '" type="number" value="' + esc(val) + '"></div>';
      }
    });
    html += '<button class="btn small primary" data-act="source-save" data-id="' + esc(src.id) + '">保存这个来源</button></div></div>';
    return html;
  }

  function sourceAddSheetHtml() {
    var s = state.sheet;
    var catalog = (state.sources && state.sources.catalog) || [];
    if (!s.typeInfo) {
      var available = catalog.filter(function (c) { return c.available !== false; });
      var html = sheetHeader('添加导入来源', '<div class="muted tiny" style="margin-bottom:8px">以后加新软件时：本机文件或官方接口优先，没有才读隐藏屏，再不行用系统分享或手动记录。</div>');
      if (!available.length) {
        html += '<div class="empty"><div class="empty-title">当前版本没有可自动采集的来源</div><div class="empty-text">用「导入聊天记录」导入导出的文件，或直接分享 / 手动记录。</div></div>';
      }
      html += available.map(function (c) {
        return '<button class="source-pick" data-act="source-type" data-type="' + esc(c.type) + '">' +
          '<div class="source-name">' + esc(c.title) + '</div>' +
          '<div class="small muted">' + esc(c.description) + '</div></button>';
      }).join('');
      html += '<button class="btn ghost block mt-8" data-act="close-sheet">取消</button>';
      return html;
    }
    var meta = s.typeInfo;
    var html = sheetHeader('添加 ' + esc(meta.title));
    html += '<div class="small muted" style="margin-bottom:8px">' + esc(meta.description) + '</div>';
    html += '<div class="field"><label>名称</label><input id="ns-name" type="text" value="' + esc(meta.defaultName || meta.title) + '"></div>' +
      '<div class="field"><label>导入时间</label><input id="ns-time" type="time" value="12:00"></div>' +
      '<div class="field"><label>调度方式</label><select id="ns-mode">' +
      [['interval', '每隔 N 小时'], ['daily', '每天一次'], ['days', '每隔 N 天']].map(function (pair) {
        return '<option value="' + pair[0] + '" ' + (pair[0] === 'daily' ? 'selected' : '') + '>' + pair[1] + '</option>';
      }).join('') + '</select></div>' +
      '<div class="row" style="gap:8px"><div class="field grow"><label>间隔小时</label><input id="ns-hours" type="number" min="1" max="8760" value="24"></div>' +
      '<div class="field grow"><label>间隔天数</label><input id="ns-days" type="number" min="1" max="365" value="1"></div></div>';
    (meta.fields || []).forEach(function (f) {
      if (f.type === 'toggle') {
        html += '<div class="switch-row"><span class="small">' + esc(f.label || f.key) + '</span><input id="nsf-' + esc(f.key) + '" type="checkbox" ' + (f.default ? 'checked' : '') + '></div>';
      } else {
        html += '<div class="field"><label>' + esc(f.label || f.key) + '</label><input id="nsf-' + esc(f.key) + '" type="number" value="' + esc(f.default) + '"></div>';
      }
    });
    html += '<button class="btn primary block" data-act="source-add-save" data-type="' + esc(meta.type) + '">添加</button>';
    html += '<button class="btn ghost block mt-8" data-act="source-add-back">返回选择</button>';
    return html;
  }

  function turnHtml(t) {
    var label = ({ followup: '追问', context: '补充背景', organize: '整理成问题' })[t.mode] || '思考';
    var inner = '<div class="q">' + label + (t.prompt ? '：' + esc(t.prompt) : '') + '</div>';
    if (t.error) {
      inner += '<div class="a error">没想出来：' + esc(t.error) + '</div>';
    } else if (t.mode === 'organize' && t.question) {
      inner += '<div class="question-card"><div class="qtitle">' + esc(t.question) + '</div>' +
        (t.why ? '<div class="qwhy">' + esc(t.why) + '</div>' : '') +
        (Array.isArray(t.angles) && t.angles.length ? '<ul class="qangles">' + t.angles.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join('') + '</ul>' : '') +
        (t.nextStep ? '<div class="qwhy" style="margin-top:6px">下一步：' + esc(t.nextStep) + '</div>' : '') + '</div>';
    } else {
      inner += '<div class="a">' + esc(t.answer || '（没有回答内容）') + '</div>';
    }
    inner += '<div class="meta">' + esc(fmtDateTime(t.at)) + '</div>';
    return '<div class="thinking-turn">' + inner + '</div>';
  }

  function relatedHtml(related) {
    if (!related || !related.length) return '';
    return '<details class="card" style="padding:10px 13px"><summary>生成时参考的原始记录（' + related.length + '）</summary>' + related.map(function (it) {
      return '<div class="section-item"><div class="t">' + esc(it.title || '') + '</div><div class="s muted">' + esc(it.label || sourceLabel(it.source)) + ' · ' + esc(String(it.text || '').slice(0, 100)) + '</div></div>';
    }).join('') + '</details>';
  }

  function planSheetHtml() {
    var s = state.sheet;
    if (s.loading) return sheetHeader('制定学习计划') + '<div class="empty"><span class="loading"></span> <span class="muted small">正在根据主题和相关记录生成计划草稿…</span></div>';
    var draft = s.draft;
    if (!draft) {
      return sheetHeader('制定学习计划') + modelNoticeHtml({ kind: s.errorKind || '', message: s.error || '模型没有返回计划' }) + relatedHtml(s.related) + '<button class="btn ghost block" data-act="close-sheet">关闭</button>';
    }
    var view = !!s.view;
    var nodes = draft.nodes || [];
    var doneCount = nodes.filter(function (n) { return n && n.done; }).length;
    var html = sheetHeader(view ? '学习计划' : '学习计划草稿',
      '<div class="row wrap gap-6" style="margin-bottom:10px"><span class="badge accent">' + (view ? (draft.status === 'done' ? '已完成' : '已保存') : '尚未保存') + '</span><span class="badge">' + nodes.length + ' 个节点</span>' +
      (view ? '<span class="badge">已勾 ' + doneCount + '/' + nodes.length + '</span>' : '') +
      (draft.updatedAt ? '<span class="badge">' + esc(String(draft.updatedAt).slice(0, 10)) + '</span>' : '') + '</div>');
    html += '<div class="card"><div class="topic-title" style="font-size:16px">' + esc(draft.topic || '') + '</div>' +
      (draft.goal ? '<div class="small" style="margin-top:6px">目标：' + esc(draft.goal) + '</div>' : '') +
      (draft.summary ? '<div class="small muted" style="margin-top:4px">' + esc(draft.summary) + '</div>' : '') +
      (draft.why ? '<div class="small muted" style="margin-top:4px">起因：' + esc(draft.why) + '</div>' : '') + '</div>';
    if (view && nodes.length) {
      html += '<div class="card"><div class="plan-progress"><div class="bar"><div class="fill" style="width:' + (nodes.length ? Math.round(doneCount / nodes.length * 100) : 0) + '%"></div></div><div class="tiny muted">已完成 ' + doneCount + '/' + nodes.length + ' 个节点</div></div></div>';
    }
    if (nodes.length) {
      html += '<div class="section-label"><h3 style="font-size:13px">学习节点</h3></div>';
      html += nodes.map(function (n, i) {
        var done = !!(n && n.done);
        var checkbox = view
          ? '<button class="check-btn ' + (done ? 'done' : '') + '" data-act="plan-step" data-id="' + esc(draft.id) + '" data-idx="' + i + '" data-done="' + (done ? '0' : '1') + '" aria-label="' + (done ? '取消勾选' : '勾选完成') + '">✓</button>'
          : '';
        return '<div class="node-card ' + (done ? 'node-done' : '') + '">' +
          '<div class="row top" style="gap:8px">' + checkbox + '<div class="grow"><h4>' + (i + 1) + '. ' + esc(n.title || '') + '</h4></div></div>' +
          (n.goal ? '<p class="node-goal">' + esc(n.goal) + '</p>' : '') +
          (Array.isArray(n.tasks) && n.tasks.length ? '<ul class="node-tasks">' + n.tasks.map(function (task) { return '<li>' + esc(task) + '</li>'; }).join('') + '</ul>' : '') +
          '<div class="node-foot">' + (n.check ? '✓ 学会的标准：' + esc(n.check) : '') + (n.videos ? '<span>视频建议：' + esc(n.videos) + '</span>' : '') + '</div></div>';
      }).join('');
    }
    if (Array.isArray(draft.schedule) && draft.schedule.length) {
      html += '<div class="section-label"><h3 style="font-size:13px">时间安排</h3></div><div class="card">' + draft.schedule.map(function (row) {
        return '<div class="section-item"><div class="t">' + esc(row.week || '') + '</div><div class="s">' + esc(row.focus || '') + '</div></div>';
      }).join('') + '</div>';
    }
    if (!view) {
      if (s.related && s.related.length) html += relatedHtml(s.related);
      html += '<div class="row" style="gap:8px"><button class="btn primary grow" data-act="plan-save-draft">确认保存</button><button class="btn grow" data-act="plan-discard">放弃</button></div>';
    } else {
      html += '<div class="row" style="gap:8px">' +
        (draft.status === 'done' ? '<button class="btn grow" data-act="plan-reopen" data-id="' + esc(draft.id) + '">重新打开</button>' : '<button class="btn primary grow" data-act="plan-done" data-id="' + esc(draft.id) + '">标记完成</button>') +
        '<button class="btn grow" data-act="close-sheet">关闭</button></div>';
      html += '<button class="btn danger block mt-8" data-act="plan-delete" data-id="' + esc(draft.id) + '">删除这份计划</button>';
    }
    return html;
  }

  function confirmSheetHtml() {
    var s = state.sheet;
    return sheetHeader(s.title || '确认') +
      '<div class="card"><div class="break">' + esc(s.text || '') + '</div></div>' +
      '<div class="row" style="gap:8px"><button class="btn danger grow" data-act="confirm-run">' + esc(s.confirmLabel || '确认') + '</button><button class="btn grow" data-act="confirm-cancel">取消</button></div>';
  }

  // ------------------------------------------------------------ events
  function setReportType(type) {
    state.reportType = type;
    var rows = (state.reports && state.reports[type]) || [];
    state.reportDate = rows.length ? rows[0].date : todayStr();
    fetchReport(type, state.reportDate);
  }

  function moveReportDay(delta) {
    var d = new Date(state.reportDate + 'T00:00:00');
    if (isNaN(d.getTime())) d = new Date();
    d.setDate(d.getDate() + delta);
    var p = function (n) { return String(n).padStart(2, '0'); };
    fetchReport(state.reportType, d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()));
  }

  function onSearchInput(value) {
    state.inbox.q = value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () { loadInbox(true); }, 320);
  }

  function updateChipFade() {
    var wrap = document.querySelector('.chip-scroll-wrap');
    var el = document.getElementById('chip-scroll');
    var fade = document.getElementById('chip-fade');
    if (!wrap || !el || !fade) return;
    var canScroll = el.scrollWidth > el.clientWidth + 2;
    wrap.classList.toggle('has-more', canScroll);
    var atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
    fade.style.opacity = canScroll && !atEnd ? '1' : '0';
  }

  document.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!el) return;
    var act = el.dataset.act;
    if (act === 'sheet-backdrop' && e.target !== el) return;
    if (act === 'tab') { switchTab(el.dataset.tab); return; }
    if (act === 'sheet-backdrop' || act === 'close-sheet' || act === 'plan-discard' || act === 'confirm-cancel') { closeSheet(); return; }
    if (act === 'open-assistant') { openAssistant(); return; }
    if (act === 'agent-close') { closeAssistant(); return; }
    if (act === 'agent-history') {
      state.assistant.showHistory = !state.assistant.showHistory;
      state.assistant.delConfirm = '';
      state.assistant.clearConfirm = false;
      render();
      if (state.assistant.showHistory) loadAssistantMeta();
      return;
    }
    if (act === 'agent-new') { doAgentNew(); return; }
    if (act === 'agent-mode') { doAgentSetMode(el.dataset.mode); return; }
    if (act === 'agent-example') { doAgentSend(el.dataset.text || ''); return; }
    if (act === 'agent-send') { doAgentSend(); return; }
    if (act === 'agent-stop') { doAgentStop(); return; }
    if (act === 'agent-confirm') { doAgentConfirm(true); return; }
    if (act === 'agent-deny') { doAgentConfirm(false); return; }
    if (act === 'agent-retry') { doAgentSend(state.assistant.lastUserMessage || '', true); return; }
    if (act === 'agent-open-settings') { agentOpenSettings(); return; }
    if (act === 'agent-open-conv') { doAgentOpenConversation(el.dataset.id); return; }
    if (act === 'agent-del-conv') { doAgentDeleteConversation(el.dataset.id, false); return; }
    if (act === 'agent-del-confirm') { doAgentDeleteConversation(el.dataset.id, true); return; }
    if (act === 'agent-del-cancel') { state.assistant.delConfirm = ''; render(); return; }
    if (act === 'agent-clear-ask') { state.assistant.clearConfirm = true; state.assistant.delConfirm = ''; render(); return; }
    if (act === 'agent-clear-cancel') { state.assistant.clearConfirm = false; render(); return; }
    if (act === 'agent-clear-confirm') { doAgentClearConversations(true); return; }
    if (act === 'open-add') { openSheet({ type: 'add' }); return; }
    if (act === 'open-settings') { state.modelTest = null; openSheet({ type: 'settings' }); loadModel(); return; }
    if (act === 'refresh-today') { loadToday(); return; }
    if (act === 'gen-today') { generateDaily(); return; }
    if (act === 'copy-error') { copyText(sanitizeError(el.dataset.text)); return; }
    if (act === 'action') { doAction(el.dataset.key, el.dataset.op, el.dataset.days); return; }
    if (act === 'dismiss-confirm') { dismissWithConfirm(el.dataset.key, el.dataset.days); return; }
    if (act === 'open-item') { openItem(el.dataset.id); return; }
    if (act === 'inbox-source') { state.inbox.source = el.dataset.source || ''; state.inbox.want = false; loadInbox(true); return; }
    if (act === 'inbox-want') { state.inbox.want = true; state.inbox.source = ''; loadInbox(true); return; }
    if (act === 'search-clear') { state.inbox.q = ''; loadInbox(true); return; }
    if (act === 'load-more') { loadInbox(false); return; }
    if (act === 'report-type') { setReportType(el.dataset.type); return; }
    if (act === 'report-view') {
      var dateEl = document.getElementById('report-date');
      fetchReport(state.reportType, dateEl ? dateEl.value : state.reportDate);
      return;
    }
    if (act === 'report-prev') { moveReportDay(-1); return; }
    if (act === 'report-next') { moveReportDay(1); return; }
    if (act === 'report-pick') {
      var pick = document.getElementById('report-date');
      if (pick) {
        try { pick.showPicker(); } catch (err) { pick.focus(); }
      }
      return;
    }
    if (act === 'report-chip') { fetchReport(state.reportType, el.dataset.date); return; }
    if (act === 'report-gen' || act === 'gen-report-inline') { generateReport(); return; }
    if (act === 'add-save') { submitManualAdd(); return; }
    if (act === 'ask-submit') { askToday(); return; }
    if (act === 'collect-one') { collectSource(el.dataset.id); return; }
    if (act === 'collect-all') { collectSource(null); return; }
    if (act === 'import-open') { openImportWizard(); return; }
    if (act === 'import-source') {
      if (state.sheet && state.sheet.type === 'import') { state.sheet.source = el.dataset.source || 'deepseek'; state.sheet.step = 'guide'; state.sheet.error = ''; render(); }
      return;
    }
    if (act === 'import-to-input') {
      if (state.sheet && state.sheet.type === 'import') { state.sheet.step = 'input'; state.sheet.error = ''; render(); }
      return;
    }
    if (act === 'import-auto') { runImportAuto(el.dataset.source || 'deepseek'); return; }
    if (act === 'import-preview') { runImportPreview(); return; }
    if (act === 'import-commit') { runImportCommit(); return; }
    if (act === 'import-skip-dup') {
      if (state.sheet && state.sheet.type === 'import') {
        (state.sheet.items || []).forEach(function (it) { if (it.status === 'dup') it._selected = false; });
        render();
      }
      return;
    }
    if (act === 'import-toggle') {
      if (state.sheet && state.sheet.type === 'import') {
        var idx = Number(el.dataset.idx);
        var item = state.sheet.items && state.sheet.items[idx];
        if (item) { item._selected = !!el.checked; render(); }
      }
      return;
    }
    if (act === 'import-back') {
      if (state.sheet && state.sheet.type === 'import') {
        var prev = { source: 'source', guide: 'source', input: 'guide', preview: 'input', result: 'preview' };
        state.sheet.step = prev[state.sheet.step] || 'source';
        state.sheet.error = '';
        render();
      }
      return;
    }
    if (act === 'scroll-summary') {
      var summaryEl = document.getElementById('today-summary');
      if (summaryEl && typeof summaryEl.scrollIntoView === 'function') {
        summaryEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }
    if (act === 'open-sources') { openSheet({ type: 'sources' }); loadSources(); return; }
    if (act === 'source-save') { saveSourceRow(el.dataset.id); return; }
    if (act === 'source-delete') { deleteSourceAsk(el.dataset.id); return; }
    if (act === 'source-add-open') { state.sheet = { type: 'source-add' }; render(); return; }
    if (act === 'source-type') {
      var meta = sourceMetaOf(el.dataset.type);
      if (meta) { state.sheet = { type: 'source-add', typeInfo: meta }; render(); }
      return;
    }
    if (act === 'source-add-save') { saveNewSource(el.dataset.type); return; }
    if (act === 'source-add-back') { state.sheet = { type: 'source-add' }; render(); return; }
    if (act === 'summ-time-save') {
      var stEl = document.getElementById('summ-time');
      if (!stEl || !stEl.value) return;
      api('/sources/summary-time', { method: 'POST', body: { summaryTime: stEl.value } })
        .then(function () { toast('每日总结时间已保存'); return loadSources(); })
        .catch(function (err) { toast('保存失败：' + err.message, true); });
      return;
    }
    if (act === 'item-summarize') { summarizeItem(el.dataset.id, true); return; }
    if (act === 'item-edit') { openEditItem(el.dataset.id); return; }
    if (act === 'item-edit-save') { saveItemEdit(); return; }
    if (act === 'item-delete') { deleteItemAsk(el.dataset.id, el.dataset.title); return; }
    if (act === 'item-want') { toggleWant(el.dataset.id, el.dataset.want === '1'); return; }
    if (act === 'item-want-sheet') { toggleWant(el.dataset.id, el.dataset.want === '1'); return; }
    if (act === 'settings-save') { saveSettings(false); return; }
    if (act === 'settings-test') { saveSettings(true); return; }
    if (act === 'pin-shortcut') {
      if (window.DailyMindAndroid && typeof window.DailyMindAndroid.pinShortcut === 'function') {
        window.DailyMindAndroid.pinShortcut();
      } else {
        toast('当前安装的版本还没有这个入口，请更新每日大脑应用', true);
      }
      return;
    }
    if (act === 'topic-add-open') { openSheet({ type: 'topic-add' }); return; }
    if (act === 'topic-add-save') { submitTopicAdd(); return; }
    if (act === 'topic-add-candidate') { addTopicFromCandidate(Number(el.dataset.idx)); return; }
    if (act === 'candidate-toggle') { state.showAllCandidates = !state.showAllCandidates; render(); return; }
    if (act === 'todo-toggle') { state.showAllTodos = !state.showAllTodos; render(); return; }
    if (act === 'topic-plan') { generatePlanFromTopicId(el.dataset.id); return; }
    if (act === 'candidate-plan') { generatePlanFromCandidate(Number(el.dataset.idx)); return; }
    if (act === 'topic-done') { updateTopic(el.dataset.id, 'done'); return; }
    if (act === 'topic-want') { updateTopic(el.dataset.id, 'want'); return; }
    if (act === 'topic-delete') {
      var tid = el.dataset.id;
      confirmAction('删除主题', '删除这个想学的主题？已保存的学习计划不会被删除。', '删除', async function () {
        await api('/topic', { method: 'POST', body: { action: 'delete', id: tid } });
        toast('已删除');
        await loadAction();
      });
      return;
    }
    if (act === 'plan-view') {
      var plan = findPlan(el.dataset.id);
      if (plan) openSheet({ type: 'plan', view: true, draft: plan, related: [] });
      return;
    }
    if (act === 'plan-save-draft') { savePlanDraft(); return; }
    if (act === 'plan-done') { updatePlanStatus(el.dataset.id, 'done'); return; }
    if (act === 'plan-reopen') { updatePlanStatus(el.dataset.id, 'saved'); return; }
    if (act === 'plan-step') { updatePlanStep(el.dataset.id, Number(el.dataset.idx), el.dataset.done === '1'); return; }
    if (act === 'plan-delete') {
      var pid = el.dataset.id;
      confirmAction('删除学习计划', '删除这份学习计划？此操作不可撤销。', '删除', async function () {
        await api('/plan/delete', { method: 'POST', body: { id: pid } });
        toast('已删除');
        await loadAction();
      });
      return;
    }
    if (act === 'think-mode') { state.thinkMode = el.dataset.mode; render(); return; }
    if (act === 'think-submit') { submitThink(); return; }
    if (act === 'confirm-run') { runConfirm(); return; }
    if (act === 'refresh-action') { loadAction(); return; }
  });

  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t && t.matches && t.matches('input[data-import-file]')) {
      readImportFile(t.files && t.files[0]);
      return;
    }
    var id = e.target && e.target.id;
    if (id === 'report-date') {
      fetchReport(state.reportType, e.target.value);
    } else if (id === 'ask-question') {
      state.ask.question = e.target.value;
    }
  });

  document.addEventListener('input', function (e) {
    var id = e.target && e.target.id;
    if (id === 'inbox-search') onSearchInput(e.target.value);
    else if (id === 'think-text') state.thinkText = e.target.value;
    else if (id === 'ask-question') state.ask.question = e.target.value;
    else if (id === 'agent-input') state.assistant.input = e.target.value;
  });

  document.addEventListener('keydown', function (e) {
    if (!e || e.key !== 'Enter') return;
    var t = e.target;
    if (!t || t.id !== 'agent-input') return;
    if (e.isComposing || e.keyCode === 229) return; // 中文输入法正在选字，不发送
    if (e.shiftKey) return;
    e.preventDefault();
    doAgentSend();
  });

  var chipScrollEl = null;
  document.addEventListener('scroll', function (e) {
    var el = e.target;
    if (el && el.id === 'chip-scroll') updateChipFade();
  }, true);

  // ------------------------------------------------------------ lifecycle
  window.handleBack = function () {
    if (state.sheet) { closeSheet(); return true; }
    if (state.assistant.open) {
      if (state.assistant.showHistory) {
        state.assistant.showHistory = false;
        render();
        return true;
      }
      closeAssistant();
      return true;
    }
    var result = Logic.backAction ? Logic.backAction({ sheetOpen: !!state.sheet, tab: state.tab }) : 'exit';
    if (result === 'close-sheet') { closeSheet(); return true; }
    if (result === 'switch-today') { switchTab('today'); return true; }
    return false;
  };

  window.__dshSharePing = function () { consumeNativeShares(); };

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    consumeNativeShares();
    refreshCurrent();
  });

  function onViewRendered() {
    updateChipFade();
  }

  var origRender = null;
  function init() {
    render();
    onViewRendered();
    loadToday();
    consumeNativeShares();
  }

  // 每次 render 后更新渐隐提示
  var _realRender = render;
  render = function () {
    _realRender();
    updateChipFade();
  };

  init();
})();
