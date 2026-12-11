'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { start } = require('../server');

function tmpDir(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), `pa-${tag}-`)); }

/** Start a real HTTP server on a random port. */
async function boot({ dataDir = tmpDir('t'), options = {}, fsync = false, waBaseUrl } = {}) {
  const srv = await start({ port: 0, dataDir, quiet: true, fsync, waBaseUrl, options: Object.assign({ minRoundSec: 1, graceMs: 150 }, options) });
  const base = `http://127.0.0.1:${srv.port}`;
  const call = async (p, { method, body, token, hostKey, headers } = {}) => {
    const h = Object.assign({}, headers || {});
    if (body !== undefined) h['content-type'] = 'application/json';
    if (token) h.authorization = 'Bearer ' + token;
    if (hostKey) h['x-host-key'] = hostKey;
    const r = await fetch(base + p, { method: method || (body !== undefined ? 'POST' : 'GET'), headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, body: json, text, headers: r.headers };
  };
  const key = (await call('/api/host/bootstrap')).body.key;
  const host = (p, body) => call(p, { body, hostKey: key, method: body === undefined ? 'GET' : 'POST' });
  return { srv, app: srv.app, base, call, host, key, dataDir, close: () => srv.close() };
}

function rosterText(n, prefix = '0', optin = () => false) {
  const lines = ['coupon,name,whatsapp,optin'];
  for (let i = 1; i <= n; i++) lines.push(`${prefix}${String(i).padStart(4, '0')},Player ${String(i).padStart(3, '0')},+8801700${String(i).padStart(6, '0')},${optin(i) ? 'yes' : ''}`);
  return lines.join('\n');
}

/** Import n players and register them all concurrently; returns [{coupon, name, pin, token, id}] */
async function setupPlayers(t, n, { register = true, optin } = {}) {
  const imp = await t.host('/api/host/roster', { text: rosterText(n, '0', optin), authMode: 'pin' });
  if (imp.status !== 200) throw new Error(JSON.stringify(imp.body));
  const people = t.app.state.roster.map((p) => ({ coupon: p.coupon, name: p.name, pin: p.pin, id: p.id }));
  if (register) {
    const res = await Promise.all(people.map((p) => t.call('/api/register', { body: { coupon: p.coupon, pin: p.pin } })));
    res.forEach((r, i) => { if (r.status !== 200) throw new Error(JSON.stringify(r.body)); people[i].token = r.body.token; });
  }
  return people;
}

async function me(t, p) { return (await t.call('/api/state', { token: p.token })).body; }

let rq = 0;
const reqId = () => 'test' + String(++rq).padStart(8, '0') + Math.random().toString(36).slice(2, 8);

async function bid(t, p, amount, extra = {}) {
  const s = await me(t, p);
  const c = s.me.current;
  return t.call('/api/bid', { token: p.token, body: Object.assign({ roundId: c && c.roundId, nonce: c && c.nonce, bid: amount, requestId: reqId() }, extra) });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { boot, tmpDir, rosterText, setupPlayers, me, bid, reqId, sleep };
