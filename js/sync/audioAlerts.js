/**
 * audioAlerts.js - Zero-dependency Web Audio API synthesizer for draft-clock & turn chimes.
 */

let audioCtx = null;
let enabled = true;

export function setAudioEnabled(val) {
  enabled = Boolean(val);
}

export function isAudioEnabled() {
  return enabled;
}

function getCtx() {
  if (!enabled) return null;
  if (!audioCtx && typeof window !== "undefined") {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function beep(freq, durationMs, startOffsetSec = 0, gainPeak = 0.14, type = "sine") {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime + startOffsetSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.001, now + durationMs / 1000);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + durationMs / 1000 + 0.02);
}

export function playOnDeckChime() {
  // Subtle two-note ascending chime (2 picks away)
  beep(523.25, 110, 0, 0.10, "triangle");
  beep(659.25, 140, 0.12, 0.10, "triangle");
}

export function playOnClockChime() {
  // Crisp bright triad when YOU are on the clock
  beep(587.33, 100, 0, 0.14, "sine");
  beep(783.99, 100, 0.10, 0.14, "sine");
  beep(1046.5, 220, 0.20, 0.16, "sine");
}

export function playWarningChime() {
  // Urgent double-pulse at 15 seconds remaining
  beep(880, 90, 0, 0.13, "square");
  beep(880, 120, 0.14, 0.13, "square");
}
