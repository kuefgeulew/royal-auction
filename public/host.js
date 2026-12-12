/* The Royal Auction — host dashboard. */
(function () {
  'use strict';
  var h = PA.h, $ = function (id) { return document.getElementById(id); };
  var KEY = 'pa_host_key';
  var hostKey = null, S = null, timer = null, lastJoin = null, feedEls = {}, apiFormFilled = false;
  var KIND_LABEL = { 'round-open': '🔔 Round open', 'last-call': '⏰ Last call', result: '📣 Results', void: '⚠️ Round void', champion: '👑 Champion', custom: '✍️ Instruction' };

  function hapi(path, body) { return PA.api(path, { hostKey: hostKey, body: body }); }
  function waShare(text) { return 'https://wa.me/?text=' + encodeURIComponent(text); }

  /* ---------- unlock ---------- */
  function showDash() {
    try { sessionStorage.setItem(KEY, hostKey); } catch (e) { /* ignore */ }
    $('keybox').hidden = true; $('dash').hidden = false; poll();
  }
  function unlock() {
    try { hostKey = sessionStorage.getItem(KEY); } catch (e) { hostKey = null; }
    var p = hostKey ? Promise.resolve() : PA.api('/api/host/bootstrap').then(function (r) { hostKey = r.key; });
    p.then(function () { return hapi('/api/host/state'); }).then(showDash).catch(function () {
      hostKey = null; $('keybox').hidden = false; $('dash').hidden = true;
    });
  }
  $('keybtn').addEventListener('click', function () {
    hostKey = $('hostkey').value.trim();
    hapi('/api/host/state').then(showDash).catch(function (e) { $('keyerr').textContent = e.message; });
  });

  function poll() {
    clearTimeout(timer);
    hapi('/api/host/state').then(function (d) {
      S = d; render();
      $('conn').className = 'conn'; $('conn').textContent = 'Server OK · ' + new Date(PA.now()).toLocaleTimeString();
    }).catch(function (e) {
      $('conn').className = 'conn down'; $('conn').textContent = 'Lost contact with the server: ' + e.message;
      if (e.status === 401) { try { sessionStorage.removeItem(KEY); } catch (x) { /* ignore */ } }
    }).then(function () { timer = setTimeout(poll, 1500); });
  }
  function act(promise, okMsg) {
    return promise.then(function (r) { if (okMsg) PA.toast(okMsg, 'good'); poll(); return r; })
      .catch(function (e) { PA.toast(e.message, 'bad'); poll(); throw e; });
  }
  function copy(text) {
    (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () { PA.toast('Copied', 'good'); }, function () {
      var t = h('textarea', {}); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); PA.toast('Copied', 'good');
    });
  }

  setInterval(function () {
    var els = document.querySelectorAll('[data-deadline]');
    for (var i = 0; i < els.length; i++) {
      var left = Number(els[i].getAttribute('data-deadline')) - PA.now();
      els[i].textContent = left > 0 ? PA.fmtClock(left) : 'closing…';
      els[i].classList.toggle('low', left < 10000);
    }
  }, 250);

  /* ---------- render ---------- */
  function render() {
    $('title').textContent = S.title + ' — Host';
    var rs = PA.clear($('restored'));
    if (S.restoredVoids && S.restoredVoids.length) {
      rs.appendChild(h('div', { class: 'banner warn' }, 'The server was restarted. Completed rounds were restored. Round ' + S.restoredVoids.map(function (x) { return x.number; }).join(', ') +
        ' was open and has been voided (no gold spent, nobody out) — replay it.'));
    }
    renderSetup();
    renderGame();
    renderFeed();
    renderApi();
    renderTable();
  }

  function renderSetup() {
    var addrBox = PA.clear($('addr-list'));
    if (!S.network.addresses.length) addrBox.appendChild(h('p', { class: 'error' }, 'No network connection found. Connect this laptop to the network and restart the server.'));
    S.network.addresses.forEach(function (a) {
      var url = 'http://' + a.address + ':' + S.network.port + '/';
      var b = h('button', { class: 'btn btn-ghost btn-small', type: 'button' }, 'Use ' + url + (a.likelyVirtual ? ' (virtual?)' : ''), h('span', { class: 'small muted' }, ' ' + a.iface));
      b.addEventListener('click', function () { $('joinurl').value = url; saveJoin(); });
      addrBox.appendChild(b);
    });
    var c = S.config;
    if (document.activeElement !== $('joinurl')) $('joinurl').value = c.joinUrl || '';
    if (document.activeElement !== $('evtitle')) $('evtitle').value = c.title;
    if (document.activeElement !== $('secs')) $('secs').value = c.roundSeconds;
    if (document.activeElement !== $('grouplink')) $('grouplink').value = c.whatsappGroupLink || '';
    $('opengroup').hidden = !c.whatsappGroupLink;
    if (c.whatsappGroupLink) $('opengroup').href = c.whatsappGroupLink;
    if (c.joinUrl !== lastJoin) {
      lastJoin = c.joinUrl;
      var q = PA.clear($('qr'));
      if (lastJoin) {
        try { q.appendChild(document.importNode(new DOMParser().parseFromString(QR.toSvg(lastJoin, 2), 'image/svg+xml').documentElement, true)); }
        catch (e) { q.appendChild(h('p', { class: 'error' }, 'QR error: ' + e.message)); }
      }
      $('joinurl-big').textContent = lastJoin || '(set a join URL)';
    }
    $('reg-count').textContent = S.registration.registered;
    $('roster-count').textContent = S.registration.roster;
    $('reg-state').textContent = S.registration.frozen
      ? '🔒 Registration is FROZEN (the game has started). Unregistered coupons cannot join; registered players can still be recovered.'
      : 'Registration is OPEN. It freezes automatically when you start the game. Login: ' + (c.authMode === 'pin' ? 'coupon + PIN' : c.authMode === 'open' ? 'OPEN JOIN (coupon + name, anyone with the link)' : 'coupon only') + '.';
    $('roster-card').hidden = S.registration.frozen;
    $('allowed-info').textContent = c.authMode === 'open' ? 'Open join is ON · ' + (c.allowedCoupons.length ? c.allowedCoupons.length + ' allowed coupons' : 'any coupon allowed') : '';
    var radios = document.querySelectorAll('input[name="mode"]');
    for (var i = 0; i < radios.length; i++) if (!radios[i].dataset.touched) radios[i].checked = radios[i].value === c.authMode;
    var w = S.whatsapp;
    $('wa-summary').textContent = w.withNumber + ' of ' + S.registration.roster + ' have a WhatsApp number · ' + w.optedIn + ' opted in to alerts · automatic sending: ' +
      (w.apiReady ? 'ON' + (w.queue ? ' (' + w.queue + ' sending)' : '') : 'off (manual sharing)');
  }

  function renderGame() {
    var G = S.game, cur = G.current, rc = S.receipts, nx = G.next;
    var label = { idle: 'Not started', open: 'ROUND OPEN', between: 'Waiting for you', finished: 'Finished' }[G.status];
    $('g-status').textContent = label + (G.status !== 'idle' ? ' · ' + G.activeCount + ' of ' + G.playerCount + ' still in' : '');
    var info = PA.clear($('g-info'));
    if (G.schedule.length) info.appendChild(h('p', { class: 'small muted' }, 'Players going through each round: ' + G.schedule.join(' → ')));
    if (cur) info.appendChild(h('p', {}, 'Round ' + cur.number + ' of ' + G.totalRounds + ' — ' + cur.lot + (cur.attempt > 1 ? ' (replay #' + (cur.attempt - 1) + ')' : '') + ' · time left ',
      h('b', { class: 'countdown', 'data-deadline': String(cur.deadline) }, PA.fmtClock(cur.deadline - PA.now()))));
    if (G.champion) info.appendChild(h('div', { class: 'banner crown' }, '👑 Ruler of the Kingdom: ' + G.champion));
    if (rc) {
      $('g-meter').hidden = false; $('g-receipt').hidden = false;
      $('g-fill').style.width = (100 * rc.submitted / rc.eligible) + '%';
      $('g-q').style.left = (100 * rc.quorum / rc.eligible) + '%';
      $('g-receipt').textContent = rc.submitted + ' of ' + rc.eligible + ' bids in · quorum ' + rc.quorum + (rc.submitted >= rc.quorum ? ' ✓ reached' : ' — not yet');
    } else { $('g-meter').hidden = true; $('g-receipt').hidden = true; }
    $('g-start').hidden = nx.action !== 'start';
    $('g-open').hidden = !(nx.action === 'open' || nx.action === 'replay');
    $('g-open').textContent = nx.action === 'replay' ? 'Replay round ' + nx.number : 'Open round ' + nx.number + (nx.lot ? ' — ' + nx.lot : '');
    $('g-void').hidden = nx.action !== 'wait';
    var prevDetails = $('g-history').querySelector('details');
    var wasOpen = !!(prevDetails && prevDetails.open);   // keep the host's expand/collapse choice across refreshes
    var hist = PA.clear($('g-history'));
    var items = G.history.slice().reverse();
    if (items.length) hist.appendChild(h('details', { open: wasOpen }, h('summary', {}, 'Results so far'), items.map(function (r) {
      if (r.status === 'void') return h('p', { class: 'small muted' }, 'Round ' + r.number + ' attempt ' + r.attempt + ': VOID (' + r.voidReason + (r.voidInfo ? ', ' + r.voidInfo.submitted + '/' + r.voidInfo.eligible + ' bid, needed ' + r.voidInfo.quorum : '') + ')');
      return h('p', { class: 'small' }, 'Round ' + r.number + ' (' + r.lot + '): ' + r.submittedCount + '/' + r.competing + ' bid · ' + r.eliminated.length + ' out · cutoff ' + (r.cutoffBid === null ? '—' : r.cutoffBid) +
        (r.tieAtCutoff ? ' · tie → random' : '') + (r.randomFills ? ' · ' + r.randomFills + ' random fills' : '') + (r.champion ? ' · 👑 ' + r.champion : ''));
    })));
  }

  $('g-start').addEventListener('click', function () {
    var n = S.registration.registered, missing = S.registration.roster - n;
    PA.modal({ title: 'Start the auction?', body: 'This FREEZES registration with ' + n + ' players. ' + (missing > 0 ? missing + ' roster entries have not registered and will not be able to join. ' : '') + 'Round 1 opens immediately with a ' + S.config.roundSeconds + '-second timer, and a “Round open” WhatsApp message is prepared.', confirm: 'Start now' })
      .then(function (y) { if (y) act(hapi('/api/host/start', {}), 'Game started'); });
  });
  $('g-open').addEventListener('click', function () { act(hapi('/api/host/open', {}), 'Round opened — share the WhatsApp message'); });
  $('g-void').addEventListener('click', function () {
    PA.modal({ title: 'Void the open round?', body: 'Use only for a technical failure (network outage, wrong timing). All bids in this round are discarded; nobody pays or is eliminated; you then replay the round. Replays extend the schedule.', confirm: 'Continue', danger: true })
      .then(function (y) { if (!y) return false; return PA.modal({ title: 'Second confirmation', body: 'Type VOID to discard this round.', input: { label: 'Type VOID', match: 'VOID' }, confirm: 'Void round', danger: true }); })
      .then(function (y) { if (y === 'VOID') act(hapi('/api/host/void', { confirm: true }), 'Round voided'); });
  });

  /* ---------- notification feed ---------- */
  function apiLine(n) {
    if (!n.api) return null;
    var a = n.api, done = a.sent + a.failed;
    var txt = 'Auto-send (' + a.template + '): ' + (a.recipients === 0 ? 'nobody opted in' : a.sent + ' accepted by WhatsApp, ' + a.failed + ' failed' + (done < a.recipients ? ', ' + (a.recipients - done) + ' sending…' : '') + ' of ' + a.recipients);
    return h('p', { class: 'feed-meta' + (a.failed ? ' error' : '') }, txt, a.errors.length ? h('br') : null, a.errors.length ? 'First errors: ' + a.errors.join(' · ') : null);
  }

  function renderFeed() {
    var feed = $('feed');
    if (S.notices.length && feed.querySelector('p.muted')) PA.clear(feed);
    var seen = {};
    S.notices.slice().reverse().forEach(function (n) {   // oldest first so prepend keeps newest on top
      seen[n.id] = true;
      var el = feedEls[n.id];
      if (!el) {
        var ta = h('textarea', { class: 'field', rows: '5', 'aria-label': 'Message text' }); ta.value = n.text;
        var share = h('a', { class: 'btn btn-teal btn-small', target: '_blank', rel: 'noopener noreferrer', href: waShare(n.text) }, 'Share in WhatsApp ↗');
        var copyBtn = h('button', { class: 'btn btn-ghost btn-small', type: 'button' }, 'Copy');
        var doneBtn = h('button', { class: 'btn btn-ghost btn-small', type: 'button' }, 'Mark sent');
        var meta = h('div');
        ta.addEventListener('input', function () { share.href = waShare(ta.value); });
        copyBtn.addEventListener('click', function () { copy(ta.value); });
        share.addEventListener('click', function () { hapi('/api/host/notice-done', { id: n.id, handled: true }).then(poll).catch(function () {}); });
        doneBtn.addEventListener('click', function () { act(hapi('/api/host/notice-done', { id: n.id, handled: !el.classList.contains('done') })); });
        el = h('div', { class: 'feed-item' },
          h('p', { class: 'feed-meta' }, h('b', {}, KIND_LABEL[n.kind] || n.kind), ' · ' + new Date(n.at).toLocaleTimeString() + (n.round ? ' · round ' + n.round : '')),
          ta, h('div', { class: 'row' }, share, copyBtn, doneBtn), meta);
        el._meta = meta; el._done = doneBtn;
        feedEls[n.id] = el;
        feed.insertBefore(el, feed.firstChild);
      }
      el.classList.toggle('new', !n.handled);
      el.classList.toggle('done', !!n.handled);
      el._done.textContent = n.handled ? '✓ Sent (undo)' : 'Mark sent';
      PA.clear(el._meta); PA.append(el._meta, apiLine(n));
    });
    Object.keys(feedEls).forEach(function (id) { if (!seen[id]) { feedEls[id].remove(); delete feedEls[id]; } });
    var pending = S.notices.filter(function (n) { return !n.handled; }).length;
    var al = PA.clear($('notice-alert'));
    if (pending) al.appendChild(h('div', { class: 'banner warn', role: 'status' }, '🔔 ' + pending + ' WhatsApp message' + (pending > 1 ? 's' : '') + ' ready to send — see “WhatsApp notifications”.'));
    document.title = (pending ? '(' + pending + ') ' : '') + 'Host — ' + S.title;
    var pr = PA.clear($('presets'));
    S.presets.forEach(function (p) {
      var b = h('button', { class: 'btn btn-ghost btn-small', type: 'button' }, p.label);
      b.addEventListener('click', function () { $('compose').value = p.text; composeUpdate(); $('compose').focus(); });
      pr.appendChild(b);
    });
    $('compose-api').disabled = !S.whatsapp.apiReady;
  }

  function composeUpdate() { $('compose-share').href = waShare($('compose').value || ' '); }
  $('compose').addEventListener('input', composeUpdate);
  composeUpdate();
  $('compose-copy').addEventListener('click', function () { copy($('compose').value); });
  $('compose-share').addEventListener('click', function (e) {
    var t = $('compose').value.trim();
    if (!t) { e.preventDefault(); PA.toast('Type a message first', 'bad'); return; }
    hapi('/api/host/notice', { text: t, audience: 'everyone', sendApi: false }).then(function (r) { return hapi('/api/host/notice-done', { id: r.id, handled: true }); }).then(poll)
      .catch(function (er) { PA.toast(er.message, 'bad'); });
  });
  $('compose-api').addEventListener('click', function () {
    var t = $('compose').value.trim(), aud = $('compose-aud').value;
    if (!t) return PA.toast('Type a message first', 'bad');
    PA.modal({ title: 'Send automatically?', body: 'This sends your text with the announcement template, one-to-one, to every opted-in person in: ' + $('compose-aud').selectedOptions[0].textContent + '. Meta charges per message.', confirm: 'Send' })
      .then(function (y) { if (y) act(hapi('/api/host/notice', { text: t, audience: aud, sendApi: true })).then(function (r) { PA.toast('Queued for ' + r.queued + ' people', 'good'); }); });
  });
  $('savegroup').addEventListener('click', function () { act(hapi('/api/host/config', { whatsappGroupLink: $('grouplink').value.trim() }), 'Group link saved'); });

  /* ---------- automatic sending settings ---------- */
  var TKEYS = ['roundOpen', 'lastCall', 'result', 'announce'], AKEYS = ['roundOpen', 'lastCall', 'results', 'final'];
  function renderApi() {
    var w = S.config.waApi, n = S.config.notify;
    $('api-token-hint').textContent = w.tokenSet ? '(saved, ends ' + w.tokenHint + ')' : '(not set)';
    if (apiFormFilled && $('api-details').open) return; // don't overwrite while editing
    apiFormFilled = true;
    $('api-enabled').checked = w.enabled;
    $('api-phone').value = w.phoneNumberId; $('api-ver').value = w.apiVersion; $('api-lang').value = w.language;
    TKEYS.forEach(function (k) { $('t-' + k).value = w.templates[k]; });
    AKEYS.forEach(function (k) { $('a-' + k).checked = n.auto[k]; });
    $('lastcall').value = n.lastCallSeconds;
  }
  $('api-save').addEventListener('click', function () {
    var templates = {}, auto = {};
    TKEYS.forEach(function (k) { templates[k] = $('t-' + k).value.trim(); });
    AKEYS.forEach(function (k) { auto[k] = $('a-' + k).checked; });
    var out = PA.clear($('api-msg'));
    act(hapi('/api/host/whatsapp', {
      phoneNumberId: $('api-phone').value.trim(), token: $('api-token').value.trim(), apiVersion: $('api-ver').value.trim(), language: $('api-lang').value.trim(),
      templates: templates, auto: auto, lastCallSeconds: Number($('lastcall').value), enabled: $('api-enabled').checked,
    }), 'WhatsApp settings saved').then(function () { $('api-token').value = ''; apiFormFilled = false; })
      .catch(function (e) { out.appendChild(h('p', { class: 'error' }, e.message)); });
  });
  $('api-test').addEventListener('click', function () {
    var out = PA.clear($('api-msg'));
    out.appendChild(h('p', { class: 'small' }, 'Sending…'));
    hapi('/api/host/whatsapp-test', { to: $('api-test-to').value.trim() }).then(function (r) {
      PA.clear(out).appendChild(r.ok ? h('p', { class: 'ok' }, '✓ Accepted by WhatsApp. Check the phone (delivery is not confirmed by this app).') : h('p', { class: 'error' }, 'Failed: ' + r.error));
    }).catch(function (e) { PA.clear(out).appendChild(h('p', { class: 'error' }, e.message)); });
  });

  /* ---------- setup ---------- */
  function saveJoin() { act(hapi('/api/host/config', { joinUrl: $('joinurl').value.trim() }), 'Join link saved'); }
  $('savejoin').addEventListener('click', saveJoin);
  $('savetitle').addEventListener('click', function () { act(hapi('/api/host/config', { title: $('evtitle').value.trim() }), 'Title saved'); });
  $('savesecs').addEventListener('click', function () { act(hapi('/api/host/config', { roundSeconds: Number($('secs').value) }), 'Round length saved (applies to the next round)'); });

  var radios = document.querySelectorAll('input[name="mode"]');
  for (var r = 0; r < radios.length; r++) radios[r].addEventListener('change', function (e) { e.target.dataset.touched = '1'; });
  $('roster-file').addEventListener('change', function (e) {
    var f = e.target.files[0]; if (!f) return;
    var rd = new FileReader();
    rd.onload = function () { $('roster-text').value = rd.result; PA.toast('Loaded ' + f.name + ' — check it, then press Import.'); };
    rd.readAsText(f);
  });
  $('open-join').addEventListener('click', function () {
    var list = $('allowed').value.trim();
    if (!confirm('Switch to open join? Players join with coupon number + name. ' + (list ? 'Only the listed coupons can join.' : 'ANY coupon number can join (no list given).') + ' Any imported roster is removed.')) return;
    act(hapi('/api/host/config', { allowedCoupons: list, authMode: 'open' }), 'Open join is on: share the link');
  });
  $('import').addEventListener('click', function () {
    var mode = document.querySelector('input[name="mode"]:checked').value;
    var out = PA.clear($('import-msg'));
    hapi('/api/host/roster', { text: $('roster-text').value, authMode: mode }).then(function (res) {
      out.appendChild(h('p', { class: 'ok' }, '✓ Imported ' + res.count + ' participants (' + (res.authMode === 'pin' ? 'PINs generated' : 'coupon-only login') + '; ' + res.optedIn + ' opted in to WhatsApp alerts).'));
      res.warnings.forEach(function (w) { out.appendChild(h('p', { class: 'banner warn' }, w)); });
      poll();
    }).catch(function (e) {
      out.appendChild(h('p', { class: 'error' }, e.message));
      var d = e.data || {};
      (d.errors || []).slice(0, 40).forEach(function (x) { out.appendChild(h('p', { class: 'small error' }, x)); });
      (d.warnings || []).forEach(function (w) { out.appendChild(h('p', { class: 'banner warn' }, w)); });
    });
  });

  $('export').addEventListener('click', function () {
    fetch('/api/host/roster.csv', { headers: { 'X-Host-Key': hostKey }, cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('Export failed'); return r.blob();
    }).then(function (b) {
      var a = h('a', { href: URL.createObjectURL(b), download: 'royal-auction-roster-with-pins.csv' });
      document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    }).catch(function (e) { PA.toast(e.message, 'bad'); });
  });

  $('print').addEventListener('click', function () {
    hapi('/api/host/messages').then(function (d) {
      var s = PA.clear($('slips'));
      d.messages.forEach(function (m) {
        s.appendChild(h('div', { class: 'slip' }, h('b', {}, S.title.toUpperCase() + ' — PRIVATE'), h('br'), m.name, h('br'), 'Raffle coupon: ' + m.coupon,
          m.pin ? [h('br'), h('b', {}, 'PIN: ' + m.pin)] : null, h('br'), 'Play at: ' + (S.config.joinUrl || 'scan the QR on screen'), h('br'), h('small', {}, 'Do not share your PIN.')));
      });
      document.body.classList.add('printing');
      window.print();
      setTimeout(function () { document.body.classList.remove('printing'); PA.clear($('slips')); }, 500);
    }).catch(function (e) { PA.toast(e.message, 'bad'); });
  });

  $('msg-load').addEventListener('click', function () {
    hapi('/api/host/messages').then(function (d) {
      var box = PA.clear($('msg-list'));
      box.appendChild(h('p', { class: 'hint' }, 'Tick the box after checking the number belongs to that person, then click Open WhatsApp and press Send yourself. One person per message — never forward to a group.'));
      d.messages.forEach(function (m, i) {
        if (!m.whatsapp) { box.appendChild(h('p', { class: 'small muted' }, m.name + ' (' + m.coupon + '): no WhatsApp number — give them a printed slip.')); return; }
        var cb = h('input', { type: 'checkbox', id: 'wa-' + i });
        var link = h('a', { class: 'btn btn-ghost btn-small', target: '_blank', rel: 'noopener noreferrer', 'aria-disabled': 'true' }, 'Open WhatsApp ↗');
        var stateEl = h('span', { class: 'small muted' });
        cb.addEventListener('change', function () {
          if (cb.checked) { link.href = m.waLink; link.removeAttribute('aria-disabled'); } else { link.removeAttribute('href'); link.setAttribute('aria-disabled', 'true'); }
        });
        link.addEventListener('click', function (e) { if (!cb.checked) { e.preventDefault(); PA.toast('Confirm the recipient first', 'bad'); return; } stateEl.textContent = ' opened — press Send in WhatsApp'; });
        box.appendChild(h('div', { class: 'pick-row' },
          h('label', { class: 'nm small', for: 'wa-' + i }, cb, ' ' + m.name + ' · coupon ' + m.coupon + ' · ' + m.whatsapp + (m.registered ? ' (already registered)' : '')), link, stateEl));
      });
    }).catch(function (e) { PA.toast(e.message, 'bad'); });
  });

  /* ---------- recovery ---------- */
  function recUpdate() { $('rec-btn').disabled = !($('rec-verified').checked && $('rec-coupon').value.trim()); }
  $('rec-verified').addEventListener('change', recUpdate);
  $('rec-coupon').addEventListener('input', recUpdate);
  $('rec-btn').addEventListener('click', function () {
    var out = PA.clear($('rec-out'));
    act(hapi('/api/host/recover', { coupon: $('rec-coupon').value.trim() })).then(function (r) {
      out.appendChild(h('div', { class: 'banner good' }, (r.wasRegistered ? 'Recovery ready for ' : 'New PIN for ') + r.name + ' (coupon ' + r.coupon + ')', h('br'),
        r.pin ? h('span', { class: 'lot' }, 'New PIN: ' + r.pin) : 'Coupon-only mode: they can sign in again with their coupon.', h('br'),
        h('span', { class: 'small' }, 'Their old session has stopped working. Tell them privately; they keep the same identity and progress.')));
      if (r.whatsapp && r.pin) {
        var text = 'Hi ' + r.name + ', your NEW private PIN for ' + S.title + ' is ' + r.pin + ' (coupon ' + r.coupon + '). Open ' + (S.config.joinUrl || 'the game link') + ' and sign in again. Do not share this.';
        out.appendChild(h('a', { class: 'btn btn-ghost btn-small', target: '_blank', rel: 'noopener noreferrer', href: 'https://wa.me/' + r.whatsapp.replace(/^\+/, '') + '?text=' + encodeURIComponent(text) }, 'Send privately to ' + r.whatsapp + ' in WhatsApp ↗'));
      }
      $('rec-verified').checked = false; recUpdate();
    }).catch(function (e) { out.appendChild(h('p', { class: 'error' }, e.message)); });
  });

  /* ---------- participants ---------- */
  function renderTable() {
    var q = $('filter').value.trim().toLowerCase();
    var tb = PA.clear($('ptable'));
    S.roster.filter(function (p) { return !q || p.name.toLowerCase().indexOf(q) >= 0 || p.coupon.toLowerCase().indexOf(q) >= 0; }).forEach(function (p) {
      tb.appendChild(h('tr', {}, h('td', {}, p.coupon), h('td', {}, p.name),
        h('td', {}, h('span', { class: 'pill ' + (p.registered ? 'yes' : '') }, p.registered ? 'registered' : 'not registered'),
          p.alerts ? h('span', { class: 'pill yes' }, ' 📲 alerts') : null,
          p.locked ? h('span', { class: 'pill warn' }, ' locked out') : null, p.recoveryPending ? h('span', { class: 'pill warn' }, ' recovery pending') : null,
          !p.hasWhatsapp ? h('span', { class: 'small muted' }, ' no WhatsApp') : null)));
    });
  }
  $('filter').addEventListener('input', function () { if (S) renderTable(); });

  /* ---------- danger zone ---------- */
  function twoStep(title, body, phrase, scope) {
    PA.modal({ title: title, body: body, confirm: 'Continue', danger: true }).then(function (y) {
      if (!y) return false;
      return PA.modal({ title: 'Are you absolutely sure?', body: 'This cannot be undone.', input: { label: 'Type ' + phrase, match: phrase }, confirm: 'Reset', danger: true });
    }).then(function (typed) { if (typed === phrase) act(hapi('/api/host/reset', { scope: scope, confirm: phrase }), 'Reset done'); });
  }
  $('reset-game').addEventListener('click', function () {
    twoStep('Reset the game?', 'All rounds, balances, eliminations, the champion and the notification feed are erased and registration re-opens. The roster, PINs, registrations and alert opt-ins are kept (useful after a rehearsal).', 'RESET GAME', 'game');
  });
  $('reset-all').addEventListener('click', function () {
    twoStep('Reset EVERYTHING?', 'The roster, PINs, registrations, sessions and the game are erased. Every player will need a new PIN. Settings (title, link, WhatsApp setup) are kept.', 'RESET EVERYTHING', 'all');
  });

  unlock();
})();
