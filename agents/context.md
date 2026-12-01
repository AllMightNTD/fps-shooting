# Context của Dự án

> File này được AI Agent đọc đầu tiên và cập nhật sau mỗi context. Không chứa bí mật. Theo GEMINI.md, gọn dưới ~150 dòng (các entry cũ được tổng hợp ngắn gọn giữ nguyên quyết định & lý do).

## 1. Trạng thái hiện tại

_(ghi đè mỗi lần cập nhật)_

- **Cập nhật lần cuối:** 2026-12-01 — Hoàn tất thiết kế & tích hợp **Map 3: Phòng Thí Nghiệm (`"biolab"` / Bio Lab 01)** bằng Python PBR/.glb + Three.js (`52m × 64m × 8.4m` đối xứng Bắc–Nam, tầng 2 `CATWALK`, đổ bóng đa nguồn 60 FPS):
  1. **Tài nguyên Python PBR & GLB ([model/maps/biolab_textures.py](file:///home/dev_ntd/Documents/FPS/model/maps/biolab_textures.py), [model/maps/biolab_assets.py](file:///home/dev_ntd/Documents/FPS/model/maps/biolab_assets.py), [model/maps/biolab_spec.py](file:///home/dev_ntd/Documents/FPS/model/maps/biolab_spec.py), [model/build.py](file:///home/dev_ntd/Documents/FPS/model/build.py)):** Bổ sung `--biolab-only` sinh `7` `.glb` (`map_bio_core`, `map_bio_stasis_pod`, `map_bio_server_rack`, `map_bio_desk_crt`, `map_bio_pelican_case`, `map_bio_stair` với bậc lưới thép đục lỗ `alphaMode="MASK"`, `map_bio_blast_door`) + `12` PNG + [shared/maps/biolab_layout.json](file:///home/dev_ntd/Documents/FPS/shared/maps/biolab_layout.json) / [biolab_colliders.json](file:///home/dev_ntd/Documents/FPS/shared/maps/biolab_colliders.json) / [biolab_map_data.js](file:///home/dev_ntd/Documents/FPS/public/js/biolab_map_data.js). `9` spawn TDM/phe đối xứng Bắc–Nam, `10` FFA, `4` cầu thang `16` bậc (`0.2375m <= 0.44m` Auto Step-Up) lên sàn `CATWALK` `3.80m` kèm lan can `0.75m` (`moveOnly`).
  2. **Three.js Đổ bóng Đa nguồn & Cache 0ms ([public/js/biolab_map.js](file:///home/dev_ntd/Documents/FPS/public/js/biolab_map.js), [public/js/scene_manager.js](file:///home/dev_ntd/Documents/FPS/public/js/scene_manager.js), [public/js/game.js](file:///home/dev_ntd/Documents/FPS/public/js/game.js)):** `1 DirectionalLight` + `3 SpotLight` có shadow map + `MeshDepthMaterial` cho sàn/bậc lưới thép, `setWarmupPassActive(true)` đẩy shadow frustum thực khi warmup nên chuyển `Low → High` đạt `0 compileShader` / `0 linkProgram`; PMREM bunker EnvMap, vũng nước sàn không ô vuông (`sampleBiolabPuddle`), contact AO `InstancedMesh`, camera quỹ đạo sảnh trong Atrium (`r=7.5m, y=2.4m`).
  3. **Server, UI, AI & Kiểm định ([server/protocol.js](file:///home/dev_ntd/Documents/FPS/server/protocol.js), [server/spawn.js](file:///home/dev_ntd/Documents/FPS/server/spawn.js), [RoomManager.js](file:///home/dev_ntd/Documents/FPS/server/RoomManager.js), [bot_ai.js](file:///home/dev_ntd/Documents/FPS/public/js/bot_ai.js), [lobby.js](file:///home/dev_ntd/Documents/FPS/public/js/lobby.js), [FPS.html](file:///home/dev_ntd/Documents/FPS/public/FPS.html)):** Khởi tạo phòng LAN TDM/FFA, Đấu máy Bot AI có waypoint `CATWALK`/cánh phụ, Sinh tồn Drone, Phòng chờ Showcase 3D `FOV 38°`, lưới chọn 3 bản đồ và thumbnail [map_biolab_thumb.webp](file:///home/dev_ntd/Documents/FPS/public/assets/map_biolab_thumb.webp).
- **Dự án / Giai đoạn:** FPS Web Game — Hoàn tất tích hợp Map 3 **Phòng Thí Nghiệm (`biolab`)** (`40/40` Python + `126/126` Node + Playwright WebGL `verify_biolab_e2e.py` PASS, `0` lỗi).
- **Nhánh Git đang làm:** `main`
- **Đang làm dở:** Không có.
- **Blocker:** Không có.

## 2. Quyết định đã chốt

- [2026-12-01] **Map 3 Phòng Thí Nghiệm (`biolab`) — đối xứng Bắc–Nam & đổ bóng đa nguồn `1 Dir + 3 Spot` không `PointLight` shadow:** Dùng `1 DirectionalLight + 3 SpotLight` có `castShadow=true` bất biến + `setWarmupPassActive` kích hoạt frustum trước khi `renderFrame` kết hợp `shadowMap.autoUpdate=false`. — Lý do: Tránh `6` mặt cubemap của `PointLight` shadow và tránh `compileShader` khi đổi mức đồ họa, giữ 60 FPS mượt mà vẫn có bóng đa hướng xuyên lưới thép `CATWALK`.
- [2026-12-01] **Cầu thang 16 bậc `0.2375m` + lan can `catwalk_curb` `0.75m` (`moveOnly`) & `bio_core_chamber` (`moveOnly`):** Tận dụng `Auto Step-Up <= 0.44m` leo mượt tầng 2; đạn dùng Triangle-BVH trên Lò/Cửa/Cầu thang (`moveOnly` tránh AABB che góc trụ).
- [2026-12-01] **3P Combat Stance & FPP AWM Anti-Clipping:** Tì báng M416 sát hõm vai phải, chùng gối/đổ lưng nhẹ; hạ `socket_handguard` AWM và tách `_lPole` cho `sniper`.
- [2026-12-01] **SWAT `1A` + Showcase `2A` + FPP Arms `3A` + Phương án A Jump Physics + IFF Gói A + Loading 4 bước:** Xem nhật ký cũ.

## 3. Việc cần làm (TODO)

- [x] Nền tảng FPS LAN/Offline, Vật lý 60Hz, Map Military/Harbor, IFF Gói A, Chống cheat 5 lớp, Nhân vật Nam/Nữ `11` clips — Ưu tiên: cao
- [x] Tinh chỉnh dáng cầm M416 3P & chống clipping/chiều sâu tay trái FPP AWM — Ưu tiên: cao
- [x] Thiết kế & tích hợp Map 3 Phòng Thí Nghiệm (`biolab`) đối xứng Bắc–Nam với Python/Three.js & đổ bóng đa nguồn mượt FPS — Ưu tiên: cao

## 4. Nhật ký bàn giao (mới nhất ở trên cùng)

### [2026-12-01] Thiết kế & tích hợp hoàn chỉnh Map 3 Phòng Thí Nghiệm (`biolab` - Bio Lab 01)
- **Đã làm:** Xây `biolab_textures.py` (256px bê tông ngầm, thép công nghiệp, lưới thép RGBA đục lỗ, màn CRT, sọc hazard, LED server emissive, biển stencil), `biolab_assets.py` (7 `.glb` tổng `<1 MB`), `biolab_spec.py` (`52×64×8.4m` đối xứng Bắc–Nam, `CATWALK` `3.80m`, `4` thang `16` bậc), `biolab_map.js` (`1 Dir + 3 Spot` shadows + PMREM + gradient light shafts + vũng nước), tích hợp Server (`protocol.js`, `spawn.js`, `RoomManager.js`, `Room.js`), Client (`scene_manager.js`, `game.js`, `bot_ai.js`, `iff_system.js`, `room_preview_math.js`, `loading_manager.js`, `spawn_rules.js`), UI 3 card (`lobby.js`, `room.js`, `room_utils.js`, `FPS.html`), ảnh đại diện `map_biolab_thumb.webp`, tài liệu (`README.md`) & test (`test_biolab_model.py`, `test_biolab_map.mjs`, `test_jump_physics.mjs`, `verify_biolab_e2e.py`).
- **Lưu ý vận hành:** Luôn chạy `python3 -m model.build --biolab-only --tex-size 256` (không chạy `build_all()` vì máy thiếu Blender, tránh ghi đè `soldier.glb` 5.3MB đã bake 11 clips).
- **Kiểm chứng:** `40/40` Python unit tests PASS, `126/126` Node tests PASS, Playwright WebGL Chrome (`verify_biolab_e2e.py`) PASS (`0 compileShader`, `0 linkProgram`, `0` lỗi console/HTTP).

### [2026-12-01] Tinh chỉnh dáng cầm súng 3P (M416) & Fix clipping/chiều sâu tay trái FPP AWM
- **Đã làm:** Bổ sung `applyTacticalRifleStance` (`remote_players.js`), hạ `socket_handguard` (`awm.py`) + `_lPole` (`arm_rig.js`) + `--awm-only` (`model/build.py`); `37/37` Python + `121/121` Node PASS.

### [2026-12-01] Phòng chờ 3D Showcase `38°`, SWAT Urban Digital Camo `1024px`, `showcase_idle` `11` clips & FPP Arms Swap `3A`
- **Đã làm:** Recolor SWAT camo đô thị, bake 11 clips cho `soldier.glb`/`soldier_female.glb`, đổi 4 texture `fps_arms_female_*` 0ms (`3A`), tổng hợp nền tảng trước 2026-12-01 (Phương án A Jump Physics, IFF Gói A, `8v8`/`9v9`, Anti-Cheat 5 lớp).
