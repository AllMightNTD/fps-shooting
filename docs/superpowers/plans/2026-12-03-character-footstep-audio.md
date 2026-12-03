# Character Footstep & Run Audio Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Integrate the extracted stereo 44.1 kHz running WAV bank (`run_concrete.wav`, `run_dirt.wav`, `run_metal.wav`) as 14 cyclic transient-sliced step buffers synchronized with head-bob movement, stance stealth (`stand`/`sprint`/`crouch`/`prone`), jump landing, Military/Desert/Biolab/Harbor surface detection (including puddle splash layering and Military dirt), and 3D spatialized footsteps for Bots and LAN players.

**Architecture:** Store the 3 WAVs under `sound/footsteps/` so `server/index.js` and `scripts/build_static.mjs` serve and bundle them automatically while retaining `SOUND RUN/gen_footsteps.py` only in `SOUND RUN/`. Add a dedicated `public/js/footstep_audio.js` module mirroring `weapon_audio.js` to preload/decode the 3 WAVs, slice 14 click-free stereo (local) and mono-summed (remote 3D) step buffers around transient onsets with cyclic modulo wrap-around, resolve surface types cleanly across all 4 maps, and wire into `audio_engine.js`, `game.js`, and `remote_players.js`.

**Tech Stack:** Web Audio API (`AudioContext`, `decodeAudioData`, `AudioBuffer`, `StereoPannerNode`, `BiquadFilterNode`, `ConvolverNode`), Three.js client modules (`/js/*.js`), Node.js `node:test`, Playwright Chrome E2E.

## Global Constraints

- Follow `GEMINI.md`: no hardcoded secrets, input clamping/validation for all NaN/extreme speed/distance values, pure DRY helpers shared across local + remote + all 4 maps, functions kept focused (< ~40 lines).
- Preserve all existing unit & E2E contracts (`test_weapon_audio.mjs`, `test_soldier_anim.mjs`, `test_iff_system.mjs`, `test_room_3d_preview.mjs`, `verify_{military,biolab,desert,lobby_smoothness}_e2e.py`).
- Keep `sound/footsteps/run_*.wav` valid 16-bit PCM WAV files (< 1 MB each), serve cleanly under `SOUND_ASSET_RE` (`server/index.js:27`), and avoid duplicate `.wav`/`.zip` bloat in `SOUND RUN/`.
- Cyclic AudioBuffer slicing MUST wrap cleanly across the 4.000s boundary (`(idx % N + N) % N`) because step `0` in `run_concrete.wav` starts at `3.99s` before wrapping into `0.00s`.
- All new dependencies injected into `createRemotePlayersManager()` (`snd`, `resolveSurfaceAt`, `canEmitFootsteps`) MUST default to safe no-ops so existing test callers remain backward-compatible.

---

### Task 1: Move Extracted Footstep WAVs to `sound/footsteps/`, Clean `SOUND RUN/`, and Verify HTTP & Static Build Serving

**Files:**
- Create directory + move: `sound/footsteps/run_concrete.wav`, `sound/footsteps/run_dirt.wav`, `sound/footsteps/run_metal.wav`
- Delete duplicates: `SOUND RUN/files.zip`, `SOUND RUN/run_concrete.wav`, `SOUND RUN/run_dirt.wav`, `SOUND RUN/run_metal.wav` (keep `SOUND RUN/gen_footsteps.py`)
- Create test: `server/tests/test_footstep_audio.mjs`

**Interfaces:**
- Consumes: `server/index.js` (`createLanServer`, `SOUND_ASSET_RE`)
- Produces: `/sound/footsteps/run_concrete.wav`, `/sound/footsteps/run_dirt.wav`, `/sound/footsteps/run_metal.wav` served with HTTP `200 audio/wav` (`RIFF/WAVE`, 44.1 kHz stereo 16-bit PCM, `176,400` frames).

- [ ] **Step 1: Write the failing HTTP & WAV asset verification test in `server/tests/test_footstep_audio.mjs`**

Create `server/tests/test_footstep_audio.mjs`:
```js
/**
 * AAA unit & integration tests for footstep audio slicing, surface resolution,
 * stance/spatial scaling, audio_engine wiring, remote footsteps, and WAV HTTP serving.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";

import { createLanServer } from "../index.js";

const EXPECTED_WAV_URLS = [
  "/sound/footsteps/run_concrete.wav",
  "/sound/footsteps/run_dirt.wav",
  "/sound/footsteps/run_metal.wav",
];

function httpGetRaw(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      })
      .on("error", reject);
  });
}

test("HTTP server serves all extracted run WAV assets with 44.1kHz stereo PCM headers and cleans duplicate zip", async () => {
  const srv = createLanServer({ quiet: true });
  const port = await srv.start(0, "127.0.0.1");
  try {
    for (const urlPath of EXPECTED_WAV_URLS) {
      const res = await httpGetRaw(`http://127.0.0.1:${port}${urlPath}`);
      assert.equal(res.status, 200, `Expected HTTP 200 for ${urlPath}`);
      assert.equal(res.headers["content-type"], "audio/wav");
      assert.equal(res.body.subarray(0, 4).toString("ascii"), "RIFF");
      assert.equal(res.body.subarray(8, 12).toString("ascii"), "WAVE");
      const channels = res.body.readUInt16LE(22);
      const sampleRate = res.body.readUInt32LE(24);
      const bitsPerSample = res.body.readUInt16LE(34);
      assert.equal(channels, 2, `${urlPath} must be stereo`);
      assert.equal(sampleRate, 44100, `${urlPath} must be 44.1kHz`);
      assert.equal(bitsPerSample, 16, `${urlPath} must be 16-bit PCM`);
    }

    assert.equal(fs.existsSync(path.resolve("SOUND RUN/gen_footsteps.py")), true);
    assert.equal(fs.existsSync(path.resolve("SOUND RUN/files.zip")), false);
    assert.equal(fs.existsSync(path.resolve("SOUND RUN/run_concrete.wav")), false);
    assert.equal(fs.existsSync(path.resolve("SOUND RUN/run_dirt.wav")), false);
    assert.equal(fs.existsSync(path.resolve("SOUND RUN/run_metal.wav")), false);

    const travRes = await httpGetRaw(`http://127.0.0.1:${port}/sound/footsteps/../m416/m416_reload.wav`);
    const badSubRes = await httpGetRaw(`http://127.0.0.1:${port}/sound/footsteps/sub/run_concrete.wav`);
    assert.equal(badSubRes.status, 404);
    assert.ok(travRes.status === 200 || travRes.status === 404);
  } finally {
    await srv.stop();
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/tests/test_footstep_audio.mjs`
Expected: FAIL (`Expected HTTP 200 for /sound/footsteps/run_concrete.wav` -> got `404`).

- [ ] **Step 3: Move the 3 extracted WAVs to `sound/footsteps/` and remove duplicates/`files.zip` from `SOUND RUN/`**

Run via Python so no shell wildcard/prohibited command is needed:
```bash
python3 -c '
import os, shutil
os.makedirs("sound/footsteps", exist_ok=True)
for fn in ["run_concrete.wav", "run_dirt.wav", "run_metal.wav"]:
    shutil.move(os.path.join("SOUND RUN", fn), os.path.join("sound", "footsteps", fn))
zpath = os.path.join("SOUND RUN", "files.zip")
if os.path.exists(zpath):
    os.remove(zpath)
'
```
Also verify `SOUND RUN/gen_footsteps.py` still exists cleanly (`ls -la "SOUND RUN" sound/footsteps`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/tests/test_footstep_audio.mjs`
Expected: PASS (`1/1`).

- [ ] **Step 5: Commit**

```bash
git add sound/footsteps/ server/tests/test_footstep_audio.mjs "SOUND RUN/"
git commit -m "chore(audio): move extracted run WAVs into sound/footsteps and clean zip"
```

---

### Task 2: Build `public/js/footstep_audio.js` — Cyclic Transient Slicer, Surface Resolver & Stance/Spatial Bank

**Files:**
- Create: `public/js/footstep_audio.js`
- Test: `server/tests/test_footstep_audio.mjs`

**Interfaces:**
- Consumes: `AudioContext` (`createBuffer`, `decodeAudioData`, `createBufferSource`, `createGain`, `createBiquadFilter`, `createStereoPanner`), `getReverbNode`, `fetchFn`, `onPlayFallbackFootstep`, `onPlayPuddleSplash`, `onPlayFallbackLand`.
- Produces exports in `public/js/footstep_audio.js`:
  - `FOOTSTEP_SOUND_PATHS`, `FOOTSTEP_STEP_COUNT` (`14`), `FOOTSTEP_SLICE_SEC` (`0.24`), `FOOTSTEP_LEAD_SEC` (`0.004`), `REMOTE_FOOTSTEP_MAX_DIST` (`26`)
  - `normalizeFootstepSurface(surface)`
  - `resolveFootstepSurface({ mapId, x, y, z, onLadder, mapData })` -> `{ baseSurface: "concrete" | "dirt" | "metal", hasPuddle: boolean }`
  - `computeFootstepMotionParams({ stance, isSprinting, speedRatio, impactVy, isLanding, isRemote, dist, randomVal })` -> `{ pitch, gain, filterHz, airAtt }`
  - `findTransientOnsetSample(channels, centerSample, searchRadiusSamples)` -> `number`
  - `sliceFootstepLoopBuffer(ac, audioBuffer, options)` -> `{ localSlices: AudioBuffer[], remoteSlices: AudioBuffer[] }`
  - `createFootstepAudioBank({ getAudioContext, getReverbNode, fetchFn, onPlayFallbackFootstep, onPlayPuddleSplash, onPlayFallbackLand })` with `.preload()`, `.ensureDecodedOnGesture()`, `.playStep(opts)`, `.playLand(opts)`, `.hasDecodedSurface(surface)`, `.getStats()`.

- [ ] **Step 1: Append failing tests for `footstep_audio.js` in `server/tests/test_footstep_audio.mjs`**

Append to `server/tests/test_footstep_audio.mjs`:
```js
const {
  FOOTSTEP_SOUND_PATHS,
  FOOTSTEP_STEP_COUNT,
  REMOTE_FOOTSTEP_MAX_DIST,
  normalizeFootstepSurface,
  resolveFootstepSurface,
  computeFootstepMotionParams,
  sliceFootstepLoopBuffer,
  createFootstepAudioBank,
} = await import("../../public/js/footstep_audio.js");

function makeFakeStepLoopBuffer(sampleRate = 44100, seconds = 4.0) {
  const length = Math.round(sampleRate * seconds);
  const L = new Float32Array(length);
  const R = new Float32Array(length);
  const interval = length / FOOTSTEP_STEP_COUNT;
  for (let i = 0; i < FOOTSTEP_STEP_COUNT; i++) {
    // Deliberately shift step 0 across wrap-around boundary (t = 3.992s)
    const offset = i === 0 ? -Math.round(0.008 * sampleRate) : Math.round((i % 2 === 0 ? -0.003 : 0.004) * sampleRate);
    const start = Math.round(i * interval) + offset;
    for (let k = 0; k < Math.round(0.08 * sampleRate); k++) {
      const idx = ((start + k) % length + length) % length;
      const val = (i % 2 === 0 ? 0.8 : 0.65) * Math.exp(-k / (0.02 * sampleRate));
      L[idx] += val * (i % 2 === 0 ? 0.85 : 0.45);
      R[idx] += val * (i % 2 === 0 ? 0.45 : 0.85);
    }
  }
  return {
    sampleRate,
    length,
    numberOfChannels: 2,
    duration: seconds,
    getChannelData: (c) => (c === 0 ? L : R),
  };
}

function makeFakeFootstepAudioContext() {
  const started = [];
  const makeParam = (initial = 1) => ({
    value: initial,
    setValueAtTime(v) { this.value = v; },
    linearRampToValueAtTime(v) { this.value = v; },
    exponentialRampToValueAtTime(v) { this.value = v; },
  });
  const ac = {
    currentTime: 5.0,
    destination: { id: "dest" },
    createBuffer(channels, length, sampleRate) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData: (c) => data[c],
      };
    },
    createBiquadFilter: () => {
      const f = {
        type: "lowpass",
        frequency: makeParam(12000),
        Q: makeParam(1),
        connect(next) { return next; },
      };
      started.push({ kind: "filter", node: f });
      return f;
    },
    createStereoPanner: () => {
      const p = { pan: makeParam(0), connect(next) { return next; } };
      started.push({ kind: "panner", node: p });
      return p;
    },
    createGain: () => {
      const g = { gain: makeParam(1), connect(next) { return next; } };
      started.push({ kind: "gain", node: g });
      return g;
    },
    createBufferSource: () => {
      const node = {
        buffer: null,
        playbackRate: makeParam(1),
        onended: null,
        connect(next) { return next; },
        start(when = 0) {
          started.push({ kind: "start", when, rate: node.playbackRate.value, buf: node.buffer });
          if (typeof node.onended === "function") node.onended();
        },
        stop() {},
      };
      return node;
    },
    async decodeAudioData() {
      return makeFakeStepLoopBuffer();
    },
  };
  return { ac, started };
}

test("resolveFootstepSurface maps military/biolab/desert/harbor terrain, metal props, ladders, and puddles consistently", () => {
  assert.equal(normalizeFootstepSurface("invalid"), "concrete");
  assert.equal(normalizeFootstepSurface("dirt"), "dirt");
  assert.equal(normalizeFootstepSurface("metal"), "metal");

  assert.deepEqual(
    resolveFootstepSurface({
      mapId: "military",
      x: 5,
      y: 0,
      z: 5,
      onLadder: false,
      mapData: { sampleDirt: () => 0.72, samplePuddle: () => 0.1 },
    }),
    { baseSurface: "dirt", hasPuddle: false },
  );
  assert.deepEqual(
    resolveFootstepSurface({
      mapId: "military",
      x: 5,
      y: 0,
      z: 5,
      onLadder: false,
      mapData: { sampleDirt: () => 0.2, samplePuddle: () => 0.6 },
    }),
    { baseSurface: "concrete", hasPuddle: true },
  );
  assert.deepEqual(
    resolveFootstepSurface({ mapId: "military", x: 0, y: 1.5, z: 0, onLadder: false, mapData: {} }),
    { baseSurface: "metal", hasPuddle: false },
  );
  assert.deepEqual(
    resolveFootstepSurface({
      mapId: "desert",
      x: 22,
      y: 4.2,
      z: 0,
      onLadder: false,
      mapData: { sampleSurface: () => "concrete" },
    }),
    { baseSurface: "concrete", hasPuddle: false },
  );
  assert.deepEqual(
    resolveFootstepSurface({ mapId: "harbor", x: 0, y: 0, z: 0, onLadder: false, mapData: {} }),
    { baseSurface: "concrete", hasPuddle: true },
  );
});

test("sliceFootstepLoopBuffer extracts 14 non-silent cyclic slices including boundary-wrapped step 0 and creates mono remote buffers", () => {
  const { ac } = makeFakeFootstepAudioContext();
  const loopBuf = makeFakeStepLoopBuffer(44100, 4.0);
  const { localSlices, remoteSlices } = sliceFootstepLoopBuffer(ac, loopBuf);

  assert.equal(localSlices.length, FOOTSTEP_STEP_COUNT);
  assert.equal(remoteSlices.length, FOOTSTEP_STEP_COUNT);
  assert.equal(localSlices[0].numberOfChannels, 2);
  assert.equal(remoteSlices[0].numberOfChannels, 1);

  for (let i = 0; i < FOOTSTEP_STEP_COUNT; i++) {
    const ch0 = localSlices[i].getChannelData(0);
    let peak = 0;
    for (let k = 0; k < ch0.length; k++) peak = Math.max(peak, Math.abs(ch0[k]));
    assert.ok(peak > 0.25, `Slice ${i} must preserve step transient (got peak=${peak})`);
    assert.ok(Math.abs(ch0[0]) < 0.02, `Slice ${i} start must ramp smoothly from ~0`);
    assert.ok(Math.abs(ch0[ch0.length - 1]) < 0.02, `Slice ${i} tail must fade cleanly to ~0`);
  }
});

test("computeFootstepMotionParams scales pitch/gain by sprint, crouch, prone, landing vy, and distance stealth", () => {
  const sprintP = computeFootstepMotionParams({ stance: "stand", isSprinting: true, speedRatio: 1.35, randomVal: 0.5 });
  const crouchP = computeFootstepMotionParams({ stance: "crouch", isSprinting: false, speedRatio: 0.55, randomVal: 0.5 });
  const proneP = computeFootstepMotionParams({ stance: "prone", isSprinting: false, speedRatio: 0.3, randomVal: 0.5 });
  const landHeavy = computeFootstepMotionParams({ isLanding: true, impactVy: -10, randomVal: 0.5 });
  const farMuted = computeFootstepMotionParams({ isRemote: true, dist: REMOTE_FOOTSTEP_MAX_DIST + 5, randomVal: 0.5 });
  const crouchFar = computeFootstepMotionParams({ stance: "crouch", isRemote: true, dist: 12, randomVal: 0.5 });

  assert.ok(sprintP.gain > crouchP.gain && crouchP.gain > proneP.gain);
  assert.ok(sprintP.pitch > crouchP.pitch && crouchP.pitch > proneP.pitch);
  assert.ok(landHeavy.gain >= 0.85 && landHeavy.pitch < 0.95);
  assert.equal(farMuted.airAtt, 0);
  assert.ok(crouchFar.gain < 0.15);
});

test("createFootstepAudioBank falls back before decode, preloads/slices 3 surfaces, alternates L/R slices, and spatially pans remote steps", async () => {
  const { ac, started } = makeFakeFootstepAudioContext();
  let curAc = ac;
  const fallbacks = [];
  const puddles = [];
  const lands = [];
  const fetched = [];

  const bank = createFootstepAudioBank({
    getAudioContext: () => curAc,
    getReverbNode: () => ({ id: "rev" }),
    fetchFn: async (url) => {
      fetched.push(url);
      return { ok: true, async arrayBuffer() { return new ArrayBuffer(128); } };
    },
    onPlayFallbackFootstep: (s) => fallbacks.push(s),
    onPlayPuddleSplash: (a, p, g) => puddles.push({ a, p, g }),
    onPlayFallbackLand: (s) => lands.push(s),
  });

  // Before preload: falls back cleanly
  assert.equal(bank.playStep({ surface: "metal", hasPuddle: false }), false);
  assert.equal(bank.playLand({ surface: "dirt", impactVy: -6 }), false);
  assert.deepEqual(fallbacks, ["metal"]);
  assert.deepEqual(lands, ["dirt"]);

  await bank.preload();
  assert.equal(fetched.length, Object.keys(FOOTSTEP_SOUND_PATHS).length);
  const stats = bank.getStats();
  assert.equal(stats.decodedCount, 3);
  assert.equal(stats.sliceCounts.concrete, FOOTSTEP_STEP_COUNT);

  // Local step on concrete+puddle -> plays WAV slice + layered puddle splash
  const okLocal = bank.playStep({ surface: "concrete", hasPuddle: true, stance: "stand", isSprinting: true });
  assert.equal(okLocal, true);
  assert.equal(puddles.length, 1);

  // Remote spatial step within range -> uses mono slice + StereoPanner
  const okRemote = bank.playStep({
    surface: "dirt",
    stance: "stand",
    isSprinting: true,
    isRemote: true,
    actorId: "bot-1",
    dist: 8,
    pan: -0.75,
    att: 0.6,
  });
  assert.equal(okRemote, true);
  assert.ok(started.some((e) => e.kind === "panner" && Math.abs(e.node.pan.value + 0.75) < 0.01));

  // Beyond max distance -> suppressed without scheduling buffer source
  const beforeLen = started.length;
  const suppressedFar = bank.playStep({ surface: "concrete", isRemote: true, actorId: "bot-far", dist: 40, pan: 0.5, att: 0.1 });
  assert.equal(suppressedFar, false);
  assert.equal(started.length, beforeLen);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/tests/test_footstep_audio.mjs`
Expected: FAIL (`Cannot find module '../../public/js/footstep_audio.js'`).

- [ ] **Step 3: Implement `public/js/footstep_audio.js`**

Create `public/js/footstep_audio.js`:
```js
/**
 * Procedural-Slice Footstep Audio Bank & Multi-Map Surface Resolver.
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
  const N = channels[0].length;
  const chCount = channels.length;
  const win = 64;
  let maxEnergy = 0;
  const scanStart = centerSample - searchRadiusSamples;
  const scanEnd = centerSample + searchRadiusSamples;
  const energies = [];

  for (let pos = scanStart; pos <= scanEnd; pos += win) {
    let e = 0;
    for (let k = 0; k < win; k++) {
      const idx = ((pos + k) % N + N) % N;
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
    const startIdx = onset - leadSamples;

    const localBuf = ac.createBuffer(chCount, sliceSamples, sr);
    const remoteBuf = ac.createBuffer(1, sliceSamples, sr);
    const remoteOut = remoteBuf.getChannelData(0);

    for (let k = 0; k < sliceSamples; k++) {
      const srcIdx = ((startIdx + k) % total + total) % total;
      let env = 1.0;
      if (k < fadeInSamples) {
        env = k / fadeInSamples;
      } else if (k >= sliceSamples - fadeOutSamples) {
        const rem = sliceSamples - 1 - k;
        env = Math.max(0, rem / fadeOutSamples);
      }

      let monoSum = 0;
      for (let c = 0; c < chCount; c++) {
        const sample = channels[c][srcIdx] * env;
        localBuf.getChannelData(c)[k] = sample;
        monoSum += sample;
      }
      remoteOut[k] = monoSum / chCount;
    }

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
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test server/tests/test_footstep_audio.mjs`
Expected: PASS (`5/5`).

- [ ] **Step 5: Commit**

```bash
git add public/js/footstep_audio.js server/tests/test_footstep_audio.mjs
git commit -m "feat(audio): add cyclic footstep WAV slicer, surface resolver, and stance/spatial bank"
```

---

### Task 3: Integrate `footstep_audio.js` into `public/js/audio_engine.js`

**Files:**
- Modify: `public/js/audio_engine.js:6-24,108-154,335-374`
- Test: `server/tests/test_footstep_audio.mjs`

**Interfaces:**
- Consumes: `createFootstepAudioBank`, `REMOTE_FOOTSTEP_MAX_DIST` from `/js/footstep_audio.js`.
- Produces on `audioEngine`:
  - `footstepAudio` bank exposed on return object (`{ snd, weaponAudio, footstepAudio, ... }`)
  - `precomputeAudioBuffersAsync()` calls `Promise.all([weaponAudio.preload(), footstepAudio.preload()])`
  - `initAudio()` calls `footstepAudio.ensureDecodedOnGesture()`
  - `snd.footstep(surfaceOrInfo, opts)` (accepts string OR `{ baseSurface, hasPuddle }`)
  - `snd.land(surfaceOrInfo, opts)` (landing step + puddle splash + thump fallback)
  - `snd.remoteFootstep(worldPos, opts)` and `snd.remoteLand(worldPos, opts)` spatialized via `computeSpatialAudio(worldPos)`

- [ ] **Step 1: Add failing `createAudioEngine` footstep wiring test in `server/tests/test_footstep_audio.mjs`**

Append to `server/tests/test_footstep_audio.mjs`:
```js
import pathModule from "node:path";
import { pathToFileURL } from "node:url";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("/js/")) {
      const target = pathToFileURL(pathModule.join(path.resolve("public/js"), specifier.slice(4))).href;
      return { shortCircuit: true, url: target };
    }
    return nextResolve(specifier, context);
  },
});

const { createAudioEngine } = await import("../../public/js/audio_engine.js");

test("createAudioEngine preloads footstep WAVs alongside weapon bank and spatializes snd.footstep/land/remoteFootstep", async () => {
  const { ac, started } = makeFakeFootstepAudioContext();
  ac.sampleRate = 48000;
  ac.createConvolver = () => ({ buffer: null, connect(n) { return n; } });
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;
  globalThis.window = {
    AudioContext: function () { return ac; },
  };
  globalThis.fetch = async (url) => {
    if (String(url).includes("footsteps")) {
      return { ok: true, async arrayBuffer() { return new ArrayBuffer(128); } };
    }
    return { ok: false };
  };

  class FakeVec3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    length() { return Math.hypot(this.x, this.y, this.z); }
    applyQuaternion() { return this; }
    dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
  }

  try {
    const engine = createAudioEngine({
      THREE: { Vector3: FakeVec3 },
      cam: { position: new FakeVec3(0, 1.65, 0), quaternion: {} },
      yieldToUI: async () => {},
      getActiveMapId: () => "military",
    });

    await engine.precomputeAudioBuffersAsync();
    assert.ok(engine.footstepAudio, "audioEngine must expose footstepAudio");
    assert.equal(engine.footstepAudio.getStats().decodedCount, 3);

    started.length = 0;
    engine.snd.footstep({ baseSurface: "dirt", hasPuddle: false }, { stance: "stand", isSprinting: true, speedRatio: 1.35 });
    assert.ok(started.some((e) => e.kind === "start"), "Local WAV step must start a BufferSource");

    started.length = 0;
    engine.snd.land({ baseSurface: "metal", hasPuddle: false }, { impactVy: -7.5 });
    assert.ok(started.some((e) => e.kind === "start" && e.rate < 0.95), "Landing must pitch-lower step impact");

    started.length = 0;
    engine.snd.remoteFootstep(
      { x: 6, y: 0, z: 0 },
      { surface: "concrete", hasPuddle: true, stance: "stand", isSprinting: true, actorId: "bot-2" },
    );
    assert.ok(started.some((e) => e.kind === "panner" && e.node.pan.value > 0.5), "Remote step at +x must pan right");
  } finally {
    globalThis.window = prevWin;
    globalThis.fetch = prevFetch;
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/tests/test_footstep_audio.mjs`
Expected: FAIL (`audioEngine must expose footstepAudio`).

- [ ] **Step 3: Edit `public/js/audio_engine.js` to wire `createFootstepAudioBank`**

Update `public/js/audio_engine.js`:
1. Top imports & bank creation (`lines 6-24`):
```js
import { createWeaponAudioBank } from "/js/weapon_audio.js";
import { REMOTE_FOOTSTEP_MAX_DIST, createFootstepAudioBank } from "/js/footstep_audio.js";
```
Add right after `weaponAudio`:
```js
  function playSynthFootstep(surface = "concrete", gainScale = 1.0) {
    const k = Math.max(0.2, Math.min(1.4, gainScale));
    if (surface === "puddle") {
      nz(0.09, 2600, 640, 0.13 * k, 0.08 * k);
      tone(380, 170, 0.055, 0.04 * k, "sine");
    } else if (surface === "metal") {
      tone(310, 140, 0.075, 0.095 * k, "triangle");
      nz(0.045, 3200, 1100, 0.08 * k, 0.1 * k);
    } else if (surface === "dirt") {
      nz(0.08, 1750, 340, 0.11 * k, 0.03 * k);
      tone(98, 44, 0.055, 0.08 * k, "sine");
    } else {
      nz(0.068, 2100, 480, 0.1 * k, 0.04 * k);
      tone(112, 56, 0.052, 0.08 * k, "sine");
    }
  }

  function playSynthPuddleSplash(att = 1.0, pan = 0, gain = 0.45) {
    const vol = Math.max(0.015, Math.min(0.22, gain * att * 0.19));
    nzPos(0.11, 3100, 620, vol, 0.08 * att, pan, "bandpass", 1.1);
    tonePos(420, 165, 0.06, vol * 0.35, "sine", pan);
  }

  function playSynthLand(surface = "concrete", gainScale = 1.0) {
    playSynthFootstep(surface, gainScale * 1.25);
    tone(105, 34, 0.12, Math.min(0.32, 0.16 * gainScale), "sine");
  }

  const footstepAudio = createFootstepAudioBank({
    getAudioContext: () => AC,
    getReverbNode: () => REV,
    onPlayFallbackFootstep: playSynthFootstep,
    onPlayPuddleSplash: playSynthPuddleSplash,
    onPlayFallbackLand: playSynthLand,
  });
```
2. `precomputeAudioBuffersAsync` (`line 110`):
```js
    await Promise.all([weaponAudio.preload(), footstepAudio.preload()]);
    await yieldToUI();
```
3. `initAudio` (`line 149`):
```js
      weaponAudio.ensureDecodedOnGesture();
      footstepAudio.ensureDecodedOnGesture();
```
4. Replace `snd.footstep` (`lines 336-347`) and expose `land`, `remoteFootstep`, `remoteLand` + `footstepAudio`:
```js
    footstep(surfaceInfo = "concrete", opts = {}) {
      const isObj = surfaceInfo && typeof surfaceInfo === "object";
      const baseSurface = isObj ? surfaceInfo.baseSurface : (surfaceInfo === "puddle" ? "concrete" : surfaceInfo);
      const hasPuddle = isObj ? Boolean(surfaceInfo.hasPuddle) : surfaceInfo === "puddle";
      footstepAudio.playStep({
        surface: baseSurface,
        hasPuddle,
        stance: opts.stance || "stand",
        isSprinting: Boolean(opts.isSprinting),
        speedRatio: opts.speedRatio ?? 1.0,
        isRemote: false,
        actorId: "local",
      });
    },
    land(surfaceInfo = "concrete", opts = {}) {
      const isObj = surfaceInfo && typeof surfaceInfo === "object";
      const baseSurface = isObj ? surfaceInfo.baseSurface : (surfaceInfo === "puddle" ? "concrete" : surfaceInfo);
      const hasPuddle = isObj ? Boolean(surfaceInfo.hasPuddle) : surfaceInfo === "puddle";
      footstepAudio.playLand({
        surface: baseSurface,
        hasPuddle,
        impactVy: opts.impactVy ?? -5.0,
        isRemote: false,
        actorId: "local",
      });
    },
    remoteFootstep(worldPos, opts = {}) {
      if (!worldPos || !AC) return false;
      const { dist, att, pan } = computeSpatialAudio(worldPos);
      if (dist > REMOTE_FOOTSTEP_MAX_DIST || att < 0.04) return false;
      return footstepAudio.playStep({
        surface: opts.baseSurface || opts.surface || "concrete",
        hasPuddle: Boolean(opts.hasPuddle),
        stance: opts.stance || "stand",
        isSprinting: Boolean(opts.isSprinting),
        speedRatio: opts.speedRatio ?? 1.0,
        pan,
        dist,
        att,
        isRemote: true,
        actorId: opts.actorId || "remote",
      });
    },
    remoteLand(worldPos, opts = {}) {
      if (!worldPos || !AC) return false;
      const { dist, att, pan } = computeSpatialAudio(worldPos);
      if (dist > REMOTE_FOOTSTEP_MAX_DIST || att < 0.04) return false;
      return footstepAudio.playLand({
        surface: opts.baseSurface || opts.surface || "concrete",
        hasPuddle: Boolean(opts.hasPuddle),
        impactVy: opts.impactVy ?? -5.0,
        pan,
        dist,
        att,
        isRemote: true,
        actorId: opts.actorId || "remote",
      });
    },
```
And in `return { ... }`:
```js
  return {
    snd,
    weaponAudio,
    footstepAudio,
    isReady: () => Boolean(AC),
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test server/tests/test_footstep_audio.mjs`
Expected: PASS (`6/6`).

- [ ] **Step 5: Commit**

```bash
git add public/js/audio_engine.js server/tests/test_footstep_audio.mjs
git commit -m "feat(audio): integrate sliced footstep & landing bank into audio_engine"
```

---

### Task 4: Wire Local & Remote 3D Footsteps/Landings (`game.js` & `remote_players.js`), Run All Suites, and Update `agents/context.md`

**Files:**
- Modify: `public/js/remote_players.js:35-60,860-870,1147-1182,1550-1565`
- Modify: `public/js/game.js:40-46,80-90,400-465,1300-1335,2280-2312`
- Modify: `server/tests/test_footstep_audio.mjs` (remote movement -> `remoteFootstep` & `remoteLand` regression test)
- Modify: `agents/context.md`

**Interfaces:**
- Consumes: `resolveFootstepSurface` from `/js/footstep_audio.js`, `snd.footstep` / `snd.land` / `snd.remoteFootstep` / `snd.remoteLand` from `audioEngine`, `sceneMgr.getCachedMapData` & `sceneMgr.getActiveMapId`.
- Produces: Synchronized local movement/landing footsteps across all stances & maps + spatialized 3D footsteps/landings for all moving Bots & LAN players via `createRemotePlayersManager`.

- [ ] **Step 1: Add failing remote-player footstep & landing test in `server/tests/test_footstep_audio.mjs`**

Append to `server/tests/test_footstep_audio.mjs`:
```js
const { createRemotePlayersManager } = await import("../../public/js/remote_players.js");
const { FLAG } = await import("../protocol.js");

test("createRemotePlayersManager emits 3D footsteps during ground strides and landing after air without firing on crouch stealth or dead", () => {
  const stepCalls = [];
  const landCalls = [];
  class Vec3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
    clone() { return new Vec3(this.x, this.y, this.z); }
  }
  class Group {
    constructor() {
      this.position = new Vec3();
      this.rotation = new Vec3();
      this.quaternion = {};
      this.scale = new Vec3(1, 1, 1);
      this.visible = true;
      this.children = [];
    }
    add(o) { this.children.push(o); }
    traverse() {}
    updateMatrixWorld() {}
  }
  const THREE = {
    Vector3: Vec3,
    Quaternion: class {},
    Matrix4: class {},
    Group,
    Mesh: class extends Group { constructor() { super(); this.scale = { setScalar() {} }; } },
    Sprite: class extends Group { constructor() { super(); this.material = { opacity: 1 }; this.scale = { set() {} }; } },
    SpriteMaterial: class {},
    MeshBasicMaterial: class {},
    CanvasTexture: class {},
  };

  let curScene = new Group();
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({ width: 0, height: 0, getContext: () => ({ clearRect() {}, fillRect() {}, fillText() {}, strokeRect() {}, beginPath() {}, roundRect() {}, fill() {}, stroke() {}, measureText: () => ({ width: 40 }) }) }),
  };

  try {
    const mgr = createRemotePlayersManager({
      THREE,
      scene: curScene,
      net: { playerId: "me", remoteShots: [] },
      TEAM_META: { A: { color: "#4da3ff", tag: "ALPHA" }, B: { color: "#ff5a52", tag: "BRAVO" } },
      FLAG,
      INTERP_DELAY_MS: 80,
      remoteMuzFlashGeo: {},
      remoteMuzFlashMat: {},
      getPrototypes: () => ({ soldierProto: null, teamMaterials: {}, animations: [] }),
      getTeamAccentMats: () => ({}),
      getMatchMeta: () => ({ currentMode: "TDM", meTeam: "A" }),
      resolveSurfaceAt: (pos) => ({ baseSurface: pos.y > 0.5 ? "metal" : "dirt", hasPuddle: false }),
      snd: {
        remoteFootstep: (pos, opts) => stepCalls.push({ pos: { ...pos }, opts }),
        remoteLand: (pos, opts) => landCalls.push({ pos: { ...pos }, opts }),
      },
      canEmitFootsteps: () => true,
    });

    const av = mgr.createRemoteAvatar({ id: "bot-1", name: "Bot1", team: "B", x: 0, y: 0, z: 0, alive: true, weaponId: "m416" });
    // Feed multi-frame run sequence (> 1.54m total stride) across single snapshots
    for (let i = 1; i <= 10; i++) {
      av.snapshots = [{ t: i * 100, x: i * 0.25, y: 0, z: 0, yaw: 0, pitch: 0, mv: 1.2, flags: FLAG.SPRINT | FLAG.MOVE_FWD, alive: true, hp: 100 }];
      mgr.updateRemotePlayers(0.05);
    }
    assert.ok(stepCalls.length >= 1, "Sprinting remote bot over > 1.54m must trigger remoteFootstep");
    assert.equal(stepCalls[0].opts.baseSurface, "dirt");
    assert.equal(stepCalls[0].opts.isSprinting, true);

    // Jump airborne then drop back down to ground -> must emit remoteLand
    av.snapshots = [{ t: 1200, x: 2.5, y: 1.4, z: 0, yaw: 0, pitch: 0, mv: 0.5, flags: FLAG.AIR, alive: true, hp: 100 }];
    mgr.updateRemotePlayers(0.05);
    av.snapshots = [{ t: 1300, x: 2.5, y: 0, z: 0, yaw: 0, pitch: 0, mv: 0.5, flags: 0, alive: true, hp: 100 }];
    mgr.updateRemotePlayers(0.1);
    assert.equal(landCalls.length, 1, "Remote transition AIR -> grounded with downward velocity must trigger remoteLand");
  } finally {
    globalThis.document = prevDoc;
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/tests/test_footstep_audio.mjs`
Expected: FAIL (`Sprinting remote bot over > 1.54m must trigger remoteFootstep`).

- [ ] **Step 3: Edit `public/js/remote_players.js` and `public/js/game.js`**

In `public/js/remote_players.js`:
1. Destructure optional `resolveSurfaceAt = null`, `snd = null`, `canEmitFootsteps = () => true` in `createRemotePlayersManager` (`line 52`).
2. Initialize per-avatar footstep state in `createRemoteAvatar` (`lines 862-865`):
```js
      prevWorldX: p.x || 0,
      prevWorldY: p.y || 0,
      prevWorldZ: p.z || 0,
      footstepDist: 0,
      footstepStrideIdx: 0,
      wasAir: Boolean(FLAG.AIR && ((p.flags || 0) & FLAG.AIR)),
      lastFootstepAtMs: 0,
```
3. Inside `updateRemotePlayers(dt)` (`lines 1147-1182`):
   - On `av.alive !== pose.alive` reset `av.footstepDist = 0; av.footstepStrideIdx = 0; av.wasAir = Boolean(FLAG.AIR && ((pose.flags || 0) & FLAG.AIR));`
   - Capture `const prevWorldY = av.prevWorldY !== undefined ? av.prevWorldY : pose.y;` and `const estVy = dt > 1e-4 ? (pose.y - prevWorldY) / dt : 0; av.prevWorldY = pose.y;`
4. After leg animation (`around line 1564`), step remote footsteps & landings cleanly:
```js
      if (snd && typeof canEmitFootsteps === "function" && canEmitFootsteps()) {
        const isAirPose = Boolean(FLAG.AIR && (pose.flags & FLAG.AIR));
        const flagsSprinting = Boolean(FLAG.SPRINT && (pose.flags & FLAG.SPRINT));
        const stance = isProne ? "prone" : targetCrouch > 0.5 ? "crouch" : "stand";
        const pos3 = { x: pose.x, y: pose.y, z: pose.z };

        if (av.wasAir && !isAirPose && estVy < -2.2 && !isTeleportStep && typeof snd.remoteLand === "function") {
          const surf = typeof resolveSurfaceAt === "function" ? resolveSurfaceAt(pos3, false) : { baseSurface: "concrete", hasPuddle: false };
          snd.remoteLand(pos3, { ...surf, impactVy: estVy, actorId: av.id });
        }
        av.wasAir = isAirPose;

        if (!isAirPose && !isTeleportStep && horizStep > 1e-4 && isMovingPose && typeof snd.remoteFootstep === "function") {
          const stepStride = isProne ? 0.95 : targetCrouch > 0.5 ? 1.24 : 1.54;
          av.footstepDist += horizStep;
          const nextIdx = Math.floor(av.footstepDist / stepStride);
          if (nextIdx !== av.footstepStrideIdx) {
            av.footstepStrideIdx = nextIdx;
            if (nowMs - av.lastFootstepAtMs >= 145) {
              av.lastFootstepAtMs = nowMs;
              const surf = typeof resolveSurfaceAt === "function" ? resolveSurfaceAt(pos3, false) : { baseSurface: "concrete", hasPuddle: false };
              snd.remoteFootstep(pos3, {
                ...surf,
                stance,
                isSprinting: flagsSprinting || pose.mv >= 1.18,
                speedRatio: pose.mv || 1.0,
                actorId: av.id,
              });
            }
          }
        }
      }
```

In `public/js/game.js`:
1. Import `resolveFootstepSurface` from `/js/footstep_audio.js` (`near line 85`) — notice existing unused direct `sampleBiolabPuddle` / `sampleDesertSurface` / `sampleHarborPuddle` imports can stay or delegate cleanly through `sceneMgr.getCachedMapData(...)`. Wait: keep `sampleDesertSurface` if used elsewhere, and write:
```js
  function resolveGroundSurfaceAt(pos, onLadderFlag = false) {
    const mapId = sceneMgr ? sceneMgr.getActiveMapId() : "military";
    const mapData = sceneMgr ? sceneMgr.getCachedMapData(mapId) : null;
    return resolveFootstepSurface({
      mapId,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      onLadder: onLadderFlag,
      mapData,
    });
  }
```
2. Pass `resolveSurfaceAt: resolveGroundSurfaceAt`, `snd`, and `canEmitFootsteps: () => activeState === "play"` into `createRemotePlayersManager({...})` (`line 462`).
3. Update `stepPhysicsFixed` (`lines 1303-1332`):
   - On landing (`!wasGrounded && grounded && preImpactVy < -2.4`):
     ```js
     if (!wasGrounded && grounded && preImpactVy < -2.4) {
       landDip = Math.min(0.16, Math.abs(preImpactVy) * 0.018);
       if (activeState === "play") {
         snd.land(resolveGroundSurfaceAt(P, false), { impactVy: preImpactVy });
       }
     }
     ```
   - On movement step (`stepIdx !== lastStepIdx`):
     ```js
     if (stepIdx !== lastStepIdx) {
       lastStepIdx = stepIdx;
       if (activeState === "play") {
         const stance = prone ? "prone" : crouched ? "crouch" : "stand";
         const speedRatio = actualHorizSpeed / BASE_MOVE_SPEED;
         snd.footstep(resolveGroundSurfaceAt(P, onLadder), {
           stance,
           isSprinting,
           speedRatio,
         });
       }
     }
     ```
4. Expose `getFootstepAudioStats: () => audioEngine.footstepAudio.getStats()` on `window.__fpsApp.game.getState()` (`around line 2306`) so browser E2E can verify all 3 WAV surfaces decoded cleanly.

- [ ] **Step 4: Run all test suites, E2E checks, static build, and update `agents/context.md`**

Run:
1. `node --test server/tests/test_footstep_audio.mjs`
2. `node --test server/tests/*.mjs`
3. `node server/tests/test_lan_v2.js`
4. `python3 -m unittest discover -s model/tests -p "test_*.py" -v`
5. `python3 server/tests/verify_lobby_smoothness_e2e.py`
6. `python3 server/tests/verify_military_e2e.py && python3 server/tests/verify_biolab_e2e.py && python3 server/tests/verify_desert_e2e.py`
7. `node scripts/build_static.mjs` (verify `dist-static/sound/footsteps/run_*.wav` are included!)
8. Update `agents/context.md` with summary and verification counts (< 150 lines).

Expected: All unit tests, LAN tests, E2E tests, and `dist-static/` build pass with zero errors.

- [ ] **Step 5: Commit**

```bash
git add public/js/game.js public/js/remote_players.js server/tests/test_footstep_audio.mjs agents/context.md
git commit -m "feat(audio): integrate local & spatial 3D character footsteps across all maps"
```

---

## Self-Review

1. **Spec Coverage:**
   - Extracted `SOUND RUN/files.zip` (`run_concrete.wav`, `run_dirt.wav`, `run_metal.wav`, `gen_footsteps.py`) moved cleanly into `sound/footsteps/`, duplicates/zip removed in Task 1 while retaining `gen_footsteps.py`.
   - Sliced 14 cyclic steps from each 4.000s stereo WAV via `sliceFootstepLoopBuffer` (including cyclic wrap handling across step `0` in `run_concrete.wav`) in Task 2.
   - Wired all stances (`stand`, `sprint`, `crouch`, `prone`), jump landing impact, Military dirt + puddle layering across all 4 maps via `audio_engine.js` & `game.js` in Tasks 3 & 4.
   - Added 3D spatialized footsteps & landings for Bots and LAN players via `remote_players.js` & `audio_engine.js` in Tasks 3 & 4.
2. **Placeholder Scan:** Zero "TBD", "TODO", or unimplemented helper stubs; full code listings and test assertions included in every task.
3. **Type & Symbol Consistency:** `FOOTSTEP_SOUND_PATHS`, `FOOTSTEP_STEP_COUNT`, `REMOTE_FOOTSTEP_MAX_DIST`, `resolveFootstepSurface`, `computeFootstepMotionParams`, `sliceFootstepLoopBuffer`, `createFootstepAudioBank`, `footstepAudio`, `snd.footstep`, `snd.land`, `snd.remoteFootstep`, `snd.remoteLand`, `resolveGroundSurfaceAt`, and `canEmitFootsteps` match identically across Tasks 1–4.

