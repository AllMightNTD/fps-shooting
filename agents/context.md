# Context của Dự án

> File này được AI Agent đọc đầu tiên và cập nhật sau mỗi context. Không chứa bí mật. Theo GEMINI.md, gọn dưới ~150 dòng (các entry cũ được tổng hợp ngắn gọn giữ nguyên quyết định & lý do).

## 1. Trạng thái hiện tại

_(ghi đè mỗi lần cập nhật)_

- **Cập nhật lần cuối:** 2026-12-01 — Hoàn tất **Phòng chờ 3D Showcase theo demo, Đồng phục SWAT Urban Digital Camo (`1A`), Pose cầm M416 `showcase_idle` (`2A`), & Đồng bộ tay FPP theo từng nhân vật (`3A`)**:
  1. **Quân phục SWAT Tactical Camo (`1024×1024`, [scripts/blender/recolor_swat_tactical.py](file:///d:/FPS/fps-shooting/scripts/blender/recolor_swat_tactical.py), [public/js/iff_system.js](file:///d:/FPS/fps-shooting/public/js/iff_system.js)):** Phân tách vùng 3D/UV giáp/mũ/mặt nạ/găng/giày sang đen than mờ và vải sang **Urban Digital Camo** (giữ nguyên tem vàng `ŁOB` & cờ), giảm wash màu IFF (`0.24` Đồng đội / `0.14` Địch, `0` trong Phòng chờ `showcase`), nâng `anisotropy 16×`.
  2. **Pose cầm M416 chéo ngực (`showcase_idle`, `11` clips) & Sân khấu Phòng chờ ([scripts/blender/build_fsb_anims.py](file:///d:/FPS/fps-shooting/scripts/blender/build_fsb_anims.py), [public/js/room_preview_math.js](file:///d:/FPS/fps-shooting/public/js/room_preview_math.js), [public/js/scene_manager.js](file:///d:/FPS/fps-shooting/public/js/scene_manager.js), [public/js/remote_players.js](file:///d:/FPS/fps-shooting/public/js/remote_players.js), [public/js/room.js](file:///d:/FPS/fps-shooting/public/js/room.js), [public/js/room_utils.js](file:///d:/FPS/fps-shooting/public/js/room_utils.js), [public/FPS.html](file:///d:/FPS/fps-shooting/public/FPS.html)):** Cả `soldier.glb` (`41` joints) và `soldier_female.glb` (`65` joints) đều có clip `showcase_idle`; Phòng chờ đổi FOV chân dung `38°`, thay bệ trụ bằng vòng hologram kép vàng hổ phách sát sàn (`NormalBlending` tránh cháy trắng), ẩn LED mũ trên showcase, thêm vignette tối viền, glow đội Xanh/Đỏ, avatar `22×22px` ([public/assets/avatar_swat.webp](file:///d:/FPS/fps-shooting/public/assets/avatar_swat.webp), [public/assets/avatar_female.webp](file:///d:/FPS/fps-shooting/public/assets/avatar_female.webp)) và nút `Bắt đầu` phát sáng.
  3. **Tay FPP đồng bộ nhân vật (`3A`, [model/characters/fps_arms.py](file:///d:/FPS/fps-shooting/model/characters/fps_arms.py), [model/build.py](file:///d:/FPS/fps-shooting/model/build.py), [public/js/asset_loader.js](file:///d:/FPS/fps-shooting/public/js/asset_loader.js), [public/js/game.js](file:///d:/FPS/fps-shooting/public/js/game.js)):** `fps_arms.glb` dùng áo tay dài Urban Camo cho SWAT; `public/assets/fps_arms_female_{albedo,mr,normal,occ}.png` tái tạo cánh tay trần ấm mượt + băng cổ tay đen + găng hở ngón cho `VALKYRIE`, đổi trong `0ms` theo chuẩn `THREE.sRGBEncoding` (Three.js r128) + race guard async.
- **Dự án / Giai đoạn:** FPS Web Game — Hoàn tất giao diện & đồ họa Sảnh đấu đội 3D Showcase + quân phục SWAT + tay FPP đồng bộ theo nhân vật.
- **Nhánh Git đang làm:** `main`
- **Đang làm dở:** Không có.
- **Blocker:** Không có.

## 2. Quyết định đã chốt

- [2026-12-01] **Quân phục SWAT `1A` + Bake `showcase_idle` `2A` + Runtime FPP Arms Swap `3A` ([docs/superpowers/specs/2026-11-30-room-showcase-swat-arms-design.md](file:///d:/FPS/fps-shooting/docs/superpowers/specs/2026-11-30-room-showcase-swat-arms-design.md)):** Áp dụng SWAT Urban Digital Camo + giáp than ở cả Phòng chờ lẫn Trong trận (`1A`, bỏ wash xanh bệt cũ); bake `showcase_idle` `1024px` cho cả 2 `.glb` để cầm M416 chéo ngực (`2A`); giữ nguyên 1 file `fps_arms.glb` 47 xương và đổi 4 texture `fps_arms_female_*.png` đã cache với `THREE.sRGBEncoding` (`3A`). — Lý do: Người dùng chốt `1A, 2A, 3A`, giữ nguyên 0mm socket/IK và không tăng dung lượng `.glb` tay FPP.
- [2026-11-30] **Nhảy lên vật thể Phương án A, cấm leo Container, vượt `warehouse_sill` ([public/js/spawn_rules.js](file:///d:/FPS/fps-shooting/public/js/spawn_rules.js)):** `vy=7.7`, Crouch-Jump thu `0.36m` lên xe tải & qua khe cửa sổ `1.10m`, Auto Step-Up `<= 0.44m`. — Lý do: Người dùng chọn Phương án A + cấm container.
- [2026-11-29] **Nhân vật nữ `VALKYRIE`, `weaponPivot 1:1`, Heroic FPS `1.92m × 1.15×` & `8v8/9v9`:** Đồng bộ `characterId` qua `MSG.ROOM_CHARACTER` & bit 5 (`32`), tắt cloth recolor cho nữ, giữ tốc `5.8 m/s`. — Lý do: Người dùng chọn `VALKYRIE`, Fix pose súng sau scale & quy mô 8v8.
- [2026-11-28] **IFF Gói A (`1A 2B 3B`), CS2 Shield Blink, Đấu với Máy & Hitreg/Anti-Cheat 5 lớp:** Geometric Fresnel `soldier_iff_pbr_v1` `0` recompile, `i-frames 400ms`, TDM `3.0s` / FFA `2.0s`, lag-comp `<= 250ms`.
- [2026-11-27] **Kiến trúc gốc `Three.js r128` + `Node.js 22+ WS LAN` + `Khu Quân Sự Cũ v5` + Deploy tĩnh `dist-static/`:** Loading 4 bước, đồ họa 3 mức `0`-recompile, WAV cho 3 súng, Docker/Render/CF Pages.

## 3. Việc cần làm (TODO)

- [x] Toàn bộ nền tảng FPS LAN/Offline, Vật lý 60Hz, Map Military/Harbor, IFF Gói A, Chống cheat 5 lớp, Nhân vật Nam/Nữ `11` clips — Ưu tiên: cao
- [x] Vật lý nhảy lên vật thể (Phương án A) & Vượt cửa sổ `warehouse_sill` (`test_jump_physics.mjs`) — Ưu tiên: cao
- [x] Overhaul Phòng chờ 3D Showcase (`38°`, vòng amber, avatar 22×22, glow), SWAT Urban Digital Camo `1024px`, pose `showcase_idle` (SWAT + Nữ) & đồng bộ tay FPP (`3A`) — Ưu tiên: cao

## 4. Nhật ký bàn giao (mới nhất ở trên cùng)

### [2026-12-01] Hoàn tất Phòng chờ 3D Showcase theo demo, SWAT Urban Digital Camo & Tay FPP đồng bộ

- **Đã làm:**
  - **Textures & Models ([scripts/blender/recolor_swat_tactical.py](file:///d:/FPS/fps-shooting/scripts/blender/recolor_swat_tactical.py), [scripts/blender/build_fsb_anims.py](file:///d:/FPS/fps-shooting/scripts/blender/build_fsb_anims.py), [model/characters/fps_arms.py](file:///d:/FPS/fps-shooting/model/characters/fps_arms.py), [model/build.py](file:///d:/FPS/fps-shooting/model/build.py)):** Tạo giáp than + Urban Camo `1024px` cho SWAT, thêm `showcase_idle` (`11` clips) cho `soldier.glb` (`41` xương) & `soldier_female.glb` (`65` xương, dùng `--base-fbx female_anims/idle.fbx`), build `fps_arms.glb` camo đô thị + `public/assets/fps_arms_female_{albedo,mr,normal,occ}.png` + avatar webp `96×96` từ ảnh chụp WebGL thật. Thêm cờ `--arms-only` trong `model/build.py` để không ghi đè `.glb` Blender.
  - **Runtime & UI ([public/js/iff_system.js](file:///d:/FPS/fps-shooting/public/js/iff_system.js), [asset_loader.js](file:///d:/FPS/fps-shooting/public/js/asset_loader.js), [game.js](file:///d:/FPS/fps-shooting/public/js/game.js), [skinned_clone.js](file:///d:/FPS/fps-shooting/public/js/skinned_clone.js), [remote_players.js](file:///d:/FPS/fps-shooting/public/js/remote_players.js), [room_preview_math.js](file:///d:/FPS/fps-shooting/public/js/room_preview_math.js), [scene_manager.js](file:///d:/FPS/fps-shooting/public/js/scene_manager.js), [room_utils.js](file:///d:/FPS/fps-shooting/public/js/room_utils.js), [room.js](file:///d:/FPS/fps-shooting/public/js/room.js), [FPS.html](file:///d:/FPS/fps-shooting/public/FPS.html)):** Giảm mạnh tint `1A` giữ chi tiết camo, thêm `relation: "showcase"`, swap texture tay FPP dùng `THREE.sRGBEncoding` (Three.js r128) + giữ `localCharacterId` trong `startSolo`, thêm `showcase_idle` vào `SOLDIER_CLIP_KEYS`, bật `.play()` + `handWeight = 1.0`, đổi vòng ring sang `NormalBlending` vàng hổ phách & mini-avatar `22×22`.
  - **Kiểm chứng:** Kiểm tra trực quan cả 9 ảnh Chrome HW WebGL (`0` console/page errors) gồm Phòng chờ SWAT Military/Harbor, Nữ Military/xoay 360°, FPP M416/Glock-17 cho cả SWAT & Nữ, và 3P SWAT Enemy IFF.
- **Dở/vướng:** Không có. | **Bước tiếp theo:** Sẵn sàng bàn giao.

### [2026-11-30] Vật lý nhảy lên vật thể (Phương án A), Crouch-Jump & Vượt `warehouse_sill`
- **Đã làm:** Bổ sung `computePropSupportFloorY()`, `clampAgainstCeiling()`, Auto Step-Up `≤ 0.44m`, Crouch-Jump qua `warehouse_sill` (`1.05..2.15m`) vẫn chặn container (`>= 2.575m`), đồng bộ Server & Bot AI (`test_jump_physics.mjs`), tổng hợp từ lịch sử 11-27..11-29 (Tỷ lệ 1.92m/8v8, `soldier_female.glb`, IFF Gói A, Loading 4 bước, Anti-Cheat 5 lớp).
