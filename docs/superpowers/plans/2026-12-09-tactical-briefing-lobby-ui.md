# Tactical Briefing ("Phòng Tác Chiến") Bot Setup & Lightweight Lobby Backdrop Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tái cấu trúc màn hình **Đấu với máy (`#lobbyBotView`)** sang bố cục **Phòng Tác Chiến 2 cột** chuẩn game bắn súng hiện đại (60-30-10, Segmented Control có icon, vát góc 45°, CTA đáy phải, hiệu ứng khí hậu + 3 UI SFX), thay thế render 3D nặng ở nền sảnh bằng **4 ảnh nền `1280×720` WebP cross-fade `0.4s`** dùng chung cho cả Đấu đội / Đấu đơn / Đấu máy / Luyện tập sinh tồn, kết hợp preload ngầm 1 phần và chỉ build/compile map đã chọn khi vào trận (màn hình Loading).

**Architecture:**
1. Tạo script `scripts/capture_map_backdrops.py` chụp 4 ảnh `1280×720` WebP sắc nét từ 4 map thực tế trong game (`public/assets/map_{military,harbor,biolab,desert}_backdrop.webp`) để dùng làm nền toàn màn hình nhẹ GPU.
2. Thêm lớp `#lobbyMapBackdrop` (2 tầng `<img>` cross-fade `0.4s` + lớp `#lobbyWeatherFx` CSS nhẹ theo map) trong `public/FPS.html` & `public/css/fps.css`; tạm dừng render 3D nền khi đang ở menu Lobby (`scene_manager.js` / `game.js`), chỉ giữ `startBackgroundMapPreload({ warmupGpu: false })` nạp RAM/IDB ngầm, và build/compile map 3D duy nhất khi bấm vào trận (`prepareMap(..., { showOverlay: true })`).
3. Refactor `#lobbyBotView` sang 2 cột (`35%` Panel Cấu hình kính mờ `#0B111A` + `65%` Hero Map Preview + 4 thẻ map `16:9` `gap: 14px` + CTA `VÀO TRẬN ĐẤU MÁY ▶`), sửa dứt điểm lỗi 6 nút vàng bằng Segmented Control có SVG icon, sửa lỗi cắt chữ thẻ map cho cả Đấu máy, Sinh tồn và Tạo phòng LAN.
4. Thêm 3 Web Audio SFX (< 150ms) trong `public/js/ui_sfx.js` (`playUiTick`, `playUiMapWhoosh`, `playUiDeployLock`).

**Tech Stack:** HTML5/CSS3 (`clip-path`, `backdrop-filter`, CSS animations), Web Audio API, Playwright (capture 4 map backdrops + E2E verification), Node `node:test`.

## Global Constraints

- Không render cảnh 3D map nặng liên tục phía sau menu Lobby; chỉ render 3D trong `Playing` và `Room 3D character showcase` (nếu đang ở Phòng chờ).
- `startBackgroundMapPreload` giữ `warmupGpu: false` (chỉ preload GLB/BVH nhẹ), GPU compile & mount chỉ chạy cho 1 map được chọn lúc vào trận.
- Mọi ID & `data-*` selector hiện hữu (`#btnBotModeFFA`, `#btnBotModeTDM`, `[data-bot-weapon-rule]`, `[data-bot-view-rule]`, `#botMapGrid .mapThumbCard`, `#btnBotStart`, `#botDiffBtns`, `#botCount`, `#botKills`) phải giữ nguyên để tương thích 100% với các bài E2E hiện có.

---

### Task 1: Chụp 4 ảnh nền `1280×720` WebP sắc nét từ 4 map trong game (`scripts/capture_map_backdrops.py`)

**Files:**
- Create: `scripts/capture_map_backdrops.py`
- Create: `public/assets/map_military_backdrop.webp`
- Create: `public/assets/map_harbor_backdrop.webp`
- Create: `public/assets/map_biolab_backdrop.webp`
- Create: `public/assets/map_desert_backdrop.webp`

- [ ] **Step 1: Write `scripts/capture_map_backdrops.py`**

Khởi động server tạm, mở Chrome headless ở `1280×720` cho từng map (`military`, `harbor`, `biolab`, `desert`), đặt camera góc toàn cảnh đẹp (`setPose`), ẩn HUD, chụp PNG và nén `WebP` (`quality=86`, `<= 120 KB/ảnh`) vào `public/assets/map_<id>_backdrop.webp`.

- [ ] **Step 2: Run script & verify 4 WebP files exist and are crisp (`1280×720`)**

Run: `python3 scripts/capture_map_backdrops.py`
Expected: 4 file `public/assets/map_*_backdrop.webp` kích thước `1280×720`, ~60–130 KB/ảnh.

---

### Task 2: Lightweight Map Backdrop Cross-Fade, Weather FX & 3D Lobby Suspend (`FPS.html`, `fps.css`, `lobby.js`, `scene_manager.js`, `game.js`)

**Files:**
- Modify: `public/FPS.html` (thêm `#lobbyBackdropLayer` với 2 `<img>` cross-fade + `#lobbyWeatherLayer`)
- Modify: `public/css/fps.css` (style `#lobbyBackdropLayer`, cross-fade `0.4s`, hiệu ứng khí hậu `dust/rain/scanline/sand`)
- Modify: `public/js/lobby.js` (hàm `setBackdropMap(mapId)` dùng cho cả Bot hover/click, Survival, LAN Create/Rooms; `selectBotMap` **không** gọi `onSelectSoloMap` ngay khi chọn/hover mà chỉ gọi khi `btnBotStart` bấm vào trận)
- Modify: `public/js/scene_manager.js` & `public/js/game.js` (bỏ qua `R.render(S, cam)` cho map 3D nền khi đang ở Lobby menu trừ khi đang ở Room 3D character preview; giữ `startBackgroundMapPreload({ warmupGpu: false })`)
- Test: `server/tests/test_bot_briefing_ui.mjs`

- [ ] **Step 1: Write failing unit test `server/tests/test_bot_briefing_ui.mjs`**

Kiểm tra helper `getBotMapBriefingMeta(mapId)` trả đủ `title`, `weatherTag`, `desc`, `rangeTag`, `sightTag`, `backdropUrl` (`/assets/map_<id>_backdrop.webp`), `weatherFx` (`dust`/`rain`/`scanline`/`sand`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/tests/test_bot_briefing_ui.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement backdrop cross-fade, weather overlay, and defer 3D build until launch**

- Trong `public/js/lobby_utils.js` (hoặc `room_utils.js`): export `BOT_MAP_BRIEFING_META` và `getBotMapBriefingMeta(mapId)`.
- Trong `public/js/lobby.js`: `selectBotMap(targetMap, triggerLaunch)` cập nhật ngay backdrop + Hero info + UI (`0ms` lag), chỉ gọi `onSelectSoloMap(safeMap)` khi `triggerLaunch === true` hoặc khi bấm `#btnBotStart` (trong lúc nút hiện `ĐANG TRIỂN KHAI...` và mở overlay Loading).
- Trong `public/js/game.js`: khi `engineMode === "idle"` và `!sceneMgr.getRoomPreviewState().active`, không render `S` 3D map nền mỗi frame (tiết kiệm 100% GPU ở sảnh!).

- [ ] **Step 4: Run unit test to verify pass**

Run: `node --test server/tests/test_bot_briefing_ui.mjs`
Expected: PASS.

---

### Task 3: UI SFX (< 150ms) & Refactor `#lobbyBotView` sang "Phòng Tác Chiến" 2 cột (`ui_sfx.js`, `FPS.html`, `fps.css`, `lobby.js`)

**Files:**
- Create: `public/js/ui_sfx.js` (`playUiTick`, `playUiMapWhoosh`, `playUiDeployLock` dùng Web Audio API oscillator/noise < 150ms, tự resume `AudioContext` an toàn)
- Modify: `public/FPS.html:3431-3635` (cấu trúc lại `#lobbyBotView` 2 cột: Header + Left Config Panel 35% + Right Hero Map Preview 65% + 4 thẻ `16:9` + CTA góc dưới phải; sửa `.mapSelectGrid` ở `#lobbySurvivalView` & `#createMapGrid`)
- Modify: `public/css/fps.css` (bảng màu `60-30-10`, Segmented Control cho 6 nút Vũ khí & Góc nhìn, nút `Khó` màu đỏ `#EF4444` khi active, `clip-path` vát góc 45°, corner brackets khi hover thẻ map, gap `14px` cho `.mapSelectGrid`, sweep 4s trên `#btnBotStart`, responsive `< 960px`)
- Modify: `public/js/lobby.js` (cập nhật Hero Map Preview, badge tóm tắt `[TDM • 8v8 • 30 MẠNG]`, text 2 dòng trong `#btnBotStart`, hover map cross-fade + gắn 3 SFX)

- [ ] **Step 1: Create `public/js/ui_sfx.js` & verify syntax**
- [ ] **Step 2: Refactor `#lobbyBotView` HTML & CSS (`60-30-10`, Segmented Control, 2 columns, fix `.mapSelectGrid` clipping)**
- [ ] **Step 3: Wire Hero updates, hover backdrop, Deploy state & SFX in `public/js/lobby.js`**

---

### Task 4: Rebuild Bundle + Chrome E2E Verification (`verify_bot_briefing_e2e.py`)

**Files:**
- Create: `server/tests/verify_bot_briefing_e2e.py`
- Modify: `agents/context.md`

- [ ] **Step 1: Rebuild client & static bundles**

Run: `node scripts/build_client.mjs --skip-glb && node scripts/build_static.mjs`

- [ ] **Step 2: Write & run `server/tests/verify_bot_briefing_e2e.py`**

Kiểm tra trong Chrome (`1280×720`):
- Mở `#btnModePractice` -> `#btnPracticeBots`: xác nhận bố cục 2 cột, **chỉ đúng 1 nút active** trong nhóm Vũ khí và 1 nút active trong nhóm Góc nhìn (không còn 6 nút cùng màu vàng!).
- Hover/click qua 4 thẻ map: xác nhận Hero title/description đổi tức thì, ảnh nền `map_*_backdrop.webp` đổi mượt, 4 thẻ map không bị dính/cắt chữ (`scrollWidth <= clientWidth + 2`).
- Nhấn `#btnBotStart`: xác nhận hiện trạng thái triển khai, build map đã chọn và vào trận `engineMode === 'bots'` với `0` lỗi console/page.

- [ ] **Step 3: Run regression Node tests & update `agents/context.md`**

