/**
 * TDD tests for Review Focus #4:
 * - createMapSwitchGuard background preload coalescing, stale handling, no active-scene hijack
 * - Low-tier VRAM budget (skip background GPU warmup, upgrade cleanly on foreground switch)
 * - scene_manager.startBackgroundMapPreload() queueing, idle/busy yielding, state preservation,
 *   getLoadingStats() backgroundPreload + cacheSource, and Harbor lights/lightning + bounds parity
 */

import assert from "node:assert/strict";
import test from "node:test";

import { QUALITY_PRESETS, resolveQualityPreset } from "../../public/js/graphics_quality.js";
import {
  collectSceneTextures,
  compileScenePass,
  createLoadingTracker,
  createMapSwitchGuard,
  normalizeMapId,
  warmupTexturesChunked,
  yieldToUI,
} from "../../public/js/loading_manager.js";
import { createSceneManager } from "../../public/js/scene_manager.js";

test("background preload shares in-flight promise with user switch, avoids hijacking active map, and handles stale warmup", async () => {
  // 1. Coalescing: background build in-flight -> user clicks same map -> 1 build call, bg resolves stale, user activates
  const readySet = new Set(["military"]);
  let activeId = "military";
  const buildCalls = [];
  const warmCalls = [];
  let releaseDesert = null;

  const guard = createMapSwitchGuard({
    isMapReady: (id) => readySet.has(id),
    getActiveMapId: () => activeId,
    activateCached: (id) => {
      activeId = id;
    },
    buildAndWarmup: async (id, opts) => {
      buildCalls.push(id);
      if (id === "desert") {
        await new Promise((r) => {
          releaseDesert = r;
        });
      }
      if (!opts.isStale()) warmCalls.push(id);
      readySet.add(id);
    },
  });

  const bgProm = guard.ensureMapReady("desert", { background: true });
  assert.equal(guard.isBusy(), false, "Background preload must not block foreground isBusy()");
  const userProm = guard.ensureMapReady("desert");
  assert.equal(guard.isBusy(), true, "Foreground join must mark guard busy");
  assert.equal(buildCalls.length, 1, "User click must join existing background build");

  releaseDesert();
  const [bgRes, userRes] = await Promise.all([bgProm, userProm]);
  assert.equal(bgRes.status, "stale");
  assert.equal(bgRes.ok, false);
  assert.equal(userRes.ok, true);
  assert.equal(activeId, "desert");
  assert.deepEqual(warmCalls, ["desert"]);
  assert.equal(guard.isBusy(), false);

  // 2. Uninterrupted background preload caches without hijacking activeId
  const bgBiolab = await guard.ensureMapReady("biolab", { background: true });
  assert.equal(bgBiolab.ok, true);
  assert.equal(bgBiolab.status, "preloaded");
  assert.equal(readySet.has("biolab"), true);
  assert.equal(activeId, "desert", "Background preload must NOT steal active map");

  // 3. Background preload preempted by user switching to another map skips warmup and returns stale
  let releaseHarbor = null;
  const ready2 = new Set(["military", "biolab"]);
  let active2 = "military";
  const warm2 = [];
  const guard2 = createMapSwitchGuard({
    isMapReady: (id) => ready2.has(id),
    getActiveMapId: () => active2,
    activateCached: (id) => {
      active2 = id;
    },
    buildAndWarmup: async (id, opts) => {
      if (id === "harbor") {
        await new Promise((r) => {
          releaseHarbor = r;
        });
      }
      if (!opts.isStale()) warm2.push(id);
      ready2.add(id);
    },
  });
  const bgHarbor = guard2.ensureMapReady("harbor", { background: true });
  const syncRes = guard2.activateSyncIfCached("biolab");
  assert.equal(syncRes.ok, true);
  assert.equal(active2, "biolab");
  releaseHarbor();
  const bgHarborRes = await bgHarbor;
  assert.equal(bgHarborRes.status, "stale");
  assert.deepEqual(warm2, [], "Preempted background preload should skip stale warmup");
  assert.equal(active2, "biolab");
});

test("low-tier background preload skips GPU warmup and upgrades cleanly on foreground switch without rebuilding", async () => {
  const ramBuilt = new Set(["military"]);
  const gpuWarmed = new Set(["military"]);
  let activeId = "military";
  const ramCalls = [];
  const warmCalls = [];
  let releaseDesertRam = null;

  const guard = createMapSwitchGuard({
    isMapReady: (id) => ramBuilt.has(id) && gpuWarmed.has(id),
    getActiveMapId: () => activeId,
    activateCached: (id) => {
      activeId = id;
    },
    buildAndWarmup: async (id, opts) => {
      if (!ramBuilt.has(id)) {
        ramCalls.push(id);
        if (id === "desert") {
          await new Promise((r) => {
            releaseDesertRam = r;
          });
        }
        ramBuilt.add(id);
      }
      if (opts.warmupGpu !== false && !opts.isStale()) {
        warmCalls.push(id);
        gpuWarmed.add(id);
      }
    },
  });

  // Low-tier background preload builds RAM only while user clicks mid-flight -> joins RAM, then runs GPU warmup once
  const bgProm = guard.ensureMapReady("desert", { background: true, warmupGpu: false });
  const userProm = guard.ensureMapReady("desert", { warmupGpu: true });
  assert.equal(ramCalls.length, 1);
  releaseDesertRam();
  const [bgRes, userRes] = await Promise.all([bgProm, userProm]);
  assert.equal(bgRes.status, "stale");
  assert.equal(userRes.ok, true);
  assert.equal(activeId, "desert");
  assert.equal(ramCalls.length, 1, "Must not re-fetch/re-parse map data on foreground upgrade");
  assert.deepEqual(warmCalls, ["desert"]);
});

function createSceneMgrHarness({ detectedQualityTier = "medium", engineMode = "idle", yieldToUI: customYieldToUI, supportsCompileAsync = false } = {}) {
  class Vec3 {
    constructor(x = 0, y = 0, z = 0) {
      this.x = x;
      this.y = y;
      this.z = z;
    }
    set(x, y, z) {
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    }
    copy(v) {
      this.x = v.x;
      this.y = v.y;
      this.z = v.z;
      return this;
    }
    clone() {
      return new Vec3(this.x, this.y, this.z);
    }
  }
  class Color {
    constructor(hex = 0) {
      this.hex = hex;
      this.r = ((hex >> 16) & 255) / 255;
      this.g = ((hex >> 8) & 255) / 255;
      this.b = (hex & 255) / 255;
    }
    setHex(h) {
      this.hex = h;
      return this;
    }
    setRGB(r, g, b) {
      this.r = r;
      this.g = g;
      this.b = b;
      return this;
    }
    copy(c) {
      this.hex = c.hex;
      this.r = c.r;
      this.g = c.g;
      this.b = c.b;
      return this;
    }
  }
  class FogExp2 {
    constructor(color, density) {
      this.color = new Color(color);
      this.density = density;
    }
  }
  class Group {
    constructor() {
      this.children = [];
      this.visible = true;
      this.position = new Vec3();
      this.rotation = new Vec3();
    }
    add(...objs) {
      this.children.push(...objs);
    }
    remove(obj) {
      this.children = this.children.filter((c) => c !== obj);
    }
    traverse(fn) {
      fn(this);
      for (const c of this.children) {
        if (c && typeof c.traverse === "function") c.traverse(fn);
        else if (c) fn(c);
      }
    }
  }
  class Mesh {
    constructor(geometry, material) {
      this.geometry = geometry || { dispose() {} };
      this.material = material || { dispose() {} };
      this.position = new Vec3();
      this.rotation = new Vec3();
      this.scale = new Vec3(1, 1, 1);
      this.visible = true;
      this.castShadow = false;
    }
  }
  const THREE = {
    Vector3: Vec3,
    Color,
    FogExp2,
    Group,
    Mesh,
    CircleGeometry: class { rotateX() {} dispose() {} },
    RingGeometry: class { rotateX() {} dispose() {} },
    MeshBasicMaterial: class { dispose() {} },
    LinearEncoding: 3000,
    sRGBEncoding: 3001,
  };

  const gameState = { engineMode, activeState: "menu", meAlive: true, hp: 100, P: new Vec3(), activeSlot: 1 };
  const S = new Group();
  S.background = new Color(0x050a11);
  S.fog = new FogExp2(0x050a11, 0.025);
  const cam = {
    position: new Vec3(),
    rotation: new Vec3(),
    quaternion: { copy() {} },
    fov: 75,
    far: 260,
    layers: { set() {} },
    lookAt() {},
    updateProjectionMatrix() {},
    updateMatrixWorld() {},
  };
  const vmCam = {
    position: new Vec3(),
    quaternion: { copy() {} },
    layers: { set() {} },
    updateMatrixWorld() {},
  };

  let pixelRatio = 1;
  const compileCalls = [];
  const R = {
    domElement: { style: { filter: "" } },
    shadowMap: { enabled: true, type: 1, needsUpdate: false },
    outputEncoding: THREE.sRGBEncoding,
    toneMappingExposure: 1,
    getPixelRatio: () => pixelRatio,
    setPixelRatio: (v) => { pixelRatio = v; },
    setSize() {},
    initTexture() {},
    compile(scene, camera) {
      compileCalls.push({ scene, camera });
    },
    ...(supportsCompileAsync
      ? {
          async compileAsync(scene, camera, targetScene) {
            compileCalls.push({ scene, camera, targetScene, async: true });
          },
        }
      : {}),
    clear() {},
    clearDepth() {},
    render() {},
  };

  const loadCalls = [];
  const sourcesByMap = {
    military: "network",
    biolab: "idb",
    desert: "idb",
    harbor: "network",
  };
  const fogByMap = {
    military: { color: 0x9eb6cb, density: 0.0034 },
    biolab: { color: 0x070d12, density: 0.0175 },
    desert: { color: 0xd9a878, density: 0.008 },
    harbor: { color: 0x050a11, density: 0.025 },
  };

  const unifiedMapLoader = {
    async loadMapScene({ mapId, scene, deferActivate, yieldFn }) {
      loadCalls.push(mapId);
      if (typeof yieldFn === "function") await yieldFn();
      const group = new Group();
      group.name = `${mapId}_map_root`;
      group.visible = !deferActivate;
      scene.add(group);
      const fogSpec = fogByMap[mapId];
      const harborLights =
        mapId === "harbor"
          ? { hemi: { intensity: 0.28 }, moon: { intensity: 0.38 }, warmFill: { intensity: 0.2 } }
          : undefined;
      return {
        mapId,
        group,
        collision: {
          bounds: { minX: -48, maxX: 48, minZ: -48, maxZ: 48 },
          raycastShot: () => null,
        },
        envMap: { isTexture: true, name: `${mapId}_env` },
        extraTextures: [{ isTexture: true, name: `${mapId}_tex` }],
        fogColor: fogSpec.color,
        fogDensity: fogSpec.density,
        source: sourcesByMap[mapId],
        lights: harborLights,
        applyQualityPreset() {},
        setWarmupPassActive() {},
        updateAtmosphere: () => false,
        updateRain: mapId === "harbor" ? () => {} : undefined,
      };
    },
  };

  const noop = () => {};
  const domMap = new Map();
  const $ = (id) => {
    if (!domMap.has(id)) domMap.set(id, { style: { opacity: "0", display: "none" } });
    return domMap.get(id);
  };
  globalThis.window = globalThis.window || {};
  globalThis.innerWidth = 1280;
  globalThis.innerHeight = 720;
  globalThis.devicePixelRatio = 1;

  const initialQuality = resolveQualityPreset("auto", detectedQualityTier);
  const sceneMgr = createSceneManager({
    THREE,
    $,
    R,
    S,
    cam,
    vmCam,
    vmKey: { color: new Color(), intensity: 0 },
    vmFill: { color: new Color(), intensity: 0 },
    vmRim: { color: new Color(), intensity: 0 },
    ballisticsVfx: { clear: noop, applyQualityPreset: noop, setWarmupPassActive: noop, extraTextures: [] },
    muzzleFlashRig: { setWarmupVisible: noop },
    glowTex: { isTexture: true, name: "glow" },
    laserBeam: { visible: false },
    laserDot: { visible: false, position: new Vec3() },
    gun: new Group(),
    flashL: { intensity: 0 },
    remoteMuzFlashGeo: {},
    remoteMuzFlashMat: {},
    assetLoader: {
      getArms: () => ({ armsRoot: null }),
      getPrototypes: () => ({}),
      viewGroups: { m416ViewGroup: { visible: false }, pistolViewGroup: { visible: false }, sniperViewGroup: { visible: false } },
      applyViewmodelWeapon: noop,
      applySoldierTextureAnisotropy: noop,
      applySoldierEnvMap: noop,
      applyIffSettings: noop,
    },
    remoteMgr: { applyEnvMap: noop, buildSoldierVisual: () => ({ root: new Group() }), attachWeaponToRig: noop },
    vmAnim: { gunAnim: noop },
    audioEngine: { syncAmbientAudio: noop, snd: { distantBird: noop, thunder: noop }, hasAudioContext: () => false, updateAmbientWind: noop },
    unifiedMapLoader,
    detectHardwareTier: () => detectedQualityTier,
    resolveQualityPreset,
    computeEffectivePixelRatio: () => 1,
    normalizeQualityChoice: (c) => c || "auto",
    hwInfo: {},
    detectedQualityTier,
    initialQuality,
    normalizeMapId,
    collectSceneTextures,
    compileScenePass,
    createLoadingTracker,
    createMapSwitchGuard,
    warmupTexturesChunked,
    yieldToUI: customYieldToUI || (() => Promise.resolve()),
    yieldAfterPaint: customYieldToUI || (() => Promise.resolve()),
    waitForLobbyFrames: () => Promise.resolve(),
    TEAM_META: {},
    EYE_STAND: 1.65,
    VIEW_LAYER: 1,
    SLOT_TO_WEAPON_ID: { 1: "m416" },
    settings: null,
    getDroneProtos: () => ({
      dMat: { clone: () => ({ dispose() {} }), dispose() {} },
      droneBodyGeo: {},
      droneEyeGeo: {},
      droneEyeMat: {},
      droneRingGeo: {},
    }),
    getGameState: () => gameState,
  });

  return { sceneMgr, gameState, S, R, cam, loadCalls, compileCalls };
}

test("startBackgroundMapPreload queues remaining maps, obeys low-tier VRAM budget, yields when non-idle, and preserves active scene", async () => {
  // 1. Medium/High tier: preloads RAM/IDB/BVH without blocking R.compile() or lobby shadow/cam, then Desert/Harbor reuse RAM and warm GPU once on demand
  const med = createSceneMgrHarness({ detectedQualityTier: "medium" });
  await med.sceneMgr.buildMapAssetsAsync("military");
  med.sceneMgr.activateCachedMap("military");
  await med.sceneMgr.warmupGpuForMap("military", { includeShared: true });
  med.sceneMgr.setSuspended(false);

  // Startup warmup must restore Lobby orbit camera even when prevMapId === target ("military")
  assert.ok(
    Math.abs(med.cam.position.z - (-40)) > 1.0,
    `Expected lobby camera position restored after military warmup, got z=${med.cam.position.z}`,
  );

  // Idle lobby weather tick must NOT force shadowDirty on every frame
  med.sceneMgr.consumeShadowUpdate(false);
  med.sceneMgr.getMilitaryData().updateAtmosphere = () => true;
  med.sceneMgr.updateWeatherAndRain(0.016);
  assert.equal(
    med.sceneMgr.consumeShadowUpdate(false),
    false,
    "Idle lobby updateAtmosphere must not trigger 60Hz shadow map re-renders",
  );

  const compileCountBeforeBg = med.compileCalls.length;
  const prevFogHex = med.S.fog.color.hex;
  await med.sceneMgr.startBackgroundMapPreload();
  const medStats = med.sceneMgr.getLoadingStats(true);

  assert.deepEqual(medStats.cachedMaps, ["military", "biolab", "desert", "harbor"]);
  assert.deepEqual(medStats.warmedMaps, ["military"], "Background preload must skip blocking R.compile()");
  assert.equal(med.compileCalls.length, compileCountBeforeBg, "Background preload must trigger 0 R.compile() calls");
  assert.equal(med.sceneMgr.isSuspended(), false, "Background preload must never suspend render loop");
  assert.equal(medStats.backgroundPreload.status, "done");
  assert.equal(medStats.backgroundPreload.skippedGpuWarmup, true);
  assert.deepEqual(medStats.cacheSource, {
    military: "network",
    biolab: "idb",
    desert: "idb",
    harbor: "network",
  });
  assert.equal(med.sceneMgr.getCurrentActiveMapId(), "military", "Active map must stay military");
  assert.equal(med.sceneMgr.getMilitaryData().group.visible, true);
  assert.equal(med.sceneMgr.getDesertData().group.visible, false);
  assert.equal(med.S.fog.color.hex, prevFogHex, "Active military fog must not be overwritten");

  // Switching to RAM-cached Desert now skips GLB re-fetch/parse and warms GPU once on demand
  const desertLoadsBefore = med.loadCalls.length;
  const switchRes = await med.sceneMgr.prepareMap("desert", { showOverlay: false });
  assert.equal(switchRes.ok, true);
  assert.equal(med.loadCalls.length, desertLoadsBefore, "Must reuse RAM-cached desertData");
  assert.equal(med.sceneMgr.getCurrentActiveMapId(), "desert");
  assert.equal(med.sceneMgr.getLoadingStats(true).warmedMaps.includes("desert"), true);

  // Switching to RAM-cached Harbor uses harborData.lights for lightning without duplicate global lights
  const harborLoadsBefore = med.loadCalls.length;
  const harborSwitch = await med.sceneMgr.prepareMap("harbor", { showOverlay: false });
  assert.equal(harborSwitch.ok, true);
  assert.equal(med.loadCalls.length, harborLoadsBefore, "Must reuse RAM-cached harborData");
  med.sceneMgr.updateWeatherAndRain(0.016);
  const harborLights = med.sceneMgr.getHarborData().lights;
  assert.ok(harborLights && typeof harborLights.hemi.intensity === "number");

  // 2. Low tier: skips GPU warmup on background maps while still caching RAM/IDB data
  const low = createSceneMgrHarness({ detectedQualityTier: "low" });
  await low.sceneMgr.buildMapAssetsAsync("military");
  low.sceneMgr.activateCachedMap("military");
  await low.sceneMgr.warmupGpuForMap("military", { includeShared: true });

  await low.sceneMgr.startBackgroundMapPreload();
  const lowStats = low.sceneMgr.getLoadingStats(true);
  assert.deepEqual(lowStats.cachedMaps, ["military", "biolab", "desert", "harbor"]);
  assert.deepEqual(lowStats.warmedMaps, ["military"], "Low tier must skip background GPU warmup");
  assert.equal(lowStats.backgroundPreload.status, "done");
  assert.equal(lowStats.backgroundPreload.skippedGpuWarmup, true);

  // Foreground switch to low-tier background-cached desert upgrades with GPU warmup without re-loading GLB
  const loadCountBefore = low.loadCalls.length;
  const lowSwitch = await low.sceneMgr.prepareMap("desert", { showOverlay: false });
  assert.equal(lowSwitch.ok, true);
  assert.equal(low.loadCalls.length, loadCountBefore, "Must reuse RAM-cached desertData without re-fetching GLB");
  assert.equal(low.sceneMgr.getLoadingStats(true).warmedMaps.includes("desert"), true);

  // 3. Yielding while engineMode !== "idle": preload pauses until engineMode returns to "idle"
  const busy = createSceneMgrHarness({ detectedQualityTier: "medium", engineMode: "lan" });
  await busy.sceneMgr.buildMapAssetsAsync("military");
  busy.sceneMgr.activateCachedMap("military");
  await busy.sceneMgr.warmupGpuForMap("military", { includeShared: true });

  const preloadProm = busy.sceneMgr.startBackgroundMapPreload();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(busy.loadCalls, ["military"], "Preload must yield while engineMode !== 'idle'");
  busy.gameState.engineMode = "idle";
  await preloadProm;
  assert.deepEqual(busy.loadCalls, ["military", "biolab", "desert", "harbor"]);
});

test("aborted background warmup preserves switched active map, match camera/suspend state, and does not mark stale preload completed", async () => {
  // (a) Direct warmupGpuForMap("desert", { background: true }) preempted mid-yield by activateSyncIfCached("biolab")
  let pauseNextYield = false;
  let resumeYield = null;
  const h1 = createSceneMgrHarness({
    detectedQualityTier: "medium",
    yieldToUI: () => {
      if (!pauseNextYield) return Promise.resolve();
      pauseNextYield = false;
      return new Promise((r) => {
        resumeYield = r;
      });
    },
  });

  await h1.sceneMgr.buildMapAssetsAsync("military");
  h1.sceneMgr.activateCachedMap("military");
  await h1.sceneMgr.warmupGpuForMap("military", { includeShared: true });

  await h1.sceneMgr.buildMapAssetsAsync("biolab");
  await h1.sceneMgr.warmupGpuForMap("biolab");
  await h1.sceneMgr.buildMapAssetsAsync("desert");

  let stale = false;
  const compileBefore = h1.compileCalls.length;
  // Pause at the post-compileScenePass yieldToUI inside warmupGpuForMap's try block
  const origCompile = h1.R.compile.bind(h1.R);
  h1.R.compile = (scene, camera) => {
    origCompile(scene, camera);
    if (h1.compileCalls.length > compileBefore) pauseNextYield = true;
  };

  const desertWarmProm = h1.sceneMgr.warmupGpuForMap("desert", {
    background: true,
    isStale: () => stale,
  });
  while (!resumeYield) await new Promise((r) => setTimeout(r, 2));

  // User switches synchronously to cached biolab while desert warmup is paused mid-flight
  const switchRes = h1.sceneMgr.activateSyncIfCached("biolab");
  assert.equal(switchRes.ok, true);
  stale = true;
  const biolabCamPos = h1.cam.position.clone();
  const biolabEncoding = h1.R.outputEncoding;
  const biolabExposure = h1.R.toneMappingExposure;

  resumeYield();
  resumeYield = null;
  const warmResult = await desertWarmProm;
  assert.equal(warmResult, null);

  assert.equal(h1.sceneMgr.getCurrentActiveMapId(), "biolab");
  assert.equal(h1.sceneMgr.getBiolabData().group.visible, true, "biolab must remain visible");
  assert.equal(h1.sceneMgr.getMilitaryData().group.visible, false, "military must remain hidden");
  assert.equal(h1.sceneMgr.getDesertData().group.visible, false, "desert must remain hidden");
  assert.equal(h1.S.background.hex, 0x070d12, "S.background must match biolab");
  assert.equal(h1.S.fog.color.hex, 0x070d12, "S.fog.color must match biolab");
  assert.equal(h1.S.fog.density, 0.0175, "S.fog.density must match biolab");
  assert.equal(h1.sceneMgr.getActiveEnvMap()?.name, "biolab_env", "activeEnvMap must match biolab");
  assert.equal(h1.R.outputEncoding, biolabEncoding, "outputEncoding must match biolab");
  assert.equal(h1.R.toneMappingExposure, biolabExposure, "toneMappingExposure must match biolab");
  assert.deepEqual(h1.cam.position, biolabCamPos, "lobby camera must stay on biolab");

  // (b) Mid-warmup transition to engineMode !== "idle" must not overwrite player spawn camera or re-suspend
  h1.sceneMgr.setSuspended(true);
  pauseNextYield = false;
  resumeYield = null;
  const compileBefore2 = h1.compileCalls.length;
  h1.R.compile = (scene, camera) => {
    origCompile(scene, camera);
    if (h1.compileCalls.length > compileBefore2) pauseNextYield = true;
  };

  const desertWarmMatchProm = h1.sceneMgr.warmupGpuForMap("desert", { background: true });
  while (!resumeYield) await new Promise((r) => setTimeout(r, 2));

  h1.gameState.engineMode = "solo";
  h1.sceneMgr.setSuspended(false);
  h1.cam.position.set(-18.5, 5.85, 16.5);
  h1.cam.rotation.set(0.12, -0.68, 0);

  resumeYield();
  resumeYield = null;
  const matchWarmRes = await desertWarmMatchProm;
  assert.equal(matchWarmRes, null);
  assert.equal(h1.sceneMgr.isSuspended(), false, "Must NOT re-suspend active match with stale wasSuspended");
  assert.deepEqual(
    { x: h1.cam.position.x, y: h1.cam.position.y, z: h1.cam.position.z },
    { x: -18.5, y: 5.85, z: 16.5 },
    "Must NOT overwrite player spawn camera position",
  );
  assert.deepEqual(
    { x: h1.cam.rotation.x, y: h1.cam.rotation.y, z: h1.cam.rotation.z },
    { x: 0.12, y: -0.68, z: 0 },
    "Must NOT overwrite player spawn camera rotation",
  );

  // (c) startBackgroundMapPreload() preempted on desert -> { status: "stale" } must NOT push desert into completed
  let pausedOnceOnDesert = false;
  let resumePreloadYield = null;
  let h2 = null;
  h2 = createSceneMgrHarness({
    detectedQualityTier: "medium",
    yieldToUI: () => {
      if (
        !pausedOnceOnDesert &&
        h2?.sceneMgr?.getLoadingStats(true).backgroundPreload.currentMapId === "desert"
      ) {
        pausedOnceOnDesert = true;
        return new Promise((r) => {
          resumePreloadYield = r;
        });
      }
      return Promise.resolve();
    },
  });

  await h2.sceneMgr.buildMapAssetsAsync("military");
  h2.sceneMgr.activateCachedMap("military");
  await h2.sceneMgr.warmupGpuForMap("military", { includeShared: true });
  await h2.sceneMgr.buildMapAssetsAsync("biolab");
  await h2.sceneMgr.warmupGpuForMap("biolab");

  const bgPreloadProm = h2.sceneMgr.startBackgroundMapPreload();
  while (!resumePreloadYield) await new Promise((r) => setTimeout(r, 2));

  const syncBiolab = h2.sceneMgr.activateSyncIfCached("biolab");
  assert.equal(syncBiolab.ok, true);
  resumePreloadYield();
  resumePreloadYield = null;
  await bgPreloadProm;

  const stats2 = h2.sceneMgr.getLoadingStats(true);
  assert.equal(h2.sceneMgr.getCurrentActiveMapId(), "biolab");
  assert.equal(h2.sceneMgr.getBiolabData().group.visible, true);
  assert.equal(h2.sceneMgr.getMilitaryData().group.visible, false);
  assert.equal(h2.sceneMgr.getDesertData().group.visible, false);
  assert.equal(h2.S.fog.color.hex, 0x070d12);
  assert.equal(stats2.backgroundPreload.completed.includes("desert"), false, "Preempted stale desert must NOT be marked completed");
  assert.equal(stats2.backgroundPreload.completed.includes("harbor"), true);
});

test("Three.js compileAsync background preload warms non-low maps offscreen for 0ms switches", async () => {
  const h = createSceneMgrHarness({ detectedQualityTier: "medium", supportsCompileAsync: true });
  await h.sceneMgr.buildMapAssetsAsync("military");
  h.sceneMgr.activateCachedMap("military");
  await h.sceneMgr.warmupGpuForMap("military", { includeShared: true });

  await h.sceneMgr.startBackgroundMapPreload();
  const stats = h.sceneMgr.getLoadingStats(true);
  assert.equal(stats.backgroundPreload.status, "done");
  assert.equal(stats.backgroundPreload.skippedGpuWarmup, false);
  assert.deepEqual(stats.warmedMaps, ["military", "biolab", "desert", "harbor"]);
  assert.equal(h.sceneMgr.getCurrentActiveMapId(), "military");
  assert.equal(h.sceneMgr.getMilitaryData().group.visible, true);
  assert.equal(h.sceneMgr.getBiolabData().group.visible, false);

  const biolabLoadsBefore = h.loadCalls.length;
  const sw = await h.sceneMgr.prepareMap("biolab", { showOverlay: false });
  assert.equal(sw.ok, true);
  assert.equal(sw.sync, true);
  assert.equal(sw.elapsedMs, 0);
  assert.equal(h.loadCalls.length, biolabLoadsBefore);
});
