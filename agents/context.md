# Context của Dự án

> File này được AI Agent đọc đầu tiên và cập nhật sau mỗi context. Không chứa bí mật. Theo GEMINI.md, gọn dưới ~150 dòng (các entry cũ được tổng hợp ngắn gọn giữ nguyên quyết định & lý do).

## 1. Trạng thái hiện tại

_(ghi đè mỗi lần cập nhật)_

- **Cập nhật lần cuối:** 2026-12-02 — Hoàn tất tối ưu 4 nhóm hiệu năng build & đồ họa cho **Map 4 Khu Sa Mạc (`desert`)** và toàn luồng khởi tạo game (giữ nguyên mức **Cao**: bóng `2048px`, `16×` anisotropy, `pixelRatioScale 1.0`, hình ảnh sắc nét không giật lag):
  1. **Khởi tạo song song & Warmup 1 pha (`game.js`, `scene_manager.js`):** Nạp song song `buildMapAssetsAsync` + `loadAllSharedModelsAsync` + `precomputeAudioBuffersAsync` qua `Promise.all(...)`; gộp 3 lần biên dịch shader vũ khí (`M416 / Glock-17 / AWM`) thành **1 pass duy nhất** trước khi bật lại đúng súng đang cầm; đồng bộ warmup `toneMappingExposure = 0.98`.
  2. **Khử trùng lặp texture GLB & nâng props lên `512px` (`model/maps/desert_assets.py`, `desert_map.js`):** Bỏ nhúng trùng 19 PNG `256px` (`wood/steel/bunker/rock`) khỏi các `.glb` Khu Sa Mạc; bind trực tiếp mesh GLB theo `material.name` + `attributes.color` sang shared `512px` PBR materials (`woodMat`, `steelMat`, `concretePropMat`, `concreteDishMat`, `towerRoofMat`, `rockMat` + biến thể `vertexColors`), giữ texture riêng trong `jeep`, `ammo_crate`, `sandbag`. Tổng 10 `.glb` Khu Sa Mạc giảm từ `6.68 MB` xuống **`1.09 MB`**, VRAM tải giảm `119 → 80` texture (**-32.8%**).
  3. **Cắt tam giác, Draw Calls, Ground Mask & BVH thừa (`desert_assets.py`, `desert_map.js`, `desert_details.js`):** Tinh gọn lưới `sandbag` (`7,500 → 2,700` tris), `suspension_bridge` (`6,568 → 1,760` tris), `ammo_crate` (`1,152 → 648` tris); gộp tĩnh `pitAlcoves`, `cliffOutposts` và 16 cọc `camoCanopy` vào 8 mesh kiến trúc chính + gộp 4 bạt ngụy trang rũ thành `1` mesh; gộp `oil_barrel` vào `InstancedMesh` với `instanceColor`; thu gọn ground splat mask `512 → 256`; bỏ BVH thừa cho `terrain`/`adobe`/`bunker`/`rockArch`/`wood`/`steel` (giữ BVH cho `jeep`, `watchtower`, `catwalk_stair`, `suspension_bridge`); tắt `castShadow` cho `rockClusters` thấp. Khung hình đạt **`67` draw calls** (giảm từ `185`, **-63.8%**) & **`154,608` tris** (giảm từ `251,392`, **-38.5%**).
  4. **Giảm tần suất pass bóng (`graphics_quality.js`, `desert_map.js`):** Đặt `shadowUpdateInterval = 4` (Cao) / `6` (Trung bình), nới deadzone dịch tâm bóng `9.0m → 14.0m`, giữ `2048px` & `16×` anisotropy.
  5. **Kiểm định sau tối ưu:** `model.build --desert-only` `2.22s` (giữ nguyên sha256 `soldier*.glb`), `build_static.mjs` `1.47s` (`164` file, `39.30 MB`), `45/45` Python PASS, `126/126` Node PASS, `6/6` LAN PASS, OWASP scan sạch, Playwright Chrome `verify_desert_e2e.py --write-thumb` PASS (`t_ready = 12.76s` trên SwiftShader từ `14.22s`, `0` compileShader, `0` linkProgram, `0` lỗi) + kiểm tra trực quan toàn bộ screenshot mới.
- **Dự án / Giai đoạn:** FPS Web Game — Hoàn tất tối ưu 4 nhóm hiệu năng Map 4 **Khu Sa Mạc (`desert`)** & boot game.
- **Nhánh Git đang làm:** `main`
- **Đang làm dở:** Không có.
- **Blocker:** Không có.

## 2. Quyết định đã chốt

- [2026-12-02] **Tối ưu 4 nhóm hiệu năng Khu Sa Mạc & Startup Boot:** Chọn share vật liệu `512px` ở client thay vì nhúng trùng PNG `256px` trong 10 GLB, gộp `cliffOutposts` + `pitAlcoves` + cọc `camoCanopy` vào `mergeStaticBoxesWithWorldUV` hỗ trợ hộp xoay, gộp warmup 3 súng về 1 pass và nâng `shadowUpdateInterval` lên `4/6` (Cao/Trung bình) để giảm draw calls `-63.8%`, tam giác `-38.5%`, VRAM textures `-32.8%` và kích thước GLB `-83%` mà không hạ độ nét `2048px`/`512px`/`16×`.

- [2026-12-02] **Map 4 Đại tu đồ họa (No-SSAO pass, InstancedMesh, Desert Sandbag riêng):** Thay SSAO hậu kỳ (vốn làm mất MSAA hoặc tốn GPU) bằng **8-dir Horizon Cavity AO** tĩnh trên địa hình + **Wall-Base Grime GLSL** + Baked Contact AO; batch toàn bộ props lặp & khối vách đá vào `InstancedMesh` với `frustumCulled = false` để đạt `0` spike & giữ mượt; tách riêng `map_desert_sandbag.glb` thay cho `map_sandbag.glb` lưới caro của Map 1.
- [2026-12-02] **Map 4 Khu Sa Mạc (`desert`) — Phương án A Hybrid Heightmap + Modular Overpass ([2026-12-02-desert-canyon-map-design.md](file:///home/dev_ntd/Documents/FPS/docs/superpowers/specs/2026-12-02-desert-canyon-map-design.md)):** Giữ 0-dependency offline LAN, `Y ≥ 0` toàn map (`Pit/Ravine=0m`, `Ring/Adobe/Bunker/Catwalk=4.2m`, `Roofs/Towers=7.4–8.2m`), vòm hầm đá & cầu gỗ đặt đè lên rãnh `0m` bằng `walkableSlabs`; 1 đèn nắng đổ bóng shader-invariant.
- [2026-12-02] **BioLab Upgrade `1A + 2A` & tinh gọn `1 DirectionalLight` shadow:** `108 FPS`, giảm `-56.5%` thời gian vào map trên ANGLE D3D11.
- [2026-12-01] **3P Combat Stance, FPP AWM Anti-Clipping, SWAT `1A`, Showcase `2A`, FPP Arms `3A`, Jump Physics & IFF Gói A:** Bảo toàn qua mọi bản build mục tiêu (`--desert-only` / `--biolab-only` / `--arms-only`).

## 3. Việc cần làm (TODO)

- [x] Nền tảng FPS LAN/Offline, Vật lý 60Hz, Map Military/Harbor, BioLab (`1A+2A`), IFF Gói A, Nhân vật Nam/Nữ `11` clips — Ưu tiên: cao
- [x] Map 4 Khu Sa Mạc (`desert`) 3 tầng + đại tu độ chân thật hẻm núi/ánh sáng/kiến trúc/props quân sự — Ưu tiên: cao

## 4. Nhật ký bàn giao (mới nhất ở trên cùng)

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
