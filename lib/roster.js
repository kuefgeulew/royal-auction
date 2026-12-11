'use strict';
/* Roster import: parse CSV/TSV text, validate, normalise. Coupons are kept as strings (leading zeros preserved). */
const crypto = require('crypto');

const PIN_LENGTH = 6;

function generatePin() {
  // Uniform 6-digit PIN from a CSPRNG (000000-999999, leading zeros allowed).
  return String(crypto.randomInt(0, 10 ** PIN_LENGTH)).padStart(PIN_LENGTH, '0');
}

function generateId(prefix) {
  return prefix + crypto.randomBytes(9).toString('base64url');
}

/** Minimal CSV/TSV line parser with quote support. Delimiter auto-detected per file. */
function parseDelimited(text) {
  const lines = String(text).replace(/^﻿/, '').split(/\r\n|\n|\r/);
  const sample = lines.find((l) => l.trim() !== '') || '';
  const delim = sample.includes('\t') ? '\t' : sample.includes(';') && !sample.includes(',') ? ';' : ',';
  const rows = [];
  lines.forEach((line, idx) => {
    if (line.trim() === '') return;
    const cells = [];
    let cur = '', inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cur += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === delim) { cells.push(cur); cur = ''; }
      else cur += ch;
    }
    cells.push(cur);
    rows.push({ line: idx + 1, cells: cells.map((c) => c.trim()) });
  });
  return rows;
}

function normaliseWhatsapp(raw) {
  if (!raw) return { ok: true, value: '' };
  let s = raw.replace(/[\s\-().]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (!/^\+[1-9]\d{7,14}$/.test(s)) return { ok: false };
  return { ok: true, value: s };
}

/**
 * Parse roster text. Columns: coupon, name, whatsapp(optional), whatsapp_optin(optional yes/no). A header row is detected and skipped.
 * Returns {entries:[{coupon,name,whatsapp}], errors:[string], warnings:[string]}
 */
function parseRoster(text, { maxPlayers = 100, minPlayers = 3, authMode = 'pin' } = {}) {
  const rows = parseDelimited(text);
  const errors = [], warnings = [], entries = [];
  if (rows.length && /coupon|raffle|number|ticket|^id$/i.test(rows[0].cells[0] || '') && !/\d/.test(rows[0].cells[0])) rows.shift();
  const seenCoupon = new Map(), seenName = new Map();
  for (const { line, cells } of rows) {
    const [couponRaw = '', nameRaw = '', waRaw = '', optRaw = ''] = cells;
    const coupon = couponRaw.trim();
    const name = nameRaw.replace(/\s+/g, ' ').trim();
    if (!coupon) { errors.push(`Line ${line}: missing raffle coupon number`); continue; }
    if (!/^[A-Za-z0-9-]{1,24}$/.test(coupon)) { errors.push(`Line ${line}: coupon "${coupon}" may only contain letters, digits and dashes (max 24)`); continue; }
    if (!name) { errors.push(`Line ${line}: missing participant name for coupon ${coupon}`); continue; }
    if (name.length > 40) { errors.push(`Line ${line}: name "${name}" is longer than 40 characters`); continue; }
    if (/[<>]/.test(name)) { errors.push(`Line ${line}: name "${name}" contains < or >`); continue; }
    const wa = normaliseWhatsapp(waRaw);
    if (!wa.ok) { errors.push(`Line ${line}: WhatsApp "${waRaw}" is not international format (example +8801712345678)`); continue; }
    const ck = coupon.toUpperCase();
    if (seenCoupon.has(ck)) { errors.push(`Line ${line}: duplicate raffle coupon ${coupon} (also line ${seenCoupon.get(ck)})`); continue; }
    const nk = name.toLowerCase();
    if (seenName.has(nk)) { errors.push(`Line ${line}: duplicate name "${name}" (also line ${seenName.get(nk)}). Add an initial or department so players can tell them apart.`); continue; }
    seenCoupon.set(ck, line);
    seenName.set(nk, line);
    const optin = /^(y|yes|1|true|opt-?in|consent(ed)?)$/i.test(optRaw.trim());
    if (optin && !wa.value) warnings.push(`Line ${line}: ${name} opted in to WhatsApp alerts but has no number.`);
    entries.push({ coupon, name, whatsapp: wa.value, optin: optin && !!wa.value });
  }
  if (!errors.length) {
    if (entries.length < minPlayers) errors.push(`Roster needs at least ${minPlayers} participants (found ${entries.length})`);
    if (entries.length > maxPlayers) errors.push(`Roster has ${entries.length} participants; the limit is ${maxPlayers} (set MAX_PLAYERS to raise it)`);
  }
  const numeric = entries.filter((e) => /^\d+$/.test(e.coupon));
  if (numeric.length) {
    const lens = new Set(numeric.map((e) => e.coupon.length));
    if (lens.size > 1) warnings.push('Numeric coupons have different lengths. If they came from Excel, check that leading zeros were not dropped (format the column as Text).');
  }
  if (authMode === 'coupon' && numeric.length === entries.length && entries.length > 1) {
    const vals = numeric.map((e) => Number(e.coupon)).sort((a, b) => a - b);
    const span = vals[vals.length - 1] - vals[0];
    if (span < entries.length * 1000) warnings.push('Coupon-only login is ON but these coupon numbers look guessable (close together). Anyone could claim someone else\'s coupon. Use PIN mode unless the coupons are secret and random.');
  }
  return { entries, errors, warnings };
}

module.exports = { parseRoster, parseDelimited, normaliseWhatsapp, generatePin, generateId, PIN_LENGTH };
