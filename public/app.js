/* The Royal Auction — player page. */
(function () {
  'use strict';
  var h = PA.h, $ = function (id) { return document.getElementById(id); };
  var TOKEN_KEY = 'pa_token';
  var LOT_ICON = { 'Royal Guard Membership': '🛡️', 'Royal Warhorse': '🐎', 'Castle Ownership': '🏰', 'Royal Treasury Seat': '💰', 'Royal Council Membership': '📜', 'The Golden Crown': '👑' };
  var STATUS_TEXT = { 'your-turn': '● Your turn — place your bid', submitted: '✓ Bid submitted', watching: '👁 Watching', results: '★ Results', waiting: '… Waiting for the next round' };

  var token = PA.store.get(TOKEN_KEY);
  var S = null, v = 0, failures = 0, pollTimer = null;
  var keys = { form: null, results: null, alerts: null };
  var busy = false;

  /* ---------------- polling ---------------- */
  function poll(force) {
    clearTimeout(pollTimer);
    var q = '/api/state' + (!force && v ? '?since=' + v : '');
    return PA.api(q, { token: token }).then(function (data) {
      failures = 0; setConn(true);
      if (!data.unchanged) {
        if (data.sessionError) { token = null; PA.store.del(TOKEN_KEY); showLoginError('Your session ended (the host may have issued you a new PIN). Please sign in again.'); }
        S = data; v = data.v; render();
      }
    }).catch(function () { failures++; setConn(false); })
      .then(function () { pollTimer = setTimeout(poll, failures ? Math.min(2000 + failures * 1000, 8000) : 2000); });
  }
  function setConn(ok) {
    var el = $('conn');
    el.className = 'conn' + (ok ? '' : ' down');
    el.textContent = ok ? 'Connected to the game server' : 'Reconnecting… check your internet / Wi-Fi connection.';
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(true); });
  window.addEventListener('online', function () { poll(true); });

  setInterval(function () {
    var els = document.querySelectorAll('[data-deadline]');
    for (var i = 0; i < els.length; i++) {
      var left = Number(els[i].getAttribute('data-deadline')) - PA.now();
      els[i].textContent = left > 0 ? PA.fmtClock(left) : "Time's up";
      els[i].classList.toggle('low', left < 10000);
    }
  }, 250);

  /* ---------------- login ---------------- */
  function showLoginError(msg) { $('login-error').textContent = msg || ''; }
  $('login-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var coupon = $('coupon').value.trim(), pin = $('pin').value.trim();
    var pinMode = !S || S.authMode === 'pin';
    var pname = $('pname').value.trim();
    if (!coupon) return showLoginError('Enter your raffle coupon number.');
    if (S && S.authMode === 'open' && pname.length < 2) return showLoginError('Enter your name.');
    if (pinMode && !/^\d{6}$/.test(pin)) return showLoginError('Your PIN is 6 digits.');
    $('login-btn').disabled = true; showLoginError('');
    PA.api('/api/register', { body: { coupon: coupon, pin: pinMode ? pin : '', name: pname } }).then(function (r) {
      token = r.token; PA.store.set(TOKEN_KEY, token);
      $('pin').value = '';
      PA.toast(r.recovered ? 'Welcome back! Your progress is safe.' : 'You are in!', 'good');
      return poll(true);
    }).catch(function (err) { showLoginError(err.message); }).then(function () { $('login-btn').disabled = false; });
  });

  /* ---------------- bid submission (idempotent retry) ---------------- */
  function submit(body) {
    if (busy) return Promise.resolve();
    busy = true;
    body.requestId = PA.randomId();
    var attempt = 0;
    function go() {
      attempt++;
      return PA.api('/api/bid', { token: token, body: body, timeout: 10000 }).catch(function (err) {
        if (err.network && attempt < 4) return new Promise(function (r) { setTimeout(r, 700 * attempt); }).then(go);
        throw err;
      });
    }
    return go().then(function (r) {
      PA.toast(r.duplicate ? 'Already locked in ✓' : 'Bid locked in ✓', 'good');
      return poll(true);
    }).catch(function (err) {
      if (err.code === 'NO_SESSION') { token = null; PA.store.del(TOKEN_KEY); }
      PA.toast(err.message, 'bad');
      if (['STALE_ROUND', 'NO_OPEN_ROUND', 'DEADLINE_PASSED', 'ALREADY_SUBMITTED', 'NOT_ELIGIBLE', 'NO_SESSION'].indexOf(err.code) >= 0) { keys.form = null; return poll(true); }
      throw err;
    }).then(function () { busy = false; }, function (e) { busy = false; throw e; });
  }

  /* ---------------- rendering ---------------- */
  function spectatorStatus(G) {
    if (G.status === 'idle') return 'waiting';
    if (G.current) return 'watching';
    return G.history.some(function (r) { return r.status === 'resolved'; }) ? 'results' : 'waiting';
  }
  function stat(k, val, cls) { return h('div', { class: 'stat ' + (cls || '') }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, val)); }
  function countdown(deadline) { return h('span', { class: 'countdown', 'data-deadline': String(deadline) }, PA.fmtClock(deadline - PA.now())); }

  function render() {
    var me = S.me, G = S.game, cur = G.current;
    document.title = S.title;
    $('title').textContent = S.title;
    $('login').hidden = !!me;
    var open = S.authMode === 'open';
    $('pin-block').hidden = S.authMode !== 'pin';
    $('name-block').hidden = !open;
    $('login-hint').textContent = open ? 'Enter your raffle coupon number and your name.' : S.authMode === 'pin' ? 'Enter your raffle coupon number and private PIN.' : 'Enter your raffle coupon number.';
    $('coupon').setAttribute('inputmode', S.couponsNumeric ? 'numeric' : 'text');
    $('whoami').textContent = me ? 'Signed in as ' + me.name + ' · coupon ' + me.coupon + ' · stay signed in on this phone'
      : (S.registration.frozen ? 'Registration is closed — you can watch the results.' : 'Not signed in — watching only.');
    var st = me ? me.status : spectatorStatus(G);
    var b = $('badge'); b.className = 'badge ' + st; b.textContent = G.status === 'idle' ? '… Waiting for the auction to start' : (STATUS_TEXT[st] || st);

    /* status */
    var box = PA.clear($('status'));
    if (G.status === 'idle') box.appendChild(h('div', { class: 'card' }, h('h2', {}, '👑 ' + S.title), h('p', {}, 'Waiting for the host to start the auction.'), rules()));
    if (G.champion) box.appendChild(h('div', { class: 'banner crown', role: 'status' }, '👑 ' + G.champion + ' is Ruler of the Kingdom!' + (me && me.isChampion ? ' — that is YOU!' : '')));
    if (cur) {
      var stats = [stat('Time left', countdown(cur.deadline), 'gold'), stat('Competing', cur.eligibleCount), stat('Survival slots', cur.slots)];
      if (me && me.participant) stats.push(stat('Your gold coins', me.balance, 'gold'));
      box.appendChild(h('div', { class: 'card' },
        h('p', { class: 'lot' }, (LOT_ICON[cur.lot] || '') + ' ' + cur.lot),
        h('p', { class: 'muted' }, 'Round ' + cur.number + ' of ' + G.totalRounds + (cur.attempt > 1 ? ' (replay)' : '') + (cur.isFinal ? ' — FINAL: the winner becomes Ruler of the Kingdom' : '')),
        h('div', { class: 'stat-grid' }, stats),
        h('p', { class: 'small muted' }, cur.submittedCount + ' of ' + cur.eligibleCount + ' bids locked in. The top ' + cur.slots + ' bid' + (cur.slots === 1 ? '' : 's') + ' go through and pay their bid.')));
    } else if (G.status === 'between') {
      box.appendChild(h('div', { class: 'banner info' }, G.next && G.next.action === 'replay'
        ? 'The last round did not count (not enough bids or a technical problem). No gold was spent. The host will replay it.'
        : 'Waiting for the host to open the next round.' + (me && me.participant && me.active ? ' You have ' + me.balance + ' gold coins.' : '')));
    }
    if (me && me.participant && !me.active) box.appendChild(h('div', { class: 'banner info' }, 'You were eliminated in round ' + me.eliminatedRound + '. You can keep watching.'));
    if (me && !me.participant && G.status !== 'idle') box.appendChild(h('div', { class: 'banner info' }, 'You are watching this auction.'));

    /* bid form */
    var mc = me && me.current;
    var key = cur && mc && mc.eligible ? cur.id + (mc.submitted ? ':done' : ':open') : 'none';
    if (key !== keys.form) {
      keys.form = key;
      var f = PA.clear($('form'));
      if (key.slice(-5) === ':open') f.appendChild(bidForm(me, mc));
      else if (key.slice(-5) === ':done') f.appendChild(h('div', { class: 'banner good', role: 'status' }, '✓ Bid locked: ' + mc.myBid + ' gold coin' + (mc.myBid === 1 ? '' : 's') + '. It cannot be changed. Results appear when the round closes.'));
    }

    /* WhatsApp alerts opt-in */
    var akey = me ? [me.alerts.available, me.alerts.on, me.alerts.apiOn].join() : 'none';
    if (akey !== keys.alerts) { keys.alerts = akey; var a = PA.clear($('alerts')); if (me) a.appendChild(alertsCard(me.alerts)); }

    /* results */
    var rkey = G.history.length + ':' + G.status + ':' + (me ? me.history.length : '-');
    if (rkey !== keys.results) {
      keys.results = rkey;
      var res = PA.clear($('results'));
      var items = G.history.slice().reverse();
      if (items.length) {
        var myHist = {};
        (me ? me.history : []).forEach(function (x) { myHist[x.number] = x; });
        res.appendChild(h('div', { class: 'card' }, h('h2', {}, 'Results'), items.map(function (r) {
          if (r.status === 'void') return h('div', { class: 'result' }, h('h3', {}, 'Round ' + r.number + ' (attempt ' + r.attempt + ') — did not count'), h('p', { class: 'muted small' }, voidText(r) + ' No gold was spent and nobody was eliminated.'));
          var mine = myHist[r.number];
          return h('div', { class: 'result' },
            h('h3', {}, 'Round ' + r.number + ' — ' + (LOT_ICON[r.lot] || '') + ' ' + r.lot),
            r.champion ? h('p', { class: 'ok' }, '👑 Ruler of the Kingdom: ' + r.champion) : null,
            h('p', { class: 'small' }, 'Lowest winning bid (cutoff): ' + (r.cutoffBid === null ? '—' : r.cutoffBid + ' gold') + (r.tieAtCutoff ? ' · tie at the cutoff broken by random draw' : '') +
              (r.randomFills ? ' · ' + r.randomFills + ' spare slot' + (r.randomFills > 1 ? 's' : '') + ' filled by random draw from players who did not bid' : '')),
            namesBlock('Eliminated', r.eliminated),
            mine ? h('p', { class: 'small ' + (mine.outcome === 'advanced' ? 'ok' : 'muted') }, 'You: ' + (mine.myBid === null ? 'no bid' : 'bid ' + mine.myBid) + ' → ' + (mine.outcome === 'advanced' ? 'went through, paid ' + mine.paid : 'eliminated')) : null);
        })));
      }
    }
  }

  function rules() {
    return h('details', {}, h('summary', {}, 'How it works'),
      h('ul', {},
        h('li', {}, 'Everyone starts with 100 gold coins (fictional — no real money). You cannot get more.'),
        h('li', {}, 'Each round, secretly bid any whole number from 0 to your gold.'),
        h('li', {}, 'The highest bids go through and pay what they bid. Everyone else is out.'),
        h('li', {}, 'Ties at the cutoff are decided by random draw. Not bidding ranks below a bid of 0.'),
        h('li', {}, 'The last survivor wins The Golden Crown and becomes Ruler of the Kingdom.')));
  }

  function alertsCard(al) {
    if (!al.available) return h('p', { class: 'hint center' }, 'WhatsApp alerts: the host has no WhatsApp number for you.');
    var cb = h('input', { type: 'checkbox', id: 'alerts-cb' });
    cb.checked = al.on;
    var note = h('p', { class: 'hint' }, al.apiOn
      ? 'You will get round reminders and your own results privately on WhatsApp at ' + al.number + '. Turn off any time.'
      : 'Allows the host to send you game reminders on WhatsApp at ' + al.number + '. Turn off any time.');
    cb.addEventListener('change', function () {
      cb.disabled = true;
      PA.api('/api/me/alerts', { token: token, body: { on: cb.checked } }).then(function (r) {
        PA.toast(r.on ? 'WhatsApp alerts on' : 'WhatsApp alerts off', 'good'); keys.alerts = null; return poll(true);
      }).catch(function (e) { cb.checked = !cb.checked; PA.toast(e.message, 'bad'); }).then(function () { cb.disabled = false; });
    });
    return h('div', { class: 'card' }, h('label', { class: 'switch-row', for: 'alerts-cb' }, cb, h('b', {}, '📲 Send me game alerts on WhatsApp')), note);
  }

  function bidForm(me, mc) {
    var bal = me.balance;
    var input = h('input', { class: 'field big', id: 'bid', type: 'text', inputmode: 'numeric', pattern: '[0-9]*', autocomplete: 'off', 'aria-describedby': 'bid-live', maxlength: '7', placeholder: '0–' + bal });
    var live = h('p', { id: 'bid-live', class: 'hint', 'aria-live': 'polite' });
    var err = h('p', { class: 'error', role: 'alert' });
    var btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Lock in my bid');
    function check() {
      var s = input.value.trim();
      if (s === '') return { ok: false, msg: 'Enter any whole number from 0 to ' + bal + '.' };
      if (!/^\d+$/.test(s)) return { ok: false, bad: true, msg: 'Whole numbers only — no decimals, letters or minus signs.' };
      var b = parseInt(s, 10);
      if (b > bal) return { ok: false, bad: true, msg: 'You only have ' + bal + ' gold coins.' };
      return { ok: true, value: b, allIn: b === bal && bal > 0 && !mc.isFinal };
    }
    function update() {
      var c = check();
      live.textContent = c.ok ? 'If you go through you pay ' + c.value + ' and keep ' + (bal - c.value) + ' gold coin' + (bal - c.value === 1 ? '' : 's') + '.' + (c.allIn ? ' ⚠ All-in: you would have 0 gold for the next round.' : '') : c.msg;
      live.className = c.bad ? 'error' : 'hint';
    }
    input.addEventListener('input', update);
    var form = h('form', { class: 'card', novalidate: true },
      h('h2', {}, 'Your secret bid'),
      h('label', { class: 'label', for: 'bid' }, 'Gold coins to bid (0 to ' + bal + ')'),
      input, live, err, btn,
      h('p', { class: 'hint' }, 'Once locked, a bid cannot be changed. Nobody else sees your bid or your balance.'));
    form.addEventListener('submit', function (e) {
      e.preventDefault(); err.textContent = '';
      var c = check();
      if (!c.ok) { err.textContent = c.msg; input.focus(); return; }
      var ask = c.allIn
        ? PA.modal({ title: '⚠ All-in warning', body: 'You are bidding ALL ' + c.value + ' gold coins. If you advance you will have no gold coins for the next round. Do you still want to go all-in?', confirm: 'Yes, go all-in', cancel: 'Change bid' })
        : PA.modal({ title: 'Lock in ' + c.value + ' gold coin' + (c.value === 1 ? '' : 's') + '?', body: 'You cannot change it after locking.', confirm: 'Lock it in', cancel: 'Go back' });
      ask.then(function (yes) {
        if (!yes) return;
        btn.disabled = true;
        submit({ roundId: mc.roundId, nonce: mc.nonce, bid: String(c.value), confirmAllIn: !!c.allIn })
          .catch(function (er) { err.textContent = er.message; }).then(function () { btn.disabled = false; });
      });
    });
    setTimeout(update, 0);
    return form;
  }

  function namesBlock(label, names) {
    if (!names || !names.length) return h('p', { class: 'small muted' }, label + ': nobody');
    if (names.length <= 8) return h('p', { class: 'names small' }, label + ' (' + names.length + '): ' + names.join(', '));
    return h('details', {}, h('summary', {}, label + ' (' + names.length + ') — tap to show'), h('p', { class: 'names small' }, names.join(', ')));
  }
  function voidText(r) {
    if (r.voidReason === 'quorum') return 'Not enough bids (' + (r.voidInfo ? r.voidInfo.submitted + ' of ' + r.voidInfo.eligible + '; needed ' + r.voidInfo.quorum : 'below half') + ').';
    if (r.voidReason === 'server-restart') return 'The game server restarted during this round.';
    return 'The host cancelled it because of a technical problem.';
  }

  poll(true);
})();
