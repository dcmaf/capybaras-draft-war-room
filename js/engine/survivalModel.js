/**
 * survivalModel.js - Fast (<15ms) Monte Carlo Rival Survival & Snipe Risk Engine
 * Simulates the exact rivals picking between `currentOverall` and `myNextOverall`
 * using their real 2026 personas (rivalPersonas.js) to estimate Snipe Risk %.
 */

import { RIVAL_PERSONAS, MY_TEAM_NAME, adaptRivalPersona, buildPersonaNoisyAdp, chooseRivalPick } from "./rivalPersonas.js";
import { getPickMeta } from "./strategyEngine.js";

/**
 * Returns the sequence of upcoming rival picks between `currentOverall` (exclusive if it's our turn)
 * and our NEXT pick after this one.
 */
export function getUpcomingRivalsUntilNextTurn(currentOverall, draftOrder, mySlot, teamCount = 8, totalPicks = 128) {
  const upcoming = [];
  let ov = currentOverall + 1;
  while (ov <= totalPicks) {
    const meta = getPickMeta(ov, teamCount);
    if (meta.slot === mySlot) {
      return { upcoming, myNextOverall: ov };
    }
    const teamName = draftOrder[meta.slot - 1];
    upcoming.push({ ...meta, teamName });
    ov++;
  }
  return { upcoming, myNextOverall: null };
}

/**
 * Computes Snipe Risk % and primary threat team for the top N candidates on our board.
 * Runs `iterations` ultra-fast forward draws (default 120 -> ~6ms in browser).
 */
export function computeSnipeRisks({
  topCandidates,
  availablePlayers,
  draftOrder,
  rostersByTeam,
  pickHistory = [],
  rivalPersonasMap = RIVAL_PERSONAS,
  enableAdaptation = true,
  currentOverall,
  mySlot,
  iterations = 120,
}) {
  const { upcoming, myNextOverall } = getUpcomingRivalsUntilNextTurn(currentOverall, draftOrder, mySlot);
  const result = new Map();

  // Pre-compute live Bayesian-adapted personas for each rival based on their actual picks so far
  const currentRound = getPickMeta(currentOverall).round;
  const picksByTeam = new Map();
  for (const h of pickHistory) {
    if (!picksByTeam.has(h.teamName)) picksByTeam.set(h.teamName, []);
    picksByTeam.get(h.teamName).push(h);
  }
  const adaptedPersonas = new Map();
  for (const tn of draftOrder) {
    if (tn === MY_TEAM_NAME) continue;
    const base = rivalPersonasMap[tn] || RIVAL_PERSONAS[tn] || Object.values(RIVAL_PERSONAS)[0];
    adaptedPersonas.set(tn, adaptRivalPersona(base, picksByTeam.get(tn) || [], currentRound, enableAdaptation));
  }

  if (upcoming.length === 0 || myNextOverall === null) {
    for (const item of topCandidates) {
      result.set(item.player.id, { snipePct: 0, survivalPct: 100, topThreat: null, picksBetween: 0 });
    }
    return { snipeMap: result, upcoming, myNextOverall, adaptedPersonas };
  }

  // Build compact simulation pool: top 45 by ADP + all tracked board candidates + top 3 at each onesie
  // so boosted late-round QB/TE/D/ST/K targets never receive an artificial 0% snipe risk.
  const sortedByAdp = availablePlayers.slice().sort((a, b) => a.adp - b.adp);
  const poolMap = new Map();
  for (const p of sortedByAdp.slice(0, 45)) poolMap.set(p.id, p);
  for (const c of topCandidates) poolMap.set(c.player.id, c.player);
  const onesieCounts = { QB: 0, TE: 0, "D/ST": 0, K: 0 };
  for (const p of sortedByAdp) {
    if (onesieCounts[p.position] !== undefined && onesieCounts[p.position] < 3) {
      poolMap.set(p.id, p);
      onesieCounts[p.position]++;
    }
  }
  const simPool = [...poolMap.values()];
  const trackedIds = new Set(topCandidates.map((c) => c.player.id));
  const snipedCount = new Map();
  const threatCounts = new Map(); // pid -> Map(teamName -> count)

  for (const id of trackedIds) {
    snipedCount.set(id, 0);
    threatCounts.set(id, new Map());
  }

  // Pre-seed deterministic-ish fast RNG
  let seed = (currentOverall * 2654435761) >>> 0;
  const rng = () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let iter = 0; iter < iterations; iter++) {
    const takenInDraw = new Set();
    const tempRosters = new Map();
    const noisyCache = new Map();

    for (const step of upcoming) {
      const tn = step.teamName;
      if (tn === MY_TEAM_NAME) continue;
      const persona = adaptedPersonas.get(tn) || RIVAL_PERSONAS[tn] || Object.values(RIVAL_PERSONAS)[0];
      if (!tempRosters.has(tn)) {
        tempRosters.set(tn, [...(rostersByTeam[tn] || [])]);
      }
      if (!noisyCache.has(tn)) {
        noisyCache.set(tn, buildPersonaNoisyAdp(persona, simPool, rng));
      }

      const availNow = simPool.filter((p) => !takenInDraw.has(p.id));
      if (!availNow.length) break;

      const pick = chooseRivalPick(
        persona,
        step.round,
        step.overall,
        step.slot,
        tempRosters.get(tn),
        availNow,
        noisyCache.get(tn)
      );
      if (pick) {
        takenInDraw.add(pick.id);
        tempRosters.get(tn).push(pick);
        if (trackedIds.has(pick.id)) {
          snipedCount.set(pick.id, snipedCount.get(pick.id) + 1);
          const tc = threatCounts.get(pick.id);
          tc.set(tn, (tc.get(tn) || 0) + 1);
        }
      }
    }
  }

  for (const item of topCandidates) {
    const pid = item.player.id;
    const count = snipedCount.get(pid) || 0;
    const snipePct = Math.round((100 * count) / iterations);
    let topThreat = null;
    let maxT = 0;
    const tc = threatCounts.get(pid);
    if (tc) {
      for (const [tn, cnt] of tc.entries()) {
        if (cnt > maxT) {
          maxT = cnt;
          topThreat = RIVAL_PERSONAS[tn]?.shortName || tn;
        }
      }
    }
    result.set(pid, {
      snipePct,
      survivalPct: 100 - snipePct,
      topThreat: snipePct >= 15 ? topThreat : null,
      picksBetween: upcoming.length,
    });
  }

  return { snipeMap: result, upcoming, myNextOverall, adaptedPersonas };
}
