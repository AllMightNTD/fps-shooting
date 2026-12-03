/**
 * Cyclic-Slice Footstep Audio Bank & Multi-Map Surface Resolver.
 * Fetches & decodes /sound/footsteps/run_{concrete,dirt,metal}.wav, slices 14 steps per loop
 * cyclically across boundaries, and scales pitch/gain/filtering by stance, speed & distance.
 */

export const FOOTSTEP_SOUND_PATHS = Object.freeze({
  concrete: "/sound/footsteps/run_concrete.wav",
  dirt: "/sound/footsteps/run_dirt.wav",
  metal: "/sound/footsteps/run_metal.wav",
});

export const FOOTSTEP_STEP_COUNT = 14;
export const FOOTSTEP_SLICE_SEC = 0.24;
export const FOOTSTEP_LEAD_SEC = 0.004;
export const REMOTE_FOOTSTEP_MAX_DIST = 26;
const MAX_ACTIVE_REMOTE_VOICES = 6;

function clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

export function normalizeFootstepSurface(surface) {
  if (surface === "dirt") return "dirt";
  if (surface === "metal") return "metal";
  return "concrete";
}

export function resolveFootstepSurface({ mapId = "military", x = 0, y = 0, z = 0, onLadder = false, mapData = null } = {}) {
  const safeX = Number.isFinite(x) ? x : 0;
  const safeY = Number.isFinite(y) ? y : 0;
  const safeZ = Number.isFinite(z) ? z : 0;
  const md = mapData || {};

  if (mapId === "desert") {
    if (onLadder) return { baseSurface: "metal", hasPuddle: false };
    const sampled = typeof md.sampleSurface === "function" ? md.sampleSurface(safeX, safeY, safeZ) : "dirt";
    return { baseSurface: normalizeFootstepSurface(sampled), hasPuddle: false };
  }

  if (mapId === "harbor") {
    if (onLadder || safeY > 2.5) return { baseSurface: "metal", hasPuddle: false };
    return { baseSurface: "concrete", hasPuddle: true };
  }

  if (mapId === "biolab") {
    if (onLadder || safeY > 0.45) return { baseSurface: "metal", hasPuddle: false };
    const wet = typeof md.samplePuddle === "function" ? md.samplePuddle(safeX, safeZ) > 0.38 : false;
    return { baseSurface: "concrete", hasPuddle: Boolean(wet) };
  }

  if (onLadder || safeY > 2.5 || safeY > 0.1) {
    return { baseSurface: "metal", hasPuddle: false };
  }
  const hasPuddle = typeof md.samplePuddle === "function" ? md.samplePuddle(safeX, safeZ) > 0.35 : false;
  const isDirt = typeof md.sampleDirt === "function" ? md.sampleDirt(safeX, safeZ) > 0.52 : false;
  return { baseSurface: isDirt ? "dirt" : "concrete", hasPuddle: Boolean(hasPuddle) };
}

export function computeFootstepMotionParams({
  stance = "stand",
  isSprinting = false,
  speedRatio = 1.0,
  impactVy = 0,
  isLanding = false,
  isRemote = false,
  dist = 0,
  randomVal = 0.5,
} = {}) {
  const jitter = (clamp(Number.isFinite(randomVal) ? randomVal : 0.5, 0, 1) - 0.5) * 2;
  const safeRatio = clamp(Number.isFinite(speedRatio) ? speedRatio : 1.0, 0.15, 1.6);
  const safeDist = Math.max(0, Number.isFinite(dist) ? dist : 0);

  let basePitch = 1.0;
  let baseGain = 0.64;
  let filterHz = 14000;

  if (isLanding) {
    const impactSpeed = clamp(Math.abs(Number.isFinite(impactVy) ? impactVy : 4), 2.0, 13.0);
    const impactFactor = clamp((impactSpeed - 2.0) / 8.0, 0.25, 1.0);
    basePitch = 0.88 - impactFactor * 0.08 + jitter * 0.03;
    baseGain = 0.48 + impactFactor * 0.58;
    filterHz = 7200 + impactFactor * 4800;
  } else if (stance === "prone") {
    basePitch = 0.78 + jitter * 0.04;
    baseGain = 0.16;
    filterHz = 2200;
  } else if (stance === "crouch") {
    basePitch = 0.9 + jitter * 0.035;
    baseGain = 0.28;
    filterHz = 3600;
  } else if (isSprinting) {
    basePitch = 1.04 + (safeRatio - 1.0) * 0.06 + jitter * 0.04;
    baseGain = 0.92;
    filterHz = 16000;
  } else {
    basePitch = 0.96 + (safeRatio - 0.8) * 0.04 + jitter * 0.035;
    baseGain = 0.62;
    filterHz = 11500;
  }

  let airAtt = 1.0;
  if (isRemote) {
    const stealthMaxDist = stance === "prone" ? 8 : stance === "crouch" ? 14 : REMOTE_FOOTSTEP_MAX_DIST;
    if (safeDist > stealthMaxDist) {
      airAtt = 0;
    } else {
      airAtt = clamp(1 / (1 + safeDist * 0.14), 0.02, 1.0);
      const maxAirCut = Math.max(1200, 14000 - safeDist * 420);
      filterHz = Math.min(filterHz, maxAirCut);
      baseGain *= airAtt * (stance === "crouch" ? 0.55 : stance === "prone" ? 0.35 : 0.82);
    }
  }

  return {
    pitch: clamp(basePitch, 0.6, 1.35),
    gain: clamp(baseGain, 0, 1.25),
    filterHz: clamp(filterHz, 600, 20000),
    airAtt,
  };
}

export function findTransientOnsetSample(channels, centerSample, searchRadiusSamples) {
  const total = channels[0].length;
  const chCount = channels.length;
  const win = 64;
  let maxEnergy = 0;
  const scanStart = centerSample - searchRadiusSamples;
  const scanEnd = centerSample + searchRadiusSamples;
  const energies = [];

  for (let pos = scanStart; pos <= scanEnd; pos += win) {
    let e = 0;
    for (let k = 0; k < win; k++) {
      const idx = ((pos + k) % total + total) % total;
      let sampleAbs = 0;
      for (let c = 0; c < chCount; c++) sampleAbs += Math.abs(channels[c][idx]);
      e += sampleAbs / chCount;
    }
    energies.push({ pos, e });
    if (e > maxEnergy) maxEnergy = e;
  }

  const threshold = maxEnergy * 0.28;
  for (let i = 0; i < energies.length; i++) {
    if (energies[i].e >= threshold) return energies[i].pos;
  }
  return centerSample;
}

function copyCyclicStepSlice(ac, channels, startIdx, sliceSamples, sr, fadeInSamples, fadeOutSamples) {
  const total = channels[0].length;
  const chCount = channels.length;
  const localBuf = ac.createBuffer(chCount, sliceSamples, sr);
  const remoteBuf = ac.createBuffer(1, sliceSamples, sr);
  const remoteOut = remoteBuf.getChannelData(0);

  for (let k = 0; k < sliceSamples; k++) {
    const srcIdx = ((startIdx + k) % total + total) % total;
    let env = 1.0;
    if (k < fadeInSamples) {
      env = k / fadeInSamples;
    } else if (k >= sliceSamples - fadeOutSamples) {
      env = Math.max(0, (sliceSamples - 1 - k) / fadeOutSamples);
    }

    let monoSum = 0;
    for (let c = 0; c < chCount; c++) {
      const sample = channels[c][srcIdx] * env;
      localBuf.getChannelData(c)[k] = sample;
      monoSum += sample;
    }
    remoteOut[k] = monoSum / chCount;
  }
  return { localBuf, remoteBuf };
}

export function sliceFootstepLoopBuffer(ac, audioBuffer, options = {}) {
  if (!ac || typeof ac.createBuffer !== "function" || !audioBuffer || !audioBuffer.length) {
    return { localSlices: [], remoteSlices: [] };
  }
  const stepCount = Number.isInteger(options.stepCount) && options.stepCount > 0 ? options.stepCount : FOOTSTEP_STEP_COUNT;
  const sliceSec = Number.isFinite(options.sliceSec) ? options.sliceSec : FOOTSTEP_SLICE_SEC;
  const leadSec = Number.isFinite(options.leadSec) ? options.leadSec : FOOTSTEP_LEAD_SEC;
  const sr = audioBuffer.sampleRate || 44100;
  const total = audioBuffer.length;
  const chCount = Math.max(1, audioBuffer.numberOfChannels || 1);
  const channels = Array.from({ length: chCount }, (_, c) => audioBuffer.getChannelData(c));
  const sliceSamples = Math.max(64, Math.min(total, Math.round(sliceSec * sr)));
  const leadSamples = Math.round(leadSec * sr);
  const searchRadius = Math.round(0.015 * sr);
  const fadeInSamples = Math.max(1, Math.min(sliceSamples >> 2, Math.round(0.004 * sr)));
  const fadeOutSamples = Math.max(1, Math.min(sliceSamples >> 1, Math.round(0.022 * sr)));

  const localSlices = [];
  const remoteSlices = [];

  for (let i = 0; i < stepCount; i++) {
    const expectedCenter = Math.round((i * total) / stepCount);
    const onset = findTransientOnsetSample(channels, expectedCenter, searchRadius);
    const { localBuf, remoteBuf } = copyCyclicStepSlice(
      ac,
      channels,
      onset - leadSamples,
      sliceSamples,
      sr,
      fadeInSamples,
      fadeOutSamples,
    );
    localSlices.push(localBuf);
    remoteSlices.push(remoteBuf);
  }

  return { localSlices, remoteSlices };
}

export function createFootstepAudioBank({
  getAudioContext,
  getReverbNode = null,
  fetchFn = null,
  onPlayFallbackFootstep = null,
  onPlayPuddleSplash = null,
  onPlayFallbackLand = null,
} = {}) {
  const rawBytes = new Map();
  const slicedBank = new Map();
  const actorFootPhase = new Map();
  let preloadPromise = null;
  let decodePromise = null;
  let activeRemoteVoices = 0;

  async function fetchAllBytes() {
    const doFetch = fetchFn || (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null);
    if (!doFetch) return;
    await Promise.all(
      Object.entries(FOOTSTEP_SOUND_PATHS).map(async ([surf, url]) => {
        if (rawBytes.has(surf) || slicedBank.has(surf)) return;
        try {
          const res = await doFetch(url);
          if (!res || !res.ok) return;
          const arrBuf = await res.arrayBuffer();
          if (arrBuf && arrBuf.byteLength > 44) {
            rawBytes.set(surf, arrBuf);
          }
        } catch (err) {
          console.warn(`Footstep audio fetch skipped for ${surf}:`, err);
        }
      }),
    );
  }

  async function decodeAll() {
    const ac = typeof getAudioContext === "function" ? getAudioContext() : null;
    if (!ac || typeof ac.decodeAudioData !== "function") return 0;
    await fetchAllBytes();
    await Promise.all(
      Array.from(rawBytes.entries()).map(async ([surf, arrBuf]) => {
        if (slicedBank.has(surf)) return;
        try {
          // Clone because decodeAudioData detaches transferred ArrayBuffer
          const decoded = await ac.decodeAudioData(arrBuf.slice(0));
          if (decoded && decoded.length > 0) {
            slicedBank.set(surf, sliceFootstepLoopBuffer(ac, decoded));
          }
        } catch (err) {
          console.warn(`Footstep audio decode skipped for ${surf}:`, err);
        }
      }),
    );
    return slicedBank.size;
  }

  async function preload() {
    if (!preloadPromise) preloadPromise = fetchAllBytes();
    await preloadPromise;
    const ac = typeof getAudioContext === "function" ? getAudioContext() : null;
    if (ac && slicedBank.size < Object.keys(FOOTSTEP_SOUND_PATHS).length) {
      if (!decodePromise) {
        decodePromise = decodeAll().finally(() => {
          decodePromise = null;
        });
      }
      await decodePromise;
    }
    return getStats();
  }

  function ensureDecodedOnGesture() {
    if (slicedBank.size < Object.keys(FOOTSTEP_SOUND_PATHS).length && !decodePromise) {
      decodePromise = decodeAll().finally(() => {
        decodePromise = null;
      });
    }
  }

  function pickSliceBuffer(surf, isRemote, actorId) {
    const entry = slicedBank.get(surf);
    if (!entry) return null;
    const pool = isRemote ? entry.remoteSlices : entry.localSlices;
    if (!pool || !pool.length) return null;
    const prev = actorFootPhase.get(actorId) || 0;
    const parity = (prev + 1) % 2;
    const pairs = Math.max(1, Math.floor(pool.length / 2));
    const pairIdx = Math.floor(Math.random() * pairs);
    const chosenIdx = (pairIdx * 2 + parity) % pool.length;
    actorFootPhase.set(actorId, chosenIdx);
    return pool[chosenIdx];
  }

  function scheduleSlice(buf, { pitch, gain, filterHz, pan, wet, isRemote }) {
    const ac = typeof getAudioContext === "function" ? getAudioContext() : null;
    if (!ac || !buf || gain <= 0.004) return false;
    if (isRemote && activeRemoteVoices >= MAX_ACTIVE_REMOTE_VOICES) return false;

    const src = ac.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = pitch;

    let head = src;
    if (filterHz < 19000 && typeof ac.createBiquadFilter === "function") {
      const flt = ac.createBiquadFilter();
      flt.type = "lowpass";
      flt.frequency.value = filterHz;
      head.connect(flt);
      head = flt;
    }

    const gNode = ac.createGain();
    gNode.gain.value = gain;
    head.connect(gNode);
    let out = gNode;

    if (Math.abs(pan) > 0.02 && typeof ac.createStereoPanner === "function") {
      const panner = ac.createStereoPanner();
      panner.pan.value = clamp(pan, -1, 1);
      gNode.connect(panner);
      out = panner;
    }

    out.connect(ac.destination);
    const rev = typeof getReverbNode === "function" ? getReverbNode() : null;
    if (wet > 0.005 && rev) {
      const revGain = ac.createGain();
      revGain.gain.value = wet;
      out.connect(revGain).connect(rev);
    }

    if (isRemote) {
      activeRemoteVoices++;
      src.onended = () => {
        activeRemoteVoices = Math.max(0, activeRemoteVoices - 1);
      };
    }
    src.start(ac.currentTime || 0);
    return true;
  }

  function playStep({
    surface = "concrete",
    hasPuddle = false,
    stance = "stand",
    isSprinting = false,
    speedRatio = 1.0,
    pan = 0,
    dist = 0,
    att = 1,
    isRemote = false,
    actorId = "local",
  } = {}) {
    const baseSurf = normalizeFootstepSurface(surface);
    const params = computeFootstepMotionParams({
      stance,
      isSprinting,
      speedRatio,
      isRemote,
      dist,
      randomVal: Math.random(),
    });
    if (isRemote && params.airAtt <= 0) return false;

    const effectiveGain = isRemote ? params.gain * clamp(att, 0.05, 1.5) : params.gain;
    const buf = pickSliceBuffer(baseSurf, isRemote, actorId);
    if (!buf) {
      if (!isRemote && typeof onPlayFallbackFootstep === "function") {
        onPlayFallbackFootstep(hasPuddle ? "puddle" : baseSurf, params.gain);
      }
      return false;
    }

    const played = scheduleSlice(buf, {
      pitch: params.pitch,
      gain: effectiveGain * (hasPuddle ? 0.72 : 1.0),
      filterHz: params.filterHz,
      pan,
      wet: isRemote ? 0.09 * params.airAtt : baseSurf === "metal" ? 0.08 : 0.03,
      isRemote,
    });

    if (played && hasPuddle && typeof onPlayPuddleSplash === "function") {
      onPlayPuddleSplash(isRemote ? params.airAtt : 1.0, pan, effectiveGain * 0.7);
    }
    return played;
  }

  function playLand({
    surface = "concrete",
    hasPuddle = false,
    impactVy = -5.0,
    pan = 0,
    dist = 0,
    att = 1,
    isRemote = false,
    actorId = "local",
  } = {}) {
    const baseSurf = normalizeFootstepSurface(surface);
    const params = computeFootstepMotionParams({
      isLanding: true,
      impactVy,
      isRemote,
      dist,
      randomVal: Math.random(),
    });
    if (isRemote && params.airAtt <= 0) return false;

    const effectiveGain = isRemote ? params.gain * clamp(att, 0.05, 1.5) : params.gain;
    const buf = pickSliceBuffer(baseSurf, isRemote, `${actorId}:land`);
    if (!buf) {
      if (!isRemote && typeof onPlayFallbackLand === "function") {
        onPlayFallbackLand(hasPuddle ? "puddle" : baseSurf, params.gain);
      }
      return false;
    }

    const played = scheduleSlice(buf, {
      pitch: params.pitch,
      gain: effectiveGain,
      filterHz: params.filterHz,
      pan,
      wet: isRemote ? 0.12 * params.airAtt : 0.1,
      isRemote,
    });
    if (played && hasPuddle && typeof onPlayPuddleSplash === "function") {
      onPlayPuddleSplash(isRemote ? params.airAtt : 1.0, pan, effectiveGain * 0.9);
    }
    return played;
  }

  function getStats() {
    const sliceCounts = {};
    for (const [k, v] of slicedBank.entries()) {
      sliceCounts[k] = v.localSlices.length;
    }
    return {
      loadedSurfaces: Array.from(rawBytes.keys()),
      decodedSurfaces: Array.from(slicedBank.keys()),
      sliceCounts,
      rawCount: rawBytes.size,
      decodedCount: slicedBank.size,
    };
  }

  return {
    preload,
    ensureDecodedOnGesture,
    playStep,
    playLand,
    hasDecodedSurface: (surface) => slicedBank.has(normalizeFootstepSurface(surface)),
    getStats,
  };
}

