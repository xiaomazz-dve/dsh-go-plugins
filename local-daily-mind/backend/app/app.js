/* 每日大脑 · 独立应用前端（由本机 Python 后台提供） */
(function () {
  'use strict';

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
    inbox: { q: '', source: '', items: [], total: 0, totalAll: 0, offset: 0, hasMore: false, sources: [], loaded: false, loading: false, error: '' },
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
    thinkMode: 'followup',
    thinkText: '',
    thinkLoading: false,
    model: null,
    modelTest: null,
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

  async function api(path, opts) {
    opts = opts || {};
    var init = { method: opts.method || 'GET', headers: {} };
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
      throw err;
    }
    return data;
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
        limit: '40',
        offset: String(state.inbox.offset || 0)
      });
      var data = await api('/inbox?' + params.toString());
      if (seq !== inboxSeq) return;
      state.inbox.items = reset ? data.items : state.inbox.items.concat(data.items);
      state.inbox.total = data.total;
      state.inbox.totalAll = data.totalAll;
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
    render();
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
      if (!res.ok) toast('模型没答上：' + (res.error || '未知错误'), true);
      else toast('已保存这次思考');
    } catch (e) {
      toast('深入思考失败：' + e.message, true);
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
      toast('生成失败：' + e.message, true);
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
      toast('生成失败：' + e.message, true);
    }
    state.generating = false;
    render();
  }

  async function submitManualAdd() {
    var textEl = document.getElementById('add-text');
    var titleEl = document.getElementById('add-title');
    var urlEl = document.getElementById('add-url');
    var text = textEl ? textEl.value.trim() : '';
    var title = titleEl ? titleEl.value.trim() : '';
    var url = urlEl ? urlEl.value.trim() : '';
    if (!text && !url) { toast('写点什么再存', true); return; }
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
    state.sheet = { type: 'plan', loading: true, draft: null, related: [], topic: spec, error: '' };
    render();
    try {
      var res = await api('/plan/generate', { method: 'POST', body: { topic: spec.title, goal: spec.goal || '', why: spec.why || '', topicId: spec.topicId || '', origin: spec.origin || [] } });
      state.sheet.loading = false;
      state.sheet.related = res.related || [];
      if (res.ok) state.sheet.draft = res.draft;
      else state.sheet.error = res.error || '模型没有生成计划';
    } catch (e) {
      state.sheet.loading = false;
      state.sheet.error = e.message;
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

  async function saveSettings(withTest) {
    var baseEl = document.getElementById('set-base');
    var nameEl = document.getElementById('set-name');
    var keyEl = document.getElementById('set-key');
    var authEl = document.getElementById('set-auth');
    var maxEl = document.getElementById('set-maxtokens');
    var tempEl = document.getElementById('set-temp');
    var thinkingEl = document.getElementById('set-thinking');
    var clearEl = document.getElementById('set-clear');
    var payload = {
      baseUrl: baseEl ? baseEl.value.trim() : '',
      name: nameEl ? nameEl.value.trim() : '',
      auth: authEl ? authEl.value : 'auto',
      maxTokens: Number(maxEl ? maxEl.value : 2000) || 2000,
      temperature: Number(tempEl ? tempEl.value : 0.3) || 0.3,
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
          toast(result.ok ? '连接正常' : '连接失败：' + (result.error || ''), !result.ok);
        } catch (e) {
          state.modelTest = { ok: false, error: e.message };
          toast('测试失败：' + e.message, true);
        }
        render();
      } else {
        toast('模型设置已保存');
      }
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

  async function ingestShare(share) {
    var text = String(share && share.text || '').trim();
    if (!text) return false;
    var subject = String(share.subject || '').trim();
    var urlMatch = text.match(/https?:\/\/[^\s]+/);
    var title = subject || text.split(/\n/)[0].slice(0, 60);
    var item = {
      source: 'share',
      kind: urlMatch && text.length < 300 ? 'link' : 'note',
      title: title,
      text: text,
      url: urlMatch ? urlMatch[0] : ''
    };
    try {
      await api('/ingest', { method: 'POST', body: item });
      toast('已从分享存进收件箱');
      return true;
    } catch (e) {
      var queue = getLocalShares();
      queue.push(Object.assign({}, item, { at: new Date().toISOString() }));
      saveLocalShares(queue);
      return false;
    }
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
        for (var i = 0; i < shares.length; i++) {
          var ok = await ingestShare(shares[i]);
          changed = changed || ok;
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
    var active = document.activeElement;
    var activeId = active && active.id ? active.id : '';
    var selStart = active && typeof active.selectionStart === 'number' ? active.selectionStart : null;
    var prevTab = state._renderedTab;
    var scrollY = window.scrollY;
    var prevSheetKey = state._renderedSheetKey;
    var oldSheet = document.querySelector('.sheet');
    var oldSheetScroll = oldSheet ? oldSheet.scrollTop : 0;

    var sub = document.getElementById('header-sub');
    if (sub) sub.textContent = headerSubtitle();
    var tabs = document.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].classList.toggle('active', tabs[i].dataset.tab === state.tab);
    }

    view.innerHTML = viewHtml();
    var sheetKey = state.sheet ? sheetKeyOf(state.sheet) : '';
    sheetRoot.innerHTML = state.sheet ? sheetHtml() : '';
    state._renderedSheetKey = sheetKey;
    state._renderedTab = state.tab;

    var newSheet = document.querySelector('.sheet');
    if (newSheet && sheetKey && sheetKey === prevSheetKey) newSheet.scrollTop = oldSheetScroll;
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

  function todayHtml() {
    var t = state.today;
    if (!t) {
      if (state.todayError) {
        return '<div class="card empty"><div class="empty-icon">⚠️</div><div class="empty-title">读取失败</div><div class="empty-text">' + esc(state.todayError) + '</div><button class="btn primary" data-act="refresh-today">重试</button></div>';
      }
      return '<div class="card empty"><span class="loading"></span> <span class="muted small">正在读取今天的记录…</span></div>';
    }
    var daily = t.daily;
    var html = '<div class="page-title"><h2>今日</h2><span class="date">' + esc(fmtDateCN(t.date)) + ' · 共 ' + (t.counts.today || 0) + ' 条新记录</span></div>';
    if (t.failedSources && t.failedSources.length) {
      html += '<div class="notice warn"><span>⚠️</span><div class="grow">来源采集失败：' + t.failedSources.map(function (s) {
        return '<b>' + esc(s.label || sourceLabel(s.source)) + '</b>' + (s.error ? '（' + esc(s.error) + '）' : '');
      }).join('、') + '</div></div>';
    }
    if (state.todayError) html += '<div class="notice danger"><div class="grow">刷新失败：' + esc(state.todayError) + '</div></div>';

    html += '<div class="card hero">';
    if (daily) {
      html += '<div class="card-head"><div><h3 class="card-title">今天的总结</h3><p class="card-sub">' + esc(fmtDateTime(daily.generatedAt)) + ' · ' + (daily.itemCount || 0) + ' 条记录</p></div><button class="btn-link" data-act="gen-today" ' + (state.generating ? 'disabled' : '') + '>' + (state.generating ? '生成中…' : '重新生成') + '</button></div>';
      if (daily.error) html += '<div class="notice warn"><div class="grow">模型生成失败：' + esc(daily.error) + '。下面已按来源列出原始记录。</div></div>';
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

    html += '<div class="card"><div class="card-head"><div><h3 class="card-title">回顾</h3><p class="card-sub">最近 7 天里值得回看的，最多 3 条</p></div></div>';
    if (!t.review || !t.review.length) {
      html += '<p class="muted small mb-0">今天没有需要回顾的条目。</p>';
    } else {
      html += t.review.map(reviewHtml).join('');
    }
    html += '</div>';

    html += '<div class="card"><details><summary>采集状态（' + (t.sources || []).length + ' 个来源）</summary><div class="status-grid">';
    (t.sources || []).forEach(function (s) {
      var when = s.ok ? (s.at ? '上次 ' + fmtDateTime(s.at) : (s.pending ? '尚未采集' : '正常')) : '失败';
      html += '<div class="status-row"><span class="dot ' + (s.ok ? '' : 'bad') + '"></span><div class="grow">' + esc(s.label || sourceLabel(s.source)) + '<span class="muted tiny"> · ' + esc(when) + (s.added ? ' · 新增 ' + s.added : '') + '</span>' + (!s.ok && s.error ? '<div class="err">' + esc(s.error) + '</div>' : '') + '</div></div>';
    });
    html += '</div><div class="mt-8"><button class="btn small" data-act="refresh-today">刷新</button></div></details></div>';
    return html;
  }

  function reviewHtml(row) {
    var e = row.entry || {};
    var st = row.state || {};
    var pinned = !!row.pinned;
    var originId = e.origins && e.origins[0] && e.origins[0].id;
    var status = st.status || 'open';
    return '<div class="review-row">' +
      '<div class="row top"><div class="grow"><div class="review-title">' + (pinned ? '📌 ' : '') + esc(e.title || '') + '</div>' +
      '<div class="row wrap gap-6 mt-4"><span class="badge accent">' + esc(e.sectionTitle || '记录') + '</span>' + (row.reason ? '<span class="badge">' + esc(row.reason) + '</span>' : '') + (status === 'snoozed' ? '<span class="badge warn">已推迟</span>' : '') + '</div>' +
      (e.summary ? '<div class="small muted mt-4">' + esc(e.summary) + '</div>' : '') + '</div>' +
      (originId ? '<button class="btn small ghost" data-act="open-item" data-id="' + esc(originId) + '">原文</button>' : '') + '</div>' +
      '<div class="review-actions">' +
      '<button class="btn small soft" data-act="action" data-key="' + esc(e.key) + '" data-op="done">完成</button>' +
      '<button class="btn small" data-act="action" data-key="' + esc(e.key) + '" data-op="snooze" data-days="3">推迟3天</button>' +
      '<button class="btn small" data-act="action" data-key="' + esc(e.key) + '" data-op="' + (pinned ? 'unpin' : 'pin') + '">' + (pinned ? '取消置顶' : '置顶') + '</button>' +
      '<button class="btn small ghost" data-act="action" data-key="' + esc(e.key) + '" data-op="dismiss">误识别</button>' +
      '<button class="btn small ghost" data-act="action" data-key="' + esc(e.key) + '" data-op="undo">撤销</button>' +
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

  function inboxHtml() {
    var ib = state.inbox;
    var html = '<div class="page-title"><h2>收件箱</h2><span class="date">' + (ib.totalAll || 0) + ' 条 · 当前 ' + (ib.total || 0) + ' 条</span></div>';
    html += '<div class="search-box"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/></svg><input id="inbox-search" type="search" placeholder="搜索原文、标题或标签" value="' + esc(ib.q) + '" autocomplete="off">' + (ib.q ? '<button class="btn-link" data-act="search-clear">清空</button>' : '') + '</div>';
    html += '<div class="chips"><button class="chip ' + (!ib.source ? 'active' : '') + '" data-act="inbox-source" data-source="">全部 <span class="count">' + (ib.totalAll || 0) + '</span></button>' +
      (ib.sources || []).map(function (s) {
        return '<button class="chip ' + (ib.source === s.id ? 'active' : '') + '" data-act="inbox-source" data-source="' + esc(s.id) + '">' + esc(s.label || sourceLabel(s.id)) + ' <span class="count">' + s.count + '</span></button>';
      }).join('') + '</div>';
    if (ib.legacyTotal) {
      html += '<div class="muted tiny" style="margin:2px 2px 8px">已有 ' + ib.legacyTotal + ' 条旧版仅提问记录并入对应对话，不再重复显示。</div>';
    }
    if (ib.error) html += '<div class="notice danger"><div class="grow">' + esc(ib.error) + ' <button class="btn-link" data-act="load-more">重试</button></div></div>';
    if (!ib.loaded && ib.loading) {
      html += '<div class="card empty"><span class="loading"></span> <span class="muted small">正在读收件箱…</span></div>';
    } else if (!ib.items.length) {
      html += '<div class="card empty"><div class="empty-icon">📭</div><div class="empty-title">' + (ib.q || ib.source ? '没有符合条件的记录' : '收件箱还是空的') + '</div><div class="empty-text">点右上角的 ＋ 手动记一条，或从其他应用把内容分享进来。</div></div>';
    } else {
      html += ib.items.map(itemCardHtml).join('');
      if (ib.hasMore) html += '<div style="text-align:center;margin:8px 0 4px"><button class="btn" data-act="load-more" ' + (ib.loading ? 'disabled' : '') + '>' + (ib.loading ? '<span class="loading"></span>' : '加载更多') + '</button></div>';
      else html += '<div class="muted tiny" style="text-align:center;padding:8px 0">已经到底了 · 共 ' + ib.total + ' 条</div>';
    }
    return html;
  }

  function itemCardHtml(item) {
    var snippet = String(item.text || '').replace(/\s+/g, ' ').slice(0, 180);
    var kind = item.kind === 'conversation' ? '<span class="badge accent">对话</span>' : item.kind === 'video' ? '<span class="badge">视频</span>' : item.kind === 'question' ? '<span class="badge">提问</span>' : item.kind === 'link' ? '<span class="badge">链接</span>' : '';
    return '<div class="item-card" data-act="open-item" data-id="' + esc(item.id) + '" role="button">' +
      '<div class="item-meta"><span class="badge" data-source="' + esc(item.source) + '">' + esc(sourceLabel(item.source)) + '</span>' + kind + '<span class="time">' + esc(fmtTime(item.createdAt || item.capturedAt)) + '</span></div>' +
      '<div class="item-title">' + esc(item.title || '未命名记录') + '</div>' +
      '<p class="item-snippet">' + esc(snippet) + '</p></div>';
  }

  function reportsHtml() {
    var labels = { daily: '日报', weekly: '周报', monthly: '月报' };
    var type = state.reportType;
    var rows = (state.reports && state.reports[type]) || [];
    var html = '<div class="page-title"><h2>报告</h2><span class="date">日报 · 周报 · 月报</span></div>';
    html += '<div class="segmented">' + ['daily', 'weekly', 'monthly'].map(function (t) {
      return '<button class="' + (type === t ? 'active' : '') + '" data-act="report-type" data-type="' + t + '">' + labels[t] + '</button>';
    }).join('') + '</div>';
    html += '<div class="date-controls"><input id="report-date" type="date" value="' + esc(state.reportDate) + '"><button class="btn small" data-act="report-view">查看</button><button class="btn small primary" data-act="report-gen" ' + (state.generating ? 'disabled' : '') + '>' + (state.generating ? '生成中…' : '生成') + '</button></div>';
    if (rows.length) {
      html += '<div class="chips">' + rows.map(function (r) {
        return '<button class="chip ' + (r.date === state.reportDate ? 'active' : '') + '" data-act="report-chip" data-date="' + esc(r.date) + '">' + esc(r.date) + (r.error ? ' ⚠' : '') + '</button>';
      }).join('') + '</div>';
    } else {
      html += '<p class="muted tiny" style="margin:0 2px 8px">还没有' + labels[type] + '文件，点“生成”会按所选日期生成一份。</p>';
    }
    if (state.reportError) html += '<div class="notice danger"><div class="grow">' + esc(state.reportError) + '</div></div>';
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
    html += '<div class="card-head"><div><h3 class="card-title">' + esc(label) + ' · ' + esc(report.date || state.reportDate) + '</h3><p class="card-sub">' + (report.generatedAt ? esc(fmtDateTime(report.generatedAt)) + ' 生成' : '') + (report.itemCount != null ? ' · ' + report.itemCount + ' 条记录' : '') + '</p></div></div>';
    if (report.error) html += '<div class="notice warn"><div class="grow">模型生成失败：' + esc(report.error) + '。下面保留原始记录或按来源汇总。</div></div>';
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

  function actionHtml() {
    if (!state.actionData || !state.learning) {
      if (state.actionError) {
        return '<div class="card empty"><div class="empty-icon">⚠️</div><div class="empty-title">读取失败</div><div class="empty-text">' + esc(state.actionError) + '</div><button class="btn primary" data-act="refresh-action">重试</button></div>';
      }
      return '<div class="card empty"><span class="loading"></span> <span class="muted small">正在读取行动清单…</span></div>';
    }
    var todos = state.actionData.todos || [];
    var learning = state.learning;
    var html = '<div class="page-title"><h2>行动</h2><span class="date">待办 · 想学的主题 · 学习计划</span></div>';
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
    var statusText = status === 'done' ? '已完成' : status === 'dismissed' ? '已标记误识别' : status === 'snoozed' ? '已推迟' : (pinned ? '已置顶' : '');
    return '<div class="todo-row">' +
      '<button class="check-btn ' + (done ? 'done' : '') + '" data-act="action" data-key="' + esc(t.key) + '" data-op="' + (done ? 'undo' : 'done') + '" aria-label="' + (done ? '撤销完成' : '完成') + '">✓</button>' +
      '<div class="grow"><div class="todo-title ' + (done ? 'done' : '') + '">' + (pinned ? '📌 ' : '') + esc(t.title || '') + '</div>' +
      '<div class="row wrap gap-6 mt-4">' + (statusText ? '<span class="badge ' + (status === 'done' ? 'good' : status === 'dismissed' ? 'danger' : 'warn') + '">' + esc(statusText) + '</span>' : '') + '<span class="muted tiny">' + esc(t.day || '') + ' 起</span></div>' +
      '<div class="todo-actions">' +
      (status !== 'done' && status !== 'dismissed' ? '<button class="btn small" data-act="action" data-key="' + esc(t.key) + '" data-op="snooze" data-days="3">推迟3天</button>' : '') +
      (status !== 'done' && status !== 'dismissed' ? '<button class="btn small" data-act="action" data-key="' + esc(t.key) + '" data-op="' + (pinned ? 'unpin' : 'pin') + '">' + (pinned ? '取消置顶' : '置顶') + '</button>' : '') +
      (status === 'done' || status === 'dismissed' ? '<button class="btn small ghost" data-act="action" data-key="' + esc(t.key) + '" data-op="undo">撤销</button>' : '<button class="btn small ghost" data-act="action" data-key="' + esc(t.key) + '" data-op="undo">撤销上一步</button>') +
      '</div></div></div>';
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

  function planCardHtml(p) {
    var nodes = Array.isArray(p.nodes) ? p.nodes.length : 0;
    return '<div class="plan-list-item"><div class="row between top"><div class="grow"><div class="topic-title">' + esc(p.topic || '未命名计划') + '</div>' +
      (p.goal ? '<div class="small muted">' + esc(p.goal) + '</div>' : '') + '</div>' +
      '<span class="badge ' + (p.status === 'done' ? 'good' : 'accent') + '">' + (p.status === 'done' ? '已完成' : '已保存') + '</span></div>' +
      '<div class="plan-meta mt-8"><span class="badge">' + nodes + ' 个节点</span><span class="badge">' + esc(String(p.updatedAt || p.createdAt || '').slice(0, 10)) + '</span></div>' +
      '<div class="todo-actions"><button class="btn small soft" data-act="plan-view" data-id="' + esc(p.id) + '">查看</button>' +
      (p.status === 'done' ? '<button class="btn small" data-act="plan-reopen" data-id="' + esc(p.id) + '">重新打开</button>' : '<button class="btn small" data-act="plan-done" data-id="' + esc(p.id) + '">标记完成</button>') +
      '<button class="btn small ghost" data-act="plan-delete" data-id="' + esc(p.id) + '">删除</button></div></div>';
  }

  function sheetHeader(title, extra) {
    return '<div class="sheet-head"><h2>' + esc(title) + '</h2><button class="sheet-close" data-act="close-sheet" aria-label="关闭">✕</button></div>' + (extra || '');
  }

  function sheetHtml() {
    var s = state.sheet;
    var body = '';
    if (s.type === 'add') body = addSheetHtml();
    else if (s.type === 'settings') body = settingsSheetHtml();
    else if (s.type === 'item') body = itemSheetHtml();
    else if (s.type === 'plan') body = planSheetHtml();
    else if (s.type === 'topic-add') body = topicAddSheetHtml();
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
    var authOptions = [['auto', '自动（优先复用 DSH 登录）'], ['dsh-account', '只复用 DSH 账号'], ['bearer', '只用 API Key'], ['none', '不认证（本机模型）']];
    var test = state.modelTest;
    var testHtml = '';
    if (test) {
      testHtml = '<div class="notice ' + (test.loading ? 'info' : test.ok ? 'good' : 'danger') + '"><div class="grow">' +
        (test.loading ? '正在测试连接…' : test.ok ? '连接正常：' + esc(test.reply || '') : '连接失败：' + esc(test.error || '')) + '</div></div>';
    }
    return sheetHeader('模型设置') +
      '<div class="notice ' + (m.dshAvailable ? 'good' : 'warn') + '"><div class="grow">' +
      (m.dshAvailable ? '检测到本机 DSH 已登录，' + (m.effectiveAuth === 'dsh-account' ? '当前优先复用 DSH 账号。' : '可在下面选择复用。') : '没有检测到可用的 DSH 登录；生成总结、报告、计划或深入思考前需要填写 API Key。') + '</div></div>' +
      '<div class="field"><label>接口地址</label><input id="set-base" type="text" value="' + esc(m.baseUrl || '') + '" placeholder="https://api.deepseek.com/v1" inputmode="url"></div>' +
      '<div class="field"><label>模型名</label><input id="set-name" type="text" value="' + esc(m.name || '') + '" placeholder="deepseek-chat"></div>' +
      '<div class="field"><label>API Key</label><input id="set-key" type="password" placeholder="' + (m.hasApiKey ? '已保存 ' + esc(m.apiKeyHint) + '，留空不改' : '填写 API Key') + '" autocomplete="off"><div class="hint">Key 只保存在手机本地数据目录，不写进代码仓库，接口也不会返回明文。</div></div>' +
      '<div class="switch-row"><span class="small">清除已保存的 API Key</span><input id="set-clear" type="checkbox"></div>' +
      '<div class="field"><label>认证方式</label><select id="set-auth">' + authOptions.map(function (pair) {
        return '<option value="' + pair[0] + '" ' + (m.auth === pair[0] ? 'selected' : '') + '>' + pair[1] + '</option>';
      }).join('') + '</select><div class="hint">当前实际使用：' + esc(authLabel(m.effectiveAuth)) + '</div></div>' +
      '<div class="field"><label>max_tokens</label><input id="set-maxtokens" type="number" min="64" max="16000" value="' + (Number(m.maxTokens) || 2000) + '"></div>' +
      '<div class="field"><label>temperature</label><input id="set-temp" type="number" min="0" max="2" step="0.1" value="' + (Number(m.temperature) || 0.3) + '"></div>' +
      '<div class="switch-row"><span class="small">关闭思考模式（disableThinking）</span><input id="set-thinking" type="checkbox" ' + (m.disableThinking ? 'checked' : '') + '></div>' +
      testHtml +
      '<div class="row" style="gap:8px"><button class="btn primary grow" data-act="settings-save">保存</button><button class="btn grow" data-act="settings-test">保存并测试</button></div>' +
      '<button class="btn ghost block mt-8" data-act="close-sheet">完成</button>' +
      '<button class="btn block mt-8" data-act="pin-shortcut">添加到主屏幕</button>';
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
    var html = sheetHeader(item.title || '记录',
      '<div class="row wrap gap-6" style="margin-bottom:10px"><span class="badge" data-source="' + esc(item.source) + '">' + esc(sourceLabel(item.source)) + '</span><span class="badge">' + esc(fmtDateTime(item.createdAt)) + '</span></div>');
    html += '<div class="card"><div class="pre break" style="font-size:14px;line-height:1.7">' + esc(item.text || '（这条记录没有正文）') + '</div>' +
      (item.url ? '<div class="mt-8"><a href="' + esc(item.url) + '" target="_blank" rel="noopener" class="break small">' + esc(item.url) + '</a></div>' : '') + '</div>';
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
      return sheetHeader('制定学习计划') + '<div class="notice danger"><div class="grow">没生成出来：' + esc(s.error || '模型没有返回计划') + '</div></div>' + relatedHtml(s.related) + '<button class="btn ghost block" data-act="close-sheet">关闭</button>';
    }
    var view = !!s.view;
    var nodes = draft.nodes || [];
    var html = sheetHeader(view ? '学习计划' : '学习计划草稿',
      '<div class="row wrap gap-6" style="margin-bottom:10px"><span class="badge accent">' + (view ? (draft.status === 'done' ? '已完成' : '已保存') : '尚未保存') + '</span><span class="badge">' + nodes.length + ' 个节点</span>' +
      (draft.updatedAt ? '<span class="badge">' + esc(String(draft.updatedAt).slice(0, 10)) + '</span>' : '') + '</div>');
    html += '<div class="card"><div class="topic-title" style="font-size:16px">' + esc(draft.topic || '') + '</div>' +
      (draft.goal ? '<div class="small" style="margin-top:6px">目标：' + esc(draft.goal) + '</div>' : '') +
      (draft.summary ? '<div class="small muted" style="margin-top:4px">' + esc(draft.summary) + '</div>' : '') +
      (draft.why ? '<div class="small muted" style="margin-top:4px">起因：' + esc(draft.why) + '</div>' : '') + '</div>';
    if (nodes.length) {
      html += '<div class="section-label"><h3 style="font-size:13px">学习节点</h3></div>';
      html += nodes.map(function (n, i) {
        return '<div class="node-card"><h4>' + (i + 1) + '. ' + esc(n.title || '') + '</h4>' +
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

  function onSearchInput(value) {
    state.inbox.q = value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () { loadInbox(true); }, 320);
  }

  document.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!el) return;
    var act = el.dataset.act;
    if (act === 'sheet-backdrop' && e.target !== el) return;
    if (act === 'tab') { switchTab(el.dataset.tab); return; }
    if (act === 'sheet-backdrop' || act === 'close-sheet' || act === 'plan-discard' || act === 'confirm-cancel') { closeSheet(); return; }
    if (act === 'open-add') { openSheet({ type: 'add' }); return; }
    if (act === 'open-settings') { state.modelTest = null; openSheet({ type: 'settings' }); loadModel(); return; }
    if (act === 'refresh-today') { loadToday(); return; }
    if (act === 'gen-today') { generateDaily(); return; }
    if (act === 'action') { doAction(el.dataset.key, el.dataset.op, el.dataset.days); return; }
    if (act === 'open-item') { openItem(el.dataset.id); return; }
    if (act === 'inbox-source') { state.inbox.source = el.dataset.source || ''; loadInbox(true); return; }
    if (act === 'search-clear') { state.inbox.q = ''; loadInbox(true); return; }
    if (act === 'load-more') { loadInbox(false); return; }
    if (act === 'report-type') { setReportType(el.dataset.type); return; }
    if (act === 'report-view') {
      var dateEl = document.getElementById('report-date');
      fetchReport(state.reportType, dateEl ? dateEl.value : state.reportDate);
      return;
    }
    if (act === 'report-chip') { fetchReport(state.reportType, el.dataset.date); return; }
    if (act === 'report-gen' || act === 'gen-report-inline') { generateReport(); return; }
    if (act === 'add-save') { submitManualAdd(); return; }
    if (act === 'settings-save') { saveSettings(false); return; }
    if (act === 'settings-test') { saveSettings(true); return; }
    if (act === 'settings-clear-key') {
      confirmAction('清除 API Key', '清除后，如果 DSH 登录也不可用，生成会失败。', '清除', async function () {
        await api('/model', { method: 'POST', body: { clearApiKey: true } });
        toast('已清除 API Key');
        await loadModel();
      });
      return;
    }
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

  document.addEventListener('input', function (e) {
    var id = e.target && e.target.id;
    if (id === 'inbox-search') onSearchInput(e.target.value);
    else if (id === 'think-text') state.thinkText = e.target.value;
  });

  // ------------------------------------------------------------ lifecycle
  window.handleBack = function () {
    if (state.sheet) { closeSheet(); return true; }
    if (state.tab !== 'today') { switchTab('today'); return true; }
    return false;
  };

  window.__dshSharePing = function () { consumeNativeShares(); };

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    consumeNativeShares();
    refreshCurrent();
  });

  async function init() {
    render();
    await loadToday();
    await consumeNativeShares();
  }

  init();
})();
