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

  return {
    buildShareItem: buildShareItem,
    backAction: backAction,
    parseTemperature: parseTemperature,
    modelErrorKind: modelErrorKind,
    friendlyModelMessage: friendlyModelMessage,
    snapshotInputs: snapshotInputs,
    restoreInputs: restoreInputs,
    parseConversation: parseConversation,
    conversationSnippet: conversationSnippet,
    dayKey: dayKey
  };
});
