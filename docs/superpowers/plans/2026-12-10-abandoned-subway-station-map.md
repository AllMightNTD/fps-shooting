# Abandoned Subway Station ("Ga Tàu Điện Bỏ Hoang" — `subway`) Map Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Xây dựng hoàn chỉnh bản đồ thứ 5 **"Ga Tàu Điện Bỏ Hoang" (`subway`)** lấy cảm hứng trực tiếp từ 3 ảnh mẫu (`FPS-MID.png`, `FPS-LEFT.png`, `FPS-RIGHT.png`) với bố cục 3 làn đối xứng Bắc–Nam (`64m × 80m`), tích hợp đầy đủ 3 cơ chế chiến thuật đặc trưng (đi xuyên toa & leo nóc tàu, quầy vé vỡ kính & cầu sắt tầng 2, cửa cuốn mở nửa `1.30m` chui Crouch/Prone), hoạt động mượt >= 60 FPS (`<= 4.5 MB` WebP GLB, `< 90` draw calls) ở mọi chế độ (LAN/Online TDM & FFA, Đấu với Máy Bot AI, Luyện tập Sinh tồn).

**Architecture:** Tuân theo đúng kiến trúc Unified Pre-Baked Map của `biolab` / `desert`:
1. `model/maps/subway_spec.py` định nghĩa hình học đối xứng Bắc–Nam, collider AABB/OBB/walkableSlabs/ladders & spawns (xuất JSON dùng chung cho Server + Client).
2. `model/maps/subway_textures.py` + `subway_assets.py` + `subway_map_builder.py` dựng toàn bộ hình khối PBR và gộp mesh theo vật liệu vào `model/dist/map_subway.glb` rồi nén WebP qua `optimize_glb_webp.mjs`.
3. `public/js/map_runtime_hooks.js` (`hydrateSubwayHooks`) gắn ánh sáng tương phản cao (nắng hắt hố trần sập + tuýp trắng lạnh + đèn khẩn cấp cam-đỏ + ánh vàng cửa cuốn), sàn ướt phản chiếu, và `bot_ai.js` bổ sung waypoints 3 làn + tầng 2.

**Tech Stack:** Python (`numpy`, `PIL`, `trimesh`/GLTF builder), Three.js `0.174.0`, `esbuild` + `sharp` WebP GLB optimizer, Node `node:test`, Playwright Chrome E2E.

## Global Constraints

- Dung lượng `public/dist/model/map_subway.glb` (sau nén WebP) `<= 4.5 MB` (tổng GLB toàn dự án vẫn giữ gọn và load nhanh qua IndexedDB cache).
- Số lượng draw calls trong trận ở mức `medium` `< 90`, `0` lỗi WebGL/console.
- Đảm bảo 3 tương tác đặc trưng hoạt động nhất quán giữa Client (`map_collision.js`) và Server (`hitreg.js` / `spawn.js`):
  1. **Làn Trái:** Đi xuyên khoang tàu qua cửa mở (`y = -0.15m..2.10m`), leo ván gỗ/thang lên nóc tàu (`y = 3.10m`) nối cầu sắt (`y = 4.00m`).
  2. **Làn Giữa:** Quầy vé vỡ kính cho phép bắn xuyên ô kính vỡ (`y = 1.15m..2.35m`), cầu sắt tầng 2 (`y = 4.00m`) có lan can `moveOnly: true` phía trên tầm eo.
  3. **Làn Phải:** Cửa cuốn hành lang kỹ thuật mở khe dưới `1.30m` (`y0 = 1.30, y1 = 3.40`) cho phép **Crouch (`height ~1.22m`) / Prone** chui lọt & bắn khe dưới, chặn đứng (`stand height 1.78m`).

---

### Task 1: Layout, Colliders & Spawns Spec (`model/maps/subway_spec.py`)

**Files:**
- Create: `model/maps/subway_spec.py`
- Output: `shared/maps/subway_layout.json`, `shared/maps/subway_colliders.json`, `public/js/subway_map_data.js`
- Test: `server/tests/test_subway_map.mjs`

- [ ] **Step 1: Implement `model/maps/subway_spec.py`**

Định nghĩa tọa độ chuẩn Bắc–Nam (`X ∈ [-32, 32]`, `Z ∈ [-40, 40]`):
- **Spawn A (Bắc, `Z = -35..-38`) & Spawn B (Nam, `Z = +35..+38`)** đối xứng gương qua `Z = 0`, kèm 12 điểm FFA.
- **Làn Trái (`X ∈ [-30, -10]` — Đường ray trũng `Y = -1.10m`):**
  - 2 bậc thang/dốc nối sàn chính (`Y = 0`) xuống đường ray (`Y = -1.10m`) ở đầu Bắc và Nam.
  - **Đoàn tàu Tây (`X = -24.5`, `Z ∈ [-18, +18]`):** Thân rỗng đi xuyên bên trong (`floor Y = -0.10m`, 3 cửa trượt mở rộng `2.0m` mỗi bên), ván gỗ nghiêng + thang leo lên nóc (`Y = 3.10m`) có hòm đạn che chắn, nối cầu dẫn sang Cầu sắt tầng 2.
  - **Đoàn tàu Đông (`X = -15.5`, `Z ∈ [-30, -14]` và đối xứng `Z ∈ [+14, +30]`):** Đậu đối đầu trên ray song song, đèn pha chiếu dọc ray.
- **Làn Giữa (`X ∈ [-10, +14]`, `Y = 0.0m` — Sảnh soát vé):**
  - Hàng cột vuông ốp gạch (`1.1m × 1.1m`), Quầy bán vé trung tâm (`X = +1.5, Z = 0.0`, bệ dưới đặc `y ∈ [0, 1.15]`, khung góc mảnh, ô kính vỡ thông đạn), dãy 4 Cổng soát vé (`X = +6.5..+12.0`), ghế chờ kim loại, xe đẩy hành lý, hòm chiến thuật.
  - **Cầu sắt tầng 2 (`Y = 4.00m`, `Z ∈ [-3.2, +3.2]`, `X ∈ [-24, +14]`):** Sàn `walkableSlabs`, 2 cầu thang lên xuống 2 đầu, lan can kính vỡ (`moveOnly: true` phía trên `y = 4.95m` để đạn bay xuyên).
- **Làn Phải (`X ∈ [+14, +30]`, `Y = 0.0m` — Hành lang kỹ thuật):**
  - Tường gạch trắng, tủ điện công nghiệp làm cover góc, rãnh thoát nước sàn.
  - **Cửa cuốn rỉ sét mở nửa tại `Z = 0` (`X ∈ [+18.5, +24.5]`, collider `y0 = 1.30, y1 = 3.40`):** Chặn người đứng thẳng nhưng cho phép ngồi (`Crouch`) hoặc nằm (`Prone`) chui qua và bắn khe dưới!

- [ ] **Step 2: Run generator**

Run: `python3 model/maps/subway_spec.py`
Expected: Xuất `shared/maps/subway_layout.json`, `shared/maps/subway_colliders.json`, `public/js/subway_map_data.js`.

---

### Task 2: Procedural PBR Textures & Modular 3D Assets (`subway_textures.py`, `subway_assets.py`)

**Files:**
- Create: `model/maps/subway_textures.py`
- Create: `model/maps/subway_assets.py`

- [ ] **Step 1: Implement `model/maps/subway_textures.py`**

Sinh bộ texture PBR procedural (`512×512`, có albedo + roughness + normal):
- Gạch men trắng sứt mẻ bám bụi tường ga & cột (`tile_wall`), bê tông sàn nứt & vạch vàng cảnh báo mép ray (`platform_concrete`, `tactile_yellow`).
- Thép không gỉ gợn sóng toa tàu (`train_steel`), sỏi đá ba-lát + tà vẹt ray (`track_ballast`).
- Thép dầm giàn rỉ sét cầu sắt (`truss_rust`), nan cửa cuốn rỉ sét (`shutter_rust`), tủ điện kim loại (`cabinet_metal`).

- [ ] **Step 2: Implement `model/maps/subway_assets.py`**

Xây dựng hàm dựng mesh tối ưu gộp theo vật liệu (batching):
- Vỏ nhà ga, trần bê tông có **2 lỗ sập lấy nắng (skylights)** kèm thanh thép cốt lộ ra, đường ống/máng cáp trần hành lang kỹ thuật.
- Toa tàu điện rỗng có nội thất ghế băng + cửa mở + đèn pha phát sáng + ván gỗ/thang lên nóc.
- Cầu sắt dầm giàn chữ X + cầu thang + lan can kính vỡ, Quầy bán vé vỡ kính + 4 Cổng soát vé + ghế chờ + xe đẩy + tủ điện + cửa cuốn mở nửa + đèn tuýp trắng & đèn thanh cam-đỏ gắn cột.

---

### Task 3: Unified GLB Builder & WebP Optimization (`subway_map_builder.py`, `unified_builder.py`, `model/build.py`)

**Files:**
- Create: `model/maps/subway_map_builder.py`
- Modify: `model/maps/__init__.py`
- Modify: `model/maps/unified_builder.py:215-225` (thêm `"subway"` vào `map_ids`)
- Modify: `model/build.py` (thêm target `subway`)

- [ ] **Step 1: Implement `model/maps/subway_map_builder.py` and register in `unified_builder.py` & `model/build.py`**
- [ ] **Step 2: Build GLB & optimize to WebP**

Run:
- `python3 model/build.py --only subway` (hoặc chạy trực tiếp `subway_map_builder.py` + `write_maps_manifest`)
- `node scripts/optimize_glb_webp.mjs`
Expected: `public/dist/model/map_subway.glb` được tạo thành công, dung lượng `<= 4.5 MB`, `maps_manifest.json` & `public/js/maps_manifest.js` có đủ 5 map.

---

### Task 4: Server, Runtime Hooks & Bot AI Integration

**Files:**
- Modify: `server/protocol.js` (`MAP_LIST` thêm `{ id: "subway", name: "Ga Tàu Điện Bỏ Hoang" }`)
- Modify: `server/spawn.js` (thêm `loadSubwayArena()`)
- Modify: `server/RoomManager.js` (nạp `subway: loadSubwayArena()`)
- Modify: `server/Room.js` (fallback arena `subway`)
- Modify: `public/js/map_runtime_hooks.js` (thêm `hydrateSubwayHooks` & `sampleSubwayPuddle`: nắng hắt hố trần sập, đèn tuýp lạnh, đèn cam-đỏ khẩn cấp, ánh vàng cửa cuốn, sàn ướt phản xạ)
- Modify: `public/js/scene_manager.js` (thêm `"subway"` vào `ALL_MAP_IDS`, `MAP_CFG`, `getSubwayData`, `applyMapStyle`)
- Modify: `public/js/bot_ai.js` (thêm waypoints & map config cho `subway`)
- Modify: `public/js/game.js` (thêm hỗ trợ spawn/solo/puddle cho `subway`)

- [ ] **Step 1: Wire server & client map registries, runtime lighting hooks, and Bot AI waypoints**
- [ ] **Step 2: Write & run `server/tests/test_subway_map.mjs`**

Kiểm tra:
1. `MAP_LIST`, `RoomManager`, `loadSubwayArena()` nạp đủ colliders & spawns đối xứng.
2. Đạn bắn xuyên ô kính vỡ Quầy vé & lan can cầu sắt, bị chặn bởi bệ dưới quầy vé.
3. Cửa cuốn làn phải chặn người đứng thẳng (`y = 0, stand`) nhưng cho phép `Crouch` chui qua & bắn khe dưới `y = 0.8m`.
4. Toa tàu Tây cho phép đi xuyên nội thất và leo lên nóc (`y = 3.10m`) sang cầu sắt (`y = 4.00m`).
5. Bot AI sinh waypoints & bước mượt trên `subway`.

---

### Task 5: Tactical Briefing UI, Thumb/Backdrop Capture & Full E2E Verification

**Files:**
- Modify: `public/js/lobby_utils.js`, `public/js/room_utils.js`, `public/js/lobby.js`, `public/js/room.js`, `public/FPS.html` (thêm thẻ map thứ 5 **"GA TÀU ĐIỆN BỎ HOANG"** vào Đấu với Máy, Sinh tồn, Tạo phòng LAN & Phòng chờ)
- Modify: `scripts/capture_map_backdrops.py` (chụp `public/assets/map_subway_backdrop.webp` `1280×720` và `public/assets/map_subway_thumb.webp` `640×360`)
- Modify: `server/tests/verify_graphics_benchmark_e2e.py` (thêm `"subway"` kiểm tra `< 90` draw calls, `luma`, `0` lỗi WebGL)
- Modify: `agents/context.md`

- [ ] **Step 1: Add `subway` to UI & capture crisp `map_subway_backdrop.webp` + `map_subway_thumb.webp`**
- [ ] **Step 2: Rebuild bundles (`build_client.mjs --skip-glb && build_static.mjs`) & run all Node + Chrome E2E tests**
- [ ] **Step 3: Restart live server (`0.0.0.0:3001`) & update `agents/context.md`**

