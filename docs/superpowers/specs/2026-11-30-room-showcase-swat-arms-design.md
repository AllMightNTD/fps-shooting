# Design Spec — Room Showcase Polish, SWAT Tactical Redesign, Low-Ready Weapon Pose & Character-Synced FPP Arms

**Date:** 2026-11-30  
**Status:** Draft (pending user approval)  
**Target Workspace:** `d:\FPS\fps-shooting`

---

## 1. Intent & Why

In the current 3D Waiting Room (`#screenRoom`), three visual gaps undermine visual polish compared to the user's reference showcase:

1. **SWAT (`VANGUARD`) uniform looks flat & overly saturated ("màu quá đặc"):** `iff_system.js` currently recolors ~90% of `fsb_basecolor.png` with solid cobalt blue (`#1F4E7E`, `strength: 0.96`), turning helmet, plate carrier, shirt, trousers, and boots into one flat blue mass. The target look is a realistic dark tactical operator: matte charcoal armor/helmet/vest/pads/boots contrasted with multi-tone **Urban Digital Camo (grey/charcoal/slate)** trousers and sleeves.
2. **Waiting Room showcase pose, sharpness & UI polish:** Both `VANGUARD` and `VALKYRIE` currently stand in their hunched combat-aiming `idle` clip on a bulky dark-cyan cylinder podium under wide-angle (`52°`) flat daylight lighting, with boots overlapping the bottom-left character switcher dock. The target look is a crisp portrait-framed (`~38°` FOV) hero stance holding the **M416 diagonally across the chest (tactical low-ready)** on a sleek translucent **golden-amber dual hologram ring**, cleanly separated from the background, paired with refined team cards (mini-avatars, subtle top glow, crisp `+ TRỐNG` slots, glowing amber `BẮT ĐẦU` CTA).
3. **Hardcoded green-sweater FPP arms:** `fps_arms.glb` always renders a dark olive/green knit-like tactical sleeve regardless of whether the player chose `VANGUARD` (SWAT) or `VALKYRIE` (sleeveless female operator). First-person arms must automatically match the chosen character across Solo, Offline Bots, and LAN PvP.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **G1 — SWAT Tactical Uniform (`1A`, both Room & In-Match):** Generate a crisp `1024×1024` (`2A`) tactical albedo/roughness/normal set for SWAT separating matte charcoal armor (`#1C2128` helmet/balaclava/vest/pouches/kneepads/boots) from **Urban Digital Camo** trousers & sleeves while preserving original patches (`ŁOB`, flag). Remove heavy flat blue wash in `iff_system.js` (`0` recolor in Waiting Room showcase; subtle team tint + `TeamColor` patches + crisp Fresnel rim in-match).
- **G2 — Unified Low-Ready `showcase_idle` Clip (`2A`, SWAT & Female):** Bake an 11th NLA clip `showcase_idle` into both `model/dist/soldier.glb` and `model/dist/soldier_female.glb` via `scripts/blender/build_fsb_anims.py`: upright hero posture (~15° torso turn), gentle breathing cycle, both hands holding M416 diagonally across the chest (buttstock upper shoulder/chest, barrel angled downward-right ~32°). Used exclusively by `stepShowcaseAvatar()` in the waiting room; combat clips (`idle`, `run`, `crouch*`, `jump`, `prone*`) remain unchanged.
- **G3 — Crisp Hero Framing, Amber Hologram Ring & Zero-Recompile Showcase Lighting (`2A`):** Narrow Waiting Room camera FOV to portrait framing (`~38°`–`40°`) lifting the hero & ring cleanly above `.roomCharDock`; replace the solid cylinder/cyan ring with a flush translucent **dual concentric amber hologram ring**; add a `showcase` material variant sharing `SOLDIER_IFF_CACHE_KEY` (`soldier_iff_pbr_v1`, **0 extra WebGL programs, 0 dynamic lights, 0 shader recompile**) with studio key/rim contour lift & clean shadow depth, plus texture anisotropy (`maxAnisotropy` up to `16`) and sharpened `1024×1024` maps.
- **G4 — Waiting Room UI Polish (`#screenRoom`):** Refine CSS & DOM in `public/FPS.html` and `public/js/room.js` to match the user's demo image: atmospheric depth vignette around the left stage, blue/red subtle top-edge glow on team columns, `24×24px` character portrait mini-avatars (`avatar_swat.webp`, `avatar_female.webp`) in player rows alongside badges, refined dark-mesh `+ TRỐNG` slots, and high-contrast glowing amber `BẮT ĐẦU` button.
- **G5 — Character-Synced FPP Arms (`3A`, `0ms` Runtime Texture Swap):** Keep the single rigged 47-bone `fps_arms.glb` (preserving 100% of M416/Glock-17/AWM two-bone IK and 12 sockets):
  - Default (`swat` baked in `fps_arms.glb`): matte charcoal tactical sleeve with urban digital camo accents, dark charcoal wrist cuff, matte black/carbon tactical gloves, natural male skin.
  - Female (`female` texture pack generated deterministically by `model/characters/fps_arms.py` into `public/assets/fps_arms_female_{albedo,mr,normal}.png`): warm bare-skin forearm matching `female_basecolor.png` skin tone (matching VALKYRIE's sleeveless top), matte black tactical wrist wrap at the cuff zone, sleek dark fingerless tactical gloves, and matched warm-fair finger skin.
  - Runtime `assetLoader.applyFpsArmsCharacter(characterId)` swaps textures in-place (`0ms`, cached after first load) whenever the player selects a character or enters Solo / Bot / LAN match.

### Non-Goals
- No change to gameplay physics, hitboxes, movement speed, weapon damage, or LAN protocol (`MSG.*` unchanged).
- No `2048×2048` texture bloat (user chose `2A`: keep `1024×1024` on soldiers and `512×512` on FPP arms).
- No separate 3D mesh/skeleton for female FPP arms (user chose `3A`: single `fps_arms.glb` + runtime texture swap).
- No dynamic `PointLight`/`SpotLight` creation when opening `#screenRoom` (preserves zero-stutter shader budget).

### Anti-Goals (Failure Conditions)
- Any WebGL shader recompile or frame hitch when switching between Lobby, Waiting Room, and Match.
- Misaligned hands/gun on either `soldier.glb` (41 bones) or `soldier_female.glb` (65 bones) during 360° room rotation.
- Breaking in-match Friend/Foe (IFF) readability on Military or Harbor maps (enemies must remain clearly distinguishable via Fresnel rim + subtle slate/navy differentiation + HUD/markers).
- Breaking existing IK sockets or any Node/Python unit test suites.

---

## 3. Constraints

- **Engine:** Three.js r128, vanilla ES modules, zero npm runtime dependencies in `server/` or `public/`.
- **Offline / Static Build:** All new static assets (`public/assets/fps_arms_female_*.png`, `public/assets/avatar_{swat,female}.webp`) must match `server/index.js` allowlist (`PUBLIC_ASSET_RE = /^\/assets\/([a-z0-9_]+)\.(webp|png|jpg|jpeg)$/`) and be copied automatically by `scripts/build_static.mjs` into `dist-static/`.
- **Blender Pipeline:** Blender 5.3 installed at `C:\Program Files\Blender Foundation\Blender 5.3\blender.exe`; glTF export must remain uncompressed (no Draco) for Three.js r128 `GLTFLoader`.
- **Security (OWASP):** Zero `innerHTML` usage when rendering avatars or player rows in `room.js` (DOM `createElement` + allowlisted asset paths from `CHARACTER_META`).
- **Cache Busting:** Bump `?v=20261130` query param on `CHARACTER_META.{swat,female}.glbPath` and `fps_arms.glb` in `asset_loader.js` so browsers do not serve stale 24h-cached `.glb` assets.

---

## 4. Approaches Considered & Selected

| Area | Approaches Considered | Selected & Why |
|---|---|---|
| **SWAT Uniform Redesign** | **A (Selected):** 3D/UV-segmented texture repaint on `fsb_basecolor.png` & `fsb_mr.png` (matte charcoal armor + urban digital camo cloth, `1024×1024` sharp) + toned-down GLSL IFF tint (`1A` Room + In-Match).<br>**B (Rejected):** Shader-only recolor on khaki texture — cannot create digital camo pattern or cleanly separate vest from pants. | **1A + 2A (User confirmed):** Authentic tactical look without solid blue wash, zero memory bloat. |
| **Room Showcase Weapon Pose** | **A (Selected):** Bake 11th NLA clip `showcase_idle` in Blender (`build_fsb_anims.py`) for both `soldier.glb` and `soldier_female.glb`, played by `stepShowcaseAvatar()`.<br>**B (Rejected):** Runtime JS bone quaternion overrides — brittle across 41-bone FSB vs 65-bone Mixamo axes. | **2A (User confirmed):** Rock-solid grip alignment across both rigs and 360° rotation, ~40 KB overhead. |
| **FPP Arms Sync** | **A (Selected):** Single 47-bone `fps_arms.glb` (SWAT charcoal/camo sleeve baked default) + deterministic Python-generated female texture set (`fps_arms_female_{albedo,mr,normal}.png`) swapped in `0ms` via `assetLoader.applyFpsArmsCharacter()`.<br>**B (Rejected):** Duplicate `fps_arms_female.glb` with reshaped mesh — breaks/re-tunes 12 weapon IK sockets and adds ~1.5 MB. | **3A (User confirmed):** Preserves 100% weapon IK precision, instant switching, ~400 KB footprint. |
| **Showcase Sharpness & Lighting** | **A (Selected):** Portrait camera FOV (`~38°`), `showcase` material variant using existing `soldier_iff_pbr_v1` shader (directional view-space studio key/rim lift + crisp micro-contrast + `0` cloth recolor), flush amber hologram ring, CSS stage depth vignette.<br>**B (Rejected):** Adding dynamic SpotLight/PointLight + post-processing Depth-of-Field pass — causes WebGL shader recompilation and GPU overhead on weak machines. | **A (Builder call):** Delivers crisp hero-vs-background pop with 0 shader recompiles and full low-tier GPU compatibility. |

---

## 5. Detailed Design

### 5.1 SWAT Tactical Texture & IFF Shader (`1A + 2A`)
- **Offline Texture Generator (`scripts/blender/recolor_swat_tactical.py` or helper inside `scripts/blender/prep_fsb_for_rig.py`):**
  - Samples the 3D vertex positions (`Z` height, torso radial core, head/helmet, kneepads, boots, backpack/pouches) and UV islands of `model/assets/fsb_ready_for_rig.glb` to rasterize a crisp 3D-derived part mask (`armor_mask`, `camo_cloth_mask`, `preserve_patch_mask`) onto `1024×1024` UV space (preserving yellow `ŁOB`, flag, goggles, dark straps).
  - **Armor/Gear (`helmet`, `mask`, `plate carrier`, `chest rig/pouches`, `shoulder pads`, `belt/holster`, `kneepads`, `boots`, `gloves`):** Matte tactical charcoal (`#1C2128`–`#28303A`) preserving ambient creases & stitched detail; `fsb_mr.png` roughness calibrated to `0.52–0.64` on hard plates/helmet and `0.78–0.88` on matte fabric straps for subtle studio specular catchlights.
  - **Trousers & Sleeves (`camo_cloth_mask`):** High-contrast **Urban Digital Camo** (multi-scale pixel/block camo in `#1E232A`, `#343C46`, `#535E6B`, `#788390`) multiplied by original fold shading so folds and seams stay sharp; roughness `0.82–0.92`.
  - Applies mild luminance-only Unsharp Mask (`radius=1.0, percent=85`) to `fsb_basecolor.png` (and `female_basecolor.png` `percent=60` if needed) so `1024×1024` reads crisp up close without haloing.
  - Original khaki backup preserved or script runs cleanly from source `fsb_ready_for_rig.glb` so regeneration is repeatable and testable.
- **Shader & IFF Calibration (`public/js/iff_system.js`, `public/js/asset_loader.js`):**
  - Update `UNIFORM_IFF_PRESETS` for `1A` tactical SWAT:
    - `ally`: subtle cool-navy tactical tint (`#2B5B8C`, `strength: 0.24`, `lumaGain: 1.02`) — preserves charcoal armor & urban camo pattern while softly shifting allies cool-blue relative to enemies, paired with bright blue `TeamColor` armbands & friendly chevrons.
    - `enemy`: subtle cool gunmetal/crimson-neutral tint (`#47525E`, `strength: 0.14`, `lumaGain: 0.98`) + existing crisp Geometric-Normal Fresnel enemy rim (`red`/`yellow`/`purple`).
    - `showcase` (new mode/relation in `computeIffUniformValues`): `clothStrength: 0`, `intensity: 0` (no enemy red rim), studio `heroFillLift: 0.06` (deeper blacks, no milky wash), dedicated **studio rim/key boost** (`coolRimStrength: 0.34` warm-neutral studio edge highlight) and `fogAtten: 0.10` (nearly fog-free in room showcase so the hero is razor sharp against misty/soft background!).
  - Keep `uIffClothTint` mask working gracefully on neutral/grey camo cloth too (not restricted only to warm brown khaki) when `clothStrength > 0` in-match, while still excluding deep black armor (`iffDarkG`) and vivid patches (`ŁOB`/flag).
  - Add `bank.uniforms.showcase` and `bank.bodyMats.showcase` in `asset_loader.js` using the **same** `SOLDIER_IFF_CACHE_KEY` (`soldier_iff_pbr_v1`). `createShowcaseAvatar()` applies `bodyMats.showcase` to the preview rig.

### 5.2 Unified Low-Ready Showcase Pose (`showcase_idle`) for SWAT & VALKYRIE (`2A`)
- **Blender Build (`scripts/blender/build_fsb_anims.py`):**
  - Add `_build_showcase_idle_action(idle_act, armature, scene_fps)` called for BOTH `soldier.glb` and `soldier_female.glb` builds (added to `CYCLIC_CLIPS` so it loops smoothly).
  - Pose specification (armature-space solved via bone targets so it produces identical silhouette on both 41-bone SWAT and 65-bone Mixamo Female):
    - **Stance:** Upright, balanced heroic standing stance (`hips` upright & level, legs shoulder-width, feet planted flat on `Z=0`, pelvis/spine facing ~12° right toward the center roster panel, head looking straight toward camera).
    - **Arms & M416 low-ready grip (matching uploaded demo):**
      - Right hand positioned at right-front waist/lower-chest (`x ≈ +0.11m, y ≈ +0.26m` forward, `z ≈ 1.12m`), holding the M416 pistol grip.
      - Left hand positioned forward-left across chest (`x ≈ -0.14m, y ≈ +0.28m` forward, `z ≈ 1.02m` slightly lower than right hand OR upper-left `z ≈ 1.18m` -> wait: check the demo image carefully!).
      - *Exact demo orientation check:* In the uploaded demo image (`media_1796056778780_b90746ca.jpg`), the soldier's **buttstock is at his right shoulder/upper-right chest (viewer's left)**, the **barrel points downward toward his left side (viewer's right, ~28° downward)**, **right hand (viewer's left) grips the pistol grip/receiver**, and **left hand (viewer's right) grips the handguard/forend**! (Classic right-handed tactical low-ready carry!)
      - Since our soldier faces `-Z` in Three.js (`-Y` in Blender), right hand is at `-X` (viewer's left when facing camera) and left hand is at `+X` (viewer's right when facing camera). Placing right hand near upper-chest-right (`higher Z`) and left hand lower-forward-left (`lower Z`) naturally points the barrel **diagonally downward from viewer's left to viewer's right (~28–32°)** — matching the demo image 1:1 AND working automatically with `alignRigWeaponToHands()` (which aims the weapon from `rightHand/weaponMount` toward `leftHand`!).
    - **Breathing loop:** 72-frame (`2.4s` at 30 FPS) seamless sine chest/shoulder/head micro-breath (`±1.5°` Spine2 pitch + subtle wrist follow) so the showcase feels alive.
- **Runtime Playback (`public/js/remote_players.js`):**
  - `stepShowcaseAvatar(showcase, dt)` selects `rig.actions.showcase_idle` (with graceful fallback to `rig.actions.idle` for older rigs/mocks) and calls `alignRigWeaponToHands(showcase, rig, 0, false, "showcase_idle")` where `handWeight = 0.96` so the M416 locks strictly along the right-hand → left-hand diagonal low-ready axis!

### 5.3 Portrait Camera, Amber Hologram Ring & Stage Separation
- **Camera & Podium Math (`public/js/room_preview_math.js`):**
  - Shift FOV from `52°` → **`38°`** (portrait telephoto framing eliminates wide-angle limb distortion and noticeably sharpens on-screen pixel density of the hero!).
  - Recalibrate `forwardDist` (`~4.55 m`), `leftShift` (`~-1.45 m`), `camPos.y` (`~1.24 m`), `lookAt.y` (`~1.00 m`) so the character occupies ~68% vertical height on the left column with the amber ring sitting cleanly **above** `.roomCharDock` (zero overlap with the `[VANGUARD | VALKYRIE]` buttons) and head well clear of the top bar.
  - Adjust `heroYawBias` (~`0.12 rad`) so the operator faces confidently toward the viewer with subtle angle toward the team panel.
- **Amber Hologram Podium (`public/js/scene_manager.js`):**
  - Remove the chunky dark `CylinderGeometry(0.74, 0.86, 0.045)` and cyan outer ring (`0x38b6ff`).
  - Build a sleek flush ground hologram group (`y = 0.015..0.025`):
    - Subtle dark radial floor contact shadow disc (`alpha` falloff, `depthWrite: false`) so boots feel grounded on dirt/concrete.
    - **Outer glowing amber ring** (`0xf0b429`, crisp thin annulus `0.56..0.60`, additive blending) + **inner segmented amber ring** (`0xffcf6b`, thin annulus `0.38..0.41`, slow counter-rotation) + **subtle inner radial amber glow disc** (`opacity ~0.18`).
  - Set character `container.position.set(0, 0.012, 0)` directly on the ground plane inside the ring.
  - Ensure `applySoldierTextureAnisotropy()` runs with `Math.min(16, maxAniso)` in Room Preview and includes BOTH `swat` and `female` textures (currently line 548 of `asset_loader.js` only cleared on `swat` and capped `initialAniso` at `8` — raise cap to `16` and track both characters).

### 5.4 Waiting Room UI Polish (`public/FPS.html`, `public/js/room.js`, `public/js/character_catalog.js`)
- **Stage Backdrop Vignette (`#screenRoom`):**
  - Refine `#screenRoom` gradient overlay: gentle soft radial/horizontal dark vignette framing the left showcase stage and darkening the right side behind `.roomMainPanel`, creating natural foreground-vs-background depth without blurring the crisp 3D hero.
- **Mini-Avatars on Roster Rows:**
  - Generate two clean `96×96` WebP portraits (`public/assets/avatar_swat.webp`, `public/assets/avatar_female.webp`) from actual renders/crops of the redesigned SWAT & VALKYRIE characters and register `avatarPath` in `CHARACTER_META`.
  - In `room.js` (`makePlayerRow()`), append a crisp `22×22px` `<img class="rosterCharAvatar">` (created safely via `document.createElement("img")`, `alt`, `loading="lazy"`) inside `.rosterActions` right before the `Chủ phòng` / `Sẵn sàng` badge, matching the demo image.
- **Panel & Slot Styling (`FPS.html` CSS):**
  - Add subtle colored top-glow on `.teamBlueBox` (`box-shadow: inset 0 12px 24px -14px rgba(47,128,255,0.45)`) and `.teamRedBox` (`rgba(255,77,46,0.45)`).
  - Style `.rosterRow.isEmpty` with subtle dark tactical hatch/border matching demo's clean `+ TRỐNG` slots.
  - Upgrade `.roomPrimaryBtn` (`BẮT ĐẦU`) with rich glowing amber-orange tactical gradient + subtle top specular highlight edge matching the demo CTA.
  - Polish `.roomCharCallout` typography (`NHÂN VẬT ĐÃ CHỌN` / `VANGUARD` / `SWAT Nam • Kéo để xoay 360°`) and `.roomCharDock` alignment so it never crowds the amber ring.

### 5.5 Character-Synced FPP Arms (`3A` — SWAT vs VALKYRIE)
- **Python Build Pipeline (`model/characters/fps_arms.py`, `model/build.py`):**
  - Refactor `_stylize_fps_arms_textures(..., variant: str = "swat")` cleanly using the existing UV island masks (`m_sleeve`, `m_glove`, `m_skin`, `palmar_w`):
    - **`variant="swat"` (baked into `model/dist/fps_arms.glb` + `fps_arms.bundle.js`):**
      - `m_sleeve`: matte dark charcoal tactical ripstop (`#232830`) blended with subtle **Urban Digital Camo** patches (`#1B2027`, `#323A44`, `#4B5563`) matching SWAT's new sleeves; ribbed cuff in matte jet-charcoal (`#171B21`) with subtle dark-grey stitching.
      - `m_glove`: dark charcoal worn leather & matte carbon knuckles (kept dark & tactical, non-green).
      - `m_skin`: natural exposed thumb/finger tips with contact AO.
    - **`variant="female"` (exported as lightweight PNGs `public/assets/fps_arms_female_albedo.png`, `fps_arms_female_mr.png`, `fps_arms_female_normal.png` at `512×512`):**
      - `m_sleeve` (forearm): smooth bare female skin sampled from `female_basecolor.png` warm-fair tone (`~[198, 152, 128]` attenuated cleanly for PBR viewmodel lighting) with soft skin roughness (`0.54–0.64`), smooth low-frequency skin normal (no ripstop weave!), and a **matte black tactical wrist band / strap** at the cuff zone (`u >= 0.548`, `#1C2026`, roughness `0.78`) separating bare forearm cleanly from the glove!
      - `m_glove`: sleek matte black tactical fingerless gloves (`#1E2229`) with fine stitching and low-profile grip pads.
      - `m_skin`: matching warm-fair female finger/thumb skin tone so forearm and fingers match seamlessly!
  - Export helper `build_fps_arms_variant_textures(variant="female", texture_size=512)` in `model/characters/fps_arms.py` and invoke it during `model/build.py` (or a clean CLI flag) so regenerating assets stays 100% deterministic and unit-tested.
- **Client Runtime Sync (`public/js/asset_loader.js`, `public/js/game.js`, `public/FPS.html`):**
  - Store `armsMesh` and `swatArmsMaps = { map, roughnessMap, metalnessMap, normalMap }` when `mountFpsArmsGltf()` runs.
  - Add `assetLoader.applyFpsArmsCharacter(characterId)` (idempotent, `0ms` when cached):
    - For `"swat"`: immediately restores `swatArmsMaps` onto `armsMesh.material` (and sets `needsUpdate = true` only when maps actually change).
    - For `"female"`: lazily loads & caches `THREE.TextureLoader` textures from `/assets/fps_arms_female_{albedo,mr,normal}.png` (matching `flipY = false` and `encoding = sRGBEncoding` on `map`, linear on `mr`/`normal` — identical to `GLTFLoader` UV convention!), and applies them as soon as ready (with race-safe token check in case user toggles rapidly back to `"swat"`).
    - Preload female arm textures during `loadAllSharedModelsAsync()` (lightweight ~350 KB total) so switching to `VALKYRIE` or entering a match is literally **`0ms`** with zero pop-in!
  - Wire `game.setLocalCharacter(characterId)` in `public/js/game.js` and invoke it from:
    - `selectCharacter()` in `public/FPS.html`
    - `startSolo()`, `startBotMatch()`, and LAN match entry (`handleRoomStateView`) using the authoritative player's `characterId`.

---

## 6. Verification Plan (What Done Looks Like)

1. **Python Unit Tests (`model/tests/test_arms_model.py`, `model/tests/test_character_prep.py`):**
   - Verify `fps_arms.glb` (`swat` sleeve is neutral charcoal/urban camo, not green olive; gloves/skin/AO invariants preserved) AND test `build_fps_arms_variant_textures("female")` produces valid `512×512` RGB skin-forearm + black wrist-band + glove maps without NaN/invalid inputs.
   - Verify `soldier.glb` & `soldier_female.glb` both contain `showcase_idle` clip alongside all 10 combat clips, maintain triangle/height/material budgets, and pass `33+` Python tests.
2. **Node.js Unit & Integration Tests (`test_iff_system.mjs`, `test_room_3d_preview.mjs`, `test_room_ui_state.mjs`, `test_character_sync.mjs`, `test_soldier_anim.mjs` + new FPP arms sync test):**
   - Verify `computeIffUniformValues({ relation: "showcase" })` returns `clothStrength === 0`, `intensity === 0`, low `fogAtten`, and tuned studio rim; verify `1A` `ally`/`enemy` subtle tint values.
   - Verify `computeRoomPreviewPlacement()` uses portrait FOV (`~38°`) and keeps podium cleanly framed in front-left.
   - Verify `stepShowcaseAvatar()` prefers `showcase_idle` (and falls back cleanly to `idle`).
   - Verify `assetLoader.applyFpsArmsCharacter("female" | "swat")` switches textures cleanly, guards rapid toggle races, and degrades cleanly on invalid input.
   - Verify `room.js` renders mini-avatars safely without `innerHTML` and all existing `110+` Node + `6` LAN tests pass.
3. **Visual Hardware WebGL Verification (Playwright / Chrome screenshots):**
   - Capture Waiting Room screenshots for **VANGUARD (Military & Harbor)**, **VALKYRIE (Military)**, rotated 360° check, **In-Match FPP Viewmodel (SWAT arms vs VALKYRIE bare-forearm arms on M416/Glock-17)**, and **In-Match 3P SWAT Ally/Enemy IFF**; inspect every screenshot visually to verify sharpness, charcoal+camo look, diagonal M416 low-ready grip, amber ring above dock, and zero console/WebGL errors.
4. **Static Bundle & Security:**
   - Rebuild `dist-static/` via `node scripts/build_static.mjs --out dist-static` and run OWASP static scan (`0` hits).

---

## 7. Left to the Builder

- Exact UV/3D threshold constants for SWAT part segmentation (`helmet`/`vest`/`pants`) and fine-tuned `showcase_idle` bone Euler/quaternion angles (verified via rendered Blender/Playwright screenshots).
- Exact CSS spacing, shadow opacities, and gradient stops in `public/FPS.html` to closely match the uploaded demo image while keeping responsive mobile/narrow-screen behavior intact.
- Exact `heroFillLift` / `coolRimStrength` numeric tuning in `iff_system.js` calibrated on both Military daylight and Harbor rain night maps.
