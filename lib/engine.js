'use strict';
/*
 * Pure game rules for The Royal Auction (Party Arena). No I/O here, so every rule can be unit-tested.
 * Randomness is injected (rng.int(maxExclusive)) so tests can be deterministic;
 * production uses crypto.randomInt.
 */
const crypto = require('crypto');

const BASE_N = 70;
const G1_BASE = [47, 28, 14, 7, 3, 1];      // Royal Auction survivors at 70 players
const LOTS = [
  'Royal Guard Membership',
  'Royal Warhorse',
  'Castle Ownership',
  'Royal Treasury Seat',
  'Royal Council Membership',
  'The Golden Crown',
];
const START_GOLD = 100;

const cryptoRng = { int: (max) => crypto.randomInt(0, max) };

/** Scale a 70-player survivor schedule to n players. Strictly decreasing, ends at `floor`. */
function scaleSchedule(n, base, floor) {
  if (!Number.isInteger(n) || n <= floor) throw new Error(`Need more than ${floor} players (got ${n})`);
  const out = [];
  let prev = n;
  for (const b of base) {
    let s = Math.round((n * b) / BASE_N);
    if (s < floor) s = floor;
    if (s >= prev) continue;
    out.push(s);
    prev = s;
  }
  if (prev > floor) out.push(floor);
  return out;
}

const auctionSchedule = (n) => scaleSchedule(n, G1_BASE, 1);

function auctionLots(rounds) {
  if (rounds >= LOTS.length) return LOTS.slice(0, rounds);
  return LOTS.slice(0, rounds - 1).concat([LOTS[LOTS.length - 1]]);
}

const quorumFor = (eligibleCount) => Math.ceil(eligibleCount / 2);

function shuffle(arr, rng = cryptoRng) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Unique random tie-break rank per id (0..n-1), from a random permutation. */
function tieKeys(ids, rng = cryptoRng) {
  const order = shuffle(ids, rng);
  const keys = {};
  order.forEach((id, i) => { keys[id] = i; });
  return keys;
}

/* ---------------- Input validation ---------------- */

/** Parse a bid. Accepts a JSON integer or a string of digits. Returns {ok, value} or {ok:false, code}. */
function parseBid(raw) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { ok: false, code: 'BID_NOT_NUMBER' };
    if (!Number.isInteger(raw)) return { ok: false, code: 'BID_NOT_INTEGER' };
    if (raw < 0) return { ok: false, code: 'BID_NEGATIVE' };
    if (raw > 1e6) return { ok: false, code: 'BID_TOO_LARGE' };
    return { ok: true, value: raw };
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (s === '') return { ok: false, code: 'BID_EMPTY' };
    if (/^-/.test(s)) return { ok: false, code: 'BID_NEGATIVE' };
    if (/^\d+[.,]\d*$/.test(s) || /^[.,]\d+$/.test(s)) return { ok: false, code: 'BID_NOT_INTEGER' };
    if (!/^\d{1,7}$/.test(s)) return { ok: false, code: 'BID_NOT_NUMBER' };
    const v = parseInt(s, 10);
    if (v > 1e6) return { ok: false, code: 'BID_TOO_LARGE' };
    return { ok: true, value: v };
  }
  return { ok: false, code: 'BID_NOT_NUMBER' };
}

/* ---------------- Game 1: Royal Auction ---------------- */

/**
 * @param round {eligible:[id], slots:int, submissions:{id:{bid}}}
 * @returns {void:true, reason} | {advancing, eliminated, payments:{id:bid}, cutoffBid, tieAtCutoff, randomFills, submittedCount}
 */
function resolveAuction(round, rng = cryptoRng) {
  const { eligible, slots, submissions } = round;
  const submittedIds = eligible.filter((id) => submissions[id]);
  const quorum = quorumFor(eligible.length);
  if (submittedIds.length < quorum) {
    return { void: true, reason: 'quorum', submittedCount: submittedIds.length, quorum };
  }
  const keys = tieKeys(eligible, rng);
  const bidders = submittedIds.slice().sort((a, b) => {
    const d = submissions[b].bid - submissions[a].bid;
    return d !== 0 ? d : keys[a] - keys[b];
  });
  // Missing bids rank below every submitted bid (including 0); order among them is random.
  const missed = eligible.filter((id) => !submissions[id]).sort((a, b) => keys[a] - keys[b]);
  const order = bidders.concat(missed);
  const advancing = order.slice(0, slots);
  const eliminated = order.slice(slots);
  const payments = {};
  for (const id of advancing) payments[id] = submissions[id] ? submissions[id].bid : 0;
  const lastBidderIdx = Math.min(slots, bidders.length) - 1;
  const cutoffBid = lastBidderIdx >= 0 ? submissions[bidders[lastBidderIdx]].bid : null;
  const tieAtCutoff = bidders.length > slots && submissions[bidders[slots - 1]].bid === submissions[bidders[slots]].bid;
  const randomFills = Math.max(0, slots - bidders.length);
  return { advancing, eliminated, payments, cutoffBid, tieAtCutoff, randomFills, submittedCount: bidders.length, quorum, tieKeys: keys };
}

module.exports = {
  BASE_N, G1_BASE, LOTS, START_GOLD, cryptoRng,
  scaleSchedule, auctionSchedule, auctionLots, quorumFor, shuffle, tieKeys,
  parseBid, resolveAuction,
};
