/* The Royal Auction — projector screen (public data only). */
(function () {
  'use strict';
  var h = PA.h, $ = function (id) { return document.getElementById(id); };
  var LOT_ICON = { 'Royal Guard Membership': '🛡️', 'Royal Warhorse': '🐎', 'Castle Ownership': '🏰', 'Royal Treasury Seat': '💰', 'Royal Council Membership': '📜', 'The Golden Crown': '👑' };
  var lastUrl = null, v = 0;

  function poll() {
    PA.api('/api/state' + (v ? '?since=' + v : '')).then(function (S) {
      $('conn').textContent = '';
      if (!S.unchanged) { v = S.v; render(S); }
    }).catch(function () { $('conn').textContent = 'Reconnecting to the game server…'; })
      .then(function () { setTimeout(poll, 2000); });
  }

  setInterval(function () {
    var els = document.querySelectorAll('[data-deadline]');
    for (var i = 0; i < els.length; i++) {
      var left = Number(els[i].getAttribute('data-deadline')) - PA.now();
      els[i].textContent = left > 0 ? PA.fmtClock(left) : "Time's up";
      els[i].classList.toggle('low', left < 10000);
    }
  }, 250);

  function render(S) {
    var G = S.game, c = G.current;
    document.title = S.title + ' — Screen';
    $('title').textContent = S.title;
    if (S.joinUrl !== lastUrl) {
      lastUrl = S.joinUrl;
      var q = PA.clear($('qr'));
      if (lastUrl) q.appendChild(document.importNode(new DOMParser().parseFromString(QR.toSvg(lastUrl, 2), 'image/svg+xml').documentElement, true));
      $('url').textContent = lastUrl || '';
    }
    $('howto').textContent = 'No app, no account. Sign in with your coupon number' + (S.authMode === 'open' ? ' and your name.' : S.authMode === 'pin' ? ' and private PIN.' : '.');
    $('reg').textContent = S.registration.registered + ' of ' + S.registration.roster + ' registered' + (S.registration.frozen ? ' · registration closed' : '');
    var now = PA.clear($('now'));
    now.appendChild(h('h2', {}, 'Now'));
    if (G.champion) now.appendChild(h('div', { class: 'banner crown' }, '👑 ' + G.champion + ' — Ruler of the Kingdom'));
    if (c) {
      now.appendChild(h('p', { class: 'lot' }, (LOT_ICON[c.lot] || '') + ' Round ' + c.number + ' of ' + G.totalRounds + ' — ' + c.lot + (c.attempt > 1 ? ' (replay)' : '')));
      now.appendChild(h('p', { class: 'big countdown', 'data-deadline': String(c.deadline) }));
      now.appendChild(h('p', {}, c.submittedCount + ' of ' + c.eligibleCount + ' bids locked in · ' + c.slots + ' place' + (c.slots === 1 ? '' : 's') + ' available'));
    } else if (!G.champion) {
      now.appendChild(h('p', { class: 'muted' }, G.status === 'idle' ? 'The auction has not started yet.' : 'Next round coming up…'));
    }
    if (G.status !== 'idle') now.appendChild(h('p', { class: 'muted' }, G.activeCount + ' of ' + G.playerCount + ' still in · Players going through: ' + G.schedule.join(' → ')));
    var last = PA.clear($('last'));
    var lr = G.history[G.history.length - 1];
    if (!lr) { last.hidden = true; return; }
    last.hidden = false;
    if (lr.status === 'void') { last.appendChild(h('div', { class: 'banner warn' }, 'Round ' + lr.number + ' did not count — it will be replayed. No gold was spent.')); return; }
    last.appendChild(h('h2', {}, 'Round ' + lr.number + ' results — ' + lr.lot));
    last.appendChild(h('p', {}, 'Lowest winning bid: ' + (lr.cutoffBid === null ? '—' : lr.cutoffBid + ' gold') + (lr.tieAtCutoff ? ' (tie → random draw)' : '')));
    last.appendChild(h('h3', {}, 'Eliminated (' + lr.eliminated.length + ')'));
    last.appendChild(h('p', { class: 'names' }, lr.eliminated.join(' · ') || 'nobody'));
  }
  poll();
})();
