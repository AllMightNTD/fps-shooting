/**
 * Elimination Medal Streak State Machine (8s combo + Team-Wipe ACE) & WebAudio Announcer Player.
 * Dependency-free ES module shared by client runtime and Node unit tests.
 */

export const MEDAL_TIERS = Object.freeze({
  "1": Object.freeze({
    key: "1",
    tier: 1,
    title: "ENEMY DOWN",
    firstBloodTitle: "FIRST BLOOD",
    assetUrl: "/assets/medal_1_kill.webp",
    voiceKey: "kill_1",
    firstBloodVoiceKey: "kill_first_blood",
    accentHex: "#f3c14b",
    glowHex: "rgba(243, 193, 75, 0.72)",
    badgeSizePx: 120,
    fxType: "sparks",
  }),
  "2": Object.freeze({
    key: "2",
    tier: 2,
    title: "DOUBLE KILL",
    assetUrl: "/assets/medal_2_kill.webp",
    voiceKey: "kill_2",
    accentHex: "#e68a3e",
    glowHex: "rgba(230, 138, 62, 0.76)",
    badgeSizePx: 126,
    fxType: "sparks",
  }),
  "3": Object.freeze({
    key: "3",
    tier: 3,
    title: "TRIPLE KILL",
    assetUrl: "/assets/medal_3_kill.webp",
    voiceKey: "kill_3",
    accentHex: "#ffae2b",
    glowHex: "rgba(255, 174, 43, 0.82)",
    badgeSizePx: 132,
    fxType: "embers",
  }),
  "4": Object.freeze({
    key: "4",
    tier: 4,
    title: "MULTI KILL",
    assetUrl: "/assets/medal_4_kill.webp",
    voiceKey: "kill_4",
    accentHex: "#ff4636",
    glowHex: "rgba(255, 70, 54, 0.85)",
    badgeSizePx: 138,
    fxType: "embers",
  }),
  "5": Object.freeze({
    key: "5",
    tier: 5,
    title: "ULTRA KILL",
    assetUrl: "/assets/medal_5_kill.webp",
    voiceKey: "kill_5",
    accentHex: "#ff6e1e",
    glowHex: "rgba(255, 110, 30, 0.88)",
    badgeSizePx: 144,
    fxType: "embers",
  }),
  "6": Object.freeze({
    key: "6",
    tier: 6,
    title: "MONSTER KILL",
    assetUrl: "/assets/medal_6_kill.webp",
    voiceKey: "kill_6",
    accentHex: "#b855ff",
    glowHex: "rgba(184, 85, 255, 0.90)",
    badgeSizePx: 150,
    fxType: "lightning",
  }),
  ace: Object.freeze({
    key: "ace",
    tier: 7,
    title: "ACE • TEAM WIPE",
    assetUrl: "/assets/medal_ace_kill.webp",
    voiceKey: "kill_ace",
    accentHex: "#ffd84d",
    glowHex: "rgba(255, 216, 77, 0.96)",
    badgeSizePx: 156,
    fxType: "gold_stars",
  }),
});

export const MEDAL_VOICE_KEYS = Object.freeze([
  "kill_first_blood",
  "kill_1",
  "kill_2",
  "kill_3",
  "kill_4",
  "kill_5",
  "kill_6",
  "kill_ace",
]);

export function createKillStreakTracker({ comboWindowMs = 8000 } = {}) {
  const windowMs = Math.max(1000, Number(comboWindowMs) || 8000);
  let streakCount = 0;
  let lastKillAtMs = -Infinity;
  let firstBloodClaimed = false;
  const wipedVictimIds = new Set();

  function resetComboOnly() {
    streakCount = 0;
    lastKillAtMs = -Infinity;
    wipedVictimIds.clear();
  }

  function onDeath() {
    resetComboOnly();
  }

  function resetMatch() {
    resetComboOnly();
    firstBloodClaimed = false;
  }

  function claimExternalFirstBlood() {
    firstBloodClaimed = true;
  }

  function getActiveComboProgress(nowMs) {
    if (streakCount <= 0 || !Number.isFinite(lastKillAtMs)) return 0;
    const rem = windowMs - (nowMs - lastKillAtMs);
    return rem > 0 ? Math.min(1, rem / windowMs) : 0;
  }

  function registerKill({
    nowMs = Date.now(),
    victimId = null,
    victimName = "",
    headshot = false,
    weaponId = "m416",
    enemyTeamIds = null,
  } = {}) {
    const expired = !Number.isFinite(lastKillAtMs) || nowMs - lastKillAtMs > windowMs;
    if (expired) {
      resetComboOnly();
    }

    streakCount += 1;
    lastKillAtMs = nowMs;
    if (victimId !== null && victimId !== undefined && String(victimId).length > 0) {
      wipedVictimIds.add(String(victimId));
    }

    const isTeamWipe =
      Array.isArray(enemyTeamIds) &&
      enemyTeamIds.length >= 3 &&
      enemyTeamIds.every((id) => wipedVictimIds.has(String(id)));

    const isAce = streakCount >= 7 || isTeamWipe;
    const tierKey = isAce ? "ace" : String(Math.min(6, streakCount));
    const meta = MEDAL_TIERS[tierKey] || MEDAL_TIERS["1"];

    const isFirstBlood = !firstBloodClaimed && tierKey === "1";
    firstBloodClaimed = true;

    const cleanVictim = String(victimName || "").trim();
    const subtitleParts = [];
    if (headshot) subtitleParts.push("⚡ HEADSHOT");
    else subtitleParts.push("HẠ GỤC");
    if (cleanVictim) subtitleParts.push(cleanVictim);

    return {
      tierKey,
      tier: meta.tier,
      streakCount,
      isFirstBlood,
      isTeamWipe,
      headshot: Boolean(headshot),
      weaponId: weaponId || "m416",
      victimName: cleanVictim,
      title: isFirstBlood && meta.firstBloodTitle ? meta.firstBloodTitle : meta.title,
      subtitle: subtitleParts.join(" • "),
      assetUrl: meta.assetUrl,
      voiceKey: isFirstBlood && meta.firstBloodVoiceKey ? meta.firstBloodVoiceKey : meta.voiceKey,
      accentHex: meta.accentHex,
      glowHex: meta.glowHex,
      badgeSizePx: meta.badgeSizePx,
      fxType: meta.fxType,
      comboWindowMs: windowMs,
      expiresAt: nowMs + windowMs,
    };
  }

  return {
    registerKill,
    claimExternalFirstBlood,
    onDeath,
    resetMatch,
    getActiveComboProgress,
    getState: () => ({
      streakCount,
      lastKillAtMs,
      firstBloodClaimed,
      wipedCount: wipedVictimIds.size,
    }),
  };
}

export function createMedalVoicePlayer({
  getAudioContext = () => null,
  fetchFn = typeof fetch === "function" ? fetch : null,
  basePath = "/sound/medals",
} = {}) {
  const buffers = new Map();
  const pendingLoads = new Map();
  let activeSource = null;
  let activeGain = null;

  async function loadVoiceBuffer(voiceKey) {
    if (!voiceKey) return null;
    if (buffers.has(voiceKey)) return buffers.get(voiceKey);
    if (pendingLoads.has(voiceKey)) return pendingLoads.get(voiceKey);
    const ac = getAudioContext();
    if (!ac || typeof fetchFn !== "function" || typeof ac.decodeAudioData !== "function") return null;

    const task = (async () => {
      try {
        const res = await fetchFn(`${basePath}/${voiceKey}.mp3`);
        if (!res || !res.ok) return null;
        const arr = await res.arrayBuffer();
        const buf = await ac.decodeAudioData(arr);
        if (buf) buffers.set(voiceKey, buf);
        return buf || null;
      } catch {
        return null;
      } finally {
        pendingLoads.delete(voiceKey);
      }
    })();
    pendingLoads.set(voiceKey, task);
    return task;
  }

  async function preloadAll() {
    await Promise.all(MEDAL_VOICE_KEYS.map((k) => loadVoiceBuffer(k)));
  }

  function stopActiveVoice() {
    const ac = getAudioContext();
    if (activeSource) {
      const src = activeSource;
      const g = activeGain;
      activeSource = null;
      activeGain = null;
      try {
        if (ac && g && g.gain && typeof g.gain.linearRampToValueAtTime === "function") {
          const t = ac.currentTime || 0;
          g.gain.setValueAtTime(g.gain.value || 1, t);
          g.gain.linearRampToValueAtTime(0.0001, t + 0.035);
          src.stop(t + 0.04);
        } else {
          src.stop();
        }
      } catch {
        // Already stopped
      }
    }
  }

  function playUiPunch(ac, tier = 1) {
    if (!ac || typeof ac.createOscillator !== "function") return;
    try {
      const t = ac.currentTime || 0;
      const osc = ac.createOscillator();
      const g = ac.createGain();
      const pitchBase = 135 + Math.min(7, tier) * 18;
      osc.type = tier >= 6 ? "sawtooth" : "triangle";
      osc.frequency.setValueAtTime(pitchBase, t);
      osc.frequency.exponentialRampToValueAtTime(48, t + 0.14);
      g.gain.setValueAtTime(0.14 + Math.min(7, tier) * 0.015, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      osc.connect(g);
      g.connect(ac.destination);
      osc.start(t);
      osc.stop(t + 0.17);
    } catch {
      // Ignore audio scheduling errors
    }
  }

  async function playMedalVoice(voiceKey, tier = 1) {
    const ac = getAudioContext();
    if (!ac) return false;
    if (ac.state === "suspended" && typeof ac.resume === "function") {
      try { await ac.resume(); } catch { /* ignore */ }
    }
    stopActiveVoice();
    playUiPunch(ac, tier);
    const buf = buffers.get(voiceKey) || (await loadVoiceBuffer(voiceKey));
    if (!buf) return false;
    try {
      const t = ac.currentTime || 0;
      const src = ac.createBufferSource();
      const g = ac.createGain();
      src.buffer = buf;
      g.gain.setValueAtTime(0.92, t);
      src.connect(g);
      g.connect(ac.destination);
      src.onended = () => {
        if (activeSource === src) {
          activeSource = null;
          activeGain = null;
        }
      };
      activeSource = src;
      activeGain = g;
      src.start(t);
      return true;
    } catch {
      return false;
    }
  }

  return {
    preloadAll,
    playMedalVoice,
    stopActiveVoice,
    hasLoaded: (voiceKey) => buffers.has(voiceKey),
  };
}

