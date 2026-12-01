# Context của Dự án

> File này được AI Agent đọc đầu tiên và cập nhật sau mỗi context. Không chứa bí mật. Theo GEMINI.md, gọn dưới ~150 dòng (các entry cũ được tổng hợp ngắn gọn giữ nguyên quyết định & lý do).

## 1. Trạng thái hiện tại

_(ghi đè mỗi lần cập nhật)_

- **Cập nhật lần cuối:** 2026-12-02 — Hoàn tất đợt nâng cấp lớn **Map 3 Phòng Thí Nghiệm (`biolab`)**, **tối ưu thời gian build/load**, **găng tay FPP `1024×1024`**, và **tâm ngắm tương phản cao (`1A + 2A`)**:
  1. **Tối ưu thời gian build Python & Runtime (`model/build.py`, `textures.py`, `biolab_map.js`, `scene_manager.js`, `asset_loader.js`):** Xóa 2 hàm trùng lặp trong `model/build.py`, tái sử dụng 1 `BiolabTextures` duy nhất, chuyển PNG sang `compress_level=3` (`--biolab-only` chỉ `~1.18s`); phía trình duyệt tải song song `7` GLB (`Promise.all`), giảm ground mask xuống `256×256`, tăng `warmupTexturesChunked` `batchSize: 8`, và tinh gọn đèn sang `1 DirLight` shadow + `4` PointLight không đổ bóng (bỏ `3` SpotLight/SpotShadow nặng trình biên dịch D3D11) giúp giảm **`-56.5%`** thời gian compile/warmup BioLab (`33.6s` → `14.6s`, `0ms` cached) và nâng khung hình từ `68` lên **`108 FPS`** (`0` shader recompile).
  2. **Nâng cấp hình ảnh BioLab (`biolab_textures.py`, `biolab_assets.py`, `biolab_spec.py`, `biolab_details.js`, `biolab_map.js`):** Tách texture **sàn bê tông công nghiệp `512×512`** (`biolab_floor_*`, bỏ caustics) & **tường bê tông dado/vệt thấm nước `512×512`** (`biolab_concrete_*`), thêm `3` lớp decal `InstancedMesh` (dầu, vết nứt, vạch hazard), máng đèn chìm + quầng Selective Bloom + lightmap hắt trần/tường, `2` đèn huỳnh quang nhấp nháy lỗi, `4` đèn cảnh báo đỏ biohazard, Baked Wall-Base AO, ống dẫn tường/van đỏ, bó cáp sàn + ramp, tủ điện LED, làn hơi nước, làm giàu bàn CRT/thùng Pelican và phá lặp cầu thang (nẹp mũi bậc vàng-đen không đều, bậc nghỉ thép giữa tầng, giằng chữ X dưới gầm). Cập nhật thumbnail [map_biolab_thumb.webp](file:///d:/FPS/fps-shooting/public/assets/map_biolab_thumb.webp).
  3. **Găng tay FPP `1024×1024`, lọc texture vũ khí & Crosshair (`fps_arms.py`, `asset_loader.js`, `FPS.html`):** Xóa `panel_edge`/`diag_dash` gây vỡ ô vuông, thay bằng vân da micro-grain + dệt Kevlar chống răng cưa ở `1024×1024` (`?v=20261202`); bật `LinearMipmapLinearFilter` + đồng bộ `anisotropy` cho tay FPP (SWAT/Nữ) và cả 3 vũ khí; nâng cấp `#cross` 4 vạch + chấm tâm viền đen `1px` sắc nét trên cả nền sáng chói.
- **Dự án / Giai đoạn:** FPS Web Game — Hoàn tất nâng cấp chất lượng hình ảnh & hiệu năng BioLab (`41/41` Python + `126/126` Node/LAN + Chrome HW WebGL PASS `108 FPS`, `0` lỗi).
- **Nhánh Git đang làm:** `main`
- **Đang làm dở:** Không có.
- **Blocker:** Không có.

## 2. Quyết định đã chốt

- [2026-12-02] **BioLab Upgrade `1A` (Fake Selective Bloom + Bounce Lightmaps + Baked Wall-Base AO + Flickering/Red Beacons) & `2A` (`512px` BioLab floor/wall + `1024px` `fps_arms`):** Giữ nguyên khử răng cưa MSAA, không thêm phụ thuộc CDN ngoài cho LAN offline, độ nét găng tay cận cảnh cao.
- [2026-12-02] **Tinh gọn BioLab sang `1 DirectionalLight` shadow + `4` PointLight không đổ bóng (`0` SpotLight shadow):** Lý do: Trên Windows Chrome ANGLE D3D11 (`FXC`), mỗi SpotLight PCF shadow nhân thời gian compile `renderer.compile()` lên nhiều giây; thay bóng bổ trợ bằng Contact/Wall-Base AO + lightmap bounce giúp giảm `-56.5%` thời gian vào map và nâng FPS lên `108 FPS`.
- [2026-12-01] **Cầu thang 16 bậc `0.2375m` + lan can `catwalk_curb` `0.75m` (`moveOnly`) & `bio_core_chamber` (`moveOnly`):** Leo mượt tầng 2 bằng Auto Step-Up; đạn dùng Triangle-BVH.
- [2026-12-01] **3P Combat Stance & FPP AWM Anti-Clipping:** Tì báng M416 sát vai phải; hạ `socket_handguard` AWM và tách `_lPole` cho `sniper`.
- [2026-12-01] **SWAT `1A` + Showcase `2A` + FPP Arms `3A` + Jump Physics + IFF Gói A + Loading 4 bước:** Đã hoàn tất và bảo toàn qua mọi bản build mục tiêu.

## 3. Việc cần làm (TODO)

- [x] Nền tảng FPS LAN/Offline, Vật lý 60Hz, Map Military/Harbor, IFF Gói A, Chống cheat 5 lớp, Nhân vật Nam/Nữ `11` clips — Ưu tiên: cao
- [x] Thiết kế & tích hợp Map 3 Phòng Thí Nghiệm (`biolab`) — Ưu tiên: cao
- [x] Nâng cấp đồ họa BioLab (đèn/bloom/đỏ cảnh báo, sàn/tường `512px`, decals, props/cầu thang), tối ưu tốc độ build, găng tay `1024px` & crosshair tương phản cao — Ưu tiên: cao

## 4. Nhật ký bàn giao (mới nhất ở trên cùng)

### [2026-12-02] Nâng cấp toàn diện BioLab (`1A + 2A`), tối ưu thời gian build, găng tay `1024px` & Crosshair
- **Đã làm:** Tối ưu `model/build.py` (xóa hàm trùng, sinh texture 1 lần) & `textures.py` (`compress_level=3`); tách `biolab_floor_*` & `biolab_concrete_*` `512px` + `3` decals trong `biolab_textures.py`; nâng cấp `bio_stair`/`bio_desk_crt`/`bio_pelican_case`/`bio_server_rack` trong `biolab_assets.py`; tạo `public/js/biolab_details.js` (khung đèn chìm, bloom/bounce lightmaps, 2 đèn nhấp nháy, 4 đèn đỏ cảnh báo, baked AO, decals, ống/van/cáp/hơi nước); tải song song GLB + tối ưu đèn/shader trong `biolab_map.js`, `scene_manager.js`, `asset_loader.js`; nâng `fps_arms` lên `1024px` không vỡ ô vuông (`fps_arms.py`) + mipmap/anisotropy vũ khí; nâng `#cross` viền đen `1px` trong `FPS.html`; rebuild `--biolab-only`, `--arms-only` và `dist-static/`.
- **Lưu ý vận hành:** Tuyệt đối chỉ dùng `--biolab-only`, `--arms-only`, `--awm-only` (KHÔNG chạy `build_all()` trần để tránh ghi đè `soldier.glb` 5.3MB đã bake bằng Blender).
- **Kiểm chứng:** `41/41` Python PASS, `120/120` Node + `6/6` LAN PASS, OWASP scan `0` lỗi, Chrome HW WebGL PASS (`108 FPS`, `0` shader recompile, `0` lỗi console/HTTP).

### [2026-12-01] Thiết kế & tích hợp Map 3 Phòng Thí Nghiệm (`biolab`), chỉnh dáng M416 3P & FPP AWM
- **Đã làm:** Xây toàn bộ pipeline Map 3 `biolab` (7 `.glb`, `52×64×8.4m`, `CATWALK` `3.80m`, Server/Bot AI/UI) và tinh chỉnh tư thế cầm súng 3P/AWM FPP; `40/40` Python + `126/126` Node PASS.

## 5. Bài học

- **ANGLE D3D11 Shader Compile Bottleneck:** Trong Three.js r128, nhiều đèn `SpotLight` có `castShadow = true` cùng hàng loạt `PointLight` làm HLSL shader phình to khiến `renderer.compile()` mất >30s trên Windows Chrome. Giữ tối đa `1` đèn đổ bóng + dùng additive lightmap bounce & baked AO cho ánh sáng cục bộ giúp vừa đẹp vừa nạp nhanh.
- **FPP Glove UV Aliasing:** Tránh dùng ngưỡng gradient sắc (`hypot(gx, gy) > 22`) hoặc modulo pixel cứng (`% 4 == 0`) trên vùng UV găng tay vì khoảng cách gần `vmCam` sẽ phóng đại thành ô vuông rõ rệt; luôn dùng hàm sóng liên tục chống răng cưa ở `1024×1024`.
