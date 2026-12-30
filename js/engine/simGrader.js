/**
 * simGrader.js - Post-Mock Strategy Scorecard + Real 2026 Outcome Grader
 * Grades adherence to draft_strategy.md AND simulates Weeks 1-11 Half-PPR actuals
 * for your mock roster vs. all 7 AI rival rosters.
 */

import { MY_TEAM_NAME } from "./rivalPersonas.js";
import { DEFAULT_MY_STRATEGY } from "./strategyEngine.js";

/**
 * Evaluates a completed 16-round mock draft against our active playbook checklist.
 */
export function gradeMockDraft(
  myRoster,
  pickHistory,
  mySlot,
  rostersByTeam,
  hasActuals2026 = true,
  strategyConfig = DEFAULT_MY_STRATEGY
) {
  const cfg = { ...DEFAULT_MY_STRATEGY, ...(strategyConfig || {}) };
  const myPicks = pickHistory.filter((h) => h.teamName === MY_TEAM_NAME);
  const checks = [];
  let score = 100;

  // 1. WR Core Milestones (configured wrTargetRd5 & wrTargetRd7, skipped only if Pure BPA)
  const wrByRd5 = myPicks.filter((h) => h.round <= 5 && h.player.position === "WR").length;
  const wrByRd7 = myPicks.filter((h) => h.round <= 7 && h.player.position === "WR").length;
  const reqWr5 = cfg.earlyBuild === "bpa" ? 1 : cfg.wrTargetRd5;
  const reqWr7 = cfg.earlyBuild === "bpa" ? 2 : cfg.wrTargetRd7;
  const passWr = wrByRd5 >= reqWr5 && wrByRd7 >= reqWr7;
  if (!passWr) score -= 12;
  checks.push({
    name: `WR Anchor Quotas (Rd 5 ≥ ${reqWr5}, Rd 7 ≥ ${reqWr7})`,
    pass: passWr,
    detail: `Exited Rd 5 with ${wrByRd5} WR(s) and Rd 7 with ${wrByRd7} WR(s).`,
  });

  // 2. Configured Early Build (Adaptive Hero RB 1.01-1.05 / WR-WR 1.06-1.08, or explicit Hero RB / WR-WR / BPA)
  const rd1Pos = myPicks[0]?.player.position;
  const rd2Pos = myPicks[1]?.player.position;
  let idealEarly = true;
  if (cfg.earlyBuild === "hero_rb") {
    idealEarly = rd1Pos === "RB";
  } else if (cfg.earlyBuild === "wr_wr") {
    idealEarly = rd1Pos === "WR" && (rd2Pos === "WR" || rd2Pos === "RB");
  } else if (cfg.earlyBuild === "bpa") {
    idealEarly = (rd1Pos === "RB" || rd1Pos === "WR") && (rd2Pos === "RB" || rd2Pos === "WR");
  } else {
    idealEarly =
      (mySlot <= 5 && (rd1Pos === "RB" || rd1Pos === "WR")) ||
      (mySlot >= 6 && (rd1Pos === "WR" || rd1Pos === "RB") && (rd2Pos === "WR" || rd2Pos === "RB"));
  }
  if (!idealEarly) score -= 8;
  checks.push({
    name: mySlot <= 5 ? `Early/Mid Anchor (Slot 1.0${mySlot})` : `Late Wheel Build (Slot 1.0${mySlot})`,
    pass: idealEarly,
    detail: `Opened ${rd1Pos || "?"} → ${rd2Pos || "?"} in Rounds 1–2.`,
  });

  // 3. K & D/ST Punted to Rounds 15-16 (when puntKDst is active)
  const earlyStream = cfg.puntKDst
    ? myPicks.filter((h) => (h.player.position === "K" || h.player.position === "D/ST") && h.round < 15)
    : [];
  const passStream = earlyStream.length === 0;
  if (!passStream) score -= 12;
  checks.push({
    name: "Punt D/ST & K to Rounds 15–16",
    pass: passStream,
    detail: passStream ? "Cleanly waited until Rounds 15–16." : `Drafted ${earlyStream.map((x) => `${x.player.name} (Rd ${x.round})`).join(", ")} early.`,
  });

  // 4. Bimodal Onesie Discipline (No QB/TE dead-zone reaches in Rd 6-9 unless Rd 7-9 fallen-elite QB or active QB hoarding pivot)
  const deadZoneOnesie = myPicks.filter((h) => {
    if (h.round < 6 || h.round > 9) return false;
    if (h.player.position === "TE") return true;
    if (h.player.position === "QB") {
      if (cfg.onesieMode === "aggressive" && h.round === 6 && ((h.player.prePosRank != null && h.player.prePosRank <= 3) || h.player.bcTier === 1)) {
        return false;
      }
      const isFallenElite =
        h.round >= 7 &&
        h.round <= 9 &&
        h.player.adp <= 65 &&
        ((h.player.prePosRank != null && h.player.prePosRank <= 5) || (h.player.bcTier != null && h.player.bcTier <= 2));
      if (isFallenElite) return false;

      // Exempt Early QB Hoarding Guard pivots (when rivals took backup QBs or >= 7 QBs were drafted prior to this pick)
      if (cfg.earlyQbHoardGuard && h.round >= 7) {
        const priorQbPicks = pickHistory.filter((x) => x.overall < h.overall && x.player.position === "QB");
        const rivalQbCounts = {};
        let rivalHasBackupQb = false;
        for (const pq of priorQbPicks) {
          if (pq.teamName === MY_TEAM_NAME) continue;
          rivalQbCounts[pq.teamName] = (rivalQbCounts[pq.teamName] || 0) + 1;
          if (rivalQbCounts[pq.teamName] >= 2) rivalHasBackupQb = true;
        }
        if (priorQbPicks.length >= 8 || (rivalHasBackupQb && priorQbPicks.length >= 6)) {
          return false;
        }
      }
      return true;
    }
    return false;
  });
  const passOnesie = deadZoneOnesie.length === 0;
  if (!passOnesie) score -= 10;
  checks.push({
    name: "Bimodal Onesie Discipline",
    pass: passOnesie,
    detail: passOnesie ? "Avoided Rd 6–9 QB/TE dead zone." : `Dead-zone onesie pick: ${deadZoneOnesie.map((x) => `${x.player.name} (Rd ${x.round})`).join(", ")}.`,
  });

  // 5. Uniform Bye-Week Balance (All weeks equally; stacks never penalized on their own,
  //    but count as 2 core starters when evaluating a 3rd+ core starter on the same bye)
  const myPassCatcherTeams = new Set(
    myPicks.filter((h) => h.player.position === "WR" || h.player.position === "TE").map((h) => h.player.proTeam)
  );
  const coreStarters = myPicks.filter(
    (h) =>
      h.round <= 8 &&
      (h.player.position === "RB" ||
        h.player.position === "WR" ||
        h.player.position === "TE" ||
        (h.player.position === "QB" && myPassCatcherTeams.has(h.player.proTeam)))
  );
  const byeCounts = {};
  for (const h of coreStarters) {
    if (h.player.byeWeek) byeCounts[h.player.byeWeek] = (byeCounts[h.player.byeWeek] || 0) + 1;
  }
  let maxByeWk = null;
  let maxByeCnt = 0;
  for (const [wk, cnt] of Object.entries(byeCounts)) {
    if (cnt > maxByeCnt) {
      maxByeCnt = cnt;
      maxByeWk = wk;
    }
  }
  const passBye = maxByeCnt <= 2;
  if (!passBye) score -= 5;
  checks.push({
    name: "Uniform Bye-Week Balance (Light Check)",
    pass: passBye,
    detail:
      maxByeCnt >= 2
        ? `Peak core (Rd 1–8) bye cluster: ${maxByeCnt} starters on Week ${maxByeWk} (QB+WR/TE stacks count as 2 starters).`
        : "Core (Rd 1–8) starters are cleanly spread across NFL bye weeks.",
  });

  // 6. ADP Value Captured (Avg overall - ADP across skill picks)
  const skillPicks = myPicks.filter((h) => h.player.position === "RB" || h.player.position === "WR");
  const avgAdpValue = skillPicks.length
    ? skillPicks.reduce((acc, h) => acc + (h.overall - h.player.adp), 0) / skillPicks.length
    : 0;
  const steepHits = skillPicks.filter((h) => h.round >= 7 && h.overall - h.player.adp >= 16);
  const passAdp = avgAdpValue >= 0;
  if (!passAdp) score -= 8;
  checks.push({
    name: "Market / ADP Value Captured",
    pass: passAdp,
    detail: `Avg RB/WR value: ${avgAdpValue >= 0 ? "+" : ""}${avgAdpValue.toFixed(1)} picks | Steep ≥2-rd discounts: ${steepHits.length}.`,
  });

  // Letter grade
  const letter =
    score >= 95 ? "A+" : score >= 90 ? "A" : score >= 85 ? "A-" : score >= 80 ? "B+" : score >= 75 ? "B" : score >= 68 ? "C+" : "C";

  // Optional 2026 Real-Season Outcome Grader (dynamic Weeks 1..maxWeek optimal Half-PPR actuals)
  let outcome2026 = null;
  if (hasActuals2026) {
    let maxWeek = 11;
    for (const roster of Object.values(rostersByTeam)) {
      for (const p of roster) {
        const wkKeys = Object.keys(p.actuals2026?.weeks || {}).map(Number).filter((n) => !Number.isNaN(n));
        if (wkKeys.length) maxWeek = Math.max(maxWeek, ...wkKeys);
      }
    }
    const teamResults = [];
    for (const [teamName, roster] of Object.entries(rostersByTeam)) {
      const weekly = [];
      let totalPf = 0;
      for (let w = 1; w <= maxWeek; w++) {
        const pts = scoreOptimalWeek2026(roster, w);
        weekly.push(pts);
        totalPf += pts;
      }
      teamResults.push({ teamName, totalPf: Math.round(totalPf * 10) / 10, weekly });
    }
    // Compute All-Play Win % across all 8 teams
    for (const tr of teamResults) {
      let apW = 0, apTot = 0;
      for (let w = 0; w < maxWeek; w++) {
        for (const opp of teamResults) {
          if (opp.teamName === tr.teamName) continue;
          apTot++;
          if (tr.weekly[w] > opp.weekly[w]) apW += 1;
          else if (tr.weekly[w] === opp.weekly[w]) apW += 0.5;
        }
      }
      tr.allPlayPct = Math.round((1000 * apW) / Math.max(apTot, 1)) / 10;
    }
    teamResults.sort((a, b) => b.totalPf - a.totalPf);
    const myRank = teamResults.findIndex((t) => t.teamName === MY_TEAM_NAME) + 1;
    const myRes = teamResults.find((t) => t.teamName === MY_TEAM_NAME);
    outcome2026 = { myRank, myPf: myRes?.totalPf || 0, myAllPlay: myRes?.allPlayPct || 0, standings: teamResults };
  }

  return { score: Math.max(50, score), letter, checks, outcome2026 };
}

function scoreOptimalWeek2026(roster, week) {
  const wkKey = String(week);
  const byPos = { QB: [], RB: [], WR: [], TE: [], "D/ST": [], K: [] };
  for (const p of roster) {
    if (p.byeWeek === week) continue;
    const pts = p.actuals2026?.weeks?.[wkKey] ?? 0;
    if (byPos[p.position]) byPos[p.position].push({ pts, id: p.id });
  }
  for (const k of Object.keys(byPos)) byPos[k].sort((a, b) => b.pts - a.pts);

  let sum = 0;
  const used = new Set();
  const take = (pos, n) => {
    for (const item of byPos[pos].slice(0, n)) {
      sum += item.pts;
      used.add(item.id);
    }
  };
  take("QB", 1);
  take("RB", 2);
  take("WR", 2);
  take("TE", 1);
  take("D/ST", 1);
  take("K", 1);

  const flex = [...byPos.RB, ...byPos.WR, ...byPos.TE].filter((x) => !used.has(x.id)).sort((a, b) => b.pts - a.pts);
  if (flex.length) sum += flex[0].pts;
  return sum;
}
