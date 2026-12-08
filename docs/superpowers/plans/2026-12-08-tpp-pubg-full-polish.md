# Third-Person Perspective (TPP) Full 16-State Animation, Aim Convergence & Room ViewMode Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade the PUBG-style Third-Person Perspective (TPP) system so the local character (`swat` Vanguard & `female` Valkyrie) animates smoothly across all 16 locomotion/stance states (including Prone 8-way diagonal crawl `Z+W/S/A/D` with spine counter-rotation and Standing vs Running Jump differentiation), fires with 2-step camera-to-muzzle aim convergence (no corner wall-peek shooting), adapts spring-arm framing per stance with close-wall body auto-hide, and supports per-room `viewModeRule` (`BOTH` | `FPP` | `TPP`) + HUD badge.

**Architecture:** Extract a shared 3P rig animation stepper (`stepAvatarRigState`) in `public/js/remote_players.js` driven by both remote/bot avatars and `game.js`'s `localTppAvatar`, reusing the 11 baked clips already inside `soldier.glb` (41 joints) and `soldier_female.glb` (65 joints) plus procedural hip/spine yaw decoupling for diagonal prone crawling (`13/16`, `14/16`) and momentum-blended running jump (`16/16`). Upgrade `public/js/tpp_camera.js` with stance-adaptive `armLength`/`pivotHeight`, `< 0.60m` close-wall body auto-hide, and `resolveTppAimDirection` 2-step raycast convergence consumed by `public/js/combat.js` (staying 100% compatible with server zero-trust anti-cheat in `server/Match.js`). Add `VIEW_MODE_RULE` (`BOTH` | `FPP` | `TPP`) to `server/protocol.js`, `server/Room.js`, `public/js/bot_ai.js`, `public/js/lobby.js`, `public/js/room.js`, `public/js/hud_ui.js`, and `public/FPS.html`.

**Tech Stack:** Three.js r128, Node.js v22 (`node:test`), ES Modules, WebSocket protocol, Playwright E2E (`python3`).

## Global Constraints

- **Unified 3P Rigs:** Reuse existing 11 clips (`idle`, `run`, `crouch`, `crouch_forward`, `crouch_backward`, `crouch_left`, `crouch_right`, `jump`, `prone`, `prone_move`, `showcase_idle`) in `model/dist/soldier.glb` and `model/dist/soldier_female.glb`; do NOT overwrite Blender-baked soldier GLBs.
- **16-State Visual Fidelity:**
  - `10/16` Prone (`Z`): `prone` clip.
  - `11/16–12/16` Prone forward/back (`Z+W`, `Z+S`): `prone_move` forward / reverse (`-0.88` timeScale).
  - `13/16–14/16` Prone diagonal (`Z+W+A`, `Z+W+D`): `prone_move` with `rig.root.rotation.y` angled toward crawl vector (`±33°`) and `rig.spineBone.rotation.y` counter-rotated (`-0.85 * gaitYawOffset`) so rifle stays aimed at crosshair.
  - `15/16` Jump (`Space`): pure `jump` clip (`horizSpeed <= 1.5`).
  - `16/16` Running Jump (`W+Space`): `jump` (`0.72`) + `run` (`0.28`) blend + forward torso momentum lean (`spineBone.rotation.x -= 0.16`).
- **Anti-Cheat Safe Aim Convergence:** Shot origin remains the player's eye position (never the offset TPP camera), and direction converges from eye to the camera-raycasted `aimPoint`, clipped by any wall between eye and `aimPoint`.

---

### Task 1: Shared 16-State 3P Animator & Live `localTppAvatar` Sync

**Files:**
- Modify: `public/js/remote_players.js:1464-1755`
- Modify: `public/js/game.js:1090-1125,1485-1525,2280-2335`
- Create: `server/tests/test_tpp_rig_states.mjs`

- [ ] **Step 1: Write failing unit tests in `server/tests/test_tpp_rig_states.mjs`**

Create `server/tests/test_tpp_rig_states.mjs`:
```js
import test from "node:test";
import assert from "node:assert/strict";
import { computeProneDiagonalYaw, computeJumpBlendProfile } from "../../public/js/tpp_camera.js";

test("Prone diagonal crawl computes bounded hip yaw for Z+W+A / Z+W+D and zero for pure Z+W / Z+S", () => {
  assert.equal(computeProneDiagonalYaw(1, 0), 0);
  assert.equal(computeProneDiagonalYaw(-1, 0), 0);
  const leftYaw = computeProneDiagonalYaw(1, -1);
  const rightYaw = computeProneDiagonalYaw(1, 1);
  assert.ok(leftYaw > 0.35 && leftYaw <= 0.60, `expected positive left crawl yaw, got ${leftYaw}`);
  assert.ok(rightYaw < -0.35 && rightYaw >= -0.60, `expected negative right crawl yaw, got ${rightYaw}`);
});

test("Jump blend splits standing jump (15/16) vs running jump (16/16)", () => {
  const standJump = computeJumpBlendProfile(0.2);
  const runJump = computeJumpBlendProfile(4.8);
  assert.equal(standJump.runWeight, 0);
  assert.equal(standJump.torsoLeanX, 0);
  assert.ok(runJump.runWeight >= 0.22 && runJump.runWeight <= 0.35);
  assert.ok(runJump.torsoLeanX < -0.10);
});
```

- [ ] **Step 2: Run failing test**

Run: `node --test server/tests/test_tpp_rig_states.mjs`
Expected: FAIL (`computeProneDiagonalYaw` not exported).

- [ ] **Step 3: Export pure animation helpers in `public/js/tpp_camera.js` and wire shared `stepLocalTppAvatar` in `public/js/remote_players.js` & `public/js/game.js`**

1. **`public/js/tpp_camera.js`**:
```js
export function computeProneDiagonalYaw(localFwd = 0, localRight = 0) {
  const spd = Math.hypot(localFwd, localRight);
  if (spd < 0.15 || Math.abs(localRight) < 0.1) return 0;
  const isBack = localFwd < -0.25 * spd;
  const rawAngle = Math.atan2(-localRight, Math.abs(localFwd) + 0.15);
  return Math.max(-0.58, Math.min(0.58, (isBack ? -rawAngle : rawAngle) * 0.78));
}

export function computeJumpBlendProfile(horizSpeed = 0) {
  const moving = Number.isFinite(horizSpeed) && horizSpeed > 1.5;
  if (!moving) return { jumpWeight: 1.0, runWeight: 0, torsoLeanX: 0 };
  const k = Math.min(1, (horizSpeed - 1.5) / 4.0);
  return {
    jumpWeight: 1.0 - 0.28 * k,
    runWeight: 0.28 * k,
    torsoLeanX: -0.16 * k,
  };
}
```

2. **`public/js/remote_players.js`**:
- Import `computeProneDiagonalYaw, computeJumpBlendProfile` from `./tpp_camera.js`.
- In `updateRemotePlayers` (gait yaw & jump blend):
  - When `desiredState === "prone_move"`: compute `targetGaitYaw = computeProneDiagonalYaw(av.localVelFwd, av.localVelRight)` so diagonal prone (`13/16`, `14/16`) twists hips/legs toward the crawl vector while `spineBone.rotation.y -= av.gaitYawOffset * 0.85` keeps the rifle aimed forward.
  - When `desiredState === "jump"`: apply `computeJumpBlendProfile(effSpeedMps)` so running jumps (`16/16`) blend `run` weight + forward torso lean while in-place jumps (`15/16`) stay upright.
- Expose `stepLocalTppAvatar(av, { x, y, z, yaw, pitch, mv, flags, weaponId, characterId, velFwd, velRight, reloading, alive }, dt, nowMs)` which:
  - Swaps rig automatically via `swapAvatarRig(av, av.team, characterId)` if `av.characterId !== characterId`.
  - Feeds the exact same skinned mixer (`idle` / `run` / `crouch` / `crouch_*` / `prone` / `prone_move` / `jump`), `gaitYawOffset`, `spineBone`/`headBone` aim pitch, `applyTacticalRifleStance` / `applyTwoHandedPistolPose` / `applyKnifeStancePose`, and `alignRigWeaponToHands` onto `av`!

3. **`public/js/game.js`**:
- Update `syncLocalTppAvatar` to call `remoteMgr.stepLocalTppAvatar(localTppAvatar, { x: P.x, y: P.y, z: P.z, yaw, pitch, mv: mvRatio, flags: curFlags, weaponId: curWeaponId, characterId: localCharacterId, velFwd, velRight, reloading: curW.st.reloadEndsAt > nowMs, alive: meAlive }, dt, nowMs)`.
- Trigger `localTppAvatar.flashTimer = 0.05` on firearm shot and `localTppAvatar.meleeSwingUntil = nowMs + 260` on knife swing in TPP.

- [ ] **Step 4: Run Task 1 tests**

Run: `node --test server/tests/test_tpp_rig_states.mjs server/tests/test_tpp_camera.mjs`
Expected: ALL pass.

---

### Task 2: Stance-Adaptive TPP Camera, Close-Wall Auto-Hide & 2-Step Aim Convergence

**Files:**
- Modify: `public/js/tpp_camera.js:8-135`
- Modify: `public/js/combat.js:680-815`
- Modify: `public/js/game.js:1120-1156`
- Modify: `server/tests/test_tpp_camera.mjs`

- [ ] **Step 1: Add stance camera + 2-step aim convergence tests to `server/tests/test_tpp_camera.mjs`**

Test:
- Prone stance reduces `armLength` (`~2.15m`) and keeps `cam.position.y >= P.y + 0.30`.
- Wall closer than `0.60m` sets `isBodyHidden: true`.
- `resolveTppAimDirection` converges from `eyeOrigin` to `aimPoint` and detects a blocking corner wall (`blockedByCorner: true`).

- [ ] **Step 2: Implement stance-adaptive camera & `resolveTppAimDirection` in `public/js/tpp_camera.js` and wire into `public/js/combat.js`**

1. **`public/js/tpp_camera.js`**:
- Add stance params in `TPP_CONFIG`: `crouchArmLength: 2.45`, `proneArmLength: 2.15`, `hideBodyDist: 0.60`.
- Accept `crouched = false, prone = false` in `update(dt, opts)`:
  - `const baseArm = isAds ? config.adsArmLength : prone ? config.proneArmLength : crouched ? config.crouchArmLength : config.armLength;`
  - `const effPivotY = prone ? Math.max(0.58, eyeHeight + 0.16) : crouched ? eyeHeight + 0.06 : eyeHeight;`
  - Return `isBodyHidden: currentDist < config.hideBodyDist` alongside `isTppVisible`.
- Export `resolveTppAimDirection({ camOrigin, camDir, eyeOrigin, maxRange = 140, minCamDist = 0.8, raycastWorld })`:
  - Raycasts from `camOrigin` along `camDir` up to `maxRange` to locate `aimPoint` (clamping minimum hit distance `>= minCamDist` so camera never aims behind the player).
  - Returns normalized `shotDir` from `eyeOrigin` to `aimPoint` plus `aimPoint`.

2. **`public/js/combat.js`**:
- When `ps.isTppActive` (passed via `getPlayState()`):
  - Compute `eyeOrigin = (ps.P.x, ps.P.y + ps.eyeHeight, ps.P.z)` and `camDir` from `cam`.
  - Use `resolveTppAimDirection(...)` to aim from `eyeOrigin` toward `aimPoint` (still checking `raycastWorldWithSurface(eyeOrigin, shotDir, maxDist)` so any wall between player eye and `aimPoint` stops the bullet — zero wall-peek shooting and 100% compatible with server `validateShotOrigin` + `validateShotDirection`!).

- [ ] **Step 3: Run Task 2 tests**

Run: `node --test server/tests/test_tpp_camera.mjs server/tests/test_tpp_rig_states.mjs server/tests/test_server_hitreg_anticheat.mjs`
Expected: ALL pass.

---

### Task 3: Room & Bot `viewModeRule` (`BOTH` | `FPP` | `TPP`) + HUD Indicator

**Files:**
- Modify: `server/protocol.js:15-25`
- Modify: `server/Room.js:55-100,335-375`
- Modify: `public/js/bot_ai.js:237-262`
- Modify: `public/js/game.js:1380-1415,1730-1915`
- Modify: `public/js/hud_ui.js:270-290`
- Modify: `public/FPS.html:3270-3282,3710-3720,3912-3925`
- Modify: `public/js/lobby.js:78-125,175-206,305-320,505-585`
- Modify: `public/js/room.js:40-55,172-275`

- [ ] **Step 1: Add `VIEW_MODE_RULE` (`BOTH` | `FPP` | `TPP`) to `server/protocol.js`, `server/Room.js`, and `public/js/bot_ai.js`**

```js
export const VIEW_MODE_RULE = Object.freeze({ BOTH: "BOTH", FPP: "FPP", TPP: "TPP" });
export function normalizeViewModeRule(raw) {
  if (typeof raw !== "string") return VIEW_MODE_RULE.BOTH;
  const u = raw.trim().toUpperCase();
  return VIEW_MODE_RULE[u] ? u : VIEW_MODE_RULE.BOTH;
}
```
Wire `this.viewModeRule = normalizeViewModeRule(options.viewModeRule)` into `Room` (`getSummary`, `updateSettings`) and `normalizeBotConfig` in `bot_ai.js`.

- [ ] **Step 2: Enforce `viewModeRule` in `game.js`, display `FPP`/`TPP` in `hud_ui.js`, and add selectors in `FPS.html` / `lobby.js` / `room.js`**

- In `game.js`:
  - Track `activeViewModeRule = "BOTH"`.
  - On `startLanMatch` / `startBotMatch` / `startSolo`: apply `activeViewModeRule` (`"FPP"` forces `tppCam.setViewMode("FPP")`, `"TPP"` forces `tppCam.setViewMode("TPP")`).
  - On `KeyV` (`input.wasHit("toggleView")`): only toggle when `activeViewModeRule === "BOTH"`.
- In `hud_ui.js`: append `• ${viewMode}` (`FPP` / `TPP`) to `#postureBadge`.
- In `FPS.html`, `lobby.js`, `room.js`: add compact `Góc nhìn: Tự do (V) / Chỉ FPP / Chỉ TPP` selector in Bot Setup, Create Room, and Room Settings Popover.

---

### Task 4: Full Verification (Node + Playwright Chrome E2E + Static Build + Context)

**Files:**
- Modify: `server/tests/verify_tpp_e2e.py`
- Modify: `agents/context.md`

- [ ] **Step 1: Expand `server/tests/verify_tpp_e2e.py`**
  - Verify `KeyV` toggle, `KeyB` shoulder swap, `Z` Prone + `Z+W+A` diagonal crawl (`gaitYawOffset > 0.1`), `Space` vs `W+Space` jump, `setLocalCharacter("female")` rig swap while in TPP, HUD `#postureBadge` showing `TPP`, and Bot `TPP`-locked mode (`KeyV` blocked).
- [ ] **Step 2: Run full verification suite & update `agents/context.md`**
```bash
node --test server/tests/test_*.mjs server/tests/test_lan_v2.js && python3 server/tests/verify_tpp_e2e.py && python3 server/tests/verify_weapon_rules_e2e.py && node scripts/build_static.mjs
```
Expected: ALL tests & E2E pass (`0` errors) and `dist-static` builds cleanly.

