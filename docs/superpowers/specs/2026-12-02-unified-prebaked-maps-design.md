# Unified Pre-Baked Map Models & Persistent Cache — Design Spec

**Date:** 2026-12-02  
**Status:** Approved via `/grill-me` interview (pending implementation plan confirmation)

## 1. Problem Statement & Goals

Currently, only the default map (`military` or `?map=`) builds during initial startup (`bootstrapInitialScene`). Switching to another map (`biolab`, `desert`, `harbor`) after startup triggers lazy on-demand loading (`sceneMgr.prepareMap`), which:
1. Issues 7–14 `.glb` prop fetches and up to 28 standalone `.png` fetches (`desert`), or runs heavy CPU canvas/noise generation (`harbor`, `military`).
2. Computes world masks, Horizon Cavity AO, heightfield/box meshes, and Triangle-BVH trees on the browser main thread.
3. Caches built maps only in volatile JS RAM (`scene_manager.js`), so refreshing the browser rebuilds everything from scratch.

**Goal:**
- Move all heavy procedural geometry, texture/mask baking, and BVH generation offline into one unified build pipeline (`model/build.py`) producing **one self-contained `.glb` model per map** (`map_military.glb`, `map_biolab.glb`, `map_desert.glb`, `map_harbor.glb`) plus a hashed `maps_manifest.json`.
- Add persistent browser caching (`IndexedDB` keyed by manifest content hash) + non-blocking background preloading after Lobby startup so switching maps (e.g., Practice → Khu Sa Mạc) renders immediately without build stutter, and subsequent sessions load straight from local cache.

## 2. Requirements, Inputs, Outputs & Constraints

### Inputs & Build Pipeline
- Single entry command: `python -m model.build --maps` (or `--map <id>` for targeted map rebuilds; `--all` includes weapons/characters + maps).
- Map definitions from `model/maps/` (`layout_spec.py`, `biolab_spec.py`, `desert_spec.py`, new `harbor_spec.py`).
- Shared weapon/character models (`m416`, `pistol`, `awm`, `fps_arms`, `soldier`, `soldier_female`) and thumbnails (`public/assets/map_*_thumb.webp`) remain untouched.

### Outputs
1. `model/dist/map_<id>.glb` for all 4 maps (`military`, `biolab`, `desert`, `harbor`):
   - **StaticRoot:** Merged static terrain, walls, structures, decals/signs, contact shadows with baked procedural textures embedded directly in the GLB binary chunk.
   - **PrototypesRoot:** Hidden single prototype meshes for instanced props, foliage, pebbles, and architectural repeats.
   - **Shader Carrier Materials:** Referenced PBR/mask textures (`uWorldMask`, `uBioMask`, `desertMask`, detail normals) embedded in the GLB so zero standalone map PNG fetches occur.
   - **Scene `extras.fpsMapMeta`:** Metadata JSON + BIN `bufferView` indices for `instancedGroups` (flattened matrices, colors, quality role flags) and pre-baked `bvhPrototypes` (nodes + triIndices + raw vertex buffers) + map lighting/fog/bounds settings.
2. `shared/maps/maps_manifest.json` & `public/js/maps_manifest.js`: Map catalog mapping `mapId -> { glb, colliders, hash, bytes }`.
3. `shared/maps/harbor_colliders.json` & `shared/maps/harbor_layout.json` matching `server/spawn.js` (`MAP_SEED = 11042026`).
4. Cleanup: Remove legacy fragmented map `.glb` / `map_*.bundle.js` files and standalone `public/assets/{biolab,desert}_*.png` surface files once unified GLBs are generated.

### Runtime Data Flow
1. **Startup (`bootstrapInitialScene`):** Builds/warms ONLY the default active map (`military` or `?map=`) + weapons/characters + audio using `UnifiedMapLoader` + `IndexedDB` cache (`fps-map-cache-v1`), then opens Lobby (`window.__fpsReady = true`).
2. **Background Idle Preload (`scene_manager.js`):** Immediately after startup finishes, queues remaining maps one by one, yielding via `yieldToUI()`:
   - Fetches (or hits `IndexedDB` in ~0ms on repeat visits) `map_<id>.glb` and builds the Three.js scene graph + collision + pre-baked BVH.
   - On `medium`/`high` hardware tiers (`detectedQualityTier !== "low"`), also runs chunked `warmupGpuForMap()` in the background so switching maps is a `0ms` visibility toggle.
   - On `low` hardware tier, caches `.glb` in `IndexedDB` and scene/BVH in RAM without pre-uploading 4× map VRAM concurrently.
3. **Map Switch / Start (`prepareMap` / `createMapSwitchGuard`):**
   - Cache hit (`isMapCached && warmed`) → `0ms` synchronous `activateCachedMap()`.
   - Background preload in-flight → awaits existing `inFlightBuilds` promise (no duplicate fetch/parse).
   - Cache miss → fetches via `IndexedDB` cache, parses single `.glb`, hydrates runtime hooks, warms GPU.

### Constraints & Edge Cases
- **Cloudflare Pages limit:** Every `map_<id>.glb` must stay strictly `< 25 MB` (target `≤ 8 MB` via shared textures, deduplicated `image_cache`, and prototype instancing).
- **Three.js r128 compatibility:** Standard glTF 2.0 binary (`image/png`, `bufferView`, `extras`), NO `EXT_mesh_gpu_instancing` dependency.
- **Shader invariance:** Preserve `castShadow = true` always-on + parked shadow frustums on Low + `setWarmupPassActive()` so `compileShader === 0` / `linkProgram === 0` holds across Low ↔ High quality toggles.
- **Cache invalidation & fallback:** Hash mismatch in `maps_manifest.json` invalidates only the changed map in `IndexedDB`; if `IndexedDB` is blocked/full (Incognito/quota exceeded), gracefully fall back to normal `fetch` without throwing.
- **Background preload safety:** Background warmup must never overwrite active Lobby/Match camera, `activeMapId`, or `S.fog`/`S.background` if user interacts mid-warmup.
- **Collision & Server parity:** `shared/maps/*_colliders.json` and pre-baked BVH match server `Match.js` / `spawn.js` 1:1.

## 3. Architecture Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| `.glb` file size bloat if repeating props or huge PNGs are duplicated | Keep props as 1 prototype mesh + flat float `matrices`/`colors` in `fpsMapMeta`; reuse `image_cache` deduplication in `export_glb`; keep baked masks at `256–512px`. |
| Background GPU warmup causes visual flicker or steals active scene state while user orbits Lobby or starts match | Snapshot & restore camera/lights/visibility/fog cleanly in `warmupGpuForMap`, abort/defer background warmup immediately whenever `mapGuard.isBusy()` or `engineMode !== "idle"`. |
| Corrupted or quota-limited `IndexedDB` breaks loading | Wrap every IDB read/write in `try/catch` + glTF magic (`0x46546C67`) validation before `GLTFLoader.parse`; delete corrupt entry and re-fetch automatically. |
| Three.js `gl` shader recompile during runtime quality changes | Keep `setWarmupPassActive()` exposing all quality-gated meshes and active shadow frustums during warmup pass exactly as existing maps do. |
