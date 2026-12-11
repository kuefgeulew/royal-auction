/* Shared browser helpers for Party Arena (player, host and projector pages). No libraries. */
(function () {
  'use strict';
  var PA = {};
  PA.offset = 0; // serverTime - localTime

  PA.now = function () { return Date.now() + PA.offset; };

  PA.api = function (path, opts) {
    opts = opts || {};
    var headers = {};
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.token) headers.Authorization = 'Bearer ' + opts.token;
    if (opts.hostKey) headers['X-Host-Key'] = opts.hostKey;
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, opts.timeout || 8000) : null;
    var t0 = Date.now();
    return fetch(path, {
      method: opts.method || (opts.body !== undefined ? 'POST' : 'GET'),
      headers: headers, cache: 'no-store',
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: ctrl ? ctrl.signal : undefined,
    }).then(function (res) {
      if (timer) clearTimeout(timer);
      var t1 = Date.now();
      return res.text().then(function (txt) {
        var data = null;
        try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = { raw: txt }; }
        if (data && typeof data.serverNow === 'number') PA.offset = data.serverNow - (t0 + t1) / 2;
        if (!res.ok) {
          var err = new Error((data && data.message) || ('Request failed (' + res.status + ')'));
          err.status = res.status; err.code = data && data.error; err.data = data;
          throw err;
        }
        return data;
      });
    }, function (e) {
      if (timer) clearTimeout(timer);
      var err = new Error('Cannot reach the game server. Check you are on the event Wi-Fi.');
      err.network = true; err.cause = e;
      throw err;
    });
  };

  /** Tiny DOM builder: h('div', {class:'x', onclick:fn}, 'text', child...) — text is always set safely. */
  PA.h = function (tag, attrs) {
    var el = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'text') el.textContent = v;
      else if (k === 'html') throw new Error('html not allowed');
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) PA.append(el, arguments[i]);
    return el;
  };
  PA.append = function (el, c) {
    if (c === undefined || c === null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { PA.append(el, x); }); return; }
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  };
  PA.clear = function (el) { while (el.firstChild) el.removeChild(el.firstChild); return el; };

  PA.fmtClock = function (ms) {
    if (ms <= 0) return '0:00';
    var s = Math.ceil(ms / 1000), m = Math.floor(s / 60);
    s = s % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  };

  PA.randomId = function () {
    var a = new Uint8Array(12);
    (window.crypto || window.msCrypto).getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  };

  PA.store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };

  /**
   * Accessible modal. opts: {title, body (node|string), confirm, cancel, danger, input:{label, placeholder, match}}
   * Resolves true/false (or the typed text when input is used).
   */
  PA.modal = function (opts) {
    return new Promise(function (resolve) {
      var prev = document.activeElement;
      var h = PA.h;
      var input = opts.input ? h('input', { type: 'text', class: 'field', id: 'modal-input', autocomplete: 'off', autocapitalize: 'characters', placeholder: opts.input.placeholder || '' }) : null;
      var okBtn = h('button', { class: 'btn ' + (opts.danger ? 'btn-danger' : 'btn-primary'), type: 'button' }, opts.confirm || 'OK');
      var cancelBtn = opts.cancel === false ? null : h('button', { class: 'btn btn-ghost', type: 'button' }, opts.cancel || 'Cancel');
      var box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' },
        h('h2', { id: 'modal-title' }, opts.title || 'Please confirm'),
        typeof opts.body === 'string' ? h('p', {}, opts.body) : opts.body,
        input ? h('label', { for: 'modal-input', class: 'label' }, opts.input.label) : null, input,
        h('div', { class: 'modal-actions' }, cancelBtn, okBtn));
      var back = h('div', { class: 'modal-back' }, box);
      function done(v) { document.removeEventListener('keydown', onKey); back.remove(); if (prev && prev.focus) prev.focus(); resolve(v); }
      function onKey(e) {
        if (e.key === 'Escape' && cancelBtn) done(false);
        if (e.key === 'Tab') { // simple focus trap
          var f = box.querySelectorAll('button, input'); var first = f[0], last = f[f.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
      }
      if (input) {
        okBtn.disabled = true;
        input.addEventListener('input', function () { okBtn.disabled = input.value.trim().toUpperCase() !== opts.input.match; });
        input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !okBtn.disabled) done(input.value.trim().toUpperCase()); });
      }
      okBtn.addEventListener('click', function () { done(input ? input.value.trim().toUpperCase() : true); });
      if (cancelBtn) cancelBtn.addEventListener('click', function () { done(false); });
      document.addEventListener('keydown', onKey);
      document.body.appendChild(back);
      (input || okBtn).focus();
    });
  };

  PA.toast = function (msg, kind) {
    var host = document.getElementById('toasts');
    if (!host) { host = PA.h('div', { id: 'toasts', class: 'toasts', 'aria-live': 'assertive' }); document.body.appendChild(host); }
    var t = PA.h('div', { class: 'toast ' + (kind || '') }, msg);
    host.appendChild(t);
    setTimeout(function () { t.remove(); }, 3500);
  };

  window.PA = PA;
})();
