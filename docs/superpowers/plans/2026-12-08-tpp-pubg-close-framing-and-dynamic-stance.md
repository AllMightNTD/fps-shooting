# TPP PUBG Close Framing, 3D FPP ADS Optics & Dynamic Combat Stance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver PUBG-authentic close over-the-shoulder TPP framing (`1.48m` hip / `1.05m` shoulder aim), reliable M416/Pistol 3D FPP ADS & AWM Scope transitions (including fast same-frame RMB clicks), 2-state PUBG dynamic carry/firing stance (`Low-Ready` → `High-Ready` on fire/shoulder aim with `850ms` post-fire hold), and freshly rebuilt `public/dist/` client bundle so the browser immediately runs the latest code.

**Architecture:** Keep pure camera config (`TPP_CONFIG`), RMB 2-tier aim controller (`createTppAimController`), and 2-state dynamic posture math (`computeTppStancePosture`) in `public/js/tpp_camera.js`. Apply dynamic Low-Ready vs High-Ready IK + barrel convergence in `public/js/remote_players.js`, sharpen M416 Holo reticle (`50°` ADS FOV) in `server/weapons.js` & `public/js/asset_loader.js`, fix double `tppCam.update` per frame and wire `combatReadyK` (`850ms` post-fire hold) in `public/js/game.js`, and rebuild `public/dist/` via `node scripts/build_client.mjs --skip-glb` + `node scripts/build_static.mjs`.

**Tech Stack:** Three.js r174 (bundled via `esbuild` in `public/dist/`), Node.js v22 (`node:test`), ES Modules.

## Global Constraints

- Do NOT modify soldier GLB mesh scale (`SOLDIER_SCALE_XZ`, `SOLDIER_SCALE_Y`) or hitbox geometry; character screen presence (~68% hipfire / ~76% shoulder aim) is controlled strictly by TPP camera arm length, pivot height, and FOV.
- Server anti-cheat (`server/anti_cheat.js`) stays untouched; `"shoulder"` aim keeps `FLAG.ADS` off and tightens spread within `[adsSpread, baseSpread]`.
- `public/dist/` MUST be rebuilt (`node scripts/build_client.mjs --skip-glb` and `node scripts/build_static.mjs`) because `server/index.js` serves `public/dist/FPS.html` + `public/dist/app.<hash>.js` whenever `public/dist/FPS.html` exists.
- Keep FPP (`viewMode === "FPP"`) and Knife (`slot 4`) RMB heavy-attack behavior unchanged.

---

### Task 1: Close PUBG Framing Constants, Same-Frame Click Fix & 2-State Dynamic Posture Math (`public/js/tpp_camera.js`)

**Files:**
- Modify: `public/js/tpp_camera.js:7-205`
- Modify: `server/tests/test_tpp_camera.mjs`
- Modify: `server/tests/test_tpp_rig_states.mjs`

**Interfaces:**
- Consumes: `TPP_CONFIG`, `createTppAimController`, `computeTppStancePosture`, `createTppCameraController`.
- Produces:
  - `TPP_CONFIG`: `armLength: 1.48`, `crouchArmLength: 1.32`, `proneArmLength: 1.22`, `shoulderAimArmLength: 1.05`, `shoulderOffset: 0.38`, `crouchShoulderOffset: 0.36`, `proneShoulderOffset: 0.32`, `shoulderAimOffset: 0.34`, `tppFov: 64`, `shoulderAimFov: 56`, `hideBodyDist: 0.52`, `combatHoldMs: 850`.
  - `createTppAimController.update(nowMs, opts)`: handles same-frame fast clicks (`rmbJustPressed && !rmbHeld`) in addition to multi-frame tap (`< 180ms`) and hold (`>= 180ms`).
  - `computeTppStancePosture({ aimMode, shoulderSide, crouched, prone, combatReady, isSprinting })`: returns `{ torsoYaw, cheekWeld, stockTuck, headRoll, headPitch, elbowLift, weaponCarryDrop, weaponLowReadyPitch, barrelConvergeWeight }`.

- [ ] **Step 1: Update unit tests in `server/tests/test_tpp_camera.mjs` and `server/tests/test_tpp_rig_states.mjs`**

Update framing assertions in `server/tests/test_tpp_camera.mjs` to assert `armLength === 1.48`, `crouchArmLength === 1.32`, `proneArmLength === 1.22`, `shoulderAimArmLength === 1.05`, `shoulderOffset === 0.38`, `shoulderAimOffset === 0.34`, `tppFov === 64`, `shoulderAimFov === 56`, `hideBodyDist === 0.52`, plus add a test for same-frame fast RMB click:

```js
test("PUBG 2-tier RMB controller handles ultra-fast same-frame click (rmbJustPressed && !rmbHeld)", () => {
  const aim = createTppAimController({ holdThresholdMs: 180 });
  let out = aim.update(1000, { active: true, weaponId: "m416", rmbJustPressed: true, rmbHeld: false, adsMode: "toggle" });
  assert.equal(out.mode, "ads");
  assert.equal(out.adsToggledJustOn, true);
  out = aim.update(1150, { active: true, weaponId: "m416", rmbJustPressed: true, rmbHeld: false, adsMode: "toggle" });
  assert.equal(out.mode, "hip");
  assert.equal(out.adsToggledJustOff, true);
});
```

Update `server/tests/test_tpp_rig_states.mjs` to assert Low-Ready (`combatReady: 0`) vs High-Ready (`combatReady: 1`) distinction:

```js
test("TPP stance posture separates Low-Ready carry (combatReady=0) vs High-Ready firing/aim stance (combatReady=1)", () => {
  const lowReady = computeTppStancePosture({ aimMode: "hip", shoulderSide: 1, combatReady: 0 });
  const firing = computeTppStancePosture({ aimMode: "hip", shoulderSide: 1, combatReady: 1 });
  const shoulder = computeTppStancePosture({ aimMode: "shoulder", shoulderSide: 1, combatReady: 1 });

  assert.ok(lowReady.weaponCarryDrop > 0.03, `expected Low-Ready carry drop, got ${lowReady.weaponCarryDrop}`);
  assert.ok(lowReady.weaponLowReadyPitch < -0.1, `expected Low-Ready downward pitch, got ${lowReady.weaponLowReadyPitch}`);
  assert.ok(lowReady.barrelConvergeWeight < 0.45);

  assert.ok(firing.weaponCarryDrop < 0.01);
  assert.ok(firing.barrelConvergeWeight >= 0.85);
  assert.ok(firing.torsoYaw < lowReady.torsoYaw);
  assert.ok(shoulder.cheekWeld >= 0.95 && shoulder.stockTuck >= 0.95);
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `node --test server/tests/test_tpp_camera.mjs server/tests/test_tpp_rig_states.mjs`
Expected: FAIL on new `TPP_CONFIG` numbers, same-frame click, and `weaponCarryDrop` / `barrelConvergeWeight`.

- [ ] **Step 3: Implement updated `TPP_CONFIG`, `computeTppStancePosture`, same-frame click support, and tighter `pivotHeight` in `public/js/tpp_camera.js`**

- Set `TPP_CONFIG` to:
  `armLength: 1.48`, `crouchArmLength: 1.32`, `proneArmLength: 1.22`, `shoulderAimArmLength: 1.05`, `adsArmLength: 1.05`, `hideBodyDist: 0.52`, `shoulderOffset: 0.38`, `crouchShoulderOffset: 0.36`, `proneShoulderOffset: 0.32`, `shoulderAimOffset: 0.34`, `pivotHeight: 1.5`, `tppFov: 64`, `shoulderAimFov: 56`, `combatHoldMs: 850`.
- In `createTppCameraController.update`:
  Set `effPivotY = prone ? Math.max(0.52, eyeHeight + 0.12) : crouched ? eyeHeight + 0.0 : shoulderActive ? eyeHeight - 0.06 : eyeHeight - 0.10`.
- In `createTppAimController.update`:
  When `rmbJustPressed && !rmbHeld` in toggle mode, execute the quick-click ADS toggle path immediately (including `onSniperClick(false)` for `"sniper"`).
- In `computeTppStancePosture`:
  Compute `ready = Math.max(isAimed ? 1 : 0, Math.max(0, Math.min(1, Number(combatReady) || 0)))` and interpolate between Low-Ready (`weaponCarryDrop: isSprinting ? 0.075 : 0.05`, `weaponLowReadyPitch: isSprinting ? -0.24 : -0.16`, `barrelConvergeWeight: 0.25`, `torsoYaw: -0.10 * side`) and High-Ready (`weaponCarryDrop: 0`, `weaponLowReadyPitch: 0`, `barrelConvergeWeight: 0.92`, `torsoYaw: -0.35 * side`, `cheekWeld: 1.0`, `stockTuck: 1.0`).

- [ ] **Step 4: Run Task 1 tests to verify pass**

Run: `node --test server/tests/test_tpp_camera.mjs server/tests/test_tpp_rig_states.mjs`
Expected: PASS.

---

### Task 2: Crisp M416 Holo / Red-Dot Optic (`50°` ADS FOV) & Pistol Iron Sight Clarity (`server/weapons.js`, `public/js/asset_loader.js`)

**Files:**
- Modify: `server/weapons.js:70`
- Modify: `public/js/asset_loader.js:370-383,480-490`

**Interfaces:**
- Consumes: `WEAPONS.m416.adsFov`, `mountM416Gltf` (`reticle_group`, `holo_lens`).
- Produces: M416 `adsFov: 50` (clearer optical magnification vs `64°` TPP hipfire) and high-contrast unlit `#ff2626` `reticle_group` rendered cleanly above `holo_lens` (`renderOrder: 12`, `depthWrite: false`).

- [ ] **Step 1: Update `WEAPONS.m416.adsFov` from `55` to `50` in `server/weapons.js`**

- [ ] **Step 2: Enhance `reticle_group` & `holo_lens` visibility in `public/js/asset_loader.js`**

In `hydratePbrMaterial`:
- When `objName === "reticle_group"`, force crisp bright red `0xff2424` with `transparent: true`, `opacity: 0.98`, `depthWrite: false`, `toneMapped: false`, `fog: false` so the Holo red dot is vividly visible against both bright desert sky and dark interiors.
- In `mountM416Gltf`: set `if (obj.name === "reticle_group") obj.renderOrder = 12;`.

- [ ] **Step 3: Run weapon & ballistics tests**

Run: `node --test server/tests/test_awm_ballistics.mjs server/tests/test_weapon_rule_modes.mjs server/tests/test_server_hitreg_anticheat.mjs`
Expected: ALL pass.

---

### Task 3: Dynamic 2-State PUBG Carry/Firing Rig Pose & Single-Step Camera Wiring (`public/js/remote_players.js`, `public/js/game.js`)

**Files:**
- Modify: `public/js/remote_players.js:676-770,1065-1155,1880-1915`
- Modify: `public/js/game.js:1105-1240,1695-1735`

**Interfaces:**
- Consumes: `computeTppStancePosture`, `TPP_CONFIG.combatHoldMs` from `public/js/tpp_camera.js`.
- Produces:
  - `game.js` tracks `tppLastFireAt` (updated in `onLocalTppFire`) and smooth `tppCombatReadyK` (`0 → 1` fast at `18/s` when firing/shoulder/ADS or within `850ms` of last shot; `1 → 0` relaxing at `6/s` afterwards).
  - `game.js` passes `combatReady: tppCombatReadyK` and `isSprinting` into `stepLocalTppAvatar`, and prevents double-stepping `tppCam.update` during the second shake-only `syncCameraToPlayerPose` call (`stepTpp: false` reuses `latestTppCamRes` without advancing `dt` twice).
  - `remote_players.js` applies `weaponCarryDrop`, `weaponLowReadyPitch`, and `barrelConvergeWeight` from `computeTppStancePosture` so standing/running smoothly lowers the rifle into PUBG Low-Ready and shooting/holding RMB snaps it tightly into the right shoulder pointed straight at `aimPoint`.

- [ ] **Step 1: Update `public/js/remote_players.js`**

- In `applyTacticalRifleStance`: lower right hand & support hand by `weaponCarryDrop` when `combatReady` is near `0`, and pull firmly into shoulder pocket with full `torsoYaw` + `cheekWeld` when `combatReady -> 1`.
- In `alignRigWeaponToHands`: accept optional `posture` argument; blend converged direction using `posture.barrelConvergeWeight` and apply `posture.weaponLowReadyPitch` downward angle when relaxed (`combatReady < 0.5`), snapping smoothly to `aimTargetWorld` on fire/aim.
- In `stepLocalTppAvatar`: forward `combatReady: state.combatReady`, `isSprinting: Boolean(state.flags & FLAG.SPRINT)` into `computeTppStancePosture` and pass `posture` into both `applyTacticalRifleStance` and `alignRigWeaponToHands`.

- [ ] **Step 2: Update `public/js/game.js`**

- Import `TPP_CONFIG` from `/js/tpp_camera.js`.
- Track `let tppLastFireAt = -9999;` and `let tppCombatReadyK = 0;`.
- Inside `onLocalTppFire`: set `tppLastFireAt = performance.now();`.
- Inside `syncLocalTppAvatar`: step `tppCombatReadyK` toward `wantCombatReady = (tppAim.getMode() !== "hip" || input.fireHeld || (nowMs - tppLastFireAt <= TPP_CONFIG.combatHoldMs)) ? 1 : 0` (rate `18/s` up, `6/s` down) and pass `combatReady: tppCombatReadyK` to `stepLocalTppAvatar`.
- In `syncCameraToPlayerPose(mvRatio, { withShake = true, stepTpp = true } = {})`: pass `stepTpp ? lastCamStepDt : 0` into `tppCam.update(...)` so `tppCam` damps strictly once per frame (calling `syncCameraToPlayerPose(mvRatio, { withShake: true, stepTpp: false })` on the second pass).

- [ ] **Step 3: Syntax check & full Node test verification**

Run:
```bash
node --check public/js/tpp_camera.js public/js/asset_loader.js public/js/remote_players.js public/js/game.js server/weapons.js
node --test server/tests/test_tpp_camera.mjs server/tests/test_tpp_rig_states.mjs server/tests/test_soldier_anim.mjs server/tests/test_awm_ballistics.mjs server/tests/test_scope.mjs server/tests/test_server_hitreg_anticheat.mjs server/tests/test_weapon_rule_modes.mjs server/tests/test_knife_combat.mjs server/tests/test_knife_viewmodel.mjs server/tests/test_room_3d_preview.mjs server/tests/test_lan_v2.js
```
Expected: ALL pass with 0 failures.

---

### Task 4: Rebuild `public/dist/` Client Bundle, `dist-static`, & Live Verification

**Files:**
- Rebuild: `public/dist/FPS.html`, `public/dist/app.<hash>.js`, `public/dist/app.<hash>.css`, `dist-static/`
- Modify: `server/tests/verify_tpp_e2e.py` (add M416 & Pistol TPP click-RMB FPP ADS + Hold-RMB Shoulder Aim E2E assertions)

- [ ] **Step 1: Rebuild client bundle (`public/dist/`) and static bundle (`dist-static/`)**

Run:
```bash
node scripts/build_client.mjs --skip-glb
node scripts/build_static.mjs
```
Verify the newly built `public/dist/app.*.js` contains `armLength:1.48` and `createTppAimController` (not the old `2.9`).

- [ ] **Step 2: Extend `server/tests/verify_tpp_e2e.py` and run headless Playwright E2E check if Chromium is available**

Verify in real Chromium against `server/index.js`:
1. Press `V` → TPP active (`armLength` settles near `1.48m`, `viewMode === "TPP"`).
2. With M416 (Slot 1) in TPP: quick RMB click → `tppAimMode === "ads"`, `gun.visible === true` (FPP Holo viewmodel visible!), `ads > 0.7`, `cam.fov <= 52`. Second RMB click → returns cleanly to TPP `"hip"`.
3. With Pistol (Slot 2) in TPP: quick RMB click → `tppAimMode === "ads"`, `gun.visible === true` (FPP Iron Sight visible!), `ads > 0.7`.
4. Hold RMB (`>= 240ms`) in TPP → `tppAimMode === "shoulder"`, `currentDist` settles near `1.05m`, release returns to `"hip"`.

- [ ] **Step 3: Confirm local server at `http://localhost:3000/FPS.html` serves the freshly built `public/dist/` bundle and update `agents/context.md`**

