/**
 * simGrader.js - Post-Mock Strategy Scorecard + Real 2026 Outcome Grader
 * Grades adherence to draft_strategy.md AND simulates Weeks 1-11 Half-PPR actuals
 * for your mock roster vs. all 7 AI rival rosters.
 */

import { MY_TEAM_NAME } from "./rivalPersonas.js";

/**
 * Evaluates a completed 16-round mock draft against our playbook checklist.
 */
export function gradeMockDraft(myRoster, pickHistory, mySlot, rostersByTeam, hasActuals2026 = true) {
  const myPicks = pickHistory.filter((h) => h.teamName === MY_TEAM_NAME);
  const checks = [];
  let score = 100;

  // 1. WR Core Milestones (Rd 5 >= 2 WRs, Rd 7 >= 3 WRs)
  const wrByRd5 = myPicks.filter((h) => h.round <= 5 && h.player.position === "WR").length;
  const wrByRd7 = myPicks.filter((h) => h.round <= 7 && h.player.position === "WR").length;
  const passWr = wrByRd5 >= 2 && wrByRd7 >= 3;
  if (!passWr) score -= 12;
  checks.push({
    name: "WR Anchor Quotas (Rd 5 ≥ 2, Rd 7 ≥ 3)",
    pass: passWr,
    detail: `Exited Rd 5 with ${wrByRd5} WR(s) and Rd 7 with ${wrByRd7} WR(s).`,
  });

  // 2. Slot-Appropriate Early Build (Hero RB 1.01-1.05 or WR-WR 1.06-1.08)
  const rd1Pos = myPicks[0]?.player.position;
  const rd2Pos = myPicks[1]?.player.position;
  const idealEarly = (mySlot <= 5 && (rd1Pos === "RB" || rd1Pos === "WR")) || (mySlot >= 6 && rd1Pos === "WR" && (rd2Pos === "WR" || rd2Pos === "RB"));
  if (!idealEarly) score -= 8;
  checks.push({
    name: mySlot <= 5 ? `Early/Mid Anchor (Slot 1.0${mySlot})` : `Late Wheel Build (Slot 1.0${mySlot})`,
    pass: idealEarly,
    detail: `Opened ${rd1Pos || "?"} → ${rd2Pos || "?"} in Rounds 1–2.`,
  });

  // 3. K & D/ST Punted to Rounds 15-16
  const earlyStream = myPicks.filter((h) => (h.player.position === "K" || h.player.position === "D/ST") && h.round < 15);
  const passStream = earlyStream.length === 0;
  if (!passStream) score -= 12;
  checks.push({
    name: "Punt D/ST & K to Rounds 15–16",
    pass: passStream,
    detail: passStream ? "Cleanly waited until Rounds 15–16." : `Drafted ${earlyStream.map((x) => `${x.player.name} (Rd ${x.round})`).join(", ")} early.`,
  });

  // 4. Bimodal Onesie Discipline (No QB/TE dead-zone reaches in Rd 6-9 unless stack)
  const myWrTeams = new Set(myPicks.filter((h) => h.player.position === "WR").map((h) => h.player.proTeam));
  const deadZoneOnesie = myPicks.filter((h) => {
    if (h.round < 6 || h.round > 9) return false;
    if (h.player.position === "TE") return true;
    if (h.player.position === "QB") {
      const isStack = (h.round === 8 || h.round === 9) && myWrTeams.has(h.player.proTeam) && h.player.adp <= 65;
      return !isStack;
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

  // 5. Uniform Bye-Week Balance (All weeks equally; only flags >= 3 core RB/WR/TE starters on one bye; QB stacks exempt)
  const coreSkill = myPicks.filter(
    (h) => h.round <= 8 && (h.player.position === "RB" || h.player.position === "WR" || h.player.position === "TE")
  );
  const byeCounts = {};
  for (const h of coreSkill) {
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
        ? `Peak core (Rd 1–8) skill bye cluster: ${maxByeCnt} starters on Week ${maxByeWk} (QB+WR stacks exempt).`
        : "Core (Rd 1–8) skill starters are cleanly spread across NFL bye weeks.",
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

  // Optional 2026 Real-Season Outcome Grader (Weeks 1-11 optimal Half-PPR actuals)
  let outcome2026 = null;
  if (hasActuals2026) {
    const teamResults = [];
    for (const [teamName, roster] of Object.entries(rostersByTeam)) {
      const weekly = [];
      let totalPf = 0;
      for (let w = 1; w <= 11; w++) {
        const pts = scoreOptimalWeek2026(roster, w);
        weekly.push(pts);
        totalPf += pts;
      }
      teamResults.push({ teamName, totalPf: Math.round(totalPf * 10) / 10, weekly });
    }
    // Compute All-Play Win % across all 8 teams
    for (const tr of teamResults) {
      let apW = 0, apTot = 0;
      for (let w = 0; w < 11; w++) {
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
