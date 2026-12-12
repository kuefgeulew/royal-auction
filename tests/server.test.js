'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { boot, setupPlayers, me, bid, reqId, sleep, rosterText } = require('./helpers');

/* ---------- registration & security ---------- */

test('70 players register concurrently; tokens unique; 70 concurrent state reads', async () => {
  const t = await boot();
  try {
    const people = await setupPlayers(t, 70);
    assert.equal(new Set(people.map((p) => p.token)).size, 70);
    assert.equal(t.app.state.roster.filter((p) => p.registered).length, 70);
    const reads = await Promise.all(people.map((p) => t.call('/api/state', { token: p.token })));
    reads.forEach((r, i) => { assert.equal(r.status, 200); assert.equal(r.body.me.name, people[i].name); assert.equal(r.body.me.coupon, people[i].coupon); });
    assert.equal(people[0].coupon, '00001'); // leading zeros preserved end to end
  } finally { await t.close(); }
});

test('wrong PIN, lockout, repeat registration, unknown coupon, frozen roster', async () => {
  const t = await boot();
  try {
    const people = await setupPlayers(t, 6, { register: false });
    const [a, b, c, d] = people;
    const wrong = a.pin === '000000' ? '111111' : '000000';
    let r = await t.call('/api/register', { body: { coupon: a.coupon, pin: wrong } });
    assert.equal(r.status, 401); assert.equal(r.body.error, 'INVALID_CREDENTIALS');
    r = await t.call('/api/register', { body: { coupon: '99999', pin: '123456' } });
    assert.equal(r.status, 401); assert.equal(r.body.error, 'INVALID_CREDENTIALS'); // same message: no coupon enumeration
    r = await t.call('/api/register', { body: { coupon: '1', pin: a.pin } });   // leading zeros matter
    assert.equal(r.status, 401);
    for (let i = 0; i < 4; i++) await t.call('/api/register', { body: { coupon: a.coupon, pin: wrong } });
    r = await t.call('/api/register', { body: { coupon: a.coupon, pin: a.pin } });
    assert.equal(r.status, 429); assert.equal(r.body.error, 'LOCKED');
    assert.ok(r.headers.get('retry-after'));
    const rec = await t.host('/api/host/recover', { coupon: a.coupon });
    assert.equal(rec.status, 200); assert.match(rec.body.pin, /^\d{6}$/);
    r = await t.call('/api/register', { body: { coupon: a.coupon, pin: rec.body.pin } });
    assert.equal(r.status, 200);
    r = await t.call('/api/register', { body: { coupon: a.coupon, pin: rec.body.pin } });
    assert.equal(r.status, 409); assert.equal(r.body.error, 'ALREADY_REGISTERED');
    for (const p of [b, c]) assert.equal((await t.call('/api/register', { body: { coupon: p.coupon, pin: p.pin } })).status, 200);
    assert.equal((await t.host('/api/host/start', {})).status, 200);
    r = await t.call('/api/register', { body: { coupon: d.coupon, pin: d.pin } });
    assert.equal(r.status, 403); assert.equal(r.body.error, 'REGISTRATION_FROZEN');
    r = await t.host('/api/host/roster', { text: rosterText(8) });
    assert.equal(r.status, 409); assert.equal(r.body.error, 'FROZEN');
    r = await t.host('/api/host/recover', { coupon: d.coupon });
    assert.equal(r.status, 409); assert.equal(r.body.error, 'NEVER_REGISTERED');
    assert.equal(t.app.state.registration.participants.length, 3);
  } finally { await t.close(); }
});

test('duplicate raffle numbers in an import are rejected atomically', async () => {
  const t = await boot();
  try {
    const r = await t.host('/api/host/roster', { text: '001,A\n002,B\n001,C\n004,D' });
    assert.equal(r.status, 400); assert.equal(r.body.error, 'ROSTER_INVALID');
    assert.ok(r.body.errors.some((e) => /duplicate raffle coupon 001/.test(e)));
    assert.equal(t.app.state.roster.length, 0);
  } finally { await t.close(); }
});

test('global failed-login pause kicks in under a guessing burst', async () => {
  const t = await boot({ options: { globalMaxFails: 20 } });
  try {
    await setupPlayers(t, 5, { register: false });
    const res = await Promise.all(Array.from({ length: 30 }, (_, i) => t.call('/api/register', { body: { coupon: 'X' + i, pin: '123456' } })));
    assert.ok(res.some((r) => r.status === 429 && r.body.error === 'BUSY'));
  } finally { await t.close(); }
});

test('recovery: new PIN, old token revoked, same identity and progress', async () => {
  const t = await boot();
  try {
    const people = await setupPlayers(t, 5);
    await t.host('/api/host/start', {});
    const p = people[0];
    assert.equal((await bid(t, p, '30')).status, 200);
    const oldPin = p.pin;
    const rec = await t.host('/api/host/recover', { coupon: p.coupon });
    assert.equal(rec.status, 200); assert.notEqual(rec.body.pin, oldPin);
    let s = await t.call('/api/state', { token: p.token });
    assert.equal(s.body.me, undefined); assert.equal(s.body.sessionError, 'NO_SESSION');
    assert.equal((await t.call('/api/bid', { token: p.token, body: { bid: 1, requestId: reqId() } })).status, 401);
    assert.equal((await t.call('/api/register', { body: { coupon: p.coupon, pin: oldPin } })).status, 401);
    const r = await t.call('/api/register', { body: { coupon: p.coupon, pin: rec.body.pin } });
    assert.equal(r.status, 200); assert.equal(r.body.recovered, true);
    s = await t.call('/api/state', { token: r.body.token });
    assert.equal(s.body.me.id, p.id);
    assert.equal(s.body.me.current.submitted, true);
    assert.equal(s.body.me.current.myBid, 30);
  } finally { await t.close(); }
});

/* ---------- bids ---------- */

test('bid validation: invalid, over-budget, fractional, negative, zero, all-in, stale, duplicate', async () => {
  const t = await boot();
  try {
    const people = await setupPlayers(t, 8);
    await t.host('/api/host/start', {});
    const [a, b, c, d] = people;
    for (const [val, code] of [['abc', 'BID_NOT_NUMBER'], ['', 'BID_EMPTY'], ['12.5', 'BID_NOT_INTEGER'], [7.25, 'BID_NOT_INTEGER'], ['-5', 'BID_NEGATIVE'], [-1, 'BID_NEGATIVE'], ['101', 'OVER_BUDGET'], [100000, 'OVER_BUDGET'], [null, 'BID_NOT_NUMBER']]) {
      const r = await bid(t, a, val);
      assert.equal(r.status, 400, `bid ${val}`); assert.equal(r.body.error, code, `bid ${val}`);
    }
    let r = await bid(t, a, '100');
    assert.equal(r.status, 400); assert.equal(r.body.error, 'ALL_IN_CONFIRM_REQUIRED');
    r = await bid(t, a, '100', { confirmAllIn: true });
    assert.equal(r.status, 200); assert.equal(r.body.bid, 100);
    assert.equal((await bid(t, b, 0)).status, 200);                  // zero is valid
    const s = await me(t, c);
    r = await t.call('/api/bid', { token: c.token, body: { roundId: s.me.current.roundId, nonce: 'wrong-nonce', bid: 5, requestId: reqId() } });
    assert.equal(r.status, 409); assert.equal(r.body.error, 'STALE_ROUND');
    r = await t.call('/api/bid', { token: c.token, body: { roundId: 'r_old', nonce: s.me.current.nonce, bid: 5, requestId: reqId() } });
    assert.equal(r.status, 409); assert.equal(r.body.error, 'STALE_ROUND');
    const body = { roundId: s.me.current.roundId, nonce: s.me.current.nonce, bid: '15', requestId: reqId() };
    const [r1, r2, r3] = await Promise.all([1, 2, 3].map(() => t.call('/api/bid', { token: c.token, body })));
    assert.deepEqual([r1.status, r2.status, r3.status], [200, 200, 200]);
    assert.equal([r1, r2, r3].filter((x) => x.body.duplicate).length, 2);   // idempotent retries
    r = await t.call('/api/bid', { token: c.token, body: Object.assign({}, body, { bid: '16' }) });
    assert.equal(r.status, 409); assert.equal(r.body.error, 'ALREADY_SUBMITTED');
    r = await t.call('/api/bid', { token: c.token, body: Object.assign({}, body, { requestId: reqId() }) });
    assert.equal(r.status, 409);
    assert.equal(t.app.currentRound().submissions[c.id].bid, 15);
    r = await t.call('/api/bid', { token: d.token, body: { roundId: body.roundId, nonce: body.nonce, bid: 1 } });
    assert.equal(r.status, 400); assert.equal(r.body.error, 'BAD_REQUEST_ID');
    r = await t.call('/api/bid', { body: { roundId: body.roundId, nonce: body.nonce, bid: 1, requestId: reqId() } });
    assert.equal(r.status, 401);
  } finally { await t.close(); }
});

test('full auction at 70 players: 47/28/14/7/3/1, balances only from own bids, no overdrafts', async () => {
  const t = await boot();
  try {
    const people = await setupPlayers(t, 70);
    await t.host('/api/host/start', {});
    const expected = [47, 28, 14, 7, 3, 1];
    const bal = Object.fromEntries(people.map((p) => [p.id, 100]));
    for (let round = 0; round < 6; round++) {
      const alive = people.filter((p) => t.app.game.players[p.id].active);
      const bids = await Promise.all(alive.map(async (p, i) => {
        const amount = Math.min(bal[p.id], (i * 7 + round * 3) % 23);
        const r = await bid(t, p, String(amount), { confirmAllIn: true });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        return [p.id, amount];
      }));
      const g = t.app.game;
      const res = g.rounds.filter((r) => r.status === 'resolved')[round].result;
      assert.equal(res.advancing.length, expected[round]);
      for (const [id, amount] of bids) if (res.advancing.includes(id)) bal[id] -= amount;
      for (const id of Object.keys(bal)) if (g.players[id].active) { assert.equal(g.players[id].balance, bal[id]); assert.ok(bal[id] >= 0); }
      if (round < 5) await t.host('/api/host/open', {});
    }
    const pub = (await t.call('/api/state')).body;
    assert.equal(pub.game.status, 'finished');
    assert.ok(pub.game.champion);
    assert.equal(pub.game.history[5].lot, 'The Golden Crown');
    assert.equal(pub.game.history.reduce((n, r) => n + r.eliminated.length, 0), 69);
  } finally { await t.close(); }
});

test('final round needs no all-in confirmation', async () => {
  const t = await boot();
  try {
    const people = await setupPlayers(t, 3);    // schedule [2, 1]
    await t.host('/api/host/start', {});
    for (const [p, a] of [[people[0], '10'], [people[1], '20'], [people[2], '0']]) assert.equal((await bid(t, p, a)).status, 200);
    await t.host('/api/host/open', {});
    const alive = people.filter((p) => t.app.game.players[p.id].active);
    const r = await bid(t, alive[0], String(t.app.game.players[alive[0].id].balance));
    assert.equal(r.status, 200);
  } finally { await t.close(); }
});

test('70 simultaneous bids alongside 70 simultaneous state polls; durable before acknowledgement', async () => {
  const t = await boot({ fsync: true });
  try {
    const people = await setupPlayers(t, 70);
    await t.host('/api/host/start', {});
    const states = await Promise.all(people.map((p) => me(t, p)));
    const reqs = [];
    people.forEach((p, i) => {
      const c = states[i].me.current;
      reqs.push(t.call('/api/bid', { token: p.token, body: { roundId: c.roundId, nonce: c.nonce, bid: String(i % 50), requestId: reqId() } }));
      reqs.push(t.call('/api/state', { token: p.token }));
    });
    const started = Date.now();
    const res = await Promise.all(reqs);
    const elapsed = Date.now() - started;
    assert.deepEqual(res.filter((r) => r.status !== 200).map((r) => r.body), []);
    const g = t.app.game;
    assert.equal(g.rounds[0].status, 'resolved');                  // all 70 bid -> resolved immediately
    assert.equal(Object.keys(g.rounds[0].submissions).length, 70);
    const saved = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'state.json'), 'utf8'));
    assert.equal(saved.game.rounds[0].status, 'resolved');
    console.log(`    140 concurrent requests (70 bids + 70 polls) answered in ${elapsed} ms (fsync on)`);
  } finally { await t.close(); }
});

test('no leakage: players, spectators and host never see others\' bids, balances, PINs or tokens', async () => {
  const t = await boot();
  try {
    const people = await setupPlayers(t, 8);
    await t.host('/api/host/start', {});
    const unique = [93, 77, 61, 45, 37, 29, 13, 0];
    for (let i = 0; i < 8; i++) assert.equal((await bid(t, people[i], String(unique[i]), { confirmAllIn: true })).status, 200);
    const FORBIDDEN = ['submissions', 'payments', 'pin', 'tokenHash', 'hostKey', 'requestId', 'tieKeys', 'advancing', 'token'];
    const scan = (obj, p, allow) => {
      if (Array.isArray(obj)) return obj.forEach((x, i) => scan(x, p + '[' + i + ']', allow));
      if (!obj || typeof obj !== 'object') return;
      for (const [k, v] of Object.entries(obj)) {
        const q = p + '.' + k;
        assert.ok(!FORBIDDEN.includes(k), 'forbidden key ' + q);
        if (['balance', 'myBid', 'nonce', 'paid'].includes(k)) assert.ok(allow(q), 'private field outside own view ' + q);
        scan(v, q, allow);
      }
    };
    const viewer = people[7];
    const view = (await t.call('/api/state', { token: viewer.token })).body;
    scan(view, '$', (q) => q.startsWith('$.me.'));
    assert.equal(view.me.history[0].myBid, 0);
    scan((await t.call('/api/state')).body, '$', () => false);
    const hostView = (await t.host('/api/host/state')).body;
    scan(hostView, '$', () => false);
    const all = JSON.stringify(view) + JSON.stringify(hostView);
    for (const p of people) assert.ok(!all.includes('"' + p.pin + '"') && !all.includes('PIN: ' + p.pin), 'PIN leaked');
    for (const n of [93, 77, 61]) assert.ok(!new RegExp(`"(bid|myBid|balance)":${n}\\b`).test(JSON.stringify(view.game) + JSON.stringify(hostView.game)));
  } finally { await t.close(); }
});

/* ---------- deadlines, quorum, voids ---------- */

test('deadline: round resolves at server deadline; late bids refused; missed bidders ranked last', async () => {
  const t = await boot();
  try {
    const people = await setupPlayers(t, 6);
    await t.host('/api/host/config', { roundSeconds: 1 });
    await t.host('/api/host/start', {});
    const s = await me(t, people[5]);
    for (const p of people.slice(0, 4)) assert.equal((await bid(t, p, '5')).status, 200);
    await sleep(1500);
    assert.equal(t.app.game.rounds[0].status, 'resolved');
    const r = await t.call('/api/bid', { token: people[5].token, body: { roundId: s.me.current.roundId, nonce: s.me.current.nonce, bid: 5, requestId: reqId() } });
    assert.equal(r.status, 409); assert.equal(r.body.error, 'NO_OPEN_ROUND');
    const res = t.app.game.rounds[0].result;
    assert.ok(res.eliminated.includes(people[5].id) && res.eliminated.includes(people[4].id));
  } finally { await t.close(); }
});

test('quorum not met: round void, no deductions/eliminations, replay with new nonce', async () => {
  const t = await boot();
  try {
    const people = await setupPlayers(t, 8);
    await t.host('/api/host/config', { roundSeconds: 1 });
    await t.host('/api/host/start', {});
    for (const p of people.slice(0, 3)) assert.equal((await bid(t, p, '40')).status, 200);   // 3 < quorum 4
    const oldNonce = t.app.game.rounds[0].nonce;
    await sleep(1500);
    const g = t.app.game;
    assert.equal(g.rounds[0].status, 'void'); assert.equal(g.rounds[0].voidReason, 'quorum');
    assert.ok(Object.values(g.players).every((p) => p.active && p.balance === 100));
    assert.equal((await t.call('/api/state')).body.game.next.action, 'replay');
    assert.equal((await t.host('/api/host/open', {})).status, 200);
    const r2 = t.app.currentRound();
    assert.equal(r2.number, 1); assert.equal(r2.attempt, 2); assert.notEqual(r2.nonce, oldNonce);
    const r = await t.call('/api/bid', { token: people[4].token, body: { roundId: g.rounds[0].id, nonce: oldNonce, bid: 1, requestId: reqId() } });
    assert.equal(r.status, 409);
  } finally { await t.close(); }
});

test('host void only for unresolved rounds; resolved results cannot be changed', async () => {
  const t = await boot();
  try {
    const people = await setupPlayers(t, 4);
    await t.host('/api/host/start', {});
    assert.equal((await t.host('/api/host/void', {})).status, 400);               // needs confirmation
    assert.equal((await t.host('/api/host/void', { confirm: true })).status, 200);
    assert.equal(t.app.game.rounds[0].voidReason, 'host-technical');
    assert.equal((await t.host('/api/host/void', { confirm: true })).status, 409);
    await t.host('/api/host/open', {});
    for (const p of people) await bid(t, p, '1');
    assert.equal(t.app.game.rounds[1].status, 'resolved');
    const r = await t.host('/api/host/void', { confirm: true });
    assert.equal(r.status, 409); assert.equal(r.body.error, 'NOTHING_TO_VOID');
  } finally { await t.close(); }
});

/* ---------- persistence ---------- */

test('persistence: restart restores completed rounds, sessions, opt-ins; open round is voided', async () => {
  let t = await boot();
  const dataDir = t.dataDir;
  const people = await setupPlayers(t, 6, { optin: (i) => i === 2 });
  await t.host('/api/host/start', {});
  for (let i = 0; i < 6; i++) await bid(t, people[i], String(i * 10));           // resolves round 1
  await t.host('/api/host/open', {});
  const before = JSON.parse(JSON.stringify(t.app.game.players));
  await t.close();

  t = await boot({ dataDir });
  try {
    const g = t.app.game;
    assert.equal(g.rounds[0].status, 'resolved');
    assert.deepEqual(g.players, before);
    assert.equal(g.rounds[1].status, 'void'); assert.equal(g.rounds[1].voidReason, 'server-restart');
    assert.equal(t.app.state.registration.frozen, true);
    const s = await me(t, people[5]);                                             // token still valid
    assert.equal(s.me.id, people[5].id);
    assert.equal(s.me.history[0].myBid, 50);
    assert.equal(t.app.byCoupon.get(people[1].coupon).optin, true);
    const host = (await t.host('/api/host/state')).body;
    assert.equal(host.restoredVoids.length, 1);
    assert.ok(host.notices.some((n) => n.kind === 'void' && /server restarted/.test(n.text)));   // feed tells players
    assert.equal((await t.host('/api/host/open', {})).status, 200);
    assert.equal(t.app.currentRound().attempt, 2);
  } finally { await t.close(); }
});

/* ---------- host security ---------- */

function rawStatus(t, p, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: t.srv.port, path: p, headers }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end();
  });
}

test('host controls: key required, localhost Host header, tunnel-forwarded requests refused', async () => {
  const t = await boot();
  try {
    await setupPlayers(t, 3);
    assert.equal((await t.call('/api/host/state')).status, 401);
    assert.equal((await t.call('/api/host/state', { hostKey: 'wrong' })).status, 401);
    assert.equal((await t.call('/api/host/start', { body: {}, hostKey: 'nope' })).status, 401);
    assert.equal(await rawStatus(t, '/api/host/state', { host: 'evil.example', 'x-host-key': t.key }), 403);
    assert.equal(await rawStatus(t, '/api/host/bootstrap', { host: 'evil.example' }), 403);
    assert.equal(await rawStatus(t, '/api/host/state', { host: 'localhost', 'x-host-key': t.key }), 200);
    // A tunnel (cloudflared/ngrok) connects from 127.0.0.1 and may rewrite Host to localhost — still refused.
    for (const hdr of [{ 'cf-connecting-ip': '203.0.113.9' }, { 'x-forwarded-for': '203.0.113.9' }, { forwarded: 'for=203.0.113.9' }]) {
      assert.equal(await rawStatus(t, '/api/host/bootstrap', Object.assign({ host: 'localhost' }, hdr)), 403);
      assert.equal(await rawStatus(t, '/api/host/state', Object.assign({ host: 'localhost', 'x-host-key': t.key }, hdr)), 403);
    }
    assert.equal(await rawStatus(t, '/api/state', { host: 'abc.trycloudflare.com', 'cf-connecting-ip': '203.0.113.9' }), 200); // players fine via tunnel
    const tok = (await t.call('/api/register', { body: { coupon: t.app.state.roster[0].coupon, pin: t.app.state.roster[0].pin } })).body.token;
    assert.equal((await t.call('/api/host/state', { token: tok })).status, 401);
    const r = await fetch(t.base + '/api/register', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
    assert.equal(r.status, 415);
  } finally { await t.close(); }
});

test('reset requires typed confirmation; static files safe; security headers present', async () => {
  const t = await boot();
  try {
    await setupPlayers(t, 3);
    assert.equal((await t.host('/api/host/reset', { scope: 'all', confirm: 'yes' })).status, 400);
    assert.equal((await t.host('/api/host/reset', { scope: 'game', confirm: 'RESET GAME' })).status, 200);
    assert.equal(t.app.state.roster.length, 3);
    assert.equal((await t.host('/api/host/reset', { scope: 'all', confirm: 'RESET EVERYTHING' })).status, 200);
    assert.equal(t.app.state.roster.length, 0);
    const page = await fetch(t.base + '/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    for (const bad of ['/../server.js', '/%2e%2e/server.js', '/lib/app.js', '/data/state.json', '/..%2fserver.js']) {
      assert.equal((await fetch(t.base + bad)).status, 404, bad);
    }
  } finally { await t.close(); }
});

/* ---------- WhatsApp: manual feed ---------- */

test('notification feed: round open, results, champion; group text never contains PINs or private numbers', async () => {
  const t = await boot();
  try {
    const people = await setupPlayers(t, 3);
    await t.host('/api/host/config', { joinUrl: 'https://abc.trycloudflare.com/', title: 'Human Bid' });
    await t.host('/api/host/start', {});
    let host = (await t.host('/api/host/state')).body;
    const open = host.notices[0];
    assert.equal(open.kind, 'round-open');
    assert.match(open.text, /Human Bid: ROUND 1 of 2 is OPEN — Royal Guard Membership/);
    assert.match(open.text, /3 players compete for 2 places/);
    assert.match(open.text, /https:\/\/abc\.trycloudflare\.com\//);
    assert.equal(open.shareLink, 'https://wa.me/?text=' + encodeURIComponent(open.text));
    assert.equal(open.api, null);                                              // manual mode
    await bid(t, people[0], '37'); await bid(t, people[1], '12'); await bid(t, people[2], '5');
    host = (await t.host('/api/host/state')).body;
    const res = host.notices[0];
    assert.equal(res.kind, 'result');
    assert.match(res.text, /Out \(1\): Player 003/);
    assert.match(res.text, /Lowest winning bid: 12 gold/);
    assert.ok(!res.text.includes('37'), 'individual bid leaked');
    await t.host('/api/host/open', {});
    await bid(t, people[0], '10'); await bid(t, people[1], '20');
    host = (await t.host('/api/host/state')).body;
    const kinds = host.notices.map((n) => n.kind);
    assert.deepEqual(kinds.slice(0, 2), ['champion', 'result']);
    assert.match(host.notices[0].text, /Player 002 is Ruler of the Kingdom/);
    for (const n of host.notices) for (const p of people) assert.ok(!n.text.includes(p.pin) && !n.text.includes('+8801700'), 'private data in group text');
    // mark handled
    assert.equal((await t.host('/api/host/notice-done', { id: host.notices[0].id, handled: true })).status, 200);
    assert.equal(t.app.state.notices[0].handled, true);
    // presets exist and carry the link
    assert.ok(host.presets.some((p) => p.key === 'rules' && p.text.includes('https://abc.trycloudflare.com/')));
  } finally { await t.close(); }
});

test('last-call notice fires once near the deadline and void notice on quorum failure', async () => {
  const t = await boot();
  try {
    await setupPlayers(t, 6);
    await t.host('/api/host/config', { roundSeconds: 20 });
    await t.host('/api/host/whatsapp', { lastCallSeconds: 5 });
    await t.host('/api/host/start', {});
    const r = t.app.currentRound();
    r.deadline = Date.now() + 4000;                        // jump close to the deadline
    await sleep(600);
    let host = (await t.host('/api/host/state')).body;
    assert.equal(host.notices[0].kind, 'last-call');
    assert.match(host.notices[0].text, /about [34] seconds left in Round 1 — 0 of 6 bids are in/);
    await sleep(600);
    assert.equal(t.app.state.notices.filter((n) => n.kind === 'last-call').length, 1);
    await sleep(4000);                                     // nobody bid -> void
    host = (await t.host('/api/host/state')).body;
    assert.equal(host.notices[0].kind, 'void');
    assert.match(host.notices[0].text, /did not count \(not enough bids\)/);
  } finally { await t.close(); }
});

test('custom instruction: PINs refused, audience checks, API required for auto-send', async () => {
  const t = await boot();
  try {
    const people = await setupPlayers(t, 4);
    let r = await t.host('/api/host/notice', { text: 'Your PIN is ' + people[0].pin });
    assert.equal(r.status, 400); assert.equal(r.body.error, 'CONTAINS_PIN');
    r = await t.host('/api/host/notice', { text: 'Gather at the main stage in 5 minutes!' });
    assert.equal(r.status, 200);
    assert.equal(t.app.state.notices[0].kind, 'custom');
    r = await t.host('/api/host/notice', { text: 'hello', audience: 'everyone', sendApi: true });
    assert.equal(r.status, 409); assert.equal(r.body.error, 'API_OFF');
    r = await t.host('/api/host/notice', { text: 'hello', audience: 'nobody' });
    assert.equal(r.status, 400);
  } finally { await t.close(); }
});

test('player WhatsApp alert opt-in/out; refused without a number; own number masked', async () => {
  const t = await boot();
  try {
    await t.host('/api/host/roster', { text: '001,Has Number,+8801711111111\n002,No Number,\n003,Third,+8801722222222' });
    const reg = async (c) => (await t.call('/api/register', { body: { coupon: c, pin: t.app.byCoupon.get(c).pin } })).body.token;
    const a = await reg('001'), b = await reg('002');
    let s = (await t.call('/api/state', { token: a })).body.me;
    assert.equal(s.alerts.available, true); assert.equal(s.alerts.on, false); assert.equal(s.alerts.number, '+880 •••• 111');
    assert.equal((await t.call('/api/me/alerts', { token: a, body: { on: true } })).body.on, true);
    assert.equal(t.app.byCoupon.get('001').optin, true);
    assert.equal((await t.call('/api/me/alerts', { token: a, body: { on: false } })).body.on, false);
    const r = await t.call('/api/me/alerts', { token: b, body: { on: true } });
    assert.equal(r.status, 409); assert.equal(r.body.error, 'NO_NUMBER');
    s = (await t.call('/api/state', { token: a })).body;
    assert.ok(!JSON.stringify(s).includes('+8801711111111'));          // full number never echoed
    assert.ok(!JSON.stringify(s).includes('+8801722222222'));
  } finally { await t.close(); }
});

/* ---------- WhatsApp: automatic sending via (mock) Cloud API ---------- */

function mockGraph(respond) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const call = { method: req.method, url: req.url, auth: req.headers.authorization, body: JSON.parse(body || '{}') };
      calls.push(call);
      const [status, json] = respond(call, calls);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(json));
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ calls, url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((x) => srv.close(x)) })));
}
const okReply = (call) => [200, { messaging_product: 'whatsapp', contacts: [{ input: call.body.to, wa_id: call.body.to }], messages: [{ id: 'wamid.' + Math.random().toString(36).slice(2) }] }];
async function until(fn, ms = 5000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(50); } return false; }

test('Cloud API: config validation, token never returned, test send', async () => {
  const g = await mockGraph(okReply);
  const t = await boot({ waBaseUrl: g.url });
  try {
    let r = await t.host('/api/host/whatsapp', { enabled: true });
    assert.equal(r.status, 400); assert.equal(r.body.error, 'API_INCOMPLETE');
    assert.equal((await t.host('/api/host/whatsapp', { phoneNumberId: '+8801711' })).body.error, 'BAD_PHONE_ID');
    assert.equal((await t.host('/api/host/whatsapp', { templates: { roundOpen: 'Bad Name!' } })).body.error, 'BAD_TEMPLATE');
    assert.equal((await t.host('/api/host/whatsapp', { apiVersion: 'latest' })).body.error, 'BAD_VERSION');
    const token = 'EAAG' + 'x'.repeat(60) + 'TOK9';
    r = await t.host('/api/host/whatsapp', { phoneNumberId: '1234567890', token, enabled: true });
    assert.equal(r.status, 200); assert.equal(r.body.waApi.tokenSet, true); assert.equal(r.body.waApi.tokenHint, '…TOK9');
    const hv = await t.host('/api/host/state');
    assert.ok(!hv.text.includes(token), 'token leaked to dashboard');
    r = await t.host('/api/host/whatsapp-test', { to: '+8801711111111' });
    assert.equal(r.body.ok, true);
    const call = g.calls[0];
    assert.equal(call.url, '/v23.0/1234567890/messages');
    assert.equal(call.auth, 'Bearer ' + token);
    assert.equal(call.body.messaging_product, 'whatsapp');
    assert.equal(call.body.to, '8801711111111');
    assert.equal(call.body.type, 'template');
    assert.equal(call.body.template.name, 'bid_announcement');
    assert.equal(call.body.template.language.code, 'en');
  } finally { await t.close(); await g.close(); }
});

test('Cloud API: round-open/last-call/results go one-to-one ONLY to opted-in players with their own data', async () => {
  const g = await mockGraph(okReply);
  const t = await boot({ waBaseUrl: g.url });
  try {
    // players 1,2,3 opted in via roster; 4 opts in on their phone; 5,6 never
    const people = await setupPlayers(t, 6, { optin: (i) => i <= 3 });
    await t.call('/api/me/alerts', { token: people[3].token, body: { on: true } });
    await t.host('/api/host/config', { roundSeconds: 20, joinUrl: 'https://abc.trycloudflare.com/' });
    await t.host('/api/host/whatsapp', { phoneNumberId: '1234567890', token: 'EAAG' + 'y'.repeat(60), enabled: true, lastCallSeconds: 5 });
    await t.host('/api/host/start', {});
    assert.ok(await until(() => g.calls.length === 4));
    const to = (calls) => calls.map((c) => c.body.to).sort();
    const optedNumbers = people.slice(0, 4).map((p) => t.app.byId.get(p.id).whatsapp.slice(1)).sort();
    assert.deepEqual(to(g.calls), optedNumbers);
    const p0 = g.calls.find((c) => c.body.to === optedNumbers[0]);
    assert.equal(p0.body.template.name, 'bid_round_open');
    const params = p0.body.template.components[0].parameters.map((x) => x.text);
    assert.deepEqual(params, ['1', '3', 'Royal Guard Membership', '100', '20', 'https://abc.trycloudflare.com/']);
    // two opted-in players bid, then last call -> only the 2 opted-in NON-bidders get it
    await bid(t, people[0], '30'); await bid(t, people[1], '10');
    g.calls.length = 0;
    t.app.currentRound().deadline = Date.now() + 4000;
    assert.ok(await until(() => g.calls.length === 2));
    assert.deepEqual(to(g.calls), [people[2], people[3]].map((p) => t.app.byId.get(p.id).whatsapp.slice(1)).sort());
    assert.ok(g.calls.every((c) => c.body.template.name === 'bid_last_call'));
    // finish the round -> personal results to all 4 opted-in
    g.calls.length = 0;
    for (const p of people.slice(2)) await bid(t, p, '20');
    assert.ok(await until(() => g.calls.length === 4));
    const mine = g.calls.find((c) => c.body.to === t.app.byId.get(people[0].id).whatsapp.slice(1)).body.template;
    assert.equal(mine.name, 'bid_round_result');
    assert.deepEqual(mine.components[0].parameters.map((x) => x.text), ['1', 'went through to the next round', '70', '20 gold']);
    // feed shows delivery counts
    const host = (await t.host('/api/host/state')).body;
    const resItem = host.notices.find((n) => n.kind === 'result');
    assert.deepEqual([resItem.api.recipients, resItem.api.sent, resItem.api.failed], [4, 4, 0]);
  } finally { await t.close(); await g.close(); }
});

test('Cloud API: retries 5xx, records permanent errors with masked numbers, triggers can be switched off', async () => {
  let failing = null;
  const g = await mockGraph((call, calls) => {
    if (call.body.to === failing) return [400, { error: { code: 131026, message: 'Message undeliverable' } }];
    if (calls.filter((c) => c.body.to === call.body.to).length === 1 && call.body.to.endsWith('2')) return [503, { error: { message: 'busy' } }];
    return okReply(call);
  });
  const t = await boot({ waBaseUrl: g.url });
  try {
    const people = await setupPlayers(t, 3, { optin: () => true });
    failing = t.app.byId.get(people[0].id).whatsapp.slice(1);
    await t.host('/api/host/whatsapp', { phoneNumberId: '1234567890', token: 'EAAG' + 'z'.repeat(60), enabled: true });
    await t.host('/api/host/start', {});
    assert.ok(await until(() => { const n = t.app.state.notices.find((x) => x.kind === 'round-open'); return n && n.api.sent + n.api.failed === 3; }, 8000));
    const n = t.app.state.notices.find((x) => x.kind === 'round-open');
    assert.equal(n.api.sent, 2); assert.equal(n.api.failed, 1);
    assert.match(n.api.errors[0], /^\+880 •••• \d{3}: 131026: Message undeliverable$/);
    assert.equal(g.calls.filter((c) => c.body.to.endsWith('2')).length, 2);     // retried once after 503
    // switch off the results trigger -> feed item still appears, but no API sends
    await t.host('/api/host/whatsapp', { auto: { results: false } });
    g.calls.length = 0;
    for (const p of people) await bid(t, p, '1');
    await sleep(300);
    assert.equal(g.calls.length, 0);
    assert.equal(t.app.state.notices[0].kind, 'result');
    assert.equal(t.app.state.notices[0].api, null);
  } finally { await t.close(); await g.close(); }
});

test('Cloud API: custom announcement to unregistered opted-in people (registration reminder)', async () => {
  const g = await mockGraph(okReply);
  const t = await boot({ waBaseUrl: g.url });
  try {
    const people = await setupPlayers(t, 5, { register: false, optin: (i) => i !== 5 });
    await t.call('/api/register', { body: { coupon: people[0].coupon, pin: people[0].pin } });
    await t.host('/api/host/whatsapp', { phoneNumberId: '1234567890', token: 'EAAG' + 'w'.repeat(60), enabled: true });
    const r = await t.host('/api/host/notice', { text: 'Registration closes in 5 minutes - open the link now!', audience: 'unregistered', sendApi: true });
    assert.equal(r.body.queued, 3);                           // players 2,3,4 (1 registered, 5 not opted in)
    assert.ok(await until(() => g.calls.length === 3));
    assert.ok(g.calls.every((c) => c.body.template.name === 'bid_announcement' && c.body.template.components[0].parameters[0].text.startsWith('Registration closes')));
  } finally { await t.close(); await g.close(); }
});

test('private PIN messages: one-to-one wa.me links with the PIN; never in the group feed', async () => {
  const t = await boot();
  try {
    const people = await setupPlayers(t, 5, { register: false });
    await t.host('/api/host/config', { joinUrl: 'http://192.168.1.50:8080/', whatsappGroupLink: 'https://chat.whatsapp.com/AbCdEfGhIjKlMn' });
    assert.equal((await t.host('/api/host/config', { whatsappGroupLink: 'https://evil.example/x' })).status, 400);
    const msgs = (await t.host('/api/host/messages')).body.messages;
    assert.equal(msgs.length, 5);
    for (const m of msgs) {
      assert.match(m.waLink, /^https:\/\/wa\.me\/8801700\d{6}\?text=/);
      const p = people.find((x) => x.coupon === m.coupon);
      assert.ok(decodeURIComponent(m.waLink.split('text=')[1]).includes('PIN: ' + p.pin));
    }
    const host = (await t.host('/api/host/state')).body;
    for (const p of people) assert.ok(!host.presets.some((x) => x.text.includes(p.pin)));
    const csv = await (await fetch(t.base + '/api/host/roster.csv', { headers: { 'x-host-key': t.key } })).text();
    assert.ok(csv.includes('00001,Player 001,+8801700000001,no,' + people[0].pin));
  } finally { await t.close(); }
});

test('cloud env: fixed host key works remotely; public URL becomes the join link; key survives restart', async () => {
  const { start } = require('../server');
  const dataDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pa-cloud-'));
  const hostKey = 'test-host-key-0123456789';
  const opts = { port: 0, dataDir, quiet: true, fsync: false, allowRemoteHost: true, hostKey, publicUrl: 'https://royal.example.com' };
  let srv = await start(opts);
  try {
    assert.equal(srv.app.state.config.joinUrl, 'https://royal.example.com/');
    const r = await fetch(`http://127.0.0.1:${srv.port}/api/host/state`, { headers: { 'x-host-key': hostKey, 'x-forwarded-for': '1.2.3.4' } });
    assert.equal(r.status, 200);
    const bad = await fetch(`http://127.0.0.1:${srv.port}/api/host/state`, { headers: { 'x-host-key': 'wrong', 'x-forwarded-for': '1.2.3.4' } });
    assert.equal(bad.status, 401);
  } finally { await srv.close(); }
  srv = await start(opts);
  try { assert.equal(srv.app.state.hostKey, hostKey); } finally { await srv.close(); }
});

test('open join: coupon + name required, no roster, unique coupon and name, recovery, frozen after start', async () => {
  const t = await boot();
  try {
    assert.equal((await t.host('/api/host/config', { authMode: 'open' })).status, 200);
    const people = [['101', 'Ayesha Rahman'], ['102', 'Tanvir Hasan'], ['103', 'Nusrat Jahan'], ['104', 'Rafiq Islam']];
    const toks = [];
    for (const [c, n] of people) { const r = await t.call('/api/register', { body: { coupon: c, name: n } }); assert.equal(r.status, 200); toks.push(r.body.token); }
    let r = await t.call('/api/register', { body: { coupon: '105' } });
    assert.equal(r.body.error, 'BAD_NAME');
    r = await t.call('/api/register', { body: { coupon: '', name: 'No Coupon' } });
    assert.equal(r.body.error, 'BAD_COUPON');
    r = await t.call('/api/register', { body: { coupon: '101', name: 'Someone Else' } });
    assert.equal(r.status, 409); assert.equal(r.body.error, 'COUPON_TAKEN');
    r = await t.call('/api/register', { body: { coupon: '106', name: ' ayesha  rahman ' } });
    assert.equal(r.body.error, 'NAME_TAKEN');
    const me = await t.call('/api/state', { token: toks[0] });
    assert.equal(me.body.me.name, 'Ayesha Rahman'); assert.equal(me.body.me.coupon, '101'); assert.equal(me.body.authMode, 'open');
    assert.equal((await t.host('/api/host/recover', { coupon: '101' })).status, 200);
    r = await t.call('/api/register', { body: { coupon: '101', name: 'Ayesha Rahman' } });
    assert.equal(r.status, 200); assert.equal(r.body.recovered, true);
    assert.equal((await t.host('/api/host/start', {})).status, 200);
    assert.equal(t.app.state.registration.participants.length, 4);
    r = await t.call('/api/register', { body: { coupon: '999', name: 'Late Comer' } });
    assert.equal(r.body.error, 'REGISTRATION_FROZEN');
    assert.equal((await t.host('/api/host/config', { authMode: 'pin' })).body.error, 'MODE_LOCKED');
  } finally { await t.close(); }
});

test('open join with allowed coupon list: only listed coupons can join', async () => {
  const t = await boot();
  try {
    assert.equal((await t.host('/api/host/config', { allowedCoupons: '1016, 1163\n1245;1345', authMode: 'open' })).status, 200);
    assert.deepEqual(t.app.state.config.allowedCoupons, ['1016', '1163', '1245', '1345']);
    let r = await t.call('/api/register', { body: { coupon: '1016', name: 'Ayesha' } });
    assert.equal(r.status, 200);
    r = await t.call('/api/register', { body: { coupon: '9999', name: 'Intruder' } });
    assert.equal(r.status, 401); assert.equal(r.body.error, 'INVALID_CREDENTIALS');
    assert.equal((await t.host('/api/host/config', { allowedCoupons: '12 34, <x>' })).body.error, 'BAD_COUPONS');
  } finally { await t.close(); }
});
