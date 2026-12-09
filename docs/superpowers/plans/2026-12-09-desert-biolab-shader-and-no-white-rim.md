# Desert & Biolab Shader Lighting Upgrade + Remove Character White Rim Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Loại bỏ hoàn toàn viền trắng chói trên nhân vật và nâng cấp ánh sáng/shader cho 2 map **Khu Sa Mạc (`desert`)** (nắng gắt ban ngày rực rỡ, cát vàng ấm, tầm nhìn rõ) và **Phòng Thí Nghiệm (`biolab`)** (sáng sạch kiểu Lab hiện đại, hành lang rõ nét không bệt tối), giữ nguyên `toneMappingExposure = 1.08` chung và FPS ổn định.

**Architecture:**
1. Gỡ bỏ lớp Fresnel rim trắng-xanh (`injectCharacterRimShader`) khỏi `applyCharacterPbrPolish` trong `character_visuals.js`, giữ nguyên PBR material polish + Contact Shadow, và giảm nhẹ `coolRimStrength` / `heroFillLift` trong `iff_system.js` để không cộng sáng trắng ở viền nhân vật nhưng vẫn giữ rõ viền IFF địch (Đỏ/Vàng/Tím).
2. Hiệu chỉnh physical lighting units (Three.js r174) và shader bề mặt trong `map_runtime_hooks.js` cho `hydrateDesertHooks` (thêm `AmbientLight` cát ấm, nâng `HemisphereLight` & `DirectionalLight`, giảm nhẹ `wAo` tường và fog) và `hydrateBiolabHooks` (nâng `AmbientLight`, `HemisphereLight` ground bounce, `PointLight` hành lang, giảm độ tối hóa sàn ướt `bWet`).
3. Kiểm chứng bằng Node unit tests + Chrome E2E đo pixel luminance trung bình & xác nhận không có lỗi WebGL/console.

**Tech Stack:** Three.js `0.174.0` (`esbuild`), GLSL `onBeforeCompile`, Node `node:test`, Python Playwright.

## Global Constraints

- Giữ nguyên `R.toneMappingExposure = 1.08` trong `game.js` để không làm cháy sáng Military hoặc Harbor.
- Không phá vỡ `iff_system.js` SOLDIER_IFF_CACHE_KEY (giữ nguyên 1 WebGL program chung cho soldier).
- Tổng thời gian load & FPS ở mức `medium` không suy giảm; 0 lỗi console/WebGL trên cả 4 map.

---

### Task 1: Loại bỏ viền trắng chói trên nhân vật (`character_visuals.js`, `iff_system.js`)

**Files:**
- Modify: `public/js/character_visuals.js:85-102`
- Modify: `public/js/iff_system.js:202-220`
- Test: `server/tests/test_character_visuals.mjs`

**Interfaces:**
- `applyCharacterPbrPolish(mat, opts)` tiếp tục tinh chỉnh `roughness`, `sheen`, `clearcoat`, `normalScale`, `envMapIntensity`, nhưng **không** tiêm `injectCharacterRimShader` lên `mat.onBeforeCompile`.
- `resolveSoldierIffShaderValues(...)` trong `iff_system.js` giảm `coolRimStrength` xuống `0.06` (địch có IFF) / `0.08` (đồng đội) / `0.14` (showcase), tránh tạo viền trắng chói ở góc grazing.

- [ ] **Step 1: Update unit test `server/tests/test_character_visuals.mjs`**

Kiểm tra `applyCharacterPbrPolish(mockMat, { matName: "Soldier_Armor", isSkinned: true })` **không** gắn `onBeforeCompile` rim-light trắng lên material.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/tests/test_character_visuals.mjs`
Expected: FAIL vì `applyCharacterPbrPolish` đang gắn `mat.onBeforeCompile`.

- [ ] **Step 3: Remove rim-light injection in `character_visuals.js` and soften `coolRimStrength` in `iff_system.js`**

- Trong `public/js/character_visuals.js`: xóa block `if (isSkinned && !mat.userData?.__charRimPatched)` gọi `injectCharacterRimShader`.
- Trong `public/js/iff_system.js` (lines 206-218): giảm `coolRimStrength` (`isShowcase ? 0.14 : isAlly ? (isDarkMap ? 0.09 : 0.06) : intensity > 0 ? (isDarkMap ? 0.06 : 0.04) : (isDarkMap ? 0.08 : 0.06)`), và giữ nguyên `uIffColor` cho viền địch.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test server/tests/test_character_visuals.mjs server/tests/test_iff_system.mjs` (hoặc các test IFF liên quan).
Expected: PASS.

---

### Task 2: Nâng cấp ánh sáng & shader Khu Sa Mạc (`desert`) theo tông nắng gắt ban ngày (`map_runtime_hooks.js`)

**Files:**
- Modify: `public/js/map_runtime_hooks.js:1460-1695` (`injectDesertWallWeathering`, `hydrateDesertHooks`)
- Test: `server/tests/test_map_lighting_calibration.mjs`

- [ ] **Step 1: Write unit test checking Desert lighting & fog calibration constants/behavior**

Verify `hydrateMapRuntimeHooks({ mapId: "desert", ... })` creates `AmbientLight` + scaled `HemisphereLight` (`>= 1.5`) + scaled `DirectionalLight` (`>= 3.6`) with warm sunlight color.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/tests/test_map_lighting_calibration.mjs`
Expected: FAIL (`Desert` hiện thiếu `AmbientLight` và `hemi.intensity` chỉ ~`0.66`).

- [ ] **Step 3: Calibrate Desert lights, wall AO, and fog in `public/js/map_runtime_hooks.js`**

- Trong `hydrateDesertHooks`:
  - Thêm `AmbientLight(0xffe7c8, 0.85)` để lấp vùng bóng cát vàng ấm tự nhiên.
  - Nâng `HemisphereLight` sky `0x9bc8f0`, ground `0xc98852`, intensity `(hemiCfg.intensity ?? 0.78) * 2.15`.
  - Nâng `sunLight` `createDirectionalSun` intensity `(dirCfg.intensity ?? 1.05) * 3.1` (giữ hướng nắng cao rực rỡ, bóng sắc nét không bệt).
  - Giảm nhẹ `fogByQ`: `{ low: 0.0064, medium: 0.0056, high: 0.0048 }` để tầm nhìn xa rõ ràng hơn.
- Trong `injectDesertWallWeathering`:
  - Giảm độ tối hóa chân tường `wAo` từ `0.40 + 0.14 * wStreak` xuống `0.22 + 0.08 * wStreak` và `wMacro` nâng nền từ `0.90` lên `0.95` để tường adobe/bê tông không bị vệt đen.

- [ ] **Step 4: Run test to verify pass**

Run: `node --test server/tests/test_map_lighting_calibration.mjs`
Expected: PASS.

---

### Task 3: Nâng cấp ánh sáng & shader Phòng Thí Nghiệm (`biolab`) sáng sạch hiện đại (`map_runtime_hooks.js`)

**Files:**
- Modify: `public/js/map_runtime_hooks.js:1275-1325` (`hydrateBiolabHooks`)
- Test: `server/tests/test_map_lighting_calibration.mjs`

- [ ] **Step 1: Add Biolab lighting assertion to `server/tests/test_map_lighting_calibration.mjs`**

Verify `hydrateMapRuntimeHooks({ mapId: "biolab", ... })` produces `AmbientLight` intensity `>= 0.95` and `HemisphereLight` intensity `>= 2.0`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/tests/test_map_lighting_calibration.mjs`
Expected: FAIL (`Biolab` `AmbientLight` hiện `0.62`, `hemi` `~1.71`).

- [ ] **Step 3: Calibrate Biolab lights & wet-floor shader in `public/js/map_runtime_hooks.js`**

- Trong `hydrateBiolabHooks`:
  - Nâng `AmbientLight(0xc2e3f5, 1.05)` giúp các hành lang và góc khuất trần kín sáng sạch, rõ địch.
  - Nâng `HemisphereLight(hemiCfg.sky ?? 0x90cbe8, 0x4d6b7e, (hemiCfg.intensity ?? 0.85) * 2.65)`.
  - Nâng `dirLight` intensity `(dirCfg.intensity ?? 0.96) * 3.15`.
  - Nâng `PointLight` hành lang `(pt.intensity ?? 2.0) * 8.5`, distance `(pt.distance ?? 18) * 1.45`.
  - Giảm độ tối hóa sàn ướt `floorMat`: `diffuseColor.rgb *= (1.0 - bScuff * 0.14)` và `diffuseColor.rgb *= mix(1.0, 0.88, bWet)` (thay vì `0.76`) để giữ phản xạ sàn ướt mà không bị bệt đen.

- [ ] **Step 4: Run test to verify pass**

Run: `node --test server/tests/test_map_lighting_calibration.mjs`
Expected: PASS.

---

### Task 4: Rebuild Bundle + Chrome E2E Benchmark & Luma Verification (`verify_graphics_benchmark_e2e.py`)

**Files:**
- Modify: `server/tests/verify_graphics_benchmark_e2e.py` (kiểm tra thêm luma trung bình của `desert` & `biolab` không bị quá tối, `0` lỗi WebGL/console)
- Modify: `agents/context.md`

- [ ] **Step 1: Rebuild client & static bundles**

Run: `node scripts/build_client.mjs --skip-glb && node scripts/build_static.mjs`

- [ ] **Step 2: Run Node unit tests + Chrome E2E benchmark**

Run:
- `node --test server/tests/test_character_visuals.mjs server/tests/test_map_lighting_calibration.mjs server/tests/test_graphics_adaptive.mjs server/tests/test_map_detail_textures.mjs`
- `python3 -u server/tests/verify_graphics_benchmark_e2e.py`
Expected: Tất cả PASS, `0` lỗi WebGL/console, độ sáng trung bình `desert` & `biolab` đạt chuẩn sáng rõ.

- [ ] **Step 3: Update `agents/context.md` & restart live server (`0.0.0.0:3001`)**

