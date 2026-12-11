'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../lib/engine');

/** Deterministic RNG: always picks index 0 (identity permutation in tieKeys -> reversed order of Fisher-Yates swaps). */
const seqRng = (vals) => { let i = 0; return { int: (max) => vals[i++ % vals.length] % max }; };

test('survivor schedule matches the brief at 70 players', () => {
  assert.deepEqual(E.auctionSchedule(70), [47, 28, 14, 7, 3, 1]);
  assert.deepEqual(E.auctionLots(6), ['Royal Guard Membership', 'Royal Warhorse', 'Castle Ownership', 'Royal Treasury Seat', 'Royal Council Membership', 'The Golden Crown']);
});

test('schedules scale for every roster size 3–100 (strictly decreasing, correct ending)', () => {
  for (let n = 3; n <= 100; n++) {
    for (const [sched, floor] of [[E.auctionSchedule(n), 1]]) {
      assert.ok(sched.length >= 1, `n=${n}`);
      let prev = n;
      for (const s of sched) { assert.ok(s < prev && s >= floor, `n=${n} sched=${sched}`); prev = s; }
      assert.equal(sched[sched.length - 1], floor, `n=${n}`);
    }
    const lots = E.auctionLots(E.auctionSchedule(n).length);
    assert.equal(lots[lots.length - 1], 'The Golden Crown');
  }
  assert.deepEqual(E.auctionSchedule(3), [2, 1]);
  assert.deepEqual(E.auctionSchedule(100), [67, 40, 20, 10, 4, 1]);
  assert.throws(() => E.auctionSchedule(1));
});

test('quorum is half of eligible rounded up', () => {
  assert.equal(E.quorumFor(70), 35); assert.equal(E.quorumFor(47), 24); assert.equal(E.quorumFor(3), 2); assert.equal(E.quorumFor(1), 1);
});

test('bid parsing accepts whole numbers only', () => {
  assert.deepEqual(E.parseBid('0'), { ok: true, value: 0 });
  assert.deepEqual(E.parseBid('007'), { ok: true, value: 7 });
  assert.deepEqual(E.parseBid(42), { ok: true, value: 42 });
  assert.equal(E.parseBid('1.5').code, 'BID_NOT_INTEGER');
  assert.equal(E.parseBid('3,5').code, 'BID_NOT_INTEGER');
  assert.equal(E.parseBid(2.5).code, 'BID_NOT_INTEGER');
  assert.equal(E.parseBid('-1').code, 'BID_NEGATIVE');
  assert.equal(E.parseBid(-3).code, 'BID_NEGATIVE');
  assert.equal(E.parseBid('').code, 'BID_EMPTY');
  assert.equal(E.parseBid('1e2').code, 'BID_NOT_NUMBER');
  assert.equal(E.parseBid('abc').code, 'BID_NOT_NUMBER');
  assert.equal(E.parseBid(null).code, 'BID_NOT_NUMBER');
  assert.equal(E.parseBid(NaN).code, 'BID_NOT_NUMBER');
  assert.equal(E.parseBid(Infinity).code, 'BID_NOT_NUMBER');
});

test('auction: highest bids advance and pay; zero is valid; missing ranks below zero', () => {
  const round = { eligible: ['a', 'b', 'c', 'd', 'e'], slots: 3, submissions: { a: { bid: 50 }, b: { bid: 0 }, c: { bid: 20 }, d: { bid: 10 } } };
  const r = E.resolveAuction(round);
  assert.deepEqual(r.advancing, ['a', 'c', 'd']);
  assert.deepEqual(r.eliminated.sort(), ['b', 'e']);
  assert.deepEqual(r.payments, { a: 50, c: 20, d: 10 });
  assert.equal(r.cutoffBid, 10);
  assert.equal(r.tieAtCutoff, false);
  // b bid 0 must beat e who did not bid
  const r2 = E.resolveAuction({ eligible: ['a', 'b', 'e'], slots: 2, submissions: { a: { bid: 5 }, b: { bid: 0 } } });
  assert.deepEqual(r2.advancing, ['a', 'b']);
  assert.deepEqual(r2.eliminated, ['e']);
});

test('auction: ties at the cutoff are broken randomly (both outcomes occur)', () => {
  const round = { eligible: ['a', 'b', 'c'], slots: 2, submissions: { a: { bid: 30 }, b: { bid: 10 }, c: { bid: 10 } } };
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const r = E.resolveAuction(round);
    assert.equal(r.advancing[0], 'a');
    assert.equal(r.tieAtCutoff, true);
    assert.equal(r.cutoffBid, 10);
    seen.add(r.advancing[1]);
  }
  assert.deepEqual([...seen].sort(), ['b', 'c']);
});

test('auction: spare slots filled randomly from missed bidders when quorum met', () => {
  const eligible = ['a', 'b', 'c', 'd', 'e', 'f'];
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const r = E.resolveAuction({ eligible, slots: 4, submissions: { a: { bid: 1 }, b: { bid: 0 }, c: { bid: 9 } } });
    assert.equal(r.randomFills, 1);
    assert.deepEqual(r.advancing.slice(0, 3), ['c', 'a', 'b']);
    assert.equal(r.payments[r.advancing[3]], 0);
    seen.add(r.advancing[3]);
  }
  assert.deepEqual([...seen].sort(), ['d', 'e', 'f']);
});

test('auction: below quorum is void', () => {
  const r = E.resolveAuction({ eligible: ['a', 'b', 'c', 'd', 'e'], slots: 3, submissions: { a: { bid: 1 }, b: { bid: 2 } } });
  assert.equal(r.void, true); assert.equal(r.quorum, 3);
});

test('deterministic rng injection works', () => {
  const r = E.resolveAuction({ eligible: ['a', 'b'], slots: 1, submissions: { a: { bid: 1 }, b: { bid: 1 } } }, seqRng([0]));
  assert.equal(r.advancing.length, 1);
});
