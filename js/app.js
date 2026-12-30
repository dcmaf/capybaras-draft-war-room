/**
 * app.js - Main War Room UI Controller for Cousins & Peeps Real-Time Draft Board PWA
 * Wires draft_kit.json, strategyEngine, rivalPersonas, survivalModel, rationaleBuilder,
 * simGrader, LiveSyncManager (Chrome Extension + PeerJS QR Phone Mirror), and audioAlerts.
 */

import {
  MY_TEAM_NAME,
  ALL_TEAM_NAMES,
  RIVAL_PERSONAS,
  buildPersonaNoisyAdp,
  chooseRivalPick,
} from "./engine/rivalPersonas.js";
import { DEFAULT_MY_STRATEGY, getPickMeta, rankBoard } from "./engine/strategyEngine.js";
import { computeSnipeRisks } from "./engine/survivalModel.js";
import {
  getSavedGeminiKey,
  saveGeminiKey,
  buildHeadlineSummary,
  askGeminiTiebreaker,
} from "./engine/rationaleBuilder.js";
import { gradeMockDraft } from "./engine/simGrader.js";
import { LiveSyncManager } from "./sync/liveSync.js";
import {
  setAudioEnabled,
  isAudioEnabled,
  playOnDeckChime,
  playOnClockChime,
  playWarningChime,
} from "./sync/audioAlerts.js";

const LIVE_STORAGE_KEY = "capybara_live_draft_state_v1";
const THEME_STORAGE_KEY = "capybara_theme_v1";
const MY_STRATEGY_STORAGE_KEY = "capybara_my_strategy_v1";
const RIVAL_STRATEGY_STORAGE_KEY = "capybara_rival_strategies_v1";
const TOTAL_PICKS = 128; // 8 teams x 16 rounds
const TEAM_COUNT = 8;

// Default 2026 Draft Order (Slots 1.01 - 1.08)
const DEFAULT_2026_ORDER = [
  MY_TEAM_NAME,
  "D’s Nuts",
  "Carolina Corndawgz",
  "Bryce's Bumbling Baboons",
  "Little Buff Babies",
  "The Pisgah Waterdogs",
  "Sloppy Mudpies",
  "Charlotte Innuendos",
];

// Global app state
const state = {
  kit: null,
  players: [],
  playerById: new Map(),
  playerByNormName: new Map(),

  mode: "live", // "live" | "sim"
  posFilter: "ALL",
  mandatoryFilterOverrideKey: null,
  searchQuery: "",
  selectedPlayerId: null,
  activeMobileTab: "board",
  activeStrategyTab: "my",

  // Configurable strategies (persisted in localStorage)
  myStrategy: { ...DEFAULT_MY_STRATEGY },
  rivalOverrides: {}, // { [teamName]: partial persona fields }

  // Separate draft sessions for Live and Sim so training never wipes live draft picks
  live: {
    draftOrder: [...DEFAULT_2026_ORDER],
    pickHistory: [], // [{ overall, round, pickInRound, slot, teamName, player }]
  },
  sim: {
    draftOrder: [...DEFAULT_2026_ORDER],
    pickHistory: [],
    running: false,
    clockSec: 60,
    remainingSec: 60,
    pace: "burst",
    noisyAdpByTeam: new Map(),
    warnPlayedForPick: null,
    onClockPlayedForPick: null,
    onDeckPlayedForPick: null,
    timerPickOverall: null,
    rivalTimeoutId: null,
    clockIntervalId: null,
  },

  // Cached render artifacts
  lastRanking: null,
  lastSnipeMap: new Map(),
  lastUpcoming: [],
  lastAdaptedPersonas: new Map(),
  syncStatus: {
    extensionConnected: false,
    phonePeersCount: 0,
    isMirrorClient: false,
    peerId: null,
  },
};

let liveSync = null;

// DOM refs helper
const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  if (str == null) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normalizeName(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, "")
    .replace(/[^a-z0-9]/g, "");
}

function posBadgeClass(pos) {
  return pos === "D/ST" ? "pos-DST" : `pos-${pos}`;
}

function activeSession() {
  return state.mode === "live" ? state.live : state.sim;
}

function getMySlot(session = activeSession()) {
  const idx = session.draftOrder.indexOf(MY_TEAM_NAME);
  return idx >= 0 ? idx + 1 : 1;
}

function getTakenIdSet(session = activeSession()) {
  const s = new Set();
  for (const h of session.pickHistory) s.add(h.player.id);
  return s;
}

function getRostersByTeam(session = activeSession()) {
  const map = {};
  for (const tn of session.draftOrder) map[tn] = [];
  for (const h of session.pickHistory) {
    if (!map[h.teamName]) map[h.teamName] = [];
    map[h.teamName].push(h.player);
  }
  return map;
}

function getCurrentPickMeta(session = activeSession()) {
  const overall = session.pickHistory.length + 1;
  if (overall > TOTAL_PICKS) {
    return { overall: TOTAL_PICKS, round: 16, pickInRound: 8, slot: 1, teamName: null, complete: true };
  }
  const meta = getPickMeta(overall, TEAM_COUNT);
  const teamName = session.draftOrder[meta.slot - 1];
  return { ...meta, teamName, complete: false };
}

function computePicksUntilMyTurn(session = activeSession()) {
  const cur = getCurrentPickMeta(session);
  if (cur.complete) return null;
  const mySlot = getMySlot(session);
  for (let ov = cur.overall; ov <= TOTAL_PICKS; ov++) {
    if (getPickMeta(ov, TEAM_COUNT).slot === mySlot) {
      return ov - cur.overall;
    }
  }
  return null;
}

// =========================================================================
// Persistence & Sync Snapshot
// =========================================================================

function serializeLiveState() {
  return {
    draftOrder: state.live.draftOrder,
    picks: state.live.pickHistory.map((h) => ({
      overall: h.overall,
      round: h.round,
      pickInRound: h.pickInRound,
      slot: h.slot,
      teamName: h.teamName,
      playerId: h.player.id,
    })),
  };
}

function hydrateLiveState(snapshot) {
  if (!snapshot) return;
  if (Array.isArray(snapshot.draftOrder) && snapshot.draftOrder.length === TEAM_COUNT) {
    state.live.draftOrder = [...snapshot.draftOrder];
  }
  if (Array.isArray(snapshot.picks)) {
    const restored = [];
    for (const item of snapshot.picks) {
      const p = state.playerById.get(String(item.playerId));
      if (!p) continue;
      restored.push({
        overall: item.overall,
        round: item.round,
        pickInRound: item.pickInRound,
        slot: item.slot,
        teamName: item.teamName,
        player: p,
      });
    }
    state.live.pickHistory = restored;
  }
}

function getEffectiveRivalPersonas() {
  const merged = {};
  for (const [tn, base] of Object.entries(RIVAL_PERSONAS)) {
    merged[tn] = { ...base, ...(state.rivalOverrides[tn] || {}) };
  }
  return merged;
}

function loadStrategiesLocal() {
  try {
    const myRaw = localStorage.getItem(MY_STRATEGY_STORAGE_KEY);
    if (myRaw) state.myStrategy = { ...DEFAULT_MY_STRATEGY, ...JSON.parse(myRaw) };
    const rivRaw = localStorage.getItem(RIVAL_STRATEGY_STORAGE_KEY);
    if (rivRaw) state.rivalOverrides = JSON.parse(rivRaw) || {};
  } catch {
    // ignore malformed local strategy state
  }
}

function saveStrategiesLocal() {
  try {
    localStorage.setItem(MY_STRATEGY_STORAGE_KEY, JSON.stringify(state.myStrategy));
    localStorage.setItem(RIVAL_STRATEGY_STORAGE_KEY, JSON.stringify(state.rivalOverrides));
  } catch {
    // ignore storage quota errors
  }
}

function saveLiveStateLocal() {
  try {
    localStorage.setItem(LIVE_STORAGE_KEY, JSON.stringify(serializeLiveState()));
  } catch {
    // ignore storage quota errors
  }
}

function loadLiveStateLocal() {
  try {
    const raw = localStorage.getItem(LIVE_STORAGE_KEY);
    if (!raw) return;
    hydrateLiveState(JSON.parse(raw));
  } catch {
    // ignore malformed local state
  }
}

function broadcastLiveSnapshot() {
  if (state.mode !== "live") return;
  saveLiveStateLocal();
  liveSync?.broadcastState(serializeLiveState());
}

// =========================================================================
// Core Draft Pick / Undo Actions
// =========================================================================

const NFL_DST_CITY_TO_ABBR = {
  arizona: "ARI",
  atlanta: "ATL",
  baltimore: "BAL",
  buffalo: "BUF",
  carolina: "CAR",
  chicago: "CHI",
  cincinnati: "CIN",
  cleveland: "CLE",
  dallas: "DAL",
  denver: "DEN",
  detroit: "DET",
  greenbay: "GB",
  houston: "HOU",
  indianapolis: "IND",
  jacksonville: "JAX",
  kansascity: "KC",
  lasvegas: "LV",
  losangeleschargers: "LAC",
  lachargers: "LAC",
  losangelesrams: "LAR",
  larams: "LAR",
  miami: "MIA",
  minnesota: "MIN",
  newengland: "NE",
  neworleans: "NO",
  newyorkgiants: "NYG",
  nygiants: "NYG",
  newyorkjets: "NYJ",
  nyjets: "NYJ",
  philadelphia: "PHI",
  pittsburgh: "PIT",
  sanfrancisco: "SF",
  seattle: "SEA",
  tampabay: "TB",
  tennessee: "TEN",
  washington: "WSH",
};

function findPlayerByFuzzyName(rawName) {
  const norm = normalizeName(rawName);
  if (!norm) return null;
  if (state.playerByNormName.has(norm)) return state.playerByNormName.get(norm);

  // D/ST city / abbreviation fallback (e.g. "Pittsburgh D/ST", "PIT D/ST", "Washington Commanders")
  const rawLower = String(rawName || "").toLowerCase();
  if (/\b(d\/st|dst|defense|def)\b/.test(rawLower)) {
    const stripped = normalizeName(rawLower.replace(/\b(d\/st|dst|defense|def)\b/g, ""));
    if (stripped) {
      for (const p of state.players) {
        if (p.position !== "D/ST") continue;
        const pTeamNorm = normalizeName(p.proTeam);
        const pMascotNorm = normalizeName(p.name.replace(/d\/st/i, ""));
        if (
          stripped === pTeamNorm ||
          (pTeamNorm === "wsh" && stripped === "was") ||
          stripped.includes(pMascotNorm) ||
          pMascotNorm.includes(stripped)
        ) {
          return p;
        }
      }
      for (const [cityKey, abbr] of Object.entries(NFL_DST_CITY_TO_ABBR)) {
        if (stripped.includes(cityKey)) {
          const hit = state.players.find(
            (p) => p.position === "D/ST" && (p.proTeam === abbr || (abbr === "WSH" && p.proTeam === "WAS"))
          );
          if (hit) return hit;
        }
      }
    }
  }

  // Fallback substring match for punctuation or suffix differences
  for (const [k, p] of state.playerByNormName.entries()) {
    if (k.includes(norm) || norm.includes(k)) return p;
  }
  return null;
}

function recordPick(player, { forceTeamName = null, silent = false } = {}) {
  const sess = activeSession();
  const cur = getCurrentPickMeta(sess);
  if (cur.complete || !player) return false;
  if (getTakenIdSet(sess).has(player.id)) return false;

  const teamName = forceTeamName || cur.teamName;
  sess.pickHistory.push({
    overall: cur.overall,
    round: cur.round,
    pickInRound: cur.pickInRound,
    slot: cur.slot,
    teamName,
    player,
  });

  if (state.selectedPlayerId === player.id) {
    closeDrawer();
  }

  if (state.mode === "live") {
    broadcastLiveSnapshot();
    if (!silent) checkLiveTurnChimes();
  } else {
    // Reset timer for next turn in Sim Mode
    state.sim.remainingSec = state.sim.clockSec;
    state.sim.timerPickOverall = null;
    state.sim.warnPlayedForPick = null;
  }

  renderAll();

  // Check if draft just finished
  if (sess.pickHistory.length >= TOTAL_PICKS) {
    if (state.mode === "sim") {
      stopSimTimers();
      state.sim.running = false;
      updateSimControlsUI();
      openGradeModal();
    }
  } else if (state.mode === "sim" && state.sim.running) {
    scheduleNextSimStep();
  }

  return true;
}

function undoLastPick() {
  const sess = activeSession();
  if (!sess.pickHistory.length) return;
  if (state.mode === "sim") {
    pauseSim();
  }
  sess.pickHistory.pop();
  if (state.mode === "live") {
    broadcastLiveSnapshot();
  }
  renderAll();
}

function checkLiveTurnChimes() {
  const away = computePicksUntilMyTurn(state.live);
  if (away === 0) playOnClockChime();
  else if (away === 2) playOnDeckChime();
}

// =========================================================================
// ESPN Companion Extension Incoming Handlers
// =========================================================================

function handleExtensionPick(msg) {
  if (state.mode !== "live") return;
  const player = findPlayerByFuzzyName(msg.playerName);
  if (!player) {
    console.warn("[WarRoom] Extension pick unmatched:", msg.playerName);
    return;
  }
  if (getTakenIdSet(state.live).has(player.id)) return;
  // Optional matched team name from ESPN message
  let matchedTeam = null;
  if (msg.teamName) {
    const tnNorm = normalizeName(msg.teamName);
    matchedTeam = ALL_TEAM_NAMES.find(
      (t) => normalizeName(t) === tnNorm || normalizeName(t).includes(tnNorm) || tnNorm.includes(normalizeName(t))
    );
  }
  recordPick(player, { forceTeamName: matchedTeam || null });
}

function handleExtensionDraftOrder(scrapedOrder) {
  if (!Array.isArray(scrapedOrder) || scrapedOrder.length !== TEAM_COUNT) return;
  const mapped = [];
  const used = new Set();
  for (const raw of scrapedOrder) {
    const norm = normalizeName(raw);
    const match = ALL_TEAM_NAMES.find(
      (t) => !used.has(t) && (normalizeName(t) === norm || normalizeName(t).includes(norm) || norm.includes(normalizeName(t)))
    );
    if (match) {
      mapped.push(match);
      used.add(match);
    }
  }
  // Fill any unmatched slots with remaining league teams
  for (const t of ALL_TEAM_NAMES) {
    if (!used.has(t)) mapped.push(t);
  }
  if (mapped.length === TEAM_COUNT) {
    state.live.draftOrder = mapped;
    broadcastLiveSnapshot();
    renderAll();
  }
}

// =========================================================================
// Sim / Training Engine Loop
// =========================================================================

function initSimMock({ resetOrder = true } = {}) {
  stopSimTimers();
  state.sim.running = false;
  state.sim.pickHistory = [];
  state.sim.clockSec = Number($("simClockSelect").value) || 0;
  state.sim.remainingSec = state.sim.clockSec;
  state.sim.pace = $("simPaceSelect").value || "burst";
  state.sim.warnPlayedForPick = null;
  state.sim.onClockPlayedForPick = null;
  state.sim.onDeckPlayedForPick = null;
  state.sim.timerPickOverall = null;

  if (resetOrder) {
    const slotChoice = $("simSlotSelect").value;
    const mySlotIdx =
      slotChoice === "random" ? Math.floor(Math.random() * TEAM_COUNT) : Math.max(0, Math.min(7, Number(slotChoice) - 1));
    const rivals = ALL_TEAM_NAMES.filter((t) => t !== MY_TEAM_NAME);
    // Fisher-Yates shuffle rivals
    for (let i = rivals.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rivals[i], rivals[j]] = [rivals[j], rivals[i]];
    }
    const order = [];
    let rIdx = 0;
    for (let s = 0; s < TEAM_COUNT; s++) {
      if (s === mySlotIdx) order.push(MY_TEAM_NAME);
      else order.push(rivals[rIdx++]);
    }
    state.sim.draftOrder = order;
  }

  // Build consistent per-mock noisy ADP boards for all 7 rival personas
  const effPersonas = getEffectiveRivalPersonas();
  state.sim.noisyAdpByTeam = new Map();
  for (const tn of state.sim.draftOrder) {
    if (tn === MY_TEAM_NAME) continue;
    const persona = effPersonas[tn];
    if (persona) {
      state.sim.noisyAdpByTeam.set(tn, buildPersonaNoisyAdp(persona, state.players));
    }
  }

  updateSimControlsUI();
  renderAll();
}

function stopSimTimers() {
  if (state.sim.rivalTimeoutId) {
    clearTimeout(state.sim.rivalTimeoutId);
    state.sim.rivalTimeoutId = null;
  }
  if (state.sim.clockIntervalId) {
    clearInterval(state.sim.clockIntervalId);
    state.sim.clockIntervalId = null;
  }
}

function startSim() {
  if (state.sim.pickHistory.length >= TOTAL_PICKS) {
    initSimMock({ resetOrder: false });
  }
  state.sim.clockSec = Number($("simClockSelect").value) || 0;
  state.sim.pace = $("simPaceSelect").value || "burst";
  if (state.sim.remainingSec <= 0 && state.sim.clockSec > 0) {
    state.sim.remainingSec = state.sim.clockSec;
  }
  state.sim.running = true;
  updateSimControlsUI();
  scheduleNextSimStep();
}

function pauseSim() {
  stopSimTimers();
  state.sim.running = false;
  updateSimControlsUI();
  renderTopbar();
}

function scheduleNextSimStep() {
  stopSimTimers();
  if (state.mode !== "sim" || !state.sim.running) return;

  const cur = getCurrentPickMeta(state.sim);
  if (cur.complete) {
    state.sim.running = false;
    updateSimControlsUI();
    openGradeModal();
    return;
  }

  const away = computePicksUntilMyTurn(state.sim);
  if (away === 2 && state.sim.onDeckPlayedForPick !== cur.overall) {
    state.sim.onDeckPlayedForPick = cur.overall;
    playOnDeckChime();
  }

  if (cur.teamName === MY_TEAM_NAME) {
    // User's turn!
    if (state.sim.onClockPlayedForPick !== cur.overall) {
      state.sim.onClockPlayedForPick = cur.overall;
      playOnClockChime();
    }
    if (state.sim.clockSec > 0) {
      if (state.sim.timerPickOverall !== cur.overall) {
        state.sim.remainingSec = state.sim.clockSec;
        state.sim.timerPickOverall = cur.overall;
      }
      renderTopbar();
      state.sim.clockIntervalId = setInterval(() => {
        if (!state.sim.running || state.mode !== "sim") return;
        state.sim.remainingSec -= 1;
        if (state.sim.remainingSec === 15 && state.sim.warnPlayedForPick !== cur.overall) {
          state.sim.warnPlayedForPick = cur.overall;
          playWarningChime();
        }
        renderTopbar();
        if (state.sim.remainingSec <= 0) {
          // Time expired -> auto-pick #1 player on our Strategy Board
          const top = state.lastRanking?.ranked?.[0]?.player;
          if (top) recordPick(top);
        }
      }, 1000);
    }
  } else {
    // Rival's turn! Pick delay based on pace setting
    let delayMs = 1200;
    if (state.sim.pace === "instant") {
      delayMs = 60;
    } else if (state.sim.pace === "burst") {
      // Simulate real ESPN draft bursts (several teams picking within 0.8s - 2.6s)
      delayMs = 750 + Math.floor(Math.random() * 1850);
    } else {
      delayMs = 2400 + Math.floor(Math.random() * 3400);
    }

    state.sim.rivalTimeoutId = setTimeout(() => {
      if (!state.sim.running || state.mode !== "sim") return;
      executeRivalSimPick();
    }, delayMs);
  }
}

function executeRivalSimPick() {
  const cur = getCurrentPickMeta(state.sim);
  if (cur.complete || cur.teamName === MY_TEAM_NAME) return;
  const taken = getTakenIdSet(state.sim);
  const avail = state.players.filter((p) => !taken.has(p.id));
  if (!avail.length) return;

  const rosters = getRostersByTeam(state.sim);
  const effPersonas = getEffectiveRivalPersonas();
  const persona = effPersonas[cur.teamName] || Object.values(effPersonas)[0];
  const noisyMap = state.sim.noisyAdpByTeam.get(cur.teamName);
  const pick = chooseRivalPick(
    persona,
    cur.round,
    cur.overall,
    cur.slot,
    rosters[cur.teamName] || [],
    avail,
    noisyMap
  );
  if (pick) recordPick(pick);
}

function rewindToMyPreviousTurn() {
  if (state.mode !== "sim") return;
  pauseSim();
  const hist = state.sim.pickHistory;
  if (!hist.length) return;
  // Pop until we remove the user's most recent pick
  while (hist.length > 0) {
    const popped = hist.pop();
    if (popped.teamName === MY_TEAM_NAME) break;
  }
  state.sim.remainingSec = state.sim.clockSec;
  state.sim.timerPickOverall = null;
  renderAll();
}

function autoFinishAndGradeSim() {
  if (state.mode !== "sim") return;
  pauseSim();
  const mySlot = getMySlot(state.sim);

  while (state.sim.pickHistory.length < TOTAL_PICKS) {
    const cur = getCurrentPickMeta(state.sim);
    const taken = getTakenIdSet(state.sim);
    const avail = state.players.filter((p) => !taken.has(p.id));
    if (!avail.length) break;

    const rosters = getRostersByTeam(state.sim);
    const effPersonas = getEffectiveRivalPersonas();
    let pick = null;
    if (cur.teamName === MY_TEAM_NAME) {
      const res = rankBoard({
        availablePlayers: avail,
        myRoster: rosters[MY_TEAM_NAME] || [],
        allDraftedPlayers: state.sim.pickHistory.map((h) => h.player),
        rostersByTeam: rosters,
        pickHistory: state.sim.pickHistory,
        overallPick: cur.overall,
        mySlot,
        teamCount: TEAM_COUNT,
        strategyConfig: state.myStrategy,
      });
      pick = res.ranked[0]?.player || avail[0];
    } else {
      const persona = effPersonas[cur.teamName] || Object.values(effPersonas)[0];
      const noisyMap = state.sim.noisyAdpByTeam.get(cur.teamName);
      pick = chooseRivalPick(
        persona,
        cur.round,
        cur.overall,
        cur.slot,
        rosters[cur.teamName] || [],
        avail,
        noisyMap
      );
    }
    if (!pick) break;
    state.sim.pickHistory.push({
      overall: cur.overall,
      round: cur.round,
      pickInRound: cur.pickInRound,
      slot: cur.slot,
      teamName: cur.teamName,
      player: pick,
    });
  }

  renderAll();
  openGradeModal();
}

function updateSimControlsUI() {
  const btn = $("btnSimStartPause");
  if (!btn) return;
  if (state.sim.running) {
    btn.textContent = "⏸ Pause";
    btn.classList.remove("btn-primary");
    btn.classList.add("btn-active");
  } else {
    btn.textContent = state.sim.pickHistory.length > 0 && state.sim.pickHistory.length < TOTAL_PICKS ? "▶ Resume" : "▶ Start Mock";
    btn.classList.add("btn-primary");
    btn.classList.remove("btn-active");
  }
}

// =========================================================================
// Rendering Engine
// =========================================================================

function recomputeBoard() {
  const sess = activeSession();
  const cur = getCurrentPickMeta(sess);
  const mySlot = getMySlot(sess);
  const taken = getTakenIdSet(sess);
  const avail = state.players.filter((p) => !taken.has(p.id));
  const rosters = getRostersByTeam(sess);

  const ranking = rankBoard({
    availablePlayers: avail,
    myRoster: rosters[MY_TEAM_NAME] || [],
    allDraftedPlayers: sess.pickHistory.map((h) => h.player),
    rostersByTeam: rosters,
    pickHistory: sess.pickHistory,
    overallPick: Math.min(cur.overall, TOTAL_PICKS),
    mySlot,
    teamCount: TEAM_COUNT,
    strategyConfig: state.myStrategy,
  });

  const skipSnipe =
    state.mode === "sim" &&
    state.sim.running &&
    state.sim.pace === "instant" &&
    cur.teamName !== MY_TEAM_NAME;

  if (skipSnipe) {
    state.lastRanking = ranking;
    state.lastSnipeMap = new Map();
    state.lastUpcoming = [];
    return;
  }

  const top18 = ranking.ranked.slice(0, 18);
  const { snipeMap, upcoming, adaptedPersonas } = computeSnipeRisks({
    topCandidates: top18,
    availablePlayers: avail,
    draftOrder: sess.draftOrder,
    rostersByTeam: rosters,
    pickHistory: sess.pickHistory,
    rivalPersonasMap: getEffectiveRivalPersonas(),
    enableAdaptation: state.myStrategy.enableBayesianAdaptation,
    currentOverall: Math.min(cur.overall, TOTAL_PICKS),
    mySlot,
    iterations: 120,
  });

  state.lastRanking = ranking;
  state.lastSnipeMap = snipeMap;
  state.lastUpcoming = upcoming;
  state.lastAdaptedPersonas = adaptedPersonas || new Map();
}

function renderAll() {
  if (!state.players.length) return;
  recomputeBoard();
  renderTopbar();
  renderTicker();
  renderBoard();
  renderMyRoster();
  renderRivalsPanel();
  if (state.selectedPlayerId) {
    renderRationaleDrawer(state.selectedPlayerId);
  }
}

function renderTicker() {
  const track = $("tickerTrack");
  if (!track) return;
  const sess = activeSession();
  if (!sess.pickHistory.length) {
    track.innerHTML = `<span class="player-meta">Waiting for pick 1.01...</span>`;
    return;
  }
  const recent = sess.pickHistory.slice(-12).reverse();
  track.innerHTML = recent
    .map((h, idx) => {
      const isMe = h.teamName === MY_TEAM_NAME;
      const shortTeam = isMe ? "Capybaras" : RIVAL_PERSONAS[h.teamName]?.shortName || h.teamName;
      const cls = isMe ? "ticker-pill is-me" : idx === 0 ? "ticker-pill latest" : "ticker-pill";
      return `
        <span class="${cls}">
          <span class="player-meta">${h.round}.${String(h.pickInRound).padStart(2, "0")}</span>
          <span class="pos-badge ${posBadgeClass(h.player.position)}">${escapeHtml(h.player.position)}</span>
          <strong>${escapeHtml(h.player.name)}</strong>
          <span class="player-meta">· ${escapeHtml(shortTeam)}</span>
        </span>
      `;
    })
    .join("");
  track.scrollLeft = 0;
}

function renderTopbar() {
  const sess = activeSession();
  const cur = getCurrentPickMeta(sess);
  const away = computePicksUntilMyTurn(sess);

  // Sync status badge
  const dot = $("syncDot");
  const badge = $("syncBadge");
  if (state.mode === "sim") {
    badge.textContent = "Sim Training";
    dot.style.background = "var(--blue)";
    dot.style.boxShadow = "0 0 10px var(--blue)";
  } else if (state.syncStatus.isMirrorClient) {
    badge.textContent = "📱 Phone Mirror Live";
    dot.style.background = "var(--accent)";
    dot.style.boxShadow = "0 0 10px var(--accent)";
  } else if (state.syncStatus.extensionConnected) {
    const peers = state.syncStatus.phonePeersCount > 0 ? ` + ${state.syncStatus.phonePeersCount}📱` : "";
    badge.textContent = `ESPN Live Sync${peers}`;
    dot.style.background = "var(--accent)";
    dot.style.boxShadow = "0 0 10px var(--accent)";
  } else if (state.syncStatus.phonePeersCount > 0) {
    badge.textContent = `Manual + ${state.syncStatus.phonePeersCount}📱`;
    dot.style.background = "var(--amber)";
    dot.style.boxShadow = "0 0 10px var(--amber)";
  } else {
    badge.textContent = "Manual / Ready";
    dot.style.background = "var(--amber)";
    dot.style.boxShadow = "0 0 8px var(--amber)";
  }

  // Pick Counter
  const pickPill = $("pickCounterPill");
  if (cur.complete) {
    pickPill.textContent = "DRAFT COMPLETE (128/128)";
  } else {
    const pkStr = String(cur.pickInRound).padStart(2, "0");
    pickPill.textContent = `Rd ${cur.round}.${pkStr} · #${cur.overall}`;
  }

  // Turn Status Pill
  const turnPill = $("turnStatusPill");
  turnPill.className = "pill";
  if (cur.complete) {
    turnPill.textContent = "FINISHED";
  } else if (away === 0) {
    turnPill.textContent = "🟢 ON THE CLOCK";
    turnPill.classList.add("pill-onclock");
  } else if (away <= 2) {
    turnPill.textContent = `🟡 ON DECK (${away} pick${away === 1 ? "" : "s"} away)`;
    turnPill.classList.add("pill-ondeck");
  } else {
    const shortTeam = RIVAL_PERSONAS[cur.teamName]?.shortName || cur.teamName;
    turnPill.textContent = `${shortTeam} picking (${away} away)`;
  }

  // Timer Pill
  const timerPill = $("timerPill");
  timerPill.className = "pill pill-timer";
  if (state.mode === "sim") {
    if (state.sim.clockSec === 0) {
      timerPill.textContent = "∞ Untimed";
    } else if (!state.sim.running) {
      timerPill.textContent = `⏸ ${state.sim.remainingSec}s`;
    } else if (cur.teamName !== MY_TEAM_NAME) {
      timerPill.textContent = "Rival...";
    } else {
      timerPill.textContent = `⏱ ${state.sim.remainingSec}s`;
      if (state.sim.remainingSec <= 10) timerPill.classList.add("urgent");
      else if (state.sim.remainingSec <= 20) timerPill.classList.add("warn");
    }
  } else {
    timerPill.textContent = `Slot 1.0${getMySlot(state.live)}`;
  }

  // Mode buttons & Sim Strip visibility
  $("btnModeLive").classList.toggle("btn-active", state.mode === "live");
  $("btnModeSim").classList.toggle("btn-active", state.mode === "sim");
  $("simStrip").classList.toggle("hidden", state.mode !== "sim");
  $("btnUndo").disabled = sess.pickHistory.length === 0;
}

function getMandatoryFilterState() {
  const ranking = state.lastRanking;
  const positions = ranking?.mandatoryFilterPositions || [];
  const lockKey = positions.length ? `${ranking.round}:${positions.join(",")}` : null;
  const overridden = Boolean(lockKey && state.mandatoryFilterOverrideKey === lockKey);
  const active = Boolean(lockKey && !overridden && state.posFilter === "ALL" && !state.searchQuery.trim());
  return { positions, lockKey, overridden, active };
}

function setPosFilter(pos) {
  state.posFilter = pos;
  const filtersEl = $("posFilters");
  if (filtersEl) {
    for (const b of filtersEl.querySelectorAll("button[data-pos]")) {
      b.classList.toggle("btn-active", b.dataset.pos === pos);
    }
  }
  renderBoard();
}

function getFilteredRankedItems() {
  const allRanked = state.lastRanking?.ranked || [];
  const q = state.searchQuery.trim().toLowerCase();
  const pos = state.posFilter;
  const mandatory = getMandatoryFilterState();

  return allRanked.filter((item) => {
    if (mandatory.active && !mandatory.positions.includes(item.player.position)) return false;
    if (pos !== "ALL" && item.player.position !== pos) return false;
    if (!q) return true;
    const p = item.player;
    return (
      p.name.toLowerCase().includes(q) ||
      p.proTeam.toLowerCase().includes(q) ||
      p.position.toLowerCase().includes(q)
    );
  });
}

function renderBoardGuidance() {
  const container = $("boardGuidance");
  const ranking = state.lastRanking;
  const sess = activeSession();
  const cur = getCurrentPickMeta(sess);

  // Sync recommended target / optimal / urgent highlights on position filter buttons
  const onesieWin = ranking?.onesieWindows;
  const targetPos = ranking?.targetPositions;
  const targetByPos = new Map((targetPos?.targets || []).map((t) => [t.pos, t]));
  const optimalSet = new Set(onesieWin?.optimalPositions || []);
  const urgentSet = new Set(
    [onesieWin?.te, onesieWin?.qb, onesieWin?.dst, onesieWin?.k]
      .filter((w) => w && w.status === "urgent")
      .map((w) => w.pos)
  );
  const filtersEl = $("posFilters");
  if (filtersEl) {
    for (const b of filtersEl.querySelectorAll("button[data-pos]")) {
      const p = b.dataset.pos;
      b.classList.remove(
        "pos-urgent",
        "pos-optimal",
        "pos-target-primary",
        "pos-target-secondary",
        "pos-target-emerald",
        "pos-target-amber"
      );
      b.title = "";
      if (cur.complete || p === "ALL") continue;

      if (targetPos && !targetPos.isLimitedSet) {
        const t = targetByPos.get(p);
        if (t) {
          if (t.priority === "urgent") {
            b.classList.add("pos-urgent");
          } else if (t.priority === "primary") {
            b.classList.add("pos-target-primary");
          } else if (t.tone === "purple") {
            b.classList.add("pos-optimal");
          } else if (t.tone === "emerald") {
            b.classList.add("pos-target-emerald");
          } else if (t.tone === "amber") {
            b.classList.add("pos-target-amber");
          } else {
            b.classList.add("pos-target-secondary");
          }
          const tierWord = t.priority === "urgent" ? "Urgent target" : t.priority === "primary" ? "Recommended target" : "Secondary target";
          b.title = `${tierWord} (${t.tag}): ${t.reason}`;
        }
      } else {
        // Limited mandatory set (e.g. Rd 15 D/ST, Rd 16 K, must-fill): keep urgent/optimal cues on mandatory positions
        const isUrg = urgentSet.has(p);
        const isOpt = optimalSet.has(p);
        if (isUrg) {
          b.classList.add("pos-urgent");
          b.title = `Urgent target window for ${p} this round`;
        } else if (isOpt) {
          b.classList.add("pos-optimal");
          b.title = `Optimal strategy round to draft ${p}`;
        }
      }
    }
  }

  if (!container) return;
  if (!ranking || cur.complete) {
    container.innerHTML = "";
    container.classList.add("hidden");
    return;
  }

  const blocks = [];

  // 1. Late-round mandatory auto-filter banner (e.g. Rd 15/16 D/ST & K)
  const mandatory = getMandatoryFilterState();
  if (mandatory.positions.length > 0) {
    const posListStr = mandatory.positions.join(" & ");
    const slotsLeft = ranking.missingMandatory.length;
    const rdsLeft = ranking.roundsLeft;
    if (mandatory.active) {
      blocks.push(`
        <div class="guidance-banner guidance-blue">
          <div class="guidance-text">
            <strong>🎯 Rd ${ranking.round} Mandatory Fill:</strong> Board filtered to <strong>${escapeHtml(posListStr)}</strong>
            <span class="player-meta">(${slotsLeft} open starter${slotsLeft === 1 ? "" : "s"} · ${rdsLeft} rd${rdsLeft === 1 ? "" : "s"} left)</span>
          </div>
          <button class="btn btn-sm" data-guidance-action="override-mandatory">Show All</button>
        </div>
      `);
    } else if (mandatory.overridden) {
      blocks.push(`
        <div class="guidance-banner guidance-muted">
          <div class="guidance-text">
            <strong>🎯 Rd ${ranking.round} Mandatory Fill:</strong> Still need <strong>${escapeHtml(posListStr)}</strong>
          </div>
          <button class="btn btn-sm btn-active" data-guidance-action="reapply-mandatory">Filter to ${escapeHtml(mandatory.positions.join("/"))}</button>
        </div>
      `);
    }
  }

  // 1b. Recommended Target Positions strip (shown whenever there is NOT a limited mandatory position set)
  if (targetPos && !targetPos.isLimitedSet && targetPos.targets.length > 0) {
    const targetPillsHtml = targetPos.targets
      .map((t) => {
        const icon = t.priority === "urgent" ? "🔥" : t.priority === "primary" ? "★" : "◆";
        const isFiltered = state.posFilter === t.pos;
        const prioCls = `target-pill-${t.priority}`;
        const toneCls = `target-tone-${t.tone || "emerald"}`;
        return `
          <button type="button" class="target-pill ${prioCls} ${toneCls} ${isFiltered ? "is-filtered" : ""}" data-guidance-pos="${escapeHtml(t.pos)}" title="${escapeHtml(t.reason)}">
            <span class="target-pill-pos">${icon} ${escapeHtml(t.pos)}</span>
            <span class="target-pill-tag">${escapeHtml(t.tag)}</span>
          </button>
        `;
      })
      .join("");

    blocks.push(`
      <div class="target-strip">
        <div class="target-strip-head">
          <span class="onesie-strip-label target-strip-label">🎯 TARGET NOW</span>
          <span class="target-phase-tag">${escapeHtml(targetPos.phaseLabel)}</span>
        </div>
        <div class="target-pills">${targetPillsHtml}</div>
      </div>
    `);
  }

  // 2. Early QB Hoarding Alert banner (only when we haven't drafted a QB1 yet)
  const qbHoard = ranking.qbHoardStatus;
  if (qbHoard && ranking.posCounts.QB === 0 && qbHoard.level !== "none") {
    if (qbHoard.level === "critical") {
      blocks.push(`
        <div class="guidance-banner guidance-rose">
          <div class="guidance-text">
            <strong>🚨 QB Hoarding Surge — Take QB1 Now!</strong>
            <div class="player-meta">${escapeHtml(qbHoard.summary)}</div>
          </div>
          <button class="btn btn-sm btn-danger" data-guidance-pos="QB">Show QBs</button>
        </div>
      `);
    } else if (qbHoard.level === "warning") {
      blocks.push(`
        <div class="guidance-banner guidance-amber">
          <div class="guidance-text">
            <strong>⚠️ QB Hoarding Starting — Target QB1 Soon</strong>
            <div class="player-meta">${escapeHtml(qbHoard.summary)}</div>
          </div>
          <button class="btn btn-sm" data-guidance-pos="QB">Show QBs</button>
        </div>
      `);
    } else if (qbHoard.level === "watch") {
      blocks.push(`
        <div class="guidance-banner guidance-watch">
          <div class="guidance-text">
            <strong>👀 QB Run Watch:</strong> <span class="player-meta">${escapeHtml(qbHoard.summary)}</span>
          </div>
        </div>
      `);
    }
  }

  // 3. Optimal Onesie Round Indicator pills (TE, QB, plus Rd 15/16 D/ST & K)
  if (onesieWin) {
    const items = [onesieWin.te, onesieWin.qb, onesieWin.dst, onesieWin.k].filter(Boolean);
    const pillsHtml = items
      .map((w) => {
        if (w.status === "filled") {
          return `<span class="onesie-pill onesie-filled" title="${escapeHtml(w.detail)}">✓ ${escapeHtml(w.pos)}</span>`;
        }
        const isActive = w.status === "optimal" || w.status === "urgent" || w.status === "exception";
        const icon = w.status === "urgent" ? "🔥" : isActive ? "★" : "⏳";
        const cls = isActive ? `onesie-pill onesie-active onesie-${w.tone}` : "onesie-pill onesie-wait";
        return `<button type="button" class="${cls}" data-guidance-pos="${escapeHtml(w.pos)}" title="${escapeHtml(w.detail)}">${icon} ${escapeHtml(w.label)}</button>`;
      })
      .join("");

    if (pillsHtml) {
      blocks.push(`
        <div class="onesie-strip">
          <span class="onesie-strip-label">ONESIE WINDOW</span>
          <div class="onesie-pills">${pillsHtml}</div>
        </div>
      `);
    }
  }

  container.innerHTML = blocks.join("");
  container.classList.toggle("hidden", blocks.length === 0);
}

function renderBoard() {
  renderBoardGuidance();
  const container = $("boardList");
  const sess = activeSession();
  const cur = getCurrentPickMeta(sess);
  const isMyTurn = !cur.complete && cur.teamName === MY_TEAM_NAME;

  const filtered = getFilteredRankedItems();
  const displayItems = filtered.slice(0, state.searchQuery.trim() ? 60 : 45);

  if (!displayItems.length) {
    container.innerHTML = `<div style="padding:20px; color:var(--muted);">No available players match your filter.</div>`;
    return;
  }

  // Build rank index map & Top 3 Strategy Fits map from overall ranking
  const globalRankMap = new Map();
  state.lastRanking.ranked.forEach((it, idx) => globalRankMap.set(it.player.id, idx + 1));
  const topFitMap = new Map((state.lastRanking?.topFits || []).map((f) => [f.playerId, f]));

  const showTop3Sections =
    !cur.complete &&
    state.posFilter === "ALL" &&
    !state.searchQuery.trim() &&
    displayItems.length > 0;
  const topSectionSub = state.lastRanking?.targetPositions?.phaseLabel
    ? `Best fits · ${state.lastRanking.targetPositions.phaseLabel}`
    : `Best strategy fits · Rd ${state.lastRanking?.round || 1}`;

  const chunks = [];
  displayItems.forEach((item, idx) => {
    if (showTop3Sections && idx === 0) {
      chunks.push(`
        <div class="board-section-header top-fits-header">
          <span>★ TOP 3 STRATEGY FITS</span>
          <span class="player-meta">${escapeHtml(topSectionSub)}</span>
        </div>
      `);
    }
    if (showTop3Sections && idx === 3) {
      chunks.push(`
        <div class="board-section-header next-board-header">
          <span>NEXT ON STRATEGY BOARD</span>
          <span class="player-meta">${filtered.length - 3} more available</span>
        </div>
      `);
    }

    const p = item.player;
    const gRank = globalRankMap.get(p.id) || 0;
    const topFit = !cur.complete ? topFitMap.get(p.id) : null;
    const snipe = state.lastSnipeMap.get(p.id);
    const isSelected = state.selectedPlayerId === p.id;

    // Render signal chips + snipe badge
    const chipsHtml = [];
    for (const ch of item.chips.slice(0, 3)) {
      chipsHtml.push(`<span class="chip chip-${ch.tone}">${escapeHtml(ch.text)}</span>`);
    }
    if (snipe && snipe.picksBetween > 0) {
      if (snipe.snipePct >= 70) {
        chipsHtml.push(
          `<span class="chip chip-rose" title="Monte Carlo risk before your next turn">🔥 ${snipe.snipePct}% Snipe${snipe.topThreat ? ` (${escapeHtml(snipe.topThreat)})` : ""}</span>`
        );
      } else if (snipe.snipePct >= 35) {
        chipsHtml.push(
          `<span class="chip chip-amber" title="Monte Carlo risk before your next turn">⚡ ${snipe.snipePct}% Risk${snipe.topThreat ? ` (${escapeHtml(snipe.topThreat)})` : ""}</span>`
        );
      } else if (snipe.snipePct <= 15 && gRank <= 12) {
        chipsHtml.push(
          `<span class="chip chip-muted" title="Likely survives to your next pick">🛡 ${snipe.survivalPct}% Survives</span>`
        );
      }
    }

    // 1-tap action buttons
    let actionsHtml = "";
    if (!cur.complete) {
      if (state.mode === "sim") {
        if (isMyTurn) {
          actionsHtml = `<button class="btn btn-sm btn-primary" data-action="draft-me" data-pid="${p.id}">Draft</button>`;
        } else {
          actionsHtml = `<button class="btn btn-sm" disabled title="Wait for your turn in Sim Mode">Wait</button>`;
        }
      } else {
        // Live Mode: fast 1-tap Draft (Me) or X Taken
        if (isMyTurn) {
          actionsHtml = `
            <button class="btn btn-sm btn-primary" data-action="draft-me" data-pid="${p.id}" title="Draft for Cascavel Capybaras">Draft Me</button>
            <button class="btn btn-sm" data-action="mark-taken" data-pid="${p.id}" title="Mark taken by another team">✕</button>
          `;
        } else {
          actionsHtml = `
            <button class="btn btn-sm" data-action="mark-taken" data-pid="${p.id}" title="Mark drafted by ${escapeHtml(cur.teamName)}">✕ Taken</button>
            <button class="btn btn-sm btn-primary" data-action="draft-me" data-pid="${p.id}" title="Force draft for Me" style="opacity:0.78;">Me</button>
          `;
        }
      }
    }

    const bcTag = p.bcTier != null ? `T${p.bcTier}` : "—";
    const fpTag = p.fpRank ? ` · ${escapeHtml(p.fpRank)}` : "";
    const rowClasses = ["player-row"];
    if (topFit) rowClasses.push("top-fit", `top-fit-${topFit.rank}`);
    if (isSelected) rowClasses.push("selected");

    const fitBadgeHtml = topFit
      ? `<span class="fit-badge fit-badge-${topFit.rank}">${topFit.rank === 1 ? "★ BEST FIT" : `★ #${topFit.rank} FIT`}</span>`
      : "";
    const fitReasonHtml =
      topFit && topFit.fitSummary
        ? `<div class="top-fit-reason">${escapeHtml(topFit.fitSummary)}</div>`
        : "";

    chunks.push(`
      <div class="${rowClasses.join(" ")}" data-pid="${p.id}">
        <div class="rank-num ${topFit ? `top3 rank-fit-${topFit.rank}` : gRank <= 3 ? "top3" : ""}">#${gRank}</div>
        <div class="player-main">
          <div class="player-head">
            <span class="pos-badge ${posBadgeClass(p.position)}">${escapeHtml(p.position)}</span>
            <span class="player-name">${escapeHtml(p.name)}</span>
            ${fitBadgeHtml}
            <span class="player-meta">${escapeHtml(p.proTeam)} · Bye W${p.byeWeek || "?"} · ADP ${escapeHtml(p.adpFormatted)} · BC ${bcTag}${fpTag}</span>
          </div>
          ${fitReasonHtml}
          ${chipsHtml.length ? `<div class="chips-row">${chipsHtml.join("")}</div>` : ""}
        </div>
        <div class="row-actions">${actionsHtml}</div>
      </div>
    `);
  });

  container.innerHTML = chunks.join("");
}

function renderMyRoster() {
  const sess = activeSession();
  const myPicks = sess.pickHistory.filter((h) => h.teamName === MY_TEAM_NAME);
  const myRoster = myPicks.map((h) => h.player);
  $("rosterCountLabel").textContent = `${myRoster.length} / 16`;

  // Playbook Quotas & Dynamic Peak Bye Cluster (all bye weeks equally; QB+WR/TE stacks count as 2 core starters)
  const wrCount = myRoster.filter((p) => p.position === "WR").length;
  const rbCount = myRoster.filter((p) => p.position === "RB").length;
  const myPassCatcherTeams = new Set(
    myPicks.filter((h) => h.player.position === "WR" || h.player.position === "TE").map((h) => h.player.proTeam)
  );
  const coreStarterByes = {};
  for (const h of myPicks) {
    const pos = h.player.position;
    const isCoreStarter =
      pos === "RB" || pos === "WR" || pos === "TE" || (pos === "QB" && myPassCatcherTeams.has(h.player.proTeam));
    if (h.round <= 8 && isCoreStarter && h.player.byeWeek) {
      coreStarterByes[h.player.byeWeek] = (coreStarterByes[h.player.byeWeek] || 0) + 1;
    }
  }
  let peakByeWeek = null;
  let peakByeCount = 0;
  for (const [wk, cnt] of Object.entries(coreStarterByes)) {
    if (cnt > peakByeCount) {
      peakByeCount = cnt;
      peakByeWeek = wk;
    }
  }

  const curRound = getCurrentPickMeta(sess).round;
  const wrColor = curRound >= 5 && wrCount < 2 ? "var(--amber)" : "var(--accent)";
  const byeColor = peakByeCount >= 3 ? "var(--amber)" : "var(--text)";
  const byeLabel = peakByeCount >= 2 ? `W${peakByeWeek} (${peakByeCount} core)` : peakByeCount === 1 ? "Spread evenly" : "—";

  $("quotaGrid").innerHTML = `
    <div class="quota-card">
      <div class="player-meta">WR Core (Rd 5 ≥2 · Rd 7 ≥3)</div>
      <div class="quota-val" style="color:${wrColor}">${wrCount} WRs · ${rbCount} RBs</div>
    </div>
    <div class="quota-card">
      <div class="player-meta">Peak Core Bye Cluster (Info)</div>
      <div class="quota-val" style="color:${byeColor}">${byeLabel}</div>
    </div>
  `;

  // Assign players to ESPN starter slots (1QB, 2RB, 2WR, 1TE, 1FLEX, 1D/ST, 1K) + 7 Bench
  const slots = [
    { label: "QB", accept: ["QB"], pick: null },
    { label: "RB1", accept: ["RB"], pick: null },
    { label: "RB2", accept: ["RB"], pick: null },
    { label: "WR1", accept: ["WR"], pick: null },
    { label: "WR2", accept: ["WR"], pick: null },
    { label: "TE", accept: ["TE"], pick: null },
    { label: "FLEX", accept: ["RB", "WR", "TE"], pick: null },
    { label: "D/ST", accept: ["D/ST"], pick: null },
    { label: "K", accept: ["K"], pick: null },
  ];
  const bench = [];

  for (const h of myPicks) {
    const pos = h.player.position;
    const emptySlot = slots.find((s) => !s.pick && s.accept.includes(pos));
    if (emptySlot) emptySlot.pick = h;
    else bench.push(h);
  }
  while (bench.length < 7) bench.push(null);

  const allRows = [
    ...slots.map((s) => ({ tag: s.label, h: s.pick })),
    ...bench.map((h, i) => ({ tag: `BN${i + 1}`, h })),
  ];

  $("rosterSlots").innerHTML = allRows
    .map(({ tag, h }) => {
      if (!h) {
        return `
          <div class="roster-slot-row" style="opacity:0.45;">
            <span class="slot-tag">${tag}</span>
            <span class="player-meta" style="flex:1;">— Open —</span>
          </div>
        `;
      }
      const p = h.player;
      return `
        <div class="roster-slot-row">
          <span class="slot-tag">${tag}</span>
          <div style="flex:1; min-width:0; display:flex; align-items:center; gap:5px;">
            <span class="pos-badge ${posBadgeClass(p.position)}">${escapeHtml(p.position)}</span>
            <strong style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(p.name)}</strong>
            <span class="player-meta">${escapeHtml(p.proTeam)}</span>
          </div>
          <span class="player-meta">W${p.byeWeek || "?"} · R${h.round}</span>
        </div>
      `;
    })
    .join("");
}

function renderRivalsPanel() {
  const sess = activeSession();
  const cur = getCurrentPickMeta(sess);
  const leaguePos = state.lastRanking?.leagueDraftedPos || { QB: 0, TE: 0 };

  // Hoarding Tracker Bar (early QB hoarding detection + Rd 13-14 backup contingency)
  const qbHoard = state.lastRanking?.qbHoardStatus;
  let qbPillClass = "";
  let qbTag = "";
  if (qbHoard?.level === "critical" || leaguePos.QB >= 12) {
    qbPillClass = "alert-critical";
    qbTag = "🚨 SURGE";
  } else if (qbHoard?.level === "warning") {
    qbPillClass = "alert";
    qbTag = "⚠️ HOARDING";
  } else if (qbHoard?.level === "watch") {
    qbPillClass = "alert-watch";
    qbTag = "👀 WATCH";
  }
  const qbTitle = qbHoard?.summary || "Tracks QB run velocity, rival backup QBs, and remaining startable supply";
  const teAlert = leaguePos.TE >= 12 ? "alert" : "";
  $("hoardBar").innerHTML = `
    <div class="hoard-pill ${qbPillClass}" title="${escapeHtml(qbTitle)}">
      QBs: ${leaguePos.QB} ${qbTag}
    </div>
    <div class="hoard-pill ${teAlert}" title="Rd 13-14 backup contingency triggers at >= 12 TEs drafted">
      TEs: ${leaguePos.TE} ${teAlert ? "⚠️ HOARD" : ""}
    </div>
  `;

  // Upcoming Picks Strip (current + next 4)
  const nextItems = [];
  if (!cur.complete) {
    for (let ov = cur.overall; ov <= Math.min(TOTAL_PICKS, cur.overall + 4); ov++) {
      const m = getPickMeta(ov, TEAM_COUNT);
      const tn = sess.draftOrder[m.slot - 1];
      const isMe = tn === MY_TEAM_NAME;
      const basePersona = RIVAL_PERSONAS[tn];
      const adapted = state.lastAdaptedPersonas.get(tn);
      const shiftBadge = adapted?.shifted ? `<span class="chip chip-amber" style="margin-left:4px;">Pivot Detected</span>` : "";
      const hint = isMe
        ? `Slot 1.0${m.slot} · Playbook Active`
        : adapted?.liveTag || basePersona?.archetype || "Rival";
      nextItems.push(`
        <div class="upcoming-item ${isMe ? "is-me" : ""}">
          <div>
            <strong>${m.round}.${String(m.pickInRound).padStart(2, "0")} ${escapeHtml(basePersona?.shortName || tn)}</strong>${shiftBadge}
            <div class="player-meta">${escapeHtml(hint)}</div>
          </div>
          <span class="player-meta">${ov === cur.overall ? "NOW" : `+${ov - cur.overall}`}</span>
        </div>
      `);
    }
  } else {
    nextItems.push(`<div class="upcoming-item is-me"><strong>All 128 Picks Complete!</strong></div>`);
  }
  $("upcomingStrip").innerHTML = nextItems.join("");

  // Live Draft Log (newest first)
  const logEl = $("draftLog");
  if (!sess.pickHistory.length) {
    logEl.innerHTML = `<div class="player-meta" style="padding:10px 0;">No picks yet. Click Draft / Taken or start Sim Mode.</div>`;
    return;
  }
  logEl.innerHTML = sess.pickHistory
    .slice()
    .reverse()
    .slice(0, 40)
    .map((h) => {
      const shortTeam = h.teamName === MY_TEAM_NAME ? "Capybaras" : RIVAL_PERSONAS[h.teamName]?.shortName || h.teamName;
      const isMe = h.teamName === MY_TEAM_NAME;
      return `
        <div class="log-row">
          <div style="display:flex; align-items:center; gap:5px; min-width:0;">
            <span class="player-meta" style="width:36px;">${h.round}.${String(h.pickInRound).padStart(2, "0")}</span>
            <span class="pos-badge ${posBadgeClass(h.player.position)}">${escapeHtml(h.player.position)}</span>
            <strong style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(h.player.name)}</strong>
          </div>
          <span style="color:${isMe ? "var(--accent)" : "var(--muted)"}; font-weight:${isMe ? 800 : 600}; white-space:nowrap;">
            ${escapeHtml(shortTeam)}
          </span>
        </div>
      `;
    })
    .join("");
}

// =========================================================================
// Rationale Drawer + Optional BYOK Gemini Tiebreaker
// =========================================================================

function openDrawer(playerId) {
  state.selectedPlayerId = playerId;
  $("rationaleBackdrop").classList.add("open");
  renderBoard();
  renderRationaleDrawer(playerId);
}

function closeDrawer() {
  state.selectedPlayerId = null;
  $("rationaleBackdrop").classList.remove("open");
  renderBoard();
}

function renderRationaleDrawer(playerId) {
  const rankedList = state.lastRanking?.ranked || [];
  const idx = rankedList.findIndex((it) => it.player.id === playerId);
  if (idx < 0) {
    closeDrawer();
    return;
  }

  const item = rankedList[idx];
  const p = item.player;
  const snipe = state.lastSnipeMap.get(p.id);
  const sess = activeSession();
  const cur = getCurrentPickMeta(sess);
  const isMyTurn = !cur.complete && cur.teamName === MY_TEAM_NAME;

  $("drawerHead").innerHTML = `
    <span class="pos-badge ${posBadgeClass(p.position)}">${escapeHtml(p.position)}</span>
    <strong style="font-size:17px;">${escapeHtml(p.name)}</strong>
  `;
  $("drawerSub").textContent = `${p.proTeam} · Bye Week ${p.byeWeek || "?"} · Strategy Rank #${idx + 1} · FFC ADP ${p.adpFormatted} (±${p.adpStdev ?? "?"})`;

  const headline = buildHeadlineSummary(item, idx, snipe);

  // Pick top comparison candidate for Gemini Tiebreaker (compare against #1 if not #1, else #2)
  const compareItem = idx === 0 ? rankedList[1] : rankedList[0];
  const hasKey = Boolean(getSavedGeminiKey());

  const driversHtml = item.drivers
    .map(
      (d) => `
      <div class="driver-card driver-${d.tone}">
        <div style="display:flex; justify-content:space-between; font-weight:700; margin-bottom:2px;">
          <span>${escapeHtml(d.label)}</span>
          <span class="player-meta">${d.delta === 0 ? "Info" : d.delta < 0 ? `Boost ${d.delta.toFixed(1)}` : `Penalty +${d.delta.toFixed(1)}`}</span>
        </div>
        <div style="color:var(--muted);">${escapeHtml(d.text)}</div>
      </div>
    `
    )
    .join("");

  const snipeHtml =
    snipe && snipe.picksBetween > 0
      ? `
      <div class="driver-card ${snipe.snipePct >= 65 ? "driver-negative" : snipe.snipePct >= 35 ? "driver-caution" : "driver-positive"}">
        <strong>Rival Survival Forecast (${snipe.picksBetween} picks until your next turn)</strong>
        <div style="margin-top:4px; display:flex; justify-content:space-between;">
          <span>Snipe Risk: <strong>${snipe.snipePct}%</strong></span>
          <span>Survives: <strong>${snipe.survivalPct}%</strong></span>
          <span>Top Threat: <strong>${escapeHtml(snipe.topThreat || "Low")}</strong></span>
        </div>
      </div>
    `
      : "";

  const usageFallback = p.isRookie ? "Rookie" : p.missedPriorSeason ? "2025 IR" : "—";
  const snapStr = p.usage?.snapPct != null ? `${Math.round(p.usage.snapPct)}%` : usageFallback;
  const rushStr = p.usage?.rushShare != null ? `${Math.round(p.usage.rushShare)}%` : usageFallback;
  const tgtStr = p.usage?.targetShare != null ? `${Math.round(p.usage.targetShare)}%` : usageFallback;
  const woprStr = p.usage?.wopr != null ? Number(p.usage.wopr).toFixed(2) : usageFallback;
  const aysStr = p.usage?.airYardsShare != null ? `${Math.round(p.usage.airYardsShare)}%` : usageFallback;
  const offStr = p.teamOffense?.rank
    ? `#${p.teamOffense.rank} ${p.teamOffense.tier === "top_half" ? "Top" : p.teamOffense.tier === "bottom_10" ? "Bot-10" : "Mid"}`
    : "—";
  const usageHeading = p.usage?.season
    ? `5-Source Consensus, ${p.usage.season} Usage &amp; Offense`
    : "5-Source Consensus, Usage &amp; Offense";

  const actionBtns = !cur.complete
    ? `
      <div style="display:flex; gap:8px;">
        <button class="btn btn-primary" style="flex:1;" id="drawerBtnDraftMe" ${state.mode === "sim" && !isMyTurn ? "disabled" : ""}>
          ✅ Draft for Cascavel Capybaras
        </button>
        ${
          state.mode === "live"
            ? `<button class="btn" id="drawerBtnTaken">✕ Mark Taken</button>`
            : ""
        }
      </div>
    `
    : "";

  $("drawerBody").innerHTML = `
    <div style="background:var(--surface-2); border:1px solid var(--border); border-radius:10px; padding:10px 12px; font-size:13px; line-height:1.45;">
      ${escapeHtml(headline)}
    </div>

    ${actionBtns}

    <div>
      <div class="panel-title" style="margin-bottom:6px;">Strategy Engine Drivers</div>
      <div style="display:flex; flex-direction:column; gap:6px;">${driversHtml}</div>
    </div>

    ${snipeHtml}

    <div>
      <div class="panel-title" style="margin-bottom:6px;">${usageHeading}</div>
      <div class="stats-grid">
        <div class="stat-box"><div class="stat-label">Boris Chen</div><div class="stat-val">${p.bcTier != null ? `Tier ${p.bcTier}` : "—"}</div></div>
        <div class="stat-box"><div class="stat-label">FFC 8-Tm ADP</div><div class="stat-val">${escapeHtml(p.adpFormatted)}</div></div>
        <div class="stat-box"><div class="stat-label">FantasyPros</div><div class="stat-val">${escapeHtml(p.fpRank || "—")}</div></div>
        <div class="stat-box"><div class="stat-label">Snap %</div><div class="stat-val">${snapStr}</div></div>
        <div class="stat-box"><div class="stat-label">Rush Share</div><div class="stat-val">${rushStr}</div></div>
        <div class="stat-box"><div class="stat-label">Target Share</div><div class="stat-val">${tgtStr}</div></div>
        <div class="stat-box"><div class="stat-label">nflverse WOPR</div><div class="stat-val">${woprStr}</div></div>
        <div class="stat-box"><div class="stat-label">Air Yards %</div><div class="stat-val">${aysStr}</div></div>
        <div class="stat-box"><div class="stat-label">Team Offense</div><div class="stat-val">${escapeHtml(offStr)}</div></div>
      </div>
    </div>

    <div class="driver-card driver-neutral">
      <strong>Scouting Summary</strong>
      <div style="margin-top:3px; color:var(--muted);">${escapeHtml(p.blurb || "No scouting note.")}</div>
    </div>

    <div style="display:flex; flex-direction:column; gap:8px;">
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <span class="panel-title">Optional AI Tiebreaker (BYOK)</span>
        ${
          !hasKey
            ? `<button class="btn btn-sm" id="btnOpenSettingsFromDrawer">Add Gemini Key</button>`
            : ""
        }
      </div>
      <button class="btn btn-active" id="btnAskGemini" ${!hasKey ? "disabled" : ""}>
        ✨ Ask Gemini: ${escapeHtml(p.name)}${compareItem ? ` vs ${escapeHtml(compareItem.player.name)}` : ""}
      </button>
      <div id="geminiOutput" class="gemini-box hidden"></div>
    </div>
  `;

  $("drawerBtnDraftMe")?.addEventListener("click", () => {
    recordPick(p, { forceTeamName: MY_TEAM_NAME });
  });
  $("drawerBtnTaken")?.addEventListener("click", () => {
    recordPick(p);
  });
  $("btnOpenSettingsFromDrawer")?.addEventListener("click", () => {
    openModal("settingsModal");
  });
  $("btnAskGemini")?.addEventListener("click", async () => {
    const out = $("geminiOutput");
    const btn = $("btnAskGemini");
    out.classList.remove("hidden");
    out.textContent = "Querying Gemini 2.5 Flash...";
    btn.disabled = true;
    try {
      const rosters = getRostersByTeam(sess);
      const reply = await askGeminiTiebreaker({
        apiKey: getSavedGeminiKey(),
        selectedItem: item,
        compareItem,
        round: cur.round,
        overallPick: cur.overall,
        myRoster: rosters[MY_TEAM_NAME] || [],
        upcomingRivals: state.lastUpcoming,
      });
      out.textContent = reply;
    } catch (err) {
      out.textContent = `Error: ${err.message}`;
    } finally {
      btn.disabled = false;
    }
  });
}

// =========================================================================
// Modals: Draft Order, Phone QR Pairing, Settings, 8x16 Grid, Post-Mock Grade
// =========================================================================

function openModal(id) {
  $(id)?.classList.add("open");
}

function closeModal(id) {
  $(id)?.classList.remove("open");
}

function renderOrderModalInputs(currentOrder) {
  const container = $("orderInputs");
  container.innerHTML = currentOrder
    .map((teamName, idx) => {
      const opts = currentOrder
        .map(
          (t, optIdx) =>
            `<option value="${escapeHtml(t)}" ${t === teamName ? "selected" : ""}>${optIdx + 1}. ${escapeHtml(t)}</option>`
        )
        .join("");
      return `
        <label style="display:flex; align-items:center; gap:8px; font-size:12px;">
          <strong style="width:58px; flex-shrink:0;">Slot 1.0${idx + 1}</strong>
          <select class="search-input order-slot-select" data-slot="${idx}" data-prev="${escapeHtml(teamName)}" style="padding:6px 8px;">${opts}</select>
        </label>
      `;
    })
    .join("");

  // Auto-swap with the team previously holding the selected value and keep dropdown options in current draft order
  const selects = [...container.querySelectorAll(".order-slot-select")];
  selects.forEach((sel, idx) => {
    sel.addEventListener("change", () => {
      const prevVal = sel.dataset.prev;
      const newVal = sel.value;
      const nextOrder = selects.map((s) => s.dataset.prev);
      const otherIdx = nextOrder.indexOf(newVal);
      nextOrder[idx] = newVal;
      if (otherIdx >= 0 && otherIdx !== idx && prevVal) {
        nextOrder[otherIdx] = prevVal;
      }
      renderOrderModalInputs(nextOrder);
    });
  });
}

function openStrategyModal() {
  renderStrategyModalBody();
  setStrategyModalTab(state.activeStrategyTab);
  openModal("strategyModal");
}

function setStrategyModalTab(tab) {
  state.activeStrategyTab = tab;
  for (const b of $("strategyTabs").querySelectorAll("button[data-stab]")) {
    b.classList.toggle("btn-active", b.dataset.stab === tab);
  }
  $("strategyTabMy").classList.toggle("hidden", tab !== "my");
  $("strategyTabRivals").classList.toggle("hidden", tab !== "rivals");
}

function renderStrategyModalBody() {
  const cfg = state.myStrategy;
  $("strategyTabMy").innerHTML = `
    <div class="strat-section">
      <strong style="font-size:12px;">Core Build &amp; Positional Structure</strong>
      <div class="strat-grid-2">
        <div class="strat-field">
          <label for="cfgEarlyBuild">Early-Round Build</label>
          <select id="cfgEarlyBuild">
            <option value="adaptive" ${cfg.earlyBuild === "adaptive" ? "selected" : ""}>Adaptive (Hero RB 1.01–1.05 / WR-WR 1.06–1.08)</option>
            <option value="hero_rb" ${cfg.earlyBuild === "hero_rb" ? "selected" : ""}>Hero RB (Force RB1 Rd 1)</option>
            <option value="wr_wr" ${cfg.earlyBuild === "wr_wr" ? "selected" : ""}>WR-WR / Zero-RB (Hammer WRs Early)</option>
            <option value="bpa" ${cfg.earlyBuild === "bpa" ? "selected" : ""}>Pure BPA (ADP / Tiers Only)</option>
          </select>
        </div>
        <div class="strat-field">
          <label for="cfgOnesieMode">Onesie (QB / TE) Strategy</label>
          <select id="cfgOnesieMode">
            <option value="bimodal" ${cfg.onesieMode === "bimodal" ? "selected" : ""}>Bimodal (Tier-1 Early or Punt Rd 10+)</option>
            <option value="punt" ${cfg.onesieMode === "punt" ? "selected" : ""}>Punt Only (Always Wait Rd 10+)</option>
            <option value="aggressive" ${cfg.onesieMode === "aggressive" ? "selected" : ""}>Aggressive Early (Target Elite QB/TE)</option>
          </select>
        </div>
        <div class="strat-field">
          <label for="cfgWrRd5">WR Target by Rd 5</label>
          <input type="number" id="cfgWrRd5" min="1" max="4" value="${cfg.wrTargetRd5}" />
        </div>
        <div class="strat-field">
          <label for="cfgWrRd7">WR Target by Rd 7</label>
          <input type="number" id="cfgWrRd7" min="2" max="5" value="${cfg.wrTargetRd7}" />
        </div>
      </div>
    </div>

    <div class="strat-section">
      <strong style="font-size:12px;">Playbook Rules &amp; Signal Modifiers</strong>
      <label class="strat-check"><input type="checkbox" id="cfgAvoidRbWr" ${cfg.avoidRbWrStack ? "checked" : ""} /> Avoid same-team RB+WR stacks in Rounds 1–7</label>
      <label class="strat-check"><input type="checkbox" id="cfgOffenseEnv" ${cfg.offenseEnvTiebreaker ? "checked" : ""} /> Offense-Environment Tiebreaker (Rds 2–7: favor top-half NFL offenses within tier)</label>
      <label class="strat-check"><input type="checkbox" id="cfgRd3EliteQb" ${cfg.allowRd3EliteQb ? "checked" : ""} /> Rd 3 Elite QB#1 Option (surface unanimous #1 overall Tier-1 QB in Rd 3 to weigh vs. WR/RB)</label>
      <label class="strat-check"><input type="checkbox" id="cfgQbStack" ${cfg.qbStackException ? "checked" : ""} /> Rd 7–9 Fallen-Elite QB Exception (Top-5 / Tier-1-or-2 QB; stack is bonus tiebreaker)</label>
      <label class="strat-check"><input type="checkbox" id="cfgEarlyQbHoard" ${cfg.earlyQbHoardGuard ? "checked" : ""} /> Early QB Hoarding Guard (alert &amp; boost QB1 if rivals take backups / run starts)</label>
      <label class="strat-check"><input type="checkbox" id="cfgHoard" ${cfg.hoardContingency ? "checked" : ""} /> Rd 13–14 Hoarding Contingency (Backup QB/TE if ≥12 drafted)</label>
      <label class="strat-check"><input type="checkbox" id="cfgAutoFilterLate" ${cfg.autoFilterLateMandatory ? "checked" : ""} /> Auto-filter late rounds (Rd 15–16) to unfilled mandatory starters (D/ST, K, etc.)</label>
      <label class="strat-check"><input type="checkbox" id="cfgSteepAdp" ${cfg.steepAdpBoost ? "checked" : ""} /> Steep ADP Discount Boost (≥2 rounds past FFC ADP in Rds 7–14)</label>
      <label class="strat-check"><input type="checkbox" id="cfgTierCliff" ${cfg.tierCliffBoost ? "checked" : ""} /> Boris Chen Tier Cliff Boost (1–2 left in Tier 1–5)</label>
      <label class="strat-check"><input type="checkbox" id="cfgByeTie" ${cfg.lightByeTiebreaker ? "checked" : ""} /> Light Uniform Bye-Week Tiebreaker (All weeks; stacks count as 2 starters)</label>
      <label class="strat-check"><input type="checkbox" id="cfgPuntKDst" ${cfg.puntKDst ? "checked" : ""} /> Punt D/ST (Rd 15) &amp; Kicker (Rd 16)</label>
      <label class="strat-check"><input type="checkbox" id="cfgBayesian" ${cfg.enableBayesianAdaptation ? "checked" : ""} /> Enable Live Bayesian Rival Strategy Adaptation</label>
    </div>
  `;

  const effPersonas = getEffectiveRivalPersonas();
  const rivalOrder = activeSession().draftOrder.filter((t) => t !== MY_TEAM_NAME);
  const rivalHtml = rivalOrder
    .map((tn, idx) => {
      const p = effPersonas[tn];
      const adapted = state.lastAdaptedPersonas.get(tn);
      const liveBadge = adapted?.isAdapted
        ? `<span class="chip ${adapted.shifted ? "chip-amber" : "chip-blue"}">${escapeHtml(adapted.liveTag)}</span>`
        : `<span class="player-meta">${escapeHtml(p.archetype)}</span>`;
      return `
        <details class="strat-section rival-card" data-rival-team="${escapeHtml(tn)}" ${idx === 0 ? "open" : ""}>
          <summary>
            <span>${escapeHtml(tn)}</span>
            <span>${liveBadge}</span>
          </summary>
          <div class="player-meta" style="margin-top:4px;">${escapeHtml(p.note || "")}</div>
          <div class="strat-grid-3" style="margin-top:6px;">
            <div class="strat-field">
              <span>ADP Noise (0.3–1.6)</span>
              <input type="number" step="0.05" min="0.2" max="2.0" data-rfield="adpNoise" value="${p.adpNoise}" />
            </div>
            <div class="strat-field">
              <span>Early RB Bias (-6..+4)</span>
              <input type="number" step="0.5" min="-8" max="6" data-rfield="rbEarlyBias" value="${p.rbEarlyBias}" />
            </div>
            <div class="strat-field">
              <span>Early WR Bias (-6..+4)</span>
              <input type="number" step="0.5" min="-8" max="6" data-rfield="wrEarlyBias" value="${p.wrEarlyBias}" />
            </div>
            <div class="strat-field">
              <span>QB Target Rd</span>
              <input type="number" min="2" max="14" data-rfield="qbTargetRd" value="${p.qbTargetRd}" />
            </div>
            <div class="strat-field">
              <span>Max QBs</span>
              <input type="number" min="1" max="4" data-rfield="qbDraftCount" value="${p.qbDraftCount}" />
            </div>
            <div class="strat-field">
              <span>TE Target Rd</span>
              <input type="number" min="2" max="14" data-rfield="teTargetRd" value="${p.teTargetRd}" />
            </div>
            <div class="strat-field">
              <span>Max TEs</span>
              <input type="number" min="1" max="3" data-rfield="teDraftCount" value="${p.teDraftCount}" />
            </div>
            <div class="strat-field">
              <span>D/ST Target Rd</span>
              <input type="number" min="6" max="16" data-rfield="dstRd" value="${p.dstRd}" />
            </div>
            <div class="strat-field">
              <span>K Target Rd</span>
              <input type="number" min="7" max="16" data-rfield="kRd" value="${p.kRd}" />
            </div>
          </div>
        </details>
      `;
    })
    .join("");

  $("strategyTabRivals").innerHTML = `
    <div class="player-meta">
      Customize each rival's baseline tendencies (lower RB/WR bias = reaches earlier for that position; higher ADP Noise = reaches more off consensus). Applies to both Live Snipe Risk % and Sim Mode AI.
    </div>
    ${rivalHtml}
  `;
}

function saveStrategiesFromModal() {
  state.myStrategy = {
    earlyBuild: $("cfgEarlyBuild").value,
    onesieMode: $("cfgOnesieMode").value,
    wrTargetRd5: Math.max(1, Math.min(4, Number($("cfgWrRd5").value) || 2)),
    wrTargetRd7: Math.max(2, Math.min(5, Number($("cfgWrRd7").value) || 3)),
    avoidRbWrStack: $("cfgAvoidRbWr").checked,
    offenseEnvTiebreaker: $("cfgOffenseEnv").checked,
    allowRd3EliteQb: $("cfgRd3EliteQb").checked,
    qbStackException: $("cfgQbStack").checked,
    earlyQbHoardGuard: $("cfgEarlyQbHoard").checked,
    hoardContingency: $("cfgHoard").checked,
    autoFilterLateMandatory: $("cfgAutoFilterLate").checked,
    steepAdpBoost: $("cfgSteepAdp").checked,
    tierCliffBoost: $("cfgTierCliff").checked,
    lightByeTiebreaker: $("cfgByeTie").checked,
    puntKDst: $("cfgPuntKDst").checked,
    enableBayesianAdaptation: $("cfgBayesian").checked,
  };

  const nextOverrides = {};
  document.querySelectorAll(".rival-card[data-rival-team]").forEach((card) => {
    const tn = card.dataset.rivalTeam;
    const ov = {};
    card.querySelectorAll("[data-rfield]").forEach((inp) => {
      const k = inp.dataset.rfield;
      const val = Number(inp.value);
      if (!Number.isNaN(val)) ov[k] = val;
    });
    nextOverrides[tn] = ov;
  });
  state.rivalOverrides = nextOverrides;
  saveStrategiesLocal();

  // Refresh Sim Mode noisy ADP boards if active so new ADP noise takes effect immediately
  const effPersonas = getEffectiveRivalPersonas();
  if (state.sim.noisyAdpByTeam.size > 0) {
    for (const tn of state.sim.draftOrder) {
      if (tn !== MY_TEAM_NAME && effPersonas[tn]) {
        state.sim.noisyAdpByTeam.set(tn, buildPersonaNoisyAdp(effPersonas[tn], state.players));
      }
    }
  }

  closeModal("strategyModal");
  renderAll();
}

function openOrderModal() {
  const sess = activeSession();
  renderOrderModalInputs([...sess.draftOrder]);
  openModal("orderModal");
}

function applyOrderFromModal() {
  const selects = [...document.querySelectorAll(".order-slot-select")];
  const chosen = selects.map((s) => s.value);
  if (new Set(chosen).size !== TEAM_COUNT) {
    alert("Each of the 8 teams must appear exactly once in the draft order.");
    return;
  }
  const sess = activeSession();
  sess.draftOrder = chosen;
  if (state.mode === "live") {
    broadcastLiveSnapshot();
  }
  closeModal("orderModal");
  renderAll();
}

async function openQrModal() {
  openModal("qrModal");
  const qrBox = $("qrContainer");
  const linkTxt = $("qrLinkText");
  const statusEl = $("qrStatus");
  qrBox.innerHTML = `<span style="color:#000; font-size:12px;">Starting WebRTC room...</span>`;
  linkTxt.textContent = "";
  statusEl.textContent = "";

  try {
    const peerId = await liveSync.startPhoneHost(() => serializeLiveState());
    const baseUrl = window.location.origin + window.location.pathname;
    const pairUrl = `${baseUrl}?pair=${encodeURIComponent(peerId)}`;
    qrBox.innerHTML = "";
    if (typeof window.QRCode !== "undefined") {
      new window.QRCode(qrBox, {
        text: pairUrl,
        width: 210,
        height: 210,
        colorDark: "#0b0f19",
        colorLight: "#ffffff",
      });
    } else {
      qrBox.innerHTML = `<span style="color:#000;">QR library offline — copy link below</span>`;
    }
    linkTxt.innerHTML = `<a href="${escapeHtml(pairUrl)}" target="_blank" style="color:var(--blue);">${escapeHtml(pairUrl)}</a>`;
    statusEl.style.color = "var(--accent)";
    statusEl.textContent =
      state.syncStatus.phonePeersCount > 0
        ? `✅ ${state.syncStatus.phonePeersCount} phone(s) paired & mirroring live!`
        : `Room Ready (${peerId}) — scan QR on your phone!`;
  } catch (err) {
    qrBox.innerHTML = `<span style="color:#b91c1c; font-size:12px;">${escapeHtml(err.message)}</span>`;
    statusEl.style.color = "var(--rose)";
    statusEl.textContent = "Phone pairing requires internet access (PeerJS).";
  }
}

function openFullGridModal() {
  const sess = activeSession();
  const byRoundSlot = new Map();
  for (const h of sess.pickHistory) {
    byRoundSlot.set(`${h.round}:${h.slot}`, h);
  }

  let html = `<table style="width:100%; border-collapse:collapse; font-size:11px;"><thead><tr><th style="padding:6px; border:1px solid var(--border);">Rd</th>`;
  for (let s = 1; s <= TEAM_COUNT; s++) {
    const tn = sess.draftOrder[s - 1];
    const short = tn === MY_TEAM_NAME ? "Capybaras" : RIVAL_PERSONAS[tn]?.shortName || tn;
    const bg = tn === MY_TEAM_NAME ? "var(--accent-dim)" : "var(--surface-2)";
    html += `<th style="padding:6px; border:1px solid var(--border); background:${bg};">1.0${s}<br/>${escapeHtml(short)}</th>`;
  }
  html += `</tr></thead><tbody>`;

  for (let r = 1; r <= 16; r++) {
    html += `<tr><td style="padding:5px; border:1px solid var(--border); font-weight:800; text-align:center;">${r}</td>`;
    for (let s = 1; s <= TEAM_COUNT; s++) {
      const h = byRoundSlot.get(`${r}:${s}`);
      if (!h) {
        html += `<td style="padding:5px; border:1px solid var(--border); color:var(--muted); text-align:center;">—</td>`;
      } else {
        const p = h.player;
        html += `
          <td style="padding:5px; border:1px solid var(--border); vertical-align:top;">
            <span class="pos-badge ${posBadgeClass(p.position)}">${escapeHtml(p.position)}</span>
            <div style="font-weight:700; margin-top:2px;">${escapeHtml(p.name)}</div>
            <div class="player-meta">${escapeHtml(p.proTeam)} · W${p.byeWeek || "?"}</div>
          </td>
        `;
      }
    }
    html += `</tr>`;
  }
  html += `</tbody></table>`;
  $("fullGridContainer").innerHTML = html;
  openModal("gridModal");
}

function openGradeModal() {
  const sess = state.sim;
  const rosters = getRostersByTeam(sess);
  const res = gradeMockDraft(
    rosters[MY_TEAM_NAME] || [],
    sess.pickHistory,
    getMySlot(sess),
    rosters,
    Boolean(state.kit?.hasActuals2026),
    state.myStrategy
  );

  const checksHtml = res.checks
    .map(
      (c) => `
      <div class="driver-card ${c.pass ? "driver-positive" : "driver-negative"}">
        <div style="font-weight:700;">${c.pass ? "✅" : "⚠️"} ${escapeHtml(c.name)}</div>
        <div class="player-meta" style="margin-top:2px;">${escapeHtml(c.detail)}</div>
      </div>
    `
    )
    .join("");

  let outcomeHtml = "";
  if (res.outcome2026) {
    const rows = res.outcome2026.standings
      .map((t, i) => {
        const isMe = t.teamName === MY_TEAM_NAME;
        return `
          <tr style="background:${isMe ? "var(--accent-dim)" : "transparent"}; font-weight:${isMe ? 800 : 500};">
            <td style="padding:5px 8px; border-bottom:1px solid var(--border);">#${i + 1}</td>
            <td style="padding:5px 8px; border-bottom:1px solid var(--border);">${escapeHtml(t.teamName)}</td>
            <td style="padding:5px 8px; border-bottom:1px solid var(--border); text-align:right;">${t.totalPf.toFixed(1)}</td>
            <td style="padding:5px 8px; border-bottom:1px solid var(--border); text-align:right;">${t.allPlayPct.toFixed(1)}%</td>
          </tr>
        `;
      })
      .join("");

    outcomeHtml = `
      <div>
        <div class="panel-title" style="margin-bottom:6px;">Real-Season Outcome Grader (${state.kit?.outcomeWeeks || "2026 Weeks 1-16"} Optimal Half-PPR)</div>
        <div class="player-meta" style="margin-bottom:6px;">
          Your mock roster finished <strong>#${res.outcome2026.myRank} of 8</strong> (${res.outcome2026.myPf.toFixed(1)} PF · ${res.outcome2026.myAllPlay.toFixed(1)}% All-Play Win Rate) against all 7 real rival personas!
        </div>
        <table style="width:100%; border-collapse:collapse; font-size:12px;">
          <thead>
            <tr style="background:var(--surface-2);">
              <th style="padding:5px 8px; text-align:left;">Rk</th>
              <th style="padding:5px 8px; text-align:left;">Team</th>
              <th style="padding:5px 8px; text-align:right;">Wks 1–11 PF</th>
              <th style="padding:5px 8px; text-align:right;">All-Play %</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  $("gradeBody").innerHTML = `
    <div style="display:flex; align-items:center; justify-content:space-between; background:var(--surface-2); padding:12px 16px; border-radius:10px; border:1px solid var(--border);">
      <div>
        <div class="player-meta">Playbook Adherence Grade (Slot 1.0${getMySlot(sess)})</div>
        <div style="font-size:26px; font-weight:900; color:var(--accent);">${escapeHtml(res.letter)} <span style="font-size:15px; color:var(--muted);">(${res.score}/100)</span></div>
      </div>
      <button class="btn btn-primary" id="btnNewMockFromGrade">🎲 Run New Mock</button>
    </div>
    <div style="display:flex; flex-direction:column; gap:6px;">${checksHtml}</div>
    ${outcomeHtml}
  `;

  $("btnNewMockFromGrade")?.addEventListener("click", () => {
    closeModal("gradeModal");
    initSimMock({ resetOrder: true });
    startSim();
  });

  openModal("gradeModal");
}

// =========================================================================
// Event Wiring & Initialization
// =========================================================================

function wireEvents() {
  // Mode Switchers
  $("btnModeLive").addEventListener("click", () => {
    if (state.mode === "live") return;
    pauseSim();
    state.mode = "live";
    renderAll();
  });

  $("btnModeSim").addEventListener("click", () => {
    if (state.mode === "sim") return;
    state.mode = "sim";
    if (!state.sim.noisyAdpByTeam.size) {
      initSimMock({ resetOrder: true });
    } else {
      renderAll();
    }
  });

  // Topbar Modals & Toggles
  $("btnOrderModal").addEventListener("click", openOrderModal);
  $("btnStrategyModal").addEventListener("click", openStrategyModal);
  $("btnPairPhone").addEventListener("click", openQrModal);
  $("btnViewFullGrid").addEventListener("click", openFullGridModal);

  // Strategy Modal Events
  $("strategyTabs").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-stab]");
    if (btn) setStrategyModalTab(btn.dataset.stab);
  });
  $("btnSaveStrategies").addEventListener("click", saveStrategiesFromModal);
  $("btnResetStrategies").addEventListener("click", () => {
    if (!confirm("Reset both My Strategy and all 7 Rival Strategies back to playbook defaults?")) return;
    state.myStrategy = { ...DEFAULT_MY_STRATEGY };
    state.rivalOverrides = {};
    saveStrategiesLocal();
    renderStrategyModalBody();
    renderAll();
  });

  $("btnSettings").addEventListener("click", () => {
    $("geminiKeyInput").value = getSavedGeminiKey();
    openModal("settingsModal");
  });

  $("btnAudioToggle").addEventListener("click", () => {
    const next = !isAudioEnabled();
    setAudioEnabled(next);
    $("btnAudioToggle").textContent = next ? "🔊" : "🔇";
  });

  $("btnThemeToggle").addEventListener("click", () => {
    const isLight = document.body.classList.toggle("light-theme");
    try {
      localStorage.setItem(THEME_STORAGE_KEY, isLight ? "light" : "dark");
    } catch {
      // ignore
    }
  });

  // Sim Controls
  $("btnSimStartPause").addEventListener("click", () => {
    if (state.sim.running) pauseSim();
    else startSim();
  });
  $("btnSimRewind").addEventListener("click", rewindToMyPreviousTurn);
  $("btnSimAutoFinish").addEventListener("click", autoFinishAndGradeSim);
  $("btnSimReset").addEventListener("click", () => initSimMock({ resetOrder: true }));
  $("simSlotSelect").addEventListener("change", () => initSimMock({ resetOrder: true }));
  $("simClockSelect").addEventListener("change", () => {
    state.sim.clockSec = Number($("simClockSelect").value) || 0;
    state.sim.remainingSec = state.sim.clockSec;
    renderTopbar();
  });
  $("simPaceSelect").addEventListener("change", () => {
    state.sim.pace = $("simPaceSelect").value || "burst";
  });

  // Search & Position Filters
  $("quickSearch").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderBoard();
  });
  $("quickSearch").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      if (state.mode === "sim" && getCurrentPickMeta(state.sim).teamName !== MY_TEAM_NAME) {
        return;
      }
      const top = getFilteredRankedItems()[0];
      if (!top) return;
      e.preventDefault();
      if (e.shiftKey || state.mode === "sim") {
        recordPick(top.player, { forceTeamName: MY_TEAM_NAME });
      } else {
        recordPick(top.player);
      }
      state.searchQuery = "";
      $("quickSearch").value = "";
      renderBoard();
    } else if (e.key === "Escape") {
      state.searchQuery = "";
      $("quickSearch").value = "";
      renderBoard();
    }
  });
  $("btnClearSearch").addEventListener("click", () => {
    state.searchQuery = "";
    $("quickSearch").value = "";
    renderBoard();
  });

  $("posFilters").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-pos]");
    if (!btn) return;
    setPosFilter(btn.dataset.pos);
  });

  $("boardGuidance")?.addEventListener("click", (e) => {
    const actionBtn = e.target.closest("[data-guidance-action]");
    if (actionBtn) {
      const action = actionBtn.dataset.guidanceAction;
      const mandatory = getMandatoryFilterState();
      if (action === "override-mandatory" && mandatory.lockKey) {
        state.mandatoryFilterOverrideKey = mandatory.lockKey;
        renderBoard();
      } else if (action === "reapply-mandatory") {
        state.mandatoryFilterOverrideKey = null;
        setPosFilter("ALL");
      }
      return;
    }
    const posBtn = e.target.closest("[data-guidance-pos]");
    if (posBtn) {
      const targetPos = posBtn.dataset.guidancePos;
      setPosFilter(state.posFilter === targetPos ? "ALL" : targetPos);
    }
  });

  // Undo + Ctrl+Z
  $("btnUndo").addEventListener("click", undoLastPick);
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && document.activeElement?.tagName !== "INPUT") {
      e.preventDefault();
      undoLastPick();
    } else if (e.key === "Escape") {
      closeDrawer();
      for (const m of document.querySelectorAll(".modal-backdrop.open")) {
        m.classList.remove("open");
      }
    }
  });

  // Board Row Click Delegation (Draft / Taken / Open Drawer)
  $("boardList").addEventListener("click", (e) => {
    const actionBtn = e.target.closest("button[data-action]");
    if (actionBtn) {
      e.stopPropagation();
      const pid = actionBtn.dataset.pid;
      const player = state.playerById.get(pid);
      if (!player) return;
      if (actionBtn.dataset.action === "draft-me") {
        recordPick(player, { forceTeamName: MY_TEAM_NAME });
      } else if (actionBtn.dataset.action === "mark-taken") {
        recordPick(player);
      }
      return;
    }
    const row = e.target.closest(".player-row[data-pid]");
    if (row) {
      openDrawer(row.dataset.pid);
    }
  });

  // Drawer Close
  $("btnCloseDrawer").addEventListener("click", closeDrawer);
  $("rationaleBackdrop").addEventListener("click", (e) => {
    if (e.target === $("rationaleBackdrop")) closeDrawer();
  });

  // Modal Close Buttons & Backdrop Clicks
  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll(".modal-backdrop").forEach((bd) => {
    bd.addEventListener("click", (e) => {
      if (e.target === bd) bd.classList.remove("open");
    });
  });

  // Draft Order Modal Actions
  $("btnShuffleOrder").addEventListener("click", () => {
    const shuffled = [...ALL_TEAM_NAMES];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    renderOrderModalInputs(shuffled);
  });
  $("btnReset2026Order").addEventListener("click", () => {
    renderOrderModalInputs([...DEFAULT_2026_ORDER]);
  });
  $("btnSaveOrder").addEventListener("click", applyOrderFromModal);

  // Settings Modal Actions
  $("btnSaveGeminiKey").addEventListener("click", () => {
    saveGeminiKey($("geminiKeyInput").value);
    closeModal("settingsModal");
    if (state.selectedPlayerId) renderRationaleDrawer(state.selectedPlayerId);
  });
  $("btnClearGeminiKey").addEventListener("click", () => {
    saveGeminiKey("");
    $("geminiKeyInput").value = "";
    closeModal("settingsModal");
    if (state.selectedPlayerId) renderRationaleDrawer(state.selectedPlayerId);
  });
  $("btnResetLiveDraft").addEventListener("click", () => {
    if (!confirm("Reset all Live Draft picks and clear saved board state?")) return;
    state.live.pickHistory = [];
    try {
      localStorage.removeItem(LIVE_STORAGE_KEY);
    } catch {
      // ignore
    }
    liveSync?.broadcastState(serializeLiveState());
    closeModal("settingsModal");
    closeDrawer();
    renderAll();
  });

  // Mobile Tab Switcher
  $("mobileTabs").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-tab]");
    if (!btn) return;
    const tab = btn.dataset.tab;
    state.activeMobileTab = tab;
    for (const b of $("mobileTabs").querySelectorAll("button")) {
      b.classList.toggle("btn-active", b === btn);
    }
    $("panelBoard").classList.toggle("mobile-hidden", tab !== "board");
    $("panelRoster").classList.toggle("mobile-hidden", tab !== "roster");
    $("panelRivals").classList.toggle("mobile-hidden", tab !== "rivals");
  });
}

async function boot() {
  // Restore saved theme
  try {
    if (localStorage.getItem(THEME_STORAGE_KEY) === "light") {
      document.body.classList.add("light-theme");
    }
  } catch {
    // ignore
  }

  wireEvents();

  // Load exported draft_kit.json
  try {
    const resp = await fetch("./data/draft_kit.json");
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const kit = await resp.json();
    state.kit = kit;
    state.players = kit.players || [];
    for (const p of state.players) {
      state.playerById.set(String(p.id), p);
      state.playerByNormName.set(normalizeName(p.name), p);
    }
    const hintEl = $("boardHint");
    if (hintEl && kit.asOfDate) {
      hintEl.textContent = `Data: ${kit.asOfDate} · Tap player for rationale`;
      hintEl.title = kit.snapshotNote || kit.asOfLabel || `Snapshot as of ${kit.asOfDate}`;
    }
  } catch (err) {
    $("boardList").innerHTML = `<div style="padding:20px; color:var(--rose);">Failed to load draft_kit.json: ${escapeHtml(err.message)}</div>`;
    return;
  }

  // Restore any saved Live picks & custom strategies from localStorage
  loadLiveStateLocal();
  loadStrategiesLocal();

  // Initialize Live Sync Manager (Chrome Extension + BroadcastChannel + PeerJS Phone Mirror)
  liveSync = new LiveSyncManager({
    onPickReceived: (msg) => handleExtensionPick(msg),
    onDraftOrderReceived: (order) => handleExtensionDraftOrder(order),
    onStateReceived: (snapshot) => {
      hydrateLiveState(snapshot);
      saveLiveStateLocal();
      if (state.mode === "live") renderAll();
    },
    onStatusChange: (status) => {
      state.syncStatus = status;
      renderTopbar();
      const qrStatus = $("qrStatus");
      if (qrStatus && status.phonePeersCount > 0) {
        qrStatus.style.color = "var(--accent)";
        qrStatus.textContent = `✅ ${status.phonePeersCount} phone(s) paired & mirroring live!`;
      }
    },
  });

  // Auto-connect if opened on phone via ?pair=PEER_ID QR code
  const params = new URLSearchParams(window.location.search);
  const pairHostId = params.get("pair");
  if (pairHostId) {
    // Wait briefly for deferred PeerJS CDN script if needed
    const tryConnect = () => {
      liveSync
        .connectToHost(pairHostId)
        .then(() => renderTopbar())
        .catch((err) => console.warn("[WarRoom] Phone WebRTC connect error:", err));
    };
    if (typeof window.Peer !== "undefined") tryConnect();
    else window.addEventListener("load", tryConnect, { once: true });
  }

  renderAll();
}

boot();
