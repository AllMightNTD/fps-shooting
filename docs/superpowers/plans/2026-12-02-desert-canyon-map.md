# Khu Sa Mạc (`desert`) Implementation Plan

> **For agentic workers:** Execute task-by-task using TDD (`write test -> verify fail -> implement -> verify pass`), never running bare `python3 -m model.build` (always `--desert-only` to protect Blender-baked `soldier.glb` and `soldier_female.glb`).

**Goal:** Build and fully integrate Map 4 **Khu Sa Mạc (`desert`)** — a 3-tier `84m × 76m` desert sandstone canyon compound with sunken quarry pit, Triplanar slope-blended terrain, modular Adobe village, 2-tier concrete bunker, steel catwalks & curved suspension bridge, dual South rock-arch tunnels, 2 watchtowers, synchronized Client/Server/Bot heightfield physics, 3D Waiting Room showcase, and real WebGL thumbnail.

**Architecture:** Python (`PIL`/`NumPy`) deterministically generates the `97×89` heightfield, declarative modular layout, synchronized colliders/spawns, `512×512` PBR surface PNGs, and `5` new desert `.glb` props (reusing `6` existing military `.glb` props). Browser Three.js r128 constructs the terrain mesh with injected Triplanar + Slope-Blended GLSL (`onBeforeCompile`), merged static structures, `InstancedMesh` props/AO, 1 directional shadow sun + desert sky dome + drifting dust `THREE.Points`, sharing pure heightfield & AABB/OBB/slab/ladder physics verbatim with Node.js Server and Offline Bot AI.

**Tech Stack:** Python 3.10+ (`numpy`, `PIL`), Node.js 22+ ESM (`node --test`), Three.js r128 (`GLTFLoader`, `MeshStandardMaterial`, `InstancedMesh`, `Points`, `PMREMGenerator`).

## Global Constraints

- Zero external npm/CDN dependencies; runs 100% offline over LAN.
- `Y >= 0` everywhere (`Pit/South Ravine = 0.0m`, `Ring Road/Adobe/Bunker/Catwalks = 4.2m`, `Adobe Roof = 7.4m`, `Bunker Upper = 7.6m`, `Watchtowers = 8.2m`, `bounds.maxY = 12.0`).
- Max **1 shadow-casting `DirectionalLight`** + `1 HemisphereLight` + pre-baked desert PMREM EnvMap; **0 SpotLight shadows** (ANGLE D3D11 shader compile budget); Baked Contact/Wall-Base AO instead of post-process SSAO.
- Always build desert assets via `python3 -B -m model.build --desert-only`; NEVER invoke bare `python3 -m model.build` that overwrites `model/dist/soldier.glb`.
- Never run forbidden commands (`git`, `rm -rf`, reading `.env`). Never use `innerHTML` for user-supplied strings.

---

## Task 1: Python Desert PBR Textures & Modular GLB Assets

**Files:**
- Create: `model/maps/desert_textures.py`
- Create: `model/maps/desert_assets.py`

**Interfaces:**
- Produces `DesertTextures` dataclass & `build_desert_textures(tex_size=256, seed=909, surface_size=512) -> DesertTextures` + `write_desert_surface_pngs(assets_dir, textures) -> list[Path]`.
- Produces `build_desert_jeep_nodes`, `build_desert_watchtower_nodes`, `build_desert_catwalk_stair_nodes`, `build_desert_suspension_bridge_nodes`, `build_desert_radar_nodes` returning `list[GLBNode]`.

- [ ] **Step 1:** Implement `model/maps/desert_textures.py` generating `6` seamless `512×512` PBR texture sets (`sand`, `rock`, `adobe`, `bunker`, `wood`, `steel` — each with `albedo`, `mr`, `normal` encoded at `compress_level=3`) plus `desert_grate` alpha/MR/normal for steel catwalk floor grating, reusing `_periodic_fbm`, `_height_to_normal_png`, `_make_mr_png`, `_encode_png` from `model/maps/textures.py`.
- [ ] **Step 2:** Implement `model/maps/desert_assets.py` building `5` compact non-Draco GLB assets (`map_desert_jeep`, `map_desert_watchtower`, `map_desert_catwalk_stair`, `map_desert_suspension_bridge`, `map_desert_radar`) using `model.core` primitives (`create_beveled_box`, `create_box`, `create_cylinder`, `create_tube_along_curve`, `bake_vertical_foot_ao`, `merge_meshes`).
- [ ] **Step 3:** Smoke-test texture & GLB builders via Python one-liner verifying non-empty bytes and valid GLB stats.

---

## Task 2: Python Desert Heightmap, Layout, Colliders & `--desert-only` CLI

**Files:**
- Create: `model/maps/desert_spec.py`
- Create: `model/tests/test_desert_model.py`
- Modify: `model/maps/__init__.py`
- Modify: `model/build.py`
- Generate: `shared/maps/desert_layout.json`, `shared/maps/desert_colliders.json`, `public/js/desert_map_data.js`, `model/dist/map_desert_*.{glb,bundle.js}`, `public/assets/desert_*.png`

**Interfaces:**
- Consumes: `DesertTextures`, `build_desert_*_nodes` from Task 1.
- Produces: `DESERT_BOUNDS`, `sample_desert_height(x, z)`, `build_desert_heightfield()`, `build_desert_layout()`, `build_desert_colliders()`, `export_desert_shared_json(shared_dir)`.
- CLI: `python3 -B -m model.build --desert-only` builds only desert JSON/JS, 5 desert `.glb`/`.bundle.js`, and desert surface PNGs.

- [ ] **Step 1:** Write `model/tests/test_desert_model.py` covering:
  - Heightfield dimensions (`97×89`), pit floor `≈ 0.0m`, ring road `≈ 4.2m`, SE ramp continuity (`0→4.2m`, max adjacent step `≤ 0.42m`), outer canyon cliffs `≥ 14.0m`, South ravine floor `≈ 0.0m`.
  - South rock-arch tunnels have clear headroom `≥ 3.0m` under `y = 4.2m` overpass slabs.
  - All staircases (`NW pit`, `SE pit`, `Bunker ext`, `Adobe ext`, `SW stone`) have step riser `≤ 0.44m`.
  - All `9` Team A, `9` Team B, and `12` FFA spawns sit cleanly inside bounds without colliding into solid boxes/OBBs at their respective spawn `y`.
  - All `5` desert GLBs pass `inspect_glb_stats` with valid mesh/triangle budgets and no Draco extension.
- [ ] **Step 2:** Run `python3 -B -m unittest model/tests/test_desert_model.py` and confirm it fails before implementation.
- [ ] **Step 3:** Implement `model/maps/desert_spec.py` with exact coordinates from Spec Section 2 & 3, and wire exports into `model/maps/__init__.py` and `--desert-only` (plus `--maps`/`--all`) in `model/build.py`.
- [ ] **Step 4:** Run `python3 -B -m model.build --desert-only` and `python3 -B -m unittest model/tests/test_desert_model.py` and confirm PASS + build time `< 4s`.

---

## Task 3: Synchronized Heightfield Physics, Server Arena & Bot AI

**Files:**
- Modify: `public/js/spawn_rules.js`
- Modify: `public/js/map_collision.js`
- Modify: `public/js/bot_ai.js`
- Modify: `server/protocol.js`
- Modify: `server/spawn.js`
- Modify: `server/Room.js`
- Modify: `server/RoomManager.js`
- Create: `server/tests/test_desert_map.mjs`

**Interfaces:**
- Consumes: `shared/maps/desert_colliders.json`, `public/js/desert_map_data.js` from Task 2.
- Produces:
  - `sampleHeightfield(heightfield, x, z) -> number` in `spawn_rules.js`
  - `raycastHeightfield(heightfield, ox, oy, oz, dx, dy, dz, maxDist) -> number | null` in `spawn_rules.js`
  - Updated `computePropSupportFloorY(x, z, curY, walkableSlabs, boxes, obbs, heightfield = null)` with relative prop height `(y1 - y0) <= MAX_WALKABLE_PROP_Y`
  - Updated `isPointClear(x, z, arenaOrBoxes, margin = 0.9, refY = null)`
  - Updated `clampAndResolvePlayerPos` supporting `bounds.maxY`, `arena.heightfield`, and smooth airborne fall from elevated tiers
  - Updated `createMapCollision({ ..., heightfield })` with slope-sticking (`prevY - floorY <= 0.46`)
  - `loadDesertArena()` in `server/spawn.js`, `{ id: "desert", name: "Khu Sa Mạc" }` in `MAP_LIST`, `DESERT_WAYPOINT_SEEDS` & bot gravity in `bot_ai.js`.

- [ ] **Step 1:** Write `server/tests/test_desert_map.mjs` testing:
  - `sampleHeightfield` bilinear accuracy (pit `0m`, ring road `4.2m`, SE ramp slope, cliff wall).
  - Underpass tunnel walk-under (`curY = 0` stays `0`, ceiling blocks jump at `3.2m`) vs walk-over (`curY = 4.2` walks on overpass slab at `4.2m`).
  - Relative prop height jumpability (`wood_crate`/`sandbag` on `y = 4.2m` ring road).
  - Auto step-up up Pit SE steel stairs (`0 → 4.2m`) and Bunker exterior concrete stairs (`4.2 → 7.6m`), plus ladder climb up Watchtower (`4.2 → 8.2m`).
  - Smooth downhill slope-sticking along SE sand ramp (`4.2 → 0m`) and freefall jump-off from catwalk (`4.2 → 0m`) without premature anti-cheat clamp.
  - `raycastHeightfield` blocking LoS through pit sandstone rim & canyon ridges.
  - All `desert` spawns (`A`, `B`, `FFA`) clear at their spawn elevation.
  - Offline Bot AI TDM & FFA simulation (`500` ticks) on `desert` with bots moving, climbing/descending elevation, shooting, and scoring cleanly without `NaN` or out-of-bounds traps.
  - `Room` / `RoomManager` creating and starting a `desert` match cleanly.
- [ ] **Step 2:** Run `node --test server/tests/test_desert_map.mjs` and confirm failure before implementation.
- [ ] **Step 3:** Implement edits across `spawn_rules.js`, `map_collision.js`, `bot_ai.js`, `server/protocol.js`, `server/spawn.js`, `server/Room.js`, `server/RoomManager.js`.
- [ ] **Step 4:** Run `node --test server/tests/test_desert_map.mjs` plus regression tests (`test_jump_physics.mjs`, `test_spawn_protection.mjs`, `test_server_hitreg_anticheat.mjs`, `test_biolab_map.mjs`, `test_military_map.mjs`) and confirm 100% PASS.

---

## Task 4: Three.js Desert Scene, Triplanar Terrain Shader & Instanced Details

**Files:**
- Create: `public/js/desert_details.js`
- Create: `public/js/desert_map.js`

**Interfaces:**
- Consumes: `DESERT_LAYOUT`, `DESERT_COLLIDERS` from `public/js/desert_map_data.js`; `public/assets/desert_*.png`; `model/dist/map_desert_*.glb` & reused military `.glb` assets; `createMapCollision` & `buildTriangleBVH` from `public/js/map_collision.js`; `QUALITY_PRESETS`, `updateTexturesAnisotropyInPlace` from `public/js/graphics_quality.js`; `yieldToUI` from `public/js/loading_manager.js`.
- Produces: `createDesertMapLoader({ renderer, THREE })` returning `{ buildDesertScene({ scene, envMapTargetList, initialPreset, onProgress, yieldFn, deferActivate }) }` with `{ group, collision, envMap, fogColor, fogDensity, extraTextures, applyQualityPreset, updateAtmosphere, updateShadowCenter }` + `sampleDesertSurface(x, y, z)`.

- [ ] **Step 1:** Implement `public/js/desert_details.js`:
  - Instanced wooden rim fence posts & rails, canyon boulders/scree rocks, dry desert scrub tufts, cliffside vista wooden outposts (non-playable background along high North cliffs), baked Contact/Wall-Base AO strips under adobe walls/bunker/containers/arches, and animated golden pit dust `THREE.Points` (zero-GC `updateDetails(t, preset)`).
- [ ] **Step 2:** Implement `public/js/desert_map.js`:
  - Terrain BufferGeometry from `DESERT_COLLIDERS.heightfield` + outer radial mesa canyon skirt (`r → 260m`) + baked `256×256` world road/pit/crevice mask.
  - Triplanar + Slope-Blended GLSL injected via `onBeforeCompile` (`customProgramCacheKey = () => "desert_terrain_triplanar_v1"`).
  - Merged static architectural meshes (Adobe village walls/arches/parapets/rooftop vigas/stone stairs, 2-tier Concrete Bunker walls/embrasures/stairs/terrace, Steel Catwalk girders/grates/columns/handrails, South Rock-Arch tunnels & Wooden Ravine Bridge, Pit supply shack & SW timber platform).
  - Parallel `Promise.all` GLB loader for 5 new desert `.glb`s + 6 reused military `.glb`s, placed via `InstancedMesh` / cloned groups with desert dust material weathering, plus Triangle-BVH registration on terrain & architecture.
  - Single shadow-casting Sun `DirectionalLight` + `HemisphereLight` + Desert PMREM EnvMap + Rayleigh Desert Sky Dome GLSL (`desert_sky_v1`) + `FogExp2(0xdca978)` + `applyQualityPreset` + `updateAtmosphere`.

---

## Task 5: Wire Scene Manager, Game Engine, IFF, Waiting Room 3D & Lobby UI

**Files:**
- Modify: `public/js/loading_manager.js`
- Modify: `public/js/iff_system.js`
- Modify: `public/js/room_preview_math.js`
- Modify: `public/js/room_utils.js`
- Modify: `public/js/scene_manager.js`
- Modify: `public/js/game.js`
- Modify: `public/js/lobby.js`
- Modify: `public/FPS.html`

- [ ] **Step 1:** Update `normalizeMapId` in `loading_manager.js`, add desert daylight calibration in `iff_system.js`, add `podiumY` support & `ROOM_PREVIEW_STAGE_PRESETS.desert` (`podiumY: 4.2`) in `room_preview_math.js`, and add `desert` entry in `ROOM_MAP_ASSETS` (`room_utils.js`).
- [ ] **Step 2:** Wire `desertLoader`, `desertData`, `desertBuildPromise`, lobby camera orbit specs, `activateCachedMap("desert")`, `ensureMapBuilt("desert")`, `warmupGpuForMap`, `roomShowcase` `podiumPos.y`, and quality preset dispatch in `scene_manager.js`.
- [ ] **Step 3:** Wire `createDesertMapLoader`, `DESERT_COLLIDERS`, `buildBotArenaForMap`, footstep surfaces (`metal`/`concrete`/`dirt`), Solo Drone heightfield spawn altitude, and `?map=desert` query param in `game.js`.
- [ ] **Step 4:** Add `Khu Sa Mạc` map cards, ready chips (`desertReadyChip`, `botDesertReadyChip`), and `<option value="desert">` entries in `public/FPS.html` and `public/js/lobby.js`.
- [ ] **Step 5:** Update unit tests (`test_loading_manager.mjs`, `test_room_3d_preview.mjs`, `test_iff_system.mjs`) if needed and run full Node test suite.

---

## Task 6: Full Regression Tests & Static Bundle Build

- [ ] **Step 1:** Run all Python unit tests (`python3 -B -m unittest discover -s model/tests -v`).
- [ ] **Step 2:** Run all Node unit tests (`node --test server/tests/test_*.mjs`) + LAN integration test (`node server/tests/test_lan_v2.js`).
- [ ] **Step 3:** Run `node scripts/build_static.mjs` and verify `dist-static/` includes all `desert` assets (`desert_*.json`, `desert_*.png`, `map_desert_*.glb`, `desert_map*.js`).

---

## Task 7: Live WebGL Visual Audit & Thumbnail Capture

- [ ] **Step 1:** Start `node server/index.js` daemon on port `8090`.
- [ ] **Step 2:** Run headless/live Chrome WebGL verification script (or Playwright/Chrome screenshot check) loading `http://localhost:8090/FPS.html?map=desert`:
  - Assert `0` console errors, `0` page errors, `0` failed network requests, `window.__desertMapLoaded === true`.
  - Capture high-resolution views:
    1. Overview vista matching concept art (for visual comparison + saving `public/assets/map_desert_thumb.webp` `480×270`)
    2. Canyon cliff Triplanar close-up
    3. Central pit + catwalks + suspension bridge view
    4. South rock-arch tunnel interior view
    5. 3D Waiting Room character showcase on `desert`
    6. Active Bot TDM match FPS view
  - Inspect all screenshots directly with `read_file` and fix any visual clipping, lighting, floating prop, or shader defect before completing!
- [ ] **Step 3:** Re-run `node scripts/build_static.mjs` so `dist-static/assets/map_desert_thumb.webp` is up to date.

---

## Task 8: Security Audit, Documentation & Context Update

- [ ] **Step 1:** Review diff for OWASP compliance (no `innerHTML`, strict mapId allowlist, server authoritative heightfield clamping, zero hardcoded secrets).
- [ ] **Step 2:** Update `agents/context.md` (keeping `< 150` lines) and `README.md` with Map 4 `Khu Sa Mạc` (`desert`) and `--desert-only` build instructions.

