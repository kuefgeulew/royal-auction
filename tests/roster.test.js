'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRoster, normaliseWhatsapp, generatePin } = require('../lib/roster');

test('leading zeros preserved, header skipped, WhatsApp normalised', () => {
  const r = parseRoster('Coupon,Name,WhatsApp\n000123,Ayesha Rahman,+880 1712-345678\n0042,Tanvir Hasan,\n9,"Rahim, K.",008801711111111');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.entries.map((e) => e.coupon), ['000123', '0042', '9']);
  assert.equal(r.entries[0].whatsapp, '+8801712345678');
  assert.equal(r.entries[1].whatsapp, '');
  assert.equal(r.entries[2].name, 'Rahim, K.');
  assert.equal(r.entries[2].whatsapp, '+8801711111111');
  assert.ok(r.warnings.some((w) => /leading zeros/.test(w)));
});

test('tab-separated paste from a spreadsheet', () => {
  const r = parseRoster('001\tA One\n002\tB Two\n003\tC Three');
  assert.deepEqual(r.errors, []);
  assert.equal(r.entries.length, 3);
});

test('duplicate raffle numbers and duplicate names are rejected', () => {
  const r = parseRoster('001,A\n002,B\n001,C\n003,b');
  assert.ok(r.errors.some((e) => /duplicate raffle coupon 001/.test(e)));
  assert.ok(r.errors.some((e) => /duplicate name/.test(e)));
});

test('bad WhatsApp format, missing fields, too few/too many', () => {
  assert.ok(parseRoster('001,A,01712345678\n002,B\n003,C').errors.some((e) => /international format/.test(e)));
  assert.ok(parseRoster('001,\n002,B\n003,C').errors.some((e) => /missing participant name/.test(e)));
  assert.ok(parseRoster('001,A\n002,B').errors.some((e) => /at least 3/.test(e)));
  const many = Array.from({ length: 101 }, (_, i) => `${i},P${i}`).join('\n');
  assert.ok(parseRoster(many).errors.some((e) => /limit is 100/.test(e)));
  assert.ok(parseRoster('00<1,A\n002,B\n003,C').errors.length);
  assert.ok(parseRoster('001,<script>\n002,B\n003,C').errors.length);
});

test('coupon-only mode warns when coupons look sequential', () => {
  const r = parseRoster('1001,A\n1002,B\n1003,C', { authMode: 'coupon' });
  assert.ok(r.warnings.some((w) => /guessable/.test(w)));
});

test('PINs are 6 digits and vary', () => {
  const pins = new Set();
  for (let i = 0; i < 500; i++) { const p = generatePin(); assert.match(p, /^\d{6}$/); pins.add(p); }
  assert.ok(pins.size > 480);
  assert.equal(normaliseWhatsapp('+1 (415) 555-0100').value, '+14155550100');
});

test('optional 4th column records WhatsApp opt-in (only with a number)', () => {
  const r = parseRoster('coupon,name,whatsapp,optin\n001,A,+8801711111111,yes\n002,B,,yes\n003,C,+8801711111112,no\n004,D,+8801711111113,Y');
  assert.deepEqual(r.entries.map((e) => e.optin), [true, false, false, true]);
  assert.ok(r.warnings.some((w) => /opted in .* no number/.test(w)));
});
