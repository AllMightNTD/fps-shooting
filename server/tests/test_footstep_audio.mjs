/**
 * AAA unit & integration tests for footstep audio slicing, surface resolution,
 * stance/spatial scaling, audio_engine wiring, remote footsteps, and WAV HTTP serving.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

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

    const badSubRes = await httpGetRaw(`http://127.0.0.1:${port}/sound/footsteps/sub/run_concrete.wav`);
    const travRes = await httpGetRaw(`http://127.0.0.1:${port}/sound/../package.json`);
    assert.equal(badSubRes.status, 404);
    assert.equal(travRes.status, 404);
  } finally {
    await srv.stop();
  }
});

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
    createOscillator: () => ({
      type: "sine",
      frequency: makeParam(440),
      connect(next) { return next; },
      start() {},
      stop() {},
    }),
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

test("sliceFootstepLoopBuffer extracts 14 non-silent cyclic slices on fake and real WAV files including wrapped step 0", () => {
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

  for (const urlPath of EXPECTED_WAV_URLS) {
    const diskBuf = fs.readFileSync(path.resolve(urlPath.slice(1)));
    let pos = 12;
    let dataOffset = 44;
    let dataSize = diskBuf.length - 44;
    while (pos + 8 <= diskBuf.length) {
      const id = diskBuf.subarray(pos, pos + 4).toString("ascii");
      const sz = diskBuf.readUInt32LE(pos + 4);
      if (id === "data") {
        dataOffset = pos + 8;
        dataSize = Math.min(sz, diskBuf.length - dataOffset);
        break;
      }
      pos += 8 + sz + (sz % 2);
    }
    const totalFrames = Math.floor(dataSize / 4);
    const realL = new Float32Array(totalFrames);
    const realR = new Float32Array(totalFrames);
    for (let i = 0; i < totalFrames; i++) {
      realL[i] = diskBuf.readInt16LE(dataOffset + i * 4) / 32768;
      realR[i] = diskBuf.readInt16LE(dataOffset + i * 4 + 2) / 32768;
    }
    const realSliced = sliceFootstepLoopBuffer(ac, {
      sampleRate: 44100,
      length: totalFrames,
      numberOfChannels: 2,
      getChannelData: (c) => (c === 0 ? realL : realR),
    });
    assert.equal(realSliced.localSlices.length, FOOTSTEP_STEP_COUNT);
    for (let s = 0; s < FOOTSTEP_STEP_COUNT; s++) {
      const sl = realSliced.localSlices[s].getChannelData(0);
      const sr = realSliced.localSlices[s].getChannelData(1);
      let maxAbs = 0;
      for (let k = 0; k < sl.length; k++) maxAbs = Math.max(maxAbs, Math.abs(sl[k]), Math.abs(sr[k]));
      assert.ok(maxAbs > 0.2, `${urlPath} slice ${s} peak too low: ${maxAbs}`);
    }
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
  const fallbacks = [];
  const puddles = [];
  const lands = [];
  const fetched = [];

  const bank = createFootstepAudioBank({
    getAudioContext: () => ac,
    getReverbNode: () => ({ id: "rev" }),
    fetchFn: async (url) => {
      fetched.push(url);
      return { ok: true, async arrayBuffer() { return new ArrayBuffer(128); } };
    },
    onPlayFallbackFootstep: (s) => fallbacks.push(s),
    onPlayPuddleSplash: (a, p, g) => puddles.push({ a, p, g }),
    onPlayFallbackLand: (s) => lands.push(s),
  });

  assert.equal(bank.playStep({ surface: "metal", hasPuddle: false }), false);
  assert.equal(bank.playLand({ surface: "dirt", impactVy: -6 }), false);
  assert.deepEqual(fallbacks, ["metal"]);
  assert.deepEqual(lands, ["dirt"]);

  await bank.preload();
  assert.equal(fetched.length, Object.keys(FOOTSTEP_SOUND_PATHS).length);
  const stats = bank.getStats();
  assert.equal(stats.decodedCount, 3);
  assert.equal(stats.sliceCounts.concrete, FOOTSTEP_STEP_COUNT);

  const okLocal = bank.playStep({ surface: "concrete", hasPuddle: true, stance: "stand", isSprinting: true });
  assert.equal(okLocal, true);
  assert.equal(puddles.length, 1);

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

  const beforeLen = started.length;
  const suppressedFar = bank.playStep({ surface: "concrete", isRemote: true, actorId: "bot-far", dist: 40, pan: 0.5, att: 0.1 });
  assert.equal(suppressedFar, false);
  assert.equal(started.length, beforeLen);
});

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("/js/")) {
      const target = pathToFileURL(path.join(path.resolve("public/js"), specifier.slice(4))).href;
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

const { createRemotePlayersManager } = await import("../../public/js/remote_players.js");
const { FLAG } = await import("../weapons.js");

test("createRemotePlayersManager emits 3D footsteps during ground strides and landing after air without firing when dead", () => {
  const stepCalls = [];
  const landCalls = [];
  const makeVec = () => ({
    x: 0, y: 0, z: 0,
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; },
    copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; },
    setScalar(s) { return this.set(s, s, s); },
    addScaledVector() { return this; },
    subVectors() { return this; },
    lengthSq() { return 1; },
    normalize() { return this; },
    applyQuaternion() { return this; },
  });
  const makeNode = (name = "") => {
    const n = {
      name,
      children: [],
      position: makeVec(),
      rotation: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
      scale: makeVec().set(1, 1, 1),
      quaternion: { x: 0, y: 0, z: 0, w: 1, copy() { return this; }, invert() { return this; }, multiply() { return this; }, setFromRotationMatrix() { return this; } },
      layers: { set() {} },
      userData: {},
      visible: true,
      add(...items) { for (const it of items) { it.parent = n; n.children.push(it); } },
      remove(it) { n.children = n.children.filter((c) => c !== it); },
      traverse(fn) { fn(n); for (const c of n.children) c.traverse(fn); },
      getObjectByName(q) {
        if (n.name === q) return n;
        for (const c of n.children) { const r = c.getObjectByName(q); if (r) return r; }
        return null;
      },
      clone(recursive = true) {
        const copy = makeNode(n.name);
        if (recursive) for (const c of n.children) copy.add(c.clone(true));
        return copy;
      },
      updateMatrixWorld() {},
    };
    return n;
  };
  const THREE = {
    Vector3: function () { return makeVec(); },
    Quaternion: function () { return makeNode().quaternion; },
    Matrix4: function () { return { lookAt() {} }; },
    Group: function () { return makeNode("group"); },
    Object3D: function () { return makeNode("obj"); },
    Mesh: function (g, m) { const n = makeNode("mesh"); n.isMesh = true; n.geometry = g; n.material = m; return n; },
    BoxGeometry: function () { return {}; },
    SphereGeometry: function () { return {}; },
    MeshBasicMaterial: function (o) { return o || {}; },
    MeshStandardMaterial: function (o) { return o || {}; },
    Sprite: function () { const s = makeNode("sprite"); s.material = { opacity: 1 }; return s; },
    SpriteMaterial: function () { return {}; },
    CanvasTexture: function () { return {}; },
    MathUtils: { lerp: (a, b, t) => a + (b - a) * t },
  };

  const curScene = new THREE.Group();
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => new Proxy({}, { get: (_, k) => (k === "measureText" ? () => ({ width: 40 }) : () => {}) }),
    }),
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
    for (let i = 1; i <= 10; i++) {
      av.snapshots = [{ t: i * 100, x: i * 0.25, y: 0, z: 0, yaw: 0, pitch: 0, mv: 1.2, flags: FLAG.SPRINT | FLAG.MOVE_FWD, alive: true, hp: 100 }];
      mgr.updateRemotePlayers(0.05);
    }
    assert.ok(stepCalls.length >= 1, "Sprinting remote bot over > 1.54m must trigger remoteFootstep");
    assert.equal(stepCalls[0].opts.baseSurface, "dirt");
    assert.equal(stepCalls[0].opts.isSprinting, true);

    av.snapshots = [{ t: 1200, x: 2.5, y: 1.4, z: 0, yaw: 0, pitch: 0, mv: 0.5, flags: FLAG.AIR, alive: true, hp: 100 }];
    mgr.updateRemotePlayers(0.05);
    av.snapshots = [{ t: 1300, x: 2.5, y: 0, z: 0, yaw: 0, pitch: 0, mv: 0.5, flags: 0, alive: true, hp: 100 }];
    mgr.updateRemotePlayers(0.1);
    assert.equal(landCalls.length, 1, "Remote transition AIR -> grounded with downward velocity must trigger remoteLand");

    const stepsBeforeDead = stepCalls.length;
    av.snapshots = [{ t: 1400, x: 4.5, y: 0, z: 0, yaw: 0, pitch: 0, mv: 1.2, flags: FLAG.SPRINT | FLAG.MOVE_FWD, alive: false, hp: 0 }];
    mgr.updateRemotePlayers(0.05);
    assert.equal(stepCalls.length, stepsBeforeDead, "Dead avatar must not emit footsteps");
  } finally {
    globalThis.document = prevDoc;
  }
});
