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
    link: '链接导入',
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
    clipboard: { watch: false, seen: [], ignored: [], pending: null, explain: false },
    linkSettings: { loaded: false, loading: false, saving: false, error: '', data: null },
    collectionCheck: {},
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
    prefs: null,
    privacy: null,
    dataStats: null,
    rollShown: {},
    titleShownKey: '',
    snapshots: [],
    categoriesData: null,
    prefsDraftPersonality: '',
    prefsAiOffConfirm: false,
    skipInputRestore: false,
    online: (typeof navigator === 'undefined' || navigator.onLine !== false),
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
      reqSeq: 0,
      pageMode: '',
      mainMode: 'qa',
      savedPages: {},
      savedMain: null,
      fabHidden: false
    },
    fabPos: null,
    fabSuppressClick: false,
    modelForm: null,
    modelLists: {},
    modelListLoading: false,
    modelListError: '',
    modelListSeq: 0,
    picker: null,
    showAllCandidates: false,
    showAllTodos: false,
    _renderedTab: '',
    _renderedSheetKey: ''
  };

  var inboxSeq = 0;
  var searchTimer = null;
  var toastTimer = null;
  var aiFabDrag = null;
  var AGENT_PILL_KEY = 'dm_agent_pill_behavior';
  var AGENT_FAB_KEY = 'dm_agent_fab_hidden';
  var AI_FAB_POS_KEY = 'dm_ai_fab_pos';
  var CLIPBOARD_SEEN_KEY = 'dm_clipboard_seen';
  var CLIPBOARD_IGNORED_KEY = 'dm_clipboard_ignored';
  var CLIPWATCH_EXPLAIN_KEY = 'dm_clipwatch_explained';
  var CLIPBOARD_HASH_CAP = 200;
  var SELF_BUILT_TYPES = ['dsh', 'dedao', 'deepseek', 'grok'];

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

  // AI 生成的文本按轻量 Markdown 显示（**加粗**、`代码`、标题、列表、换行）；失败回退纯转义
  function md(value) {
    try { return Logic.mdLite ? Logic.mdLite(value) : esc(value); } catch (e) { return esc(value); }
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
    if (/VPN|闪电猫/.test(t)) return '没读到：VPN 没连上，请手动连好再重试';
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

  function markCopied(el) {
    if (!el || !el.classList) return;
    var orig = el.getAttribute('data-orig-label');
    if (orig == null) {
      orig = el.textContent || '复制';
      el.setAttribute('data-orig-label', orig);
    }
    el.classList.remove('copied');
    void el.offsetWidth;
    el.classList.add('copied');
    el.textContent = '✓ 已复制';
    clearTimeout(el._copiedTimer);
    el._copiedTimer = setTimeout(function () {
      el.classList.remove('copied');
      el.textContent = orig;
    }, 1500);
  }

  function copyText(text, btn) {
    var s = String(text == null ? '' : text);
    function done() { toast('已复制'); markCopied(btn); }
    function fail() { toast('复制失败，请长按手动复制', true); }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(s).then(done, function () { fallbackCopy(s) ? done() : fail(); });
    } else if (fallbackCopy(s)) {
      done();
    } else {
      fail();
    }
  }

  // ------------------------------------------------------------ 数字滚动 / 标题逐字
  function prefersReducedMotion() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
  }

  function rollHtml(value, key) {
    var s = String(value == null ? '' : value);
    return '<span class="num-roll" data-roll="' + esc(s) + '" data-roll-key="' + esc(key) + '">' + esc(s) + '</span>';
  }

  function buildRollNumber(el) {
    var target = String(el.getAttribute('data-roll') || '');
    var key = el.getAttribute('data-roll-key') || target;
    var prev = state.rollShown && state.rollShown[key] != null ? state.rollShown[key] : '';
    el.textContent = '';
    if (!/^\d+$/.test(target) || prefersReducedMotion() || !Logic.rollDigits) {
      el.textContent = target;
      state.rollShown[key] = target;
      return;
    }
    var frames = Logic.rollDigits(prev, target);
    if (!frames) { el.textContent = target; state.rollShown[key] = target; return; }
    var cols = [];
    for (var i = 0; i < frames.to.length; i++) {
      var col = document.createElement('span');
      col.className = 'num-digit';
      var strip = document.createElement('span');
      strip.className = 'num-strip';
      for (var d = 0; d < 10; d++) {
        var cell = document.createElement('span');
        cell.className = 'num-cell';
        cell.textContent = String(d);
        strip.appendChild(cell);
      }
      var fromDigit = Number(frames.from[i]) || 0;
      strip.style.transform = 'translateY(-' + fromDigit + 'em)';
      col.appendChild(strip);
      el.appendChild(col);
      cols.push(strip);
    }
    state.rollShown[key] = target;
    if (!frames.changed) {
      for (var j = 0; j < cols.length; j++) cols[j].style.transform = 'translateY(-' + (Number(frames.to[j]) || 0) + 'em)';
      return;
    }
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        for (var k = 0; k < cols.length; k++) {
          cols[k].style.transition = 'transform 0.62s cubic-bezier(0.22, 1, 0.36, 1) ' + (k * 0.045) + 's';
          cols[k].style.transform = 'translateY(-' + (Number(frames.to[k]) || 0) + 'em)';
        }
      });
    });
  }

  function animateRollNumbers(root) {
    var els = (root || document).querySelectorAll('[data-roll]');
    for (var i = 0; i < els.length; i++) buildRollNumber(els[i]);
  }

  function applyTitleReveal() {
    var el = document.querySelector('#today-summary .card-title');
    if (!el) return;
    var t = state.today;
    var daily = t && t.daily;
    var key = 'today-summary:' + (daily ? String(daily.generatedAt || '') : 'none') + '|' + String((t && t.date) || '');
    if (state.titleShownKey === key) return;
    state.titleShownKey = key;
    var text = el.textContent || '';
    if (!text || prefersReducedMotion()) return;
    el.textContent = '';
    el.classList.add('title-reveal');
    var frag = document.createDocumentFragment();
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      var span = document.createElement('span');
      span.className = 'title-char';
      span.style.animationDelay = (i * 0.045) + 's';
      span.textContent = ch === ' ' ? '\u00a0' : ch;
      frag.appendChild(span);
    }
    el.appendChild(frag);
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
    if (kind === 'offline') return '现在没网：AI 功能要联网才能用；本地记录、编辑和查看照常。';
    if (kind === 'ai-disabled') return (err && err.message) || 'AI 助手已关闭；本地功能照常可用。';
    if (kind === 'consent-required') return (err && err.message) || '使用 AI 前，请先确认记录内容会发给模型服务。';
    if (kind === 'network') return '现在没网，或连不上模型服务；请检查网络或接口地址后再试。';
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
    var btn = '';
    if (kind === 'model-missing') btn = ' <button class="btn-link" data-act="open-settings">去设置</button>';
    else if (kind === 'consent-required' || kind === 'ai-disabled') btn = ' <button class="btn-link" data-act="open-prefs">去设置</button>';
    var copyBtn = ' <button class="btn-link" data-act="copy-error" data-text="' + esc(primary) + '">复制</button>';
    return '<div class="notice warn"><div class="grow">' + esc(primary) + btn + copyBtn + '</div></div>' + (extra || '');
  }

  // ------------------------------------------------------- 离线 / AI 可用性 / 个人化
  function aiName() {
    var p = state.prefs && state.prefs.personalization;
    return (p && p.aiName) || 'AI 助手';
  }

  function themeOf() {
    var p = state.prefs && state.prefs.personalization;
    return (p && p.theme) || 'system';
  }

  function effectiveTheme() {
    var t = themeOf();
    if (t === 'dark' || t === 'light') return t;
    try {
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
    } catch (e) { /* ignore */ }
    return 'light';
  }

  function applyTheme() {
    try {
      document.documentElement.setAttribute('data-theme', effectiveTheme());
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', effectiveTheme() === 'dark' ? '#11151f' : '#f7f5f0');
    } catch (e) { /* ignore */ }
  }

  function homeLayout() {
    var valid = ['progress', 'summary', 'ask', 'review'];
    var p = state.prefs && state.prefs.personalization;
    var order = (p && Array.isArray(p.homeCards) && p.homeCards.length) ? p.homeCards.slice() : valid.slice();
    var hidden = (p && Array.isArray(p.homeHidden)) ? p.homeHidden : [];
    var out = [];
    for (var i = 0; i < order.length; i++) {
      var key = order[i];
      if (valid.indexOf(key) === -1) continue;
      if (key !== 'progress' && hidden.indexOf(key) !== -1) continue;
      if (out.indexOf(key) === -1) out.push(key);
    }
    if (out.indexOf('progress') === -1) out.unshift('progress');
    return out;
  }

  // 联网 AI 功能是否可用：没网 / AI 关闭 / 还没确认数据使用 / 没配模型，分别说清楚。
  function aiBlock() {
    if (state.online === false) {
      return { kind: 'offline', message: '现在没网：AI 总结、问今天和规划要联网才能用；记录、查看和编辑照常。' };
    }
    var pr = state.privacy && state.privacy.privacy;
    if (pr) {
      if (pr.aiEnabled === false) {
        return { kind: 'ai-disabled', message: 'AI 助手已关闭。你仍然可以记录、查看和编辑本地内容；可在「设置」里重新打开。' };
      }
      if (pr.aiConsent === false) {
        return { kind: 'consent-required', message: '使用 AI 前需要你先确认：今天的内容和你的问题会发给你配置的模型服务，不会上传整个数据库。点下面的按钮就能确认。' };
      }
    }
    if (state.model && !agentModelReady()) {
      return { kind: 'model-missing', message: '还没配置可用的模型，去设置里填写 API Key；本地记录、查看和编辑照常可用。' };
    }
    return null;
  }

  function offlineBannerHtml() {
    if (state.online !== false) return '';
    return '<div class="notice warn offline-banner"><div class="grow">现在没网：查看、编辑记录、行动和历史总结照常；AI 总结、问今天和规划要联网才能用。</div></div>';
  }

  function privacyBannerHtml() {
    var pr = state.privacy && state.privacy.privacy;
    if (!pr || pr.aiConsent !== false) return '';
    return '<div class="notice info privacy-banner"><div class="grow">还没确认 AI 数据使用：记录内容会发给你配置的模型服务。 <button class="btn-link" data-act="open-prefs">去确认</button></div></div>';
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

  async function loadPreferences() {
    try { state.prefs = await api('/personalization'); } catch (e) { /* 保留旧值 */ }
    try { state.privacy = await api('/privacy'); } catch (e) { /* 保留旧值 */ }
    try { state.categoriesData = await api('/categories'); } catch (e) { /* 保留旧值 */ }
    applyTheme();
    render();
  }

  async function loadDataStats() {
    try { state.dataStats = await api('/data/stats'); } catch (e) { /* 保留旧值 */ }
    render();
  }

  async function loadSnapshots() {
    try {
      var res = await api('/backup/snapshots');
      state.snapshots = res.snapshots || [];
    } catch (e) { /* 保留旧值 */ }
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
    renderAssistant();
  }

  function openAssistant() {
    var a = state.assistant;
    if (a.pageMode) agentEnterMain();
    a.open = true;
    a.showHistory = false;
    a.delConfirm = '';
    a.clearConfirm = false;
    a.stick = true;
    renderAssistant();
    loadAssistantMeta();
  }

  function closeAssistant() {
    state.assistant.open = false;
    state.assistant.showHistory = false;
    state.assistant.delConfirm = '';
    state.assistant.clearConfirm = false;
    renderAssistant();
  }

  // 全局悬浮「AI 助手」入口（可展开 / 收起，记住选择）
  function aiFabHtml() {
    var a = state.assistant;
    if (a.fabHidden) {
      return '<button class="ai-fab-mini" data-act="ai-fab-show" aria-label="展开 AI 助手入口" title="展开 AI 助手入口"><span class="ai-fab-orb">✦</span></button>';
    }
    return '<div class="ai-fab-pill">' +
      '<button class="ai-fab-main" data-act="open-assistant" aria-label="打开 AI 助手" title="打开 AI 助手"><span class="ai-fab-orb">✦</span><span class="ai-fab-label">AI 助手</span></button>' +
      '<button class="ai-fab-dismiss" data-act="ai-fab-hide" aria-label="收起 AI 助手入口" title="收起">×</button>' +
      '</div>';
  }

  function agentOpenSettings() {
    state.modelTest = null;
    resetModelFormUi();
    openSheet({ type: 'settings' });
    loadModel();
  }

  // 模式胶囊的点击行为（localStorage，默认“在当前页直接切换”）
  function agentPillBehavior() {
    var raw = '';
    try { raw = localStorage.getItem(AGENT_PILL_KEY) || ''; } catch (e) { raw = ''; }
    if (Logic.parseAgentPillBehavior) return Logic.parseAgentPillBehavior(raw);
    return raw === 'page' ? 'page' : 'inline';
  }

  function setAgentPillBehavior(value) {
    var v = Logic.parseAgentPillBehavior ? Logic.parseAgentPillBehavior(value) : (value === 'page' ? 'page' : 'inline');
    try { localStorage.setItem(AGENT_PILL_KEY, v); } catch (e) { /* ignore */ }
    if (v === 'inline' && state.assistant.pageMode) agentEnterMain();
    render();
    toast(v === 'page' ? '点模式胶囊会进入该模式的独立页面' : '点模式胶囊会在当前页直接切换');
  }

  var AGENT_PAGE_FIELDS = ['conversationId', 'pending', 'error', 'errorKind', 'lastUserMessage', 'input'];

  function agentSnapshot() {
    var a = state.assistant;
    var snap = { messages: (a.messages || []).slice() };
    for (var i = 0; i < AGENT_PAGE_FIELDS.length; i++) snap[AGENT_PAGE_FIELDS[i]] = a[AGENT_PAGE_FIELDS[i]];
    return snap;
  }

  function agentRestoreSnapshot(snap) {
    var a = state.assistant;
    if (!snap) {
      a.conversationId = ''; a.messages = []; a.pending = null;
      a.error = ''; a.errorKind = ''; a.lastUserMessage = ''; a.input = '';
      return;
    }
    a.messages = Array.isArray(snap.messages) ? snap.messages.slice() : [];
    for (var i = 0; i < AGENT_PAGE_FIELDS.length; i++) {
      var k = AGENT_PAGE_FIELDS[i];
      if (k === 'pending') a.pending = snap.pending || null;
      else a[k] = snap[k] == null ? '' : snap[k];
    }
  }

  // 返回“AI 助手”主页面（从某个模式的独立页面回来时恢复主页面自己的对话状态）。
  function agentEnterMain() {
    var a = state.assistant;
    if (!a.pageMode) return;
    a.savedPages[a.pageMode] = agentSnapshot();
    agentRestoreSnapshot(a.savedMain);
    a.pageMode = '';
    a.mode = a.mainMode || 'qa';
    a.showHistory = false;
    a.loading = false; a.sending = false; a.cancelRequested = false;
    a.reqSeq = (a.reqSeq || 0) + 1;
    a.stick = true;
    a.delConfirm = ''; a.clearConfirm = false;
  }

  // 进入某个模式的独立全屏页；每个模式各自保留自己的对话状态。
  function agentEnterPage(mode) {
    var a = state.assistant;
    if (!mode || a.pageMode === mode) return;
    if (!a.pageMode) {
      a.savedMain = agentSnapshot();
      a.mainMode = a.mode || 'qa';
    } else {
      a.savedPages[a.pageMode] = agentSnapshot();
    }
    agentRestoreSnapshot(a.savedPages[mode] || null);
    a.pageMode = mode;
    a.mode = mode;
    a.showHistory = false;
    a.loading = false; a.sending = false; a.cancelRequested = false;
    a.reqSeq = (a.reqSeq || 0) + 1;
    a.stick = true;
    a.delConfirm = ''; a.clearConfirm = false;
  }

  // 助手页左上角返回：历史 → 对话；模式独立页 → AI 助手主页；主页 → 关闭助手。
  function agentHeaderBack() {
    var a = state.assistant;
    if (a.showHistory) {
      a.showHistory = false;
      a.delConfirm = ''; a.clearConfirm = false;
      a.stick = true;
      renderAssistant();
      return;
    }
    if (a.pageMode) {
      agentEnterMain();
      renderAssistant();
      return;
    }
    closeAssistant();
  }

  function agentPillSettingHtml() {
    var cur = agentPillBehavior();
    var opts = Logic.agentPillOptions ? Logic.agentPillOptions() : [
      { value: 'inline', label: '在当前页直接切换', desc: '' },
      { value: 'page', label: '跳转到独立页面', desc: '' }
    ];
    var html = '<div class="field">' +
      '<label>点模式胶囊时</label>' +
      '<div class="segmented two" role="group" aria-label="点模式胶囊时的行为">';
    opts.forEach(function (o) {
      var on = cur === o.value;
      html += '<button type="button" class="' + (on ? 'active' : '') + '" data-act="agent-pill-behavior" data-value="' + esc(o.value) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(o.label) + '</button>';
    });
    html += '</div><div class="hint">' +
      (cur === 'page'
        ? '每个模式有自己的独立页面，点胶囊会进入该模式的全屏页。'
        : '点胶囊会在当前对话里直接切换模式，不跳转。') +
      '此项立即生效，保存在这台手机上。</div></div>';
    return html;
  }

  function assistantHeaderHtml() {
    var a = state.assistant;
    var meta = agentMeta(a.mode);
    var titleHtml = '历史对话';
    if (!a.showHistory) {
      titleHtml = a.pageMode ? esc(meta.label) : (esc(aiName()) + ' · ' + esc(meta.label));
    }
    var subText = a.showHistory ? '只保存在这台手机上' : (a.pageMode ? '独立页面 · ' + meta.hint : meta.hint);
    return '<header class="assistant-head" id="assistant-head">' +
      '<button class="icon-btn" data-act="agent-back" aria-label="' + (a.pageMode ? '返回 AI 助手' : '关闭 AI 助手') + '">←</button>' +
      '<div class="grow"><h2>' + titleHtml + '</h2>' +
      '<p class="tiny muted">' + esc(subText) + '</p></div>' +
      (a.messages.length && !a.showHistory ? '<button class="btn small ghost" data-act="agent-new">＋ 新对话</button>' : '') +
      '<button class="btn small ghost" data-act="agent-history">' + (a.showHistory ? '返回' : '历史') + '</button>' +
      '</header>';
  }

  function assistantHtml() {
    var a = state.assistant;
    var html = '<div class="assistant-panel">';
    html += assistantHeaderHtml();
    if (a.showHistory) {
      html += assistantHistoryHtml();
    } else {
      html += assistantPillBarHtml();
      html += '<div class="assistant-body">' + assistantBodyHtml() + '</div>';
      html += assistantComposerHtml();
    }
    html += '</div>';
    return html;
  }

  function assistantBodyHtml() {
    var a = state.assistant;
    var html = '';
    var block = aiBlock();
    if (block && block.kind !== 'model-missing') {
      var settingsBtn = '';
      if (block.kind === 'consent-required') {
        settingsBtn = '<button class="btn primary block" data-act="prefs-consent">同意并启用</button>' +
          '<button class="btn block mt-8" data-act="open-prefs">去设置看看</button>';
      } else if (block.kind === 'ai-disabled') {
        settingsBtn = '<button class="btn primary block" data-act="open-prefs">去设置</button>';
      }
      var title = block.kind === 'offline' ? '现在没网' : block.kind === 'ai-disabled' ? 'AI 助手已关闭' : '先确认一下 AI 数据使用';
      return '<div class="assistant-welcome">' +
        '<div class="assistant-orb" aria-hidden="true">✦</div>' +
        '<h3>' + esc(title) + '</h3>' +
        '<p class="muted">' + esc(block.message) + '</p>' + settingsBtn +
        '<p class="tiny muted mt-8">记录、查看和编辑本地内容不受影响。</p>' +
        '</div>';
    }
    if (!agentModelReady()) {
      return assistantNoModelHtml();
    }
    if (a.capability && a.capability.supported === false) {
      html += '<div class="notice warn"><div class="grow">当前模型只支持问答，不能帮你改待办、学习计划或操作 App。<button class="btn-link" data-act="agent-open-settings">去换模型</button></div></div>';
    }
    if (!a.messages.length) {
      html += assistantWelcomeHtml();
    } else {
      html += assistantMessagesHtml();
    }
    if (a.error) html += assistantErrorHtml();
    return html;
  }

  // 三个模式做成胶囊，固定在消息列表上方（不随对话滚动）；当前模式高亮。
  function assistantPillBarHtml() {
    var a = state.assistant;
    var modes = ['qa', 'operate', 'teach'];
    var html = '<div class="assistant-pillbar" id="assistant-pillbar">' +
      '<div class="agent-pills" role="tablist" aria-label="选择 AI 模式">';
    for (var i = 0; i < modes.length; i++) {
      var m = modes[i];
      var on = a.mode === m;
      var allowed = agentModeAllowed(m);
      html += '<button type="button" role="tab" aria-selected="' + (on ? 'true' : 'false') + '" class="agent-pill' + (on ? ' active' : '') + '" data-act="agent-mode" data-mode="' + m + '"' +
        (allowed ? '' : ' disabled aria-disabled="true" title="当前模型只支持问答"') + '>' + esc(agentMeta(m).label) + '</button>';
    }
    html += '</div>' +
      '<button type="button" class="agent-pill-settings" data-act="open-prefs" aria-label="AI 助手设置" title="AI 助手设置">助手设置</button>' +
      '</div>';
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
    var hello = Logic.agentWelcomeText
      ? Logic.agentWelcomeText(aiName())
      : '你好，我是你的' + aiName() + '，可以帮你导入记录、整理内容、管理待办，不会操作直接问我。';
    var html = '<div class="assistant-welcome">' +
      '<p class="agent-hello">' + esc(hello) + '</p>' +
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
      if (m.content) html += '<div class="agent-bubble">' + md(m.content) + '</div>';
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

  function setAiFabHidden(hidden) {
    state.assistant.fabHidden = !!hidden;
    try { localStorage.setItem(AGENT_FAB_KEY, hidden ? '1' : '0'); } catch (e) { /* ignore */ }
    renderAiFab();
  }

  // 悬浮球可拖动：位置存 localStorage（dm_ai_fab_pos），松手吸附最近左右边缘，避开安全区和底部 tabbar
  function saveAiFabPos() {
    try {
      if (state.fabPos) localStorage.setItem(AI_FAB_POS_KEY, JSON.stringify(state.fabPos));
      else localStorage.removeItem(AI_FAB_POS_KEY);
    } catch (e) { /* ignore */ }
  }

  function loadAiFabPos() {
    try {
      var raw = localStorage.getItem(AI_FAB_POS_KEY) || '';
      state.fabPos = Logic.parseAiFabPos ? Logic.parseAiFabPos(raw) : null;
    } catch (e) { state.fabPos = null; }
  }

  function safeAreaInsets() {
    var probe = document.getElementById('dm-safe-probe');
    if (!probe) {
      probe = document.createElement('div');
      probe.id = 'dm-safe-probe';
      probe.setAttribute('aria-hidden', 'true');
      probe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);';
      document.body.appendChild(probe);
    }
    var cs = window.getComputedStyle ? window.getComputedStyle(probe) : null;
    var num = function (v) { var n = parseFloat(v); return isNaN(n) ? 0 : n; };
    return cs
      ? { top: num(cs.paddingTop), right: num(cs.paddingRight), bottom: num(cs.paddingBottom), left: num(cs.paddingLeft) }
      : { top: 0, right: 0, bottom: 0, left: 0 };
  }

  function aiFabBounds() {
    var vw = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 360;
    var vh = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 640;
    var insets = safeAreaInsets();
    var root = document.getElementById('ai-fab-root');
    var rect = root && root.getBoundingClientRect ? root.getBoundingClientRect() : null;
    var w = rect && rect.width > 0 ? rect.width : 48;
    var h = rect && rect.height > 0 ? rect.height : 48;
    var tabbar = document.querySelector('.tabbar');
    var tabbarTop = tabbar && tabbar.getBoundingClientRect ? tabbar.getBoundingClientRect().top : 0;
    if (Logic.fabBounds) return Logic.fabBounds(vw, vh, w, h, insets, tabbarTop);
    return { minX: 8, maxX: Math.max(8, vw - w - 8), minY: 8, maxY: Math.max(8, (tabbarTop || vh - 64) - h - 8) };
  }

  function applyAiFabPosition(persist) {
    var root = document.getElementById('ai-fab-root');
    if (!root || !state.fabPos || root.style.display === 'none') return;
    var b = aiFabBounds();
    var pos = state.fabPos;
    var side = pos.side === 'left' ? 'left' : 'right';
    var x = side === 'left' ? b.minX : b.maxX;
    var clamped = Logic.clampFabPos ? Logic.clampFabPos(x, pos.y, b) : { x: x, y: pos.y };
    root.style.left = clamped.x + 'px';
    root.style.top = clamped.y + 'px';
    root.style.right = 'auto';
    root.style.bottom = 'auto';
    var changed = (pos.x !== clamped.x || pos.y !== clamped.y || pos.side !== side);
    state.fabPos = { x: clamped.x, y: clamped.y, side: side };
    if (persist && changed) saveAiFabPos();
  }

  function onAiFabPointerDown(e) {
    state.fabSuppressClick = false;
    if (aiFabDrag) return;
    if (e.button !== undefined && e.button !== 0) return;
    var root = document.getElementById('ai-fab-root');
    if (!root || root.style.display === 'none') return;
    var rect = root.getBoundingClientRect();
    if (!rect || !rect.width) return;
    aiFabDrag = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startLeft: rect.left,
      startTop: rect.top,
      width: rect.width,
      height: rect.height,
      lastX: rect.left,
      lastY: rect.top,
      moved: false
    };
    window.addEventListener('pointermove', onAiFabPointerMove);
    window.addEventListener('pointerup', onAiFabPointerEnd);
    window.addEventListener('pointercancel', onAiFabPointerEnd);
    window.addEventListener('blur', onAiFabPointerEnd);
  }

  function onAiFabPointerMove(e) {
    if (!aiFabDrag) return;
    if (aiFabDrag.pointerId != null && e.pointerId != null && e.pointerId !== aiFabDrag.pointerId) return;
    var dx = e.clientX - aiFabDrag.startX;
    var dy = e.clientY - aiFabDrag.startY;
    if (!aiFabDrag.moved) {
      if (dx * dx + dy * dy <= 36) return; // 位移不超过约 6px：仍当作普通点击
      aiFabDrag.moved = true;
      var r = document.getElementById('ai-fab-root');
      if (r) r.classList.add('dragging');
    }
    var root = document.getElementById('ai-fab-root');
    if (!root) return;
    var b = aiFabBounds();
    var rawX = aiFabDrag.startLeft + dx;
    var rawY = aiFabDrag.startTop + dy;
    var p = Logic.clampFabPos ? Logic.clampFabPos(rawX, rawY, b) : { x: rawX, y: rawY };
    aiFabDrag.lastX = p.x;
    aiFabDrag.lastY = p.y;
    root.style.left = p.x + 'px';
    root.style.top = p.y + 'px';
    root.style.right = 'auto';
    root.style.bottom = 'auto';
    if (e.cancelable) { try { e.preventDefault(); } catch (err) { /* ignore */ } }
  }

  function onAiFabPointerEnd(e) {
    if (!aiFabDrag) return;
    if (e && e.pointerId != null && aiFabDrag.pointerId != null && e.pointerId !== aiFabDrag.pointerId) return;
    var drag = aiFabDrag;
    aiFabDrag = null;
    window.removeEventListener('pointermove', onAiFabPointerMove);
    window.removeEventListener('pointerup', onAiFabPointerEnd);
    window.removeEventListener('pointercancel', onAiFabPointerEnd);
    window.removeEventListener('blur', onAiFabPointerEnd);
    var root = document.getElementById('ai-fab-root');
    if (root) root.classList.remove('dragging');
    if (!drag.moved) return; // 没拖动：交给 click 正常处理（打开助手/收起/展开）
    // 拖动过：吞掉随后那次 click，避免松手时误触打开助手或收起
    state.fabSuppressClick = true;
    setTimeout(function () { state.fabSuppressClick = false; }, 400);
    if (!root) return;
    var b = aiFabBounds();
    var vw = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 360;
    var snapped = Logic.snapFabPos
      ? Logic.snapFabPos(drag.lastX, drag.lastY, drag.width || 48, b, vw)
      : { x: drag.lastX, y: drag.lastY, side: 'right' };
    state.fabPos = snapped;
    root.style.left = snapped.x + 'px';
    root.style.top = snapped.y + 'px';
    root.style.right = 'auto';
    root.style.bottom = 'auto';
    saveAiFabPos();
  }

  function initAiFabDrag() {
    var root = document.getElementById('ai-fab-root');
    if (!root) return;
    root.addEventListener('pointerdown', onAiFabPointerDown);
    window.addEventListener('resize', function () { if (state.fabPos) applyAiFabPosition(true); });
    window.addEventListener('orientationchange', function () { if (state.fabPos) applyAiFabPosition(true); });
  }

  function assistantComposerVisible() {
    var a = state.assistant;
    if (a.showHistory) return false;
    return !!(agentModelReady() && !aiBlock());
  }

  function assistantSendButtonHtml() {
    var a = state.assistant;
    return a.loading && !a.pending
      ? '<button class="agent-send stop" data-act="agent-stop" aria-label="停止">■</button>'
      : '<button class="agent-send" data-act="agent-send" aria-label="发送"' + (a.pending ? ' disabled' : '') + '>↑</button>';
  }

  function assistantComposerHtml() {
    var a = state.assistant;
    if (!assistantComposerVisible()) return '';
    var placeholder = a.pending ? '请先确认或取消上面的操作' : '问点什么，或说说想做什么…';
    return '<div class="assistant-composer">' +
      '<textarea id="agent-input" rows="1" maxlength="4000" placeholder="' + esc(placeholder) + '"' + (a.pending ? ' disabled' : '') + '>' + esc(a.input || '') + '</textarea>' +
      '<span id="agent-send-slot">' + assistantSendButtonHtml() + '</span></div>' +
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
      if (page === 'settings') { render(); state.modelTest = null; resetModelFormUi(); openSheet({ type: 'settings' }); loadModel(); return; }
      if (page === 'sources') { render(); openCollectionPanel(); return; }
      if (page === 'import') { render(); openImportWizard(); return; }
      if (page === 'learning' || page === 'action') { switchTab('action'); return; }
      if (page === 'today' || page === 'inbox' || page === 'reports') { switchTab(page); return; }
      render();
    }
  }

  // 工具调用真的改了数据（2 级操作成功）且没有跳转动作时，刷新当前主页数据；
  // 刷新走整页 render，但 render 里用增量 renderAssistant 保留 AI 面板和滚动位置。
  function agentRunsChangedData(runs) {
    var hasUiAction = false;
    var changed = false;
    (runs || []).forEach(function (r) {
      if (!r) return;
      if (r.uiAction) hasUiAction = true;
      if (Number(r.level) >= 2 && r.status === 'ok') changed = true;
    });
    return changed && !hasUiAction;
  }

  async function doAgentSend(text, isRetry) {
    var a = state.assistant;
    var content = String(text == null ? a.input : text) || '';
    content = content.trim();
    if (!content || a.loading || a.sending) return;
    if (a.pending) { toast('请先确认或取消上面的操作'); return; }
    if (content.length > 4000) { toast('内容太长了，请分成几次发', true); return; }
    var blocked = aiBlock();
    if (blocked) {
      a.error = blocked.message; a.errorKind = blocked.kind;
      renderAssistant();
      return;
    }
    if (!agentModelReady()) {
      a.error = '还没连接 AI 助手。'; a.errorKind = 'model-missing';
      renderAssistant();
      return;
    }
    if (!isRetry) a.messages.push({ role: 'user', content: content });
    a.lastUserMessage = content;
    var keepInputFocus = !!String(a.input || '').trim();
    a.input = '';
    var inputEl = document.getElementById('agent-input');
    if (inputEl) inputEl.value = '';
    a.loading = true; a.sending = true; a.error = ''; a.errorKind = '';
    a.stick = true; a.cancelRequested = false;
    var seq = (a.reqSeq || 0) + 1;
    a.reqSeq = seq;
    renderAssistant();
    if (keepInputFocus) {
      var inputAfter = document.getElementById('agent-input');
      if (inputAfter && !inputAfter.disabled) {
        try { inputAfter.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
      }
    }
    var payload = { message: content, mode: a.mode };
    if (a.conversationId) payload.conversationId = a.conversationId;
    var ctx = agentPageContext();
    if (ctx && ctx.page) payload.page = ctx.page;
    if (ctx && ctx.pageItemId) payload.pageItemId = ctx.pageItemId;
    try {
      var res = await api('/agent/chat', { method: 'POST', body: payload });
      if (seq !== a.reqSeq) return;
      a.loading = false; a.sending = false;
      if (a.cancelRequested) { a.cancelRequested = false; renderAssistant(); return; }
      if (res.conversationId) a.conversationId = res.conversationId;
      if (res.mode) a.mode = res.mode;
      if (res.ok) {
        var runs = res.toolRuns || [];
        if (res.reply || runs.length) a.messages.push({ role: 'assistant', content: res.reply || '', tools: runs });
        a.pending = res.pending || null;
        a.error = ''; a.errorKind = '';
        renderAssistant();
        applyAgentUiActions(runs);
        if (agentRunsChangedData(runs)) refreshCurrent();
      } else {
        if (res.toolRuns && res.toolRuns.length) a.messages.push({ role: 'assistant', content: '', tools: res.toolRuns });
        a.error = res.error || ''; a.errorKind = res.errorKind || '';
        if (res.errorKind === 'unsupported-tools' && a.capability) a.capability.supported = false;
        renderAssistant();
      }
    } catch (e) {
      if (seq !== a.reqSeq) return;
      a.loading = false; a.sending = false;
      if (a.cancelRequested) { a.cancelRequested = false; renderAssistant(); return; }
      a.error = e.message || ''; a.errorKind = e.kind || '';
      renderAssistant();
    }
  }

  async function doAgentConfirm(approve) {
    var a = state.assistant;
    if (!a.pending || a.loading) return;
    var pid = a.pending.id;
    a.loading = true; a.error = ''; a.errorKind = ''; a.stick = true;
    renderAssistant();
    try {
      var res = await api('/agent/confirm', { method: 'POST', body: { pendingId: pid, approve: !!approve } });
      a.loading = false;
      a.pending = null;
      if (res.conversationId) a.conversationId = res.conversationId;
      if (res.ok) {
        var runs = res.toolRuns || [];
        if (res.reply || runs.length) a.messages.push({ role: 'assistant', content: res.reply || '', tools: runs });
        if (res.pending) a.pending = res.pending;
        renderAssistant();
        applyAgentUiActions(runs);
        if (agentRunsChangedData(runs)) refreshCurrent();
      } else {
        a.error = res.error || ''; a.errorKind = res.errorKind || '';
        renderAssistant();
      }
    } catch (e) {
      a.loading = false; a.pending = null;
      a.error = e.message || ''; a.errorKind = e.kind || '';
      renderAssistant();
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
    renderAssistant();
  }

  function doAgentNew() {
    var a = state.assistant;
    if (a.loading) return;
    if (a.pending) { toast('请先确认或取消上面的操作'); return; }
    a.conversationId = ''; a.messages = []; a.pending = null;
    a.error = ''; a.errorKind = ''; a.input = '';
    a.mode = a.pageMode ? a.pageMode : 'qa';
    a.showHistory = false; a.lastUserMessage = ''; a.stick = true;
    renderAssistant();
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
    if (agentPillBehavior() === 'page') {
      // 跳转模式：进入该模式的独立全屏页（每个模式各自保留自己的对话）
      if (a.pageMode === mode) return;
      agentEnterPage(mode);
      renderAssistant();
      return;
    }
    // 默认：留在当前页直接切换模式，不跳转
    var wasPage = !!a.pageMode;
    if (wasPage) agentEnterMain();
    if (a.mode === mode) { if (wasPage) renderAssistant(); return; }
    a.mode = mode;
    renderAssistant();
  }

  async function doAgentOpenConversation(id) {
    var a = state.assistant;
    if (!id || a.loading) return;
    a.loading = true; a.showHistory = false; a.error = ''; a.errorKind = '';
    a.delConfirm = ''; a.clearConfirm = false; a.stick = true;
    renderAssistant();
    try {
      var res = await api('/agent/conversation?id=' + encodeURIComponent(id));
      var conv = (res && res.conversation) || {};
      var newMode = conv.mode || 'qa';
      if (!agentModeAllowed(newMode)) newMode = 'qa';
      if (a.pageMode && a.pageMode !== newMode) {
        // 独立页面模式下打开另一模式的对话：先保留当前这页，再切到对应模式的页
        a.savedPages[a.pageMode] = agentSnapshot();
        a.pageMode = newMode;
      }
      a.conversationId = conv.id || id;
      a.mode = newMode;
      a.messages = (conv.messages || []).map(function (m) { return { role: m.role, content: m.content || '' }; });
      a.pending = null;
    } catch (e) {
      a.error = e.message || '历史对话加载失败';
      a.errorKind = '';
    }
    a.loading = false;
    renderAssistant();
  }

  async function doAgentDeleteConversation(id, confirmed) {
    var a = state.assistant;
    if (!id || a.loading) return;
    if (!confirmed) { a.delConfirm = id; a.clearConfirm = false; renderAssistant(); return; }
    a.delConfirm = '';
    try {
      await api('/agent/conversation/delete', { method: 'POST', body: { id: id } });
      if (a.conversationId === id) {
        a.conversationId = ''; a.messages = []; a.pending = null;
        a.mode = a.pageMode ? a.pageMode : 'qa';
      }
      a.savedPages = a.savedPages || {};
      for (var pk in a.savedPages) {
        if (a.savedPages[pk] && a.savedPages[pk].conversationId === id) a.savedPages[pk] = null;
      }
      if (a.savedMain && a.savedMain.conversationId === id) a.savedMain = null;
      a.conversations = (a.conversations || []).filter(function (c) { return c.id !== id; });
      toast('已删除这段对话');
      renderAssistant();
      loadAssistantMeta();
    } catch (e) {
      toast(e.message || '删除失败', true);
    }
  }

  async function doAgentClearConversations(confirmed) {
    var a = state.assistant;
    if (!confirmed) { a.clearConfirm = true; a.delConfirm = ''; renderAssistant(); return; }
    a.clearConfirm = false;
    try {
      await api('/agent/conversation/delete', { method: 'POST', body: { all: true } });
      a.conversations = [];
      a.conversationId = ''; a.messages = []; a.pending = null;
      a.mode = a.pageMode ? a.pageMode : 'qa';
      a.savedPages = {}; a.savedMain = null;
      toast('已清空历史对话');
      renderAssistant();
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
    state.picker = null;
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
    state.picker = null;
    resetModelFormUi();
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
    var blocked = aiBlock();
    if (blocked) { toast(blocked.message, true); return; }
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
    var blocked = aiBlock();
    if (blocked) { toast(blocked.message, true); return; }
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
    var blocked = aiBlock();
    if (blocked) { toast(blocked.message, true); return; }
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
    var blocked = aiBlock();
    if (blocked) {
      state.ask.error = blocked.message;
      state.ask.errorKind = blocked.kind;
      state.ask.result = null;
      render();
      return;
    }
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

  // ------------------------------------------------------------ 采集面板 helpers
  function rowType(row, info) {
    var candidate = {
      type: (info && info.type) || (row && row.type) || '',
      source: (row && (row.source || row.id)) || '',
      id: (info && info.id) || (row && row.id) || ''
    };
    if (Logic.selfBuiltSourceTypeOf) return Logic.selfBuiltSourceTypeOf(candidate);
    return String(candidate.type || candidate.source || '').trim().toLowerCase();
  }

  function sourceIsUnavailable(row, info) {
    if (row && row.available === false) return true;
    if (info && info.available === false) return true;
    if (row && row.needSelfBuilt === true) return true;
    var cat = sourceMetaOf(rowType(row, info));
    if (cat && cat.available === false) return true;
    return false;
  }

  function selfBuiltMeta(type) {
    var key = String(type || '').trim().toLowerCase();
    var meta = Logic.selfBuiltCollectionMeta ? Logic.selfBuiltCollectionMeta(key) : null;
    if (meta) return meta;
    return { title: key || '自建来源', desc: '', needsVpn: key === 'grok' };
  }

  function tutorialMetaFor(type) {
    var cat = sourceMetaOf(type) || {};
    var fb = selfBuiltMeta(type);
    return { title: fb.title || cat.title, needsVpn: !!(cat.needsVpn || fb.needsVpn) };
  }

  function openCollectionPanel() {
    syncClipboardWatchFromNative();
    state.sheet = { type: 'sources' };
    render();
    loadSources();
    loadLinkSettings();
  }

  async function loadLinkSettings() {
    var ls = state.linkSettings;
    if (!ls || ls.loading) return;
    ls.loading = true;
    ls.error = '';
    render();
    try {
      var res = await api('/link/settings');
      if (res && res.ok === false) {
        ls.data = null;
        ls.error = res.error || '读取设置失败';
      } else {
        ls.data = res || null;
        ls.error = '';
      }
      ls.loaded = true;
    } catch (e) {
      ls.loaded = true;
      ls.data = null;
      ls.error = (e && e.status === 404) ? '' : ((e && e.message) || '');
    }
    ls.loading = false;
    render();
  }

  async function saveLinkSettings() {
    var ls = state.linkSettings;
    if (!ls || ls.saving) return;
    var onEl = document.getElementById('link-dedao-official');
    var pathEl = document.getElementById('link-dedao-path');
    var payload = {};
    if (onEl) payload.dedaoOfficial = !!onEl.checked;
    if (pathEl) payload.getnotePath = String(pathEl.value || '').trim();
    ls.saving = true;
    ls.error = '';
    render();
    try {
      var res = await api('/link/settings', { method: 'POST', body: payload });
      if (res && res.ok === false) {
        ls.error = res.error || '保存失败';
        toast('保存失败：' + ls.error, true);
        ls.saving = false;
        render();
        return;
      }
      ls.data = res || null;
      ls.loaded = true;
      ls.error = '';
      toast('设置已保存');
    } catch (e) {
      ls.error = (e && e.message) || '';
      toast('保存失败：' + ((e && e.message) || '请稍后再试'), true);
    }
    ls.saving = false;
    render();
  }

  async function checkSourceEnvironment(type) {
    var key = String(type || '').trim().toLowerCase();
    if (!key) return;
    var cur = state.collectionCheck[key];
    if (cur && cur.loading) return;
    state.collectionCheck[key] = { loading: true };
    render();
    try {
      var res = await api('/source/check', { method: 'POST', body: { type: key } });
      var normalized = Logic.normalizeSourceCheck
        ? Logic.normalizeSourceCheck(res)
        : { ok: !!(res && res.ok), available: !!(res && (res.ok || res.available)), missing: [], versionOk: true, message: (res && res.message) || '' };
      state.collectionCheck[key] = normalized;
      if (normalized.ok || normalized.available) {
        toast(selfBuiltMeta(key).title + ' 环境检测通过，可以使用了');
        await loadSources();
      } else {
        render();
      }
    } catch (e) {
      state.collectionCheck[key] = { ok: false, available: false, missing: [], versionOk: true, message: (e && e.message) || '检测失败' };
      toast('检测失败：' + ((e && e.message) || '请稍后再试'), true);
      render();
    }
  }

  function openTutorial(source) {
    var type = String(source || '').trim().toLowerCase();
    if (!type) return;
    var meta = tutorialMetaFor(type);
    state.sheet = { type: 'tutorial', id: type, source: type, loading: true, error: '', title: meta.title + ' · 自建采集教程', markdown: '' };
    render();
    loadTutorial(type);
  }

  async function loadTutorial(source) {
    var sheet = state.sheet;
    if (!sheet || sheet.type !== 'tutorial' || sheet.source !== source) return;
    try {
      var res = await api('/tutorial?source=' + encodeURIComponent(source));
      if (state.sheet !== sheet) return;
      sheet.loading = false;
      if (res && res.ok !== false && typeof res.markdown === 'string') {
        sheet.markdown = res.markdown;
        var tm = tutorialMetaFor(source);
        sheet.title = (tm.title || res.title || '自建来源') + ' · 自建采集教程';
        sheet.error = '';
      } else {
        sheet.markdown = '';
        sheet.error = (res && res.error) || '教程暂时打不开，稍后再试';
      }
    } catch (e) {
      if (state.sheet !== sheet) return;
      sheet.loading = false;
      sheet.markdown = '';
      sheet.error = (e && e.message) || '读取教程失败';
    }
    render();
  }

  // ------------------------------------------------------------ 剪贴板监听 helpers
  function loadClipboardPrefs() {
    var seen = [];
    var ignored = [];
    try { seen = JSON.parse(localStorage.getItem(CLIPBOARD_SEEN_KEY) || '[]'); } catch (e) { seen = []; }
    try { ignored = JSON.parse(localStorage.getItem(CLIPBOARD_IGNORED_KEY) || '[]'); } catch (e) { ignored = []; }
    state.clipboard.seen = Logic.clipboardHashList ? Logic.clipboardHashList(seen, CLIPBOARD_HASH_CAP) : [];
    state.clipboard.ignored = Logic.clipboardHashList ? Logic.clipboardHashList(ignored, CLIPBOARD_HASH_CAP) : [];
    syncClipboardWatchFromNative();
  }

  function saveClipboardPrefs() {
    try { localStorage.setItem(CLIPBOARD_SEEN_KEY, JSON.stringify(state.clipboard.seen || [])); } catch (e) { /* ignore */ }
    try { localStorage.setItem(CLIPBOARD_IGNORED_KEY, JSON.stringify(state.clipboard.ignored || [])); } catch (e) { /* ignore */ }
  }

  function syncClipboardWatchFromNative() {
    var bridge = window.DailyMindAndroid;
    var on = false;
    if (bridge && typeof bridge.getClipboardWatch === 'function') {
      try { on = !!bridge.getClipboardWatch(); } catch (e) { on = false; }
    }
    state.clipboard.watch = !!on;
    if (!state.clipboard.watch) state.clipboard.pending = null;
  }

  function setClipboardWatch(on) {
    var bridge = window.DailyMindAndroid;
    if (!bridge || typeof bridge.setClipboardWatch !== 'function') {
      toast('当前安装的版本还不支持剪贴板监听，请更新每日大脑应用', true);
      return false;
    }
    try {
      bridge.setClipboardWatch(!!on);
    } catch (e) {
      toast('设置剪贴板监听失败，请稍后再试', true);
      return false;
    }
    state.clipboard.watch = !!on;
    if (!on) {
      state.clipboard.pending = null;
      state.clipboard.explain = false;
    }
    return true;
  }

  function syncClipwatchToggleDom() {
    var el = document.getElementById('clipwatch-toggle');
    if (el) el.checked = !!state.clipboard.watch;
  }

  function clipboardOffer(url) {
    var cp = state.clipboard;
    if (!cp.watch) return;
    var offer = Logic.clipboardPrompt
      ? Logic.clipboardPrompt({ url: url, enabled: cp.watch, seen: cp.seen, ignored: cp.ignored, shortLimit: 42 })
      : null;
    if (!offer) return;
    cp.seen = Logic.rememberClipboardHash ? Logic.rememberClipboardHash(cp.seen, offer.hash, CLIPBOARD_HASH_CAP) : cp.seen;
    cp.pending = offer;
    saveClipboardPrefs();
    render();
  }

  function clipboardImportPending() {
    var p = state.clipboard.pending;
    if (!p || !p.url) return;
    state.clipboard.pending = null;
    openLinkImport(p.url);
    fetchLinkPreview();
  }

  function clipboardIgnorePending() {
    var p = state.clipboard.pending;
    if (!p) return;
    if (Logic.rememberClipboardHash) {
      state.clipboard.ignored = Logic.rememberClipboardHash(state.clipboard.ignored, p.hash, CLIPBOARD_HASH_CAP);
      state.clipboard.seen = Logic.rememberClipboardHash(state.clipboard.seen, p.hash, CLIPBOARD_HASH_CAP);
    }
    state.clipboard.pending = null;
    saveClipboardPrefs();
    render();
    toast('已忽略这个链接，之后不再提示');
  }

  function openLinkImport(url) {
    state.sheet = {
      type: 'import', step: 'link', source: '', text: '', zip: '', items: [], result: null, loading: false, error: '', fileName: '',
      link: Object.assign(newLinkState(), url ? { url: url } : {}), linkLoading: false, linkSaving: false,
      detectedSource: '', label: '', stats: null
    };
    render();
    loadLinkSettings();
  }

  function pasteClipboardToAdd() {
    function fill(text) {
      var fields = Logic.addFieldsFromClipboard ? Logic.addFieldsFromClipboard(text) : { text: String(text || '').trim(), url: '' };
      if (!fields.text && !fields.url) {
        toast('剪贴板是空的', true);
        return;
      }
      var textEl = document.getElementById('add-text');
      var urlEl = document.getElementById('add-url');
      if (textEl && fields.text) textEl.value = fields.text;
      if (urlEl && fields.url) urlEl.value = fields.url;
      toast(fields.url && !fields.text ? '已粘贴链接' : '已粘贴剪贴板内容');
    }
    var bridge = window.DailyMindAndroid;
    if (bridge && typeof bridge.getClipboardText === 'function') {
      var raw = '';
      try { raw = String(bridge.getClipboardText() || ''); } catch (e) { raw = ''; }
      fill(raw);
      return;
    }
    if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      navigator.clipboard.readText().then(function (text) { fill(text || ''); }, function () {
        toast('读不到剪贴板，请长按输入框手动粘贴', true);
      });
      return;
    }
    toast('当前安装的版本不支持读取剪贴板，请长按输入框手动粘贴', true);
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
    var blocked = aiBlock();
    if (blocked) { toast(blocked.message, true); return; }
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
    var blocked = aiBlock();
    if (blocked) {
      state.sheet = { type: 'plan', loading: false, draft: null, related: [], topic: spec, error: blocked.message, errorKind: blocked.kind };
      render();
      return;
    }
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
      state.modelForm = null;
      state.modelListLoading = false;
      state.modelListError = '';
      state.modelListSeq = (state.modelListSeq || 0) + 1; // 取消可能在路上的模型列表请求
      state.modelTest = withTest ? { loading: true } : null;
      state.skipInputRestore = true; // 保存后按新配置重新渲染（已保存的 Key 不再显示在输入框里）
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
  function renderAiFab() {
    var fabRoot = document.getElementById('ai-fab-root');
    if (!fabRoot) return;
    var showFab = !state.assistant.open;
    fabRoot.style.display = showFab ? '' : 'none';
    if (!showFab) return;
    fabRoot.innerHTML = aiFabHtml();
    if (state.fabPos) {
      applyAiFabPosition(false);
    } else {
      fabRoot.style.left = '';
      fabRoot.style.top = '';
      fabRoot.style.right = '';
      fabRoot.style.bottom = '';
    }
  }

  function assistantViewKey() {
    var a = state.assistant;
    return (a.open ? 'open' : 'closed') + '|' + (a.showHistory ? 'history' : 'chat') + '|' + (assistantComposerVisible() ? 'composer' : 'nocomposer');
  }

  // AI 面板增量重绘：只更新 #assistant-root（和悬浮入口），不重建主页面。
  // 聊天视图内保留输入框 DOM，避免丢焦点/收起键盘；滚动只在原本在底部或刚发送时跟随。
  function renderAssistant() {
    var agentRoot = document.getElementById('assistant-root');
    if (!agentRoot) return;
    var a = state.assistant;
    var prevOpen = !!state._renderedAgentOpen;
    var prevKey = state._renderedAgentKey || '';
    var nextKey = assistantViewKey();
    var oldBody = agentRoot.querySelector('.assistant-body');
    var oldScroll = oldBody ? oldBody.scrollTop : null;
    var atBottom = false;
    if (oldBody) {
      atBottom = Logic.assistantAtBottom
        ? Logic.assistantAtBottom({ scrollHeight: oldBody.scrollHeight, scrollTop: oldBody.scrollTop, clientHeight: oldBody.clientHeight })
        : (oldBody.scrollHeight - oldBody.scrollTop - oldBody.clientHeight) <= 48;
    }
    var active = document.activeElement;
    var hadInputFocus = !!(active && active.id === 'agent-input' && agentRoot.contains(active));
    var selStart = hadInputFocus && typeof active.selectionStart === 'number' ? active.selectionStart : null;
    var selEnd = hadInputFocus && typeof active.selectionEnd === 'number' ? active.selectionEnd : null;
    var canIncremental = !!(a.open && prevOpen && prevKey === nextKey && !a.showHistory && agentRoot.querySelector('.assistant-panel'));
    if (canIncremental) {
      var head = agentRoot.querySelector('#assistant-head');
      var pillbar = agentRoot.querySelector('#assistant-pillbar');
      var body = agentRoot.querySelector('.assistant-body');
      if (head && pillbar && body) {
        head.outerHTML = assistantHeaderHtml();
        pillbar.outerHTML = assistantPillBarHtml();
        body.innerHTML = assistantBodyHtml();
        if (assistantComposerVisible()) {
          var ta = agentRoot.querySelector('#agent-input');
          var slot = agentRoot.querySelector('#agent-send-slot');
          var placeholder = a.pending ? '请先确认或取消上面的操作' : '问点什么，或说说想做什么…';
          if (ta) {
            if (ta.value !== (a.input || '')) ta.value = a.input || '';
            if (ta.placeholder !== placeholder) ta.placeholder = placeholder;
            if (ta.disabled !== !!a.pending) ta.disabled = !!a.pending;
          }
          if (slot) slot.innerHTML = assistantSendButtonHtml();
        }
      } else {
        canIncremental = false;
      }
    }
    if (!canIncremental) {
      agentRoot.className = 'assistant-root' + (a.open ? ' open' : '');
      agentRoot.innerHTML = a.open ? assistantHtml() : '';
      if (a.open && !prevOpen) {
        var panelEl = agentRoot.querySelector('.assistant-panel');
        if (panelEl) panelEl.classList.add('panel-enter');
      }
    }
    state._renderedAgentOpen = !!a.open;
    state._renderedAgentKey = nextKey;
    if (a.open) {
      var newBody = agentRoot.querySelector('.assistant-body');
      if (newBody) {
        var target = Logic.assistantScrollTarget
          ? Logic.assistantScrollTarget({ stick: !!a.stick, showHistory: !!a.showHistory, atBottom: atBottom })
          : (a.stick ? 'bottom' : (a.showHistory ? 'top' : (atBottom ? 'bottom' : 'preserve')));
        if (target === 'bottom') {
          newBody.scrollTop = newBody.scrollHeight;
          a.stick = false;
        } else if (target === 'top') {
          newBody.scrollTop = 0;
          a.stick = false;
        } else if (oldScroll != null) {
          newBody.scrollTop = oldScroll;
        }
      }
      if (hadInputFocus) {
        var ta2 = agentRoot.querySelector('#agent-input');
        if (ta2) {
          var len = (ta2.value || '').length;
          try {
            if (document.activeElement !== ta2) ta2.focus({ preventScroll: true });
            if (selStart !== null) {
              var s = Math.max(0, Math.min(selStart, len));
              var e = Math.max(s, Math.min(selEnd === null ? s : selEnd, len));
              if (typeof ta2.setSelectionRange === 'function') ta2.setSelectionRange(s, e);
            }
          } catch (err) { /* ignore */ }
        }
      }
    }
    renderAiFab();
  }

  function render() {
    var view = document.getElementById('view');
    var sheetRoot = document.getElementById('sheet-root');
    if (!view || !sheetRoot) return;
    var snap = (state.skipInputRestore || !Logic.snapshotInputs) ? [] : Logic.snapshotInputs(document);
    state.skipInputRestore = false;
    var active = document.activeElement;
    var activeId = active && active.id ? active.id : '';
    var selStart = active && typeof active.selectionStart === 'number' ? active.selectionStart : null;
    var prevTab = state._renderedTab;
    var scrollY = window.scrollY;
    var prevSheetKey = state._renderedSheetKey;
    var oldSheet = document.querySelector('.sheet');
    var oldSheetScroll = oldSheet ? oldSheet.scrollTop : 0;
    var keepOpen = {};
    var keepEls = document.querySelectorAll('[data-keep]');
    for (var ki = 0; ki < keepEls.length; ki++) {
      var kkey = keepEls[ki].getAttribute('data-keep');
      if (kkey) keepOpen[kkey] = !!keepEls[ki].open;
    }

    var sub = document.getElementById('header-sub');
    if (sub) sub.textContent = headerSubtitle();
    var tabs = document.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].classList.toggle('active', tabs[i].dataset.tab === state.tab);
    }

    view.innerHTML = viewHtml();
    animateRollNumbers(view);
    applyTitleReveal();
    var sheetKey = state.sheet ? sheetKeyOf(state.sheet) : '';
    sheetRoot.innerHTML = state.sheet ? sheetHtml() : '';
    // 同一个弹层里的操作重绘时，不重播“滑上来”动画，否则屏幕会跳一下
    if (state.sheet && sheetKey && sheetKey === prevSheetKey) {
      var sameSheet = sheetRoot.querySelector('.sheet');
      if (sameSheet) sameSheet.classList.add('no-anim');
    }
    if (state.sheet && state.sheet.type === 'data' && state.sheet.view === 'clear') {
      var focusEl = document.getElementById(state.sheet.step === 'confirm2' ? 'bk-clear-cancel2' : 'bk-clear-cancel');
      if (focusEl) { try { focusEl.focus(); } catch (e) { /* ignore */ } }
    }
    var pickerRoot = document.getElementById('picker-root');
    if (pickerRoot) pickerRoot.innerHTML = state.picker ? pickerHtml() : '';
    state._renderedSheetKey = sheetKey;
    state._renderedTab = state.tab;

    // 回到前台或数据刷新时，保留还没保存的输入（记一条/主题/模型设置等）
    if (Logic.restoreInputs) Logic.restoreInputs(document, snap);
    syncModelSelectFromName();
    syncCustomSelects(document);
    // 重绘时保留「高级」等折叠区的展开状态（避免点自定义下拉后折叠区收起）
    var keepNow = document.querySelectorAll('[data-keep]');
    for (var kj = 0; kj < keepNow.length; kj++) {
      var kk2 = keepNow[kj].getAttribute('data-keep');
      if (kk2 && keepOpen[kk2]) keepNow[kj].open = true;
    }

    var newSheet = document.querySelector('.sheet');
    if (newSheet && sheetKey && sheetKey === prevSheetKey) newSheet.scrollTop = oldSheetScroll;
    renderAssistant();
    if (prevTab === state.tab) window.scrollTo(0, scrollY);
    else window.scrollTo(0, 0);

    if (activeId && activeId !== 'agent-input') {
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
      sheet.source || '',
      sheet.view || '',
      sheet.step || '',
      sheet.view ? 'view' : '',
      sheet.loading ? 'loading' : '',
      sheet.draft ? (sheet.draft.id || sheet.draft.topic || '') : '',
      sheet.error || '',
      sheet.markdown ? 'md' : '',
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
    var page = '';
    if (state.tab === 'today') page = todayHtml();
    else if (state.tab === 'inbox') page = inboxHtml();
    else if (state.tab === 'reports') page = reportsHtml();
    else if (state.tab === 'action') page = actionHtml();
    return offlineBannerHtml() + privacyBannerHtml() + page;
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
    var html = '';
    if (t.failedSources && t.failedSources.length) {
      html += '<div class="notice warn"><span>⚠️</span><div class="grow">来源导入失败：' + t.failedSources.map(function (s) {
        return '<b>' + esc(s.label || sourceLabel(s.source)) + '</b>' + (s.error ? '（' + esc(humanError(s.error)) + '）' : '');
      }).join('、') + '</div></div>';
    }
    if (state.todayError) html += '<div class="notice danger"><div class="grow">刷新失败：' + esc(state.todayError) + '</div></div>';
    var cards = {
      progress: todayProgressHtml(),
      summary: todaySummaryCardHtml(t),
      ask: askCardHtml(),
      review: todayReviewCardHtml(t)
    };
    var layout = homeLayout();
    for (var i = 0; i < layout.length; i++) {
      html += cards[layout[i]] || '';
    }
    return html;
  }

  function todaySummaryCardHtml(t) {
    var daily = t.daily;
    var html = '<div class="card hero" id="today-summary">';
    if (daily) {
      html += '<div class="card-head"><div><h3 class="card-title">今天的总结</h3><p class="card-sub">' + esc(fmtDateTime(daily.generatedAt)) + ' · ' + rollHtml(daily.itemCount || 0, 'summary-count') + ' 条记录</p></div><button class="btn-link" data-act="gen-today" ' + (state.generating ? 'disabled' : '') + '>' + (state.generating ? '生成中…' : '重新生成') + '</button></div>';
      if (daily.error) {
        html += modelNoticeHtml({ kind: daily.errorKind || '', message: daily.error }) + '<div class="muted tiny">模型失败时下面按来源列出原始记录。</div>';
      }
      html += '<p class="summary-text">' + md(daily.summary || '（暂无总结）') + '</p>';
      if (daily.highlights && daily.highlights.length) {
        html += '<ul class="highlight-list">' + daily.highlights.slice(0, 3).map(function (x) { return '<li>' + md(x) + '</li>'; }).join('') + '</ul>';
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
    return html;
  }

  function todayReviewCardHtml(t) {
    var html = '<div class="card"><div class="card-head"><div><h3 class="card-title">回顾</h3><p class="card-sub">最近 7 天里值得回看的，最多 3 条</p></div></div>';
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
    var infoById = {};
    ((state.sources && state.sources.sources) || []).forEach(function (s) {
      if (s && s.id) infoById[s.id] = s;
    });
    var statusRows = enabled.map(function (s) {
      var info = infoById[s.source || s.id] || null;
      var unavailable = sourceIsUnavailable(s, info);
      return {
        source: s.source || s.id || '',
        type: rowType(s, info),
        ok: s.ok,
        pending: s.pending,
        unavailable: unavailable,
        available: !unavailable
      };
    });
    var failedToday = enabled.filter(function (s) { return s.ok === false; });
    var pendingToday = enabled.filter(function (s) { return s.pending === true; });
    var doneToday = enabled.filter(function (s) { return s.ok === true; });

    var parts = ['今天已导入 ' + rollHtml(todayCount, 'today-count') + ' 条记录'];
    if (Logic.collectionStatusText) {
      var statusText = Logic.collectionStatusText({ standalone: isStandalone(), enabled: statusRows });
      if (statusText) parts.push(statusText);
    } else if (enabled.length) {
      if (failedToday.length) parts.push(failedToday.length + ' 个来源失败');
      else if (pendingToday.length) parts.push(pendingToday.length + ' 个来源还没读');
      else if (doneToday.length === enabled.length) parts.push('来源都齐了');
    }
    var subtitle = parts.join(' · ');

    var html = '<div class="card" id="today-progress"><div class="card-head"><div><h3 class="card-title">今天进度</h3><p class="card-sub">' + subtitle + '</p></div>' +
      '<button class="btn small" data-act="open-sources">采集</button></div>';
    if (!rows.length) {
      html += '<p class="muted small mb-0">还没有导入来源。点「采集」添加，再用下面的「导入聊天记录」导进来。</p>';
    } else {
      html += '<div class="source-list">' + rows.map(function (s) {
        var name = s.name || s.label || s.id || s.source || '';
        var sid = s.source || s.id || '';
        var info = infoById[sid] || null;
        var unavailable = sourceIsUnavailable(s, info);
        var badges = '';
        var failed = false;
        if (s.enabled === false) badges += ' <span class="badge warn">已停用</span>';
        else if (unavailable) badges += ' <span class="badge warn">需自建</span>';
        else if (s.ok === false) { badges += ' <span class="badge danger">失败</span>'; failed = true; }
        else if (s.pending === true) badges += ' <span class="badge warn">还没读</span>';
        else if (s.ok === true) badges += ' <span class="badge good">已齐</span>';
        else if (s.lastOk === true) badges += ' <span class="badge good">已齐</span>';
        else if (s.lastOk === false) { badges += ' <span class="badge danger">失败</span>'; failed = true; }
        else badges += ' <span class="badge">未导入</span>';

        var detail = '';
        if (unavailable) detail = '自建采集还没配置好，点「采集」看教程';
        else if (s.ok === false) detail = esc(humanError(s.error) || '导入失败');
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
        if (s.nextRunAt && !unavailable) detail += ' · 下次 ' + fmtDateTime(s.nextRunAt);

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
      html += '<div class="ask-answer"><div class="q">' + esc(a.result.question || '') + '</div><div class="a">' + md(a.result.answer || '') + '</div></div>';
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
      (e.summary ? '<div class="small muted mt-4">' + md(e.summary) + '</div>' : '') + '</div>' +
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
          return '<button class="origin-chip" data-act="open-item" data-id="' + esc(o.id) + '">' + esc(sourceLabel(o.source)) + ' · ' + esc((linkTitleText(o.title, o.url || '', (o.meta && o.meta.site) || '', '') || '').slice(0, 14)) + '</button>';
        }).join('');
        return '<div class="section-item"><div class="t">' + md(item.title || '') + '</div>' +
          (item.summary ? '<div class="s">' + md(item.summary) + '</div>' : '') +
          (item.action ? '<div class="s">下一步：' + md(item.action) + '</div>' : '') +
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
    var cardTitle = item.title || '未命名记录';
    if ((item.url || item.kind === 'link') && Logic.linkDisplayTitle) {
      cardTitle = linkTitleText(item.title, item.url || '', meta.site || '', '未命名记录');
    }
    var snippet = item.kind === 'conversation' && Logic.conversationSnippet
      ? Logic.conversationSnippet(item)
      : String(item.text || '').replace(/\s+/g, ' ').slice(0, 180);
    var kind = item.kind === 'conversation' ? '<span class="badge accent">对话' + (meta.messageCount ? ' · ' + meta.messageCount + ' 条消息' : '') + '</span>' : item.kind === 'video' ? '<span class="badge">视频</span>' : item.kind === 'question' ? '<span class="badge">提问</span>' : item.kind === 'link' ? '<span class="badge">链接</span>' : '';
    var warn = meta.truncated ? '<span class="badge warn">中间内容已截断</span>' : '';
    if (meta.contentError && !meta.contentFetched) warn += '<span class="badge danger">只存了标题：' + esc(meta.contentError) + '</span>';
    var summary = meta.aiSummary && meta.aiSummary.text ? '<div class="item-ai-summary">' + md(String(meta.aiSummary.text).slice(0, 120)) + '</div>' : '';
    var wantBtn = '<button class="btn tiny ' + (item.wanted ? 'soft' : 'ghost') + '" data-act="item-want" data-id="' + esc(item.id) + '" data-want="' + (item.wanted ? '0' : '1') + '">' + (item.wanted ? '★ 想学' : '☆ 想学') + '</button>';
    return '<div class="item-card" data-id="' + esc(item.id) + '">' +
      '<div class="item-main" data-act="open-item" data-id="' + esc(item.id) + '" role="button">' +
      '<div class="item-meta"><span class="badge" data-source="' + esc(item.source) + '">' + esc(sourceLabel(item.source)) + '</span>' + kind + warn + '<span class="time">' + esc(fmtTime(item.createdAt || item.capturedAt)) + '</span></div>' +
      '<div class="item-title">' + esc(cardTitle) + '</div>' +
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
    html += '<div class="card-head"><div><h3 class="card-title">' + esc(label) + ' · ' + esc(fmtDateCN(report.date || state.reportDate)) + '</h3><p class="card-sub">' + (report.generatedAt ? esc(fmtDateTime(report.generatedAt)) + ' 生成' : '') + (report.itemCount != null ? ' · ' + rollHtml(report.itemCount, 'report-count') + ' 条记录' : '') + '</p></div></div>';
    if (report.error) html += modelNoticeHtml({ kind: report.errorKind || '', message: report.error }) + '<div class="muted tiny">模型失败时下面保留原始记录或按来源汇总。</div>';
    html += '<p class="summary-text">' + md(report.summary || '（暂无总结）') + '</p>';
    if (type === 'daily') {
      if (report.highlights && report.highlights.length) {
        html += '<div class="small muted" style="margin-bottom:6px">今日亮点</div><ul class="highlight-list">' + report.highlights.map(function (x) { return '<li>' + md(x) + '</li>'; }).join('') + '</ul>';
      }
      if (report.todos && report.todos.length) {
        html += '<div class="section-card"><h4>待办</h4>' + report.todos.map(function (t) { return '<div class="section-item"><div class="t">' + md(t) + '</div></div>'; }).join('') + '</div>';
      }
      html += dailySectionsHtml(report);
      html += dailyLearningHtml(report);
    } else {
      if (report.patterns && report.patterns.length) html += '<div class="section-card"><h4>反复出现</h4><ul class="legend-list">' + report.patterns.map(function (x) { return '<li>' + md(x) + '</li>'; }).join('') + '</ul></div>';
      if (report.progress && report.progress.length) html += '<div class="section-card"><h4>这段时间的进展</h4><ul class="legend-list">' + report.progress.map(function (x) { return '<li>' + md(x) + '</li>'; }).join('') + '</ul></div>';
      if (report.themes && report.themes.length) {
        html += '<div class="section-card"><h4>主题</h4>' + report.themes.map(function (t) {
          return '<div class="section-item"><div class="t">' + md(t.theme || '') + '</div>' + (t.summary ? '<div class="s">' + md(t.summary) + '</div>' : '') + '</div>';
        }).join('') + '</div>';
      }
      if (report.next && report.next.length) html += '<div class="section-card"><h4>下一步</h4><ul class="legend-list">' + report.next.map(function (x) { return '<li>' + md(x) + '</li>'; }).join('') + '</ul></div>';
      if (report.fallbackBySource && report.fallbackBySource.length) {
        html += '<div class="section-card"><h4>按来源列出的原始记录</h4>' + report.fallbackBySource.map(function (g) {
          return '<div class="section-item"><div class="t">' + esc(g.label || sourceLabel(g.source)) + ' · ' + g.items.length + ' 条</div>' + g.items.map(function (it) {
            return '<div class="s">' + esc(linkTitleText(it.title, it.url || '', (it.meta && it.meta.site) || '', '')) + '</div>';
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
    else if (s.type === 'prefs') body = prefsSheetHtml();
    else if (s.type === 'homecards') body = homecardsSheetHtml();
    else if (s.type === 'categories') body = categoriesSheetHtml();
    else if (s.type === 'privacy') body = privacySheetHtml();
    else if (s.type === 'data') body = dataSheetHtml();
    else if (s.type === 'item') body = itemSheetHtml();
    else if (s.type === 'item-edit') body = itemEditSheetHtml();
    else if (s.type === 'plan') body = planSheetHtml();
    else if (s.type === 'topic-add') body = topicAddSheetHtml();
    else if (s.type === 'sources') body = sourcesSheetHtml();
    else if (s.type === 'source-add') body = sourceAddSheetHtml();
    else if (s.type === 'import') body = importWizardHtml();
    else if (s.type === 'tutorial') body = tutorialSheetHtml();
    else if (s.type === 'confirm') body = confirmSheetHtml();
    return '<div class="sheet-backdrop" data-act="sheet-backdrop"><div class="sheet" role="dialog" aria-modal="true"><div class="sheet-handle"></div>' + body + '</div></div>';
  }

  function addSheetHtml() {
    return sheetHeader('记一条') +
      '<div class="field"><label>内容</label>' +
      '<button type="button" class="btn small block" data-act="add-paste-clipboard" style="margin-bottom:6px">粘贴剪贴板</button>' +
      '<textarea id="add-text" placeholder="想法、看到的一句话、想查的问题…"></textarea>' +
      '<div class="hint">「粘贴剪贴板」会把剪贴板里的文字或链接填进来；读不到时也可以长按输入框手动粘贴。</div></div>' +
      '<div class="field"><label>标题（可选）</label><input id="add-title" type="text" placeholder="不填会自动取开头"></div>' +
      '<div class="field"><label>链接（可选）</label><input id="add-url" type="text" placeholder="https://…" inputmode="url">' +
      '<button type="button" class="btn small block mt-8" data-act="add-link-open">读取链接并用模型总结</button>' +
      '<div class="hint">会先读取标题和正文给你预览，确认后才保存并总结；如果已经写了内容，请直接点下面的「存进收件箱」。</div></div>' +
      '<button class="btn primary block" data-act="add-save">存进收件箱</button>';
  }

  function topicAddSheetHtml() {
    return sheetHeader('加一个想学的主题') +
      '<div class="field"><label>主题</label><input id="topic-title" type="text" placeholder="例如：用 Python 做自动化"></div>' +
      '<div class="field"><label>目标（可选）</label><input id="topic-goal" type="text" placeholder="学到什么程度算学会"></div>' +
      '<div class="field"><label>为什么想学（可选）</label><textarea id="topic-why" placeholder="是从哪条记录或哪件事想到的"></textarea></div>' +
      '<button class="btn primary block" data-act="topic-add-save">加入想学</button>';
  }

  // ------------------------------------------------------------ 自定义选择控件（底部弹层，替代原生 select）
  // 原生 select 只作为隐藏的值载体（保留 id 与 value，原有保存/读取逻辑不变），
  // 用户看到的是 .dm-select-btn；点开后在 #picker-root 里显示应用风格的底部选项弹层。
  function customSelectHtml(id, options, selected, title) {
    var selHtml = '<select id="' + esc(id) + '" tabindex="-1" aria-hidden="true">';
    var curLabel = '';
    for (var i = 0; i < options.length; i++) {
      var val = String(options[i][0] == null ? '' : options[i][0]);
      var label = String(options[i][1] == null ? options[i][0] : options[i][1]);
      var on = String(selected) === val;
      selHtml += '<option value="' + esc(val) + '"' + (on ? ' selected' : '') + '>' + esc(label) + '</option>';
      if (on) curLabel = label;
    }
    selHtml += '</select>';
    if (!curLabel && options.length) curLabel = String(options[0][1] == null ? options[0][0] : options[0][1]);
    return '<div class="dm-select" data-select-wrap="' + esc(id) + '">' + selHtml +
      '<button type="button" class="dm-select-btn" data-act="open-picker" data-target="' + esc(id) + '" data-title="' + esc(title || '请选择') + '" aria-haspopup="listbox">' +
      '<span class="dm-select-value">' + esc(curLabel) + '</span>' +
      '<span class="dm-select-arrow" aria-hidden="true">▾</span></button></div>';
  }

  // 重绘后让自定义按钮的文字跟隐藏 select 的真实值保持一致（输入保留逻辑会恢复 select 的值）
  function syncCustomSelects(doc) {
    var root = doc || document;
    var wraps = root.querySelectorAll ? root.querySelectorAll('.dm-select') : [];
    for (var i = 0; i < wraps.length; i++) {
      var wrap = wraps[i];
      var sel = wrap.querySelector('select');
      var valEl = wrap.querySelector('.dm-select-value');
      if (!sel || !valEl) continue;
      var label = '';
      for (var j = 0; j < sel.options.length; j++) {
        if (String(sel.options[j].value) === String(sel.value)) {
          label = sel.options[j].textContent || sel.options[j].label || sel.options[j].value;
          break;
        }
      }
      if (!label && sel.options.length) label = sel.options[0].textContent || sel.options[0].value;
      valEl.textContent = label;
    }
  }

  // 已知服务商：高级里的「模型名」是保存时读取的值，重绘后让隐藏 select 与它保持一致
  function syncModelSelectFromName() {
    var nameInput = document.getElementById('set-name');
    var sel = document.getElementById('set-model-select');
    if (!nameInput || !sel) return;
    var cur = String(nameInput.value || '').trim();
    if (!cur) return;
    for (var i = 0; i < sel.options.length; i++) {
      if (String(sel.options[i].value) === cur) {
        if (sel.value !== cur) sel.value = cur;
        return;
      }
    }
  }

  function openSelectPicker(targetId, title) {
    var sel = document.getElementById(targetId);
    if (!sel) return;
    var options = [];
    for (var i = 0; i < sel.options.length; i++) {
      var o = sel.options[i];
      options.push({ value: String(o.value), label: String(o.textContent || o.label || o.value) });
    }
    if (!options.length) return;
    state.picker = { targetId: targetId, title: String(title || '请选择'), options: options, value: String(sel.value) };
    render();
  }

  function closePicker() {
    if (!state.picker) return;
    state.picker = null;
    render();
  }

  function fireChange(el) {
    try {
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (e) {
      try {
        var ev = document.createEvent('HTMLEvents');
        ev.initEvent('change', true, false);
        el.dispatchEvent(ev);
      } catch (err) { /* ignore */ }
    }
  }

  function pickPickerValue(value) {
    var p = state.picker;
    if (!p) return;
    var sel = document.getElementById(p.targetId);
    if (sel) {
      sel.value = String(value);
      fireChange(sel);
    }
    state.picker = null;
    render();
  }

  function pickerHtml() {
    var p = state.picker;
    if (!p) return '';
    var html = '<div class="picker-layer">' +
      '<div class="picker-backdrop" data-act="picker-close"></div>' +
      '<div class="picker-sheet" role="dialog" aria-modal="true" aria-label="' + esc(p.title) + '">' +
      '<div class="sheet-handle"></div>' +
      '<div class="picker-head"><h3>' + esc(p.title) + '</h3><button type="button" class="sheet-close" data-act="picker-close" aria-label="关闭">×</button></div>' +
      '<div class="picker-list" role="listbox" aria-label="' + esc(p.title) + '">';
    p.options.forEach(function (o) {
      var on = String(o.value) === String(p.value);
      html += '<button type="button" role="option" aria-selected="' + (on ? 'true' : 'false') + '" class="picker-option' + (on ? ' active' : '') + '" data-act="picker-pick" data-value="' + esc(o.value) + '">' +
        '<span class="picker-option-label">' + esc(o.label) + '</span>' +
        '<span class="picker-check" aria-hidden="true">✓</span></button>';
    });
    html += '</div></div></div>';
    return html;
  }

  function pickNativeFile(targetId) {
    var el = document.getElementById(targetId);
    if (el && el.click) el.click();
  }

  function resetModelFormUi() {
    state.modelForm = null;
    state.modelListLoading = false;
    state.modelListError = '';
    state.modelListSeq = (state.modelListSeq || 0) + 1;
  }

  var FALLBACK_MODEL_PROVIDER = {
    id: 'custom',
    name: '自定义',
    baseUrl: '',
    models: [],
    keyHint: '按你的模型服务商要求填写；不需要 Key 的本机模型可以留空。'
  };

  // 模型设置表单：先选服务商 → 再选模型 → 最后填 API Key；打开时按已保存 baseUrl 自动识别服务商
  function modelForm() {
    if (!state.modelForm) {
      var m = state.model || {};
      var provider = Logic.matchModelProvider ? Logic.matchModelProvider(m.baseUrl) : 'custom';
      var info = Logic.modelProviderById ? Logic.modelProviderById(provider) : FALLBACK_MODEL_PROVIDER;
      if (!info) info = FALLBACK_MODEL_PROVIDER;
      var baseUrl = String(m.baseUrl || '').trim();
      if (!baseUrl && info.id !== 'custom') baseUrl = info.baseUrl || '';
      var name = String(m.name || '').trim();
      if (!name && info.models && info.models.length) name = info.models[0];
      state.modelForm = { provider: info.id, baseUrl: baseUrl, name: name };
    }
    return state.modelForm;
  }

  function chooseModelProvider(id) {
    var info = Logic.modelProviderById ? Logic.modelProviderById(id) : FALLBACK_MODEL_PROVIDER;
    if (!info) info = FALLBACK_MODEL_PROVIDER;
    if (!state.modelForm) modelForm();
    if (state.modelForm && state.modelForm.provider === info.id) return; // 点的就是当前服务商
    var keyEl = document.getElementById('set-key');
    var keyVal = keyEl ? keyEl.value : '';
    var saved = state.model || {};
    var baseUrl = info.id === 'custom' ? '' : String(info.baseUrl || '');
    var name = (info.models && info.models.length) ? String(info.models[0]) : '';
    // 当前保存的地址正是这家服务商时，保留已保存的接口地址和模型（例如用户自己改过）
    if (info.id !== 'custom' && saved.baseUrl && Logic.matchModelProvider &&
        Logic.matchModelProvider(saved.baseUrl) === info.id) {
      baseUrl = String(saved.baseUrl || '').trim() || baseUrl;
      name = String(saved.name || '').trim() || name;
    }
    state.modelTest = null;
    state.modelListSeq = (state.modelListSeq || 0) + 1; // 取消还在路上的旧列表请求
    state.modelListLoading = false;
    state.modelListError = '';
    state.modelForm = { provider: info.id, baseUrl: baseUrl, name: name };
    state.skipInputRestore = true; // 让新服务商的默认地址/模型生效，不被旧输入覆盖
    render();
    var afterKey = document.getElementById('set-key');
    if (afterKey && keyVal) afterKey.value = keyVal; // 换服务商时保留已经填好的 Key
  }

  function modelListKey(baseUrl) {
    var s = Logic.normalizeBaseUrl ? Logic.normalizeBaseUrl(baseUrl) : String(baseUrl || '').trim();
    return 'm:' + String(s || '').toLowerCase();
  }

  // 从服务商拉取真实可用模型：POST /model/list，Key 只放在请求体里（不打印、不进 URL）
  async function refreshModelList() {
    if (state.modelListLoading) return;
    var form = modelForm();
    var baseEl = document.getElementById('set-base');
    var keyEl = document.getElementById('set-key');
    var nameEl = document.getElementById('set-name');
    var authEl = document.getElementById('set-auth');
    var baseUrl = baseEl ? String(baseEl.value || '').trim() : String(form.baseUrl || '').trim();
    var keyVal = keyEl ? String(keyEl.value || '').trim() : '';
    form.baseUrl = baseUrl;
    if (nameEl) form.name = String(nameEl.value || '').trim();
    if (!baseUrl) {
      toast('还没有填写接口地址：先在「高级」里填好，或选一个服务商', true);
      return;
    }
    var m = state.model || {};
    var authMode = authEl ? String(authEl.value || '') : String(m.auth || 'auto');
    var noKeyOk = authMode === 'none'; // 本机模型（不认证）不需要 Key
    if (!keyVal && !m.hasApiKey && !noKeyOk) {
      toast('请先填写 API Key，再刷新模型列表', true);
      return;
    }
    var payload = { baseUrl: baseUrl };
    if (keyVal) payload.apiKey = keyVal;
    var fallbackNote = form.provider === 'custom' ? '' : '已回退到预置列表。';
    var key = modelListKey(baseUrl);
    var seq = (state.modelListSeq || 0) + 1;
    state.modelListSeq = seq;
    state.modelListLoading = true;
    state.modelListError = '';
    render();
    try {
      var res = await api('/model/list', { method: 'POST', body: payload });
      if (seq !== state.modelListSeq) return;
      state.modelListLoading = false;
      if (res && res.ok && Array.isArray(res.models) && res.models.length) {
        state.modelLists[key] = Logic.mergeModelOptions ? Logic.mergeModelOptions([], res.models, '') : res.models.slice();
        state.modelListError = '';
      } else {
        try { delete state.modelLists[key]; } catch (err) { state.modelLists[key] = null; }
        state.modelListError = '刷新失败：' + (Logic.modelListErrorText ? Logic.modelListErrorText(res && res.error) : String((res && res.error) || '没有拿到模型列表')) + '。' + fallbackNote;
      }
    } catch (e) {
      if (seq !== state.modelListSeq) return;
      state.modelListLoading = false;
      try { delete state.modelLists[key]; } catch (err) { state.modelLists[key] = null; }
      state.modelListError = '刷新失败：' + (Logic.modelListErrorText ? Logic.modelListErrorText(e && e.message) : String((e && e.message) || '网络错误')) + '。' + fallbackNote;
    }
    render();
  }

  function pickModelName(name) {
    var n = String(name == null ? '' : name).trim();
    if (!n) return;
    var el = document.getElementById('set-name');
    if (el) el.value = n;
    if (state.modelForm) state.modelForm.name = n;
    render();
  }

  function settingsSheetHtml() {
    var m = state.model;
    if (!m) return sheetHeader('模型设置') + '<div class="empty"><span class="loading"></span> <span class="muted small">正在读取模型配置…</span></div>';
    var form = modelForm();
    var providers = Logic.modelProviderList ? Logic.modelProviderList() : [FALLBACK_MODEL_PROVIDER];
    var providerInfo = Logic.modelProviderById ? Logic.modelProviderById(form.provider) : FALLBACK_MODEL_PROVIDER;
    if (!providerInfo) providerInfo = FALLBACK_MODEL_PROVIDER;
    var isCustom = providerInfo.id === 'custom';
    var fetchedModels = (state.modelLists && state.modelLists[modelListKey(form.baseUrl)]) || [];
    if (!Array.isArray(fetchedModels)) fetchedModels = [];
    var modelNames = Logic.modelOptionsFor ? Logic.modelOptionsFor(form.provider, form.name, fetchedModels) : (form.name ? [form.name] : []);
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
    var providerField = '<div class="field"><label>服务商</label><div class="chips wrap" id="model-provider-chips" role="group" aria-label="模型服务商">' +
      providers.map(function (p) {
        var on = form.provider === p.id;
        return '<button type="button" class="chip' + (on ? ' active' : '') + '" data-act="model-provider" data-id="' + esc(p.id) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(p.name) + '</button>';
      }).join('') + '</div>' +
      '<div class="hint">选服务商 → 选模型 → 填 Key；选完自动带出接口地址和常用模型，可用「刷新模型列表」拉取最新模型。</div></div>';
    var modelListUi = '<div class="model-list-row">' +
      '<button type="button" class="btn small" data-act="model-list-refresh"' + (state.modelListLoading ? ' disabled' : '') + '>' + (state.modelListLoading ? '正在获取…' : '刷新模型列表') + '</button>' +
      '<span class="tiny muted">从服务商获取真实可用的模型</span></div>' +
      (state.modelListLoading ? '<div class="tiny muted model-list-status">正在获取模型列表…</div>' : '') +
      (state.modelListError ? '<div class="notice warn model-list-error"><div class="grow">' + esc(state.modelListError) + '</div></div>' : '') +
      ((!state.modelListLoading && !state.modelListError && fetchedModels.length) ? '<div class="tiny muted model-list-status">已从服务商获取 ' + fetchedModels.length + ' 个模型，可直接选择。</div>' : '');
    var modelField = '';
    var baseField = '';
    var nameField = '';
    if (isCustom) {
      var fetchedChips = fetchedModels.length
        ? '<div class="tiny muted model-list-status">从服务商获取的模型，点一个填入：</div>' +
          '<div class="chips" id="model-fetched-chips" role="group" aria-label="从服务商获取的模型">' +
          fetchedModels.map(function (n) {
            return '<button type="button" class="chip' + (String(n) === String(form.name) ? ' active' : '') + '" data-act="model-pick-name" data-name="' + esc(n) + '">' + esc(n) + '</button>';
          }).join('') + '</div>'
        : '';
      modelField = '<div class="field"><label>接口地址</label><input id="set-base" type="text" value="' + esc(form.baseUrl || '') + '" placeholder="https://api.example.com/v1" inputmode="url"></div>' +
        '<div class="field"><label>模型名</label><input id="set-name" type="text" value="' + esc(form.name || '') + '" placeholder="例如 deepseek-chat">' +
        fetchedChips + modelListUi +
        '<div class="hint">拉不到列表时也可以直接手填模型名；需要拉取时，先填好接口地址和 Key，再点「刷新模型列表」。</div></div>';
    } else {
      modelField = '<div class="field"><label>模型</label>' +
        customSelectHtml('set-model-select', modelNames.map(function (n) { return [n, n]; }), form.name, '选择模型') +
        modelListUi +
        '<div class="hint">已列出的模型可直接选；要用别的名字，可在「高级」里手填模型名，或选「自定义」。</div></div>';
      baseField = '<div class="field"><label>接口地址</label><input id="set-base" type="text" value="' + esc(form.baseUrl || '') + '" placeholder="' + esc(providerInfo.baseUrl || '') + '" inputmode="url"></div>';
      nameField = '<div class="field"><label>模型名（手填可覆盖上面的下拉）</label><input id="set-name" type="text" value="' + esc(form.name || '') + '" placeholder="' + esc((providerInfo.models && providerInfo.models[0]) || '') + '"></div>';
    }
    return sheetHeader('模型设置') +
      '<div class="notice ' + (m.dshAvailable ? 'good' : 'warn') + '"><div class="grow">' +
      (isStandalone() ? '独立版用你自己的 API Key，不依赖 DSH 账号；生成总结、报告、计划或深入思考前需要填写 API Key。' : (m.dshAvailable ? '检测到本机 DSH 已登录，' + (m.effectiveAuth === 'dsh-account' ? '当前优先复用 DSH 账号。' : '可在下面选择复用。') : '没有检测到可用的 DSH 登录；生成总结、报告、计划或深入思考前需要填写 API Key。')) + '</div></div>' +
      '<button class="btn block mt-8" data-act="pin-shortcut">＋ 添加到主屏幕</button>' +
      providerField +
      modelField +
      '<div class="field"><label>API Key</label><input id="set-key" type="password" placeholder="' + (m.hasApiKey ? '已保存 ' + esc(m.apiKeyHint) + '，留空不改' : '粘贴你的 API Key') + '" autocomplete="off"><div class="hint">' + esc(providerInfo.keyHint || '') + '<br>' + keyHint + '</div></div>' +
      '<div class="switch-row"><span class="small">清除已保存的 API Key</span><input id="set-clear" type="checkbox"></div>' +
      '<details class="adv" data-keep="model-adv"><summary>高级：接口地址、认证方式与生成参数</summary>' +
      baseField + nameField +
      '<div class="field"><label>认证方式</label>' + customSelectHtml('set-auth', authOptions, m.auth, '认证方式') + '<div class="hint">当前实际使用：' + esc(authLabel(m.effectiveAuth)) + '</div></div>' +
      '<div class="field"><label>max_tokens</label><input id="set-maxtokens" type="number" min="64" max="16000" value="' + (Number(m.maxTokens) || 2000) + '"></div>' +
      '<div class="field"><label>temperature</label><input id="set-temp" type="number" min="0" max="2" step="0.1" value="' + tempDisplay + '"><div class="hint">填 0 可以保存。</div></div>' +
      '<div class="switch-row"><span class="small">关闭思考模式（disableThinking）</span><input id="set-thinking" type="checkbox" ' + (m.disableThinking ? 'checked' : '') + '></div>' +
      '</details>' +
      '<div class="notice info" style="margin-top:10px"><div class="grow">' + dataNotice + '</div></div>' +
      testHtml +
      '<div class="row" style="gap:8px"><button class="btn primary grow" data-act="settings-save">保存</button><button class="btn grow" data-act="settings-test">保存并测试</button></div>' +
      '<button class="btn ghost block mt-8" data-act="close-sheet">完成</button>';
  }

  // ------------------------------------------------------- 设置 / 个人化 / 隐私
  function fmtBytes(n) {
    var v = Number(n) || 0;
    if (v < 1024) return v + ' B';
    if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
    return (v / 1048576).toFixed(1) + ' MB';
  }

  function dataCountsLine(c) {
    c = c || {};
    var parts = [];
    parts.push((c.inbox || 0) + ' 条记录');
    parts.push((c.daily || 0) + ' 份日报');
    if (c.weekly) parts.push(c.weekly + ' 份周报月报');
    if (c.plans) parts.push(c.plans + ' 份学习计划');
    if (c.thinking) parts.push(c.thinking + ' 份深入思考');
    if (c.conversations) parts.push(c.conversations + ' 段 AI 对话');
    return parts.join(' · ');
  }

  function openPrefsSheet() {
    state.prefsAiOffConfirm = false;
    state.prefsDraftPersonality = '';
    state.sheet = { type: 'prefs' };
    render();
    loadPreferences();
  }

  function prefsSheetHtml() {
    var p = (state.prefs && state.prefs.personalization) || { aiName: 'AI 助手', personality: 'warm', extraInstructions: '', systemPrompt: '', theme: 'system', homeCards: [], homeHidden: [] };
    var meta = (state.prefs && state.prefs.meta) || { personalities: [], themes: [] };
    var pr = (state.privacy && state.privacy.privacy) || { aiEnabled: true, aiConsent: true, aiAccess: {} };
    var scopes = (state.privacy && state.privacy.scopes) || [];
    var m = state.model || {};
    var personality = state.prefsDraftPersonality || p.personality || 'warm';
    var html = sheetHeader('设置', '<p class="tiny muted">数据只保存在这台手机上；不需要账号，也不会自动上传到我们的服务器。</p>');
    if (state.prefsAiOffConfirm) {
      html += '<div class="notice danger" role="alertdialog" aria-label="关闭 AI 助手确认"><div class="grow">关闭 AI 助手？已有的记录、报告和对话不会删除；之后可随时再打开。</div><div class="row" style="gap:8px;margin-top:8px"><button class="btn grow" data-act="prefs-ai-off-cancel">取消</button><button class="btn danger grow" data-act="prefs-ai-off-confirm">关闭</button></div></div>';
    }
    html += '<div class="card">' +
      '<div class="card-head"><div><h3 class="card-title">AI 助手</h3><p class="card-sub">' + (agentModelReady() ? '已连接' : '未连接模型') + ' · ' + esc(m.name || '未配置模型') + '</p></div><button class="btn small" data-act="open-settings">模型配置 ›</button></div>' +
      '<div class="switch-row"><span class="small">启用 AI 助手<div class="tiny muted">关闭后 AI 入口和 AI 接口不可用；记录、报告、行动照常使用。</div></span><input id="pf-ai-enabled-' + (pr.aiEnabled === false ? 'off' : 'on') + '" type="checkbox" data-act="prefs-toggle-ai" ' + (pr.aiEnabled === false ? '' : 'checked') + '></div>' +
      (pr.aiConsent === true
        ? '<div class="notice good"><div class="grow">已确认：使用 AI 时，记录内容会发给你配置的模型服务。<button class="btn-link" data-act="prefs-revoke-consent">收回确认</button></div></div>'
        : '<div class="notice warn"><div class="grow">还没确认：使用 AI 时，今天的记录、你的问题等会发给你配置的模型服务；不会上传整个数据库。<button class="btn small" data-act="prefs-consent">同意并启用</button></div></div>') +
      '<div class="field"><label>AI 名称（最多 12 个字）</label><input id="pf-name" type="text" maxlength="12" value="' + esc(p.aiName || 'AI 助手') + '"></div>' +
      '<div class="field"><label>AI 性格</label><div class="chips" id="pf-personality" role="group" aria-label="AI 性格">' + (meta.personalities || []).map(function (row) {
        var on = personality === row.key;
        return '<button type="button" class="chip' + (on ? ' active' : '') + '" data-act="prefs-personality" data-key="' + esc(row.key) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(row.label) + '</button>';
      }).join('') + '</div><div class="hint">只影响说话方式，不影响它能做什么。</div></div>' +
      '<div class="field"><label>额外要求（可选）</label><textarea id="pf-extra" maxlength="2000" placeholder="例如：回答更口语化、多列行动项…">' + esc(p.extraInstructions || '') + '</textarea><div class="hint">会追加到默认提示里；改坏了可以恢复默认。</div></div>' +
      '<details class="adv" data-keep="prefs-prompt"><summary>高级：完整提示词</summary><div class="field"><textarea id="pf-system" maxlength="8000" placeholder="留空使用默认提示词">' + esc(p.systemPrompt || '') + '</textarea><div class="hint">改动可能影响总结与助手的表现；安全规则（不编造、不假装已执行、改数据前先问你）始终保留。</div></div><button class="btn small" data-act="prefs-reset-prompt">恢复默认提示词</button></details>' +
      agentPillSettingHtml() +
      '<button class="btn primary block mt-8" data-act="prefs-save">保存 AI 助手设置</button>' +
      '</div>';
    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">AI 能访问的内容</h3><p class="card-sub">关闭后，AI 无法读取对应内容；本地功能不受影响。</p></div></div>' +
      scopes.map(function (sc) {
        return '<div class="switch-row"><span class="small">' + esc(sc.title) + '<div class="tiny muted">' + esc(sc.hint) + '</div></span><input id="pf-scope-' + esc(sc.key) + '-' + (sc.enabled ? 'on' : 'off') + '" type="checkbox" data-act="prefs-scope" data-key="' + esc(sc.key) + '" ' + (sc.enabled ? 'checked' : '') + '></div>';
      }).join('') +
      '<div class="switch-row"><span class="small">修改数据前先询问我<div class="tiny muted">每次改数据前都会先问你，不能关闭；AI 不会删除数据、清空记录或改模型密钥。</div></span><span class="badge">固定规则 · 不可关闭</span></div>' +
      '</div>';
    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">外观</h3></div></div>' +
      '<div class="field"><label>主题</label><div class="segmented" role="group" aria-label="主题">' +
      [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']].map(function (row) {
        var on = (p.theme || 'system') === row[0];
        return '<button type="button" class="' + (on ? 'active' : '') + '" data-act="prefs-theme" data-theme="' + row[0] + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + row[1] + '</button>';
      }).join('') + '</div></div>' +
      '<div class="row between"><span class="small">首页卡片</span><button class="btn small" data-act="open-homecards">调整 ›</button></div></div>';
    var cats = (state.categoriesData && state.categoriesData.categories) || [];
    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">分类</h3><p class="card-sub">影响 AI 整理日报时的归类；修改名称不会改动历史日报内容。</p></div><button class="btn small" data-act="open-categories">管理 ›</button></div>' +
      '<div class="small muted">' + esc(cats.map(function (c) { return c.title; }).join(' · ') || '还没有分类') + '</div></div>';
    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">数据与隐私</h3></div></div>' +
      '<button class="btn block" data-act="open-data">数据管理（备份 / 恢复 / 清除）›</button>' +
      '<button class="btn block mt-8" data-act="open-privacy">隐私政策与权限说明 ›</button>' +
      '<p class="tiny muted mt-8">没有注册账号，没有运营方云端服务器；导出备份由你自己选保存位置。</p></div>';
    html += '<button class="btn ghost block mt-8" data-act="close-sheet">完成</button>';
    return html;
  }

  function homecardsSheetHtml() {
    var p = (state.prefs && state.prefs.personalization) || {};
    var order = (Array.isArray(p.homeCards) && p.homeCards.length) ? p.homeCards.slice() : ['progress', 'summary', 'ask', 'review'];
    var hidden = Array.isArray(p.homeHidden) ? p.homeHidden : [];
    var titles = { progress: '今天进度', summary: '今天的总结', ask: '问今天', review: '回顾' };
    var html = sheetHeader('首页卡片', '<p class="tiny muted">选择首页要显示的卡片，可以调整顺序；至少保留「今天进度」。</p>');
    order.forEach(function (key, idx) {
      if (!titles[key]) return;
      var isVisible = hidden.indexOf(key) === -1;
      html += '<div class="card"><div class="row between"><div class="grow"><b class="small">' + esc(titles[key]) + '</b>' + (key === 'progress' ? ' <span class="badge">固定显示</span>' : '') + '</div>' +
        (key === 'progress' ? '' : '<label class="row" style="gap:6px"><input id="hc-vis-' + key + '-' + (isVisible ? 'on' : 'off') + '" type="checkbox" data-act="homecard-visible" data-key="' + key + '" ' + (isVisible ? 'checked' : '') + '><span class="small">显示</span></label>') + '</div>' +
        '<div class="row" style="gap:8px;margin-top:8px"><button class="btn small grow" data-act="homecard-move" data-key="' + key + '" data-dir="-1" ' + (idx === 0 ? 'disabled' : '') + '>上移</button><button class="btn small grow" data-act="homecard-move" data-key="' + key + '" data-dir="1" ' + (idx === order.length - 1 ? 'disabled' : '') + '>下移</button></div></div>';
    });
    html += '<button class="btn ghost block mt-8" data-act="open-prefs">← 返回设置</button>';
    return html;
  }

  function categoriesSheetHtml() {
    var data = state.categoriesData || { categories: [], limits: { maxCount: 6, maxTitle: 20, maxHint: 80 } };
    var rows = data.categories || [];
    var html = sheetHeader('分类管理', '<p class="tiny muted">分类会影响 AI 整理日报时的归类；修改名称不会改动历史日报内容。</p>');
    rows.forEach(function (row, idx) {
      html += '<div class="card"><div class="field"><label>名称（最多 20 字）</label><input id="cat-title-' + idx + '" type="text" maxlength="20" value="' + esc(row.title || '') + '"></div>' +
        '<div class="field"><label>说明（最多 80 字，给 AI 看的归类提示）</label><input id="cat-hint-' + idx + '" type="text" maxlength="80" value="' + esc(row.hint || '') + '"></div>' +
        '<div class="row between"><span class="tiny muted">分类标识：' + esc(row.key) + '（创建后不可改）</span>' +
        (rows.length > 1 ? '<button class="btn tiny ghost danger-text" data-act="cat-delete" data-idx="' + idx + '">删除</button>' : '<span class="badge">至少保留 1 个</span>') + '</div></div>';
    });
    if (state.sheet && state.sheet.error) html += '<div class="notice danger" role="alert"><div class="grow">' + esc(state.sheet.error) + '</div></div>';
    html += '<button class="btn primary block mt-8" data-act="cat-save">保存分类</button>' +
      '<div class="row mt-8" style="gap:8px"><button class="btn grow" data-act="cat-add">＋ 添加分类</button><button class="btn grow" data-act="cat-reset">恢复默认</button></div>' +
      '<button class="btn ghost block mt-8" data-act="open-prefs">← 返回设置</button>';
    return html;
  }

  function privacySheetHtml() {
    var notice = state.privacy && state.privacy.notice;
    var html = sheetHeader('隐私政策与权限说明', '<p class="tiny muted">数据只保存在这台手机上；不需要注册账号。</p>');
    if (!notice) {
      return html + '<p class="muted small">正在读取…</p><button class="btn ghost block mt-8" data-act="close-sheet">关闭</button>';
    }
    html += '<div class="card"><h3 class="card-title">数据在哪里</h3><p class="small">' + esc(notice.local || notice.summary || '') + '</p></div>';
    html += '<div class="card"><h3 class="card-title">什么时候会把内容发给模型</h3><ul class="legend-list">' + (notice.sent || []).map(function (row) {
      return '<li><b>' + esc(row.feature) + '</b>：' + esc(row.data) + '</li>';
    }).join('') + '</ul><p class="small mt-8">不会发送：</p><ul class="legend-list">' + (notice.neverSent || []).map(function (x) {
      return '<li>' + esc(x) + '</li>';
    }).join('') + '</ul>' +
      (notice.provider && notice.provider.configured ? '<p class="tiny muted mt-8">当前模型服务：' + esc(notice.provider.baseUrl || '') + (notice.provider.model ? '（' + esc(notice.provider.model) + '）' : '') + '</p>' : '') + '</div>';
    html += '<div class="card"><h3 class="card-title">权限与用途</h3><ul class="legend-list">' + (notice.permissions || []).map(function (row) {
      return '<li><b>' + esc(row.name) + '</b>：' + esc(row.purpose) + '</li>';
    }).join('') + '</ul></div>';
    html += '<div class="card"><h3 class="card-title">你的权利</h3><p class="small">你可以随时导出全部数据、从备份恢复、清除这台手机上的全部个人数据；已经导出的备份文件由你自己保管和删除。卸载应用会删除应用私有目录里的数据，换机前请先导出备份。</p></div>';
    html += '<button class="btn primary block mt-8" data-act="close-sheet">关闭</button>';
    return html;
  }

  // ------------------------------------------------------- 数据管理
  function openDataSheet() {
    state.sheet = { type: 'data', view: 'home', error: '', loading: false };
    render();
    loadDataStats();
  }

  function dataSheetHtml() {
    var s = state.sheet || {};
    if (s.view === 'export') return dataExportHtml(s);
    if (s.view === 'restore') return dataRestoreHtml(s);
    if (s.view === 'snapshots') return dataSnapshotsHtml(s);
    if (s.view === 'clear') return dataClearHtml(s);
    return dataHomeHtml(s);
  }

  function dataHomeHtml(s) {
    var d = state.dataStats;
    var html = sheetHeader('数据管理', '<p class="tiny muted">你的数据只保存在这台手机上；不需要账号，也不会自动上传到我们的服务器。</p>');
    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">你的数据</h3><p class="card-sub">' + (d ? '约 ' + fmtBytes(d.size || 0) : '正在统计…') + '</p></div></div>' +
      (d ? '<p class="small" style="margin:0">' + esc(dataCountsLine(d.counts || {})) + '</p>' : '<p class="small muted">正在读取…</p>') +
      '<p class="tiny muted mt-8">使用 AI 时，对话内容和它查到的相关记录会发给你配置的模型服务，不会上传整个数据库。<button class="btn-link" data-act="open-privacy">AI 数据使用范围 ›</button></p></div>';
    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">导出备份</h3><p class="card-sub">把记录、报告和设置打包成一个文件；默认加密，换手机或重装后可以恢复。</p></div><button class="btn small" data-act="data-view" data-view="export">导出</button></div></div>';
    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">从备份恢复</h3><p class="card-sub">支持合并或替换；恢复前会先预览。</p></div><button class="btn small" data-act="data-view" data-view="restore">恢复</button></div>' +
      (d && d.backup && d.backup.canUndo ? '<button class="btn small soft mt-8" data-act="data-undo">撤销上次恢复</button>' : '') + '</div>';
    var snapLine = (d && d.snapshots && d.snapshots.latestAutoAt) ? '最近自动快照：' + esc(fmtDateTime(d.snapshots.latestAutoAt)) : '还没有自动快照';
    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">自动快照</h3><p class="card-sub">' + snapLine + '</p></div><button class="btn small" data-act="data-view" data-view="snapshots">管理</button></div><p class="tiny muted">自动快照只在本机，卸载或换手机会消失，不能代替导出备份。</p></div>';
    html += '<div class="card"><button class="btn block danger-text" data-act="data-view" data-view="clear">清除全部个人数据 ›</button></div>';
    html += '<button class="btn ghost block mt-8" data-act="open-prefs">← 返回设置</button>';
    return html;
  }

  function dataExportHtml(s) {
    var html = sheetHeader('导出备份', '<p class="tiny muted">文件由你选保存位置；不自动上传，也不写到共享目录。</p>');
    if (s.result) {
      var r = s.result;
      html += '<div class="card"><h3 class="card-title">备份已导出</h3><p class="small">' + esc(r.message || '文件已保存到你选择的位置，不会被自动删除。') + '</p>' +
        '<p class="tiny muted">' + esc(r.fileName || '') + ' · ' + fmtBytes(r.size || 0) + ' · ' + (r.encrypted ? '已加密' : '未加密') + (r.sha256 ? ' · 校验 ' + esc(String(r.sha256).slice(0, 16)) : '') + '</p>' +
        (r.counts ? '<p class="tiny muted">' + esc(dataCountsLine(r.counts)) + '</p>' : '') +
        (r.encrypted ? '' : '<div class="notice danger mt-8"><div class="grow">这份备份没有加密，拿到文件的人能看到里面的全部记录。</div></div>') +
        '</div><button class="btn primary block mt-8" data-act="data-view" data-view="home">完成</button>' +
        '<button class="btn ghost block mt-8" data-act="close-sheet">关闭</button>';
      return html;
    }
    if (s.exporting) {
      return html + '<div class="card"><div class="empty"><span class="loading"></span> <span class="muted small">正在等你选择保存位置…保存后这里会显示结果。</span></div></div>';
    }
    html += '<div class="notice info"><div class="grow">备份默认包含记录、报告、计划、思考和设置（模型密钥不在备份里，换手机后需要重新填写）。</div></div>' +
      '<div class="field"><label>备份口令</label><input id="bk-pass" type="password" autocomplete="off" placeholder="至少 8 位，不要只用数字"></div>' +
      '<div class="field"><label>再输一次口令</label><input id="bk-pass2" type="password" autocomplete="off"></div>' +
      '<p class="tiny muted">忘记口令后无法恢复，请记好。</p>' +
      '<div class="switch-row"><span class="small">同时备份设置（分类、提示词、模型地址等，不含密钥）</span><input id="bk-include" type="checkbox" checked></div>' +
      '<div class="switch-row"><span class="small">不设口令，直接导出</span><input id="bk-unencrypted" type="checkbox"></div>' +
      '<div class="notice danger"><div class="grow">不设口令时，拿到这个文件的人能看到你的全部记录。<label class="row" style="gap:6px;margin-top:6px"><input id="bk-risk" type="checkbox"><span class="small">我了解风险，仍然不加密导出</span></label></div></div>' +
      (s.error ? '<div class="notice danger" role="alert"><div class="grow">' + esc(s.error) + '</div></div>' : '') +
      '<button class="btn primary block mt-8" data-act="data-export-run" ' + (s.loading ? 'disabled' : '') + '>' + (s.loading ? '正在打包…' : '导出备份') + '</button>' +
      '<button class="btn ghost block mt-8" data-act="data-view" data-view="home">← 返回</button>';
    return html;
  }

  function dataRestoreHtml(s) {
    var html = sheetHeader('从备份恢复', '<p class="tiny muted">恢复前会先预览：备份里有什么、和现在有什么不同。</p>');
    if (s.result) {
      var r = s.result;
      html += '<div class="card"><h3 class="card-title">恢复完成</h3><p class="small">' + esc(r.message || '') + '</p>' +
        '<p class="tiny muted">' + esc(dataCountsLine(r.counts || {})) + (r.conflictCount ? ' · 冲突 ' + r.conflictCount + ' 项' : '') + '</p>' +
        (r.modelKeyCleared ? '<div class="notice warn mt-8"><div class="grow">模型接口地址或模型名变了，为安全已清除原来的 API Key，请重新填写。</div></div>' : '') +
        (r.settingsApplied ? '<p class="tiny muted">已采用备份里的设置（模型密钥不在备份里）。</p>' : '') +
        (r.conflicts && r.conflicts.length ? '<details class="adv"><summary>冲突处理（' + r.conflicts.length + ' 项）</summary><div class="tiny muted">' + r.conflicts.map(function (c) {
          return esc(String(c.title || c.id || '') + '：' + (c.resolution || ''));
        }).join('<br>') + '</div></details>' : '') +
        '</div>' +
        (r.canUndo ? '<button class="btn block mt-8" data-act="data-undo">撤销上次恢复</button>' : '') +
        '<button class="btn primary block mt-8" data-act="data-view" data-view="home">完成</button>';
      return html;
    }
    if (s.step === 'password') {
      html += '<div class="card"><p class="small">已选择：' + esc(s.fileName || '备份文件') + '</p><div class="field"><label>备份口令</label><input id="bk-restore-pass" type="password" autocomplete="off" placeholder="导出时设置的备份口令"></div>' +
        (s.error ? '<div class="notice danger" role="alert"><div class="grow">' + esc(s.error) + '</div></div>' : '') +
        '<button class="btn primary block mt-8" data-act="data-restore-preview" ' + (s.loading ? 'disabled' : '') + '>' + (s.loading ? '正在读取…' : '读取备份并预览') + '</button>' +
        '<button class="btn ghost block mt-8" data-act="data-view" data-view="restore">重新选文件</button>' +
        '<button class="btn ghost block mt-8" data-act="data-view" data-view="home">← 返回</button></div>';
      return html;
    }
    if (s.step === 'preview') {
      var p = s.preview || {};
      var d = p.diff || {};
      var inboxDiff = d.inbox || { 'new': 0, 'same': 0, conflict: 0 };
      var filesDiff = d.files || { 'new': 0, 'same': 0, conflict: 0 };
      html += '<div class="card"><div class="card-head"><div><h3 class="card-title">备份内容</h3><p class="card-sub">' + esc(fmtDateTime(p.createdAt)) + (p.encrypted ? ' · 已加密' : ' · 未加密') + (p.appVersion ? ' · 版本 ' + esc(p.appVersion) : '') + '</p></div></div>' +
        '<p class="small">' + esc(dataCountsLine(p.counts || {})) + '</p>' +
        '<p class="tiny muted mt-8">和现在相比：新增 ' + (inboxDiff['new'] || 0) + ' 条记录，有差异 ' + (inboxDiff.conflict || 0) + ' 条；文件新增 ' + (filesDiff['new'] || 0) + ' 个、有差异 ' + (filesDiff.conflict || 0) + ' 个。</p>' +
        (p.warnings && p.warnings.length ? '<div class="notice warn mt-8"><div class="grow">' + p.warnings.map(function (w) { return esc(w); }).join('<br>') + '</div></div>' : '') +
        '</div>';
      html += '<div class="field"><label>恢复方式</label><div class="segmented" role="group" aria-label="恢复方式">' +
        '<button type="button" class="' + (s.mode !== 'replace' ? 'active' : '') + '" data-act="data-restore-mode" data-mode="merge">合并（推荐）</button>' +
        '<button type="button" class="' + (s.mode === 'replace' ? 'active' : '') + '" data-act="data-restore-mode" data-mode="replace">替换全部</button></div>' +
        '<div class="hint">' + (s.mode === 'replace' ? '用备份替换现在的数据；当前数据会先存一份还原点，7 天内可撤销。' : '保留现在的数据，把备份里的内容合进来；已删除的内容不会复活。') + '</div></div>';
      if (p.includesSettings) {
        var changed = (d.settings && d.settings.changed) || [];
        html += '<div class="switch-row"><span class="small">同时采用备份里的设置（分类、提示词、模型地址等，不含密钥）' + (changed.length ? '<div class="tiny muted">有差异的设置：' + esc(changed.join('、')) + '</div>' : '') + '</span><input id="bk-restore-settings" type="checkbox" ' + (s.includeSettings ? 'checked' : '') + '></div>';
      }
      if (s.mode === 'replace' && s.confirmReplace) {
        html += '<div class="notice danger"><div class="grow">替换全部会覆盖现在的数据（当前数据会先保存为还原点）。模型密钥不在备份里，需要重新填写。确定继续吗？<div class="row" style="gap:8px;margin-top:8px"><button class="btn grow" data-act="data-restore-confirm-cancel">取消</button><button class="btn danger grow" data-act="data-restore-run" ' + (s.loading ? 'disabled' : '') + '>确认替换全部</button></div></div></div>';
      } else if (s.mode === 'replace') {
        html += '<button class="btn danger block mt-8" data-act="data-restore-run" ' + (s.loading ? 'disabled' : '') + '>' + (s.loading ? '正在恢复…' : '替换全部并恢复') + '</button>';
      } else {
        html += '<button class="btn primary block mt-8" data-act="data-restore-run" ' + (s.loading ? 'disabled' : '') + '>' + (s.loading ? '正在恢复…' : '合并并恢复') + '</button>';
      }
      if (s.error) html += '<div class="notice danger mt-8" role="alert"><div class="grow">' + esc(s.error) + '</div></div>';
      html += '<button class="btn ghost block mt-8" data-act="data-restore-cancel">取消</button>';
      return html;
    }
    html += '<div class="card"><div class="field"><label>选择备份文件（.dmbackup）</label>' +
      '<input type="file" id="bk-restore-file" class="native-file" accept=".dmbackup,application/octet-stream" tabindex="-1" aria-hidden="true">' +
      '<button type="button" class="btn primary block" data-act="pick-file" data-target="bk-restore-file">选择备份文件</button>' +
      '<div class="hint">支持用「今日大脑」导出的 .dmbackup 备份文件；加密备份需要输入导出时设置的口令。</div></div>' +
      (s.error ? '<div class="notice danger" role="alert"><div class="grow">' + esc(s.error) + '</div></div>' : '') +
      '<button class="btn ghost block mt-8" data-act="data-view" data-view="home">← 返回</button></div>';
    return html;
  }

  function dataSnapshotsHtml(s) {
    var list = state.snapshots || [];
    var html = sheetHeader('自动快照', '<p class="tiny muted">快照只在本机，卸载或换手机会消失；换机请用导出备份。</p>');
    html += '<button class="btn primary block" data-act="data-snapshot-create">立即创建快照</button>';
    if (!list.length) {
      html += '<p class="muted small mt-8">还没有快照。系统每天会自动做一份；也可以现在手动创建。</p>';
    } else {
      list.slice(0, 20).forEach(function (row) {
        var label = row.kind === 'auto' ? '自动快照' : row.kind === 'pre-restore' ? '还原点' : '手动快照';
        html += '<div class="card"><div class="row between top"><div class="grow"><div class="small"><b>' + esc(label) + '</b> · ' + esc(fmtDateTime(row.createdAt)) + '</div><div class="tiny muted">' + esc(dataCountsLine(row.counts || {})) + ' · ' + fmtBytes(row.size || 0) + '</div></div></div>' +
          '<div class="row" style="gap:8px;margin-top:8px"><button class="btn small soft grow" data-act="data-snapshot-restore" data-id="' + esc(row.id) + '">恢复</button><button class="btn small ghost danger-text grow" data-act="data-snapshot-delete" data-id="' + esc(row.id) + '">删除</button></div></div>';
      });
    }
    html += '<button class="btn ghost block mt-8" data-act="data-view" data-view="home">← 返回</button>';
    return html;
  }

  function dataClearHtml(s) {
    var html = sheetHeader('清除全部个人数据？', '<p class="tiny muted">清除后无法恢复，请先想清楚。</p>');
    html += '<div class="card"><p class="small">会删除：</p><ul class="legend-list"><li>记录与收件箱、删除记录</li><li>日报、周报、月报与问答记录</li><li>想学主题、学习计划、深入思考</li><li>AI 对话与操作记录</li><li>个性化设置（AI 名称、性格、提示词、分类、主题等）与模型密钥</li><li>自动快照与还原点、运行日志</li></ul>' +
      '<p class="small mt-8">不会删除：</p><ul class="legend-list"><li>你已经导出的备份文件</li><li>旧手机 / 旧共享文件夹里的原文件</li></ul>' +
      '<div class="notice warn mt-8"><div class="grow">建议先导出备份：<button class="btn-link" data-act="data-view" data-view="export">去导出</button></div></div></div>';
    if (s.step === 'confirm2') {
      html += '<div class="card" role="alertdialog" aria-label="最后确认"><h3 class="card-title">最后确认</h3><p class="small">清除后无法恢复。确定要删除这台手机上的全部个人数据吗？</p><label class="row" style="gap:8px"><input id="bk-clear-ack" type="checkbox"><span class="small">我已经了解，并确认清除</span></label></div>' +
        '<div class="row" style="gap:8px"><button class="btn grow" id="bk-clear-cancel2" data-act="data-view" data-view="home">取消</button><button class="btn danger grow" id="bk-clear-run" data-act="data-clear-run" disabled>清除全部数据</button></div>' +
        (s.error ? '<div class="notice danger mt-8" role="alert"><div class="grow">' + esc(s.error) + '</div></div>' : '');
    } else {
      html += '<div class="row" style="gap:8px"><button class="btn grow" id="bk-clear-cancel" data-act="data-view" data-view="home">取消</button><button class="btn danger grow" data-act="data-clear-next">继续清除</button></div>';
    }
    return html;
  }

  async function savePersonalization(payload, okMsg) {
    try {
      var res = await api('/personalization', { method: 'POST', body: payload });
      state.prefs = res;
      applyTheme();
      render();
      if (okMsg) toast(okMsg);
      return true;
    } catch (e) {
      toast(e.message || '保存失败', true);
      return false;
    }
  }

  async function savePrefsFromForm() {
    var nameEl = document.getElementById('pf-name');
    var extraEl = document.getElementById('pf-extra');
    var sysEl = document.getElementById('pf-system');
    var active = document.querySelector('#pf-personality .chip.active');
    var payload = {
      aiName: nameEl ? nameEl.value.trim() : '',
      extraInstructions: extraEl ? extraEl.value : '',
      systemPrompt: sysEl ? sysEl.value : ''
    };
    if (active && active.dataset.key) payload.personality = active.dataset.key;
    else if (state.prefsDraftPersonality) payload.personality = state.prefsDraftPersonality;
    var ok = await savePersonalization(payload, 'AI 助手设置已保存');
    if (ok) {
      state.prefsDraftPersonality = '';
      render();
    }
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      try {
        var reader = new FileReader();
        reader.onload = function () {
          var dataUrl = String(reader.result || '');
          var comma = dataUrl.indexOf(',');
          resolve(comma >= 0 ? dataUrl.slice(comma + 1) : '');
        };
        reader.onerror = function () { reject(new Error('读取备份数据失败')); };
        reader.readAsDataURL(blob);
      } catch (e) { reject(e); }
    });
  }

  async function runExportBackup() {
    var s = state.sheet;
    if (!s || s.type !== 'data' || s.view !== 'export' || s.loading || s.exporting) return;
    var passEl = document.getElementById('bk-pass');
    var pass2El = document.getElementById('bk-pass2');
    var incEl = document.getElementById('bk-include');
    var unencEl = document.getElementById('bk-unencrypted');
    var riskEl = document.getElementById('bk-risk');
    var password = passEl ? passEl.value : '';
    var password2 = pass2El ? pass2El.value : '';
    var includeSettings = !incEl || incEl.checked;
    var unencrypted = !!(unencEl && unencEl.checked);
    var risk = !!(riskEl && riskEl.checked);
    if (!password) {
      if (!unencrypted || !risk) {
        s.error = '请设置备份口令；或者勾选「不设口令」并确认你了解风险。';
        render();
        return;
      }
    } else {
      if (password.length < 8) { s.error = '备份口令至少 8 位。'; render(); return; }
      if (/^\d+$/.test(password)) { s.error = '备份口令不要只用数字，建议混合字母、数字或符号。'; render(); return; }
      if (password !== password2) { s.error = '两次输入的口令不一样，请再检查一下。'; render(); return; }
    }
    s.loading = true; s.error = '';
    render();
    try {
      var headers = { 'Content-Type': 'application/json' };
      var t = currentToken();
      if (t) headers['X-DailyMind-Token'] = t;
      var res = await fetch('/backup/export', {
        method: 'POST',
        headers: headers,
        body: JSON.stringify({ password: password, includeSettings: includeSettings, allowUnencrypted: unencrypted })
      });
      if (!res.ok) {
        var data = null;
        try { data = await res.json(); } catch (e) { data = null; }
        throw new Error((data && data.error) || '没有导出成功，请稍后再试');
      }
      var blob = await res.blob();
      var counts = {};
      try { counts = JSON.parse(res.headers.get('X-Backup-Counts') || '{}'); } catch (e) { counts = {}; }
      var sha = res.headers.get('X-Backup-Sha256') || '';
      var encrypted = res.headers.get('X-Backup-Encrypted') === '1';
      var now = new Date();
      var pad = function (n) { return String(n).padStart(2, '0'); };
      var fileName = '今日大脑备份-' + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + '-' + pad(now.getHours()) + pad(now.getMinutes()) + '.dmbackup';
      var info = { fileName: fileName, size: blob.size, encrypted: encrypted, sha256: sha, counts: counts, message: '' };
      s.loading = false;
      if (window.DailyMindAndroid && typeof window.DailyMindAndroid.saveFile === 'function') {
        s.pendingResult = info;
        s.exporting = true;
        render();
        var base64 = await blobToBase64(blob);
        window.DailyMindAndroid.saveFile(fileName, base64, 'application/octet-stream');
        return;
      }
      try {
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url; a.download = fileName;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }, 4000);
        info.message = '下载已开始；请确认文件保存在你选择的位置，应用不会自动删除它。';
      } catch (e) {
        info.message = '文件已打包，但这个环境不能直接保存；请在有保存窗口的版本里导出。';
      }
      s.exporting = false;
      s.result = info;
      s.error = '';
      render();
      loadDataStats();
    } catch (e) {
      s.loading = false; s.exporting = false;
      s.error = (e && e.message) || '没有导出成功，请稍后再试';
      render();
    }
  }

  async function runRestorePreview(password) {
    var s = state.sheet;
    if (!s || s.type !== 'data' || s.view !== 'restore' || !s.fileBase64) return;
    s.loading = true; s.error = '';
    render();
    try {
      var res = await api('/backup/preview', { method: 'POST', body: { file: s.fileBase64, password: password || '' } });
      s.loading = false;
      s.step = 'preview';
      s.preview = res;
      s.password = password || '';
      s.mode = 'merge';
      s.includeSettings = false;
      s.confirmReplace = false;
      render();
    } catch (e) {
      s.loading = false;
      if (e.kind === 'password-required') {
        s.step = 'password';
        s.error = '';
      } else {
        s.error = e.message || '读取备份失败';
        if (e.kind === 'bad-password') s.step = 'password';
      }
      render();
    }
  }

  async function onRestoreFilePicked(file) {
    var s = state.sheet;
    if (!s || s.type !== 'data' || s.view !== 'restore' || !file) return;
    if (file.size > 64 * 1024 * 1024) { s.error = '备份文件太大了，无法读取'; render(); return; }
    try {
      var dataUrl = await new Promise(function (resolve, reject) {
        var reader = new FileReader();
        reader.onload = function () { resolve(String(reader.result || '')); };
        reader.onerror = function () { reject(new Error('文件读取失败')); };
        reader.readAsDataURL(file);
      });
      var comma = dataUrl.indexOf(',');
      s.fileBase64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
      s.fileName = file.name || '';
      s.step = 'file';
      s.error = '';
      await runRestorePreview('');
    } catch (e) {
      s.error = (e && e.message) || '文件读取失败';
      render();
    }
  }

  async function runRestore() {
    var s = state.sheet;
    if (!s || s.type !== 'data' || s.view !== 'restore' || s.loading || !s.fileBase64) return;
    var mode = s.mode === 'replace' ? 'replace' : 'merge';
    if (mode === 'replace' && !s.confirmReplace) { s.confirmReplace = true; render(); return; }
    s.loading = true; s.error = '';
    render();
    try {
      var res = await api('/backup/restore', { method: 'POST', body: { file: s.fileBase64, password: s.password || '', mode: mode, includeSettings: !!s.includeSettings } });
      s.loading = false;
      s.result = res;
      s.step = 'result';
      s.confirmReplace = false;
      s.password = '';
      s.fileBase64 = '';
      render();
      await loadToday();
      await loadModel();
      await loadPreferences();
      await loadDataStats();
      refreshCurrent();
    } catch (e) {
      s.loading = false; s.confirmReplace = false;
      s.error = (e && e.message) || '恢复没有完成，原数据没有被改动';
      render();
    }
  }

  async function runUndoRestore() {
    confirmAction('撤销上次恢复？', '数据会回到恢复前的状态；已经导出的备份文件不受影响。', '撤销恢复', async function () {
      await api('/backup/undo', { method: 'POST', body: {} });
      toast('已撤销上次恢复');
      await loadToday();
      await loadModel();
      await loadPreferences();
      await loadDataStats();
      refreshCurrent();
    });
  }

  async function runDataClear() {
    var s = state.sheet;
    if (!s || s.type !== 'data' || s.view !== 'clear') return;
    s.error = '';
    try {
      await api('/data/clear', { method: 'POST', body: { confirm: true } });
      try { localStorage.removeItem('dm_pending_shares'); } catch (e) { /* ignore */ }
      try { localStorage.removeItem(AGENT_PILL_KEY); } catch (e) { /* ignore */ }
      try { localStorage.removeItem(AI_FAB_POS_KEY); } catch (e) { /* ignore */ }
      state.fabPos = null;
      state.modelForm = null;
      state.modelLists = {};
      state.modelListLoading = false;
      state.modelListError = '';
      state.modelListSeq = (state.modelListSeq || 0) + 1;
      state.picker = null;
      try {
        if (window.DailyMindAndroid && typeof window.DailyMindAndroid.commitShares === 'function') {
          window.DailyMindAndroid.commitShares('[]');
        }
      } catch (e) { /* ignore */ }
      state.prefs = null; state.privacy = null; state.model = null; state.dataStats = null;
      state.snapshots = []; state.categoriesData = null;
      state.assistant.open = false; state.assistant.messages = []; state.assistant.conversationId = '';
      state.assistant.pending = null; state.assistant.error = '';
      state.assistant.mode = 'qa'; state.assistant.pageMode = ''; state.assistant.mainMode = 'qa';
      state.assistant.savedPages = {}; state.assistant.savedMain = null;
      state.ask = { question: '', loading: false, result: null, error: '', errorKind: '' };
      state.today = null; state.inbox.items = []; state.inbox.loaded = false; state.reports = null;
      state.actionData = null; state.learning = null;
      state.sheet = null;
      render();
      toast('已清除这台手机上的全部个人数据');
      await loadToday();
      await loadModel();
      await loadPreferences();
      await loadDataStats();
    } catch (e) {
      s.error = (e && e.message) || '没有清除成功，请稍后再试';
      render();
    }
  }

  function collectCategoryDraft() {
    var data = state.categoriesData || { categories: [] };
    var rows = [];
    for (var i = 0; i < (data.categories || []).length; i++) {
      var base = data.categories[i];
      var titleEl = document.getElementById('cat-title-' + i);
      var hintEl = document.getElementById('cat-hint-' + i);
      rows.push({ key: base.key, title: titleEl ? titleEl.value : base.title, hint: hintEl ? hintEl.value : base.hint });
    }
    return rows;
  }

  async function saveCategoriesFromForm() {
    var s = state.sheet;
    var data = state.categoriesData || { categories: [] };
    var rows = collectCategoryDraft();
    s.error = '';
    try {
      if (!rows.length) rows = [{ key: 'cat_' + Math.random().toString(16).slice(2, 8), title: '新分类', hint: '' }];
      var res = await api('/categories', { method: 'POST', body: { categories: rows } });
      state.categoriesData = res;
      s.error = '';
      render();
      toast('分类已保存');
    } catch (e) {
      s.error = e.message || '保存失败，请检查名称和说明';
      render();
    }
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
    var itemTitle = item.title || '记录';
    if ((item.url || item.kind === 'link') && Logic.linkDisplayTitle) {
      itemTitle = linkTitleText(item.title, item.url || '', meta.site || '', '记录');
    }
    var html = sheetHeader(itemTitle,
      '<div class="row wrap gap-6" style="margin-bottom:10px"><span class="badge" data-source="' + esc(item.source) + '">' + esc(sourceLabel(item.source)) + '</span>' +
      (item.kind === 'conversation' ? '<span class="badge accent">对话</span>' : '') +
      (meta.truncated ? '<span class="badge warn">中间内容已截断</span>' : '') +
      '<span class="badge">' + esc(fmtDateTime(item.createdAt)) + '</span>' +
      (item.wanted ? '<span class="badge accent">想学</span>' : '') + '</div>');
    if (meta.contentError && !meta.contentFetched) {
      html += '<div class="notice warn"><div class="grow">这次只存到了标题：' + esc(meta.contentError) + '</div></div>';
    }
    html += '<div class="card">' + (item.kind === 'conversation' ? (conversationTurnsHtml(item.text) || '<div class="pre break">' + esc(item.text || '（这条记录没有正文）') + '</div>') : '<div class="pre break" style="font-size:14px;line-height:1.7">' + esc(item.text || '（这条记录没有正文）') + '</div>') +
      (item.url ? '<div class="row wrap gap-6 mt-8"><span class="tiny muted">来源：' + esc(linkSiteText(meta.site, item.url) || '网页') + '</span>' + openLinkBtnHtml(item.url) + '</div>' : '') + '</div>';

    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">这条记录的总结</h3><p class="card-sub">把全文发给已配置的模型，总结附在这条记录上，原文保留</p></div>' +
      '<button class="btn small soft" data-act="item-summarize" data-id="' + esc(item.id) + '" ' + (state.summarizeLoading ? 'disabled' : '') + '>' + (state.summarizeLoading ? '总结中…' : (meta.aiSummary ? '重新总结' : '总结这条记录')) + '</button></div>';
    if (meta.aiSummary && meta.aiSummary.text) {
      html += '<div class="ai-summary">' + md(meta.aiSummary.text) + '<div class="tiny muted mt-4">' + esc(fmtDateTime(meta.aiSummary.at)) + ' 生成</div></div>';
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
  function newLinkState() {
    return { url: '', title: '', text: '', site: '', error: '', summary: '', summaryError: '', item: null };
  }

  function ensureLinkState(w) {
    if (!w.link) w.link = newLinkState();
    return w.link;
  }

  function openImportWizard() {
    state.sheet = {
      type: 'import', step: 'source', source: '', text: '', zip: '', items: [], result: null, loading: false, error: '', fileName: '',
      link: newLinkState(), linkLoading: false, linkSaving: false,
      detectedSource: '', label: '', stats: null
    };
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

  function knownAppLinkNoticeHtml(url) {
    var type = Logic.appConversationLink ? Logic.appConversationLink(url) : '';
    if (!type) return '';
    return '<div class="notice info app-link-notice"><div class="grow">如需自动采集该 App 完整对话，' +
      '<button type="button" class="btn-link" data-act="open-collection-tutorial" data-type="' + esc(type) + '">查看自建采集教程 →</button></div></div>';
  }

  // 链接卡片只显示站点友好名（如“抖音”）和“打开原链接”，不把带追踪参数的长网址打印出来。
  function linkSiteText(site, url) {
    if (Logic.linkSiteLabel) {
      var label = Logic.linkSiteLabel(site || url || '');
      if (label) return label;
    }
    return String(site || '').trim();
  }

  function openLinkBtnHtml(url) {
    if (!url) return '';
    if (Logic.isHttpLink && !Logic.isHttpLink(url)) return '';
    return '<a class="btn small link-open-btn" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">打开原链接 ↗</a>';
  }

  function linkTitleText(title, url, site, fallback) {
    var out = Logic.linkDisplayTitle ? Logic.linkDisplayTitle(title, url || '', site || '') : String(title || '').trim();
    return out || fallback || '';
  }

  function importWizardHtml() {
    var w = state.sheet;
    var stepIndex = { source: 0, guide: 1, input: 2, preview: 3, result: 4 };
    var titles = {
      source: '导入聊天记录', guide: '怎么导出', input: '选择文件', preview: '预览', result: '导入完成',
      link: '导入链接 / 网页', linkpreview: '预览链接', linkresult: '已保存'
    };
    var isLink = w.step === 'link' || w.step === 'linkpreview' || w.step === 'linkresult';
    var idx = stepIndex[w.step] || 0;
    var headerExtra = isLink
      ? '<p class="tiny muted" style="margin:0 0 8px">读取网页正文，用你自己的模型总结；原文会保存在收件箱。</p>'
      : '<div class="row" style="gap:6px;margin-bottom:10px">' + [0, 1, 2, 3, 4].map(function (i) {
        return '<span class="badge ' + (i <= idx ? 'accent' : '') + '">' + (i + 1) + '</span>';
      }).join('') + '</div>';
    var html = sheetHeader(titles[w.step] || '导入聊天记录', headerExtra);
    if (w.step === 'link') {
      var link = ensureLinkState(w);
      var ls = state.linkSettings || {};
      var lsView = (ls.loaded && Logic.linkSettingsView) ? Logic.linkSettingsView(ls.data || {}) : null;
      html += '<p class="small muted">粘贴一个文章或网页链接（http / https），先读取标题和正文，确认后再保存；读取本身不会改动你的记录。</p>' +
        '<div class="field"><label>网页链接</label><input id="link-url" type="text" value="' + esc(link.url || '') + '" placeholder="https://example.com/article" inputmode="url" autocomplete="off"></div>' +
        (link.error ? '<div class="notice danger" role="alert"><div class="grow">' + esc(link.error) + '</div></div>' : '') +
        '<button type="button" class="btn primary block mt-8" data-act="link-fetch"' + (w.linkLoading ? ' disabled' : '') + '>' + (w.linkLoading ? '正在读取网页…' : '读取链接') + '</button>' +
        (lsView ? '<div class="tiny muted mt-4">得到大脑官方接口：' + esc(lsView.stateText) + '</div>' : '') +
        '<p class="tiny muted mt-4">支持普通网页、DeepSeek 分享对话、抖音视频简介；需要登录或只能在 App 里看的页面可能读不到，读不到时可以把文字贴进「记一条」。</p>' +
        '<button type="button" class="btn ghost block mt-8" data-act="link-back">← 返回</button>';
      return html;
    }
    if (w.step === 'linkpreview') {
      var linkPreview = ensureLinkState(w);
      var chars = linkPreview.text ? String(linkPreview.text).length : 0;
      var previewText = Logic.linkSnippet ? Logic.linkSnippet(linkPreview.text || '', 1200) : String(linkPreview.text || '').slice(0, 1200);
      var previewSite = linkSiteText(linkPreview.site, linkPreview.url) || '网页';
      var previewTitle = linkTitleText(linkPreview.title, linkPreview.url, linkPreview.site, '未命名网页');
      html += '<div class="card"><div class="card-head"><div><h3 class="card-title">' + esc(previewTitle) + '</h3>' +
        '<p class="card-sub">' + esc(previewSite) + ' · 正文约 ' + chars + ' 字</p></div></div>' +
        '<div class="row wrap gap-6" style="margin-bottom:8px">' + openLinkBtnHtml(linkPreview.url) + '</div>' +
        '<div class="link-preview-box">' + esc(previewText) + '</div></div>' +
        (w.error ? '<div class="notice danger" role="alert"><div class="grow">' + esc(w.error) + '</div></div>' : '') +
        '<div class="notice info"><div class="grow">保存时会重新抓取全文并存入收件箱；「保存并总结」会把网页正文发给你配置的模型，总结附在记录上，原文保留。</div></div>' +
        '<button type="button" class="btn primary block mt-8" data-act="link-save" data-summarize="1" ' + (w.linkSaving ? 'disabled' : '') + '>' + (w.linkSaving ? '正在保存…' : '保存并总结') + '</button>' +
        '<button type="button" class="btn block mt-8" data-act="link-save" data-summarize="0" ' + (w.linkSaving ? 'disabled' : '') + '>' + (w.linkSaving ? '请稍候…' : '只保存，不总结') + '</button>' +
        '<button type="button" class="btn ghost block mt-8" data-act="link-back">← 换一个链接</button>';
      return html;
    }
    if (w.step === 'linkresult') {
      var linkDone = w.link || newLinkState();
      var doneItem = linkDone.item || {};
      var summary = String(linkDone.summary || '');
      var summaryError = String(linkDone.summaryError || '');
      var doneUrl = linkDone.url || doneItem.url || '';
      var doneSite = linkSiteText(linkDone.site || (doneItem.meta && doneItem.meta.site) || '', doneUrl) || '网页';
      var doneTitle = linkTitleText(doneItem.title || linkDone.title, doneUrl, linkDone.site || (doneItem.meta && doneItem.meta.site) || '', '网页记录');
      html += '<div class="empty" style="padding:14px 4px 8px"><div class="empty-icon">' + (summary ? '✨' : '✅') + '</div>' +
        '<div class="empty-title">' + (summary ? '已保存并总结' : '已保存到收件箱') + '</div>' +
        '<div class="empty-text">' + (summary ? '总结已附在这条记录上，原文保留。' : (summaryError ? '记录已保存，但总结没成功。' : '之后也可以在记录里再点「总结这条记录」。')) + '</div></div>';
      html += '<div class="card"><div class="card-head"><div><h3 class="card-title">' + esc(doneTitle) + '</h3>' +
        '<p class="card-sub">链接导入 · ' + esc(doneSite) + '</p></div></div>' +
        (summary ? '<div class="ai-summary">' + md(summary) + '</div>' : '') +
        (summaryError ? '<div class="notice warn mt-8"><div class="grow">总结没成功：' + esc(summaryError) + '。记录已保存，可以到收件箱里点「总结这条记录」再试。</div></div>' : '') +
        (doneUrl ? '<div class="row wrap gap-6 mt-8">' + openLinkBtnHtml(doneUrl) + '</div>' : '') +
        (doneItem.id ? '<button type="button" class="btn small mt-8" data-act="link-open-item" data-id="' + esc(doneItem.id) + '">查看这条记录</button>' : '') +
        '</div>' +
        knownAppLinkNoticeHtml(linkDone.url || doneItem.url || '') +
        '<button type="button" class="btn primary block" data-act="link-again">再导入一个链接</button>' +
        '<button type="button" class="btn ghost block mt-8" data-act="close-sheet">完成</button>';
      return html;
    }
    if (w.step === 'source') {
      html += '<p class="small muted">选要导入哪个 App 的聊天记录。</p>' +
        '<div class="row" style="gap:8px"><button class="btn primary grow" data-act="import-source" data-source="deepseek">DeepSeek</button>' +
        '<button class="btn primary grow" data-act="import-source" data-source="grok">Grok</button></div>' +
        '<p class="tiny muted mt-8">一次选一个。导出后在这里选文件，解析时会自动识别是 DeepSeek 还是 Grok 导出，并自动区分新增和重复。</p>' +
        '<button type="button" class="btn block mt-8" data-act="import-link-start">链接 / 网页</button>' +
        '<p class="tiny muted mt-4">或者粘贴一篇网页 / 文章链接，用自己的模型读取正文并总结。</p>' +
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
        '<div class="field"><label>选择文件</label>' +
        '<input type="file" id="import-file" class="native-file" data-import-file accept=".zip,.json,.txt,.md" tabindex="-1" aria-hidden="true">' +
        '<button type="button" class="btn block" data-act="pick-file" data-target="import-file">' + (w.fileName ? '重新选择文件' : '选择文件') + '</button>' +
        '<div class="hint">支持 .zip / .json / .txt / .md；选完会自动读入。</div></div>' +
        '<div class="field"><label>或者粘贴导出的内容</label><textarea id="import-text" style="min-height:120px" placeholder="把导出的 JSON / 文本粘贴到这里">' + esc(w.text || '') + '</textarea></div>' +
        (w.fileName ? '<div class="tiny muted">已选：' + esc(w.fileName) + '</div>' : '') +
        (w.error ? '<div class="notice danger"><div class="grow">' + esc(w.error) + '</div></div>' : '') +
        '<button class="btn primary block mt-8" data-act="import-preview" ' + (w.loading ? 'disabled' : '') + '>' + (w.loading ? '解析中…' : '解析并预览') + '</button>' +
        '<button class="btn ghost block mt-8" data-act="import-back">← 返回</button>';
      return html;
    }
    if (w.step === 'preview') {
      var allItems = w.items || [];
      var view = Logic.importPreviewView
        ? Logic.importPreviewView({ items: allItems, stats: w.stats, limit: 50, source: w.source, detectedSource: w.detectedSource, label: w.label })
        : {
          total: allItems.length,
          newCount: allItems.filter(function (it) { return it.status === 'new'; }).length,
          dupCount: allItems.filter(function (it) { return it.status === 'dup'; }).length,
          failedCount: 0,
          shown: allItems.slice(0, 50),
          shownCount: Math.min(50, allItems.length),
          hiddenCount: Math.max(0, allItems.length - 50),
          note: allItems.length > 50 ? '只显示前 50 条；确认导入仍会导入所有选中的新条目。' : ''
        };
      var chosen = allItems.filter(function (it) { return it && it._selected; });
      var sourceText = w.label || sourceLabel(w.detectedSource || w.source || 'deepseek');
      html += '<div class="notice ' + (view.newCount ? 'info' : 'warn') + '"><div class="grow">共解析 ' + view.total + ' 条 · 新增 ' + view.newCount + ' 条 · 重复 ' + view.dupCount + ' 条 · 失败 ' + view.failedCount + ' 条</div></div>';
      html += '<div class="row wrap gap-6" style="margin-bottom:6px"><span class="badge accent">来源：' + esc(sourceText) + '</span>' +
        (w.detectedSource ? '<span class="badge good">已自动识别</span>' : '') + '</div>';
      if (view.dupCount) {
        html += '<button class="btn small block mt-8" data-act="import-skip-dup">一键跳过重复（' + view.dupCount + ' 条）</button>';
      }
      html += '<div class="source-list" style="margin-top:8px">' + view.shown.map(function (it, i) {
        var badge = it.status === 'dup' ? '<span class="badge warn">重复</span>' : (it.status === 'failed' || it.status === 'error' ? '<span class="badge danger">失败</span>' : '<span class="badge good">新增</span>');
        return '<div class="source-row"><div class="grow"><div class="source-name">' + esc(it.title || '未命名') + ' ' + badge + '</div>' +
          '<div class="muted tiny">' + esc(String(it.preview || '').slice(0, 80)) + '</div></div>' +
          '<input type="checkbox" data-act="import-toggle" data-idx="' + i + '" ' + (it._selected ? 'checked' : '') + '></div>';
      }).join('') + '</div>';
      if (view.note) html += '<div class="notice info" style="margin-top:8px"><div class="grow">' + esc(view.note) + '</div></div>';
      if (w.error) html += '<div class="notice danger"><div class="grow">' + esc(w.error) + '</div></div>';
      html += '<button class="btn primary block mt-8" data-act="import-commit" ' + (w.loading || !chosen.length ? 'disabled' : '') + '>' +
        (w.loading ? '导入中…' : '确认导入 ' + chosen.length + ' 条') + '</button>' +
        '<button class="btn ghost block mt-8" data-act="import-back">← 返回</button>';
      return html;
    }
    var r = w.result || {};
    var resultSource = r.label || sourceLabel(r.source || w.source || 'deepseek');
    html += '<div class="empty" style="padding:14px 4px 8px"><div class="empty-icon">✅</div><div class="empty-title">导入完成</div>' +
      '<div class="empty-text">来源：' + esc(resultSource) + ' · 新增 ' + (r.added || 0) + ' 条，重复跳过 ' + (r.skipped || 0) + ' 条。</div></div>' +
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
      w.items = ((res && res.items) || []).map(function (it) { it._selected = it.status === 'new'; return it; });
      var detected = String((res && (res.detectedSource || res.source)) || '').trim().toLowerCase();
      if (detected === 'deepseek' || detected === 'grok') w.source = detected;
      w.detectedSource = String((res && res.detectedSource) || '').trim().toLowerCase();
      w.label = (res && res.label) || sourceLabel(w.source || 'deepseek');
      w.stats = (res && res.stats && typeof res.stats === 'object') ? res.stats : null;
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
      w.result = {
        added: (res && res.added) || 0,
        skipped: skipped,
        source: w.source || 'deepseek',
        label: w.label || sourceLabel(w.source || 'deepseek'),
        detectedSource: w.detectedSource || '',
        stats: w.stats || null
      };
      w.step = 'result';
      toast('导入完成，新增 ' + ((res && res.added) || 0) + ' 条');
    } catch (e) {
      w.error = humanError(e.message) || e.message;
    }
    w.loading = false;
    render();
    loadToday();
    loadSources();
  }

  async function fetchLinkPreview() {
    var w = state.sheet;
    if (!w || w.type !== 'import' || w.linkLoading) return;
    var link = ensureLinkState(w);
    var input = document.getElementById('link-url');
    var raw = input ? input.value : (link.url || '');
    var normalized = Logic.normalizeLinkUrl ? Logic.normalizeLinkUrl(raw) : String(raw || '').trim();
    link.url = normalized;
    link.error = '';
    if (!normalized) {
      link.error = '先粘贴一个网页链接';
      render();
      return;
    }
    if (Logic.isHttpLink && !Logic.isHttpLink(normalized)) {
      link.error = '只支持 http:// 或 https:// 开头的网页链接';
      render();
      return;
    }
    w.linkLoading = true;
    render();
    try {
      var res = await api('/link/fetch', { method: 'POST', body: { url: normalized } });
      if (state.sheet !== w) return;
      w.linkLoading = false;
      if (res && res.ok) {
        w.link = {
          url: res.url || normalized,
          title: res.title || '',
          text: res.text || '',
          site: res.site || '',
          error: '', summary: '', summaryError: '', item: null
        };
        w.error = '';
        w.step = 'linkpreview';
      } else {
        ensureLinkState(w).error = (res && res.error) || '这个链接抓不到正文（可能是视频或需要登录），可以直接把文字贴进来';
      }
    } catch (e) {
      if (state.sheet !== w) return;
      w.linkLoading = false;
      ensureLinkState(w).error = (e && e.message) ? e.message : '读取链接失败，请稍后再试';
    }
    render();
  }

  async function saveLinkImport(withSummary) {
    var w = state.sheet;
    if (!w || w.type !== 'import' || w.linkSaving) return;
    var link = ensureLinkState(w);
    if (!link.url) {
      w.step = 'link';
      link.error = '先粘贴并读取一个链接';
      render();
      return;
    }
    w.linkSaving = true;
    w.error = '';
    render();
    try {
      var res = await api('/link/import', { method: 'POST', body: { url: link.url, summarize: !!withSummary } });
      if (state.sheet !== w) return;
      w.linkSaving = false;
      if (res && res.ok) {
        w.link.item = res.item || null;
        if (w.link.item && w.link.item.title) w.link.title = w.link.item.title;
        w.link.summary = String(res.summary || '');
        w.link.summaryError = String(res.error || '');
        w.link.error = '';
        w.error = '';
        w.step = 'linkresult';
        render();
        loadToday();
        if (state.tab === 'inbox') loadInbox(true);
        else if (state.inbox && state.inbox.loaded) loadInbox(true);
      } else {
        w.error = (res && res.error) || '保存失败，请稍后再试';
        render();
      }
    } catch (e) {
      if (state.sheet !== w) return;
      w.linkSaving = false;
      w.error = (e && e.message) ? e.message : '保存失败，请稍后再试';
      render();
    }
  }

  function runImportAuto(sourceType) {
    var sid = sourceIdByType(sourceType);
    if (!sid) { toast('还没有配置 ' + sourceLabel(sourceType) + ' 来源，去「采集」添加', true); return; }
    closeSheet();
    collectSource(sid);
  }

  function sourcesSheetHtml() {
    var s = state.sources;
    var standalone = isStandalone();
    var subtitle = standalone
      ? '内置采集开箱即用；自建采集需要在本机自己准备环境，配好后同样能用。'
      : '和 DSH Go 插件共用同一份配置，两边改的是同一份。';
    var html = sheetHeader('采集', '<div class="muted tiny" style="margin-bottom:8px">' + subtitle + '</div>');
    html += clipboardBannerHtml();
    if (!s) {
      html += '<div class="empty"><span class="loading"></span> <span class="muted small">正在读取采集方式…</span></div>';
      html += '<button class="btn ghost block mt-8" data-act="close-sheet">完成</button>';
      return html;
    }
    var sources = s.sources || [];
    html += '<div class="section-label" style="margin-top:6px"><h3>内置采集</h3><span class="tiny muted">默认可用，零配置</span></div>';
    html += builtinCollectionHtml();
    html += '<div class="section-label"><h3>自建采集</h3><span class="tiny muted">App 不内置，看教程自己配</span></div>';
    html += selfBuiltCollectionHtml();
    html += '<details class="adv" data-keep="sources-summary"><summary>每日总结时间（' + esc(s.summaryTime || '12:00') + '）</summary>' +
      '<div class="row" style="gap:8px"><input id="summ-time" type="time" value="' + esc(s.summaryTime || '12:00') + '"><button class="btn small" data-act="summ-time-save">保存</button></div></details>';
    if (!standalone) {
      html += '<button class="btn block mt-8" data-act="collect-all" ' + (state.collecting ? 'disabled' : '') + '>' +
        (state.collecting ? (state.collectingSource ? '正在读 ' + esc(state.collectingSource) + '…' : '导入中…') : '全部立即导入（自动读屏）') + '</button>';
      html += '<button class="btn primary block mt-8" data-act="source-add-open">＋ 添加导入来源</button>';
    }
    html += '<button class="btn ghost block mt-8" data-act="close-sheet">完成</button>';
    return html;
  }

  function clipboardBannerHtml() {
    var p = state.clipboard.pending;
    if (!p) return '';
    var site = Logic.linkSiteLabel ? (Logic.linkSiteLabel(p.url || '') || '网页') : '网页';
    return '<div class="notice info clipboard-banner"><div class="grow">检测到剪贴板链接：<span class="break">' + esc(site) + '</span></div>' +
      '<button type="button" class="btn small primary" data-act="clipboard-import">导入</button>' +
      '<button type="button" class="btn small" data-act="clipboard-ignore">忽略</button></div>';
  }

  function linkSettingsCardHtml() {
    var ls = state.linkSettings || {};
    var view = Logic.linkSettingsView ? Logic.linkSettingsView(ls.data || {}) : { dedaoOfficial: false, getnotePath: '', getnoteAvailable: false, stateText: '' };
    var html = '<details class="adv" data-keep="link-dedao"><summary>得到大脑官方接口（' + esc(view.stateText || '未开启') + '）</summary>';
    if (ls.loading && !ls.loaded) {
      html += '<div class="tiny muted" style="margin-top:8px"><span class="loading"></span> 正在读取设置…</div>';
    } else {
      if (ls.error) html += '<div class="notice warn" style="margin-top:8px"><div class="grow">读取设置失败：' + esc(ls.error) + '</div></div>';
      html += '<div class="switch-row"><span class="small">启用得到大脑官方接口</span><input id="link-dedao-official" type="checkbox" ' + (view.dedaoOfficial ? 'checked' : '') + '></div>' +
        '<div class="field"><label>getnote 路径（可选）</label><input id="link-dedao-path" type="text" value="' + esc(view.getnotePath) + '" placeholder="例如 /system/bin/getnote 或命令名" autocomplete="off"></div>' +
        '<div class="tiny muted">默认关闭。开启后，导入得到大脑链接时优先用官方接口；关闭时照常使用通用网页读取。</div>' +
        '<div class="tiny muted mt-4">' + (view.getnoteAvailable ? '本机检测到 getnote 可用。' : '本机还没检测到 getnote；保存后由后台检查。') + '</div>' +
        '<button type="button" class="btn small primary mt-8" data-act="link-settings-save" ' + (ls.saving ? 'disabled' : '') + '>' + (ls.saving ? '保存中…' : '保存') + '</button>';
    }
    html += '</details>';
    return html;
  }

  function builtinCollectionHtml() {
    var cards = Logic.builtinCollectionCards ? Logic.builtinCollectionCards() : [];
    var html = '';
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i] || {};
      var cardStatus = c.id === 'clipboard' ? (state.clipboard.watch ? '已开启' : '默认关闭，可开') : (c.status || '可用');
      var cardStatusClass = c.id === 'clipboard' ? (state.clipboard.watch ? 'good' : 'warn') : 'good';
      html += '<div class="source-edit-card collection-card" data-card="' + esc(c.id || '') + '">';
      html += '<div class="row between top"><div class="grow"><div class="source-name">' + esc(c.title || '') + '</div>' +
        '<div class="tiny muted">来源：' + esc(c.sourceLabel || '') + '</div></div>' +
        '<span class="badge ' + cardStatusClass + '">' + esc(cardStatus) + '</span></div>';
      if (c.desc) html += '<div class="small muted mt-4">' + esc(c.desc) + '</div>';
      if (c.id === 'import-file') {
        html += '<button type="button" class="btn small primary mt-8" data-act="import-open">导入聊天记录</button>';
      } else if (c.id === 'link') {
        html += '<button type="button" class="btn small primary mt-8" data-act="collection-open-link">粘贴链接</button>';
        html += linkSettingsCardHtml();
      } else if (c.id === 'share') {
        html += '<div class="tiny muted mt-4">在其它 App 里选择「分享」→「每日大脑」即可，内容会自动进入收件箱。</div>';
      } else if (c.id === 'manual') {
        html += '<button type="button" class="btn small primary mt-8" data-act="open-add">记一条</button>';
      } else if (c.id === 'clipboard') {
        html += '<div class="switch-row"><span class="small">开启剪贴板监听</span><input id="clipwatch-toggle" type="checkbox" ' + (state.clipboard.watch ? 'checked' : '') + '></div>';
        html += '<div class="tiny muted">默认关闭；开启后从其它 App 复制链接回到每日大脑时会询问是否导入。</div>';
        if (state.clipboard.explain) {
          html += '<div class="notice info" style="margin-top:8px"><div class="grow">仅在打开今日大脑时检查剪贴板，不后台常驻；只识别 http/https 链接。</div>' +
            '<button type="button" class="btn-link" data-act="clipwatch-explain-ok">知道了</button></div>';
        }
      }
      html += '</div>';
    }
    return html;
  }

  function selfBuiltCollectionHtml() {
    var sources = (state.sources && state.sources.sources) || [];
    var catalog = (state.sources && state.sources.catalog) || [];
    var types = SELF_BUILT_TYPES.slice();
    var html = '';
    for (var i = 0; i < types.length; i++) {
      var type = types[i];
      var meta = null;
      for (var j = 0; j < catalog.length; j++) {
        if (catalog[j] && catalog[j].type === type) { meta = catalog[j]; break; }
      }
      var rows = sources.filter(function (s) {
        if (!s) return false;
        var st = Logic.selfBuiltSourceTypeOf ? Logic.selfBuiltSourceTypeOf(s) : (s.type || s.id || '');
        return st === type;
      });
      html += selfBuiltCardHtml(type, meta, rows);
    }
    var others = sources.filter(function (s) {
      if (!s) return false;
      var st = Logic.selfBuiltSourceTypeOf ? Logic.selfBuiltSourceTypeOf(s) : (s.type || s.id || '');
      return types.indexOf(st) === -1;
    });
    if (others.length) {
      html += '<div class="section-label"><h3 style="font-size:13px">其它来源</h3></div>';
      others.forEach(function (src) { html += sourceRowHtml(src, { available: true }); });
    }
    return html;
  }

  function selfBuiltCardHtml(type, meta, rows) {
    var fallback = selfBuiltMeta(type);
    meta = meta || {};
    var title = fallback.title || meta.title;
    var desc = meta.description || fallback.desc || '';
    var needsVpn = !!meta.needsVpn || !!fallback.needsVpn;
    var standalone = isStandalone();
    var check = state.collectionCheck[type] || null;
    var available = meta ? (meta.available !== false) : !standalone;
    if (!meta || !meta.type) available = !standalone;
    if (check && check.available === true) available = true;
    var standaloneInfo = (meta && meta.standalone && typeof meta.standalone === 'object') ? meta.standalone : {};
    // 软件类型 / 配置类型：接口有就按接口；每张来源配置里填了自定义统称时优先展示
    var typeMeta = (standaloneInfo && (standaloneInfo.softwareCategory || standaloneInfo.configType || standaloneInfo.configTypeLabel)) ? meta : fallback;
    var sourceCustom = '';
    rows.forEach(function (src) {
      if (sourceCustom || !src || !src.meta || !src.meta.standalone) return;
      var c = String(src.meta.standalone.softwareTypeCustom || '').trim();
      if (c) sourceCustom = c;
    });
    var types = Logic.selfBuiltTypes ? Logic.selfBuiltTypes(typeMeta, sourceCustom) : { text: '', dependencySummary: '' };
    var requires = Array.isArray(standaloneInfo.requires) ? standaloneInfo.requires : (Array.isArray(meta.requires) ? meta.requires : []);
    var html = '<div class="source-edit-card selfbuilt-card" data-selfbuilt="' + esc(type) + '">';
    html += '<div class="row between top"><div class="grow"><div class="source-name">' + esc(title) + '</div>' +
      '<div class="tiny muted">来源：' + esc(sourceLabel(type)) + '</div></div>' +
      '<div class="row wrap gap-6">' +
      (needsVpn ? '<span class="badge warn">需 VPN</span>' : '') +
      (available ? '<span class="badge good">已就绪</span>' : '<span class="badge warn">需自建</span>') +
      '</div></div>';
    if (types.text) html += '<div class="small selfbuilt-types">' + esc(types.text) + '</div>';
    if (desc) html += '<div class="small muted mt-4">' + esc(desc) + '</div>';
    var reqText = types.dependencySummary || '';
    if (!reqText && requires.length) {
      reqText = requires.map(function (r) {
        if (r == null) return '';
        if (typeof r === 'object') return String(r.label || r.text || r.key || '').trim();
        return String(Logic.requirementLabel ? Logic.requirementLabel(r) : r).trim();
      }).filter(Boolean).join('、');
    }
    if (reqText) html += '<div class="tiny muted mt-4">需要：' + esc(reqText) + '</div>';
    html += '<div class="row wrap gap-6" style="margin-top:8px">' +
      '<button type="button" class="btn small" data-act="tutorial-open" data-type="' + esc(type) + '">看教程</button>' +
      '<button type="button" class="btn small" data-act="source-check" data-type="' + esc(type) + '"' + (check && check.loading ? ' disabled' : '') + '>' + (check && check.loading ? '检测中…' : '检测环境') + '</button>' +
      (available && !rows.length ? '<button type="button" class="btn small primary" data-act="source-type" data-type="' + esc(type) + '">添加来源</button>' : '') +
      '</div>';
    if (check && check.loading) {
      html += '<div class="tiny muted mt-8"><span class="loading"></span> 正在检测环境…</div>';
    } else if (check) {
      var view = Logic.sourceCheckText ? Logic.sourceCheckText(check) : { ok: !!check.ok, text: check.message || (check.ok ? '已就绪' : '还没就绪') };
      html += '<div class="notice ' + (view.ok ? 'good' : 'warn') + '" style="margin-top:8px"><div class="grow">' + esc(view.text) + '</div></div>';
    }
    rows.forEach(function (src) {
      if (available) html += sourceRowHtml(src, { available: true });
      else html += sourceCompactRowHtml(src);
    });
    html += '</div>';
    return html;
  }

  function sourceCompactRowHtml(src) {
    var name = src.name || src.id || '';
    var last = '';
    if (src.lastOk === true) last = '上次导入 ' + (src.lastFetched || 0) + ' 条 · 新增 ' + (src.lastAdded || 0) + (src.lastAt ? ' · ' + fmtDateTime(src.lastAt) : '');
    else if (src.lastOk === false) last = '上次导入失败：' + (humanError(src.lastError) || '失败');
    else last = '还没有导入过';
    return '<div class="src-form source-compact">' +
      '<div class="row between top"><div class="grow"><div class="source-name">' + esc(name) + '</div>' +
      '<div class="tiny muted">' + esc(last) + (src.enabled === false ? ' · 已停用' : '') + '</div></div>' +
      '<button type="button" class="btn tiny ghost danger-text" data-act="source-delete" data-id="' + esc(src.id) + '">删除</button></div>' +
      '<div class="tiny muted">配置会保留，不会丢失；自建环境就绪后，这里会重新出现「立即导入」和调度设置。</div></div>';
  }

  function sourceRowHtml(src, opts) {
    opts = opts || {};
    if (opts.available !== true && src.available === false) return sourceCompactRowHtml(src);
    var meta = src.meta || {};
    var actionBtn = '<button class="btn tiny" data-act="collect-one" data-id="' + esc(src.id) + '" ' + (state.collecting ? 'disabled' : '') + '>立即导入</button>';
    var html = '<div class="source-edit-card"><div class="row between top"><div class="grow"><div class="source-name">' + esc(src.name || src.id) + '</div>' +
      '<div class="tiny muted">' + esc(meta.title || src.type) + '</div></div>' +
      '<div class="row" style="gap:6px">' + actionBtn +
      '<button class="btn tiny ghost danger-text" data-act="source-delete" data-id="' + esc(src.id) + '">删除</button></div></div>';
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
      '<div class="field"><label>调度方式</label>' +
      customSelectHtml('srcmode-' + src.id, [['interval', '每隔 N 小时'], ['daily', '每天一次'], ['days', '每隔 N 天']], src.scheduleMode, '调度方式') + '</div>' +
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
      '<div class="field"><label>调度方式</label>' +
      customSelectHtml('ns-mode', [['interval', '每隔 N 小时'], ['daily', '每天一次'], ['days', '每隔 N 天']], 'daily', '调度方式') + '</div>' +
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

  function tutorialSheetHtml() {
    var s = state.sheet;
    var type = s.source || '';
    var meta = tutorialMetaFor(type);
    var check = state.collectionCheck[type] || null;
    var headerExtra = '<div class="row wrap gap-6" style="margin-bottom:8px"><span class="badge warn">需自建</span>' +
      (meta.needsVpn ? '<span class="badge warn">需 VPN</span>' : '') +
      '<span class="badge">' + esc(meta.title) + '</span></div>';
    var html = sheetHeader(s.title || (meta.title + ' 自建采集教程'), headerExtra);
    if (s.loading) {
      html += '<div class="empty"><span class="loading"></span> <span class="muted small">正在读取教程…</span></div>';
    } else if (s.error) {
      html += '<div class="notice warn"><div class="grow">' + esc(s.error) + '</div></div>';
    } else if (!s.markdown) {
      html += '<div class="empty"><div class="empty-title">教程还没准备好</div><div class="empty-text">可以先点下面的「检测环境」看看缺什么。</div></div>';
    } else {
      html += '<div class="tutorial-md">' + (Logic.tutorialHtml ? Logic.tutorialHtml(s.markdown) : esc(s.markdown)) + '</div>';
    }
    html += '<div class="card" style="margin-top:12px"><div class="row between top"><div class="grow"><div class="source-name">检测环境</div>' +
      '<div class="tiny muted">检查这台手机是否已经满足这个自建来源的条件。</div></div>' +
      '<button type="button" class="btn small primary" data-act="source-check" data-type="' + esc(type) + '"' + (check && check.loading ? ' disabled' : '') + '>' + (check && check.loading ? '检测中…' : '检测环境') + '</button></div>';
    if (check && check.loading) {
      html += '<div class="tiny muted mt-8"><span class="loading"></span> 正在检测环境…</div>';
    } else if (check) {
      var view = Logic.sourceCheckText ? Logic.sourceCheckText(check) : { ok: !!check.ok, text: check.message || (check.ok ? '已就绪' : '还没就绪') };
      html += '<div class="notice ' + (view.ok ? 'good' : 'warn') + '" style="margin-top:8px"><div class="grow">' + esc(view.text) + '</div></div>';
    }
    html += '</div>';
    html += '<button type="button" class="btn primary block mt-8" data-act="tutorial-back">← 返回采集</button>';
    html += '<button type="button" class="btn ghost block mt-8" data-act="close-sheet">关闭</button>';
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
      inner += '<div class="a">' + md(t.answer || '（没有回答内容）') + '</div>';
    }
    inner += '<div class="meta">' + esc(fmtDateTime(t.at)) + '</div>';
    return '<div class="thinking-turn">' + inner + '</div>';
  }

  function relatedHtml(related) {
    if (!related || !related.length) return '';
    return '<details class="card" style="padding:10px 13px"><summary>生成时参考的原始记录（' + related.length + '）</summary>' + related.map(function (it) {
      return '<div class="section-item"><div class="t">' + esc(linkTitleText(it.title, it.url || '', (it.meta && it.meta.site) || '', '')) + '</div><div class="s muted">' + esc(it.label || sourceLabel(it.source)) + ' · ' + esc(String(it.text || '').slice(0, 100)) + '</div></div>';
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
      (draft.summary ? '<div class="small muted" style="margin-top:4px">' + md(draft.summary) + '</div>' : '') +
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
    // 悬浮球刚被拖动过：吞掉这次松手产生的 click，避免误触打开助手/收起/展开
    if (state.fabSuppressClick && el.closest && el.closest('#ai-fab-root')) {
      state.fabSuppressClick = false;
      return;
    }
    var act = el.dataset.act;
    if (act === 'sheet-backdrop' && e.target !== el) return;
    if (act === 'picker-close') { closePicker(); return; }
    if (act === 'picker-pick') { pickPickerValue(el.dataset.value || ''); return; }
    if (act === 'open-picker') { openSelectPicker(el.dataset.target || '', el.dataset.title || ''); return; }
    if (act === 'pick-file') { pickNativeFile(el.dataset.target || ''); return; }
    if (act === 'model-list-refresh') { refreshModelList(); return; }
    if (act === 'model-pick-name') { pickModelName(el.dataset.name || ''); return; }
    if (act === 'tab') { switchTab(el.dataset.tab); return; }
    if (act === 'sheet-backdrop' || act === 'close-sheet' || act === 'plan-discard' || act === 'confirm-cancel') { closeSheet(); return; }
    if (act === 'open-assistant') { openAssistant(); return; }
    if (act === 'agent-back') { agentHeaderBack(); return; }
    if (act === 'agent-close') { closeAssistant(); return; }
    if (act === 'agent-pill-behavior') { setAgentPillBehavior(el.dataset.value || 'inline'); return; }
    if (act === 'agent-history') {
      state.assistant.showHistory = !state.assistant.showHistory;
      state.assistant.delConfirm = '';
      state.assistant.clearConfirm = false;
      state.assistant.stick = !state.assistant.showHistory;
      renderAssistant();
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
    if (act === 'agent-del-cancel') { state.assistant.delConfirm = ''; renderAssistant(); return; }
    if (act === 'agent-clear-ask') { state.assistant.clearConfirm = true; state.assistant.delConfirm = ''; renderAssistant(); return; }
    if (act === 'agent-clear-cancel') { state.assistant.clearConfirm = false; renderAssistant(); return; }
    if (act === 'agent-clear-confirm') { doAgentClearConversations(true); return; }
    if (act === 'ai-fab-hide') { setAiFabHidden(true); return; }
    if (act === 'ai-fab-show') { setAiFabHidden(false); return; }
    if (act === 'open-add') { openSheet({ type: 'add' }); return; }
    if (act === 'open-settings') { state.modelTest = null; resetModelFormUi(); openSheet({ type: 'settings' }); loadModel(); return; }
    if (act === 'refresh-today') { loadToday(); return; }
    if (act === 'gen-today') { generateDaily(); return; }
    if (act === 'copy-error') { copyText(sanitizeError(el.dataset.text), el); return; }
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
    if (act === 'add-paste-clipboard') { pasteClipboardToAdd(); return; }
    if (act === 'add-link-open') {
      var addUrlEl = document.getElementById('add-url');
      var addRaw = addUrlEl ? addUrlEl.value : '';
      var addUrl = Logic.normalizeLinkUrl ? Logic.normalizeLinkUrl(addRaw) : String(addRaw || '').trim();
      if (!addUrl) { toast('先在链接框里粘贴一个网页地址', true); return; }
      openLinkImport(addUrl);
      fetchLinkPreview();
      return;
    }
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
    if (act === 'import-link-start') {
      if (state.sheet && state.sheet.type === 'import') {
        state.sheet.link = newLinkState();
        state.sheet.linkLoading = false;
        state.sheet.linkSaving = false;
        state.sheet.error = '';
        state.sheet.step = 'link';
        render();
        loadLinkSettings();
      }
      return;
    }
    if (act === 'link-fetch') { fetchLinkPreview(); return; }
    if (act === 'link-save') { saveLinkImport(el.dataset.summarize === '1'); return; }
    if (act === 'link-back') {
      if (state.sheet && state.sheet.type === 'import') {
        if (state.sheet.step === 'linkpreview') {
          state.sheet.step = 'link';
          state.sheet.error = '';
          if (state.sheet.link) state.sheet.link.error = '';
        } else {
          state.sheet.step = 'source';
          state.sheet.error = '';
        }
        render();
      }
      return;
    }
    if (act === 'link-again') {
      if (state.sheet && state.sheet.type === 'import') {
        state.sheet.link = newLinkState();
        state.sheet.linkLoading = false;
        state.sheet.linkSaving = false;
        state.sheet.error = '';
        state.sheet.step = 'link';
        render();
      }
      return;
    }
    if (act === 'link-open-item') { openItem(el.dataset.id || ''); return; }
    if (act === 'scroll-summary') {
      var summaryEl = document.getElementById('today-summary');
      if (summaryEl && typeof summaryEl.scrollIntoView === 'function') {
        summaryEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }
    if (act === 'collection-open-link') { openLinkImport(''); return; }
    if (act === 'link-settings-save') { saveLinkSettings(); return; }
    if (act === 'clipboard-import') { clipboardImportPending(); return; }
    if (act === 'clipboard-ignore') { clipboardIgnorePending(); return; }
    if (act === 'clipwatch-explain-ok') { state.clipboard.explain = false; render(); return; }
    if (act === 'tutorial-open') { openTutorial(el.dataset.type || ''); return; }
    if (act === 'tutorial-back') { openCollectionPanel(); return; }
    if (act === 'source-check') { checkSourceEnvironment(el.dataset.type || ''); return; }
    if (act === 'open-collection-tutorial') { openTutorial(el.dataset.type || ''); return; }
    if (act === 'open-sources') { openCollectionPanel(); return; }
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
    if (act === 'model-provider') { chooseModelProvider(el.dataset.id || ''); return; }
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
    if (act === 'open-prefs') { openPrefsSheet(); return; }
    if (act === 'prefs-save') { savePrefsFromForm(); return; }
    if (act === 'prefs-personality') {
      if (state.sheet && state.sheet.type === 'prefs') {
        state.prefsDraftPersonality = el.dataset.key || 'warm';
        render();
      }
      return;
    }
    if (act === 'prefs-theme') { savePersonalization({ theme: el.dataset.theme || 'system' }, '主题已切换'); return; }
    if (act === 'prefs-reset-prompt') {
      confirmAction('恢复默认提示词？', '你写的额外要求、完整提示词和性格偏好会恢复成默认值；其他设置不受影响。', '恢复默认', async function () {
        await savePersonalization({ resetPrompt: true }, '已恢复默认提示词');
        openPrefsSheet();
      });
      return;
    }
    if (act === 'prefs-toggle-ai') {
      var wantOn = !!el.checked;
      if (wantOn) {
        api('/privacy', { method: 'POST', body: { aiEnabled: true } })
          .then(function (res) { state.privacy = res; render(); toast('AI 助手已开启'); })
          .catch(function (err) { toast('保存失败：' + err.message, true); render(); });
      } else {
        el.checked = true;
        state.prefsAiOffConfirm = true;
        render();
      }
      return;
    }
    if (act === 'prefs-ai-off-cancel') { state.prefsAiOffConfirm = false; render(); return; }
    if (act === 'prefs-ai-off-confirm') {
      api('/privacy', { method: 'POST', body: { aiEnabled: false } })
        .then(function (res) { state.prefsAiOffConfirm = false; state.privacy = res; render(); toast('AI 助手已关闭'); })
        .catch(function (err) { toast('保存失败：' + err.message, true); render(); });
      return;
    }
    if (act === 'prefs-consent') {
      api('/privacy', { method: 'POST', body: { aiConsent: true, aiEnabled: true } })
        .then(function (res) { state.privacy = res; render(); toast('已确认，可以开始使用 AI 了'); })
        .catch(function (err) { toast('保存失败：' + err.message, true); });
      return;
    }
    if (act === 'prefs-revoke-consent') {
      confirmAction('收回 AI 数据使用确认？', '收回后，生成总结、问今天和 AI 助手等需要联网的功能会暂停，直到你再次确认；本地数据不受影响。', '收回确认', async function () {
        var res = await api('/privacy', { method: 'POST', body: { aiConsent: false } });
        state.privacy = res;
        render();
        toast('已收回确认');
      });
      return;
    }
    if (act === 'prefs-scope') {
      var scopeKey = el.dataset.key || '';
      var accessBody = { aiAccess: {} };
      accessBody.aiAccess[scopeKey] = !!el.checked;
      api('/privacy', { method: 'POST', body: accessBody })
        .then(function (res) { state.privacy = res; render(); toast(el.checked ? '已开启这项访问' : '已关闭这项访问'); })
        .catch(function (err) { toast('保存失败：' + err.message, true); render(); });
      return;
    }
    if (act === 'open-homecards') { state.sheet = { type: 'homecards' }; render(); return; }
    if (act === 'homecard-visible') {
      var hk = el.dataset.key || '';
      var curP = (state.prefs && state.prefs.personalization) || {};
      var hidden = Array.isArray(curP.homeHidden) ? curP.homeHidden.slice() : [];
      var at = hidden.indexOf(hk);
      if (el.checked) { if (at !== -1) hidden.splice(at, 1); }
      else if (at === -1 && hk !== 'progress') hidden.push(hk);
      savePersonalization({ homeHidden: hidden }, '');
      return;
    }
    if (act === 'homecard-move') {
      var mk = el.dataset.key || '';
      var dir = Number(el.dataset.dir) || 0;
      var curOrder = (state.prefs && state.prefs.personalization) || {};
      var order = (Array.isArray(curOrder.homeCards) && curOrder.homeCards.length) ? curOrder.homeCards.slice() : ['progress', 'summary', 'ask', 'review'];
      var pos = order.indexOf(mk);
      var targetPos = pos + dir;
      if (pos !== -1 && targetPos >= 0 && targetPos < order.length) {
        order[pos] = order[targetPos];
        order[targetPos] = mk;
        savePersonalization({ homeCards: order }, '');
      }
      return;
    }
    if (act === 'open-categories') { state.sheet = { type: 'categories', error: '' }; render(); loadPreferences(); return; }
    if (act === 'cat-add') {
      var cd = state.categoriesData || { categories: [] };
      var list = collectCategoryDraft();
      if (list.length >= 6) { toast('分类最多 6 个', true); return; }
      list.push({ key: 'cat_' + Math.random().toString(16).slice(2, 8), title: '新分类', hint: '' });
      state.categoriesData = Object.assign({}, cd, { categories: list });
      state.skipInputRestore = true;
      render();
      return;
    }
    if (act === 'cat-delete') {
      var di = Number(el.dataset.idx);
      var cd2 = state.categoriesData || { categories: [] };
      var list2 = collectCategoryDraft();
      if (list2.length <= 1) { toast('至少保留一个分类', true); return; }
      list2.splice(di, 1);
      state.categoriesData = Object.assign({}, cd2, { categories: list2 });
      state.skipInputRestore = true;
      render();
      return;
    }
    if (act === 'cat-save') { saveCategoriesFromForm(); return; }
    if (act === 'cat-reset') {
      confirmAction('恢复默认分类？', '分类会恢复成默认的 5 个；已经生成的日报和待办不会改变，之后的总结按默认分类整理。', '恢复默认', async function () {
        var defaults = (state.categoriesData && state.categoriesData.defaults) || [];
        var res = await api('/categories', { method: 'POST', body: { categories: defaults } });
        state.categoriesData = res;
        state.sheet = { type: 'categories', error: '' };
        render();
        toast('已恢复默认分类');
      });
      return;
    }
    if (act === 'open-privacy') {
      state.sheet = { type: 'privacy' };
      render();
      if (!(state.privacy && state.privacy.notice)) loadPreferences();
      return;
    }
    if (act === 'open-data') { openDataSheet(); return; }
    if (act === 'data-view') {
      var view = el.dataset.view || 'home';
      if (view === 'home') { state.sheet = { type: 'data', view: 'home', error: '', loading: false }; render(); loadDataStats(); return; }
      if (view === 'export') { state.sheet = { type: 'data', view: 'export', error: '', loading: false }; render(); return; }
      if (view === 'restore') { state.sheet = { type: 'data', view: 'restore', step: 'file', error: '', loading: false }; render(); return; }
      if (view === 'snapshots') { state.sheet = { type: 'data', view: 'snapshots', error: '', loading: false }; render(); loadDataStats(); loadSnapshots(); return; }
      if (view === 'clear') { state.sheet = { type: 'data', view: 'clear', step: 'confirm1', error: '', loading: false }; render(); return; }
      return;
    }
    if (act === 'data-undo') { runUndoRestore(); return; }
    if (act === 'data-export-run') { runExportBackup(); return; }
    if (act === 'data-restore-preview') {
      var passEl = document.getElementById('bk-restore-pass');
      runRestorePreview(passEl ? passEl.value : '');
      return;
    }
    if (act === 'data-restore-mode') {
      if (state.sheet && state.sheet.type === 'data') {
        state.sheet.mode = el.dataset.mode === 'replace' ? 'replace' : 'merge';
        state.sheet.confirmReplace = false;
        var incEl = document.getElementById('bk-restore-settings');
        if (incEl) state.sheet.includeSettings = !!incEl.checked;
        render();
      }
      return;
    }
    if (act === 'data-restore-run') {
      if (state.sheet && state.sheet.type === 'data') {
        var incEl2 = document.getElementById('bk-restore-settings');
        if (incEl2) state.sheet.includeSettings = !!incEl2.checked;
        runRestore();
      }
      return;
    }
    if (act === 'data-restore-confirm-cancel') {
      if (state.sheet) { state.sheet.confirmReplace = false; render(); }
      return;
    }
    if (act === 'data-restore-cancel') { state.sheet = { type: 'data', view: 'restore', step: 'file', error: '', loading: false }; render(); return; }
    if (act === 'data-snapshot-create') {
      api('/backup/snapshot', { method: 'POST', body: {} })
        .then(function (res) { state.snapshots = res.snapshots || []; render(); loadDataStats(); toast('快照已创建'); })
        .catch(function (err) { toast('创建失败：' + err.message, true); });
      return;
    }
    if (act === 'data-snapshot-restore') {
      var sid = el.dataset.id || '';
      confirmAction('从这个快照恢复？', '当前数据会先另存为还原点，7 天内可以撤销；模型密钥不受影响。', '恢复', async function () {
        await api('/backup/snapshot/restore', { method: 'POST', body: { id: sid } });
        toast('已从快照恢复');
        await loadToday();
        await loadModel();
        await loadPreferences();
        await loadDataStats();
        state.sheet = { type: 'data', view: 'snapshots', error: '', loading: false };
        render();
        loadSnapshots();
      });
      return;
    }
    if (act === 'data-snapshot-delete') {
      var did = el.dataset.id || '';
      confirmAction('删除这个快照？', '删除后不能恢复；不影响当前数据。', '删除', async function () {
        await api('/backup/snapshot/delete', { method: 'POST', body: { id: did } });
        toast('快照已删除');
        state.sheet = { type: 'data', view: 'snapshots', error: '', loading: false };
        render();
        loadSnapshots();
        loadDataStats();
      });
      return;
    }
    if (act === 'data-clear-next') {
      if (state.sheet) { state.sheet.step = 'confirm2'; state.sheet.error = ''; render(); }
      return;
    }
    if (act === 'data-clear-run') {
      var ack = document.getElementById('bk-clear-ack');
      if (!ack || !ack.checked) { toast('请先勾选「我已经了解，并确认清除」', true); return; }
      runDataClear();
      return;
    }
  });

  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t && t.id === 'bk-restore-file') {
      onRestoreFilePicked(t.files && t.files[0]);
      return;
    }
    if (t && t.id === 'bk-clear-ack') {
      var clearBtn = document.getElementById('bk-clear-run');
      if (clearBtn) clearBtn.disabled = !t.checked;
      return;
    }
    if (t && t.matches && t.matches('input[data-import-file]')) {
      readImportFile(t.files && t.files[0]);
      return;
    }
    var id = e.target && e.target.id;
    if (id === 'report-date') {
      fetchReport(state.reportType, e.target.value);
    } else if (id === 'ask-question') {
      state.ask.question = e.target.value;
    } else if (id === 'set-model-select') {
      // 模型下拉切换时，同步到「高级」里的模型名输入（保存时以模型名为准）
      var modelNameEl = document.getElementById('set-name');
      if (modelNameEl) modelNameEl.value = e.target.value;
      if (state.modelForm) state.modelForm.name = e.target.value;
    } else if (id === 'clipwatch-toggle') {
      var wantWatch = !!e.target.checked;
      if (wantWatch) {
        if (!state.clipboard.watch) {
          if (!setClipboardWatch(true)) {
            render();
            syncClipwatchToggleDom();
            return;
          }
          var explained = false;
          try { explained = localStorage.getItem(CLIPWATCH_EXPLAIN_KEY) === '1'; } catch (err) { explained = false; }
          if (!explained) {
            state.clipboard.explain = true;
            try { localStorage.setItem(CLIPWATCH_EXPLAIN_KEY, '1'); } catch (err) { /* ignore */ }
          }
          toast('剪贴板监听已开启');
        }
      } else if (state.clipboard.watch) {
        if (setClipboardWatch(false)) toast('剪贴板监听已关闭');
      }
      render();
      syncClipwatchToggleDom();
    }
  });

  document.addEventListener('input', function (e) {
    var id = e.target && e.target.id;
    if (id === 'inbox-search') onSearchInput(e.target.value);
    else if (id === 'think-text') state.thinkText = e.target.value;
    else if (id === 'ask-question') state.ask.question = e.target.value;
    else if (id === 'agent-input') state.assistant.input = e.target.value;
    else if (id === 'set-name') { if (state.modelForm) state.modelForm.name = String(e.target.value || '').trim(); }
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
    if (state.picker) { closePicker(); return true; }
    if (state.sheet) { closeSheet(); return true; }
    if (state.assistant.open) { agentHeaderBack(); return true; }
    var result = Logic.backAction ? Logic.backAction({ sheetOpen: !!state.sheet, tab: state.tab }) : 'exit';
    if (result === 'close-sheet') { closeSheet(); return true; }
    if (result === 'switch-today') { switchTab('today'); return true; }
    return false;
  };

  window.__dshSharePing = function () { consumeNativeShares(); };

  // 原生侧在 App 回到前台、且剪贴板监听已开启时回调：只接受 http/https 链接；纯文本不会触发。
  window.__dmClipboard = function (url) { clipboardOffer(url); };

  window.__dmSaveFileResult = function (ok, message) {
    var s = state.sheet;
    if (!s || s.type !== 'data' || s.view !== 'export') {
      if (ok) toast(message || '已保存');
      return;
    }
    if (s.exporting || s.loading) {
      s.exporting = false;
      if (ok) {
        var info = Object.assign({}, s.pendingResult || {}, { message: message || '备份已保存到你选择的位置，不会被自动删除。' });
        s.result = info;
        s.pendingResult = null;
        s.error = '';
        toast('备份已导出');
      } else {
        s.error = message || '没有保存成功，请再试一次';
      }
      render();
      loadDataStats();
    }
  };

  window.addEventListener('online', function () {
    state.online = true;
    render();
  });
  window.addEventListener('offline', function () {
    state.online = false;
    render();
  });
  try {
    if (window.matchMedia) {
      var themeMq = window.matchMedia('(prefers-color-scheme: dark)');
      if (themeMq.addEventListener) themeMq.addEventListener('change', function () { applyTheme(); });
    }
  } catch (e) { /* ignore */ }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    syncClipboardWatchFromNative();
    consumeNativeShares();
    refreshCurrent();
  });

  function onViewRendered() {
    updateChipFade();
  }

  function loadAppPrefs() {
    try { state.assistant.fabHidden = localStorage.getItem(AGENT_FAB_KEY) === '1'; } catch (e) { /* 默认显示 */ }
    loadAiFabPos();
  }

  function init() {
    state.online = (typeof navigator === 'undefined' || navigator.onLine !== false);
    applyTheme();
    loadAppPrefs();
    loadClipboardPrefs();
    initAiFabDrag();
    render();
    onViewRendered();
    loadToday();
    loadModel();
    loadPreferences();
    loadLinkSettings();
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
