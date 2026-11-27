/**
 * espn_scraper.js - ESPN Fantasy Football Live Draft Room DOM Observer
 * Watches the active ESPN Draft Room for newly completed picks and the 8-team draft order,
 * forwarding deduplicated events to background.js within <500ms.
 */

(() => {
  const seenPicks = new Set();
  let lastSentOrderKey = "";

  function normalize(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  }

  function send(payload) {
    try {
      chrome.runtime.sendMessage(payload, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // Extension context may reload
    }
  }

  function emitPick(playerName, teamName = "") {
    const cleanPlayer = String(playerName || "").trim();
    if (!cleanPlayer || cleanPlayer.length < 3) return;
    const key = normalize(cleanPlayer);
    if (!key || seenPicks.has(key)) return;
    seenPicks.add(key);
    send({
      type: "ESPN_PICK",
      playerName: cleanPlayer,
      teamName: String(teamName || "").trim(),
      timestamp: Date.now(),
    });
  }

  /**
   * Scans ESPN Pick History / Ticker nodes using resilient selector + text-pattern strategies.
   * Collects new rows and emits them in chronological (oldest-first) order so mid-draft opens sync cleanly.
   */
  function scanPicks() {
    const batch = [];
    // Strategy 1: Structured ESPN pick history rows
    const pickRows = document.querySelectorAll(
      '[class*="pick-history"] li, [class*="pickHistory"] li, [class*="picklist"] li, [class*="pick-message"], [data-testid*="pick-row"]'
    );
    for (const row of pickRows) {
      const txt = (row.textContent || "").replace(/\s+/g, " ").trim();
      const rdPkMatch = txt.match(/\b(\d{1,2})\.(\d{2})\b/);
      const pickOrderKey = rdPkMatch ? Number(rdPkMatch[1]) * 100 + Number(rdPkMatch[2]) : null;

      const nameEl = row.querySelector(
        '.playerinfo__playername, [class*="playerName"], [class*="player-name"], a[href*="/player/"]'
      );
      const teamEl = row.querySelector('[class*="teamName"], [class*="team-name"], .team-abbrev');
      if (nameEl && nameEl.textContent) {
        batch.push({ playerName: nameEl.textContent, teamName: teamEl?.textContent || "", pickOrderKey });
        continue;
      }

      // Strategy 2: Text fallback ("TeamName selected Player Name, RB DET" or "1.01 Player Name")
      const selMatch = txt.match(/^(.+?)\s+(?:selected|drafted)\s+([A-Za-z0-9.'\-\s/]+?)(?:,|\s+\(|\s+-|$)/i);
      if (selMatch) {
        batch.push({ playerName: selMatch[2], teamName: selMatch[1], pickOrderKey });
      }
    }

    if (batch.length > 1) {
      const allNumbered = batch.every((b) => b.pickOrderKey !== null);
      if (allNumbered) {
        batch.sort((a, b) => a.pickOrderKey - b.pickOrderKey);
      } else {
        // ESPN pick-history lists render newest-at-top by default
        batch.reverse();
      }
    }
    for (const item of batch) {
      emitPick(item.playerName, item.teamName);
    }

    // Strategy 3: ESPN "Last Pick" banner / toast notification
    const lastPickEl = document.querySelector(
      '[class*="lastPick"] [class*="playerName"], [class*="recent-pick"] .playerinfo__playername'
    );
    if (lastPickEl && lastPickEl.textContent) {
      const parent = lastPickEl.closest('[class*="lastPick"], [class*="recent-pick"]');
      const teamEl = parent?.querySelector('[class*="teamName"], [class*="team-name"]');
      emitPick(lastPickEl.textContent, teamEl?.textContent || "");
    }
  }

  /**
   * Scans the 8-team draft order strip / draft board header once available.
   */
  function scanDraftOrder() {
    const orderNodes = document.querySelectorAll(
      '[class*="pick-order"] [class*="teamName"], [class*="draft-order"] [class*="teamName"], [class*="pickOrder"] [class*="team-name"], [class*="pick-tracker"] [class*="teamName"]'
    );
    if (orderNodes.length < 8) return;

    const uniqueTeams = [];
    const seen = new Set();
    for (const node of orderNodes) {
      const name = (node.textContent || "").trim();
      const k = normalize(name);
      if (name && !seen.has(k)) {
        seen.add(k);
        uniqueTeams.push(name);
        if (uniqueTeams.length === 8) break;
      }
    }

    if (uniqueTeams.length === 8) {
      const orderKey = uniqueTeams.join("|");
      if (orderKey !== lastSentOrderKey) {
        lastSentOrderKey = orderKey;
        send({ type: "ESPN_DRAFT_ORDER", order: uniqueTeams });
      }
    }
  }

  function scanAll() {
    scanDraftOrder();
    scanPicks();
  }

  // Live MutationObserver for instant (<0.5s) pick capture
  let debounceTimer = null;
  const observer = new MutationObserver(() => {
    if (debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      scanAll();
    }, 180);
  });

  observer.observe(document.body, { childList: true, subtree: true });

  // Initial scan + 3s fallback sweep + 5s heartbeat so War Room badge shows green "ESPN Live Sync"
  scanAll();
  setInterval(scanAll, 3000);
  setInterval(() => send({ type: "EXT_HEARTBEAT", ts: Date.now() }), 5000);
  send({ type: "EXT_HEARTBEAT", ts: Date.now() });

  console.info("[Capybara War Room] ESPN Draft Room sync observer active.");
})();
