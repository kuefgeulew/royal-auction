#!/usr/bin/env node
'use strict';
/*
 * Party Arena local server. Zero npm dependencies — needs only Node.js 18+.
 *   node server.js            start on port 8080 (or the next free port)
 *   node server.js --open     also open the host dashboard in the default browser
 * Environment: PORT, DATA_DIR, MAX_PLAYERS, ALLOW_REMOTE_HOST=1, HOST_KEY (16+ chars), PUBLIC_URL / RENDER_EXTERNAL_URL
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { URL } = require('url');
const { App, AppError } = require('./lib/app');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const PAGES = { '/': 'index.html', '/host': 'host.html', '/screen': 'screen.html' };
const BODY_LIMIT = 256 * 1024;

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

function lanAddresses() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifaces)) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal) continue;
      const virtual = /vEthernet|VirtualBox|VMware|Hyper-V|WSL|docker|vbox|br-|virbr|Loopback|Tailscale|ZeroTier|utun/i.test(name) || /^192\.168\.56\./.test(a.address) || /^169\.254\./.test(a.address);
      out.push({ iface: name, address: a.address, likelyVirtual: virtual });
    }
  }
  out.sort((a, b) => Number(a.likelyVirtual) - Number(b.likelyVirtual));
  return out;
}

function isLoopback(req) {
  const ip = req.socket.remoteAddress || '';
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function hostHeaderIsLocal(req) {
  const h = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
}

function send(res, status, obj, extra = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) }, SECURITY_HEADERS, extra));
  res.end(body);
}

function sendError(res, e) {
  if (e instanceof AppError) {
    return send(res, e.status, Object.assign({ error: e.code, message: e.message }, e.extra), e.extra.retryAfterSec ? { 'Retry-After': String(e.extra.retryAfterSec) } : {});
  }
  console.error('[server] unexpected error:', e && e.stack ? e.stack : e);
  return send(res, 500, { error: 'SERVER_ERROR', message: 'Something went wrong on the host laptop. Please try again.' });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const ct = String(req.headers['content-type'] || '');
    if (!ct.startsWith('application/json')) return reject(new AppError(415, 'JSON_ONLY', 'Requests must be JSON.'));
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > BODY_LIMIT) { reject(new AppError(413, 'TOO_LARGE', 'Request too large.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(new AppError(400, 'BAD_JSON', 'Malformed request.')); }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  const file = PAGES[pathname] || pathname.replace(/^\/+/, '');
  if (!/^[a-z0-9_-]+\.(html|js|css|svg|png|ico|webmanifest)$/i.test(file)) return false;
  const full = path.join(PUBLIC_DIR, file);
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full)) return false;
  const data = fs.readFileSync(full);
  res.writeHead(200, Object.assign({ 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'Content-Length': data.length }, SECURITY_HEADERS));
  res.end(req.method === 'HEAD' ? undefined : data);
  return true;
}

function createServer(app, { allowRemoteHost = false } = {}) {
  const bearer = (req) => {
    const h = String(req.headers.authorization || '');
    return h.startsWith('Bearer ') ? h.slice(7).trim() : null;
  };

  // Requests relayed by a tunnel/proxy (Cloudflare Tunnel, ngrok, a reverse proxy) arrive from 127.0.0.1,
  // so loopback alone does not prove the request came from the host laptop. Refuse anything forwarded.
  const FORWARD_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'cf-ray', 'true-client-ip', 'ngrok-trace-id'];
  const isForwarded = (req) => FORWARD_HEADERS.some((h) => req.headers[h] !== undefined);
  const isLocalHost = (req) => isLoopback(req) && hostHeaderIsLocal(req) && !isForwarded(req);

  const hostGuard = (req, { bootstrap = false } = {}) => {
    if (bootstrap) {
      if (!isLocalHost(req)) throw new AppError(403, 'HOST_LOCAL_ONLY', 'Enter the host key shown in the server window.');
      return;
    }
    if (!allowRemoteHost && !isLocalHost(req)) {
      throw new AppError(403, 'HOST_LOCAL_ONLY', 'Host controls only work on the host laptop itself (open http://localhost:PORT/host there).');
    }
    if (!app.checkHostKey(req.headers['x-host-key'])) throw new AppError(401, 'HOST_KEY', 'Host key missing or wrong.');
  };

  const routes = {
    'GET /api/state': async (req, res, url) => {
      const token = bearer(req);
      let me = null, sessionError = null;
      if (token) { try { me = app.authenticate(token); } catch (e) { sessionError = e.code; } }
      const since = Number(url.searchParams.get('since'));
      if (since && since === app.state.rev && !sessionError) return send(res, 200, { unchanged: true, v: app.state.rev, serverNow: app.now() });
      const view = app.publicView();
      if (me) view.me = app.meView(me);
      if (sessionError) view.sessionError = sessionError;
      send(res, 200, view);
    },
    'POST /api/register': async (req, res, url, body) => {
      const r = app.register(body.coupon, body.pin, body.name);
      await app.commit();
      send(res, 200, { token: r.token, recovered: r.recovered });
    },
    'POST /api/bid': async (req, res, url, body) => {
      const p = app.authenticate(bearer(req));
      const r = app.submitBid(p, body); await app.commit(); send(res, 200, r);
    },
    'POST /api/me/alerts': async (req, res, url, body) => {
      const p = app.authenticate(bearer(req));
      const r = app.setAlerts(p, body.on); await app.commit(); send(res, 200, r);
    },

    'GET /api/host/bootstrap': async (req, res) => { hostGuard(req, { bootstrap: true }); send(res, 200, { key: app.state.hostKey }); },
    'GET /api/host/state': async (req, res) => { hostGuard(req); send(res, 200, app.hostView()); },
    'GET /api/host/roster.csv': async (req, res) => {
      hostGuard(req);
      const csv = '﻿' + app.rosterCsv();
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="royal-auction-roster-with-pins.csv"', 'Cache-Control': 'no-store' }, SECURITY_HEADERS));
      res.end(csv);
    },
    'GET /api/host/messages': async (req, res) => { hostGuard(req); send(res, 200, { messages: app.couponMessages() }); },
    'POST /api/host/roster': async (req, res, url, body) => { hostGuard(req); const r = app.importRoster(body.text, body.authMode); await app.commit(); send(res, 200, r); },
    'POST /api/host/config': async (req, res, url, body) => { hostGuard(req); const r = app.setConfig(body); await app.commit(); send(res, 200, r); },
    'POST /api/host/whatsapp': async (req, res, url, body) => { hostGuard(req); const r = app.setWhatsapp(body); await app.commit(); send(res, 200, r); },
    'POST /api/host/whatsapp-test': async (req, res, url, body) => { hostGuard(req); const r = await app.testWhatsapp(body.to); send(res, 200, r); },
    'POST /api/host/notice': async (req, res, url, body) => { hostGuard(req); const r = app.customNotice(body.text, body.audience, body.sendApi === true); await app.commit(); send(res, 200, r); },
    'POST /api/host/notice-done': async (req, res, url, body) => { hostGuard(req); const r = app.markNotice(body.id, body.handled); await app.commit(); send(res, 200, r); },
    'POST /api/host/recover': async (req, res, url, body) => { hostGuard(req); const r = app.recover(body.coupon); await app.commit(); send(res, 200, r); },
    'POST /api/host/start': async (req, res) => { hostGuard(req); const r = app.startGame(); await app.commit(); send(res, 200, r); },
    'POST /api/host/open': async (req, res) => { hostGuard(req); const r = app.openRound(); await app.commit(); send(res, 200, r); },
    'POST /api/host/void': async (req, res, url, body) => {
      hostGuard(req);
      if (body.confirm !== true) throw new AppError(400, 'CONFIRM', 'Confirm the void.');
      const r = app.voidRound('host-technical'); await app.commit(); send(res, 200, r);
    },
    'POST /api/host/reset': async (req, res, url, body) => {
      hostGuard(req);
      const r = body.scope === 'all' ? app.resetAll(body.confirm) : app.resetGame(body.confirm);
      await app.commit(); send(res, 200, r);
    },
  };

  return http.createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400); return res.end(); }
    const pathname = url.pathname;
    try {
      if ((req.method === 'GET' || req.method === 'HEAD') && !pathname.startsWith('/api/')) {
        if (serveStatic(req, res, pathname)) return;
        res.writeHead(404, Object.assign({ 'Content-Type': 'text/plain' }, SECURITY_HEADERS));
        return res.end('Not found');
      }
      const body = req.method === 'POST' ? await readBody(req) : {};
      const handler = routes[`${req.method} ${pathname}`];
      if (!handler) throw new AppError(404, 'NOT_FOUND', 'Unknown endpoint');
      await handler(req, res, url, body);
    } catch (e) {
      // Persist side effects of failed attempts too (e.g. login failure counters, deadline resolution).
      if (req.method === 'POST' || e.code === 'DEADLINE_PASSED') { try { await app.commit(); } catch { /* reported in store */ } }
      if (!res.headersSent) sendError(res, e);
    }
  });
}

function listen(server, port, tries = 10) {
  return new Promise((resolve, reject) => {
    const attempt = (p, left) => {
      const onErr = (e) => {
        server.removeListener('listening', onOk);
        if (e.code === 'EADDRINUSE' && left > 0) return attempt(p + 1, left - 1);
        reject(e);
      };
      const onOk = () => { server.removeListener('error', onErr); resolve(server.address().port); };
      server.once('error', onErr);
      server.once('listening', onOk);
      server.listen(p, '0.0.0.0');
    };
    attempt(port, tries);
  });
}

async function start({ port = 8080, dataDir, maxPlayers = 100, allowRemoteHost = false, quiet = false, fsync = true, options, waBaseUrl, fetchImpl, hostKey, publicUrl } = {}) {
  const app = new App({ dataDir, maxPlayers, fsync, options, waBaseUrl, fetchImpl }).init();
  // Cloud hosting: a fixed host key from the environment, and the public URL as the default join link.
  if (hostKey && hostKey !== app.state.hostKey) { app.state.hostKey = hostKey; app.state.rev++; await app.commit(); }
  if (publicUrl && !app.state.config.joinUrl) { app.state.config.joinUrl = publicUrl.replace(/\/?$/, '/'); app.state.rev++; await app.commit(); }
  const server = createServer(app, { allowRemoteHost });
  const actual = await listen(server, port, port === 0 ? 0 : 10);
  app.network = { addresses: lanAddresses(), port: actual };
  if (!app.state.config.joinUrl) {
    const best = app.network.addresses.find((a) => !a.likelyVirtual) || app.network.addresses[0];
    if (best) { app.state.config.joinUrl = `http://${best.address}:${actual}/`; app.state.rev++; await app.commit(); }
  }
  const timer = setInterval(() => {
    try { if (app.tick()) app.commit().catch(() => {}); } catch (e) { console.error('[tick]', e); }
  }, 250);
  server.on('close', () => clearInterval(timer));
  if (!quiet) {
    const line = '='.repeat(64);
    console.log(`\n${line}\n  THE ROYAL AUCTION (Party Arena) is running\n${line}`);
    console.log(`  Host dashboard (this laptop only):  http://localhost:${actual}/host`);
    console.log(`  Projector screen:                   http://localhost:${actual}/screen`);
    console.log('  Player link(s) — phones must be on the SAME Wi-Fi as this laptop (or use a tunnel, see README):');
    if (!app.network.addresses.length) console.log('    (no network found — connect this laptop to the event Wi-Fi and restart)');
    for (const a of app.network.addresses) console.log(`    http://${a.address}:${actual}/   [${a.iface}]${a.likelyVirtual ? '  (probably virtual — ignore)' : ''}`);
    console.log(`  Host key (only needed from another device): ${app.state.hostKey}`);
    console.log(`  Saved data: ${path.resolve(dataDir)}`);
    if (app.restored.voided.length) console.log(`  NOTE: restored after restart; round ${app.restored.voided.map((v) => v.number).join(', ')} was open and has been voided — replay it from the dashboard.`);
    console.log(`  Keep this window open. Press Ctrl+C to stop.\n${line}\n`);
  }
  return { server, app, port: actual, close: () => new Promise((r) => { clearInterval(timer); server.close(() => r()); server.closeAllConnections && server.closeAllConnections(); }) };
}

function openBrowser(url) {
  const { spawn } = require('child_process');
  try {
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    else if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch { /* the URL is printed in the console anyway */ }
}

if (require.main === module) {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 18) { console.error(`Party Arena needs Node.js 18 or newer (this is ${process.version}). Install the LTS version from https://nodejs.org`); process.exit(1); }
  if (process.env.HOST_KEY && process.env.HOST_KEY.length < 16) console.error('WARNING: HOST_KEY is shorter than 16 characters and is IGNORED. The previous host key stays active.');
  start({
    port: Number(process.env.PORT) || 8080,
    dataDir: process.env.DATA_DIR || path.join(__dirname, 'data'),
    maxPlayers: Number(process.env.MAX_PLAYERS) || 100,
    allowRemoteHost: process.env.ALLOW_REMOTE_HOST === '1',
    hostKey: process.env.HOST_KEY && process.env.HOST_KEY.length >= 16 ? process.env.HOST_KEY : undefined,
    publicUrl: process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL,
  }).then(({ port }) => {
    if (process.argv.includes('--open')) openBrowser(`http://localhost:${port}/host`);
  }).catch((e) => { console.error('Could not start Party Arena:', e.message); process.exit(1); });
  const stop = () => { console.log('\nStopping Party Arena (state is saved).'); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}

module.exports = { start, createServer, lanAddresses };
