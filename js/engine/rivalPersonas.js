/**
 * rivalPersonas.js - All 7 Cousins and Peeps rival behavioral profiles (Full 2026 16-week baseline)
 * Includes slot-adaptive Sloppy Mudpies (Hero RB early/mid, WR-WR late) and 2026 final-finish context.
 * Zero-trade league (0 trades in 2026): draft-night positional balance is semi-permanent.
 */

export const MY_TEAM_NAME = "Cascavel Capybaras";

export const POS_MAX = { QB: 4, RB: 8, WR: 8, TE: 3, "D/ST": 2, K: 2 };

export const RIVAL_PERSONAS = {
  "Sloppy Mudpies": {
    name: "Sloppy Mudpies",
    shortName: "Mudpies",
    archetype: "Sharp Value Sniper (Slot-Adaptive)",
    adpNoise: 0.45,
    wrEarlyBias: -4.0,
    rbEarlyBias: 0.0,
    qbTargetRd: 8,
    qbDraftCount: 2,
    teTargetRd: 4,
    teDraftCount: 1,
    dstRd: 15,
    kRd: 16,
    note: "Sharpest process rival (2026 #1 Seed 13-1, #3 Final; +7.5 ADP, 81.9% drafted core). Adapts Hero RB early / WR-WR late; snipes >=2-rd RB/WR discounts in Rds 7-13.",
  },
  "Little Buff Babies": {
    name: "Little Buff Babies",
    shortName: "Buff Babies",
    archetype: "Passive Early-K/DST Scavenger",
    adpNoise: 0.65,
    wrEarlyBias: -1.0,
    rbEarlyBias: -1.0,
    qbTargetRd: 9,
    qbDraftCount: 2,
    teTargetRd: 10,
    teDraftCount: 2,
    dstRd: 14,
    kRd: 11,
    note: "2026 #2 Seed (9-5, #4 Final). Solid ADP early (+6.1), then takes K Rd 11, D/ST Rd 14, 2 QBs & 2 TEs. Passive Thu FA (14 adds, 2 waivers).",
  },
  "Charlotte Innuendos": {
    name: "Charlotte Innuendos",
    shortName: "Charlotte",
    archetype: "RB-Heavy & TE/DST Hoarder",
    adpNoise: 0.90,
    wrEarlyBias: 2.0,
    rbEarlyBias: -6.0,
    qbTargetRd: 10,
    qbDraftCount: 2,
    teTargetRd: 6,
    teDraftCount: 1,
    dstRd: 16,
    kRd: 15,
    note: "2026 Champion (10-4, 82.7% drafted core). Hammers RB early (RB-RB-WR-RB; 7 RBs, 0 RB waiver adds), reaches for TE Rd 6 and 2 QBs.",
  },
  "Bryce's Bumbling Baboons": {
    name: "Bryce's Bumbling Baboons",
    shortName: "Bryce",
    archetype: "Early-Onesie & Name Reacher",
    adpNoise: 1.15,
    wrEarlyBias: -2.0,
    rbEarlyBias: 0.0,
    qbTargetRd: 3,
    qbDraftCount: 2,
    teTargetRd: 5,
    teDraftCount: 2,
    dstRd: 15,
    kRd: 16,
    note: "2026 Runner-Up (8-6, 79.0% drafted core). Heavy reacher (-9.1 ADP) who triggers Rd 3 QB & Rd 5 TE runs (2 QBs, 2 TEs) but hunts 90th-pct ceiling anchors.",
  },
  "Carolina Corndawgz": {
    name: "Carolina Corndawgz",
    shortName: "Corndawgz",
    archetype: "Zero-Waiver Early-QB Casual",
    adpNoise: 0.60,
    wrEarlyBias: 0.0,
    rbEarlyBias: -1.5,
    qbTargetRd: 3,
    qbDraftCount: 2,
    teTargetRd: 6,
    teDraftCount: 1,
    dstRd: 16,
    kRd: 14,
    note: "2026 #7 (4-10). Takes elite QB Rd 3, K Rd 14, 2 QBs drafted, buys fallen brand-name vets. Zero waivers all 16 weeks (12 evening FA adds).",
  },
  "The Pisgah Waterdogs": {
    name: "The Pisgah Waterdogs",
    shortName: "Waterdogs",
    archetype: "Chaos Reacher & Hyper-Churner",
    adpNoise: 1.45,
    wrEarlyBias: -1.5,
    rbEarlyBias: 3.0,
    qbTargetRd: 6,
    qbDraftCount: 3,
    teTargetRd: 9,
    teDraftCount: 2,
    dstRd: 7,
    kRd: 8,
    note: "2026 #6 (4-10). Extreme reacher (-15.4 ADP): D/ST Rd 7, K Rd 8, 3 QBs, 2 TEs. Highest rival churn (51 adds, 25 waivers) & true panic drops.",
  },
  "D’s Nuts": {
    name: "D’s Nuts",
    shortName: "D's Nuts",
    archetype: "Brand-Name Reacher",
    adpNoise: 1.05,
    wrEarlyBias: 0.0,
    rbEarlyBias: -1.5,
    qbTargetRd: 5,
    qbDraftCount: 2,
    teTargetRd: 8,
    teDraftCount: 1,
    dstRd: 13,
    kRd: 16,
    note: "2026 #8 (1-13). Reaches for brand names (QB Rd 5, TE Rd 8, D/ST Rd 13); drafts 2 QBs. Thu/Fri FA (22 adds, 1 waiver); impulse-dropped Pitts/Diggs/Gordon.",
  },
};

export const ALL_TEAM_NAMES = [
  MY_TEAM_NAME,
  "D’s Nuts",
  "Carolina Corndawgz",
  "Bryce's Bumbling Baboons",
  "Little Buff Babies",
  "The Pisgah Waterdogs",
  "Sloppy Mudpies",
  "Charlotte Innuendos",
];

export function randNormal(rng = Math.random) {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

/**
 * Online Bayesian Rival Adapter:
 * Blends a rival's 2026 prior persona with their observed picks in the CURRENT draft
 * so Snipe Risk % and Rival Radar adapt immediately if a manager changes strategy this year.
 *
 * @param {object} basePersona - 2026 prior from RIVAL_PERSONAS
 * @param {Array<{overall:number, round:number, player:object}>} teamPicks - Actual picks made so far by this rival
 * @param {number} currentRound - Current draft round (1..16)
 */
export function adaptRivalPersona(basePersona, teamPicks = [], currentRound = 1, enableAdaptation = true) {
  const n = teamPicks.length;
  if (!basePersona || n === 0 || !enableAdaptation) {
    return {
      ...basePersona,
      liveTag: basePersona?.archetype || "Rival",
      isAdapted: false,
      shifted: false,
    };
  }

  // Smooth Bayesian shrinkage weight: 0 picks -> 0, 2 picks -> 0.44, 4 picks -> 0.62, 8 picks -> 0.76
  const w = Math.min(0.85, n / (n + 2.5));
  const lerp = (prior, obs) => prior * (1 - w) + obs * w;

  const earlyPicks = teamPicks.filter((h) => h.round <= 5);
  const earlyRbs = earlyPicks.filter((h) => h.player.position === "RB").length;
  const earlyWrs = earlyPicks.filter((h) => h.player.position === "WR").length;
  const qbs = teamPicks.filter((h) => h.player.position === "QB");
  const tes = teamPicks.filter((h) => h.player.position === "TE");
  const earlyStream = teamPicks.filter(
    (h) => (h.player.position === "D/ST" || h.player.position === "K") && h.round <= 12
  );

  // 1. Observed ADP discipline / sharpness (non-K/DST picks)
  const skillOrOnesie = teamPicks.filter((h) => h.player.position !== "K" && h.player.position !== "D/ST");
  let avgAdpVal = 0;
  let meanAbsDev = 6;
  if (skillOrOnesie.length > 0) {
    avgAdpVal =
      skillOrOnesie.reduce((acc, h) => acc + (h.overall - (h.player.adp ?? h.overall)), 0) /
      skillOrOnesie.length;
    meanAbsDev =
      skillOrOnesie.reduce((acc, h) => acc + Math.abs(h.overall - (h.player.adp ?? h.overall)), 0) /
      skillOrOnesie.length;
  }

  let obsNoise = basePersona.adpNoise;
  if (skillOrOnesie.length >= 2) {
    if (avgAdpVal <= -6 || meanAbsDev >= 13) obsNoise = 1.35;
    else if (avgAdpVal <= -2.5) obsNoise = 1.05;
    else if (avgAdpVal >= 2 && meanAbsDev <= 8.5) obsNoise = 0.48;
    else obsNoise = 0.72;
  }

  // 2. Observed early RB vs WR build lean
  let obsRbBias = basePersona.rbEarlyBias;
  let obsWrBias = basePersona.wrEarlyBias;
  let buildTag = null;

  if (earlyPicks.length >= 2) {
    if (earlyRbs >= 2 && earlyRbs - earlyWrs >= 2) {
      obsRbBias = -5.5;
      obsWrBias = 2.0;
      buildTag = "RB-Heavy";
    } else if (earlyWrs >= 2 && earlyWrs - earlyRbs >= 2) {
      obsWrBias = -5.5;
      obsRbBias = 2.0;
      buildTag = "WR-Heavy";
    } else if (earlyRbs >= 1 && earlyWrs >= 1) {
      obsRbBias = -0.5;
      obsWrBias = -0.5;
      buildTag = "Balanced";
    }
  }

  // 3. Observed Onesie timing & hoarding adaptation
  let qbTargetRd = basePersona.qbTargetRd;
  let teTargetRd = basePersona.teTargetRd;
  let qbDraftCount = basePersona.qbDraftCount;
  let teDraftCount = basePersona.teDraftCount;

  if (qbs.length === 0 && currentRound > basePersona.qbTargetRd + 1) {
    // They passed on their historical QB window -> push expected QB target later
    qbTargetRd = Math.max(basePersona.qbTargetRd + 3, Math.min(11, currentRound + 2));
  }
  if (tes.length === 0 && currentRound > basePersona.teTargetRd + 1) {
    teTargetRd = Math.max(basePersona.teTargetRd + 3, Math.min(11, currentRound + 2));
  }
  if (qbs.length >= 2 && currentRound <= 11) {
    qbDraftCount = Math.max(qbDraftCount, 3);
  }
  if (tes.length >= 2 && currentRound <= 11) {
    teDraftCount = Math.max(teDraftCount, 3);
  }

  // 4. Build concise live strategy label
  const tags = [];
  if (buildTag) tags.push(buildTag);
  if (qbs.length >= 1 && qbs[0].round <= 4) tags.push("Early QB");
  else if (qbs.length >= 2) tags.push("QB Hoard");
  if (tes.length >= 1 && tes[0].round <= 4) tags.push("Early TE");
  if (earlyStream.length >= 1) tags.push("Early K/DST");

  if (skillOrOnesie.length >= 2) {
    if (avgAdpVal <= -6) tags.push("Reacher");
    else if (avgAdpVal >= 2.5) tags.push("Sharp Value");
  }

  const isAdapted = n >= 2 && tags.length > 0;
  const liveTag = isAdapted ? `Live: ${tags.slice(0, 2).join(" · ")}` : basePersona.archetype;

  // Detect notable strategy shift vs 2026 prior
  const priorWasRbHeavy = basePersona.rbEarlyBias <= -4;
  const priorWasWrHeavy = basePersona.wrEarlyBias <= -3.5;
  const priorWasEarlyQb = basePersona.qbTargetRd <= 4;
  const shifted =
    isAdapted &&
    ((priorWasRbHeavy && buildTag === "WR-Heavy") ||
      (priorWasWrHeavy && buildTag === "RB-Heavy") ||
      (priorWasEarlyQb && qbs.length === 0 && currentRound >= 6) ||
      (!priorWasEarlyQb && qbs.length >= 1 && qbs[0].round <= 4) ||
      (basePersona.adpNoise >= 1.0 && avgAdpVal >= 2.5 && skillOrOnesie.length >= 3) ||
      (basePersona.adpNoise <= 0.6 && avgAdpVal <= -6 && skillOrOnesie.length >= 3));

  return {
    ...basePersona,
    adpNoise: Math.round(lerp(basePersona.adpNoise, obsNoise) * 100) / 100,
    rbEarlyBias: Math.round(lerp(basePersona.rbEarlyBias, obsRbBias) * 10) / 10,
    wrEarlyBias: Math.round(lerp(basePersona.wrEarlyBias, obsWrBias) * 10) / 10,
    qbTargetRd,
    teTargetRd,
    qbDraftCount,
    teDraftCount,
    liveTag,
    isAdapted,
    shifted,
  };
}

/**
 * Generates noisy ADP lookup for a single persona in one simulation/survival draw.
 */
export function buildPersonaNoisyAdp(persona, players, rng = Math.random) {
  const map = new Map();
  for (const p of players) {
    map.set(p.id, p.adp + randNormal(rng) * (p.adpStdev || 6) * persona.adpNoise);
  }
  return map;
}

/**
 * Selects a rival's draft pick based on their real 2026 persona + slot-adaptive Mudpies logic.
 */
export function chooseRivalPick(persona, round, overall, slotNum, rosterPlayers, availablePlayers, noisyAdpMap) {
  const posCounts = { QB: 0, RB: 0, WR: 0, TE: 0, "D/ST": 0, K: 0 };
  for (const p of rosterPlayers) {
    posCounts[p.position] = (posCounts[p.position] || 0) + 1;
  }

  const getAdp = (p) => (noisyAdpMap ? noisyAdpMap.get(p.id) ?? p.adp : p.adp);
  const pickBestAtPos = (pos) => {
    const cands = availablePlayers.filter((p) => p.position === pos);
    if (!cands.length) return null;
    return cands.reduce((a, b) => (getAdp(a) <= getAdp(b) ? a : b));
  };

  if (round === persona.dstRd && posCounts["D/ST"] === 0) {
    const p = pickBestAtPos("D/ST");
    if (p) return p;
  }
  if (round === persona.kRd && posCounts["K"] === 0) {
    const p = pickBestAtPos("K");
    if (p) return p;
  }
  if (round === persona.qbTargetRd && posCounts["QB"] === 0) {
    const p = pickBestAtPos("QB");
    if (p) return p;
  }
  if (round === persona.teTargetRd && posCounts["TE"] === 0) {
    const p = pickBestAtPos("TE");
    if (p) return p;
  }

  const missing = ["QB", "TE", "D/ST", "K"].filter((pos) => posCounts[pos] === 0);
  if (missing.length >= 17 - round) {
    const p = pickBestAtPos(missing[0]);
    if (p) return p;
  }

  let best = null;
  let bestScore = Infinity;

  for (const p of availablePlayers) {
    const pos = p.position;
    if (posCounts[pos] >= (POS_MAX[pos] || 8)) continue;
    if (pos === "D/ST" && round < persona.dstRd) continue;
    if (pos === "K" && round < persona.kRd) continue;
    if (pos === "QB" && posCounts["QB"] >= persona.qbDraftCount) continue;
    if (pos === "TE" && posCounts["TE"] >= persona.teDraftCount) continue;

    let sc = getAdp(p);

    if (persona.name === "Sloppy Mudpies") {
      // Slot-adaptive Mudpies: Hero RB in 1.01-1.05, WR-WR in 1.06-1.08
      if (round === 1) {
        if (slotNum <= 5 && pos === "RB") sc -= 4.0;
        else if (slotNum >= 6 && pos === "WR") sc -= 5.0;
      } else if (round <= 4) {
        if (pos === "WR" && posCounts["WR"] < 3) sc -= 4.0;
        else if (pos === "RB" && posCounts["RB"] === 0) sc -= 2.5;
      }
      if (round >= 7 && (pos === "RB" || pos === "WR") && overall - p.adp >= 15) {
        sc -= 6.0;
      }
    } else if (round <= 4) {
      if (pos === "WR") sc += persona.wrEarlyBias;
      if (pos === "RB") sc += persona.rbEarlyBias;
    }

    if (round >= 10 && pos === "QB" && posCounts["QB"] < persona.qbDraftCount) sc -= 18.0;
    if (round >= 10 && pos === "TE" && posCounts["TE"] < persona.teDraftCount) sc -= 14.0;

    if (sc < bestScore) {
      bestScore = sc;
      best = p;
    }
  }

  return best || availablePlayers[0];
}
