/**
 * Lightweight Web Audio UI SFX (< 150ms) for Tactical Briefing interactions.
 * Safe no-op if AudioContext is unavailable or blocked before first user gesture.
 */

let _ctx = null;

function getCtx() {
  if (typeof window === "undefined") return null;
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) return null;
  if (!_ctx) {
    try {
      _ctx = new AudioCtor();
    } catch {
      return null;
    }
  }
  if (_ctx.state === "suspended" && typeof _ctx.resume === "function") {
    _ctx.resume().catch(() => {});
  }
  return _ctx;
}

/** Crisp metallic tick (< 45ms) when toggling options / segmented controls. */
export function playUiTick() {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(1450, now);
  osc.frequency.exponentialRampToValueAtTime(620, now + 0.038);
  gain.gain.setValueAtTime(0.06, now);
  gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.042);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.045);
}

/** Subtle low tactical whoosh (~110ms) when switching or hovering maps. */
export function playUiMapWhoosh() {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(190, now);
  osc.frequency.exponentialRampToValueAtTime(88, now + 0.11);
  gain.gain.setValueAtTime(0.055, now);
  gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.115);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.12);
}

/** Decisive two-tone tactical lock-in (< 145ms) when clicking Deploy / Start Match. */
export function playUiDeployLock() {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;

  const osc1 = ctx.createOscillator();
  const g1 = ctx.createGain();
  osc1.type = "sawtooth";
  osc1.frequency.setValueAtTime(280, now);
  osc1.frequency.exponentialRampToValueAtTime(520, now + 0.06);
  g1.gain.setValueAtTime(0.075, now);
  g1.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
  osc1.connect(g1);
  g1.connect(ctx.destination);
  osc1.start(now);
  osc1.stop(now + 0.075);

  const osc2 = ctx.createOscillator();
  const g2 = ctx.createGain();
  osc2.type = "triangle";
  osc2.frequency.setValueAtTime(880, now + 0.055);
  osc2.frequency.exponentialRampToValueAtTime(1180, now + 0.13);
  g2.gain.setValueAtTime(0.085, now + 0.055);
  g2.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
  osc2.connect(g2);
  g2.connect(ctx.destination);
  osc2.start(now + 0.055);
  osc2.stop(now + 0.145);
}

