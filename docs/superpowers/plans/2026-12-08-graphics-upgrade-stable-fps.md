# Graphics Upgrade (Characters & Maps) with Stable FPS & Fast Load Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Nâng cấp rõ rệt chất lượng hình ảnh nhân vật (SWAT Nam, Nữ Đặc Nhiệm, Tay FPP) và 4 bản đồ (Military, Harbor, Biolab, Desert) bằng ánh sáng PBR, rim-light, contact shadow, micro-detail normal/roughness procedural và tối ưu draw-call/CPU, đồng thời giữ >= 60 FPS ổn định ở mức Vừa (`medium`) và dung lượng tải tăng <= +20%.

**Architecture:** Ưu tiên các kỹ thuật **0-KB / chi phí GPU cực thấp** (procedural tileable micro-detail normal `128×128` sinh 1 lần trên RAM, shader `onBeforeCompile` rim-light tách nền nhân vật, radial contact shadow không tốn shadow-map pass, `matrixAutoUpdate = false` cho static map meshes) kết hợp **Adaptive FPS Guard** tự điều chỉnh `pixelRatioScale` / `vfxScale` / `shadowUpdateInterval` khi frame time vượt `18ms`.

**Tech Stack:** Three.js `0.174.0` (`esbuild` bundle), GLTF/WebP (`public/dist/model/*.glb`), IndexedDB map cache (`map_cache.js`), Node `node:test`, Python Playwright (`verify_graphics_benchmark_e2e.py`).

## Global Constraints

- Mức `medium` (Laptop/iGPU) giữ mục tiêu >= 60 FPS (`frameMs <= 16.6ms`); bộ ổn định FPS kích hoạt hạ bậc nhẹ nếu rolling EMA > `18.0ms`.
- Tổng dung lượng `public/dist/model/*.glb` không vượt quá **+20%** so với mốc hiện tại (~`23 MB`).
- Không phá vỡ `iff_system.js` shader trên nhân vật hoặc collision BVH/GLB của 4 map.
- Mọi thay đổi shader/vật liệu phải chạy sạch trên cả `high`, `medium`, `low` (tắt bớt hiệu ứng nặng ở `low`) và qua E2E Chrome với 0 lỗi WebGL/console.

---

### Task 1: Adaptive FPS Guard & Performance Telemetry (`graphics_quality.js`, `game.js`)

**Files:**
- Modify: `public/js/graphics_quality.js:180-306`
- Modify: `public/js/game.js` (renderer loop & `window.__fpsPerfStats`)
- Test: `server/tests/test_graphics_adaptive.mjs`

**Interfaces:**
- Produces in `public/js/graphics_quality.js`:
  - `createAdaptiveFpsGuard({ basePreset, minScale = 0.72, highWaterMs = 18.0, lowWaterMs = 13.5 })` returning `{ update(dtMs), getState(), reset(preset) }`.
  - `getState()` returns `{ scaleLevel, pixelRatioMultiplier, vfxMultiplier, shadowIntervalBoost, emaFrameMs }`.

- [ ] **Step 1: Write the failing test (`server/tests/test_graphics_adaptive.mjs`)**

```js
import test from "node:test";
import assert from "node:assert/strict";
import { createAdaptiveFpsGuard, QUALITY_PRESETS } from "../../public/js/graphics_quality.js";

test("AdaptiveFpsGuard steps down on sustained >18ms frames and recovers on <13.5ms", () => {
  const guard = createAdaptiveFpsGuard({ basePreset: QUALITY_PRESETS.medium });
  assert.equal(guard.getState().scaleLevel, 0);
  assert.equal(guard.getState().pixelRatioMultiplier, 1.0);

  for (let i = 0; i < 60; i++) guard.update(22.0);
  const down = guard.getState();
  assert.ok(down.scaleLevel >= 1);
  assert.ok(down.pixelRatioMultiplier < 1.0);
  assert.ok(down.shadowIntervalBoost >= 2);

  for (let i = 0; i < 160; i++) guard.update(10.0);
  const up = guard.getState();
  assert.equal(up.scaleLevel, 0);
  assert.equal(up.pixelRatioMultiplier, 1.0);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/tests/test_graphics_adaptive.mjs`
Expected: FAIL (`createAdaptiveFpsGuard` is not exported).

- [ ] **Step 3: Implement `createAdaptiveFpsGuard` in `public/js/graphics_quality.js` and wire into `public/js/game.js`**

- In `graphics_quality.js`: implement 3-step adaptive ladder (`[1.0, 0.88, 0.78]` pixelRatio multiplier, `[1.0, 0.8, 0.6]` vfx multiplier, `[0, 2, 4]` shadow interval boost) with EMA smoothing (`alpha = 0.08`) and hysteresis (`45` bad frames to step down, `120` good frames to step up).
- In `game.js`: call `fpsGuard.update(rawDtMs)` each rendered frame, apply effective pixel ratio only when `scaleLevel` changes (no per-frame resize churn), and expose `window.__fpsPerfStats = { avgFps, emaFrameMs, drawCalls, triangles, scaleLevel }` via `R.info.render`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/tests/test_graphics_adaptive.mjs`
Expected: PASS

---

### Task 2: Character PBR Contrast, Tactical Rim-Light & Contact Shadow (`asset_loader.js`, `character_visuals.js`, `game.js`)

**Files:**
- Create: `public/js/character_visuals.js`
- Modify: `public/js/asset_loader.js:388-445`
- Modify: `public/js/game.js` (contact shadow attachment for TPP player, remote players, and bots)
- Test: `server/tests/test_character_visuals.mjs`

**Interfaces:**
- Produces in `public/js/character_visuals.js`:
  - `applyCharacterPbrPolish(mat, { role, qualityId })` (tunes `sheen`, `clearcoat`, `normalScale`, `envMapIntensity`, and injects subtle Fresnel tactical rim-light via `onBeforeCompile` without breaking `iff_system.js`).
  - `createContactShadowTexture(THREE)` & `createContactShadowMesh(THREE, texture)` returning a `Mesh` (`depthWrite: false`, `receiveShadow: false`, `castShadow: false`).

- [ ] **Step 1: Write the failing test (`server/tests/test_character_visuals.mjs`)**

```js
import test from "node:test";
import assert from "node:assert/strict";
import { classifyCharacterMaterialRole, injectCharacterRimShader } from "../../public/js/character_visuals.js";

test("classifyCharacterMaterialRole & injectCharacterRimShader preserve existing hooks", () => {
  assert.equal(classifyCharacterMaterialRole("Soldier_Skin", "Head"), "skin");
  assert.equal(classifyCharacterMaterialRole("Soldier_Armor", "Vest"), "armor");
  assert.equal(classifyCharacterMaterialRole("Arms_TacticalGlove", "ArmMesh"), "glove");

  const shader = {
    fragmentShader: "#include <dithering_fragment>\n",
    uniforms: {},
  };
  injectCharacterRimShader(shader, { rimStrength: 0.28, rimColor: [0.55, 0.78, 1.0] });
  assert.ok(shader.uniforms.uCharRimStrength);
  assert.ok(shader.fragmentShader.includes("uCharRimStrength"));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/tests/test_character_visuals.mjs`
Expected: FAIL (`character_visuals.js` does not exist).

- [ ] **Step 3: Create `public/js/character_visuals.js` and integrate into `asset_loader.js` & `game.js`**

- Classify material roles (`skin`, `glove`, `armor`, `cloth`, `metal`, `visor`) cleanly.
- Inject Fresnel rim-light right before `#include <dithering_fragment>` using `vViewPosition` & `normal` (already available in Three.js `MeshPhysicalMaterial` fragment shader!) so characters pop crisply against dark corners in Biolab/Harbor with zero extra draw calls.
- Add radial soft-alpha contact shadow disc (`0.95m` diameter, `opacity: 0.42`) positioned at character feet (`y = groundY + 0.025`) in `game.js` for TPP local player, remote players, and bots.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/tests/test_character_visuals.mjs`
Expected: PASS

---

### Task 3: Map Procedural Micro-Detail Normal, Lighting Polish & Draw-Call Hygiene (`map_detail_textures.js`, `map_runtime_hooks.js`)

**Files:**
- Create: `public/js/map_detail_textures.js`
- Modify: `public/js/map_runtime_hooks.js` (per-map lighting polish, micro-detail normal/roughness injection, `matrixAutoUpdate = false` on static meshes)
- Test: `server/tests/test_map_detail_textures.mjs`

**Interfaces:**
- Produces in `public/js/map_detail_textures.js`:
  - `getSharedMicroDetailNormalTexture(THREE)` (cached `128×128` tileable tangent-space normal `CanvasTexture`, `RepeatWrapping`, `NoColorSpace`).
  - `injectMapMicroDetailShader(shader, detailTex, { scale = 18.0, strength = 0.22 })` (world-space/UV micro-normal + roughness breakup right before `#include <normal_fragment_maps>` and `#include <roughnessmap_fragment>`).

- [ ] **Step 1: Write the failing test (`server/tests/test_map_detail_textures.mjs`)**

```js
import test from "node:test";
import assert from "node:assert/strict";
import { injectMapMicroDetailShader } from "../../public/js/map_detail_textures.js";

test("injectMapMicroDetailShader patches standard material shader cleanly", () => {
  const shader = {
    vertexShader: "varying vec3 vViewPosition;\n#include <worldpos_vertex>\n",
    fragmentShader: "#include <roughnessmap_fragment>\n#include <normal_fragment_maps>\n",
    uniforms: {},
  };
  injectMapMicroDetailShader(shader, { isTexture: true }, { scale: 18.0, strength: 0.24 });
  assert.ok(shader.uniforms.uMicroDetailTex);
  assert.ok(shader.fragmentShader.includes("uMicroDetailStrength"));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/tests/test_map_detail_textures.mjs`
Expected: FAIL (`map_detail_textures.js` does not exist).

- [ ] **Step 3: Implement `map_detail_textures.js` and integrate into `map_runtime_hooks.js`**

- Generate deterministic `128×128` tileable normal map via lightweight value noise + Sobel gradient (0 network bytes, < 3ms startup).
- Apply micro-detail shader on floor/wall/terrain materials for `medium` and `high` presets (`low` skips it for maximum speed).
- Tune Harbor water/puddle roughness & envMapIntensity (`1.35`), Biolab metallic sheen, Desert sun-angle/hemisphere warmth, Military shadow bias (`-0.00045`), and freeze static map mesh transforms (`obj.matrixAutoUpdate = false; obj.updateMatrix()`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/tests/test_map_detail_textures.mjs`
Expected: PASS

---

### Task 4: Asset Size Budget Check & Client/Static Bundle Rebuild (`scripts/build_client.mjs`, `scripts/build_static.mjs`)

**Files:**
- Test: `server/tests/test_asset_budget.mjs`
- Run: `node scripts/build_client.mjs --skip-glb` & `node scripts/build_static.mjs`

- [ ] **Step 1: Write asset size budget test (`server/tests/test_asset_budget.mjs`)**

Verify total size of `public/dist/model/*.glb` <= `27.6 MB` (`+20%` cap over `23 MB` baseline) and each map GLB <= `6.6 MB`.

- [ ] **Step 2: Rebuild bundles & run all Node unit tests**

Run:
- `node scripts/build_client.mjs --skip-glb`
- `node scripts/build_static.mjs`
- `node --test server/tests/test_graphics_adaptive.mjs server/tests/test_character_visuals.mjs server/tests/test_map_detail_textures.mjs server/tests/test_asset_budget.mjs`
Expected: All pass.

---

### Task 5: Chrome E2E Graphics & FPS Benchmark across All 4 Maps (`verify_graphics_benchmark_e2e.py`)

**Files:**
- Create: `server/tests/verify_graphics_benchmark_e2e.py`
- Modify: `agents/context.md`

- [ ] **Step 1: Write `server/tests/verify_graphics_benchmark_e2e.py`**

Launch `node server/index.js --port <free>`, open Chrome via Playwright across `military`, `harbor`, `biolab`, `desert` in Bot/Solo mode, verify:
- Zero `pageerror` / `console.error` / WebGL shader compile errors.
- Map load time & `window.__fpsPerfStats` (`drawCalls`, `triangles`, `emaFrameMs`) logged cleanly.
- Contact shadow mesh and character/map materials render without errors.

- [ ] **Step 2: Run E2E benchmark**

Run: `python3 -u server/tests/verify_graphics_benchmark_e2e.py`
Expected: `verify_graphics_benchmark_e2e PASSED` with telemetry table printed.

- [ ] **Step 3: Update `agents/context.md` & verify existing E2E suite**

Run existing key tests (`test_tpp_camera.mjs`, `test_kill_medals.mjs`) and update `agents/context.md`.

