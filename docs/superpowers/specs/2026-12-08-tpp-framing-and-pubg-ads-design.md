# TPP Over-the-Shoulder Framing, Rifle Stance & PUBG 2-Tier ADS Design Spec

**Date:** 2026-12-08  
**Goal:** Upgrade the FPS Third-Person Perspective (TPP) camera framing, character screen presence, 3P weapon stance/aim convergence, and PUBG-style 2-tier ADS/Scope action so TPP feels realistic, grounded, and combat-ready like PUBG.

---

## 1. Camera Framing & Screen Scale (`public/js/tpp_camera.js`, `public/js/viewmodel_anim.js`)

Scale character screen presence cleanly via camera distance and FOV without altering character mesh height (`~1.72m`) or collision/hitbox geometry:

| State | `armLength` | `shoulderOffset` | `pivotHeight` | Target FOV | Resulting Framing |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Stand Hipfire** | `1.75m` (down from `2.90m`) | `0.42m` | `eyeHeight - 0.06m` | `68°` | Knees/upper shins to helmet (~60% frame height), left-third framing |
| **Crouch TPP** | `1.50m` (down from `2.45m`) | `0.40m` | `eyeHeight + 0.02m` | `68°` | Low tactical crouch over cover in left third |
| **Prone TPP** | `1.38m` (down from `2.15m`) | `0.34m` | `max(0.54, eyeHeight + 0.14)` | `68°` | Low shoulder offset clear of center sightline |
| **Hold RMB Shoulder Aim** | `1.15m` | `0.36m` | `eyeHeight - 0.04m` | `60°` | Waist/hips to helmet (~72% frame height), tight reference-photo framing |
| **Click RMB FPP ADS** | `blendT: 1 -> 0` (swoop ~`0.14s`) | `-> 0` | `eyeHeight` | Weapon ADS FOV (`55°` / `60°` / Scope `vFov`) | Camera swoops from shoulder into eye; TPP body hides at `< 0.55m` (`hideBodyDist`) and FPP sight/scope takes over |

- Shoulder swap (`KeyB`) mirrors `shoulderOffset` (`+1` right shoulder <-> `-1` left shoulder) and torso blading smoothly.
- Wall collision spring-arm retains asymmetric damping (`dampIn: 25`, `dampOut: 8`, `armMin: 0.35`, `collisionPadding: 0.22`) and sets `isBodyHidden: true` when `currentDist < 0.55m`.
- `viewmodel_anim.js` remains the single owner of `cam.fov` in gameplay by computing `effBaseFov = lerp(userBaseFov, targetTppFov, tppBlendT)` so TPP (`68°` / `60°`), FPP (`75°`), and ADS (`55°` / `60°` / Scope) transition without frame pops.

---

## 2. PUBG 2-Tier Aim State Machine (`public/js/tpp_camera.js`, `public/js/game.js`, `public/js/combat.js`, `public/js/viewmodel_anim.js`)

Create a dependency-free `createTppAimController({ holdThresholdMs = 180 })` in `public/js/tpp_camera.js` integrated cleanly with `InputController` & `game.js`:

- **When `viewMode === "FPP"` or active weapon is `knife`:**
  - Bypassed; preserves exact FPP ADS & knife heavy-attack behavior.
- **When `viewMode === "TPP"` with `m416`, `pistol`, or `sniper` (and `adsMode === "toggle"`, default):**
  - `rmbDown(nowMs)` starts press tracking.
  - Holding RMB `>= 180ms`: enters `"shoulder"` (Over-the-Shoulder Aim) in TPP. Holding RMB from `"ads"` switches back out of FPP scope into `"shoulder"`.
  - `rmbUp(nowMs)` while in `"shoulder"` or `"ads"` started via hold: returns to `"hip"`.
  - Quick click (`< 180ms` press -> release) from `"hip"`:
    - For `m416` / `pistol`: enters `"ads"` (smooth swoop into FPP Holo/Red Dot or Iron Sight). Clicking RMB again exits `"ads"` to `"hip"`.
    - For `sniper` (AWM): enters `"ads"` + triggers `awmScope.toggleDoubleZoom` (`2.5x`). Clicking RMB cycles `2.5x -> 5.0x -> exit to "hip"`.
- **When `settings.adsMode === "hold"` in TPP:**
  - Holding RMB enters `"ads"` directly and releasing returns to `"hip"`.
- **Safety cancels:** Sprinting (`Shift`), reloading (`R`), switching weapon (`1-4`/`Q`/wheel), chat open, death, or `toggleViewMode` resets `tppAimController` cleanly to `"hip"` and cancels AWM auto-rescope if needed.
- **Gameplay effects of `"shoulder"` aim:**
  - Movement speed multiplier when standing/unsprinted: `0.78` (client-only walk slowdown, server-anticheat safe).
  - Effective client spread: `lerp(baseSpread, adsSpread, 0.55)` (server still checks against `baseSpread` tolerance when `FLAG.ADS` is off, so zero false kicks).
  - Crosshair HUD scale tightens (~`0.65x`) with visual feedback during `"shoulder"`, while hiding smoothly during FPP `"ads"`.

---

## 3. 3P Rifle Stance, Cheek-Weld & Aim Convergence (`public/js/remote_players.js`, `public/js/game.js`)

Upgrade `stepLocalTppAvatar`, `applyTacticalRifleStance`, `applyTwoHandedPistolPose`, and `alignRigWeaponToHands`:

- Pass `aimMode` (`"hip" | "shoulder" | "ads"`), `aimPoint` (computed via `resolveTppAimDirection` once per frame), `shoulderSide`, and `recoilKick` from `game.js` to `stepLocalTppAvatar`.
- Add pure helper `computeTppStancePosture({ aimMode, shoulderSide, crouched, prone })` in `public/js/tpp_camera.js`:
  - Torso blading yaw: `-0.24 * shoulderSide` (`~14°`) in `"hip"`, `-0.35 * shoulderSide` (`~20°`) in `"shoulder"` / `"ads"` (softened when prone).
  - Head cheek-weld tilt toward stock (`headTilt`) and stock pull-in tightness (`stockTuck`).
- Apply `applyTacticalRifleStance` across `idle`, `run`, `crouch`, `crouch_move`, directional crouches, and `jump` (instead of only `idle`/`run`) so the rifle never drops to a stiff idle pose while crouched or aiming.
- When `aimPoint` is supplied, orient `weaponMount` / `weaponPivot` from `_rhWorld` toward `aimPoint` with widened vertical pitch range (`[-0.55, 0.55]` standing/crouching, `[-0.22, 0.16]` prone), and apply `recoilKick` backward kick + muzzle rise on shots.

---

## 4. Verification Scope

- Unit tests (`node --test`):
  - `server/tests/test_tpp_camera.mjs`: new framing defaults (`1.75m`, `1.50m`, `1.38m`, `1.15m`), `shoulderOffset` `0.42m`/`0.36m`, `tppFov`/`shoulderAimFov`, `< 0.55m` body hide, smooth `"ads"` swoop (`wantTpp = false`), and `createTppAimController` state transitions (`tap < 180ms` -> `"ads"`, `hold >= 180ms` -> `"shoulder"`, AWM double-zoom, `adsMode: "hold"`, cancel triggers).
  - `server/tests/test_tpp_rig_states.mjs`: `computeTppStancePosture` blading polarity, cheek-weld amplification in `"shoulder"`/`"ads"`, and crouch/prone posture bounds.
- Run full existing JS/Node test suites related to TPP, combat, scope, anti-cheat, and soldier anims, plus `node --check`.
- Rebuild `dist-static` via `node scripts/build_static.mjs` (and document local `npm run build` note for `public/dist`).

