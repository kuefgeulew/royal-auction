'use strict';
/*
 * WhatsApp notifications for The Royal Auction.
 *
 * Two delivery routes, both official:
 *  1. MANUAL (always available): each game event produces a ready-to-send message in the host
 *     dashboard feed. "Share in WhatsApp" opens wa.me with the text filled in; the host picks the
 *     group/chat and presses Send. Group texts never contain PINs, bids or balances.
 *  2. AUTOMATIC (optional): WhatsApp Business Platform Cloud API, sending pre-approved TEMPLATE
 *     messages one-to-one to players who opted in. Needs a Meta business account, a registered
 *     business phone number, an access token, approved templates, and internet on the host laptop.
 */

const MAX_FEED = 60;

/** WhatsApp template parameters may not contain newlines/tabs or long runs of spaces. */
const param = (v, max = 700) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, max) || '-';

const shareLink = (text) => `https://wa.me/?text=${encodeURIComponent(text)}`;

/* ---------------- message wording ---------------- */

function groupText(kind, d) {
  switch (kind) {
    case 'round-open':
      return `🔔 ${d.title}: ROUND ${d.number} of ${d.total} is OPEN${d.attempt > 1 ? ' (replay)' : ''} — ${d.lot}\n` +
        `${d.competing} players compete for ${d.slots} place${d.slots === 1 ? '' : 's'}. You have ${d.seconds} seconds.\n` +
        `Bid here: ${d.url}\n` +
        'Bid any whole number from 0 to your gold. Your bid and balance stay private. No bid = ranks below a bid of 0.';
    case 'last-call':
      return `⏰ ${d.title}: about ${d.secondsLeft} seconds left in Round ${d.number} — ${d.submitted} of ${d.competing} bids are in.\nBid now: ${d.url}`;
    case 'result':
      return `📣 ${d.title}: Round ${d.number} results (${d.lot})\n` +
        `Out (${d.eliminated.length}): ${d.eliminated.join(', ') || 'nobody'}\n` +
        `Lowest winning bid: ${d.cutoffBid === null ? '—' : d.cutoffBid + ' gold'}${d.tieAtCutoff ? ' (tie broken by random draw)' : ''}.\n` +
        (d.champion ? `👑 ${d.champion} wins The Golden Crown and is Ruler of the Kingdom!` : `${d.slots} players go through. Next round soon — keep the game page open.`);
    case 'void':
      return `⚠️ ${d.title}: Round ${d.number} did not count (${d.reason}). No gold was spent and nobody is out. It will be replayed shortly — keep ${d.url} open.`;
    case 'champion':
      return `👑 ${d.title}: ${d.champion} is Ruler of the Kingdom! Thank you all for playing.`;
    default:
      return d.text;
  }
}

function presets(cfg, view) {
  const url = cfg.joinUrl || '(link on the screen)';
  const t = cfg.title;
  return [
    { key: 'register', label: 'Registration is open', text: `📝 ${t}: registration is open now!\nOpen ${url} and sign in with your raffle coupon number and private PIN (sent to you privately). Never share your PIN.\nRegistration closes when Round 1 starts.` },
    { key: 'rules', label: 'How to play', text: `👑 How ${t} works:\n• Everyone starts with 100 gold coins (fictional, no real money).\n• Each round, secretly bid any whole number from 0 to your gold.\n• The highest bids go through and pay their bid. Everyone else is out.\n• Ties at the cutoff are decided by random draw. No bid = ranks below 0.\n• Last one standing wins The Golden Crown.\n${view.schedule && view.schedule.length ? 'Players going through each round: ' + view.schedule.join(' → ') + '\n' : ''}Play at: ${url}` },
    { key: 'starting', label: 'Starting in 2 minutes', text: `⏳ ${t} starts in about 2 minutes. Open ${url} now and stay on this page. Round 1 lasts ${cfg.roundSeconds} seconds.` },
  ];
}

/* ---------------- Cloud API sender ---------------- */

class CloudApi {
  constructor(getCfg, { baseUrl, fetchImpl, onUpdate, concurrency = 5 } = {}) {
    this.getCfg = getCfg;
    this.baseUrl = baseUrl || process.env.WA_API_BASE || 'https://graph.facebook.com';
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.onUpdate = onUpdate || (() => {});
    this.concurrency = concurrency;
    this.queue = [];
    this.active = 0;
  }

  ready() {
    const c = this.getCfg();
    return !!(c && c.enabled && c.phoneNumberId && c.token);
  }

  /** jobs: [{to:'+880…', template:'name', params:[...], item}] */
  enqueue(jobs) {
    for (const j of jobs) this.queue.push(Object.assign({ tries: 0 }, j));
    this.pump();
  }

  pump() {
    while (this.active < this.concurrency && this.queue.length) {
      const job = this.queue.shift();
      this.active++;
      this.sendOne(job).finally(() => { this.active--; this.pump(); });
    }
  }

  async sendOne(job) {
    const c = this.getCfg();
    const url = `${this.baseUrl}/${encodeURIComponent(c.apiVersion || 'v23.0')}/${encodeURIComponent(c.phoneNumberId)}/messages`;
    const body = {
      messaging_product: 'whatsapp', recipient_type: 'individual',
      to: job.to.replace(/^\+/, ''), type: 'template',
      template: {
        name: job.template, language: { code: c.language || 'en' },
        components: [{ type: 'body', parameters: job.params.map((p) => ({ type: 'text', text: param(p) })) }],
      },
    };
    job.tries++;
    let status = 0, data = null, err = null;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      const res = await this.fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c.token}` }, body: JSON.stringify(body), signal: ctrl.signal });
      clearTimeout(timer);
      status = res.status;
      data = await res.json().catch(() => null);
    } catch (e) { err = e.name === 'AbortError' ? 'timeout' : (e.cause && e.cause.code) || e.message; }
    const ok = status >= 200 && status < 300 && data && Array.isArray(data.messages);
    const retryable = !ok && (err || status === 429 || status >= 500);
    if (retryable && job.tries < 3) {
      setTimeout(() => { this.queue.push(job); this.pump(); }, 1000 * job.tries * job.tries);
      return;
    }
    const msg = ok ? null : err ? `network: ${err}` : (data && data.error && `${data.error.code || status}: ${data.error.message || 'error'}`) || `HTTP ${status}`;
    if (job.done) job.done(ok, msg); else this.onUpdate(job.item, ok, msg, job.to);
  }
}

module.exports = { groupText, presets, shareLink, param, CloudApi, MAX_FEED };
