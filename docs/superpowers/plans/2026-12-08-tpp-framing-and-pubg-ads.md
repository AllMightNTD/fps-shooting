# TPP Over-the-Shoulder Framing, Rifle Stance & PUBG 2-Tier ADS Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade TPP camera framing (`1.75m` hip / `1.15m` shoulder aim), character screen scale (~60–72% height via camera distance + `68°/60°` FOV), 3P rifle stance with torso blading + cheek-weld + aim convergence, and PUBG 2-tier RMB aiming (click = FPP ADS/Scope swoop, hold = TPP Over-the-Shoulder aim).

**Architecture:** Keep pure camera math, framing constants, posture weights, and the PUBG 2-tier aim state machine inside `public/js/tpp_camera.js` so they are 100% Node-testable without a browser DOM. Wire camera FOV + ADS reticle scaling in `public/js/viewmodel_anim.js`, spread/firing in `public/js/combat.js`, rig stance + aimPoint convergence in `public/js/remote_players.js`, and input/HUD orchestration in `public/js/game.js`.

**Tech Stack:** Three.js r128, Node.js v22 (`node:test`), ES Modules.

## Global Constraints

- Character mesh scale (`SOLDIER_SCALE_XZ`, `SOLDIER_SCALE_Y`) and hitboxes MUST NOT change; character screen scale changes strictly via camera arm lengths and FOV.
- Server zero-trust anti-cheat (`server/anti_cheat.js`) remains untouched; `"shoulder"` aim keeps `FLAG.ADS` off and reduces spread within `[adsSpread, baseSpread]` so server validation always accepts shots.
- Preserve existing FPP aiming (`viewMode === "FPP"`) and melee (`knife`) heavy-attack RMB behavior unchanged.

---

### Task 1: TPP Framing Constants, Stance Posture Math & `createTppAimController` in `public/js/tpp_camera.js`

**Files:**
- Modify: `public/js/tpp_camera.js:7-215`
- Modify: `server/tests/test_tpp_camera.mjs`
- Modify: `server/tests/test_tpp_rig_states.mjs`

- [ ] **Step 1: Update and add failing tests in `server/tests/test_tpp_camera.mjs` and `server/tests/test_tpp_rig_states.mjs`**

Test:
- New `TPP_CONFIG` values: `armLength: 1.75`, `crouchArmLength: 1.5`, `proneArmLength: 1.38`, `shoulderAimArmLength: 1.15`, `hideBodyDist: 0.55`, `shoulderOffset: 0.42`, `shoulderAimOffset: 0.36`, `tppFov: 68`, `shoulderAimFov: 60`.
- `ctrl.update` returns `targetFov`, `shoulderAimActive`, and smoothly drops `blendT -> 0` when `isTppAds: true`.
- `createTppAimController`: tap `< 180ms` enters `"ads"`, second tap exits `"ads"`, hold `>= 180ms` enters `"shoulder"`, release exits `"shoulder"`, AWM cycles `2.5x -> 5.0x -> "hip"`, sprint/reload/weaponSwitch resets to `"hip"`, `adsMode: "hold"` goes straight to `"ads"`.
- `computeTppStancePosture`: validates torso blading sign by `shoulderSide` and higher `cheekWeld`/`stockTuck` in `"shoulder"`/`"ads"`.

- [ ] **Step 2: Run tests to verify failure**

Run: `node --test server/tests/test_tpp_camera.mjs server/tests/test_tpp_rig_states.mjs`

- [ ] **Step 3: Implement `TPP_CONFIG`, `computeTppStancePosture`, `createTppAimController`, and updated `createTppCameraController` in `public/js/tpp_camera.js`**

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test server/tests/test_tpp_camera.mjs server/tests/test_tpp_rig_states.mjs`

---

### Task 2: Single-Owner FOV Blending, Shoulder Aim Spread & HUD Crosshair Feedback (`viewmodel_anim.js`, `combat.js`)

**Files:**
- Modify: `public/js/viewmodel_anim.js:176-248`
- Modify: `public/js/combat.js:12-32,895-920`
- Test: `server/tests/test_tpp_camera.mjs`

- [ ] **Step 1: Write unit test covering `computeEffectiveShotSpread` with `tppAimMode === "shoulder"`**

Verify `"shoulder"` spread stays strictly between `cfg.adsSpread` and `cfg.baseSpread` for `m416` and `pistol`.

- [ ] **Step 2: Run test to verify failure**

- [ ] **Step 3: Implement updates in `public/js/viewmodel_anim.js` and `public/js/combat.js`**

- In `combat.js`: accept `isShoulderAim` in `computeEffectiveShotSpread` (`tppShoulderAim` option), tightening spread to `adsSpread + (baseSpread - adsSpread) * 0.45` (then stance multipliers) when `tppShoulderAim` is true and weapon is not scoped sniper; pass `ps.isTppShoulderAim` at `stepWeaponShot`.
- In `viewmodel_anim.js`: accept `tppState` (`blendT`, `targetFov`, `isShoulderAim`) from `getStateRefs()`. Blend `effBaseFov = lerp(baseFov, tppState.targetFov || baseFov, tppState.blendT || 0)` so camera FOV smoothly uses `68°` in TPP hip, `60°` in TPP shoulder aim, and transitions cleanly into weapon `adsFov` (`55°`/`60°`) or AWM `scopeOut.vFov`. Scale `#cross` tighter (`0.68x` factor) when `isShoulderAim` is true and fade smoothly on FPP ADS.

- [ ] **Step 4: Run tests (`test_tpp_camera.mjs`, `test_awm_ballistics.mjs`, `test_scope.mjs`)**

---

### Task 3: 3P Rifle Stance Blading, Cheek-Weld, Aim Convergence & Game Integration (`remote_players.js`, `game.js`)

**Files:**
- Modify: `public/js/remote_players.js:675-755,1052-1143,1743-1865`
- Modify: `public/js/game.js:471-486,690-715,1120-1186,1273-1340,1480-1525,1575-1605`

- [ ] **Step 1: Update `public/js/remote_players.js`**

- Import `computeTppStancePosture` from `./tpp_camera.js`.
- Extend `applyTacticalRifleStance(rig, contQuat, desiredState, aimPitch, postureOpts)` and `applyTwoHandedPistolPose` to apply torso blading yaw, cheek-weld head tilt, stock tuck, and crouch/jump support (not just `idle`/`run`).
- Extend `alignRigWeaponToHands(av, rig, aimPitch, isProne, desiredState, aimTargetWorld, recoilKick)` so when `aimTargetWorld` is provided, `weaponMount` & `weaponPivot` converge smoothly from `_rhWorld` toward `aimTargetWorld` with realistic vertical pitch range and subtle `recoilKick` feedback.
- Consume `state.aimMode`, `state.shoulderSide`, `state.aimPoint`, and `state.recoilKick` inside `stepLocalTppAvatar`.

- [ ] **Step 2: Wire `createTppAimController`, live aim convergence, shoulder speed, and swoop visibility in `public/js/game.js`**

- Instantiate `tppAim = createTppAimController({ holdThresholdMs: 180 })` alongside `tppCam`.
- Feed raw RMB press/release events (`input.adsJustPressed`, `input.adsHeld`, `settings.get().adsMode`) into `tppAim.update(nowMs, ...)`.
- When `tppCam.getState().viewMode === "TPP"` and weapon is not `knife`:
  - `tppAimMode === "ads"` triggers `effectiveAds = true`, FPP `awmScope` sync, and `tppCam.update(..., { isTppAds: true })` (starts immediate smooth swoop `blendT: 1 -> 0` even for AWM!).
  - `tppAimMode === "shoulder"` triggers `tppCam.update(..., { isShoulderAim: true })` (`1.15m`, `FOV 60°`), `getPlayState().isTppShoulderAim = true`, and `0.78x` stand walk speed multiplier.
  - Sprint, reload, weapon switch, death, chat open, or `KeyV` mode switch resets `tppAim.reset()`.
- Pass `tppState: { blendT: tppRes.blendT, targetFov: tppRes.targetFov, isShoulderAim }` to `vmAnim` state refs and `aimMode`, `shoulderSide`, `aimPoint`, `recoilKick` to `syncLocalTppAvatar`.

- [ ] **Step 3: Syntax check & full verification test run**

Run:
```bash
node --check public/js/tpp_camera.js public/js/viewmodel_anim.js public/js/combat.js public/js/remote_players.js public/js/game.js
node --test server/tests/test_tpp_camera.mjs server/tests/test_tpp_rig_states.mjs server/tests/test_soldier_anim.mjs server/tests/test_awm_ballistics.mjs server/tests/test_scope.mjs server/tests/test_server_hitreg_anticheat.mjs server/tests/test_weapon_rule_modes.mjs server/tests/test_knife_combat.mjs
node scripts/build_static.mjs
```

