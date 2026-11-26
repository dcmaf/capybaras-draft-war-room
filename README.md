# Cousins & Peeps — Real-Time Draft Board War Room PWA

A zero-build, static Progressive Web App (PWA) for the **Cousins and Peeps** 8-team Half-PPR ESPN Fantasy Football league (**Cascavel Capybaras**). Deploys directly to **GitHub Pages** and runs on both desktop and phone without Antigravity running.

## Features
- **Instant Client-Side Strategy Engine (`<50ms`):** Implements our tuned Hero RB (`1.01–1.05`) vs. WR-WR (`1.06–1.08`), RB+WR same-team stack penalty, Bimodal Onesie Rule (Tier-1 TE/QB or punt Rd 10–14 + Rd 8–9 Fallen-Elite QB+WR Stack Exception), selective Rd 13–14 Hoarding Contingency (`>= 12` QBs/TEs drafted), Steep ADP Discount detector (`>= 2` rounds late), Boris Chen Tier Cliff alerts, and a light uniform within-tier Bye-Week tiebreaker (all weeks equally, QB+WR stacks exempt).
- **Rival Survival & Snipe Risk %:** Runs fast 120-iteration Monte Carlo projections using all 7 real league rival personas (including slot-adaptive **Sloppy Mudpies**).
- **Tap-to-Inspect Rationale Drawer:** Plain-English strategy breakdown, 4-source analytics (Boris Chen, FantasyPros ECR, FFC 8-team ADP, RotoBaller usage), scouting blurb, and an optional **Bring-Your-Own-Key (BYOK) "Ask Gemini"** tiebreaker button (key stored strictly in browser `localStorage`).
- **Live ESPN Auto-Sync + Phone Mirroring:** Private Companion Chrome Extension watches your open ESPN Draft Room tab (`<0.5s`) and mirrors live to your phone via zero-setup **PeerJS WebRTC QR Code pairing**.
- **Full Training & Simulation Mode:** 60s / 30s / Untimed draft clock, audio/visual turn chimes, rapid-fire rival pick bursts, Pause/Rewind Turn, **Post-Mock Playbook Scorecard**, and **2026 Real-Season Outcome Grader**.

---

## 1. Run Locally (Testing & Training)

From inside `draft-board-app/`:
```powershell
& "c:\Users\Marc\Documents\Fantasy Football\.venv\Scripts\python.exe" -m http.server 8080
```
Then open `http://localhost:8080` in Chrome.

---

## 2. Deploy to GitHub Pages (60 Seconds)

Because this app uses native ES2022 modules with zero build step, GitHub Pages serves it directly:

1. Create a new public GitHub repository (e.g., `capybaras-draft-war-room`).
2. Copy the contents of `draft-board-app/` (excluding `chrome-extension/` if you prefer to keep the extension local-only) into that repository and push to `main`:
   ```powershell
   git init
   git add index.html manifest.webmanifest css data js README.md
   git commit -m "Deploy Cousins & Peeps Draft War Room PWA"
   git branch -M main
   git remote add origin https://github.com/<YOUR_USERNAME>/capybaras-draft-war-room.git
   git push -u origin main
   ```
3. In GitHub: go to **Settings → Pages → Build and deployment**, choose **Deploy from a branch**, select **`main`** and **`/ (root)`**, and click **Save**.
4. Within ~60 seconds, your live URL is ready at `https://<YOUR_USERNAME>.github.io/capybaras-draft-war-room/` (works on both desktop and phone; add to your phone Home Screen for full-screen PWA mode!).

> **Security Note:** Never commit `ESPN_S2`, `SWID`, or Gemini API keys to the repository. Your optional Gemini API key is entered inside the app's **⚙️ Settings** modal and stored strictly in your browser's `localStorage`.

---

## 3. Load the ESPN Companion Chrome Extension (Live Draft Night)

1. Open Chrome on your draft laptop and navigate to `chrome://extensions`.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `draft-board-app/chrome-extension/` folder.
4. On draft night:
   - Open your **ESPN Fantasy Draft Room** tab (`https://fantasy.espn.com/football/draft...`).
   - Open your **War Room** tab (`https://<YOUR_USERNAME>.github.io/...` or `http://localhost:8080`).
   - Once the draft room loads, the War Room status badge turns green (**ESPN Live Sync**), auto-detects the 8-team draft order, and removes picked players within `<0.5s`.
   - *(Backup: If ESPN changes a DOM class, 1-tap `✕ Taken` / `Draft Me` and `Quick Search + Enter` remain instantly ready at all times.)*

---

## 4. Pair Your Phone Live (QR Code WebRTC Mirror)

1. On your laptop War Room, click **📱 Pair Phone**.
2. Scan the QR code with your phone camera.
3. Your phone opens the same War Room URL with `?pair=...` and connects directly to your laptop over peer-to-peer WebRTC — every pick scraped from ESPN on your laptop instantly mirrors to your phone!

---

## 5. Annual August Refresh (Preparing for 2027)

Before next season's draft, refresh your local `draft_kit.json` with the new season's Boris Chen tiers, FFC 8-team ADP, FantasyPros ECR, RotoBaller usage, and NFL bye weeks by running:
```powershell
& "c:\Users\Marc\Documents\Fantasy Football\.venv\Scripts\python.exe" "c:\Users\Marc\Documents\Fantasy Football\scripts\export_draft_kit.py"
```
Then commit and push the updated `data/draft_kit.json` to GitHub Pages!
