import test from "node:test";
import assert from "node:assert/strict";
import {
  createTppCameraController,
  createTppAimController,
  resolveTppAimDirection,
  TPP_CONFIG,
} from "../../public/js/tpp_camera.js";
import { computeEffectiveShotSpread } from "../../public/js/combat.js";
import { WEAPONS, FLAG, computeWeaponSpread } from "../weapons.js";

class Vec3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
  length() { return Math.hypot(this.x, this.y, this.z); }
  multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  normalize() { const l = this.length() || 1; return this.multiplyScalar(1 / l); }
  addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
  applyEuler(e) {
    const cy = Math.cos(e.y), sy = Math.sin(e.y);
    const cp = Math.cos(e.x), sp = Math.sin(e.x);
    this.x = -cp * sy;
    this.y = sp;
    this.z = -cp * cy;
    return this;
  }
}
class Euler { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
const FakeThree = {
  Vector3: Vec3,
  Euler,
  MathUtils: {
    lerp: (a, b, t) => a + (b - a) * t,
    damp: (a, b, l, dt) => a + (b - a) * (1 - Math.exp(-l * dt)),
  },
};

test("TPP_CONFIG exposes close over-the-shoulder PUBG framing defaults", () => {
  assert.equal(TPP_CONFIG.armLength, 1.48);
  assert.equal(TPP_CONFIG.crouchArmLength, 1.32);
  assert.equal(TPP_CONFIG.proneArmLength, 1.22);
  assert.equal(TPP_CONFIG.shoulderAimArmLength, 1.05);
  assert.equal(TPP_CONFIG.hideBodyDist, 0.52);
  assert.equal(TPP_CONFIG.shoulderOffset, 0.38);
  assert.equal(TPP_CONFIG.shoulderAimOffset, 0.34);
  assert.equal(TPP_CONFIG.tppFov, 64);
  assert.equal(TPP_CONFIG.shoulderAimFov, 56);
  assert.equal(TPP_CONFIG.combatHoldMs, 850);
});

test("TPP camera toggles FPP/TPP, swaps shoulder, pulls tight on shoulder aim, and swoops into FPP ADS", () => {
  const ctrl = createTppCameraController({ THREE: FakeThree });
  assert.equal(ctrl.getState().viewMode, "FPP");
  assert.equal(ctrl.toggleViewMode(), "TPP");
  assert.equal(ctrl.toggleShoulder(), -1);
  assert.equal(ctrl.toggleShoulder(), 1);

  const cam = { position: new Vec3(), lookAt() {} };

  // Standing hipfire settles at 1.48m and 64 deg FOV
  let lastRes = null;
  for (let i = 0; i < 60; i++) {
    lastRes = ctrl.update(0.016, { P: new Vec3(0, 0, 0), yaw: 0, pitch: 0, eyeHeight: 1.6, cam });
  }
  assert.ok(lastRes.blendT > 0.95);
  assert.ok(Math.abs(lastRes.currentDist - 1.48) < 0.08, `stand dist=${lastRes.currentDist}`);
  assert.ok(Math.abs(lastRes.targetFov - 64) < 0.5, `stand fov=${lastRes.targetFov}`);

  // Holding RMB shoulder aim tightens to 1.05m and 56 deg FOV
  for (let i = 0; i < 60; i++) {
    lastRes = ctrl.update(0.016, { P: new Vec3(0, 0, 0), yaw: 0, pitch: 0, eyeHeight: 1.6, isShoulderAim: true, cam });
  }
  assert.ok(Math.abs(lastRes.currentDist - 1.05) < 0.08, `shoulder dist=${lastRes.currentDist}`);
  assert.ok(Math.abs(lastRes.targetFov - 56) < 0.5, `shoulder fov=${lastRes.targetFov}`);

  // Clicking RMB for FPP ADS swoops blendT -> 0 and hides body quickly
  for (let i = 0; i < 40; i++) {
    lastRes = ctrl.update(0.016, { P: new Vec3(0, 0, 0), yaw: 0, pitch: 0, eyeHeight: 1.6, isTppAds: true, cam });
  }
  assert.ok(lastRes.blendT < 0.05, `expected swoop to FPP ADS, got blendT=${lastRes.blendT}`);
  assert.equal(lastRes.isTppVisible, false);

  // Wall closer than 0.52m triggers isBodyHidden even in TPP
  ctrl.update(0.016, { P: new Vec3(0, 0, 0), yaw: 0, pitch: 0, eyeHeight: 1.6, cam });
  const closeWall = { raycastShot: () => ({ dist: 0.45 }) };
  for (let i = 0; i < 60; i++) {
    lastRes = ctrl.update(0.016, { P: new Vec3(0, 0, 0), yaw: 0, pitch: 0, eyeHeight: 1.6, activeCollision: closeWall, cam });
  }
  assert.equal(lastRes.isBodyHidden, true);
  assert.equal(ctrl.toggleViewMode(), "FPP");
});

test("TPP prone stance tightens armLength around 1.22m and keeps camera above ground", () => {
  const ctrl = createTppCameraController({ THREE: FakeThree });
  ctrl.setViewMode("TPP");
  const cam = { position: new Vec3(), lookAt() {} };
  for (let i = 0; i < 60; i++) {
    ctrl.update(0.016, { P: new Vec3(0, 0, 0), yaw: 0, pitch: 0, eyeHeight: 0.45, prone: true, cam });
  }
  const stProne = ctrl.getState();
  assert.ok(stProne.currentDist > 1.1 && stProne.currentDist < 1.35, `prone dist=${stProne.currentDist}`);
  assert.ok(cam.position.y >= 0.45, `cam y=${cam.position.y}`);

  const aim = resolveTppAimDirection({
    camOrigin: { x: 0.38, y: 1.5, z: 1.48 },
    camDir: { x: 0, y: 0, z: -1 },
    eyeOrigin: { x: 0, y: 1.6, z: 0 },
    maxRange: 100,
    raycastWorld: () => ({ dist: 20 }),
  });
  assert.ok(Math.abs(aim.aimPoint.z - (-18.52)) < 1e-4);
  assert.ok(aim.dir.x > 0.015 && aim.dir.z < -0.99);
});

test("PUBG 2-tier RMB controller distinguishes quick click ADS vs hold Shoulder Aim vs AWM Double Zoom", () => {
  const aim = createTppAimController({ holdThresholdMs: 180 });
  assert.equal(aim.getMode(), "hip");

  // 1. Quick click (< 180ms) on M416 enters "ads"; second click exits to "hip"
  let out = aim.update(1000, { active: true, weaponId: "m416", rmbJustPressed: true, rmbHeld: true, adsMode: "toggle" });
  assert.equal(out.mode, "hip"); // waiting within tap window
  out = aim.update(1100, { active: true, weaponId: "m416", rmbJustPressed: false, rmbHeld: false, adsMode: "toggle" });
  assert.equal(out.mode, "ads");
  assert.equal(out.adsToggledJustOn, true);

  aim.update(1300, { active: true, weaponId: "m416", rmbJustPressed: true, rmbHeld: true, adsMode: "toggle" });
  out = aim.update(1380, { active: true, weaponId: "m416", rmbJustPressed: false, rmbHeld: false, adsMode: "toggle" });
  assert.equal(out.mode, "hip");

  // 2. Holding RMB >= 180ms enters "shoulder"; releasing exits to "hip"
  aim.update(2000, { active: true, weaponId: "m416", rmbJustPressed: true, rmbHeld: true, adsMode: "toggle" });
  out = aim.update(2200, { active: true, weaponId: "m416", rmbJustPressed: false, rmbHeld: true, adsMode: "toggle" });
  assert.equal(out.mode, "shoulder");
  out = aim.update(2600, { active: true, weaponId: "m416", rmbJustPressed: false, rmbHeld: false, adsMode: "toggle" });
  assert.equal(out.mode, "hip");

  // 3. Holding RMB while already in "ads" switches smoothly into "shoulder", then release returns to "hip"
  aim.update(3000, { active: true, weaponId: "m416", rmbJustPressed: true, rmbHeld: true, adsMode: "toggle" });
  aim.update(3080, { active: true, weaponId: "m416", rmbJustPressed: false, rmbHeld: false, adsMode: "toggle" });
  assert.equal(aim.getMode(), "ads");
  aim.update(3300, { active: true, weaponId: "m416", rmbJustPressed: true, rmbHeld: true, adsMode: "toggle" });
  out = aim.update(3510, { active: true, weaponId: "m416", rmbJustPressed: false, rmbHeld: true, adsMode: "toggle" });
  assert.equal(out.mode, "shoulder");
  out = aim.update(3700, { active: true, weaponId: "m416", rmbJustPressed: false, rmbHeld: false, adsMode: "toggle" });
  assert.equal(out.mode, "hip");

  // 4. AWM sniper: click cycles scope level 1 -> 2 -> exit (stays in "ads" on 2nd click while zoomLevel < 2), hold opens shoulder aim
  let awmScoped = false;
  let awmLevel = 0;
  const tapAwm = (tStart, tEnd) => {
    aim.update(tStart, { active: true, weaponId: "sniper", rmbJustPressed: true, rmbHeld: true, adsMode: "toggle" });
    return aim.update(tEnd, {
      active: true,
      weaponId: "sniper",
      rmbJustPressed: false,
      rmbHeld: false,
      adsMode: "toggle",
      onSniperClick: () => {
        if (!awmScoped) { awmScoped = true; awmLevel = 1; }
        else if (awmLevel === 1) { awmLevel = 2; }
        else { awmScoped = false; awmLevel = 0; }
        return awmScoped;
      },
    });
  };
  assert.equal(tapAwm(4000, 4090).mode, "ads");
  assert.equal(awmLevel, 1);
  assert.equal(tapAwm(4200, 4290).mode, "ads");
  assert.equal(awmLevel, 2);
  assert.equal(tapAwm(4400, 4490).mode, "hip");
  assert.equal(awmLevel, 0);

  // 5. Explicit settings adsMode === "hold" goes straight into FPP ADS while held
  out = aim.update(5000, { active: true, weaponId: "pistol", rmbJustPressed: true, rmbHeld: true, adsMode: "hold" });
  assert.equal(out.mode, "ads");
  out = aim.update(5300, { active: true, weaponId: "pistol", rmbJustPressed: false, rmbHeld: false, adsMode: "hold" });
  assert.equal(out.mode, "hip");

  // 6. Safety reset (sprint/reload/knife/FPP switch) clears mode immediately
  aim.update(6000, { active: true, weaponId: "m416", rmbJustPressed: true, rmbHeld: true, adsMode: "toggle" });
  aim.update(6080, { active: true, weaponId: "m416", rmbJustPressed: false, rmbHeld: false, adsMode: "toggle" });
  assert.equal(aim.getMode(), "ads");
  out = aim.update(6200, { active: false, weaponId: "m416", rmbJustPressed: false, rmbHeld: false, adsMode: "toggle" });
  assert.equal(out.mode, "hip");
});

test("TPP shoulder aim tightens spread strictly between adsSpread and baseSpread without setting FLAG.ADS", () => {
  const m4Hip = computeEffectiveShotSpread(WEAPONS.m416, 0, null, 0, true, {
    computeWeaponSpreadFn: computeWeaponSpread,
    tppShoulderAim: false,
  });
  const m4Shoulder = computeEffectiveShotSpread(WEAPONS.m416, 0, null, 0, true, {
    computeWeaponSpreadFn: computeWeaponSpread,
    tppShoulderAim: true,
  });
  const m4Ads = computeEffectiveShotSpread(WEAPONS.m416, FLAG.ADS, null, 0, true, {
    computeWeaponSpreadFn: computeWeaponSpread,
    tppShoulderAim: false,
  });
  assert.ok(m4Shoulder > m4Ads && m4Shoulder < m4Hip, `expected ads(${m4Ads}) < shoulder(${m4Shoulder}) < hip(${m4Hip})`);

  const pistolHip = computeEffectiveShotSpread(WEAPONS.pistol, FLAG.CROUCH, null, 0, true, {
    computeWeaponSpreadFn: computeWeaponSpread,
    tppShoulderAim: false,
  });
  const pistolShoulder = computeEffectiveShotSpread(WEAPONS.pistol, FLAG.CROUCH, null, 0, true, {
    computeWeaponSpreadFn: computeWeaponSpread,
    tppShoulderAim: true,
  });
  assert.ok(pistolShoulder < pistolHip && pistolShoulder > WEAPONS.pistol.adsSpread * 0.7);
});

test("PUBG 2-tier RMB controller handles ultra-fast same-frame click (rmbJustPressed && !rmbHeld)", () => {
  const aim = createTppAimController({ holdThresholdMs: 180 });
  let out = aim.update(1000, { active: true, weaponId: "m416", rmbJustPressed: true, rmbHeld: false, adsMode: "toggle" });
  assert.equal(out.mode, "ads");
  assert.equal(out.adsToggledJustOn, true);
  out = aim.update(1150, { active: true, weaponId: "m416", rmbJustPressed: true, rmbHeld: false, adsMode: "toggle" });
  assert.equal(out.mode, "hip");
  assert.equal(out.adsToggledJustOff, true);
});


