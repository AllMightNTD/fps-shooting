/**
 * AAA unit & integration tests for AWM Scoped Aim Alignment & Ballistics (public/js/combat.js):
 * - First-shot hit point matches exact red-dot reticle center (head / lower-belly) without pre-fire kick offset
 * - Stationary fully-scoped shots settle cleanly onto reticle center without quickscope NDC scatter
 * - Visual tracer stops on enemy targets cleanly and aligns with optic axis when hideWeaponModel is true
 * - Moving / airborne / unscoped shots still preserve ballistic penalties and NaN guards
 */

import assert from "node:assert/strict";
import test from "node:test";

import { WEAPONS, WEAPON_SLOTS, SLOT_TO_WEAPON_ID, FLAG, computeWeaponSpread, getReloadDurationMs } from "../weapons.js";
import { M416_RECOIL_PROFILE, computeRecoilModifiers, createRecoilController } from "../../public/js/recoil.js";
import { AWM_SCOPE_PROFILE, STANCE, createScopeController, stepBallisticStep } from "../../public/js/scope.js";
import { shouldSpawnTracer, computeBulletWhizBy, resolveSurfaceType } from "../../public/js/ballistics_vfx.js";
import { resolveAuthoritativeShot } from "../../public/js/hitreg.js";
import { MSG } from "../protocol.js";
import { createCombatSystem, computeEffectiveShotSpread, applyAngularSpread } from "../../public/js/combat.js";

function createFakeThree() {
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
    clone() { return new Vector3(this.x, this.y, this.z); }
    add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
    sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
    addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
    multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
    length() { return Math.hypot(this.x, this.y, this.z); }
    lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
    dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
    negate() { this.x = -this.x; this.y = -this.y; this.z = -this.z; return this; }
    normalize() {
      const l = this.length() || 1;
      this.x /= l; this.y /= l; this.z /= l;
      return this;
    }
    applyQuaternion(q) {
      const ix = q.w * this.x + q.y * this.z - q.z * this.y;
      const iy = q.w * this.y + q.z * this.x - q.x * this.z;
      const iz = q.w * this.z + q.x * this.y - q.y * this.x;
      const iw = -q.x * this.x - q.y * this.y - q.z * this.z;
      this.x = ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y;
      this.y = iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z;
      this.z = iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x;
      return this;
    }
    applyAxisAngle(axis, angle) {
      const half = angle * 0.5;
      const s = Math.sin(half);
      return this.applyQuaternion({ x: axis.x * s, y: axis.y * s, z: axis.z * s, w: Math.cos(half) });
    }
  }
  class Quaternion {
    constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; }
    copy(q) { this.x = q.x; this.y = q.y; this.z = q.z; this.w = q.w; return this; }
    setFromEuler(pitch, yaw) {
      // YXZ order matching Three.js camera
      const c1 = Math.cos(pitch / 2), s1 = Math.sin(pitch / 2);
      const c2 = Math.cos(yaw / 2), s2 = Math.sin(yaw / 2);
      this.x = s1 * c2;
      this.y = c1 * s2;
      this.z = -s1 * s2;
      this.w = c1 * c2;
      return this;
    }
  }
  class Matrix3 { getNormalMatrix() { return this; } }
  class Object3D {
    constructor() {
      this.position = new Vector3();
      this.quaternion = new Quaternion();
      this.rotation = {
        x: 0,
        y: 0,
        z: 0,
        set: (rx, ry) => {
          this.rotation.x = rx;
          this.rotation.y = ry;
          this.quaternion.setFromEuler(rx, ry);
        },
      };
      this.fov = 75;
      this.aspect = 16 / 9;
      this.visible = true;
      this.intensity = 0;
    }
    updateMatrixWorld() {
      this.quaternion.setFromEuler(this.rotation.x, this.rotation.y);
    }
  }
  class Raycaster {
    constructor() {
      this.far = 140;
      this.ray = {
        origin: new Vector3(),
        direction: new Vector3(0, 0, -1),
        at: (t, out) => out.copy(this.ray.origin).addScaledVector(this.ray.direction, t),
      };
    }
    set(o, d) {
      this.ray.origin.copy(o);
      this.ray.direction.copy(d).normalize();
    }
    setFromCamera(coords, camera) {
      this.ray.origin.copy(camera.position);
      const halfY = Math.tan(((camera.fov || 75) * Math.PI) / 360);
      const halfX = halfY * (camera.aspect || 16 / 9);
      const localDir = new Vector3((coords.x || 0) * halfX, (coords.y || 0) * halfY, -1).normalize();
      this.ray.direction.copy(localDir.applyQuaternion(camera.quaternion)).normalize();
    }
    intersectObjects() { return []; }
  }
  return {
    Vector3,
    Quaternion,
    Matrix3,
    Object3D,
    Raycaster,
    MeshStandardMaterial: function () { return {}; },
    MeshBasicMaterial: function () { return {}; },
    SphereGeometry: function () { return {}; },
    TorusGeometry: function () { return {}; },
    Group: Object3D,
    Mesh: Object3D,
    MathUtils: { lerp: (a, b, t) => a + (b - a) * t },
  };
}

function buildCombatHarness({ distM = 30, aimY = 1.77, moveSpeedX = 0, waitFrames = 18 } = {}) {
  const THREE = createFakeThree();
  const DEG2RAD = Math.PI / 180;
  const cam = new THREE.Object3D();
  cam.position.set(0, 1.84, 0);
  const muz = new THREE.Object3D();
  const flashL = new THREE.Object3D();
  const laserRay = new THREE.Raycaster();
  const firedShots = [];
  const tracers = [];
  const muzzleSmokes = [];
  const state = {
    engineMode: "lan",
    activeState: "play",
    meAlive: true,
    hp: 100,
    isSprinting: false,
    crouched: false,
    prone: false,
    grounded: true,
    curFlags: FLAG.ADS,
    P: new THREE.Vector3(0, 0, 0),
    yaw: 0,
    pitch: Math.atan2(aimY - 1.84, distM),
    velX: moveSpeedX,
    velZ: 0,
    setHp: (v) => { state.hp = v; },
  };
  const lookProxy = {
    get yaw() { return state.yaw; },
    set yaw(v) { state.yaw = v; },
    get pitch() { return state.pitch; },
    set pitch(v) { state.pitch = v; },
  };
  const input = {
    fireHeld: false,
    fireJustPressed: false,
    adsHeld: true,
    adsToggled: true,
    isAdsActive: () => true,
    isDown: () => false,
    clearAds: () => { input.adsHeld = false; input.adsToggled = false; },
    endFrame: () => { input.fireJustPressed = false; },
  };
  const combat = createCombatSystem({
    THREE,
    DEG2RAD,
    WEAPONS,
    WEAPON_SLOTS,
    SLOT_TO_WEAPON_ID,
    FLAG,
    computeWeaponSpread,
    getReloadDurationMs,
    M416_RECOIL_PROFILE,
    computeRecoilModifiers,
    createRecoilController,
    AWM_SCOPE_PROFILE,
    STANCE,
    createScopeController,
    stepBallisticStep,
    shouldSpawnTracer,
    computeBulletWhizBy,
    resolveSurfaceType,
    S: { add() {}, remove() {} },
    cam,
    muz,
    flashL,
    laserRay,
    solid: [],
    ballisticsVfx: {
      spawnMuzzleSmokeAndSparks: (origin, dir) => muzzleSmokes.push({ origin: origin.clone(), dir: dir.clone() }),
      spawnTracer: (from, to) => tracers.push({ from: from.clone(), to: to.clone() }),
      spawnSurfaceImpact: () => ({ surface: "concrete", ricochet: false }),
      spawnBurstSparks: () => {},
      getStats: () => ({}),
    },
    muzzleFlashRig: { mesh: { visible: false }, trigger() {}, update() {} },
    sampleHarborPuddle: null,
    getGround: () => null,
    getViewmodelWorldPoint: (_n, out) => out.set(cam.position.x, cam.position.y - 0.14, cam.position.z - 0.7),
    sceneMgr: { getActiveCollision: () => null, getMilitaryData: () => null, getActiveMapId: () => "military" },
    assetLoader: { applyViewmodelWeapon() {} },
    remoteMgr: { gatherEnemyHitMeshes: (out) => { out.length = 0; return out; } },
    vmAnim: { getAds: () => 1, setAdsZero() {}, gunAnim() {}, onWeaponSwitched() {}, onShotFired() {}, onReloadStarted() {} },
    audioEngine: {
      snd: {
        click() {}, sniperShot() {}, pistolShot() {}, shot() {}, shell() {},
        surfaceImpact() {}, dryClick() {}, reload() {}, hit() {}, boom() {}, scopeClick() {},
      },
      weaponAudio: { stopReload() {}, clearScheduledTimers() {} },
      computeSpatialAudio: () => ({ dist: 1, pan: 0 }),
      getCameraRight: () => new THREE.Vector3(1, 0, 0),
    },
    hudUi: { hud() {}, setHitmarker() {}, triggerDamageVignette() {} },
    input,
    settings: { get: () => ({ sens: 1, adsSens: 0.58, invertY: false, adsMode: "toggle", fov: 75 }) },
    net: {
      clockOffsetMs: 0,
      send: (type, payload) => {
        if (type === MSG.FIRE) firedShots.push(payload);
      },
    },
    MSG,
    $ : () => ({ style: {} }),
    getPlayState: () => state,
    onSoloGameOver: () => {},
    rnd: (lo, hi) => (lo + hi) * 0.5 === 0 ? (hi - lo) * 0.45 : lo + (hi - lo) * 0.9,
    vpAspectGetter: () => 16 / 9,
  });

  combat.switchWeapon(3);
  combat.getWeapons().sniper.equipEndsAt = 0;
  combat.setTestCombat({ aimHeld: true, scopeLevel: 2 });
  // Step enough frames to reach full 5.0x scope overlay (adsT >= 1.0, ~0.36s), WITHOUT waiting extra 0.5s settleTime
  for (let i = 0; i < waitFrames; i++) {
    combat.stepWeaponUpdate(0.02, 1000 + i * 20, true, true, false, false, false, true, moveSpeedX, 0, lookProxy, false);
    cam.fov = combat.getScopeOut().vFov || 75;
    cam.aspect = 16 / 9;
  }
  // Reset yaw/pitch strictly onto target center (strip sway drift so reticle dot sits exactly on aimY)
  state.yaw = 0;
  state.pitch = Math.atan2(aimY - cam.position.y, distM);
  cam.rotation.set(state.pitch, state.yaw, 0);
  cam.updateMatrixWorld(true);

  return { combat, cam, state, firedShots, tracers, muzzleSmokes };
}

test("AWM scoped stationary shots at Head center (1.77m) and Lower Belly (1.00m) hit exact zone without kicking upward", () => {
  // 1. Case tâm đỏ giữa đầu ở cự ly 30m (không đợi quá settleTime sau khi mở hết ống ngắm)
  const target = { id: "enemy1", x: 0, y: 0, z: -30, yaw: 0, flags: 0, alive: true };
  const headRun = buildCombatHarness({ distM: 30, aimY: 1.77, moveSpeedX: 0, waitFrames: 18 });
  assert.equal(headRun.combat.shoot(), true);
  assert.equal(headRun.firedShots.length, 1);

  const headShot = headRun.firedShots[0];
  const headRes = resolveAuthoritativeShot({
    shooterId: "me",
    weaponCfg: WEAPONS.sniper,
    origin: headShot.origin,
    dir: headShot.dir,
    arena: null,
    targets: [target],
  });
  assert.equal(headRes.hit, true, `Head-center scoped AWM shot missed into sky! dir=${JSON.stringify(headShot.dir)}`);
  assert.equal(headRes.part, "head", `Expected head hit, got ${headRes.part} at y=${headRes.hitPoint?.y}`);
  assert.ok(
    Math.abs(headRes.hitPoint.y - 1.77) < 0.08,
    `Head hit drifted off reticle center: hitY=${headRes.hitPoint.y}`,
  );
  // Pre-shot pitch stored in payload must align with outgoing ray (no pre-fire kick inflation)
  assert.ok(Math.abs(headShot.pitch - Math.atan2(1.77 - 1.84, 30)) < 0.002);
  // Camera visual kick applies AFTER the raycast, restrained for ADS clarity
  assert.ok(headRun.combat.getKick() > 0 && headRun.combat.getKick() <= 0.015, `Post-shot ADS kick=${headRun.combat.getKick()}`);

  // 2. Case tâm đỏ ở dưới bụng (1.00m) -> trúng body (~1.00m), không giật lên đầu hay xuống chân
  const bellyRun = buildCombatHarness({ distM: 30, aimY: 1.00, moveSpeedX: 0, waitFrames: 18 });
  assert.equal(bellyRun.combat.shoot(), true);
  const bellyShot = bellyRun.firedShots[0];
  const bellyRes = resolveAuthoritativeShot({
    shooterId: "me",
    weaponCfg: WEAPONS.sniper,
    origin: bellyShot.origin,
    dir: bellyShot.dir,
    arena: null,
    targets: [target],
  });
  assert.equal(bellyRes.hit, true, `Lower-belly scoped AWM shot missed! dir=${JSON.stringify(bellyShot.dir)}`);
  assert.equal(bellyRes.part, "body", `Expected body hit at 1.00m, got ${bellyRes.part} (hitY=${bellyRes.hitPoint?.y})`);
  assert.ok(
    Math.abs(bellyRes.hitPoint.y - 1.00) < 0.08,
    `Belly hit drifted vertically: hitY=${bellyRes.hitPoint.y}`,
  );

  // 3. Tracer when hideWeaponModel=true originates near optic axis rather than far below viewmodel
  assert.equal(headRun.tracers.length, 1);
  assert.ok(
    Math.abs(headRun.tracers[0].from.y - headRun.cam.position.y) < 0.06,
    `Scoped AWM tracer should launch near optic axis, got dy=${headRun.tracers[0].from.y - headRun.cam.position.y}`,
  );
});

test("AWM scoped while moving preserves movement inaccuracy symmetrically & keeps finite bounds", () => {
  const movingRun = buildCombatHarness({ distM: 30, aimY: 1.77, moveSpeedX: 4.5, waitFrames: 18 });
  assert.equal(movingRun.combat.shoot(), true);
  const shot = movingRun.firedShots[0];
  const aimDirY = Math.sin(Math.atan2(1.77 - 1.84, 30));
  assert.ok(
    Math.abs(shot.dir.y - aimDirY) > 0.002 || Math.abs(shot.dir.x) > 0.002,
    "Moving while scoped must retain movement inaccuracy penalty",
  );
});

test("AWM pinpoint accuracy across 10m/30m/65m & both zoom levels, Pistol no pre-fire kick, and pure spread helpers handle edge/NaN cases", () => {
  for (const distM of [10, 30, 65]) {
    const tgt = { id: "t_dist", x: 0, y: 0, z: -distM, yaw: 0, flags: 0, alive: true };
    const runHead = buildCombatHarness({ distM, aimY: 1.77, moveSpeedX: 0, waitFrames: 16 });
    assert.equal(runHead.combat.shoot(), true);
    const resHead = resolveAuthoritativeShot({
      shooterId: "me",
      weaponCfg: WEAPONS.sniper,
      origin: runHead.firedShots[0].origin,
      dir: runHead.firedShots[0].dir,
      arena: null,
      targets: [tgt],
    });
    assert.equal(resHead.part, "head", `Expected head hit at ${distM}m, got ${resHead.part} (y=${resHead.hitPoint?.y})`);

    const runBelly = buildCombatHarness({ distM, aimY: 1.00, moveSpeedX: 0, waitFrames: 16 });
    assert.equal(runBelly.combat.shoot(), true);
    const resBelly = resolveAuthoritativeShot({
      shooterId: "me",
      weaponCfg: WEAPONS.sniper,
      origin: runBelly.firedShots[0].origin,
      dir: runBelly.firedShots[0].dir,
      arena: null,
      targets: [tgt],
    });
    assert.equal(resBelly.part, "body", `Expected body hit at ${distM}m, got ${resBelly.part} (y=${resBelly.hitPoint?.y})`);
  }

  // Pistol first-shot pitch must also match pre-fire aim without kick inflation
  const pistolRun = buildCombatHarness({ distM: 20, aimY: 1.77, moveSpeedX: 0, waitFrames: 2 });
  pistolRun.combat.switchWeapon(2);
  pistolRun.combat.getWeapons().pistol.equipEndsAt = 0;
  assert.equal(pistolRun.combat.shoot(), true);
  const pShot = pistolRun.firedShots[0];
  const expectedPitch = Math.atan2(1.77 - 1.84, 20);
  assert.ok(Math.abs(pShot.pitch - expectedPitch) < 0.001, `Pistol pitch inflated: ${pShot.pitch} vs ${expectedPitch}`);

  // Unhappy path: invalid/NaN inputs on computeEffectiveShotSpread & applyAngularSpread
  assert.equal(computeEffectiveShotSpread(null, 0, null, Number.NaN, true), 0);
  const sAir = computeEffectiveShotSpread(
    WEAPONS.sniper,
    FLAG.ADS | FLAG.AIR,
    { overlayAlpha: 1, adsT: 1, scopedSpread: 0.05 },
    0,
    false,
    { computeWeaponSpreadFn: computeWeaponSpread, awmProfile: AWM_SCOPE_PROFILE },
  );
  assert.ok(sAir >= AWM_SCOPE_PROFILE.airMaxSpread, `Airborne scoped shot must enforce air spread, got ${sAir}`);

  const THREE = createFakeThree();
  const dir = new THREE.Vector3(0, 0, -1);
  applyAngularSpread(dir, new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), Number.NaN, Number.NaN, Number.NaN);
  assert.ok(Math.abs(dir.length() - 1) < 1e-6 && dir.z < -0.99);
});
