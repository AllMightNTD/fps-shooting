# Design Spec: Tích hợp Nhân vật Nữ Chiến Thuật & Giao diện Phòng Chờ 3D (Character Podium + Squad Lobby)

- **Ngày:** 2026-11-29
- **Phạm vi:** Tích hợp nhân vật thứ 2 (`female` / **Valkyrie**) từ `modern_tactical_female_character.glb` song song cùng SWAT nam (`swat` / **Vanguard**), đồng bộ qua Sảnh, Phòng chờ, LAN Server (`Room`/`Match`/`protocol`), Bot AI và nâng cấp Phòng chờ `#screenRoom` theo bố cục Showcase 3D bên trái + Danh sách TDM/FFA ở giữa-phải trên nền bản đồ 3D đang chọn.

---

## 1. Mục tiêu, Ràng buộc & Non-Goals

### Mục tiêu
1. **Đa nhân vật công bằng hitbox (`swat` | `female`):**
   - Tối ưu `modern_tactical_female_character.glb` (`282,187` tris, `15.36 MB` static) về chuẩn hiệu năng chiến trường `8v8/9v9` (`~26k–28k tris`, `1024px` PNG) và xuất `model/assets/female_ready_for_rig.fbx` cho quy trình **Mixamo Auto-Rig**.
   - Ghép `idle.fbx` (tải "With Skin" từ Mixamo) cùng `9` clip Mixamo 41 xương sẵn có trong `model/assets/fsb_anims/` thành `model/dist/soldier_female.glb` (+ `.bundle.js`) đủ 10 clip (`idle`, `run`, `crouch`, `crouch_forward`, `crouch_backward`, `crouch_left`, `crouch_right`, `jump`, `prone`, `prone_move`) và `weapon_mount` chuẩn.
   - Giữ chung 1 nguồn chân lý hitbox, `EYE_HEIGHT_*` và runtime scale `SOLDIER_SCALE_XZ = 1.15`, `SOLDIER_SCALE_Y = 1.09` tại `public/js/spawn_rules.js`.
2. **Nhận diện Địch–Ta 1A trên nhân vật nữ (bảo vệ da/tóc):**
   - Dùng chung **1 shader program duy nhất** `soldier_iff_pbr_v1` (`0` recompile).
   - Đặt `clothStrength = 0` cho vật liệu nhân vật nữ (`Female_Operator_PBR`) để giữ nguyên 100% màu da tự nhiên, tóc vàng, áo olive và quần camo rằn ri; nhận diện Địch qua **Geometric-Normal Fresnel Rim** (Đỏ/Vàng/Tím) + thanh tên/khoảng cách, nhận diện Đồng đội qua **băng tay/đai thắt lưng `TeamColor` Xanh** + chevron đồng đội (không gắn hộp màu lên tóc/đỉnh đầu).
3. **Sảnh & Phòng chờ 3D theo bố cục Showcase + Tổ đội:**
   - **Chọn nhân vật tại Sảnh (`#screenLobby`) & chuyển nhanh ngay trong Phòng chờ (`#screenRoom`).**
   - **`#screenRoom` theo bố cục demo (giữ đúng hệ màu dự án `--panel rgba(11,18,26,0.92)`, `--ink #e6f1f6`, `--amber #f0b429`, ĐẶC NHIỆM `#2f80ff`, ĐỘI ĐỊCH `#ff4d2e`):**
     - **Nền 3D trực tiếp:** Hiển thị đúng bản đồ 3D đang chọn (`military` hoặc `harbor`) trên canvas WebGL chính (không tạo WebGL context phụ), phủ vignette nhẹ ở mép cho rõ chữ.
     - **Cột trái (`~36%`):** Nhãn `NHÂN VẬT ĐÃ CHỌN` (`VANGUARD` / `VALKYRIE`), **Model 3D thật** đứng `idle` cầm súng M416 trên bệ vòng sáng holographic trong scene 3D (hỗ trợ kéo chuột xoay kiểm tra), cùng nút đổi nhanh nhân vật ở góc dưới trái.
     - **Cột giữa-phải (`~64%`):** Thanh chuyển chế độ `[ ĐẤU ĐỘI ]` / `[ ĐẤU ĐƠN ]` & quy mô `[ 5 VS 5 ]` / `[ 8 VS 8 ]` / `[ 9 VS 9 ]` cho Chủ phòng (kèm nút mở Cài đặt chi tiết giữ nguyên toàn bộ ID `#roomSet*`), danh sách 2 phe `▲ PHE ĐẶC NHIỆM` / `● PHE NỔI LOẠN` (kèm ô `+ TRỐNG`, badge nhân vật, trạng thái Sẵn sàng, Kick) hoặc 1 danh sách `ĐẤU ĐƠN (FFA)`, bên dưới là `ĐỔI PHE`, `KÊNH CHAT PHÒNG`, `THUMBNAIL BẢN ĐỒ ĐANG CHỌN`, và nút `BẮT ĐẦU TRẬN` / `SẴN SÀNG`.

### Non-Goals & Quy ước chọn sẵn (Calls made)
- **Giữ nguyên tay FPP (`fps_arms.glb`):** Cả 2 nhân vật tạm dùng chung bộ tay góc nhìn thứ nhất đeo găng chiến thuật hiện tại để bảo toàn 4 bộ socket M416/Glock-17/AWM.
- **Không hiển thị UI ảo không tồn tại trong backend:** Phần top bar phòng chờ chỉ hiển thị thông tin thật (nút Rời phòng, tên phòng, trạng thái kết nối, Nhạc nền, Cài đặt), không thêm số dư Vàng/Kim Cương/Cấp độ giả.
- **Phân bổ Bot mặc định:** Bot trong chế độ Đấu với Máy tự chia xen kẽ `swat` / `female` (tỉ lệ ~50/50 theo chỉ số Bot) để trận đấu sinh động cả 2 ngoại hình.
- **Tương thích ngược test E2E:** Bảo toàn các ID DOM đang được `test_lan_v2.js` và `verify_swat_states_e2e.py` truy vấn (`#btnRoomReady`, `#btnRoomStart`, `#roomTeamCols`, `#teamAList`, `#teamBList`, `#roomSetMap`, v.v.).

---

## 2. Kiến trúc Dữ liệu & Luồng Đồng bộ

### 2.1 Danh mục & Nạp mô hình (`public/js/character_catalog.js` + `asset_loader.js`)
- Tạo module dùng chung không phụ thuộc DOM/Three: `shared/characters.js` (hoặc export qua `server/protocol.js` + `public/js/character_catalog.js`):
  - `CHARACTER_IDS = ["swat", "female"]`
  - `swat` (`code = 0`, tên hiển thị `"VANGUARD"`, mô tả `"SWAT Nam • Đặc nhiệm"`, glb `"/model/dist/soldier.glb?v=20261129"`, clothRecolor `true`)
  - `female` (`code = 1`, tên hiển thị `"VALKYRIE"`, mô tả `"Nữ Đặc Nhiệm"`, glb `"/model/dist/soldier_female.glb?v=20261129"`, clothRecolor `false`)
- `asset_loader.js`: mở rộng thành `characterProtos` map `{ swat: { root, animations, bodyMats }, female: { root, animations, bodyMats } }`. Khi `soldier_female.glb` chưa tồn tại hoặc đang load lỗi, rơi về fallback `swat` êm ái (log cảnh báo 1 lần, không sập game).
- `remote_players.js`: `buildSoldierVisual(team, playerId, relation, characterId)` chọn đúng prototype + `bodyMats` theo `characterId` (cần tái tạo avatar nếu người chơi đổi nhân vật giữa các ván trong cùng phòng!).

### 2.2 Giao thức mạng & Snapshot 20Hz (Zero bandwidth bloat)
- **Session / Room metadata (`server/protocol.js`, `RoomManager.js`, `Room.js`):**
  - Thêm `MSG.ROOM_CHARACTER = "room.character"`.
  - Validate whitelist qua `normalizeCharacterId(raw)` (`"female"` -> `"female"`, mọi giá trị khác -> `"swat"`).
  - Client gửi `characterId` trong `MSG.HELLO`, `MSG.ROOM_CREATE`, `MSG.ROOM_JOIN`, `MSG.ROOM_QUICK`, và đổi ngay trong lúc `WAITING` bằng `MSG.ROOM_CHARACTER { characterId }`.
  - `Room.serializeRoom()` trả thêm `characterId` cho từng thành viên để Phòng chờ render badge + đồng bộ UI.
- **Snapshot `20Hz` (`server/Match.js` & `protocol.js`):**
  - Giữ nguyên độ dài tuple 17 phần tử `[id, teamCode, x, y, z, yaw, pitch, mv, flags, st, wCode, hp, ammo, respawnMs, kills, deaths, headshots]`.
  - Dùng `bit 5` (`32`) trong `st` (`p[9]`): `(p.characterId === "female" ? 32 : 0)`.
  - `unpackSnapshot()` giải mã `characterId: st & 32 ? "female" : "swat"`.
  - `bot_ai.js` `buildSnapshot()` xuất `characterId` trên mỗi Bot & Human.

### 2.3 Podium Showcase 3D trong Phòng chờ (`scene_manager.js` + `room.js`)
- Trong `scene_manager.js` thêm helper `setRoomPreviewState({ active, characterId, weaponId, mapId })`:
  - Khi `active === true` (màn `#screenRoom`) và `engineMode === "idle"`: đặt 1 `roomShowcaseGroup` gồm đĩa tròn phát sáng tactical mảnh (`RingGeometry` + `CylinderGeometry`) và clone `buildSoldierVisual("A", "__preview__", "ally", characterId)` + `m416Mesh` đặt đứng ngay phía trái khung nhìn (`screen NDC x ≈ -0.46`) trước nền bản đồ 3D đang hoạt động.
  - Camera giữ một góc đặt sạch trên map đang chọn (chếch nhẹ để phần bên trái thoáng, không vướng tường chắn gần) và bước animation `mixer.update(dt)` cho dáng `idle` tự nhiên + kéo chuột xoay trục `Y` của model showcase.
  - Khi thoát về Sảnh hoặc `MATCH_START`: ẩn/dọn `roomShowcaseGroup` và khôi phục `lobbyOrbit` mượt mà (`0` memory leak).

---

## 3. Lộ trình Triển khai 2 Pha (Do phụ thuộc Mixamo Auto-Rig)

### Pha 1 — Chuẩn hóa FBX cho Mixamo + Hoàn thiện Khung UI Phòng Chờ 3D & Hệ thống Đa nhân vật
1. **Tổng quát hóa `scripts/blender/prep_fsb_for_rig.py`** hỗ trợ tham số đầu vào `modern_tactical_female_character.glb`, gộp `3` mesh, chuẩn hóa trục & chiều cao `1.76m`, bỏ `doubleSided`, decimate còn `~27,500 tris`, hạ texture còn `1024×1024` PNG (`model/assets/female_textures/female_basecolor.png`) và xuất **`model/assets/female_ready_for_rig.fbx`** + `female_ready_for_rig.glb`.
2. **Thêm danh mục & đồng bộ đa nhân vật end-to-end:** `server/protocol.js`, `server/RoomManager.js`, `server/Room.js`, `server/Match.js`, `server/index.js`, `public/js/bot_ai.js`, `public/js/iff_system.js` (`clothStrength: 0` cho `female`), `public/js/asset_loader.js`, `public/js/remote_players.js`, `public/js/game.js`.
3. **Nâng cấp Sảnh chọn nhân vật & `#screenRoom` Phòng chờ 3D theo ảnh demo:** `public/FPS.html`, `public/js/lobby.js`, `public/js/room.js`, `public/js/scene_manager.js` (Showcase 3D bên trái trên nền map 3D + bảng TDM/FFA giữa-phải).
4. **Kiểm chứng Pha 1:** Unit test Node mới (whitelist `characterId`, snapshot `st & 32`, `MSG.ROOM_CHARACTER`, `iff_system` bảo vệ màu da/tóc `clothStrength=0`) + `test_lan_v2.js` + Playwright kiểm tra UI Phòng chờ 3D & Podium (`swat`) + `build_static.mjs`.
5. **Bàn giao bước trung gian cho người dùng:** Chỉ dẫn chính xác 1 bước upload `model/assets/female_ready_for_rig.fbx` lên Mixamo và tải về duy nhất **`idle.fbx` ("With Skin")** vào `model/assets/female_anims/`.

### Pha 2 — Ghép Rig Mixamo Female -> `soldier_female.glb` & Nghiệm thu 3 Vũ khí 3P (Sau khi nhận `idle.fbx`)
1. Cập nhật `scripts/blender/build_fsb_anims.py` chạy profile `--character female`: ghép `female_anims/idle.fbx` + retarget `9` clip từ `model/assets/fsb_anims/`, cân chỉnh tay ôm M416/Glock-17/AWM theo vai/ngực nữ và gắn `TeamColor` ở băng tay/thắt lưng -> xuất `model/dist/soldier_female.glb` & `.bundle.js` (cộng cập nhật `scripts/build_static.mjs` / `asset_loader.js`).
2. Tinh chỉnh offset/IK nhẹ nếu cần trên `remote_players.js` cho `female`, test Chrome WebGL E2E đầy đủ cả `swat` & `female` (10 trạng thái + 3 vũ khí + Phòng chờ 3D) và cập nhật `README.md` + `agents/context.md`.

---

## 4. Rủi ro & Biện pháp kiểm soát
- **Shader & VRAM:** Giữ nguyên `SOLDIER_IFF_CACHE_KEY = "soldier_iff_pbr_v1"` cho cả 2 nhân vật (`0` recompile shader khi spawn nhiều nhân vật trong cùng trận), giới hạn texture `1024px` + ~`28k tris` giữ mượt `8v8/9v9`.
- **Chiếm dụng bộ nhớ WebGL:** Không khởi tạo `<canvas>` WebGL thứ 2 cho Showcase Phòng chờ; render model xem trước trực tiếp trong scene chính và giải phóng avatar preview gọn gàng khi bắt đầu trận.
- **Tương thích test hiện có:** Bảo toàn ID DOM cũ của `#screenRoom` (`#roomSet*`, `#teamAList`, `#teamBList`, `#btnRoomReady`, `#btnRoomStart`) để không làm gãy `test_lan_v2.js` hay các script E2E tự động.
- **An toàn đầu vào (OWASP):** Server validate chặt `characterId` qua whitelist `CHARACTER_IDS`; mọi tin nhắn room/settings/chat đi qua `sanitizeText` & kiểm tra quyền Host / `ROOM_STATE.WAITING`.
