'use strict';
/*
 * The Royal Auction — application core: state, registration/security, rounds, resolution,
 * WhatsApp notifications, and the three views (public / player / host).
 * All mutations are synchronous (single Node event loop = atomic), then persisted via
 * group commit before the HTTP layer acknowledges them.
 */
const crypto = require('crypto');
const E = require('./engine');
const N = require('./notify');
const { parseRoster, generatePin, generateId } = require('./roster');
const { Store } = require('./store');

class AppError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status; this.code = code; this.extra = extra;
  }
}

const SCHEMA = 2;
const DEFAULTS = {
  maxFails: 5,              // wrong PINs per coupon before lockout
  lockMs: 10 * 60 * 1000,   // lockout length
  globalWindowMs: 60 * 1000,
  globalMaxFails: 100,      // failed logins per minute across everyone before a short global pause
  globalPauseMs: 30 * 1000,
  graceMs: 1500,            // network allowance after the displayed deadline
  minRoundSec: 15, maxRoundSec: 600,
};

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const safeEqual = (a, b) => {
  const ba = Buffer.from(String(a)), bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};
const REQ_ID = /^[A-Za-z0-9_-]{8,64}$/;
const maskNumber = (n) => (n ? n.slice(0, 4) + ' •••• ' + n.slice(-3) : '');

function freshGame() {
  return { status: 'idle', schedule: [], lots: [], players: {}, rounds: [], champion: null, startedAt: null, finishedAt: null };
}

function defaultConfig() {
  return {
    title: 'The Royal Auction', authMode: 'pin', roundSeconds: 60, joinUrl: '', whatsappGroupLink: '',
    notify: { lastCallSeconds: 20, auto: { roundOpen: true, lastCall: true, results: true, final: true } },
    waApi: {
      enabled: false, phoneNumberId: '', token: '', apiVersion: 'v23.0', language: 'en',
      templates: { roundOpen: 'bid_round_open', lastCall: 'bid_last_call', result: 'bid_round_result', announce: 'bid_announcement' },
    },
  };
}

function freshState(hostKey, keepConfig) {
  return {
    schema: SCHEMA, rev: 1, createdAt: new Date().toISOString(),
    hostKey: hostKey || crypto.randomBytes(18).toString('base64url'),
    config: keepConfig || defaultConfig(),
    roster: [],
    registration: { frozen: false, frozenAt: null, participants: [] },
    game: freshGame(),
    notices: [],
  };
}

class App {
  constructor({ dataDir, rng = E.cryptoRng, now = () => Date.now(), maxPlayers = 100, fsync = true, options = {}, waBaseUrl, fetchImpl } = {}) {
    this.rng = rng;
    this.now = now;
    this.maxPlayers = maxPlayers;
    this.opt = Object.assign({}, DEFAULTS, options);
    this.store = new Store(dataDir, { fsync });
    this.store.getState = () => this.state;
    this.tokenIndex = new Map();
    this.globalFails = [];
    this.globalPauseUntil = 0;
    this.network = { addresses: [], port: null };
    this.restored = { voided: [] };
    this.wa = new N.CloudApi(() => this.state.config.waApi, {
      baseUrl: waBaseUrl, fetchImpl,
      onUpdate: (itemId, ok, msg, to) => this.apiResult(itemId, ok, msg, to),
    });
  }

  /* ---------- lifecycle ---------- */

  init() {
    const loaded = this.store.load();
    if (loaded && loaded.schema === SCHEMA) {
      this.state = loaded;
      const def = defaultConfig();
      this.state.config = Object.assign(def, this.state.config, { notify: Object.assign(def.notify, this.state.config.notify), waApi: Object.assign(def.waApi, this.state.config.waApi) });
      this.rebuildIndexes();
      const r = this.currentRoundRaw();
      if (r && r.status === 'open') {
        // A round that was open when the server stopped is voided: it can be replayed with no deductions.
        r.status = 'void'; r.voidReason = 'server-restart'; r.resolvedAt = new Date(this.now()).toISOString();
        this.state.game.status = 'between';
        this.restored.voided.push({ number: r.number });
        this.store.audit({ type: 'round-void', round: r.id, reason: 'server-restart' });
        this.emitVoid(r);
      }
      this.state.rev++;
    } else {
      if (loaded) console.log('[app] Saved data is from an older version; starting fresh (old file kept as state.json.old).');
      if (loaded) try { require('fs').copyFileSync(this.store.file, this.store.file + '.old'); } catch { /* ignore */ }
      this.state = freshState();
    }
    // Environment can supply WhatsApp Cloud API credentials without typing them into the dashboard.
    const w = this.state.config.waApi;
    if (process.env.WA_TOKEN) w.token = process.env.WA_TOKEN;
    if (process.env.WA_PHONE_NUMBER_ID) w.phoneNumberId = process.env.WA_PHONE_NUMBER_ID;
    this.rebuildIndexes();
    this.store.writeNow(this.state);
    return this;
  }

  rebuildIndexes() {
    this.tokenIndex.clear();
    this.byId = new Map();
    this.byCoupon = new Map();
    for (const p of this.state.roster) {
      this.byId.set(p.id, p);
      this.byCoupon.set(p.coupon.toUpperCase(), p);
      if (p.tokenHash) this.tokenIndex.set(p.tokenHash, p.id);
    }
  }

  touch(audit) {
    this.state.rev++;
    if (audit) this.store.audit(audit);
  }

  commit() { return this.store.commit(); }

  name(id) { const p = this.byId.get(id); return p ? p.name : '(unknown)'; }

  /* ---------- host: roster & config ---------- */

  importRoster(text, authMode) {
    if (this.state.registration.frozen) throw new AppError(409, 'FROZEN', 'Registration is frozen because the game has started. Reset to change the roster.');
    if (authMode && !['pin', 'coupon'].includes(authMode)) throw new AppError(400, 'BAD_MODE', 'Login mode must be pin or coupon');
    const mode = authMode || this.state.config.authMode;
    const { entries, errors, warnings } = parseRoster(text, { maxPlayers: this.maxPlayers, authMode: mode });
    if (errors.length) throw new AppError(400, 'ROSTER_INVALID', 'Roster has problems; nothing was imported.', { errors, warnings });
    const old = new Map(this.state.roster.map((p) => [p.coupon.toUpperCase(), p]));
    const keep = new Set(entries.map((e) => e.coupon.toUpperCase()));
    const missingRegistered = this.state.roster.filter((p) => p.registered && !keep.has(p.coupon.toUpperCase()));
    if (missingRegistered.length) {
      throw new AppError(409, 'ROSTER_REMOVES_REGISTERED', 'The new roster drops people who already registered. Add them back or reset everything.',
        { errors: missingRegistered.map((p) => `${p.coupon} ${p.name} is registered`) });
    }
    const roster = entries.map((e) => {
      const prev = old.get(e.coupon.toUpperCase());
      if (prev) {
        if (prev.registered && prev.name !== e.name) warnings.push(`Name for registered coupon ${e.coupon} changed from "${prev.name}" to "${e.name}".`);
        const numberChanged = prev.whatsapp !== e.whatsapp;
        return Object.assign(prev, {
          name: e.name, whatsapp: e.whatsapp,
          optin: e.optin || (!numberChanged && prev.optin && prev.optinSource === 'player'),
          optinSource: e.optin ? 'roster' : (!numberChanged && prev.optin && prev.optinSource === 'player') ? 'player' : null,
        });
      }
      return {
        id: generateId('p_'), coupon: e.coupon, name: e.name, whatsapp: e.whatsapp, pin: generatePin(),
        optin: e.optin, optinSource: e.optin ? 'roster' : null,
        registered: false, registeredAt: null, tokenHash: null, recoveryPending: false, recoveries: 0,
        failCount: 0, lockedUntil: 0,
      };
    });
    this.state.roster = roster;
    this.state.config.authMode = mode;
    this.rebuildIndexes();
    this.touch({ type: 'roster-import', count: roster.length, mode });
    return { count: roster.length, warnings, authMode: mode, optedIn: roster.filter((p) => p.optin).length };
  }

  setConfig(c) {
    const cfg = this.state.config;
    if (c.title !== undefined) {
      const t = String(c.title).replace(/[<>\u0000-\u001f]/g, '').trim();
      if (!t || t.length > 60) throw new AppError(400, 'BAD_TITLE', 'Event title must be 1–60 characters.');
      cfg.title = t;
    }
    if (c.joinUrl !== undefined) {
      const u = String(c.joinUrl).trim();
      if (u && !/^https?:\/\/[^\s<>"']{3,200}$/.test(u)) throw new AppError(400, 'BAD_URL', 'Join URL must start with http:// or https://');
      cfg.joinUrl = u;
    }
    if (c.whatsappGroupLink !== undefined) {
      const u = String(c.whatsappGroupLink).trim();
      if (u && !/^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]{10,40}$/.test(u)) throw new AppError(400, 'BAD_GROUP_LINK', 'WhatsApp group invite links look like https://chat.whatsapp.com/AbC123...');
      cfg.whatsappGroupLink = u;
    }
    if (c.roundSeconds !== undefined) {
      const v = Number(c.roundSeconds);
      if (!Number.isInteger(v) || v < this.opt.minRoundSec || v > this.opt.maxRoundSec) {
        throw new AppError(400, 'BAD_DURATION', `Round length must be a whole number of seconds between ${this.opt.minRoundSec} and ${this.opt.maxRoundSec}`);
      }
      cfg.roundSeconds = v;
    }
    if (c.allowedCoupons !== undefined) {
      // Open join only: the coupon numbers allowed to join (empty = any coupon).
      const list = [...new Set(String(c.allowedCoupons).split(/[\s,;]+/).map((x) => x.trim().toUpperCase()).filter(Boolean))];
      const bad = list.filter((x) => !/^[A-Z0-9-]{1,24}$/.test(x));
      if (bad.length) throw new AppError(400, 'BAD_COUPONS', `Invalid coupon numbers: ${bad.slice(0, 5).join(', ')}`);
      if (list.length > 10000) throw new AppError(400, 'BAD_COUPONS', 'Too many coupon numbers.');
      cfg.allowedCoupons = list;
    }
    if (c.authMode !== undefined) {
      if (!['pin', 'coupon', 'open'].includes(c.authMode)) throw new AppError(400, 'BAD_MODE', 'Login mode must be pin, coupon or open');
      if (this.state.roster.some((p) => p.registered) && c.authMode !== cfg.authMode) throw new AppError(409, 'MODE_LOCKED', 'Cannot change login mode after people have registered');
      if (c.authMode === 'open' && cfg.authMode !== 'open') { this.state.roster = []; this.rebuildIndexes(); }
      cfg.authMode = c.authMode;
    }
    this.touch({ type: 'config' });
    return this.configView();
  }

  /** WhatsApp settings: auto-notification triggers + optional Cloud API credentials. */
  setWhatsapp(c) {
    const n = this.state.config.notify, w = this.state.config.waApi;
    if (c.lastCallSeconds !== undefined) {
      const v = Number(c.lastCallSeconds);
      if (!Number.isInteger(v) || v < 5 || v > 120) throw new AppError(400, 'BAD_LASTCALL', 'Last-call reminder must be 5–120 seconds before the deadline.');
      n.lastCallSeconds = v;
    }
    if (c.auto) for (const k of Object.keys(n.auto)) if (typeof c.auto[k] === 'boolean') n.auto[k] = c.auto[k];
    if (c.phoneNumberId !== undefined) {
      const v = String(c.phoneNumberId).trim();
      if (v && !/^\d{5,25}$/.test(v)) throw new AppError(400, 'BAD_PHONE_ID', 'Phone number ID is the numeric ID from Meta’s WhatsApp API Setup page (not the phone number itself).');
      w.phoneNumberId = v;
    }
    if (c.token !== undefined && String(c.token).trim() !== '') {
      const v = String(c.token).trim();
      if (!/^[A-Za-z0-9_\-.|]{20,1000}$/.test(v)) throw new AppError(400, 'BAD_TOKEN', 'That does not look like a Meta access token.');
      w.token = v;
    }
    if (c.clearToken === true) w.token = '';
    if (c.apiVersion !== undefined) {
      if (!/^v\d{1,3}\.\d$/.test(String(c.apiVersion))) throw new AppError(400, 'BAD_VERSION', 'API version looks like v23.0');
      w.apiVersion = String(c.apiVersion);
    }
    if (c.language !== undefined) {
      if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(String(c.language))) throw new AppError(400, 'BAD_LANGUAGE', 'Template language code looks like en or en_US');
      w.language = String(c.language);
    }
    if (c.templates) {
      for (const k of Object.keys(w.templates)) {
        if (c.templates[k] === undefined) continue;
        const v = String(c.templates[k]).trim();
        if (!/^[a-z0-9_]{1,512}$/.test(v)) throw new AppError(400, 'BAD_TEMPLATE', 'Template names use lowercase letters, digits and underscores.');
        w.templates[k] = v;
      }
    }
    if (c.enabled !== undefined) {
      if (c.enabled === true && !(w.phoneNumberId && w.token)) throw new AppError(400, 'API_INCOMPLETE', 'Enter the phone number ID and access token before turning on automatic sending.');
      w.enabled = c.enabled === true;
    }
    this.touch({ type: 'whatsapp-config', apiEnabled: w.enabled });
    return this.configView();
  }

  configView() {
    const c = this.state.config, w = c.waApi;
    return {
      title: c.title, authMode: c.authMode, allowedCoupons: c.allowedCoupons || [], roundSeconds: c.roundSeconds, joinUrl: c.joinUrl, whatsappGroupLink: c.whatsappGroupLink,
      notify: c.notify,
      waApi: { enabled: w.enabled, phoneNumberId: w.phoneNumberId, tokenSet: !!w.token, tokenHint: w.token ? '…' + w.token.slice(-4) : '', apiVersion: w.apiVersion, language: w.language, templates: w.templates },
    };
  }

  /* ---------- registration & sessions ---------- */

  checkGlobalLimit() {
    const now = this.now();
    if (now < this.globalPauseUntil) {
      throw new AppError(429, 'BUSY', 'Too many failed logins on the network. Wait 30 seconds and try again.', { retryAfterSec: Math.ceil((this.globalPauseUntil - now) / 1000) });
    }
  }

  recordGlobalFail() {
    const now = this.now();
    this.globalFails = this.globalFails.filter((t) => now - t < this.opt.globalWindowMs);
    this.globalFails.push(now);
    if (this.globalFails.length >= this.opt.globalMaxFails) {
      this.globalPauseUntil = now + this.opt.globalPauseMs;
      this.globalFails = [];
      this.store.audit({ type: 'global-login-pause' });
    }
  }

  register(couponRaw, pinRaw, nameRaw) {
    if (this.state.config.authMode === 'open') return this.issueSession(this.openEntry(couponRaw, nameRaw));
    if (!this.state.roster.length) throw new AppError(503, 'NO_ROSTER', 'The host has not loaded the participant list yet.');
    this.checkGlobalLimit();
    const coupon = typeof couponRaw === 'string' ? couponRaw.trim() : '';
    const pin = typeof pinRaw === 'string' ? pinRaw.trim() : '';
    const invalid = () => new AppError(401, 'INVALID_CREDENTIALS', this.state.config.authMode === 'pin'
      ? 'Coupon number or PIN not recognised. Check every digit, including leading zeros.'
      : 'Coupon number not recognised. Check every digit, including leading zeros.');
    if (!coupon || coupon.length > 24) { this.recordGlobalFail(); throw invalid(); }
    const p = this.byCoupon.get(coupon.toUpperCase());
    if (!p) { this.recordGlobalFail(); throw invalid(); }
    const now = this.now();
    if (p.lockedUntil && now < p.lockedUntil) {
      throw new AppError(429, 'LOCKED', `Too many wrong attempts for this coupon. Try again in ${Math.ceil((p.lockedUntil - now) / 60000)} min or ask the host.`,
        { retryAfterSec: Math.ceil((p.lockedUntil - now) / 1000) });
    }
    if (this.state.config.authMode === 'pin' && !safeEqual(pin, p.pin)) {
      p.failCount = (p.failCount || 0) + 1;
      this.recordGlobalFail();
      if (p.failCount >= this.opt.maxFails) {
        p.lockedUntil = now + this.opt.lockMs; p.failCount = 0;
        this.touch({ type: 'login-lockout', player: p.id });
      } else this.touch();
      throw invalid();
    }
    if (this.state.registration.frozen && !p.registered) {
      throw new AppError(403, 'REGISTRATION_FROZEN', 'Registration closed when the game started, so new entries cannot join. You can still watch the results.');
    }
    if (p.registered && !p.recoveryPending) {
      throw new AppError(409, 'ALREADY_REGISTERED', 'This coupon is already registered. If it is yours and you lost access, ask the host for recovery (they will give you a new PIN).');
    }
    return this.issueSession(p);
  }

  /** Open join: anyone with the link joins with their coupon number + name (both required, no roster). */
  openEntry(couponRaw, nameRaw) {
    const coupon = typeof couponRaw === 'string' ? couponRaw.trim() : '';
    const name = String(typeof nameRaw === 'string' ? nameRaw : '').replace(/[<>\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim();
    if (!/^[A-Za-z0-9-]{1,24}$/.test(coupon)) throw new AppError(400, 'BAD_COUPON', 'Enter your coupon number (letters, digits or -, up to 24).');
    if (name.length < 2 || name.length > 40) throw new AppError(400, 'BAD_NAME', 'Enter your name (2–40 characters).');
    const allowed = this.state.config.allowedCoupons || [];
    if (allowed.length && !allowed.includes(coupon.toUpperCase())) {
      this.recordGlobalFail();
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Coupon number not recognised. Check every digit.');
    }
    let p = this.byCoupon.get(coupon.toUpperCase());
    if (p) {
      if (p.registered && !p.recoveryPending) throw new AppError(409, 'COUPON_TAKEN', 'This coupon number is already playing. If it is yours, ask the host for recovery.');
      return p; // recovery: the same coupon signs back in (keeps the original name)
    }
    if (this.state.roster.some((x) => x.name.toUpperCase() === name.toUpperCase())) throw new AppError(409, 'NAME_TAKEN', 'That name is already playing. Add your surname or initial.');
    if (this.state.registration.frozen) throw new AppError(403, 'REGISTRATION_FROZEN', 'Registration closed when the game started, so new players cannot join. You can still watch the results.');
    if (this.state.roster.length >= this.maxPlayers) throw new AppError(409, 'FULL', `The game is full (${this.maxPlayers} players).`);
    p = {
      id: generateId('p_'), coupon, name, whatsapp: '', pin: generatePin(), optin: false, optinSource: null,
      registered: false, registeredAt: null, tokenHash: null, recoveryPending: false, recoveries: 0, failCount: 0, lockedUntil: 0,
    };
    this.state.roster.push(p);
    this.byId.set(p.id, p); this.byCoupon.set(coupon.toUpperCase(), p);
    return p;
  }

  issueSession(p) {
    const now = this.now();
    const token = crypto.randomBytes(32).toString('base64url');
    if (p.tokenHash) this.tokenIndex.delete(p.tokenHash);
    p.tokenHash = sha256(token);
    this.tokenIndex.set(p.tokenHash, p.id);
    const recovered = p.recoveryPending;
    p.registered = true; p.recoveryPending = false; p.failCount = 0; p.lockedUntil = 0;
    p.registeredAt = p.registeredAt || new Date(now).toISOString();
    this.touch({ type: recovered ? 'recovered-login' : 'register', player: p.id });
    return { token, recovered };
  }

  authenticate(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) throw new AppError(401, 'NO_SESSION', 'Please sign in again.');
    const id = this.tokenIndex.get(sha256(token));
    if (!id) throw new AppError(401, 'NO_SESSION', 'Your session has ended (for example after a host recovery). Please sign in again.');
    return this.byId.get(id);
  }

  checkHostKey(key) { return typeof key === 'string' && safeEqual(key, this.state.hostKey); }

  recover(couponRaw) {
    const p = this.byCoupon.get(String(couponRaw || '').trim().toUpperCase());
    if (!p) throw new AppError(404, 'NOT_FOUND', 'No participant with that coupon number.');
    if (this.state.registration.frozen && !p.registered) {
      throw new AppError(409, 'NEVER_REGISTERED', 'Registration is frozen and this person never registered, so they cannot join the game now.');
    }
    if (p.tokenHash) this.tokenIndex.delete(p.tokenHash);
    p.tokenHash = null;
    p.pin = generatePin();
    p.failCount = 0; p.lockedUntil = 0;
    p.recoveryPending = p.registered;
    p.recoveries = (p.recoveries || 0) + 1;
    this.touch({ type: 'recovery', player: p.id });
    return { coupon: p.coupon, name: p.name, pin: this.state.config.authMode === 'pin' ? p.pin : null, whatsapp: p.whatsapp, wasRegistered: p.registered };
  }

  /** Player turns WhatsApp game alerts on/off for their own roster number. */
  setAlerts(player, on) {
    if (!player.whatsapp) throw new AppError(409, 'NO_NUMBER', 'The host has no WhatsApp number for you. Ask the host to add it.');
    player.optin = on === true;
    player.optinSource = player.optin ? 'player' : null;
    player.optinAt = new Date(this.now()).toISOString();
    this.touch({ type: player.optin ? 'alerts-on' : 'alerts-off', player: player.id });
    return { on: player.optin };
  }

  /* ---------- game ---------- */

  get game() { return this.state.game; }

  currentRoundRaw() { const g = this.state.game; return g.rounds[g.rounds.length - 1] || null; }

  currentRound() { const r = this.currentRoundRaw(); return r && r.status === 'open' ? r : null; }

  startGame() {
    const game = this.game;
    if (game.status !== 'idle') throw new AppError(409, 'ALREADY_STARTED', 'The game has already started.');
    const reg = this.state.registration;
    const ids = this.state.roster.filter((p) => p.registered).map((p) => p.id);
    if (ids.length < 3) throw new AppError(409, 'TOO_FEW', `At least 3 registered players are needed (currently ${ids.length}).`);
    reg.frozen = true; reg.frozenAt = new Date(this.now()).toISOString(); reg.participants = ids;
    this.store.audit({ type: 'registration-frozen', count: ids.length });
    game.schedule = E.auctionSchedule(ids.length);
    game.lots = E.auctionLots(game.schedule.length);
    for (const id of ids) game.players[id] = { active: true, balance: E.START_GOLD, eliminatedRound: null };
    game.status = 'between';
    game.startedAt = new Date(this.now()).toISOString();
    this.touch({ type: 'game-start', players: ids.length });
    return this.openRound();
  }

  resolvedCount() { return this.game.rounds.filter((r) => r.status === 'resolved').length; }

  nextRoundInfo() {
    const game = this.game;
    if (game.status === 'idle') return { action: 'start' };
    if (game.status === 'finished') return { action: 'none' };
    if (game.status === 'open') return { action: 'wait' };
    const k = this.resolvedCount();
    const last = this.currentRoundRaw();
    const replay = !!(last && last.status === 'void' && last.number === k + 1);
    return { action: replay ? 'replay' : 'open', number: k + 1, attempt: replay ? last.attempt + 1 : 1, lot: game.lots[k], slots: game.schedule[k] };
  }

  openRound() {
    const game = this.game;
    if (game.status !== 'between') {
      throw new AppError(409, 'CANNOT_OPEN', game.status === 'open' ? 'A round is already open.' : game.status === 'finished' ? 'The game is finished.' : 'Start the game first.');
    }
    const info = this.nextRoundInfo();
    const k = info.number - 1;
    const now = this.now();
    const durationMs = this.state.config.roundSeconds * 1000;
    const round = {
      id: generateId('r_'), nonce: crypto.randomBytes(12).toString('base64url'),
      number: info.number, attempt: info.attempt,
      openedAt: now, deadline: now + durationMs, durationMs,
      slots: game.schedule[k], lot: game.lots[k],
      eligible: Object.keys(game.players).filter((id) => game.players[id].active),
      status: 'open', submissions: {}, result: null, voidReason: null, lastCallSent: false,
    };
    game.rounds.push(round);
    game.status = 'open';
    this.touch({ type: 'round-open', round: round.id, number: round.number, attempt: round.attempt });
    this.emitRoundOpen(round);
    return { roundId: round.id, number: round.number, attempt: round.attempt };
  }

  voidRound(reason = 'host-technical') {
    const r = this.currentRound();
    if (!r) throw new AppError(409, 'NOTHING_TO_VOID', 'Only an open (unresolved) round can be voided. Resolved results cannot be changed.');
    r.status = 'void'; r.voidReason = reason; r.resolvedAt = new Date(this.now()).toISOString();
    this.game.status = 'between';
    this.touch({ type: 'round-void', round: r.id, reason });
    this.emitVoid(r);
    return { voided: r.number };
  }

  findRound(roundId) { return this.game.rounds.find((r) => r.id === roundId) || null; }

  submitBid(player, body) {
    const { roundId, nonce, requestId } = body || {};
    const parsed = E.parseBid(body && body.bid);
    if (typeof requestId !== 'string' || !REQ_ID.test(requestId)) throw new AppError(400, 'BAD_REQUEST_ID', 'Missing request id. Refresh the page and try again.');
    // Idempotent retry: same request id + same bid returns the original receipt, even after the round resolved.
    const known = typeof roundId === 'string' ? this.findRound(roundId) : null;
    const mine = known && known.submissions[player.id];
    if (mine) {
      if (mine.requestId === requestId && parsed.ok && mine.bid === parsed.value) return { ok: true, duplicate: true, receipt: this.receipt(known, mine), bid: mine.bid };
      throw new AppError(409, 'ALREADY_SUBMITTED', 'You already locked in your bid for this round. It cannot be changed.');
    }
    const round = this.currentRound();
    if (!round) throw new AppError(409, 'NO_OPEN_ROUND', 'No round is open right now.');
    if (roundId !== round.id || typeof nonce !== 'string' || !safeEqual(nonce, round.nonce)) {
      throw new AppError(409, 'STALE_ROUND', 'That round has changed. Your screen has been refreshed — please check and bid again.');
    }
    if (this.now() > round.deadline + this.opt.graceMs) {
      this.tick();
      throw new AppError(409, 'DEADLINE_PASSED', 'Time is up for this round.');
    }
    if (!round.eligible.includes(player.id)) throw new AppError(403, 'NOT_ELIGIBLE', 'You are not playing in this round (you can still watch).');
    const messages = {
      BID_EMPTY: 'Enter a number of gold coins (0 is allowed).', BID_NOT_NUMBER: 'Bids must be a whole number of gold coins.',
      BID_NOT_INTEGER: 'Bids must be whole coins — no decimals.', BID_NEGATIVE: 'Bids cannot be negative.', BID_TOO_LARGE: 'That bid is larger than your gold.',
    };
    if (!parsed.ok) throw new AppError(400, parsed.code, messages[parsed.code]);
    const me = this.game.players[player.id];
    if (parsed.value > me.balance) throw new AppError(400, 'OVER_BUDGET', `You only have ${me.balance} gold coins. No overdrafts.`);
    const isFinal = round.slots === 1;
    if (!isFinal && me.balance > 0 && parsed.value === me.balance && body.confirmAllIn !== true) {
      throw new AppError(400, 'ALL_IN_CONFIRM_REQUIRED', 'This is your whole balance. If you advance you will have no gold coins for the next round. Confirm to go all-in.');
    }
    const sub = { bid: parsed.value, at: this.now(), requestId };
    round.submissions[player.id] = sub;
    this.touch({ type: 'bid', round: round.id, player: player.id });
    if (round.eligible.every((id) => round.submissions[id])) this.resolve();
    return { ok: true, receipt: this.receipt(round, sub), bid: sub.bid };
  }

  receipt(round, sub) { return { roundId: round.id, number: round.number, at: sub.at }; }

  resolve() {
    const game = this.game;
    const round = this.currentRound();
    if (!round) return null;
    const at = new Date(this.now()).toISOString();
    const res = E.resolveAuction(round, this.rng);
    if (res.void) {
      round.status = 'void'; round.voidReason = 'quorum'; round.resolvedAt = at;
      round.voidInfo = { submitted: res.submittedCount, quorum: res.quorum, eligible: round.eligible.length };
      game.status = 'between';
      this.touch({ type: 'round-void', round: round.id, reason: 'quorum' });
      this.emitVoid(round);
      return round;
    }
    delete res.tieKeys;
    for (const id of res.advancing) game.players[id].balance -= res.payments[id];
    for (const id of res.eliminated) { game.players[id].active = false; game.players[id].eliminatedRound = round.number; }
    round.result = res;
    if (round.slots === 1) { game.champion = res.advancing[0]; game.status = 'finished'; game.finishedAt = at; }
    else game.status = 'between';
    round.status = 'resolved'; round.resolvedAt = at;
    this.touch({ type: 'round-resolved', round: round.id, number: round.number });
    this.emitResult(round);
    return round;
  }

  /** Called on a timer: last-call reminders, and resolution once the server deadline (plus grace) passes. */
  tick() {
    const r = this.currentRound();
    if (!r) return false;
    const now = this.now();
    if (now > r.deadline + this.opt.graceMs) { this.resolve(); return true; }
    const lc = this.state.config.notify.lastCallSeconds * 1000;
    if (!r.lastCallSent && r.durationMs >= lc + 10000 && r.deadline - now <= lc) {
      r.lastCallSent = true;
      this.touch();
      this.emitLastCall(r);
      return true;
    }
    return false;
  }

  resetGame(confirm) {
    if (confirm !== 'RESET GAME') throw new AppError(400, 'CONFIRM', 'Type RESET GAME to confirm.');
    this.state.game = freshGame();
    this.state.registration = { frozen: false, frozenAt: null, participants: [] };
    this.state.notices = [];
    this.touch({ type: 'reset-game' });
    return { ok: true };
  }

  resetAll(confirm) {
    if (confirm !== 'RESET EVERYTHING') throw new AppError(400, 'CONFIRM', 'Type RESET EVERYTHING to confirm.');
    const rev = this.state.rev;
    this.state = freshState(this.state.hostKey, this.state.config);
    this.state.rev = rev + 1;
    this.rebuildIndexes();
    this.store.audit({ type: 'reset-all' });
    return { ok: true };
  }

  /* ---------- notifications ---------- */

  baseData() { return { title: this.state.config.title, url: this.state.config.joinUrl || '(link on the screen)', total: this.game.schedule.length }; }

  optedIn(ids) { return ids.map((id) => this.byId.get(id)).filter((p) => p && p.optin && p.whatsapp); }

  /**
   * Add a feed item (always) and, when the Cloud API is on and this trigger is enabled, queue
   * one-to-one template messages to opted-in players.
   */
  addNotice(kind, data, { autoKey, template, recipients = [], params, text } = {}) {
    const item = {
      id: generateId('n_'), at: this.now(), kind, round: data.number ?? null,
      text: text || N.groupText(kind, data), handled: false, api: null,
    };
    const w = this.state.config.waApi;
    const auto = autoKey ? this.state.config.notify.auto[autoKey] : true;
    if (this.wa.ready() && auto && template) {
      item.api = { template: w.templates[template], recipients: recipients.length, sent: 0, failed: 0, errors: [] };
      if (recipients.length) {
        this.wa.enqueue(recipients.map((p) => ({ to: p.whatsapp, template: w.templates[template], params: params(p), item: item.id })));
      }
    }
    this.state.notices.unshift(item);
    if (this.state.notices.length > N.MAX_FEED) this.state.notices.length = N.MAX_FEED;
    this.touch({ type: 'notice', kind, api: item.api ? item.api.recipients : 0 });
    return item;
  }

  apiResult(itemId, ok, msg, to) {
    const item = this.state.notices.find((n) => n.id === itemId);
    if (!item || !item.api) return;
    if (ok) item.api.sent++;
    else {
      item.api.failed++;
      if (item.api.errors.length < 5) item.api.errors.push(`${maskNumber(to)}: ${msg}`);
    }
    this.touch(ok ? null : { type: 'wa-send-failed', error: msg });
    this.commit().catch(() => {});
  }

  emitRoundOpen(r) {
    const d = Object.assign(this.baseData(), { number: r.number, attempt: r.attempt, lot: r.lot, competing: r.eligible.length, slots: r.slots, seconds: Math.round(r.durationMs / 1000) });
    this.addNotice('round-open', d, {
      autoKey: 'roundOpen', template: 'roundOpen', recipients: this.optedIn(r.eligible),
      params: (p) => [r.number, d.total, r.lot, this.game.players[p.id].balance, d.seconds, d.url],
    });
  }

  emitLastCall(r) {
    const left = Math.max(0, Math.round((r.deadline - this.now()) / 1000));
    const d = Object.assign(this.baseData(), { number: r.number, secondsLeft: left, submitted: Object.keys(r.submissions).length, competing: r.eligible.length });
    // Private reminders go ONLY to the players who have not bid yet; the group text shows counts only.
    this.addNotice('last-call', d, {
      autoKey: 'lastCall', template: 'lastCall', recipients: this.optedIn(r.eligible.filter((id) => !r.submissions[id])),
      params: () => [r.number, left, d.url],
    });
  }

  emitResult(r) {
    const res = r.result;
    const champion = r.slots === 1 ? this.name(res.advancing[0]) : null;
    const d = Object.assign(this.baseData(), {
      number: r.number, lot: r.lot, slots: r.slots, eliminated: res.eliminated.map((id) => this.name(id)).sort(),
      cutoffBid: res.cutoffBid, tieAtCutoff: res.tieAtCutoff, champion,
    });
    this.addNotice('result', d, {
      autoKey: 'results', template: 'result', recipients: this.optedIn(r.eligible),
      params: (p) => {
        const adv = res.advancing.includes(p.id);
        const outcome = adv ? (r.slots === 1 ? 'won The Golden Crown and are Ruler of the Kingdom' : 'went through to the next round') : 'are out of the auction';
        return [r.number, outcome, this.game.players[p.id].balance, res.cutoffBid === null ? 'none' : `${res.cutoffBid} gold`];
      },
    });
    if (champion) {
      const cd = Object.assign(this.baseData(), { champion });
      this.addNotice('champion', cd, {
        autoKey: 'final', template: 'announce', recipients: this.optedIn(this.state.registration.participants.filter((id) => !res.advancing.includes(id))),
        params: () => [N.groupText('champion', cd)],
      });
    }
  }

  emitVoid(r) {
    const reason = r.voidReason === 'quorum' ? 'not enough bids' : r.voidReason === 'server-restart' ? 'the game server restarted' : 'a technical problem';
    const d = Object.assign(this.baseData(), { number: r.number, reason });
    this.addNotice('void', d, {
      autoKey: 'results', template: 'announce', recipients: this.optedIn(r.eligible),
      params: () => [N.groupText('void', d)],
    });
  }

  /** Host-written instruction. audience: everyone | active | unregistered | registered */
  customNotice(text, audience = 'everyone', sendApi = false) {
    const t = String(text || '').replace(/\u0000/g, '').trim();
    if (!t || t.length > 900) throw new AppError(400, 'BAD_TEXT', 'Message must be 1–900 characters.');
    if (/\b\d{6}\b/.test(t) && this.state.roster.some((p) => t.includes(p.pin))) throw new AppError(400, 'CONTAINS_PIN', 'This message contains a player PIN. PINs must only be sent privately.');
    const pick = {
      everyone: () => this.state.roster,
      active: () => this.state.roster.filter((p) => this.game.players[p.id] && this.game.players[p.id].active),
      registered: () => this.state.roster.filter((p) => p.registered),
      unregistered: () => this.state.roster.filter((p) => !p.registered),
    }[audience];
    if (!pick) throw new AppError(400, 'BAD_AUDIENCE', 'Unknown audience');
    if (sendApi && !this.wa.ready()) throw new AppError(409, 'API_OFF', 'Automatic sending is not set up. Use "Share in WhatsApp" instead.');
    const recipients = sendApi ? pick().filter((p) => p.optin && p.whatsapp) : [];
    const item = this.addNotice('custom', { number: null }, { template: sendApi ? 'announce' : null, recipients, params: () => [t], text: t });
    item.audience = audience;
    return { id: item.id, queued: recipients.length };
  }

  markNotice(id, handled) {
    const item = this.state.notices.find((n) => n.id === id);
    if (!item) throw new AppError(404, 'NOT_FOUND', 'Notice not found');
    item.handled = handled !== false;
    this.touch();
    return { ok: true };
  }

  /** One test template message to a number the host types (e.g. their own). */
  testWhatsapp(to) {
    const n = String(to || '').replace(/[\s\-()]/g, '');
    if (!/^\+[1-9]\d{7,14}$/.test(n)) throw new AppError(400, 'BAD_NUMBER', 'Use international format, e.g. +8801712345678');
    const w = this.state.config.waApi;
    if (!(w.phoneNumberId && w.token)) throw new AppError(409, 'API_INCOMPLETE', 'Enter the phone number ID and access token first.');
    return new Promise((resolve) => {
      this.wa.enqueue([{ to: n, template: w.templates.announce, params: [`This is a test message from ${this.state.config.title}. If you can read this, automatic game alerts are working.`], item: null, done: (ok, msg) => resolve({ ok, error: msg }) }]);
    });
  }

  /* ---------- views ---------- */

  roundPublic(r) {
    const base = { number: r.number, attempt: r.attempt, status: r.status, lot: r.lot, slots: r.slots };
    if (r.status === 'void') return Object.assign(base, { voidReason: r.voidReason, voidInfo: r.voidInfo || null });
    if (r.status === 'open') {
      return Object.assign(base, {
        id: r.id, deadline: r.deadline, durationMs: r.durationMs, eligibleCount: r.eligible.length,
        submittedCount: Object.keys(r.submissions).length, quorum: E.quorumFor(r.eligible.length), isFinal: r.slots === 1,
      });
    }
    const res = r.result;
    return Object.assign(base, {
      competing: r.eligible.length, submittedCount: res.submittedCount,
      eliminated: res.eliminated.map((id) => this.name(id)).sort(), cutoffBid: res.cutoffBid,
      tieAtCutoff: res.tieAtCutoff, randomFills: res.randomFills,
      champion: r.slots === 1 ? this.name(res.advancing[0]) : undefined,
    });
  }

  gamePublic() {
    const game = this.game;
    const open = this.currentRound();
    return {
      status: game.status, totalRounds: game.schedule.length, schedule: game.schedule, lots: game.lots,
      activeCount: Object.values(game.players).filter((p) => p.active).length, playerCount: Object.keys(game.players).length,
      resolvedRounds: this.resolvedCount(),
      current: open ? this.roundPublic(open) : null,
      history: game.rounds.filter((r) => r.status !== 'open').map((r) => this.roundPublic(r)),
      next: this.nextRoundInfo(),
      champion: game.champion ? this.name(game.champion) : null,
    };
  }

  publicView() {
    const reg = this.state.registration;
    return {
      v: this.state.rev, serverNow: this.now(), title: this.state.config.title,
      joinUrl: this.state.config.joinUrl, authMode: this.state.config.authMode,
      couponsNumeric: this.state.roster.length > 0 && this.state.roster.every((p) => /^\d+$/.test(p.coupon)),
      registration: { frozen: reg.frozen, registered: this.state.roster.filter((p) => p.registered).length, roster: this.state.roster.length },
      game: this.gamePublic(),
    };
  }

  status(pid) {
    const game = this.game;
    if (game.status === 'idle') return 'waiting';
    const r = this.currentRound();
    if (r) {
      if (pid && r.eligible.includes(pid)) return r.submissions[pid] ? 'submitted' : 'your-turn';
      return 'watching';
    }
    if (game.status === 'finished' || this.resolvedCount() > 0) return 'results';
    return 'waiting';
  }

  meView(player) {
    const pid = player.id, game = this.game;
    const p = game.players[pid];
    const r = this.currentRound();
    const out = {
      id: pid, name: player.name, coupon: player.coupon, status: this.status(pid),
      participant: !!p, active: !!(p && p.active), balance: p ? p.balance : null, eliminatedRound: p ? p.eliminatedRound : null,
      isChampion: game.champion === pid, current: null, history: [],
      alerts: { available: !!player.whatsapp, on: !!player.optin, number: maskNumber(player.whatsapp), apiOn: this.wa.ready() },
    };
    if (r && p) {
      const mine = r.submissions[pid];
      const eligible = r.eligible.includes(pid);
      out.current = { roundId: r.id, nonce: eligible ? r.nonce : null, eligible, submitted: !!mine, myBid: mine ? mine.bid : null, isFinal: r.slots === 1 };
    }
    if (p) {
      for (const x of game.rounds) {
        if (x.status !== 'resolved' || !x.eligible.includes(pid)) continue;
        const sub = x.submissions[pid];
        const adv = x.result.advancing.includes(pid);
        out.history.push({ number: x.number, lot: x.lot, myBid: sub ? sub.bid : null, outcome: adv ? 'advanced' : 'eliminated', paid: adv ? x.result.payments[pid] : 0 });
      }
    }
    return out;
  }

  hostView() {
    const pub = this.publicView();
    const r = this.currentRound();
    const now = this.now();
    const roster = this.state.roster;
    return Object.assign(pub, {
      host: true,
      config: this.configView(),
      network: this.network,
      receipts: r ? { submitted: Object.keys(r.submissions).length, eligible: r.eligible.length, quorum: E.quorumFor(r.eligible.length) } : null,
      restoredVoids: this.restored.voided,
      whatsapp: {
        withNumber: roster.filter((p) => p.whatsapp).length, optedIn: roster.filter((p) => p.optin && p.whatsapp).length,
        apiReady: this.wa.ready(), queue: this.wa.queue.length + this.wa.active,
      },
      notices: this.state.notices.map((n) => Object.assign({}, n, { shareLink: N.shareLink(n.text) })),
      presets: N.presets(this.state.config, this.game).map((x) => Object.assign(x, { shareLink: N.shareLink(x.text) })),
      roster: roster.map((p) => ({
        coupon: p.coupon, name: p.name, hasWhatsapp: !!p.whatsapp, alerts: !!(p.optin && p.whatsapp), registered: p.registered,
        recoveryPending: p.recoveryPending, locked: !!(p.lockedUntil && now < p.lockedUntil),
      })),
    });
  }

  /** Host-only roster export (includes PINs so the host can hand them out). */
  rosterCsv() {
    const esc = (v) => {
      let s = String(v ?? '');
      if (/^[=@\t\r]/.test(s) || /^[+-](?!\d+$)/.test(s)) s = "'" + s; // spreadsheet formula injection guard (phone numbers like +880… are safe)
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = ['coupon,name,whatsapp,whatsapp_optin,pin,registered,recovery_pending'];
    for (const p of this.state.roster) {
      lines.push([p.coupon, p.name, p.whatsapp, p.optin ? 'yes' : 'no', this.state.config.authMode === 'pin' ? p.pin : '', p.registered ? 'yes' : 'no', p.recoveryPending ? 'yes' : 'no'].map(esc).join(','));
    }
    return lines.join('\r\n') + '\r\n';
  }

  /** Private one-to-one coupon messages (host only), as official wa.me click-to-chat links. */
  couponMessages() {
    const url = this.state.config.joinUrl || '(ask the host for the link)';
    const pinMode = this.state.config.authMode === 'pin';
    return this.state.roster.map((p) => {
      const text = [
        `Hi ${p.name}! Your PRIVATE entry for ${this.state.config.title}:`,
        `Raffle coupon: ${p.coupon}`,
        pinMode ? `PIN: ${p.pin}` : null,
        `Play here: ${url}`,
        'Do not share this message or post it in any group.',
      ].filter(Boolean).join('\n');
      return {
        coupon: p.coupon, name: p.name, whatsapp: p.whatsapp, registered: p.registered, pin: pinMode ? p.pin : null,
        waLink: p.whatsapp ? `https://wa.me/${p.whatsapp.replace(/^\+/, '')}?text=${encodeURIComponent(text)}` : null,
        text,
      };
    });
  }
}

module.exports = { App, AppError, DEFAULTS };
