'use strict';
/*
 * Optional real-browser test (not needed to run the game). Requires Playwright + a Chromium/Chrome:
 *   npm i -D playwright && npx playwright install chromium
 *   node tests/browser-e2e.js
 * Emulates an iPhone and an Android phone (Chromium engine with mobile viewport/touch/user-agent —
 * NOT real Safari), drives the host dashboard including the WhatsApp notification feed.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
let pw;
try { pw = require('playwright'); } catch { try { pw = require(process.env.PLAYWRIGHT_PATH || '/opt/npm-tools/node_modules/playwright'); } catch { console.log('Playwright not installed — skipping browser test.'); process.exit(0); } }
const { chromium, devices } = pw;
const { boot } = require('./helpers');

const OUT = process.env.SHOT_DIR || path.join(__dirname, '..', 'test-screenshots');

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const t = await boot();
  const launch = { executablePath: process.env.CHROME_PATH || (fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined) };
  const browser = await chromium.launch(launch);
  const problems = [];
  const watch = (page, tag) => {
    // Network logs for deliberate 4xx responses (wrong PIN test) are expected; JS errors and CSP violations are not.
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource: the server responded with a status of 4\d\d/.test(m.text())) problems.push(`${tag}: ${m.text()}`); });
    page.on('pageerror', (e) => problems.push(`${tag}: ${e.message}`));
  };
  const step = (s) => console.log('  ✓ ' + s);
  try {
    // ---- Host: roster + title through the UI
    const hostCtx = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
    const host = await hostCtx.newPage(); watch(host, 'host');
    await host.goto(`http://localhost:${t.srv.port}/host`);
    await host.waitForSelector('#dash:not([hidden])');
    const names = ['Ayesha Rahman', 'Tanvir Hasan', 'Nusrat Jahan', 'Rafiq Islam', 'Sadia Akter', 'Imran Hossain'];
    await host.fill('#roster-text', 'coupon,name,whatsapp,optin\n' + names.map((n, i) => `00${700 + i},${n},+88017000000${i},${i < 2 ? 'yes' : ''}`).join('\n'));
    await host.click('#import');
    await host.waitForSelector('#import-msg .ok');
    assert.match(await host.textContent('#import-msg'), /2 opted in to WhatsApp alerts/);
    await host.fill('#evtitle', 'Human Bid'); await host.click('#savetitle');
    await host.waitForFunction(() => document.getElementById('title').textContent.startsWith('Human Bid'));
    step('host imported roster (with WhatsApp opt-in column) and set the game title');
    const P = Object.fromEntries(t.app.state.roster.map((r) => [r.name.split(' ')[0], r]));

    // ---- Two phones sign in through the UI
    const iphone = await browser.newContext(devices['iPhone 13']);
    const pixel = await browser.newContext(devices['Pixel 7']);
    const ip = await iphone.newPage(); watch(ip, 'iphone');
    const ap = await pixel.newPage(); watch(ap, 'android');
    const base = `http://127.0.0.1:${t.srv.port}/`;
    for (const [page, who] of [[ip, P.Imran], [ap, P.Nusrat]]) {
      await page.goto(base);
      await page.fill('#coupon', who.coupon); await page.fill('#pin', who.pin === '000000' ? '111111' : '000000');
      await page.click('#login-btn');
      await page.waitForFunction(() => document.getElementById('login-error').textContent.length > 0);
      await page.fill('#pin', who.pin); await page.click('#login-btn');
      await page.waitForSelector('#login[hidden]', { state: 'attached' });
    }
    assert.match(await ip.textContent('#whoami'), /Imran Hossain · coupon 00705/);
    assert.equal(await ip.textContent('#title'), 'Human Bid');
    step('iPhone + Android signed in (wrong PIN rejected first; leading zeros kept)');

    // ---- Android player turns on WhatsApp alerts
    await ap.waitForSelector('#alerts-cb');
    assert.match(await ap.textContent('#alerts'), /\+880 •••• 002/);
    await ap.check('#alerts-cb');
    await ap.waitForFunction(() => document.querySelector('.toast') && /alerts on/.test(document.querySelector('.toast').textContent));
    assert.equal(t.app.byCoupon.get('00702').optin, true);
    step('player switched on WhatsApp alerts (own number shown masked)');

    const tokens = {};
    for (const k of ['Ayesha', 'Tanvir', 'Rafiq', 'Sadia']) tokens[k] = (await t.call('/api/register', { body: { coupon: P[k].coupon, pin: P[k].pin } })).body.token;

    // ---- Host starts the game; a ready-to-share WhatsApp message appears
    await host.click('#g-start');
    await host.click('.modal .btn-primary');
    await host.waitForSelector('#feed .feed-item.new');
    const feedText = await host.inputValue('#feed .feed-item textarea');
    assert.match(feedText, /Human Bid: ROUND 1 of 3 is OPEN — Royal Guard Membership/);
    const href = await host.getAttribute('#feed .feed-item a.btn-teal', 'href');
    assert.equal(href, 'https://wa.me/?text=' + encodeURIComponent(feedText));
    assert.match(await host.textContent('#notice-alert'), /1 WhatsApp message ready to send/);
    await host.fill('#feed .feed-item textarea', feedText + '\nGood luck!');
    assert.ok((await host.getAttribute('#feed .feed-item a.btn-teal', 'href')).endsWith(encodeURIComponent('\nGood luck!')));
    await host.screenshot({ path: path.join(OUT, 'host-notifications.png'), fullPage: true });
    await host.click('#feed .feed-item button:has-text("Mark sent")');
    await host.waitForFunction(() => !document.querySelector('#notice-alert .banner'));
    step('round opened from dashboard → “Round open” WhatsApp message ready; edits update the share link; mark-as-sent works');

    // ---- Composer: preset instruction → share link
    await host.click('#presets button:has-text("How to play")');
    assert.match(await host.inputValue('#compose'), /How Human Bid works/);
    assert.match(await host.getAttribute('#compose-share', 'href'), /^https:\/\/wa\.me\/\?text=/);
    step('preset instruction loads into the composer with a WhatsApp share link');

    // ---- Bidding through the iPhone UI
    await ip.waitForSelector('#bid');
    await ip.fill('#bid', '1.5'); assert.match(await ip.textContent('#bid-live'), /Whole numbers only/);
    await ip.fill('#bid', '101'); assert.match(await ip.textContent('#bid-live'), /only have 100/);
    await ip.fill('#bid', '100'); assert.match(await ip.textContent('#bid-live'), /All-in/);
    await ip.click('text=Lock in my bid');
    await ip.waitForSelector('.modal');
    assert.match(await ip.textContent('.modal'), /no gold coins for the next round/);
    await ip.screenshot({ path: path.join(OUT, 'iphone-allin-warning.png') });
    await ip.click('.modal .btn-primary');
    await ip.waitForSelector('#form .banner.good');
    assert.match(await ip.textContent('#form'), /Bid locked: 100 gold/);
    assert.match(await ip.textContent('#badge'), /Bid submitted/);
    await ap.waitForSelector('#bid');
    await ap.fill('#bid', '0'); await ap.click('text=Lock in my bid'); await ap.click('.modal .btn-primary');
    await ap.waitForSelector('#form .banner.good');
    step('bids placed through both phones (live validation, all-in warning modal)');

    const r = t.app.currentRound();
    let i = 0;
    for (const k of Object.keys(tokens)) {
      const res = await t.call('/api/bid', { token: tokens[k], body: { roundId: r.id, nonce: r.nonce, bid: String(10 + i++), requestId: 'browser' + k + 'xxxxxxxx' } });
      assert.equal(res.status, 200);
    }
    await host.waitForFunction(() => /Results/.test(document.querySelector('#feed .feed-item .feed-meta').textContent));
    const resultText = await host.inputValue('#feed .feed-item textarea');
    assert.match(resultText, /Round 1 results/);
    assert.match(resultText, /Nusrat Jahan/);           // bid 0 -> out
    assert.ok(!resultText.includes('100'), 'individual bid leaked into the group message');
    await ap.waitForFunction(() => /eliminated in round 1/.test(document.getElementById('status').textContent));
    step('results message prepared automatically (eliminated names + cutoff only); eliminated phone updated');

    // ---- reload keeps session
    await ip.reload();
    await ip.waitForSelector('#login[hidden]', { state: 'attached' });
    await ip.waitForFunction(() => /went through, paid 100/.test(document.getElementById('results').textContent));
    await ip.screenshot({ path: path.join(OUT, 'iphone-results.png'), fullPage: true });
    step('reload keeps the session; own result shown privately');

    // ---- QR + projector
    await host.locator('#qr').screenshot({ path: path.join(OUT, 'host-qr.png') });
    const scr = await browser.newPage({ viewport: { width: 1280, height: 800 } }); watch(scr, 'screen');
    await scr.goto(`http://localhost:${t.srv.port}/screen`);
    await scr.waitForSelector('#qr svg');
    assert.match(await scr.textContent('#last'), /Round 1 results/);
    await scr.screenshot({ path: path.join(OUT, 'projector.png') });
    await ap.screenshot({ path: path.join(OUT, 'android-player.png'), fullPage: true });
    step('projector page shows QR and latest results');

    assert.deepEqual(problems, [], 'console errors / CSP violations: ' + problems.join(' | '));
    step('no console errors or CSP violations on any page');
    console.log('\nBROWSER E2E: PASS  (join URL in QR: ' + t.app.state.config.joinUrl + ')');
  } catch (e) {
    console.error('\nBROWSER E2E: FAIL\n', e);
    if (problems.length) console.error('Console problems:', problems);
    process.exitCode = 1;
  } finally {
    await browser.close();
    await t.close();
  }
})();
