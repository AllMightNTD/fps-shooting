# Context của Dự án

> File này được AI Agent đọc đầu tiên và cập nhật sau mỗi context. Không chứa bí mật. Theo GEMINI.md, gọn dưới ~150 dòng (các entry cũ được tổng hợp ngắn gọn giữ nguyên quyết định & lý do).

## 1. Trạng thái hiện tại

_(ghi đè mỗi lần cập nhật)_

- **Cập nhật lần cuối:** 2026-12-03 — Hoàn tất toàn bộ pipeline **Unified Pre-Baked Map Models, Persistent IndexedDB Cache & Background Idle Preload** (Task 9):
  1. **Tích hợp `UnifiedMapLoader` + `map_cache.js` + `startBackgroundMapPreload` (`scene_manager.js`, `game.js`, `loading_manager.js`, `map_runtime_hooks.js`, `unified_map_loader.js`, `lobby.js`, `FPS.html`):** Nạp cả 4 map (`military`, `biolab`, `desert`, `harbor`) từ 4 `.glb` đóng gói sẵn + `maps_manifest.json`, giữ ánh sáng/sấm sét Harbor qua `harborData.lights`, đồng bộ `bounds` Harbor `±48` với `RoomManager.js`, cache `PMREMGenerator` tránh biên dịch lại shader khi chuyển chất lượng hoặc preload nền, và nối `createMapSwitchGuard` hợp nhất promise in-flight (`background: true`), tôn trọng ngân sách VRAM `low` tier (chỉ cache IDB+RAM+BVH, chỉ warm GPU ở `medium`/`high`).
  2. **Dọn mã thừa & cập nhật test (`harbor_map.js`, `map_loader.js`, `biolab_map.js`, `desert_map.js` đã xóa; thêm `test_background_preload.mjs`, cập nhật `test_{military,biolab,desert}_map.mjs` & `test_render_optimization.mjs`):** Đạt `63/63` Python + `150/150` Node `.mjs` + `6/6` `test_lan_v2.js` + `dist-static/` (`96 files`, `46.58 MB`, mọi file `< 25 MB`) + Playwright E2E `military`/`biolab`/`desert` (`0` recompile, `0` lỗi, switch Desert sau preload nền `elapsedMs: 0`, reload `cacheSource: "idb"` với `0` fetch GLB).
- **Dự án / Giai đoạn:** FPS Web Game — Hoàn tất kiến trúc Unified Pre-Baked Map GLBs, IndexedDB Cache & Background Preload.
- **Nhánh Git đang làm:** `main`
- **Đang làm dở:** Không có.
- **Blocker:** Không có.

## 2. Quyết định đã chốt

- [2026-12-03] **Unified Pre-Baked Map GLBs + IndexedDB Cache + Tier-Aware Background Preload ([2026-12-02-unified-prebaked-maps-design.md](file:///d:/FPS/fps-shooting/docs/superpowers/specs/2026-12-02-unified-prebaked-maps-design.md)):** Đóng gói offline toàn bộ kiến trúc/terrain/textures/BVH của 4 map vào 4 file `model/dist/map_<id>.glb` (`< 9 MB/map`) + `maps_manifest.json` hash SHA-256; trình duyệt cache `.glb` trong `IndexedDB` (`fps-map-cache-v1`), `startBackgroundMapPreload()` chạy nền sau `window.__fpsReady = true`, bỏ qua GPU warmup + PMREM ở tier `low` để tránh quá tải VRAM và giữ `0ms` chuyển map ở `medium`/`high`.
- [2026-12-02] **Va chạm Phương án 1 + Đồ họa Baked Contact AO / Dual-Scale / Fog `0.0074` (thay vì Rapier WASM & GTAO/SSAO):** Giữ solver JS thuần 0-dependency dùng chung `resolveHorizontalCollision` giữa Client 60Hz, Server `Match.js` và Bot AI để đồng bộ prediction, trượt mượt dọc vách dốc `> 52°`, tăng Step-Up `0.50m`, shared Ledge-Assist `≤ 1.22m` và test hồi quy collider 1-1; không bật hậu kỳ GTAO/SSAO để giữ nguyên MSAA phần cứng trên lan can catwalk/rào gỗ mỏng.
- [2026-12-02] **AWM Scoped Pre-Shot Accuracy & Angular Spread (`combat.js`, `weapons.js`):** Giữ tia đạn xuất phát tại góc ngắm trước khi cộng `kick` hậu phát bắn (`applyPostShotRecoilAndEffects`), giải tỏa `quickscopeMaxSpread` thành `settledSpread` khi ống ngắm đã hiện rõ & người chơi đứng yên, dùng `applyAngularSpread` radian tròn đều độc lập FOV/aspect, và hạ `kickAds` AWM (`0.028 → 0.011`) + căn gốc tracer trong `#sniperScope`.

- [2026-12-02] **Anti-Cheat Tolerance + `MSG.POS_CORRECT` + Client Map-Ready Guard:** Bổ sung `stallCredit`, `POS_CORRECT` reconciliation, `isLadderExitStep`, cửa sổ `STANCE_TRANSITION_MS = 350ms` (`FIRE_JITTER_MS = 45ms`), và khóa vật lý client `awaitingMapReady` khi map LAN đang tải để loại bỏ cảnh báo/kick giả với người chơi mới hoặc mạng giật nhưng vẫn giữ nguyên kỷ luật chặn hack (`wall-peek`, `silent aim`, `macro`, `speedhack`).

- [2026-12-02] **Tối ưu 4 nhóm hiệu năng Khu Sa Mạc & Startup Boot:** Chọn share vật liệu `512px` ở client thay vì nhúng trùng PNG `256px` trong 10 GLB, gộp `cliffOutposts` + `pitAlcoves` + cọc `camoCanopy` vào `mergeStaticBoxesWithWorldUV` hỗ trợ hộp xoay, gộp warmup 3 súng về 1 pass và nâng `shadowUpdateInterval` lên `4/6` (Cao/Trung bình) để giảm draw calls `-63.8%`, tam giác `-38.5%`, VRAM textures `-32.8%` và kích thước GLB `-83%` mà không hạ độ nét `2048px`/`512px`/`16×`.

- [2026-12-02] **Map 4 Đại tu đồ họa (No-SSAO pass, InstancedMesh, Desert Sandbag riêng):** Thay SSAO hậu kỳ (vốn làm mất MSAA hoặc tốn GPU) bằng **8-dir Horizon Cavity AO** tĩnh trên địa hình + **Wall-Base Grime GLSL** + Baked Contact AO; batch toàn bộ props lặp & khối vách đá vào `InstancedMesh` với `frustumCulled = false` để đạt `0` spike & giữ mượt; tách riêng `map_desert_sandbag.glb` thay cho `map_sandbag.glb` lưới caro của Map 1.
- [2026-12-02] **Map 4 Khu Sa Mạc (`desert`) — Phương án A Hybrid Heightmap + Modular Overpass ([2026-12-02-desert-canyon-map-design.md](file:///home/dev_ntd/Documents/FPS/docs/superpowers/specs/2026-12-02-desert-canyon-map-design.md)):** Giữ 0-dependency offline LAN, `Y ≥ 0` toàn map (`Pit/Ravine=0m`, `Ring/Adobe/Bunker/Catwalk=4.2m`, `Roofs/Towers=7.4–8.2m`), vòm hầm đá & cầu gỗ đặt đè lên rãnh `0m` bằng `walkableSlabs`; 1 đèn nắng đổ bóng shader-invariant.
- [2026-12-02] **BioLab Upgrade `1A + 2A` & tinh gọn `1 DirectionalLight` shadow:** `108 FPS`, giảm `-56.5%` thời gian vào map trên ANGLE D3D11.
- [2026-12-01] **3P Combat Stance, FPP AWM Anti-Clipping, SWAT `1A`, Showcase `2A`, FPP Arms `3A`, Jump Physics & IFF Gói A:** Bảo toàn qua mọi bản build mục tiêu (`--desert-only` / `--biolab-only` / `--arms-only`).

## 3. Việc cần làm (TODO)

- [x] Unified Pre-Baked Map GLBs, IndexedDB Cache & Background Idle Preload (`military`, `biolab`, `desert`, `harbor`) — Ưu tiên: cao
- [x] Nền tảng FPS LAN/Offline, Vật lý 60Hz, Map Military/Harbor, BioLab (`1A+2A`), IFF Gói A, Nhân vật Nam/Nữ `11` clips — Ưu tiên: cao
- [x] Map 4 Khu Sa Mạc (`desert`) 3 tầng + đại tu độ chân thật hẻm núi/ánh sáng/kiến trúc/props quân sự — Ưu tiên: cao

## 4. Nhật ký bàn giao (mới nhất ở trên cùng)

### [2026-12-03] Task 9: Tích hợp UnifiedMapLoader, IndexedDB Cache, Background Preload & Dọn Legacy Loaders
- **Đã làm:** Nối `createMapAssetCache` + `createUnifiedMapLoader` + `startBackgroundMapPreload` vào `scene_manager.js`/`game.js`/`loading_manager.js`/`lobby.js`/`FPS.html`; giữ Harbor lights/lightning qua `harborData.lights`, đồng bộ Harbor bounds `±48`, thêm `enableAll()` cho lights của map & cache `PMREMGenerator` + `deferEnvMap` ở `low` tier trong `map_runtime_hooks.js`/`unified_map_loader.js`; xóa `harbor_map.js`, `map_loader.js`, `biolab_map.js`, `desert_map.js`; thêm `test_background_preload.mjs` và cập nhật `test_{military,biolab,desert}_map.mjs` & `test_render_optimization.mjs`.
- **Kiểm chứng:** `63/63` Python + `150/150` Node `.mjs` + `6/6` `test_lan_v2.js` + `dist-static/` (`96 files`, `46.58 MB`) + Playwright E2E `military`/`biolab`/`desert` & preload/IDB (`0` shader recompile, `0` lỗi, Desert switch `elapsedMs: 0`, reload `cacheSource: "idb"` với `0` fetch GLB).

### [2026-12-02] Sửa va chạm Phương án 1, F3 Debug & Đại tu ánh sáng/vật liệu Khu Sa Mạc + FPP Camo/M416
- **Đã làm:** (1) `sunLight/hemiLight.layers.enableAll()` + `normalBias 0.016` + `envMapIntensity 1.38` (`desert_map.js`, `scene_manager.js`); (2) Sinh collider từ layout cho `cliffButtresses`, `rockClusters`, `pitAlcoves`, `rimFences`, `cliffOutposts`, `desert_radar` + test 1-1 + debug wireframe `F3` (`desert_spec.py`, `map_collision.js`, `game.js`); (3) Heightfield cliff wall-slide, Auto Step-Up `0.50m`, shared Ledge-Assist `≤ 1.22m`, fixed sub-step tối đa `4–5` bước (`spawn_rules.js`, `map_collision.js`, `game.js`); (4) Micro-digital camo `1024px` + súng kim loại `rough 0.41` + cờ `--weapons-only` (`fps_arms.py`, `m416.py`, `textures.py`, `build.py`); (5) Dual-scale đất, sỏi 3D dodecahedron, gối bao cát `512px`, boong-ke ấm `0xf4e4cf`, Adobe plinth, Contact AO mềm & sương `0.0074` (`desert_textures.py`, `desert_assets.py`, `desert_details.js`).
- **Kiểm chứng:** `46/46` Python + `139/139` Node + `verify_desert_e2e.py --write-thumb` (`0` compileShader, `0` errors) + ảnh thực tế xác nhận bao cát lồi tự nhiên không hở khe & camo tay FPP mịn nét; SHA-256 `soldier*.glb` không đổi; `dist-static/` `164 files` (`40.64 MB`).

### [2026-12-02] Fix đường đạn & độ giật khi ngắm bắn AWM
- **Đã làm:** Tách `applyPostShotRecoilAndEffects` ra sau raycast, trích `fireAwmShot` + `computeEffectiveShotSpread` + `applyAngularSpread` (`public/js/combat.js`), hạ `kickAds`/`kickHip` của AWM (`0.011`/`0.024`, `server/weapons.js`), đồng bộ `vmCam` & `velX`/`velZ` (`public/js/game.js`), bổ sung `server/tests/test_awm_ballistics.mjs`.
- **Kiểm chứng:** `node --test server/tests/*.mjs` + `node server/tests/test_lan_v2.js` (`138/138` Node tests PASS) và Playwright Chrome E2E (`2.5x` đầu `1.78m` → `head 180 dmg`; `5.0x` dưới bụng `1.01m` → `body 115 dmg`).

### [2026-12-02] Sửa lỗi Anti-Cheat báo giả cho người chơi mới / vừa vào trận
- **Đã làm:** Thêm `MSG.POS_CORRECT` (`server/protocol.js`), cập nhật `validateShotOrigin(..., extraEyeY)` (`server/anti_cheat.js`), bổ sung `stallCredit` / `isLadderExitStep` / `STANCE_TRANSITION_MS = 350ms` / `FIRE_JITTER_MS = 45ms` (`server/Match.js`), thêm `awaitingMapReady` + `syncCameraToPlayerPose` trước khi bắn + handler `POS_CORRECT` + `showInMatchNotice` (`public/js/game.js`, `public/FPS.html`) và regression tests (`test_server_hitreg_anticheat.mjs`, `test_desert_map.mjs`).
- **Kiểm chứng:** `node --test server/tests/*.mjs` + `node server/tests/test_lan_v2.js` (`135/135` Node tests PASS) và Playwright Chrome E2E (`Part 1` Military crouch/prone+fire & `Part 2` Desert mid-match join chưa cache đều `0` `[DEBUG_AC]` / `0` cảnh báo).

### [2026-12-02] Tối ưu 4 nhóm hiệu năng build & đồ họa Khu Sa Mạc (`desert`) + Startup Boot
- **Đã làm:** (1) `Promise.all` khởi tạo song song + gộp warmup 3 vũ khí thành 1 pass (`game.js`, `scene_manager.js`); (2) Bỏ nhúng trùng 19 PNG 256px khỏi GLB Khu Sa Mạc và chia sẻ vật liệu `512px` trên client (`desert_assets.py`, `desert_map.js`); (3) Tinh gọn lưới `sandbag`/`suspension_bridge`/`ammo_crate`, gộp tĩnh `pitAlcoves`/`cliffOutposts`/`camoCanopies`, batch `oil_barrel` thành `InstancedMesh`, thu gọn splat mask `256×256` & bỏ BVH thừa trên box/terrain tĩnh (`desert_map.js`, `desert_details.js`); (4) Nâng `shadowUpdateInterval` lên `4/6` và deadzone bóng `14.0m` (`graphics_quality.js`, `desert_map.js`).
- **Kết quả đo thực tế:** 10 `.glb` Khu Sa Mạc giảm `6.68 MB → 1.09 MB` (`dist-static/` `39.30 MB`), Draw Calls `185 → 67` (**-63.8%**), Triangles `251,392 → 154,608` (**-38.5%**), VRAM texture `119 → 80` (**-32.8%**), `t_ready` SwiftShader `14.22s → 12.76s`, giữ nguyên `2048px` shadow & `16×` anisotropy.
- **Kiểm chứng:** `45/45` Python + `126/126` Node + `6/6` LAN + Playwright Chrome `verify_desert_e2e.py --write-thumb` (`0` compileShader, `0` linkProgram, `0` lỗi) + kiểm tra sha256 `soldier*.glb` không đổi.

### [2026-12-02] Đại tu độ chân thật Map 4 Khu Sa Mạc (`desert`)
- **Đã làm:** Sửa đủ 6 cụm phản hồi thiết kế: (1) Ánh sáng nắng gắt + bounce ấm + Horizon Cavity AO + sương bụi mịn; (2) Vách canyon ridged/warped + vách hố đứng + khối vát tầng bất đối xứng + mesa đỉnh bằng + Triplanar 2 tỷ lệ bỏ gân đen đá; (3) Splat 3 lớp cát/đường vệt bánh xe/sỏi + ~260 sỏi góc cạnh + cỏ khô sát chân đá; (4) Chi tiết Adobe (cửa sổ âm tường, thanh gỗ, lanh tô, vòm cổng bậc, vigas), Boong-ke bê tông đổ liền khối phóng to + ụ trên lớn + bệ radar đỡ hoàn chỉnh, Wall-Base Grime & chòi vách đá giàn dầm chữ X; (5) Rào Jersey, thùng đạn xanh, `map_desert_sandbag.glb` vải thô tự nhiên, lưới ngụy trang `camo_net_rgba` & 3 hang đá hố/hẻm Nam.
- **Lưu ý vận hành:** Luôn dùng `--desert-only` / `--biolab-only` / `--arms-only` (KHÔNG chạy `build_all()` trần để tránh ghi đè `soldier.glb`).
- **Kiểm chứng:** `45/45` Python + `126/126` Node + `6/6` LAN + Playwright Chrome `verify_desert_e2e.py` (`0` recompile, `0` lỗi) + `dist-static/`.

### [2026-12-02] Xây dựng và tích hợp Map 4 Khu Sa Mạc (`desert`) & Nâng cấp BioLab (`1A+2A`)
- **Đã làm:** Hoàn thiện spec/plan, pipeline Python → JSON/GLB, vật lý heightfield 3 tầng + Bot AI, BioLab 1A/2A và găng tay FPP `1024px`.

## 5. Bài học

- **Hạn chế hình khối lặp trên `InstancedMesh` vách đá & Texture sin×sin:** Không đặt cùng một `.glb` hình trụ đứng cao vượt đỉnh heightfield với góc/tỷ lệ gần giống nhau vì sẽ tạo hàng cột hộp giả; luôn làm dáng vát rộng ở chân, chìm thấp dưới đường chân trời mesa và biến thiên `rotY`/`scaleY` + `instanceColor`. Ngoài ra tránh sóng `sin(u)*sin(v)` trên texture vải bao cát vì cận cảnh sẽ lộ vân ca-rô cam/trắng; thay bằng sợi dệt dọc/ngang mịn + khối `create_beveled_box` phồng tự nhiên.
- **Shader Warmup & InstancedMesh Culling:** Mọi `InstancedMesh` tĩnh quan trọng trong cảnh lớn cần `frustumCulled = false` và shader cần rẽ nhánh hợp lý để cả SwiftShader lẫn GPU thật giữ mượt `0` compileShader khi đổi preset đồ họa.
- **`VIEW_LAYER` cho Viewmodel & Pháp tuyến gối lưới tự dựng:** Mọi map mới có `sunLight`/`hemiLight` riêng phải gọi `.layers.enableAll()`, nếu không súng & tay trên `VIEW_LAYER` sẽ mất hẳn nắng trực tiếp. Ngoài ra, lưới pillow tự chia mặt cần kiểm tra tích vô hướng `np.sum(fn * tri_center, axis=1) < 0` để tự đảo tam giác lộn mặt trước khi xuất `.glb`.
