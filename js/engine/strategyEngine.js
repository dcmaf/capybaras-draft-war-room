/**
 * strategyEngine.js - Instant (<50ms) Client-Side Strategy Engine for Cousins and Peeps
 * Implements our battle-tested New_HeroRB_Bimodal + Opponent-Aware playbook:
 *  - Hero RB (Slots 1.01-1.05) vs WR-WR (Slots 1.06-1.08)
 *  - Avoid RB+WR same-team stacks in Rds 1-7
 *  - Bimodal Onesie Rule (Tier-1 TE Rd 3-5, Tier-1 QB Rd 4-6, else punt Rd 10-14)
 *  - Rd 8-9 Fallen-Elite QB+WR Stack Exception
 *  - Selective Rd 12-14 Hoarding Contingency (>= 12 drafted & no steep RB/WR faller)
 *  - Steep ADP Discount Boost (>= 2 rounds = 16 picks past FFC ADP in Rds 7-14)
 *  - Uniform Light Bye-Week Tiebreaker (all NFL bye weeks equally, Rds 1-8, QB+WR stacks exempt)
 *  - Boris Chen Tier Cliff Detector
 */

import { MY_TEAM_NAME, POS_MAX, RIVAL_PERSONAS } from "./rivalPersonas.js";

export const DEFAULT_MY_STRATEGY = {
  earlyBuild: "adaptive", // "adaptive" | "hero_rb" | "wr_wr" | "bpa"
  wrTargetRd5: 2,
  wrTargetRd7: 3,
  onesieMode: "bimodal", // "bimodal" | "punt" | "aggressive"
  avoidRbWrStack: true,
  qbStackException: true,
  hoardContingency: true,
  earlyQbHoardGuard: true,
  autoFilterLateMandatory: true,
  steepAdpBoost: true,
  tierCliffBoost: true,
  lightByeTiebreaker: true,
  puntKDst: true,
  enableBayesianAdaptation: true,
};

/**
 * Computes snake-draft team slot (1..8) for any 1-based overall pick (1..128).
 */
export function getPickMeta(overall, teamCount = 8) {
  const round = Math.floor((overall - 1) / teamCount) + 1;
  const pickInRound = ((overall - 1) % teamCount) + 1;
  const slot = round % 2 === 1 ? pickInRound : teamCount - pickInRound + 1;
  return { overall, round, pickInRound, slot };
}

/**
 * Detects early QB hoarding signals from per-team QB counts, recent QB velocity,
 * league-wide QB pace, and remaining startable QB supply.
 */
export function detectQbHoarding({
  round,
  teamCount = 8,
  leagueDraftedQbs = 0,
  availableQbs = [],
  myQbCount = 0,
  rostersByTeam = {},
  pickHistory = [],
}) {
  const teamsWithMultipleQbs = [];
  for (const [tn, roster] of Object.entries(rostersByTeam || {})) {
    if (tn === MY_TEAM_NAME) continue;
    const qbCnt = (roster || []).filter((p) => p.position === "QB").length;
    if (qbCnt >= 2) {
      teamsWithMultipleQbs.push({
        teamName: tn,
        shortName: RIVAL_PERSONAS[tn]?.shortName || tn,
        count: qbCnt,
      });
    }
  }

  // Recent QB run velocity (last 1 full round = teamCount picks)
  const recentWindow = (pickHistory || []).slice(-teamCount);
  const recentQbsInLastRound = recentWindow.filter((h) => h.player?.position === "QB").length;

  // Remaining startable QB supply (top ~14 QBs have ADP <= 112 in 8-team format)
  const startableQbsLeft = availableQbs.filter((p) => p.adp <= 112).length;
  const topTierQbsLeft = availableQbs.filter((p) => p.adp <= 90).length;

  let level = "none";
  if (
    leagueDraftedQbs >= 12 ||
    (myQbCount === 0 && teamsWithMultipleQbs.length >= 2 && leagueDraftedQbs >= 9) ||
    (myQbCount === 0 && startableQbsLeft <= 2 && round >= 7) ||
    (myQbCount === 0 && round >= 8 && round <= 11 && leagueDraftedQbs >= 10 && startableQbsLeft <= 4)
  ) {
    level = "critical";
  } else if (
    (teamsWithMultipleQbs.length >= 1 && leagueDraftedQbs >= 7 && round <= 12) ||
    (teamsWithMultipleQbs.length >= 2 && round <= 13) ||
    (round <= 9 && leagueDraftedQbs >= 8) ||
    (round <= 11 && leagueDraftedQbs >= 9) ||
    (myQbCount === 0 && startableQbsLeft <= 4 && round >= 6)
  ) {
    level = "warning";
  } else if (
    (teamsWithMultipleQbs.length >= 1 && round <= 11) ||
    (round >= 4 && round <= 8 && leagueDraftedQbs >= 5) ||
    (recentQbsInLastRound >= 3 && round >= 4)
  ) {
    level = "watch";
  }

  const reasons = [];
  if (leagueDraftedQbs > 0) reasons.push(`${leagueDraftedQbs} QBs drafted`);
  if (teamsWithMultipleQbs.length > 0) {
    const names = teamsWithMultipleQbs.map((t) => `${t.shortName} (${t.count})`).join(", ");
    reasons.push(`Backups taken: ${names}`);
  }
  if (recentQbsInLastRound >= 3) {
    reasons.push(`${recentQbsInLastRound} QBs in last ${teamCount} picks`);
  }
  reasons.push(`${startableQbsLeft} startable QBs left`);

  return {
    level,
    totalQbsDrafted: leagueDraftedQbs,
    teamsWithMultipleQbs,
    recentQbsInLastRound,
    startableQbsLeft,
    topTierQbsLeft,
    summary: reasons.join(" · "),
  };
}

/**
 * Evaluates whether the current round is an optimal window to select each unfilled onesie
 * (TE, QB, and late-round D/ST & K) based on the active draft strategy.
 */
export function computeOnesieWindows({
  round,
  cfg,
  posCounts,
  availQbs,
  availTes,
  topQbIds,
  topTeIds,
  myWrTeams,
  myTeTeams,
  hasSteepSkillFaller,
  qbHoardStatus,
  missingMandatory,
  roundsLeft,
}) {
  const mustFillSet = new Set(missingMandatory.length >= roundsLeft ? missingMandatory : []);

  // --- TE Window ---
  let te;
  if (posCounts.TE >= 1) {
    te = { pos: "TE", status: "filled", label: "TE Filled", detail: "Starting TE rostered.", tone: "muted" };
  } else if (mustFillSet.has("TE")) {
    te = { pos: "TE", status: "urgent", label: "TE Must-Fill Now", detail: `Only ${roundsLeft} round(s) left to fill mandatory TE slot.`, tone: "rose" };
  } else if (cfg.onesieMode === "punt") {
    if (round >= 10) {
      te = {
        pos: "TE",
        status: "optimal",
        label: round >= 12 ? "TE Prime Window (Rd 12–14)" : "TE Optimal Window (Rd 10–14)",
        detail: "Punt strategy target window for late TE1 value.",
        tone: "emerald",
      };
    } else {
      te = { pos: "TE", status: "wait", label: "TE: Wait Rd 10+", detail: "Punt TE strategy active — load RB/WR depth.", tone: "muted" };
    }
  } else if (cfg.onesieMode === "aggressive") {
    const eliteTeAvail = availTes.some((p) => topTeIds.has(p.id) && p.adp <= 52);
    if (round >= 2 && round <= 5 && eliteTeAvail) {
      te = { pos: "TE", status: "optimal", label: "TE Optimal (Aggressive Tier-1)", detail: "Aggressive onesie mode: elite TE1 available in Rd 2–5.", tone: "purple" };
    } else if (round >= 10) {
      te = { pos: "TE", status: "optimal", label: "TE Optimal Window (Rd 10–14)", detail: "Fill starting TE slot now.", tone: "emerald" };
    } else {
      te = { pos: "TE", status: "wait", label: round < 2 ? "TE: Rd 2–5" : "TE: Wait Rd 10+", detail: "Elite TE window closed — wait for Rd 10+ value.", tone: "muted" };
    }
  } else {
    // Bimodal (default)
    const eliteTeAvail = availTes.some((p) => topTeIds.has(p.id) && p.adp <= 48);
    if (round <= 2) {
      te = { pos: "TE", status: "wait", label: "TE: Rd 3–5 or Rd 10+", detail: "Lock in RB/WR anchors in Rds 1–2 first.", tone: "muted" };
    } else if (round >= 3 && round <= 5 && eliteTeAvail) {
      te = { pos: "TE", status: "optimal", label: "TE Optimal (Rd 3–5 Tier-1)", detail: "Bimodal Path A: elite Top-2 TE creates a weekly onesie edge.", tone: "purple" };
    } else if (round >= 3 && round <= 5) {
      te = { pos: "TE", status: "wait", label: "TE: Tier-1 Gone → Rd 10+", detail: "Top-2 TEs are off the board — pivot to Path B (Rd 10–14).", tone: "muted" };
    } else if (round >= 6 && round <= 9) {
      te = { pos: "TE", status: "dead_zone", label: "TE Dead Zone (Wait Rd 10+)", detail: "Skip TE4–8 in Rds 6–9; punt to Rds 10–14.", tone: "muted" };
    } else {
      te = {
        pos: "TE",
        status: "optimal",
        label: round >= 12 ? "TE Prime Window (Rd 12–14)" : "TE Optimal Window (Rd 10–14)",
        detail: "Bimodal Path B: target high-upside late TE1.",
        tone: "emerald",
      };
    }
  }

  // --- QB Window ---
  let qb;
  const stackQbAvail =
    cfg.qbStackException &&
    (round === 8 || round === 9) &&
    !hasSteepSkillFaller &&
    availQbs.some((p) => topQbIds.has(p.id) && p.adp <= 65 && (myWrTeams.has(p.proTeam) || myTeTeams.has(p.proTeam)));

  if (posCounts.QB >= 1) {
    qb = { pos: "QB", status: "filled", label: "QB Filled", detail: "Starting QB rostered.", tone: "muted" };
  } else if (mustFillSet.has("QB")) {
    qb = { pos: "QB", status: "urgent", label: "QB Must-Fill Now", detail: `Only ${roundsLeft} round(s) left to fill mandatory QB slot.`, tone: "rose" };
  } else if (cfg.earlyQbHoardGuard && round >= 7 && qbHoardStatus.level === "critical") {
    qb = { pos: "QB", status: "urgent", label: "QB Hoard Surge — Take QB1 Now", detail: qbHoardStatus.summary, tone: "rose" };
  } else if (cfg.earlyQbHoardGuard && round >= 7 && qbHoardStatus.level === "warning") {
    qb = { pos: "QB", status: "urgent", label: "QB Hoarding — Optimal Early Pivot", detail: qbHoardStatus.summary, tone: "amber" };
  } else if (cfg.onesieMode === "punt") {
    if (stackQbAvail) {
      qb = { pos: "QB", status: "exception", label: "QB Stack Exception (Rd 8–9)", detail: "Fallen Top-5 QB stacks with your core WR/TE.", tone: "purple" };
    } else if (round >= 10) {
      qb = {
        pos: "QB",
        status: "optimal",
        label: round >= 12 ? "QB Prime Window (Rd 12–14)" : "QB Optimal Window (Rd 10–14)",
        detail: "Punt strategy target window for late QB1 value.",
        tone: "emerald",
      };
    } else {
      qb = { pos: "QB", status: "wait", label: "QB: Wait Rd 10+", detail: "Punt QB strategy active — load RB/WR depth.", tone: "muted" };
    }
  } else if (cfg.onesieMode === "aggressive") {
    const eliteQbAvail = availQbs.some((p) => topQbIds.has(p.id) && p.adp <= 52);
    if (round >= 3 && round <= 6 && eliteQbAvail) {
      qb = { pos: "QB", status: "optimal", label: "QB Optimal (Aggressive Tier-1)", detail: "Aggressive onesie mode: elite dual-threat QB1 available.", tone: "purple" };
    } else if (round >= 10) {
      qb = { pos: "QB", status: "optimal", label: "QB Optimal Window (Rd 10–14)", detail: "Fill starting QB slot now.", tone: "emerald" };
    } else {
      qb = { pos: "QB", status: "wait", label: round < 3 ? "QB: Rd 3–6" : "QB: Wait Rd 10+", detail: "Wait for Rd 10+ QB value unless hoarding starts.", tone: "muted" };
    }
  } else {
    // Bimodal (default)
    const eliteQbAvail = availQbs.some((p) => topQbIds.has(p.id) && p.adp <= 42);
    if (round <= 3) {
      qb = { pos: "QB", status: "wait", label: "QB: Rd 4–6 or Rd 10+", detail: "Skip Rd 1–3 QB reaches; harvest falling RB/WR anchors.", tone: "muted" };
    } else if (round >= 4 && round <= 6 && eliteQbAvail && posCounts.TE === 0) {
      qb = { pos: "QB", status: "optimal", label: "QB Optimal (Rd 4–6 Tier-1)", detail: "Bimodal Path A: Konami-Code QB1 window (no early TE spent).", tone: "purple" };
    } else if (round >= 4 && round <= 5) {
      qb = {
        pos: "QB",
        status: "wait",
        label: posCounts.TE > 0 ? "QB: Punt Rd 10+ (TE Taken)" : "QB: Tier-1 Gone → Rd 10+",
        detail: posCounts.TE > 0 ? "Already took early TE — punt QB to Rds 10–14." : "Top dual-threat QB gone — punt QB to Rds 10–14.",
        tone: "muted",
      };
    } else if (round === 6 || round === 7) {
      qb = { pos: "QB", status: "dead_zone", label: "QB Dead Zone (Wait Rd 10+)", detail: "Avoid mid-tier QBs in Rds 6–7 unless hoarding starts.", tone: "muted" };
    } else if (round === 8 || round === 9) {
      if (stackQbAvail) {
        qb = { pos: "QB", status: "exception", label: "QB Stack Exception (Rd 8–9)", detail: "Fallen Top-5 QB stacks with your core WR/TE.", tone: "purple" };
      } else {
        qb = { pos: "QB", status: "dead_zone", label: "QB Dead Zone (Wait Rd 10+)", detail: "Punt QB to Rds 10–14 unless fallen Top-5 stack or hoarding.", tone: "muted" };
      }
    } else {
      qb = {
        pos: "QB",
        status: "optimal",
        label: round >= 12 ? "QB Prime Window (Rd 12–14)" : "QB Optimal Window (Rd 10–14)",
        detail: "Bimodal Path B: target high-upside late QB1.",
        tone: "emerald",
      };
    }
  }

  // --- D/ST & K Late-Round Windows ---
  let dst = null;
  if (posCounts["D/ST"] === 0 && (round >= 15 || mustFillSet.has("D/ST"))) {
    dst = {
      pos: "D/ST",
      status: mustFillSet.has("D/ST") && round === 16 ? "urgent" : "optimal",
      label: round === 15 ? "D/ST Target Round (Rd 15)" : "D/ST Must-Fill Now",
      detail: "Playbook target: take streaming D/ST in Round 15.",
      tone: round === 16 ? "rose" : "blue",
    };
  }

  let k = null;
  if (posCounts.K === 0 && (round >= 16 || mustFillSet.has("K"))) {
    k = {
      pos: "K",
      status: round === 16 ? "urgent" : "optimal",
      label: round === 16 ? "K Target Round (Rd 16)" : "K Must-Fill Soon",
      detail: "Playbook target: draft 50+ yd dome/high-scoring Kicker last.",
      tone: round === 16 ? "blue" : "amber",
    };
  }

  const activeStatuses = new Set(["optimal", "urgent", "exception"]);
  const optimalPositions = [te, qb, dst, k]
    .filter((w) => w && activeStatuses.has(w.status))
    .map((w) => w.pos);

  return { te, qb, dst, k, optimalPositions };
}

/**
 * Ranks all available players for the user's current pick and builds itemized rationale drivers + chips.
 */
export function rankBoard({
  availablePlayers,
  myRoster,
  allDraftedPlayers,
  rostersByTeam = {},
  pickHistory = [],
  overallPick,
  mySlot,
  teamCount = 8,
  strategyConfig = DEFAULT_MY_STRATEGY,
}) {
  const cfg = { ...DEFAULT_MY_STRATEGY, ...(strategyConfig || {}) };
  const { round } = getPickMeta(overallPick, teamCount);

  const posCounts = { QB: 0, RB: 0, WR: 0, TE: 0, "D/ST": 0, K: 0 };
  const myWrTeams = new Set();
  const myRbTeams = new Set();
  const myTeTeams = new Set();
  const byeCounts = {};
  const skillByeCounts = {};
  let myQbBye = null;
  let myTeBye = null;

  for (const p of myRoster) {
    posCounts[p.position] = (posCounts[p.position] || 0) + 1;
    if (p.position === "WR") myWrTeams.add(p.proTeam);
    if (p.position === "RB") myRbTeams.add(p.proTeam);
    if (p.position === "TE") {
      myTeTeams.add(p.proTeam);
      myTeBye = p.byeWeek;
    }
    if (p.position === "QB") myQbBye = p.byeWeek;
    if (p.byeWeek) {
      byeCounts[p.byeWeek] = (byeCounts[p.byeWeek] || 0) + 1;
      if (p.position === "RB" || p.position === "WR" || p.position === "TE") {
        skillByeCounts[p.byeWeek] = (skillByeCounts[p.byeWeek] || 0) + 1;
      }
    }
  }

  // League-wide hoarding counters
  const leagueDraftedPos = { QB: 0, TE: 0, RB: 0, WR: 0, "D/ST": 0, K: 0 };
  for (const p of allDraftedPlayers) {
    leagueDraftedPos[p.position] = (leagueDraftedPos[p.position] || 0) + 1;
  }

  // Boris Chen tier remaining counts (for Tier Cliff Detection!)
  const tierRemaining = new Map();
  for (const p of availablePlayers) {
    if (p.bcTier != null) {
      const k = `${p.position}:${p.bcTier}`;
      tierRemaining.set(k, (tierRemaining.get(k) || 0) + 1);
    }
  }

  // Top remaining QBs and TEs by pre-draft ADP
  const availQbs = availablePlayers.filter((p) => p.position === "QB").sort((a, b) => a.adp - b.adp);
  const availTes = availablePlayers.filter((p) => p.position === "TE").sort((a, b) => a.adp - b.adp);
  const topQbIds = new Set(availQbs.slice(0, 2).map((p) => p.id));
  const top3QbIds = new Set(availQbs.slice(0, 3).map((p) => p.id));
  const topTeIds = new Set(availTes.slice(0, 2).map((p) => p.id));

  // Check if any steep RB/WR ADP faller (>= 2 rds = 16 picks) exists on the board right now
  const hasSteepSkillFaller = availablePlayers.some(
    (p) => (p.position === "RB" || p.position === "WR") && overallPick - p.adp >= 16
  );

  // Mandatory single-starter slots still unfilled
  const missingMandatory = ["QB", "TE", "D/ST", "K"].filter((pos) => posCounts[pos] === 0);
  const roundsLeft = 17 - round; // inclusive

  // Late-round auto-filter positions (e.g. Rd 15/16 missing D/ST or K, or any forced starter fill)
  let mandatoryFilterPositions = [];
  if (cfg.autoFilterLateMandatory) {
    if (missingMandatory.length > 0 && missingMandatory.length >= roundsLeft) {
      mandatoryFilterPositions = [...missingMandatory];
    } else if (cfg.puntKDst && round === 15 && posCounts["D/ST"] === 0) {
      mandatoryFilterPositions = ["D/ST"];
    } else if (cfg.puntKDst && round === 16 && posCounts["K"] === 0) {
      mandatoryFilterPositions = ["K"];
    }
  }

  // Early QB Hoarding Detection
  const qbHoardStatus = detectQbHoarding({
    round,
    teamCount,
    leagueDraftedQbs: leagueDraftedPos["QB"],
    availableQbs: availQbs,
    myQbCount: posCounts["QB"],
    rostersByTeam,
    pickHistory,
  });

  // Optimal Onesie Round Windows
  const onesieWindows = computeOnesieWindows({
    round,
    cfg,
    posCounts,
    availQbs,
    availTes,
    topQbIds,
    topTeIds,
    myWrTeams,
    myTeTeams,
    hasSteepSkillFaller,
    qbHoardStatus,
    missingMandatory,
    roundsLeft,
  });

  const ranked = [];

  for (const p of availablePlayers) {
    const pos = p.position;
    if (posCounts[pos] >= (POS_MAX[pos] || 8)) continue;

    let score = p.adp; // Lower score = higher priority
    const drivers = [];
    const chips = [];

    // Mandatory final-round fills
    if (cfg.puntKDst && round === 15 && pos === "D/ST" && posCounts["D/ST"] === 0) {
      score -= 140;
      drivers.push({ label: "Round 15 D/ST Target", delta: -140, tone: "positive", text: "Playbook rule: draft your D/ST in Round 15 after loading skill upside." });
      chips.push({ text: "Rd 15 D/ST", tone: "blue" });
    } else if (cfg.puntKDst && round === 16 && pos === "K" && posCounts["K"] === 0) {
      score -= 140;
      drivers.push({ label: "Round 16 Kicker Target", delta: -140, tone: "positive", text: "Playbook rule: always draft Kicker last (Round 16), targeting 50+ yd dome/high-scoring legs." });
      chips.push({ text: "Rd 16 K", tone: "blue" });
    } else if (missingMandatory.length >= roundsLeft && missingMandatory.includes(pos)) {
      score -= 120;
      drivers.push({ label: `Must-Fill ${pos}`, delta: -120, tone: "positive", text: `Mandatory starting ${pos} slot must be filled before draft ends.` });
      chips.push({ text: `Fill ${pos}`, tone: "amber" });
    }

    // Hard suppress K/D/ST before Rd 15
    if (cfg.puntKDst && (pos === "K" || pos === "D/ST") && round < 15) {
      score += 120;
      drivers.push({ label: "Punt K/D/ST Until Rd 15–16", delta: +120, tone: "negative", text: "Never burn skill-player capital on K/D/ST before Round 15." });
    }

    // Hero RB (1.01-1.05) vs WR-WR (1.06-1.08) vs Configured Early Build
    const useHeroRb = cfg.earlyBuild === "hero_rb" || (cfg.earlyBuild === "adaptive" && mySlot <= 5);
    const useWrWr = cfg.earlyBuild === "wr_wr" || (cfg.earlyBuild === "adaptive" && mySlot >= 6);

    if (round === 1 && cfg.earlyBuild !== "bpa") {
      if (useHeroRb && pos === "RB") {
        score -= 4.0;
        drivers.push({ label: "Hero RB Anchor", delta: -4.0, tone: "positive", text: `From slot 1.0${mySlot} in Half-PPR, anchoring Round 1 with an elite workhorse RB1 maximizes weekly ceiling.` });
        chips.push({ text: "Hero RB1", tone: "emerald" });
      } else if (useWrWr && pos === "WR") {
        score -= 4.0;
        drivers.push({ label: "WR-WR Wheel Build", delta: -4.0, tone: "positive", text: `From slot 1.0${mySlot}, locking in elite alpha WR1s early is our target structure.` });
        chips.push({ text: "WR1 Anchor", tone: "emerald" });
      }
    } else if (round >= 2 && round <= 5 && cfg.earlyBuild !== "bpa") {
      if (pos === "WR" && posCounts["WR"] < Math.max(1, cfg.wrTargetRd5 + 1)) {
        score -= 4.5;
        drivers.push({ label: `WR Core Quota (Exit Rd 5 w/ ${cfg.wrTargetRd5}+ WRs)`, delta: -4.5, tone: "positive", text: `Currently at ${posCounts["WR"]} WR; elite WR1/WR2s rarely hit the 8-team waiver wire.` });
      }
      if (useHeroRb && pos === "RB" && posCounts["RB"] >= 1 && round <= 4) {
        score += 4.0;
        drivers.push({ label: "Hero RB Mid-Round Discipline", delta: +4.0, tone: "caution", text: "Already have 1 RB anchor — prefer hammering WRs or a Tier-1 onesie in Rds 2–4 to dodge the RB dead zone." });
      }
    } else if ((round === 6 || round === 7) && cfg.earlyBuild !== "bpa" && pos === "WR" && posCounts["WR"] < Math.max(2, cfg.wrTargetRd7 + 1)) {
      score -= 3.5;
      drivers.push({ label: `Rd 7 WR Target (${cfg.wrTargetRd7}+ Starting WRs)`, delta: -3.5, tone: "positive", text: `Building to ${cfg.wrTargetRd7}+ starting-caliber WRs before loading late RB stashes.` });
    }

    // Avoid RB+WR same-team stack in Rds 1-7
    if (cfg.avoidRbWrStack && round <= 7) {
      if ((pos === "WR" && myRbTeams.has(p.proTeam)) || (pos === "RB" && myWrTeams.has(p.proTeam))) {
        score += 8.0;
        drivers.push({ label: `Same-Team RB+WR Stack (${p.proTeam})`, delta: +8.0, tone: "negative", text: `Penalized: pairing ${p.proTeam} RB+WR caps weekly TD ceiling and adds correlated bad-game risk.` });
        chips.push({ text: "RB+WR Stack", tone: "rose" });
      }
    }

    // Onesie Rule — TE
    if (pos === "TE") {
      if (posCounts["TE"] >= 1) {
        const hoardTrigger = cfg.hoardContingency && round >= 13 && round <= 14 && leagueDraftedPos["TE"] >= 12 && !hasSteepSkillFaller && p.byeWeek !== myTeBye && p.adp <= 125;
        if (hoardTrigger) {
          score -= 5.0;
          drivers.push({ label: "Rd 13–14 TE Hoarding Contingency", delta: -5.0, tone: "positive", text: `${leagueDraftedPos["TE"]} TEs already drafted — snagging a non-overlapping Top-10 TE2 before wire dries up.` });
          chips.push({ text: "Hoard Shield", tone: "amber" });
        } else {
          score += 75;
          drivers.push({ label: "1-TE Draft Cap", delta: +75, tone: "negative", text: "Already rostered TE1 — keep late picks on RB/WR upside unless >=12 TEs are drafted." });
        }
      } else if (cfg.onesieMode === "punt") {
        if (round <= 9) {
          score += 28;
          drivers.push({ label: "Punt TE Strategy (Wait Rd 10+)", delta: +28, tone: "negative", text: "Configured to punt TE until Rounds 10–14 and load RB/WR depth." });
        } else {
          const boost = round >= 12 ? -18.0 : -6.0;
          score += boost;
          drivers.push({ label: "Late TE Target Window", delta: boost, tone: "positive", text: "Target window for high-upside late TE1." });
        }
      } else if (cfg.onesieMode === "aggressive") {
        if (round >= 2 && round <= 5 && topTeIds.has(p.id) && p.adp <= 52) {
          score -= 6.5;
          drivers.push({ label: "Aggressive Tier-1 TE Target", delta: -6.5, tone: "positive", text: "Configured to prioritize an elite weekly onesie advantage at TE early." });
          chips.push({ text: "Tier-1 Onesie", tone: "purple" });
        } else if (round >= 10) {
          score -= 14.0;
          drivers.push({ label: "Fill Starting TE", delta: -14.0, tone: "positive", text: "Filling starting TE slot." });
        }
      } else if (round <= 2) {
        score += 30;
        drivers.push({ label: "Too Early for TE (Rds 1–2)", delta: +30, tone: "negative", text: "Lock in RB/WR anchors in Rounds 1–2 before attacking Tier-1 TE in Rounds 3–5." });
      } else if (round >= 3 && round <= 5 && topTeIds.has(p.id) && p.adp <= 48) {
        score -= 3.5;
        drivers.push({ label: "Bimodal Path A: Tier-1 TE Window", delta: -3.5, tone: "positive", text: "Elite Top-2 TE creates a +5 to +7 PPG weekly onesie edge in an 8-team format." });
        chips.push({ text: "Tier-1 Onesie", tone: "purple" });
      } else if (round >= 6 && round <= 9) {
        score += 22;
        drivers.push({ label: "TE Dead Zone (Rds 6–9)", delta: +22, tone: "negative", text: "Bimodal Onesie Rule: skip TE4–8 in middle rounds; punt to Rounds 10–14." });
      } else if (round >= 10) {
        const boost = round >= 12 ? -18.0 : -6.0;
        score += boost;
        drivers.push({ label: "Bimodal Path B: Late TE Value", delta: boost, tone: "positive", text: "Target window for high-upside late TE1 after securing RB/WR depth." });
      }
    }

    // Onesie Rule — QB + Rd 8-9 Fallen-Elite Stack Exception + Early QB Hoarding Guard
    if (pos === "QB") {
      const earlyHoardActive =
        cfg.earlyQbHoardGuard &&
        posCounts["QB"] === 0 &&
        round >= 7 &&
        (qbHoardStatus.level === "warning" || qbHoardStatus.level === "critical");

      if (posCounts["QB"] >= 1) {
        const hoardTrigger = cfg.hoardContingency && round >= 13 && round <= 14 && leagueDraftedPos["QB"] >= 12 && !hasSteepSkillFaller && p.byeWeek !== myQbBye && p.adp <= 115;
        if (hoardTrigger) {
          score -= 5.0;
          drivers.push({ label: "Rd 13–14 QB Hoarding Contingency", delta: -5.0, tone: "positive", text: `${leagueDraftedPos["QB"]} QBs already drafted — securing non-overlapping QB2 before wire empties.` });
          chips.push({ text: "Hoard Shield", tone: "amber" });
        } else {
          score += 75;
          drivers.push({ label: "1-QB Draft Cap", delta: +75, tone: "negative", text: "Already rostered QB1 — save late rounds for RB/WR lottery tickets against Mudpies." });
        }
      } else if (earlyHoardActive && top3QbIds.has(p.id)) {
        const isCrit = qbHoardStatus.level === "critical";
        const boost = isCrit
          ? round >= 10
            ? -22.0
            : -12.0
          : round >= 10
          ? -14.0
          : round >= 8
          ? -6.0
          : -2.0;
        score += boost;
        drivers.push({
          label: isCrit ? "QB Hoarding Surge — Take QB1 Now" : "Early QB Hoarding Detected",
          delta: boost,
          tone: "positive",
          text: `${qbHoardStatus.summary}. Moving QB1 ahead of schedule before startable QBs dry up.`,
        });
        chips.push({ text: isCrit ? "Draft QB1 Now!" : "QB Hoard Alert", tone: isCrit ? "rose" : "amber" });
      } else if (cfg.onesieMode === "punt") {
        if (round <= 9) {
          const stacksCore = myWrTeams.has(p.proTeam) || myTeTeams.has(p.proTeam);
          if (cfg.qbStackException && (round === 8 || round === 9) && topQbIds.has(p.id) && stacksCore && p.adp <= 65 && !hasSteepSkillFaller) {
            score -= 4.5;
            drivers.push({ label: `Rd 8–9 Fallen-Elite QB+WR Stack (${p.proTeam})`, delta: -4.5, tone: "positive", text: `Exception triggered: fallen Top-5 QB stacking with your ${p.proTeam} pass-catcher.` });
            chips.push({ text: `Stack ${p.proTeam}`, tone: "purple" });
          } else {
            score += 30;
            drivers.push({ label: "Punt QB Strategy (Wait Rd 10+)", delta: +30, tone: "negative", text: "Configured to punt QB until Rounds 10–14." });
          }
        } else {
          const boost = round >= 12 ? -18.0 : -5.0;
          score += boost;
          drivers.push({ label: "Late QB Target Window", delta: boost, tone: "positive", text: "10+ startable QBs survive into Rounds 10–14 in an 8-team room." });
        }
      } else if (cfg.onesieMode === "aggressive") {
        if (round >= 3 && round <= 6 && topQbIds.has(p.id) && p.adp <= 52) {
          score -= 6.5;
          drivers.push({ label: "Aggressive Tier-1 QB Target", delta: -6.5, tone: "positive", text: "Configured to secure a premier dual-threat QB1 early." });
          chips.push({ text: "Tier-1 Onesie", tone: "purple" });
        } else if (round >= 10) {
          score -= 14.0;
          drivers.push({ label: "Fill Starting QB", delta: -14.0, tone: "positive", text: "Filling starting QB slot." });
        }
      } else if (round <= 3) {
        score += 35;
        drivers.push({ label: "Skip Early QB Run (Rds 1–3)", delta: +35, tone: "negative", text: "Let rivals reach in Rd 3 while we scoop falling Round-2-grade RB/WR talent." });
      } else if (round >= 4 && round <= 6 && topQbIds.has(p.id) && p.adp <= 42 && posCounts["TE"] === 0) {
        score -= 3.5;
        drivers.push({ label: "Bimodal Path A: Tier-1 Dual-Threat QB", delta: -3.5, tone: "positive", text: "Elite Konami-Code QB1 window (since we haven't spent on Tier-1 TE)." });
        chips.push({ text: "Tier-1 Onesie", tone: "purple" });
      } else if (round === 6 || round === 7) {
        score += 25;
        drivers.push({ label: "QB Dead Zone (Rds 6–7)", delta: +25, tone: "negative", text: "Avoid mid-tier QBs while starting WR/RB/FLEX depth is still on the board." });
      } else if (round === 8 || round === 9) {
        const stacksCore = myWrTeams.has(p.proTeam) || myTeTeams.has(p.proTeam);
        if (cfg.qbStackException && topQbIds.has(p.id) && stacksCore && p.adp <= 65 && !hasSteepSkillFaller) {
          score -= 4.5;
          drivers.push({ label: `Rd 8–9 Fallen-Elite QB+WR Stack (${p.proTeam})`, delta: -4.5, tone: "positive", text: `Exception triggered: fallen Top-5 QB stacking with your ${p.proTeam} pass-catcher for correlated ceiling.` });
          chips.push({ text: `Stack ${p.proTeam}`, tone: "purple" });
        } else {
          score += 22;
          drivers.push({ label: "QB Dead Zone (Rds 8–9)", delta: +22, tone: "negative", text: "Punt QB to Rounds 10–14 unless a fallen Top-5 QB stacks with a core WR/TE." });
        }
      } else if (round >= 10) {
        const boost = round >= 12 ? -18.0 : -5.0;
        score += boost;
        drivers.push({ label: "Bimodal Path B: Late QB Value", delta: boost, tone: "positive", text: "10+ startable QBs survive into Rounds 10–14 in an 8-team room." });
      }
    }

    // Steep ADP Discount (>= 2 rounds = 16 picks past FFC ADP in Rds 7-14)
    const adpDiff = overallPick - p.adp;
    if (cfg.steepAdpBoost && round >= 7 && round <= 14 && (pos === "RB" || pos === "WR") && adpDiff >= 16) {
      const roundsLate = (adpDiff / teamCount).toFixed(1);
      score -= 7.0;
      drivers.push({ label: `Steep ADP Discount (+${roundsLate} Rds Late)`, delta: -7.0, tone: "positive", text: `Falling ${Math.round(adpDiff)} picks past FFC 8-team ADP (${p.adpFormatted}) — classic Sloppy Mudpies exploit.` });
      chips.push({ text: `ADP +${roundsLate}R`, tone: "emerald" });
    } else if (adpDiff >= 8 && (pos === "RB" || pos === "WR")) {
      chips.push({ text: `Value +${(adpDiff / teamCount).toFixed(1)}R`, tone: "teal" });
    }

    // Rounds 10-14 Upside RB Portfolio
    if (round >= 10 && round <= 14 && pos === "RB" && posCounts["RB"] < 5) {
      score -= 4.0;
      drivers.push({ label: "Late-Round RB Upside Portfolio", delta: -4.0, tone: "positive", text: "Loading contingent RB handcuffs / ambiguous backfields in Rds 10–14." });
    }

    // Boris Chen Tier Cliff Detection (only when 1-2 players left in Tier 1-5)
    if (cfg.tierCliffBoost && p.bcTier != null && p.bcTier <= 5 && (pos === "RB" || pos === "WR" || pos === "TE")) {
      const remInTier = tierRemaining.get(`${pos}:${p.bcTier}`) || 0;
      if (remInTier <= 2 && p.adp <= overallPick + 14) {
        score -= 2.5;
        drivers.push({ label: `Boris Chen Tier ${p.bcTier} Cliff`, delta: -2.5, tone: "positive", text: `Only ${remInTier} player${remInTier === 1 ? "" : "s"} left in Boris Chen Tier ${p.bcTier} at ${pos}.` });
        chips.push({ text: `Tier ${p.bcTier} Cliff!`, tone: "amber" });
      }
    }

    // Uniform Light Bye-Week Tiebreaker (All NFL bye weeks equally, Rds 1-8; never penalizes QB+WR/TE stacks)
    if (cfg.lightByeTiebreaker && p.byeWeek && round <= 8) {
      const isQbPassStack =
        (pos === "QB" && (myWrTeams.has(p.proTeam) || myTeTeams.has(p.proTeam))) ||
        ((pos === "WR" || pos === "TE") && myRoster.some((r) => r.position === "QB" && r.proTeam === p.proTeam));
      const sameSkillBye = skillByeCounts[p.byeWeek] || 0;
      if (!isQbPassStack && (pos === "RB" || pos === "WR" || pos === "TE") && sameSkillBye >= 2) {
        score += 2.0;
        drivers.push({
          label: `Light Bye Tiebreaker (Week ${p.byeWeek})`,
          delta: +2.0,
          tone: "caution",
          text: `Minor within-tier nudge only: you already have ${sameSkillBye} core skill starters on Week ${p.byeWeek} bye. Still draft BPA if a tier ahead.`,
        });
        chips.push({ text: `W${p.byeWeek} Bye (${sameSkillBye + 1}x)`, tone: "amber" });
      }
    }

    if (drivers.length === 0) {
      drivers.push({ label: "Consensus ADP Value", delta: 0, tone: "neutral", text: `Ranked cleanly by consensus FFC 8-team ADP (${p.adpFormatted}) with no positional conflicts.` });
    }

    ranked.push({
      player: p,
      score,
      adpDiff,
      drivers,
      chips,
    });
  }

  ranked.sort((a, b) => a.score - b.score || a.player.adp - b.player.adp);

  return {
    round,
    overallPick,
    posCounts,
    byeCounts,
    skillByeCounts,
    leagueDraftedPos,
    missingMandatory,
    roundsLeft,
    mandatoryFilterPositions,
    qbHoardStatus,
    onesieWindows,
    ranked,
  };
}
