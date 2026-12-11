# Royal Auction – Host Guide (event day)

**Links**
- Host dashboard: https://royal-auction-v20x.onrender.com/host
- Projector screen: https://royal-auction-v20x.onrender.com/screen
- Players join: https://royal-auction-v20x.onrender.com
- Host key: sent to you separately. Keep it private.

**Before the event (about 30 min early)**
1. Open the host dashboard on your laptop, paste the host key, and click **Unlock**.
2. **Import roster**: paste the list or **Load CSV file…** (columns `coupon,name,whatsapp,whatsapp_optin`), then click **Import roster**.
3. Give each player their PIN privately: **Print PIN slips** (or **Export roster + PINs (CSV)**).
4. Open the projector screen on the big display. It shows the QR code to join.
5. Players scan the QR code or open the link, then sign in with their coupon number and PIN.
6. Check **Participants**: wait until everyone has registered.

**Running the game**
1. Click **Start game & open Round 1**. Registration closes now.
2. Each round lasts 60 s. It ends early if everyone has bid.
3. Read out the results from the screen, then click **Open next round**.
4. Repeat until one champion is left.
5. WhatsApp is optional. Use **Share** to post the prepared message to your group, or ignore it.

**If something goes wrong**
- A player is locked out, lost their phone or cleared their browser: go to **Recovery**, enter their coupon, tick "I have verified this person's identity", and click **Issue replacement PIN**.
- Network trouble during a round: click **Void round (technical failure)**, then replay it.
- If too few players bid, the round is voided automatically. Just open it again.

**Do NOT**
- Click **Reset the game** or **Reset everything** during the event.
- Touch the Render account (no Deploy, Restart or settings changes).

## Making code changes with Claude (optional)
1. Accept the GitHub invite to `kuefgeulew/royal-auction`.
2. Install Node.js LTS and Git. Then:
   `git clone https://github.com/kuefgeulew/royal-auction.git` → `cd royal-auction` → `npm test`
3. Open the folder in Claude Code. It reads `CLAUDE.md` automatically (architecture, workflow, safety rules).
4. Push to `main`, then deploy **only when no round is open**: run `curl -X POST "<deploy hook URL>"` (sent to you privately), or use Render → Manual Deploy.
