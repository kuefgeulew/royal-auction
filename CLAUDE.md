# CLAUDE.md: The Royal Auction

Read this before changing anything. This app runs a **live event**: real people bid on their phones, in real time. A careless deploy cancels the round that is open.

## What it is
A blind-bidding party game for 3–100 players.
- Code: a zero-dependency Node.js (18+) server plus plain HTML/JS pages.
- Hosted on **Render**: one always-on instance with a persistent disk.
- Live site: https://royal-auction-v20x.onrender.com
  - `/`: players
  - `/host`: host dashboard, needs the host key
  - `/screen`: projector
- Repository: https://github.com/kuefgeulew/royal-auction (private), branch `main`.

## Files
| File | Role |
|---|---|
| `server.js` | HTTP server, routes (`/api/...`), static files, security headers, 250 ms tick timer, env vars |
| `lib/app.js` | App core: state, registration/PINs, rounds, resolution, notices, public/player/host views |
| `lib/engine.js` | Pure game rules (survivor schedule, ranking, ties). No I/O, fully unit-tested |
| `lib/store.js` | Atomic JSON persistence to `DATA_DIR/state.json` and `audit.log` |
| `lib/roster.js` | CSV roster parsing, PIN generation |
| `lib/notify.js` | WhatsApp message texts and the optional Meta Cloud API sender |
| `public/` | `index.html`+`app.js` (player), `host.html`+`host.js`, `screen.html`+`screen.js`, `common.js`, `style.css`. Clients poll `/api/state` every 2 s (host every 1.5 s) |
| `tests/` | `node --test` suites; `browser-e2e.js` is optional (needs Playwright) |
| `tools/rehearsal-bots.js` | Simulated players against any server |
| `render.yaml` | Render Blueprint (Starter, Singapore, 1 instance, 1 GB disk at `/var/data`, auto-deploy **off**) |
| `HOST-GUIDE.md` | Plain steps for the event host |

**Architecture rule.** All state lives in one process's memory and is saved to disk after each change. Never scale it beyond 1 instance. Never move it to serverless (Vercel or similar). Never add a second writer.

## Environment variables (Render → service → Environment)
`HOST_KEY` (16+ chars, otherwise ignored, with a warning in the logs), `ALLOW_REMOTE_HOST=1`, `DATA_DIR=/var/data`, `MAX_PLAYERS` (default 100), `PUBLIC_URL` (optional; Render's `RENDER_EXTERNAL_URL` is used automatically), and optionally `WA_TOKEN`, `WA_PHONE_NUMBER_ID`.

**Never commit the host key, WhatsApp tokens or `data/`.**

## Change workflow (follow every time)
1. Make the smallest change that fixes the problem. The engine is tested, so don't refactor it during the event.
2. Run `npm test`. All tests must pass. Add or adjust a test when you change game logic.
3. Optionally test locally: `node server.js` opens http://localhost:8080/host. In another terminal, `npm run bots` adds simulated players.
4. `git commit` and `git push` to `main`. Pushing does **not** deploy (auto-deploy is off).
5. **Deploy only between games, or between rounds when no round is open.** Check that the dashboard says the round is closed, then deploy with one of:
   - Render dashboard → **Manual Deploy** → **Deploy latest commit**, or
   - the deploy hook: `curl -X POST "<RENDER_DEPLOY_HOOK_URL>"`. The URL is secret; the owner shares it privately.
6. The deploy takes about 1–2 minutes, and the site is briefly unreachable (502). Game state is kept on the disk. If a round was open, it is voided and must be replayed.
7. Verify:
   - `curl -s https://royal-auction-v20x.onrender.com/api/state` returns JSON.
   - The dashboard shows "Server OK".

**Rollback:** Render → **Deploys** → previous deploy → **Rollback**. Or `git revert` the commit, push, and deploy.

## Live-event don'ts
- No deploy, restart or Environment edit while a round is open.
- Never call **Reset the game** or **Reset everything** (`/api/host/reset`) unless the host asks.
- Don't run `tools/rehearsal-bots.js` against the live server once the real roster is imported. Bots take over registrations.
- Don't change round resolution or the scoring rules mid-game. Results already resolved must stay as they are.

## Useful commands
```
npm test                                   # 44 tests, ~20 s
node server.js                             # local server on :8080
curl -s https://royal-auction-v20x.onrender.com/api/state
# host API (remote): add header  x-host-key: <HOST_KEY>
```

## Login modes (`config.authMode`)
- `pin`: imported roster, coupon + 6-digit PIN.
- `coupon`: imported roster, coupon only.
- `open`: no roster. Players self-register with coupon + name (both required, each unique). Optional `allowedCoupons` list restricts which coupons may join. Set it with `POST /api/host/config {"authMode":"open"}` or the dashboard button. The mode is locked once anyone registers. Bots: `node tools/rehearsal-bots.js --open 100`.

## Roster rules
- Re-import the **full** list before Start: it replaces the old one. Existing players keep their PINs.
- Players who have already registered can't be dropped.
- After Start the roster is locked.

The deployment history is in README.md → "Online hosting: deployment log".
