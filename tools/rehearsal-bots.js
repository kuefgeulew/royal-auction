#!/usr/bin/env node
'use strict';
/*
 * Rehearsal bots: fill a PRACTICE roster with simulated players so the host can rehearse,
 * and measure server responsiveness. Run on the host laptop while the server is running:
 *
 *   node tools/rehearsal-bots.js                 # registers every unregistered roster entry as a bot
 *   node tools/rehearsal-bots.js --keep 3        # leave 3 entries for real phones
 *   node tools/rehearsal-bots.js --seconds 120   # stop after 120 s (default 600)
 *   node tools/rehearsal-bots.js --open 100      # open-join mode: 100 bots sign up with coupon + name
 *   BASE=https://your-app.onrender.com HOST_KEY=... node tools/rehearsal-bots.js   # remote server
 *
 * Bots poll every 2 s like real phones, and submit random valid bids
 * (about 90% of the time, after a random delay) whenever a round is open.
 * NEVER use on the real event roster: bots take over registrations. Afterwards use
 * "Reset everything" in the dashboard and import the real roster (new PINs are generated).
 */
const PORT = Number(process.env.PORT) || 8080;
const BASE = process.env.BASE || `http://localhost:${PORT}`;
const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 ? Number(process.argv[i + 1]) : def; };
const KEEP = arg('keep', 0), SECONDS = arg('seconds', 600), POLL_MS = arg('poll', 2000);

const lat = [];
async function call(path, { body, token, hostKey } = {}) {
  const h = {};
  if (body) h['content-type'] = 'application/json';
  if (token) h.authorization = 'Bearer ' + token;
  if (hostKey) h['x-host-key'] = hostKey;
  const t0 = Date.now();
  const r = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers: h, body: body ? JSON.stringify(body) : undefined });
  lat.push(Date.now() - t0);
  const j = await r.json().catch(() => null);
  return { status: r.status, body: j };
}
const rid = () => 'bot' + Math.random().toString(36).slice(2, 14);
const pick = (a) => a[Math.floor(Math.random() * a.length)];

(async () => {
  // Remote server (e.g. Render): pass BASE=https://... and HOST_KEY=... in the environment.
  let key = process.env.HOST_KEY;
  if (!key) {
    const boot = await call('/api/host/bootstrap');
    if (boot.status !== 200) throw new Error('Run this on the host laptop while the server is running, or set HOST_KEY for a remote server.');
    key = boot.body.key;
  }
  const bots = [];
  let free, pinMode = false;
  if ((await call('/api/state')).body.authMode === 'open') {
    // Open join: bots sign up themselves with coupon B0001.. and a name (--open N, default 70).
    free = Array.from({ length: arg('open', 70) }, (_, i) => ({ coupon: 'B' + String(i + 1).padStart(4, '0'), name: 'Bot ' + (i + 1) }));
  } else {
    const msgs = (await call('/api/host/messages', { hostKey: key })).body.messages;
    pinMode = msgs.some((m) => m.pin);
    free = msgs.filter((m) => !m.registered).slice(KEEP);
  }
  for (const m of free) {
    const r = await call('/api/register', { body: { coupon: m.coupon, pin: pinMode ? m.pin : '', name: m.name } });
    if (r.status === 200) bots.push({ name: m.name, token: r.body.token, busy: false });
    else console.log(`  could not register ${m.coupon}: ${r.body && r.body.message}`);
  }
  console.log(`Registered ${bots.length} bots (left ${KEEP} for real phones). Running for ${SECONDS}s — Ctrl+C to stop.`);
  lat.length = 0;
  let submitted = 0, errors = 0;
  const codes = {};
  const tally = (r) => { if (r.status === 200) submitted++; else { errors++; const c = (r.body && r.body.error) || r.status; codes[c] = (codes[c] || 0) + 1; } };
  const stopAt = Date.now() + SECONDS * 1000;

  async function act(bot, s) {
    const me = s.me; if (!me) return;
    const c = me.current;
    if (c && c.eligible && !c.submitted && Math.random() < 0.9) {
      const amount = Math.floor(Math.random() * (me.balance + 1));
      const r = await call('/api/bid', { token: bot.token, body: { roundId: c.roundId, nonce: c.nonce, bid: String(amount), confirmAllIn: true, requestId: rid() } });
      tally(r);
    }
  }

  const loops = bots.map(async (bot, i) => {
    await new Promise((r) => setTimeout(r, (i * POLL_MS) / bots.length)); // spread polls like real phones
    while (Date.now() < stopAt) {
      try {
        const s = (await call('/api/state', { token: bot.token })).body;
        const open = s.game && s.game.current;
        if (open && !bot.busy) {
          // think for a random time inside the window, then re-read state and act (like a person would)
          bot.busy = true;
          setTimeout(() => call('/api/state', { token: bot.token }).then((f) => act(bot, f.body)).catch(() => errors++).finally(() => { bot.busy = false; }), 500 + Math.random() * 12000);
        }
      } catch { errors++; }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  });
  const report = setInterval(() => {
    const sorted = lat.slice().sort((a, b) => a - b);
    const p = (q) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0;
    console.log(`requests ${sorted.length}  p50 ${p(0.5)} ms  p95 ${p(0.95)} ms  max ${p(1)} ms  submissions ${submitted}  rejected ${errors} ${JSON.stringify(codes)}`);
    lat.length = 0;
  }, 10000);
  await Promise.all(loops);
  clearInterval(report);
  console.log('Bots finished.');
})().catch((e) => { console.error(e.message); process.exit(1); });
