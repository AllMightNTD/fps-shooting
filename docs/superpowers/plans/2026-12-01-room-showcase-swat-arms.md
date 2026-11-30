# Room Showcase, SWAT Tactical Redesign & Character-Synced FPP Arms Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign SWAT (`VANGUARD`) uniform into matte charcoal armor + urban digital camo cloth (`1A + 2A`), bake a unified low-ready M416 `showcase_idle` clip for both SWAT and Female (`2A`), upgrade the Waiting Room 3D stage & `#screenRoom` UI to match the reference demo, and synchronize FPP `fps_arms` textures `0ms` per character (`3A`).

**Architecture:** Repaint SWAT textures from 3D/UV segmentation of `fsb_ready_for_rig.glb` and bake `showcase_idle` into both `soldier.glb` and `soldier_female.glb` via Blender 5.3. Keep one `fps_arms.glb` 47-bone rig with SWAT charcoal/camo sleeves default while swapping preloaded female bare-forearm + black wrist-band textures in `asset_loader.js`. Sharpen the 3D Waiting Room with a portrait `38°` camera, flush dual amber hologram ring, `0`-recompile `showcase` IFF shader profile (`SOLDIER_IFF_CACHE_KEY`), and refined UI in `FPS.html` / `room.js`.

**Tech Stack:** Three.js r128, Vanilla ES Modules, Node.js 22+ (`node:test`), Python 3 (`numpy`, `Pillow`), Blender 5.3, Playwright Chrome HW WebGL.

**Spec:** [2026-11-30-room-showcase-swat-arms-design.md](file:///d:/FPS/fps-shooting/docs/superpowers/specs/2026-11-30-room-showcase-swat-arms-design.md)

## Global Constraints

- SWAT textures remain `1024×1024` (`2A`); FPP arm textures remain `512×512`; no `2048×2048` bloat.
- Uniform redesign applies in both Waiting Room & In-Match (`1A`); In-Match retains enemy Fresnel rim, subtle team tint, and `TeamColor` armbands/badges.
- Single 47-bone `fps_arms.glb` skeleton (`3A`): zero IK/socket changes for M416, Glock-17, AWM.
- Zero dynamic lights and zero extra WebGL programs in `#screenRoom` (`SOLDIER_IFF_CACHE_KEY = "soldier_iff_pbr_v1"` preserved).
- No Draco glTF compression; bump `?v=20261130` cache bust on rebuilt character/arm assets; zero `innerHTML` in DOM updates; all new static assets match `server/index.js` `PUBLIC_ASSET_RE` and copy via `scripts/build_static.mjs`.

## Review Focus

- Rapid `swat` ↔ `female` toggling while `/assets/fps_arms_female_*.png` are still loading asynchronously must use a request-generation guard so stale callbacks never overwrite the active character's arm material.
- `applyFpsArmsCharacter()` and `getCharacterMeta()` must degrade cleanly on `null`, unknown strings, XSS payloads, or missing cached textures (always falling back to `"swat"`).
- Swapped female arm `THREE.Texture` instances must match glTF orientation (`flipY = false`) and color spaces (`sRGBEncoding` on `map`, `LinearEncoding` on `normalMap`/`roughnessMap`/`metalnessMap`) so palms/gloves align with the UV seams.
- `stepShowcaseAvatar()` and `createShowcaseAvatar()` must work gracefully with rigs/mocks that lack `showcase_idle` or `bodyMats.showcase` (falling back to `idle` and `bodyMats.ally`).
- `recolor_swat_tactical.py` must preserve vivid insignia (`ŁOB` patch, flag) and cleanly separate matte charcoal armor (`helmet`, `vest`, `kneepads`, `boots`) from multi-tone urban digital camo (`sleeves`, `trousers`) without green/olive leftovers.

---

### Task 1: SWAT Tactical Texture Repaint (`1A + 2A`)

**Files:**
- Create: `scripts/blender/recolor_swat_tactical.py`
- Modify: `model/assets/fsb_textures/fsb_basecolor.png`, `model/assets/fsb_textures/fsb_mr.png`
- Test: `model/tests/test_swat_tactical_textures.py`

**Interfaces:**
- Produces: `recolor_swat_textures(prep_glb: Path, src_basecolor: Path, src_mr: Path, out_basecolor: Path, out_mr: Path, tex_size: int = 1024) -> dict[str, float]`

- [ ] **Step 1: Write failing tests in `model/tests/test_swat_tactical_textures.py`**
  - Verify `FileNotFoundError` when `prep_glb` is missing and `ValueError` for invalid `tex_size` (e.g., `100`).
  - Run `recolor_swat_textures()` onto a temporary directory at `256px` and assert:
    - Yellow `ŁOB` patch pixels keep high yellow saturation (`R > 160, G > 130, B < 90`).
    - Armor regions (`helmet`, `plate_carrier`, `boots`) are neutral dark charcoal (`mean < 65`, `max(R,G,B) - min(R,G,B) < 18`) with harder plate roughness lower than cloth roughness (`mr_armor_rough < mr_cloth_rough`).
    - Camo cloth regions (`trousers`, `sleeves`) are desaturated grey-slate digital camo (no warm green/olive dominance `|R - G| < 18` and multi-tone variance `std > 12`).

- [ ] **Step 2: Run test to verify failure**
  - Run: `uv run --offline --with numpy --with pillow python -m unittest model/tests/test_swat_tactical_textures.py`
  - Expected: `ModuleNotFoundError` (`recolor_swat_tactical` not yet created).

- [ ] **Step 3: Implement `scripts/blender/recolor_swat_tactical.py` + regenerate `model/assets/fsb_textures/fsb_{basecolor,mr}.png`**
  - Parse `fsb_ready_for_rig.glb` vertices/normals/UVs/triangles without Blender dependency (`struct` + `json` + `numpy` + `Pillow`).
  - Preserve pixels matching vivid insignia (`ŁOB` yellow & flag red/blue) via HSV/chroma guard before repaint.
  - Segment 3D triangle regions onto UV masks (`armor_mask`: helmet/mask `Y>=1.47`, torso vest core `1.04<=Y<1.47 & |X|<=0.175`, belt/holster `0.89<=Y<1.04`, front kneepads `0.40<=Y<=0.57`, boots `Y<=0.24`, gloves; `camo_cloth_mask`: remaining cloth triangles).
  - Paint `armor_mask` in matte charcoal `#1C2128` modulated by original seam/fold shading; paint `camo_cloth_mask` with deterministic 2-scale urban digital camo (`#1E232A`, `#353E48`, `#545F6C`, `#7A8592`) modulated by fold luminance; dilate valid gutters and apply mild luminance Unsharp Mask (`radius=1.0, percent=80`).
  - Calibrate `fsb_mr.png` roughness (armor plates `0.54`, fabric/camo `0.86`, metal hardware `0.42`) while preserving base `G` crease variation.
  - Provide CLI entrypoint and execute it at `--tex-size 1024` against `model/assets/fsb_ready_for_rig.glb`.

- [ ] **Step 4: Run test to verify pass**
  - Run: `uv run --offline --with numpy --with pillow python -m unittest model/tests/test_swat_tactical_textures.py`
  - Expected: PASS (all assertions green).

---

### Task 2: Showcase Low-Ready Pose (`showcase_idle`) for SWAT & Female (`2A`)

**Files:**
- Modify: `scripts/blender/build_fsb_anims.py`
- Modify: `model/tests/test_character_prep.py`
- Modify: `server/tests/test_soldier_anim.mjs`
- Rebuild outputs: `model/dist/soldier.glb`, `model/dist/soldier.bundle.js`, `model/dist/soldier_female.glb`, `model/dist/soldier_female.bundle.js`

**Interfaces:**
- Produces inside both `.glb` files: cyclic NLA track `"showcase_idle"` (frames 1..73 at 30 FPS) oriented with chest turned slightly right (`~12°`), head facing viewer, M416 held diagonally across chest (`RightHand` higher at chest-right, `LeftHand` lower forward-left pointing barrel ~30° downward toward viewer's right).

- [ ] **Step 1: Add failing assertions for `"showcase_idle"` clip**
  - In `model/tests/test_character_prep.py`: add `"showcase_idle"` to `EXPECTED_FEMALE_CLIPS` and verify `model/dist/soldier.glb` also includes `"showcase_idle"`.
  - In `server/tests/test_soldier_anim.mjs`: add assertion verifying both built GLBs expose `"showcase_idle"` clip without dropping any of the 10 combat clips (`idle`, `run`, `crouch`, `crouch_forward/backward/left/right`, `jump`, `prone`, `prone_move`).

- [ ] **Step 2: Run tests to verify failure**
  - Run: `uv run --offline --with numpy --with pillow python -m unittest model/tests/test_character_prep.py`
  - Expected: FAIL (`'showcase_idle'` missing from animations list).

- [ ] **Step 3: Implement `_build_showcase_idle_action(idle_act, armature, scene_fps)` in `scripts/blender/build_fsb_anims.py` and rebuild both character bundles**
  - Add `"showcase_idle"` to `CYCLIC_CLIPS` so loop closure runs seamlessly.
  - Inside `_build_showcase_idle_action()`:
    - Start from upright standing pose (`Hips`/`Legs` planted level on `Z=0`, shoulders straight & ~`0.20 rad` hero torso turn, `Head`/`Neck` counter-turned back toward camera `-Y` in Blender / `-Z` Three.js).
    - Solve upper-arm / forearm / hand armature-space orientations via shortest-arc vector aiming (`shoulder -> target` & elbow bend) so on BOTH 41-bone SWAT and 65-bone Female rigs: `RightHand` holds pistol grip near right pectoral/upper-rib (`~+0.09m X, -0.25m Y, chest Z`), and `LeftHand` grips handguard forward-left and `~0.14m` lower (`~-0.15m X, -0.27m Y`), cradling M416 diagonally across chest (~30° downward slope).
    - Key 73-frame smooth 2.4s breathing loop (`Spine2` `±0.014 rad`, vertical hip breath `±0.004m`, closed loop `frame 73 == frame 1`).
  - Run Blender 5.3 for both `soldier.glb` (`--tex-size 1024`) and `soldier_female.glb` (`--anims-dir ... --idle-fbx model/assets/female_anims/idle.fbx --tex-dir model/assets/female_textures --tex-prefix female --mat-name Female_Operator_PBR --patch-placement armband --single-sided --out-glb model/dist/soldier_female.glb --out-bundle model/dist/soldier_female.bundle.js --bundle-key soldier_female --prep-glb model/assets/female_ready_for_rig.glb --tex-size 1024`).

- [ ] **Step 4: Run verification tests**
  - Run: `uv run --offline --with numpy --with pillow python -m unittest model/tests/test_character_prep.py` and `node --test server/tests/test_soldier_anim.mjs`
  - Expected: PASS.

---

### Task 3: Character-Synced FPP Arms (`3A` — SWAT Charcoal/Camo & Female Bare Forearm)

**Files:**
- Modify: `model/characters/fps_arms.py`
- Modify: `model/build.py`
- Create (build outputs): `public/assets/fps_arms_female_albedo.png`, `public/assets/fps_arms_female_mr.png`, `public/assets/fps_arms_female_normal.png`
- Rebuild outputs: `model/dist/fps_arms.glb`, `model/dist/fps_arms.bundle.js`
- Modify: `model/tests/test_arms_model.py`

**Interfaces:**
- Produces: `build_fps_arms_glb(texture_size: int = 512, source_path: Path | None = None, variant: str = "swat") -> bytes`
- Produces: `build_fps_arms_variant_textures(variant: str = "female", texture_size: int = 512, source_path: Path | None = None) -> dict[str, bytes]` (keys: `"albedo"`, `"mr"`, `"normal"`).

- [ ] **Step 1: Update sleeve assertions & add female variant test in `model/tests/test_arms_model.py`**
  - Update `test_fps_arms_textures_separate_sleeve_cuff_glove_skin_and_contact_ao`: assert SWAT sleeve (`slc(0.20, 0.48, 0.65, 0.90)`) is matte charcoal + urban camo (`mean < 75`, neutral saturation `|G - R| < 10`, camo fold contrast `>= 10`) instead of green olive.
  - Add `test_fps_arms_female_variant_generates_bare_forearm_and_black_wrist_wrap`: call `build_fps_arms_variant_textures("female", texture_size=256)` and verify:
    - Forearm sleeve region (`u < 0.50`) matches warm fair skin (`R > G > B`, `R.mean() >= 115`, metalness `== 0`, smooth normal near `[128,128,255]`).
    - Wrist cuff region (`0.56 <= u <= 0.63`) is matte black wrist strap (`mean < 48`).
    - Gloves stay sleek matte charcoal (`mean < 70`) and invalid variant raises `ValueError`.

- [ ] **Step 2: Run test to verify failure**
  - Run: `uv run --offline --with numpy --with pillow python -m unittest model/tests/test_arms_model.py`
  - Expected: FAIL (`build_fps_arms_variant_textures` not defined / old green sleeve still active).

- [ ] **Step 3: Implement variants in `model/characters/fps_arms.py` & hook into `model/build.py`**
  - Parameterize `_stylize_fps_arms_textures(..., variant: str = "swat")`:
    - For `"swat"`: paint `m_sleeve` with matte dark charcoal ripstop (`#232830`) + deterministic urban digital camo patches (`#1B2027`, `#323A44`, `#4B5563`), matte charcoal cuff `#171B21`, dark leather/carbon gloves, skin.
    - For `"female"`: sample bare skin forearm luminance/tone calibrated to `female_basecolor.png` warm-fair tone (`R > G > B`, smoothness `0.56–0.64`, flat/fine-pore normal map without ripstop grid), matte black wrist wrap at `u >= 0.548`, dark fingerless tactical gloves, and matching warm-fair thumb/fingers; reuse exact UV masks and 3px gutter dilation.
  - Add `build_fps_arms_variant_textures()` and wire `model/build.py` CLI (`build_all` / main) to write `public/assets/fps_arms_female_{albedo,mr,normal}.png` at `512×512` alongside `model/dist/fps_arms.{glb,bundle.js}`.
  - Run: `uv run --offline --with numpy --with pillow python -m model.build`

- [ ] **Step 4: Run tests to verify pass**
  - Run: `uv run --offline --with numpy --with pillow python -m unittest discover -s model/tests`
  - Expected: PASS (all Python unit tests green).

---

### Task 4: IFF `1A` Shader Profile (`showcase`), Character Catalog & `0ms` FPP Arms Swap

**Files:**
- Modify: `public/js/character_catalog.js`
- Modify: `public/js/iff_system.js`
- Modify: `public/js/asset_loader.js`
- Modify: `public/js/game.js`
- Modify: `public/FPS.html`
- Modify: `server/tests/test_iff_system.mjs`
- Create: `server/tests/test_fps_arms_sync.mjs`

**Interfaces:**
- Consumes: `/assets/fps_arms_female_{albedo,mr,normal}.png` (Task 3) & rebuilt GLBs (Task 2 & 3).
- Produces:
  - `CHARACTER_META.{swat,female}.avatarPath` (`"/assets/avatar_swat.webp"`, `"/assets/avatar_female.webp"`) & bumped `glbPath` (`?v=20261130`).
  - `computeIffUniformValues({ relation: "showcase" | "ally" | "enemy", ... })`
  - `assetLoader.getSoldierBodyMats(cid)` with `.showcase` material sharing `SOLDIER_IFF_CACHE_KEY`.
  - `assetLoader.applyFpsArmsCharacter(characterId) -> Promise<string>`
  - `game.setLocalCharacter(characterId)`

- [ ] **Step 1: Write failing tests in `server/tests/test_iff_system.mjs` & `server/tests/test_fps_arms_sync.mjs`**
  - In `test_iff_system.mjs`: add tests asserting `relation === "showcase"` sets `clothStrength === 0`, `intensity === 0`, `fogAtten <= 0.15`, `coolRimStrength >= 0.30`, and `ally`/`enemy` cloth recolor strength is subtle (`<= 0.35`, non-solid wash).
  - In `server/tests/test_fps_arms_sync.mjs`: test `assetLoader.applyFpsArmsCharacter("female")` swaps `armsMesh.material.{map, roughnessMap, metalnessMap, normalMap}` cleanly with `flipY = false`, `"swat"` restores originals synchronously, rapid `"female" -> "swat"` call ignores stale async completion, and invalid IDs fall back to `"swat"`.

- [ ] **Step 2: Run tests to verify failure**
  - Run: `node --test server/tests/test_iff_system.mjs server/tests/test_fps_arms_sync.mjs`
  - Expected: FAIL (`applyFpsArmsCharacter` not defined, showcase relation values missing).

- [ ] **Step 3: Implement `character_catalog.js`, `iff_system.js`, `asset_loader.js`, `game.js`, and `FPS.html` wiring**
  - `character_catalog.js`: add `avatarPath` (`avatar_swat.webp` / `avatar_female.webp`) and update `glbPath` query string to `?v=20261130`.
  - `iff_system.js`: calibrate `UNIFORM_IFF_PRESETS` (`ally` subtle cobalt `strength: 0.24`, `enemy` subtle slate `strength: 0.14`); add `"showcase"` mode in `computeIffUniformValues()` (`clothStrength: 0`, `intensity: 0`, `fogAtten: 0.10`, `heroFillLift: 0.06`, `coolRimStrength: 0.34`); broaden `IFF_FRAG_RECOLOR_MAP` cloth selection to respond lightly to neutral/grey digital camo cloth (`iffMax > 0.21`) while protecting matte black plates (`iffDarkG`) & `ŁOB`/flag patches.
  - `asset_loader.js`:
    - Bump `fps_arms.glb?v=20261130`; raise initial/runtime anisotropy ceiling to `min(16, maxAniso)` and track BOTH `swat` and `female` textures in `soldierTextures`.
    - Add `bank.uniforms.showcase` and `bank.bodyMats.showcase` in `makeCharacterUniformBank()` / `mountCharacterGltf()` using `SOLDIER_IFF_CACHE_KEY`.
    - Track `armsMaterial` + `swatArmsMaps` on `mountFpsArmsGltf()`, add race-safe `applyFpsArmsCharacter(characterId)` + preload female arm PNGs during `loadAllSharedModelsAsync()`.
  - `game.js` + `FPS.html`: expose `setLocalCharacter(characterId)` on game engine and call it on `selectCharacter()`, `startSolo()`, `startBotMatch()`, and LAN `handleRoomStateView()`.

- [ ] **Step 4: Run tests to verify pass**
  - Run: `node --test server/tests/test_iff_system.mjs server/tests/test_fps_arms_sync.mjs server/tests/test_character_sync.mjs`
  - Expected: PASS.

---

### Task 5: Waiting Room 3D Stage (`FOV 38°`, Amber Ring, `showcase_idle`), UI Polish & Character Mini-Avatars

**Files:**
- Modify: `public/js/room_preview_math.js`
- Modify: `public/js/scene_manager.js`
- Modify: `public/js/remote_players.js`
- Modify: `public/js/room.js`
- Modify: `public/FPS.html`
- Create: `public/assets/avatar_swat.webp`, `public/assets/avatar_female.webp`
- Modify: `server/tests/test_room_3d_preview.mjs`, `server/tests/test_room_ui_state.mjs`

**Interfaces:**
- Consumes: `showcase_idle` GLB clip (Task 2), `bodyMats.showcase` (Task 4), `CHARACTER_META.avatarPath` (Task 4).
- Produces: Crisp portrait Waiting Room 3D preview (`fovDeg: 38`), dual amber hologram ground ring, `showcase_idle` M416 diagonal chest grip, and player roster rows with `22×22` mini-avatars & demo-aligned styling.

- [ ] **Step 1: Write failing tests in `server/tests/test_room_3d_preview.mjs` & `server/tests/test_room_ui_state.mjs`**
  - Update `test_room_3d_preview.mjs`: assert default portrait `fovDeg` is `38` (`34..42`), podium distance stays framed cleanly (`3.2..5.5m`), left bias `< -0.5`, AND `stepShowcaseAvatar()` drives `"showcase_idle"` weight `=== 1` when `"showcase_idle"` clip exists while still falling back cleanly to `"idle"` if missing.
  - Update `test_room_ui_state.mjs` (or verify DOM builder): assert safe `<img class="rosterCharAvatar">` creation with `CHARACTER_META[cid].avatarPath` and zero `innerHTML` string interpolation.

- [ ] **Step 2: Run tests to verify failure**
  - Run: `node --test server/tests/test_room_3d_preview.mjs server/tests/test_room_ui_state.mjs`
  - Expected: FAIL (`fovDeg` still `52`, `"showcase_idle"` not targeted).

- [ ] **Step 3: Implement math, stage, rig pose, UI CSS & portrait avatars**
  - `room_preview_math.js`: update `ROOM_PREVIEW_STAGE_PRESETS` (`fovDeg: 38`, `forwardDist: 4.55`, `leftShift: -1.48`, `camPos.y: 1.24`, `lookAt.y: 1.00`, `heroYawBias: 0.12`).
  - `scene_manager.js`: replace dark cyan cylinder pedestal with flush ground shadow disc + **dual concentric golden-amber hologram rings** (`0xf0b429` & `0xffcf6b`, thin additive rings); place `avatar.container` at `y = 0.012`; ensure high texture anisotropy (`maxAniso`) applies to showcase characters.
  - `remote_players.js`: have `createShowcaseAvatar()` bind `bodyMats.showcase` (falling back to `ally`), have `stepShowcaseAvatar()` prefer `rig.actions.showcase_idle` -> `idle`, and use `handWeight = 1.0` when `desiredState === "showcase_idle"` inside `alignRigWeaponToHands()` so M416 aligns strictly `RightHand -> LeftHand` across chest.
  - `room.js` + `FPS.html`: add `<img class="rosterCharAvatar">` safely in `makePlayerRow()`, deepen `#screenRoom` atmospheric depth vignette behind right UI panel, add subtle top glow on `.teamBlueBox` / `.teamRedBox`, subtle tactical pattern on empty slots, crisp amber CTA `BẮT ĐẦU`, and clean dock spacing.
  - Capture real model renders via Playwright WebGL of the rebuilt `VANGUARD` and `VALKYRIE` models in portrait crop to generate sharp `96×96` `public/assets/avatar_swat.webp` & `public/assets/avatar_female.webp`.

- [ ] **Step 4: Run tests to verify pass**
  - Run: `node --test server/tests/test_room_3d_preview.mjs server/tests/test_room_ui_state.mjs`
  - Expected: PASS.

---

### Task 6: Full Test Suite, Visual Chrome WebGL Verification, Static Bundle & Documentation

**Files:**
- Modify: `README.md`, `agents/context.md`
- Build: `dist-static/`

- [ ] **Step 1: Run complete automated unit & integration suites**
  - `uv run --offline --with numpy --with pillow python -m unittest discover -s model/tests` (expect all PASS)
  - `node --test server/tests/test_*.mjs` (expect all PASS)
  - `node server/tests/test_lan_v2.js` (expect 6/6 PASS)

- [ ] **Step 2: Visual Hardware WebGL Inspection (Playwright Chrome)**
  - Start temporary local test server, capture & visually inspect screenshots of:
    1. Waiting Room TDM — `VANGUARD` (SWAT matte charcoal + urban camo, M416 diagonal chest hold, thin amber hologram ring above dock, sharper lighting, mini-avatar + team panels matching demo).
    2. Waiting Room TDM — `VALKYRIE` (same clean M416 low-ready chest pose, 100% sharp hair/skin/camo).
    3. Waiting Room Harbor & rotated 360° check.
    4. In-Match FPP arms with **SWAT (`VANGUARD`)** (charcoal/camo tactical sleeves + gloves) vs **Female (`VALKYRIE`)** (bare forearm skin + black wrist band + fingerless gloves) holding M416 & Glock-17.
    5. In-Match 3P Ally/Enemy SWAT (`1A`) confirming tactical armor + clear friend/foe separation.
  - Verify `0` console errors, `0` page errors, `0` HTTP `>= 400`, and `0` WebGL shader warnings.

- [ ] **Step 3: Rebuild `dist-static/`, run OWASP scan, and update docs (`README.md`, `agents/context.md`)**
  - `node scripts/build_static.mjs --out dist-static`
  - OWASP static regex check (`innerHTML|eval\(|new Function|...`) → `0` hits.
  - Re-run Node & Python suites after final edit if code/config changed; update `README.md` & `agents/context.md`.
