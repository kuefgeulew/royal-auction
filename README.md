# The Royal Auction (Party Arena)

A blind-bidding party game for 3–100 players on their phones, run from one host laptop. There's no app to install and no account needed.

Everyone starts with **100 gold coins**. In each round, players secretly bid any whole number of coins. The highest bids go through and pay what they bid; everyone else is out. With 70 players the survivors go 70 → 47 → 28 → 14 → 7 → 3 → 1, and the last one standing wins **The Golden Crown** and becomes *Ruler of the Kingdom*. Gold and titles are fictional. **No real money is involved.**

**WhatsApp notifications** are built in. At every stage of the game (round open, last call, results, replay, champion), plus any instruction you type, the dashboard prepares a WhatsApp message.
- **Manual sharing (works out of the box):** WhatsApp opens with the text filled in; you choose the group and press Send.
- **Optional automatic sending:** private one-to-one messages from your WhatsApp Business number through Meta's official Cloud API, sent only to players who opted in.

You can rename the game for your event in the dashboard (for example "Human Bid").

---

## 1. What you need

| Item | Notes |
|---|---|
| Host laptop | Windows 10/11, macOS or Linux. Keep it plugged in and turn off sleep. |
| **Node.js 18 or newer (LTS)** | Free one-time install from <https://nodejs.org>. Nothing else is needed: the app uses **no npm packages**. |
| A network the phones can reach | **Same venue:** a Wi-Fi network that lets devices talk to each other (§9). **Players elsewhere:** a tunnel (§6). |
| Projector (recommended) | Shows the QR code, countdown and results (`/screen`). Over a video call, share that screen instead. |
| WhatsApp on the host's phone or laptop | For sharing messages (§5). Needs internet. |

## 2. Quick start (Windows)

1. Install **Node.js LTS**.
2. Unzip the folder, for example to `Documents\royal-auction`.
3. Double-click **`Start-Party-Arena.bat`**. A black window opens; **keep it open**, because it is the server. The **host dashboard** opens at `http://localhost:8080/host`. If Windows Firewall asks, allow **Private networks**.
4. In the dashboard:
   - **Event setup:** set the title, the bidding window (default 60 s) and the join link. Pick this laptop's Wi-Fi address, or paste a tunnel link for remote players.
   - **Import roster:** paste the roster or load the CSV (§4).
   - Give out PINs privately: print **PIN slips**, or use **Private PIN messages** (one WhatsApp chat per person).
   - Open the **projector screen**.
   - Send the **"Registration is open"** and **"How to play"** messages to your group (§5).
5. Players open the link or scan the QR code, then sign in with their coupon and PIN.
6. Click **Start game & open Round 1**. After each round, share the prepared WhatsApp message and open the next round.

To stop, close the black window. Everything is saved in the `data` folder, so starting it again resumes where you left off.

macOS/Linux: `node server.js --open`.

## 3. Run sheet (≈25 minutes for 70 players, 60-second bidding windows)

| Time | Host | WhatsApp (from the dashboard feed) |
|---|---|---|
| −15:00 | Projector shows the QR. Hand out PIN slips or private messages. | **Registration is open**, then **How to play** |
| −2:00 | | **Starting in 2 minutes** |
| 0:00 | **Start game & open Round 1** (this freezes registration) | **🔔 Round 1 open**: share it right away |
| 0:40 | | **⏰ Last call** appears 20 s before the deadline: share it |
| 1:00 | The round closes. Read out the eliminated names. | **📣 Results**: share it |
| ~2:00 | **Open round 2**, and repeat for each round | 🔔 / ⏰ / 📣 |
| ~12:00 | The final round decides the **Ruler of the Kingdom** | **👑 Champion** |

The server enforces these rules:
- A round closes **when everyone still in has bid, or when the timer ends**. The server's clock decides, and there is a 1.5 s network grace period.
- **Quorum:** at least half of the players still in (rounded up) must bid. Otherwise the round is **void**: no gold is spent, nobody is out, and you replay it. A "round did not count" message is prepared automatically.
- You can **void an open round** after a technical failure. It asks for two confirmations, and you then replay the round.
- **Resolved results cannot be edited.** There is no feature for it.
- **Replays add about 2 minutes each** to the schedule.

## 4. Roster

There is one person per line. Columns: `coupon, name, WhatsApp, WhatsApp opt-in`. The header row is optional, and you can paste from Excel or Sheets or upload a CSV.

```
coupon,name,whatsapp,whatsapp_optin
00101,Ayesha Rahman,+8801711000101,yes
00102,Tanvir Hasan,+8801711000102,
00103,Nusrat Jahan,,
```

- **Coupons** keep their leading zeros (`00101` ≠ `101`). In Excel, format that column as **Text**.
- **Names** must be unique.
- **WhatsApp** numbers use international format (`+880…`). This column is optional.
- **Opt-in:** put `yes` only if the person has agreed to receive game messages from you. Players can also switch alerts on or off themselves on their phone after signing in (they only ever see their own number, masked). Opt-in matters only for **automatic** sending (§5.2); manual group sharing doesn't use it.
- **Limits:** 3–100 people (set `MAX_PLAYERS` to change this). Duplicate coupons or names, or badly formatted numbers, reject the whole import and list the line numbers.
- **Login method:** the default is coupon + a random private 6-digit PIN, which is recommended because raffle numbers are often sequential and easy to guess. Choose "coupon only" only if your coupons are secret and random.
- **Registration closes when the game starts.** After that, people who haven't registered can only watch.

## 5. WhatsApp notifications

### 5.1 Manual sharing (default, no setup)
The **📲 WhatsApp notifications** panel collects a ready message for each event:

| Event | When it appears | Content |
|---|---|---|
| 🔔 Round open | When you open a round | Round, lot, players and places, seconds, link, short rules |
| ⏰ Last call | `N` seconds before the deadline (default 20; only for rounds at least `N`+10 s long) | Seconds left, how many have bid (count only), link |
| 📣 Results | When a round resolves | Eliminated names, lowest winning bid, next steps |
| ⚠️ Round void | Quorum failure, host void, or server restart | "Did not count, will be replayed" |
| 👑 Champion | After the final round | Winner |
| ✍️ Instruction | Anything you write in **Send an instruction**, or a preset (Registration is open / How to play / Starting in 2 minutes) | Your text |

For each message:
1. Optionally edit the text.
2. Click **Share in WhatsApp**. WhatsApp opens through the official `wa.me` link with the text filled in.
3. Choose your event group and press **Send**.

Clicking Share marks the item as sent; **Mark sent** does the same if you copied the text by hand. A yellow banner at the top counts unsent messages, so you won't miss one between rounds. If you save your group's invite link, an **Open group** button appears.

Group messages **never contain PINs, individual bids or balances**. A custom message that contains a player's PIN is refused.

### 5.2 Automatic sending (optional: Meta WhatsApp Cloud API)
With this set up, the server itself sends **private one-to-one messages** from your WhatsApp Business number, **only to opted-in players**:
- **Round open:** to players still in, including *their own* gold balance.
- **Last call:** **only to players who have not bid yet**. Nobody else learns who hasn't bid.
- **Results:** each player's *own* outcome and remaining gold.
- **Void and champion:** short announcements.
- **Your instructions:** to an audience you choose (everyone, players still in, registered, or not yet registered, which makes a good registration reminder).

Each trigger can be switched on or off. Every feed item shows how many messages WhatsApp **accepted** and how many **failed**, with the error. Failed numbers are masked.

**What you need (Meta's rules, not this app's):**
1. A Meta Business account and a WhatsApp Business **phone number registered with the Cloud API**. From *Meta → WhatsApp → API Setup* you need the **phone number ID** and an **access token**. Use a long-lived *system-user* token; the temporary test token expires within a day.
2. **Recipient opt-in** for every player who will receive messages (roster column or the in-game toggle).
3. **Four approved message templates.** Meta only allows templates for messages that a business starts. Create these in *WhatsApp Manager → Message templates* (category: Utility; Meta decides the final category), language **English**, with exactly these bodies:

| Template name | Body to submit |
|---|---|
| `bid_round_open` | `Round {{1}} of {{2}} is open: {{3}}. You have {{4}} gold coins and {{5}} seconds to place your bid. Bid here: {{6}} Your bid stays private.` |
| `bid_last_call` | `Reminder: your bid for Round {{1}} is still missing and about {{2}} seconds are left. Bid here: {{3}} A missing bid ranks below a bid of 0.` |
| `bid_round_result` | `Round {{1}} result: you {{2}}. Gold coins left: {{3}}. Lowest winning bid: {{4}}. Watch for the next round.` |
| `bid_announcement` | `Update from the game host: {{1}} Thank you for playing.` |

   If Meta asks for sample values, use for example: `1`, `6`, `Royal Guard Membership`, `100`, `60`, `https://example.com/`. You may use different names or a different language code; enter them in the dashboard.
4. **Internet on the host laptop** for the whole event.
5. **Meta charges per message delivered.** Check your current rates in WhatsApp Manager before the event.

Setup: open the **Automatic WhatsApp sending** section, enter the phone number ID, token and template names, tick **Send automatically**, then **Save**. Use **Send test** with your own number first.

You can also supply credentials as environment variables (`WA_TOKEN`, `WA_PHONE_NUMBER_ID`) instead of typing the token into the dashboard. The token is never shown back in the dashboard (only its last 4 characters), but it is stored in `data/state.json`.

**Limits of automatic sending:**
- "Accepted" means WhatsApp's API accepted the message. Actual delivery and read receipts need a public webhook, which this app doesn't run.
- Players **cannot bid by replying** on WhatsApp. Bids are only taken on the game page, which keeps them validated and private.
- Messages to WhatsApp **groups** are not sent automatically; groups are shared manually (§5.1).

## 6. Remote players (not on the same Wi-Fi)

A local link such as `http://192.168.1.23:8080/` only works on the laptop's own Wi-Fi. For players elsewhere, put a public **HTTPS** address in front of the laptop. The simplest option is a free Cloudflare tunnel:

1. Install `cloudflared` from Cloudflare's downloads page.
2. Start the game (`Start-Party-Arena.bat`). In a second window run:
   `cloudflared tunnel --url http://localhost:8080`
3. Copy the `https://….trycloudflare.com` address it prints into **Event setup → Join URL** and click Save. The QR code, PIN slips and every WhatsApp message now use it.

Things to know:
- **Quick tunnels are meant for testing.** Cloudflare gives no uptime guarantee, and the **address changes every time** you start the tunnel. So start the tunnel *before* sending links or printing slips, and keep both windows open for the whole event. For a stable address, create a named Cloudflare Tunnel on your own domain (free Cloudflare account).
- **The host laptop needs reliable internet for the whole game.** If it drops, every remote player drops; void the round and replay it.
- **ngrok's free plan is not suitable:** its monthly request quota runs out within minutes at 70 players, and it shows a warning page to every visitor.
- **Security:** traffic is encrypted (HTTPS), which fixes the local-HTTP risk. The host dashboard stays usable only on the laptop itself: requests arriving through any tunnel or proxy are refused for host controls, and automated tests check this. Anyone with the link can *reach* the login page, so PINs (6 digits, 5 tries then a 10-minute lock) are what protect identities.

## 7. Recovery (lost phone, cleared browser, locked out)

In **Recovery**, enter the coupon, tick that you verified the person's identity, then click **Issue replacement PIN**. Their old session stops immediately. The new PIN signs them back in as **the same player with the same gold and history**. Send it privately (the button opens a one-to-one WhatsApp chat).

Tell players **not to use private/incognito tabs**: closing one loses the session, and they would need recovery.

## 8. Game rules in detail

- **Lots by round:** Royal Guard Membership → Royal Warhorse → Castle Ownership → Royal Treasury Seat → Royal Council Membership → **The Golden Crown**. Fewer players means fewer rounds, and the final round is always the Crown.
- **Bids:** players type any whole number from 0 to their gold; there are no preset buttons. The page shows the remaining balance live. The phone and the server both reject decimals, negatives, letters and amounts above the player's gold.
- **All-in:** bidding your whole balance before the final round shows a warning ("if you advance you will have no gold coins for the next round") and needs explicit confirmation, which the server also checks.
- **Ranking:** the highest bids fill the places and **pay their own bid**.
  - **0 is a valid bid**; not bidding at all ranks below 0.
  - Ties at the cutoff are decided by **random draw**.
  - If fewer people bid than there are places (but quorum is met), the spare places are drawn at random from those who didn't bid. They pay nothing.
- **What everyone sees:** eliminated names, the **lowest winning bid**, and the champion. Each player also sees their own balance and bid history. **Nobody** sees other players' bids or balances. That includes the host dashboard, which shows only counts.

## 9. Troubleshooting

| Problem | Fix |
|---|---|
| Phones can't open a local link | They must be on the **same Wi-Fi** as the laptop. Allow Node.js on **Private** networks and set the Wi-Fi profile to Private. Guest and corporate Wi-Fi often has *client isolation*: use your own router, or a tunnel (§6). |
| Works on the laptop, not on phones | The wrong network adapter was chosen (VPN, Hyper-V/WSL, VirtualBox). Pick the address on the phones' subnet. |
| Phones switch to mobile data | Wi-Fi without internet makes some phones leave it. Turn off "Switch to mobile data" or "Wi-Fi Assist", give the router internet, or use a tunnel. |
| Tunnel link stopped working | The tunnel window was closed, or it restarted and the address changed. Restart it, save the new Join URL, and share the **Registration is open** preset again. |
| WhatsApp "Share" opens nothing | The laptop needs internet and WhatsApp (desktop app or WhatsApp Web) signed in. |
| Automatic messages fail | Read the error under the feed item: wrong token or phone number ID, template name or language mismatch, template not yet approved, number not on WhatsApp, or not opted in. Use **Send test**. |
| No "last call" message | The round must be at least *last-call seconds + 10* long (for example ≥ 30 s with the default 20). |
| Player locked out or lost access | Use Recovery (§7). |
| "Registration closed" | The game has started. To run it again: Danger zone → **Reset the game** (keeps the roster and registrations). |
| Laptop restarted mid-round | Run the launcher again. Completed rounds, gold, registrations, sessions and opt-ins are restored. The open round is voided (a message is prepared) and should be replayed. |
| Port in use | The server tries ports 8080–8090 automatically. Use the address it prints. |

## 10. Security, privacy and remaining risks

The server validates every request; the phone page is only a convenience.

**Identity and sessions**
- Each roster entry registers once. There are no self-chosen identities and no extra entries.
- Login uses a random private PIN with a constant-time check, and gives the same error for wrong coupons and wrong PINs.
- Rate limits: 5 wrong PINs lock that coupon for 10 minutes, and 100 failures a minute pause all logins for 30 s.
- Session tokens are 256-bit random values and only their hash is stored. Recovery issues a new PIN and revokes the old session.

**Rounds and bids**
- Each round has its own random ID and nonce, and the server sets the deadlines.
- Submissions are atomic and locked once made; a retry of the same request returns the same result. Each bid is written to disk (atomic replace with fsync) *before* the phone is told it was accepted.

**Host dashboard**
- It works only on the laptop itself. The server checks the connection, the `Host` header, and refuses any tunnel or proxy forwarding headers. It also requires a random host key.

**Privacy**
- Public, projector and dashboard responses carry no bids, balances, PINs or tokens; automated tests scan for this.
- Group WhatsApp texts contain no PINs, bids or balances.
- Automatic messages are one-to-one, go only to opted-in players, and carry only that player's own data.
- Each player sees only their own number, masked.

**Browser**
- Strict Content-Security-Policy, no HTML injection, a JSON-only API, and CSV-formula protection in exports.

**Remaining risks**
1. **Stolen or shared PINs:** whoever holds a coupon and PIN before its owner registers can take the identity. Hand PINs out privately. Recovery restores the real owner.
2. **Shared phones, proxies and alliances:** software cannot stop players handing their phone to someone else or coordinating bids.
3. **Local HTTP is unencrypted:** on a shared Wi-Fi, a person capturing traffic could read PINs, tokens or bids. Use a password-protected network used only by attendees. A tunnel gives HTTPS.
4. **Trusted host:** the laptop's `data` folder holds all PINs, bids, phone numbers and the WhatsApp token in plain text. Keep the laptop attended, and delete `data` after the event.
5. **Randomness is not publicly verifiable:** tie-breaks use a cryptographic random generator, but players have to trust the host.
6. **Network dependence:** Wi-Fi capacity, tunnel uptime and the laptop's internet connection are single points of failure. The game state survives restarts.
7. **Login flooding:** someone with the link can spam wrong PINs and trigger the 30-second login pause during registration.
8. **WhatsApp:** manual sharing depends on the host pressing Send. Automatic sending depends on Meta (template approval, account quality, costs), and its delivery isn't confirmed by this app.

## 11. Tests: what was verified

Run **`Run-Tests.bat`** (or `npm test`). It uses Node's built-in test runner, with no installs. An optional browser test: `npm i -D playwright && npx playwright install chromium && node tests/browser-e2e.js`.

**Automated, passing (41 tests, plus a browser end-to-end run and a 70-bot rehearsal):**
- **Game rules**
  - Survivor schedule: exact at 70 players, and correctly shrinking for every size from 3 to 100.
  - Lots and quorum.
  - Every bid case: invalid, over budget, fractional, negative, zero, all-in with and without confirmation, and all-in in the final round.
  - Random tie-breaks (all outcomes occur) and random filling of spare places.
- **Registration and recovery**
  - 70 concurrent registrations; wrong PIN, lockout and the global login pause.
  - Repeat registration, frozen roster, duplicate raffle numbers.
  - Recovery (new PIN, old session and old PIN rejected, same progress).
- **Full 70-player game:** 47/28/14/7/3/1, balances that only ever fall by the player's own bids, no overdrafts, a champion.
- **Concurrency and durability:** 70 simultaneous bids plus 70 simultaneous polls, all on disk before being acknowledged (about 0.2–0.4 s).
- **Round mechanics:** stale or duplicate submissions, idempotent retries, deadlines, quorum voids and replays, host void only for open rounds, restart recovery.
- **Leakage scan:** the player, spectator and host views were checked for forbidden fields.
- **Host security:** host key, `Host` header, **tunnel-forwarded requests refused**, path traversal, security headers, reset confirmations.
- **WhatsApp (manual):**
  - The feed produces round-open, last-call (once), results, void (including after a restart) and champion messages, with exact wording, the join link and correct share links.
  - No PINs, bids or numbers appear in group texts.
  - Custom messages containing a PIN are refused.
  - Player opt-in on and off; refused without a number; own number masked; others' numbers never exposed.
- **WhatsApp (automatic), tested against a local mock of Meta's API, not the real service:**
  - Request URL, version, token header and template payload match Meta's documented format.
  - Messages go **only to opted-in players**; round-open carries the player's own balance; last call goes **only to non-bidders**; results are personal.
  - 5xx errors are retried; permanent errors are recorded with masked numbers.
  - Each trigger can be switched off; the audience filter works for custom messages; the test send works; the token never appears in the dashboard.
- **Real browser (Chromium emulating iPhone 13 and Pixel 7):**
  - Roster import with opt-in; title change.
  - Sign-in with a wrong PIN first; a player switching alerts on.
  - Starting the game from the dashboard, which produced the "Round open" message; editing the text updates the share link; mark-as-sent clears the banner.
  - Preset loading; bids with live validation and the all-in modal.
  - The results message prepared automatically.
  - Reload keeps the session; the projector page works; the QR code **decodes** to the join URL.
  - No console errors or Content-Security-Policy violations.
- **Load:** 70 bot phones played a full game at p50 1–2 ms and p95 ≤ 3 ms, with 0 rejected bids.

**Not verified, so please test before the event:**
- **Meta's real Cloud API.** Template approval, the real token or phone number ID, and actual delivery are untested; only a mock was used. Do a **Send test** to your own number first.
- WhatsApp share links opening on your laptop or phone (needs internet).
- Physical Wi-Fi with 70 real phones; a real Cloudflare tunnel.
- Real iOS Safari and real Android Chrome (emulated only); the Windows `.bat` launchers (built on Linux); printed slip layout; screen-reader audit.

## 12. Reusing it

- **Reset the game** keeps the roster, PINs, registrations and opt-ins (useful after a rehearsal).
- **Reset everything** wipes the roster but keeps your settings (title, link, WhatsApp setup).
- Rehearse at full scale with **`Rehearsal-Bots.bat`** on a *practice* roster. Bots register and bid automatically. Afterwards, do a Reset everything and import the real roster.
- Environment variables: `PORT`, `DATA_DIR`, `MAX_PLAYERS`, `ALLOW_REMOTE_HOST=1` (dashboard from another device, using the printed key, not through tunnels), `WA_TOKEN`, `WA_PHONE_NUMBER_ID`.
- Game constants (lots, survivor ratios, starting gold) are in `lib/engine.js`. Message wording is in `lib/notify.js`. Run the tests after any change.

## File layout

```
Start-Party-Arena.bat   double-click launcher (Windows)
Run-Tests.bat           runs the automated tests
Rehearsal-Bots.bat      simulated players for practice and load checks
server.js               HTTP server, routing, security headers, host/tunnel checks
lib/engine.js           auction rules (schedule, lots, bid parsing, resolution)
lib/app.js              state, registration, rounds, notifications, views
lib/notify.js           WhatsApp message wording, share links, Cloud API sender
lib/roster.js           roster parsing/validation, PIN generation
lib/store.js            durable JSON storage (atomic write + fsync, group commit)
public/                 player page, host dashboard, projector screen, QR encoder
tests/                  unit + HTTP integration tests (incl. mock Cloud API), browser E2E
tools/rehearsal-bots.js simulated players
sample-roster.csv       example roster (fake people)
data/                   created at runtime: state.json, audit.log — contains PINs, numbers, token: keep private
```

---

## Online hosting: deployment log (GitHub + Render)

Goal: host the game online so every player can join from anywhere during the live event.

**Why Render and not Vercel.** Vercel runs short-lived serverless functions: no shared memory between requests, no background timer, and no lasting disk. This game needs one always-on Node process that holds the live state in memory, runs a 250 ms round timer and saves to disk. On Vercel, bids would land on different instances and be lost. Render runs the server unchanged as a single always-on process with a persistent disk. The code lives on GitHub, and Render deploys from it.

### Step 1: Checked the project (2026-12-12)
- Zero-dependency Node 18+ server (`server.js`), players poll `/api/state` every 2 s.
- Baseline: `npm test`: 41/41 passing.

### Step 2: Made the server cloud-ready (2026-12-12)
- `server.js` reads two new environment variables:
  - `HOST_KEY` (16+ characters): a fixed host key, so the host dashboard can be unlocked from any device and the key survives restarts.
  - `PUBLIC_URL`, or Render's automatic `RENDER_EXTERNAL_URL`: used as the default join link (QR code, PIN slips, WhatsApp messages) instead of a LAN address.
- Added `render.yaml` (Render Blueprint): Starter plan, Singapore region, exactly 1 instance, 1 GB disk at `/var/data`, `ALLOW_REMOTE_HOST=1`, generated `HOST_KEY`, **auto-deploy off** (a push during the event will not restart the game).
- Added a test for the new options. `npm test`: 42/42 passing.

### Step 3: Pushed the code to GitHub (2026-12-12)
- Private repository: <https://github.com/kuefgeulew/royal-auction> (branch `main`).
- `data/` (live game state, PINs) is git-ignored and never pushed.
- Added `.gitattributes` so files keep Linux line endings on the server.

### Step 4: Deploy on Render (host does this once)
1. Sign in at <https://dashboard.render.com> with GitHub and allow Render access to the `royal-auction` repository.
2. Click **New → Blueprint**, pick `kuefgeulew/royal-auction`, and click **Apply**. Render reads `render.yaml` and creates the `royal-auction` web service on the **Starter** plan with its disk. A card is needed: the Starter plan costs about $7/month, billed by the hour, so you can delete it after the event.
3. Wait for the deploy to show **Live**. Your link looks like `https://royal-auction-xxxx.onrender.com`.
4. Get the host key: service **Environment** tab → `HOST_KEY` → reveal and copy it. Keep it private.
5. Open `https://<your-link>/host` on any device, paste the host key, and check that **Event setup → Join URL** shows your `onrender.com` link.

### Rules for event day
- **Never click "Deploy" or "Restart" while a game is running.** A restart voids the open round (state itself is saved on the disk). Auto-deploy is off on purpose.
- Keep the service on a paid plan through the event. Free instances sleep after 15 minutes and lose their disk.
- Run a rehearsal the night before (`npm run bots`, below).

### Step 5: Rehearsal bots work against a remote server (2026-12-12)
- `tools/rehearsal-bots.js` now accepts `HOST_KEY`, so it can drive the Render server from any computer.
- Local smoke test in cloud mode (`HOST_KEY`, `ALLOW_REMOTE_HOST=1`, `PUBLIC_URL`, requests marked as forwarded like Render's proxy): roster import OK, 6 bots registered, join link = public URL.
- **Rehearsal on Render (do it the night before, on a practice roster only):**
  1. Dashboard → import a practice roster (for example 70 rows).
  2. On your laptop, in PowerShell:
     `$env:BASE="https://<your-link>"; $env:HOST_KEY="<host key>"; node tools/rehearsal-bots.js --keep 3 --seconds 900`
  3. Join with 2–3 real phones, start the game, and play every round to the champion.
  4. Afterwards: dashboard → **Reset everything**, then import the real roster (new PINs are generated).

### Step 6: Deployed on Render and checked the live site (2026-12-12)
- Live at <https://royal-auction-v20x.onrender.com> (Starter plan, Singapore, 1 instance, disk attached, deploy of commit `9d66ddb`).
  - Player page: `/`
  - Host dashboard: `/host` (unlock with `HOST_KEY` from Render → service → **Environment**)
  - Projector: `/screen`
- Checks: `/`, `/host`, `/screen` and `/style.css` return 200 in under 0.5 s. `/api/state` works, and its join link is already the `onrender.com` address. Host API without the key: refused (403 bootstrap, 401 state), as intended.

### Step 7: Full 70-player rehearsal on the live server (2026-12-12)
- Practice roster of 70 bots imported on <https://royal-auction-v20x.onrender.com>, rounds set to 20 s, and every round driven through the host API from a remote laptop.
- Result: a full game, 70 → 47 → 28 → 14 → 7 → 3 → 1, with a champion crowned. 167 bids accepted, **0 rejected, 0 errors**.
- Speed from Bangladesh to Render Singapore, about 35 requests/s: **p50 ≈ 72 ms, p95 ≈ 90 ms, worst 466 ms**.
- Afterwards: **Reset everything** (roster, players and game wiped), and round length set back to 60 s. The server is clean and ready for the real roster.

### Before the event (checklist)
1. **Rotate the host key.** It was shared in a chat during setup. Render → service → Environment → edit `HOST_KEY` to a new random value of 16+ characters → Save. The service restarts once with the new key. Do this **before** importing the real roster.
2. Open `/host`, enter the new key, import the real roster, and hand out PINs.
3. Put `/screen` on the projector.
4. During the game: no deploys, no restarts, no Environment edits.

### Step 8: Host guide for the event-day host (2026-12-12)
- Added `HOST-GUIDE.md`: a short step-by-step for the person running the event. The host key is not in the file; send it separately.
- WhatsApp is optional: the game runs fully without it.

### Step 9: Host key rotated (2026-12-12)
- New `HOST_KEY` set in Render and redeployed. The old key is now refused (401), the site is up (200), and the state is clean (game idle, empty roster, join link = onrender.com).
- `server.js` now warns in the logs when `HOST_KEY` is shorter than 16 characters (such a key is ignored).

### Step 10: 100-player live simulation at the player cap (2026-12-12)
- 100 bots on the live server, 20 s rounds. Full game: 100 → 67 → 40 → 20 → 10 → 4 → 1, champion crowned.
- 239 bids accepted. 1 bid rejected with `NO_OPEN_ROUND`: it arrived just after the round had closed early. This is expected behaviour, and a real phone just refreshes.
- About 50–65 requests/s, p50 ≈ 72 ms, p95 ≈ 85–110 ms. One single 4.4 s spike happened before the game started; during play the worst was 335 ms.
- Server reset afterwards (game idle, empty roster, 60 s rounds).
- The live cap is `MAX_PLAYERS=100`. For a bigger event, raise it in Render → Environment and redeploy before importing the roster.

### Step 11: Handover for a co-host who uses Claude (2026-12-12)
- Added `CLAUDE.md` (architecture, env vars, safe change and deploy workflow, rollback, live-event rules), so the co-host's Claude Code has full context.
- `HOST-GUIDE.md` now has a "Making code changes with Claude" section: clone, test, push, deploy via the Render deploy hook.
- Access: GitHub collaborator invite, plus a Render deploy hook URL shared privately (no Render password sharing needed).
- GitHub invite sent to `Mortoza-Morshed404` (write access). They accept it at https://github.com/kuefgeulew/royal-auction/invitations.

### Step 12: Open join mode: share the link, everyone joins with coupon + name (2026-12-13)
- New login mode `open`: no roster and no PINs. Players open the link and enter their **coupon number + name** (both required). Coupons and names must be unique. Registration closes at Start.
- Dashboard: **Import roster → Use open join (no roster)**. Recovery works by coupon.
- Rehearsal bots support it: `node tools/rehearsal-bots.js --open 100`.
- New test added: `npm test` 43/43 passing.
- Local bot test: 100 bots joined themselves and played a full game, 100 → 67 → 40 → 20 → 10 → 4 → 1, champion crowned.
- Optional allowed-coupon list for open join (`config.allowedCoupons`): only the listed coupons can join; others get "Coupon number not recognised". `npm test` 44/44.

### Step 13: Open join live and loaded with the real coupons (2026-12-13)
- Deployed commit `f88664f` on Render.
- Live test: 100 bots joined with coupon + name and played a full game (100 → 67 → 40 → 20 → 10 → 4 → 1). **0 rejected bids**, worst response 700 ms. A coupon that isn't on the list was refused (401).
- Afterwards: **Reset everything**, then open join turned on with the **70 real coupon numbers** as the allowed list, 60 s rounds. Bot coupons are now refused.
- The live state is idle with 0 registered. The host only needs to share the link and click Start when everyone has joined.

### Step 14: Simpler dashboards (2026-12-13)
- Host dashboard: Game control, Participants and "Player stuck?" (recovery) are at the top. Everything else (setup, roster, WhatsApp, danger zone) is folded into one closed "⚙️ Setup & advanced" section. A projector link was added to Game control, and the WhatsApp nag banner was toned down.
- Player page: the label is now "Coupon number". Projector screen: the sign-in text follows the login mode ("coupon number and your name" in open join).
- Layout and text only, no game logic changed. `npm test` 44/44. Checked in a browser locally: no console errors.
- Deployed `d871e34`. Live check: new host layout, trimmed player page and mode-aware projector text are served. Settings kept: open join, 70 allowed coupons, 60 s rounds, game idle, 0 registered.
