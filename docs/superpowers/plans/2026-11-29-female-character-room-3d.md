# Multi-Character (`Vanguard` / `Valkyrie`) & 3D Squad Waiting Room Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Export an optimized Mixamo-ready FBX from `modern_tactical_female_character.glb`, add `swat` (`Vanguard`) / `female` (`Valkyrie`) selection across Lobby, Bots, and LAN 20Hz networking, upgrade `#screenRoom` into a 3D Character Podium + Squad Lobby layout on the live selected 3D map, and assemble `soldier_female.glb` upon Mixamo `idle.fbx` delivery.

**Architecture:** Canonical character metadata (`CHARACTER_IDS`, `normalizeCharacterId`, `bit 5` snapshot encoding) lives in dependency-free `server/protocol.js` (auto-bundled to `dist-static/js/protocol.js`). `iff_system.js` keeps one WebGL shader program (`soldier_iff_pbr_v1`) with `clothStrength: 0` for `female` to protect skin/hair/camo while keeping Fresnel enemy rims and `TeamColor` ally armband/belt patches. `#screenRoom` overlays a live 3D podium showcase inside `scene_manager.js` (`roomShowcaseGroup`) on the active map without creating a second WebGL context.

**Tech Stack:** Blender 5.3 headless Python (`bpy`), Node.js 22+ ESM + WebSocket (`ws`), Three.js r128, Playwright Chrome WebGL E2E.

**Spec:** [docs/superpowers/specs/2026-11-29-female-character-room-3d-design.md](file:///d:/FPS/fps-shooting/docs/superpowers/specs/2026-11-29-female-character-room-3d-design.md)

## Global Constraints
- Shared hitbox & eye heights (`SOLDIER_SCALE_XZ = 1.15`, `SOLDIER_SCALE_Y = 1.09`, `PLAYER_RADIUS = 0.50`, `EYE_HEIGHT_* = 1.84 / 1.18 / 0.45`) in `public/js/spawn_rules.js` stay identical for `swat` and `female`.
- Single WebGL shader program cache key `soldier_iff_pbr_v1` in `public/js/iff_system.js` (`0` shader recompiles when mixing `swat` & `female`); `female` cloth recolor disabled (`clothStrength = 0`).
- Keep 20Hz snapshot tuple length at 17 elements (`Server` <-> `Client`); encode `characterId` in bit `5` (`32`) of `st` (`row[9]`).
- Keep zero external runtime dependencies in `server/` and shared modules; validate/whitelist `characterId` server-side (`"swat"` | `"female"`).
- Preserve all legacy `#screenRoom` DOM IDs (`#roomTitle`, `#roomMeta`, `#roomTeamCols`, `#roomFfaCol`, `#teamAList`, `#teamBList`, `#ffaList`, `#roomSetMap`, `#roomSetMode`, `#roomSetKills`, `#roomSetTime`, `#roomSetMax`, `#roomSetPassword`, `#roomSetSolo`, `#btnSaveRoomSettings`, `#btnRoomSwitchTeam`, `#btnRoomReady`, `#btnRoomStart`, `#btnRoomLeave`, `#roomChatLog`, `#roomChatInput`, `#btnRoomChatSend`, `#roomCountdown`).
- Render `#screenRoom` 3D showcase inside the main `scene_manager.js` renderer; never instantiate a second WebGL context.
- Retain shared FPP gloved arms `model/dist/fps_arms.glb` for both characters.

## Review Focus
1. **Texture/skin tinting leak on `female`:** `computeIffUniformValues({ relation, enemyColor, rimStrength, mapId, characterId: "female" })` must keep `clothStrength === 0` for both `ally` and `enemy` so skin/blonde hair are never tinted Navy or Wolf-Grey.
2. **Untrusted/malformed `characterId` from WS client:** `normalizeCharacterId(raw)` and `Room.setCharacter` / `RoomManager.handleHello` / `joinRoom` / `createRoom` must reject objects, XSS strings, and unknown IDs to `"swat"` without throwing.
3. **Missing `soldier_female.glb` during Phase 1 or offline failure:** `asset_loader.js` and `remote_players.js` must fall back cleanly to `swat` prototype without console/page errors or undefined mesh crashes when `characterId === "female"` before Phase 2 or when `soldier_female.glb` fails to load.
4. **Mid-room character swap before match & across rematches:** Updating `characterId` via `MSG.ROOM_CHARACTER` in `WAITING` must immediately refresh `#screenRoom` podium + roster badge, propagate into `MATCH_START`, and rebuild `remotePlayers` avatar mesh if `av.characterId !== pose.characterId`.
5. **Memory leak / camera lock when exiting `#screenRoom`:** Switching `#screenRoom` -> `MATCH_START`, `#screenRoom` -> `#screenLobby`, or `#screenEnding` -> `#screenRoom` must detach/hide `roomShowcaseGroup` cleanly, reset shadow dirtiness, and release `lobbyOrbitManualLock` when returning to Main Lobby.

---

### Task 1 (Phase 1): Parameterize Prep Script & Export Mixamo-Ready `female_ready_for_rig.fbx`

**Files:**
- Modify: `scripts/blender/prep_fsb_for_rig.py:1-42,151-279`
- Generate: `model/assets/female_ready_for_rig.fbx`, `model/assets/female_ready_for_rig.glb`, `model/assets/female_textures/female_basecolor.png`
- Test: `model/tests/test_weapon_assets.py` (or dedicated assertion in existing Python test suite checking `female_ready_for_rig.glb` bounds/tris/single-mesh cleanly when present)

**Interfaces:**
- Consumes: `modern_tactical_female_character.glb` (`3` meshes, `282,187` tris, `2048px` texture)
- Produces: Parameterized `prep_fsb_for_rig.py` CLI (`--mesh-name`, `--mat-name`, `--tex-prefix`) and clean A-pose FBX `model/assets/female_ready_for_rig.fbx` (`~26k–28k` tris, `1.76m` tall, feet `Z=0`, facing `-Z`, `1024px` PNG `female_basecolor.png`, `doubleSided` disabled)

- [ ] **Step 1: Add unit test verifying Blender prep argument/config helper or generated `female_ready_for_rig.glb` constraints**

Write a lightweight test in `model/tests/test_character_prep.py` verifying `female_ready_for_rig.glb` (after generation) has single mesh (`<= 30,000` tris), height `1.74..1.78m`, feet near `Z=0`, and material named `"Female_Operator_PBR"`.

- [ ] **Step 2: Run test to verify it fails before export**

Run: `uv run --offline --with numpy --with pillow python -m unittest model/tests/test_character_prep.py`
Expected: FAIL (`FileNotFoundError` / missing `female_ready_for_rig.glb`).

- [ ] **Step 3: Parameterize `prep_fsb_for_rig.py` and run Blender 5.3 export**

Add CLI flags `--mesh-name` (default `"FSB_Soldier"`), `--mat-name` (default `"FSB_Operator_PBR"`), `--tex-prefix` (default `"fsb"`), and ensure `mat.use_backface_culling = True` + clean node links for albedo/MR/normal so `282,187` tris collapse cleanly to `~27,500` tris (`1024px`). Keep default flags 100% backward compatible for `fsbfor_games.glb`.

Run: `"C:\Program Files\Blender Foundation\Blender 5.3\blender.exe" --background --python scripts/blender/prep_fsb_for_rig.py -- --input modern_tactical_female_character.glb --out-fbx model/assets/female_ready_for_rig.fbx --out-glb model/assets/female_ready_for_rig.glb --tex-dir model/assets/female_textures --mesh-name Female_Soldier --mat-name Female_Operator_PBR --tex-prefix female --target-tris 27500 --tex-size 1024`
Expected: Outputs `female_ready_for_rig.fbx`, `female_ready_for_rig.glb`, and `female_textures/female_basecolor.png`; summary shows height `1.7600 m`, `<= 28,000` tris.

- [ ] **Step 4: Run test & visual check on `female_ready_for_rig.glb` to verify clean silhouette**

Run: `uv run --offline --with numpy --with pillow python -m unittest model/tests/test_character_prep.py`
Expected: PASS. Render 1 quick check PNG to verify decimated textures/face/hair stay crisp without holes.

- [ ] **Step 5: Stage ready-for-Mixamo export verification note (no commit unless desired)**

Confirm `model/assets/female_ready_for_rig.fbx` exists and is `< 10 MB`.

---

### Task 2 (Phase 1): Shared Character Catalog, 20Hz Bitflag Wire Protocol & LAN Server State

**Files:**
- Modify: `server/protocol.js:37-174`
- Modify: `server/RoomManager.js:57-210`
- Modify: `server/Room.js:93-330`
- Modify: `server/Match.js:637-682`
- Modify: `server/index.js:184-260`
- Test: `server/tests/test_lan_v2.js`, `server/tests/test_character_sync.mjs`

**Interfaces:**
- Produces in `server/protocol.js`:
  - `MSG.ROOM_CHARACTER = "room.character"`
  - `CHARACTER_IDS = Object.freeze(["swat", "female"])`
  - `CHARACTER_META` (`swat`: `{ id: "swat", code: 0, callsign: "VANGUARD", label: "SWAT Nam", clothRecolor: true, glbPath: "/model/dist/soldier.glb?v=20261129" }`, `female`: `{ id: "female", code: 1, callsign: "VALKYRIE", label: "Nữ Đặc Nhiệm", clothRecolor: false, glbPath: "/model/dist/soldier_female.glb?v=20261129" }`)
  - `normalizeCharacterId(raw) -> "swat" | "female"`
  - `getCharacterMeta(raw) -> CHARACTER_META.swat | CHARACTER_META.female`
  - Updated `unpackSnapshot` reading `characterId: (st & 32) ? "female" : "swat"`
- Produces in `server/Room.js`:
  - `player.characterId` initialized from `session.characterId` (`normalizeCharacterId`), serialized in `serializeRoom()`, mutable in `WAITING` via `room.setCharacter(playerId, characterId)` -> broadcasts `ROOM_UPDATE`

- [ ] **Step 1: Write failing Node test `server/tests/test_character_sync.mjs`**

Test `normalizeCharacterId` happy/unhappy paths (`"female"`, `"<script>"`, `null`, `123`), `Match.buildSnapshot` encoding `st & 32` while preserving 17-element tuple length, `unpackSnapshot` decoding `characterId`, `RoomManager.handleHello` / `createRoom` / `joinRoom` preserving `characterId`, and `Room.setCharacter` enforcing `ROOM_STATE.WAITING` + broadcasting update.

- [ ] **Step 2: Run test to verify it fails**

Run: `"C:\Program Files\nodejs\node.exe" --test server/tests/test_character_sync.mjs`
Expected: FAIL (`normalizeCharacterId` undefined).

- [ ] **Step 3: Implement `protocol.js`, `RoomManager.js`, `Room.js`, `Match.js`, and `server/index.js`**

- In `server/protocol.js`: define `CHARACTER_IDS`, `CHARACTER_META`, `normalizeCharacterId`, `getCharacterMeta`, `MSG.ROOM_CHARACTER`, and decode `st & 32` in `unpackSnapshot`.
- In `server/Match.js`: add `(p.characterId === "female" ? 32 : 0)` to `st` in `buildSnapshot()`.
- In `server/RoomManager.js`: sanitize `session.characterId = normalizeCharacterId(msg.characterId)` in `handleHello` (update on non-resumed hello and optional field on create/join/quick if provided).
- In `server/Room.js`: attach `characterId: normalizeCharacterId(session.characterId)` in `join()`, include in `serializeRoom()`, implement `setCharacter(playerId, rawCharId)` strictly allowed in `ROOM_STATE.WAITING`.
- In `server/index.js`: route `case MSG.ROOM_CHARACTER:` to `room.setCharacter(session.id, msg.characterId)`.

- [ ] **Step 4: Run `test_character_sync.mjs` and `test_lan_v2.js` to verify pass**

Run: `"C:\Program Files\nodejs\node.exe" --test server/tests/test_character_sync.mjs && "C:\Program Files\nodejs\node.exe" server/tests/test_lan_v2.js`
Expected: PASS (`0` failures).

---

### Task 3 (Phase 1): Multi-Character Support in `iff_system.js`, `asset_loader.js`, `remote_players.js`, `bot_ai.js`, and `game.js`

**Files:**
- Modify: `public/js/iff_system.js:150-240`
- Modify: `public/js/asset_loader.js:55-70,185-285,510-655`
- Modify: `public/js/remote_players.js:127-148,220-355,600-755`
- Modify: `public/js/bot_ai.js:230-385,1036-1099`
- Modify: `public/js/game.js:1460-1560,1760-1880`
- Modify: `public/js/net.js:42-200` (send persisted `getCharacterIdFn()` in `MSG.HELLO` + expose helper cleanly)
- Test: `server/tests/test_iff_system.mjs`, `server/tests/test_soldier_anim.mjs`, `server/tests/test_character_sync.mjs`

**Interfaces:**
- Consumes: `CHARACTER_IDS`, `CHARACTER_META`, `normalizeCharacterId` from `/js/protocol.js`
- Produces:
  - `computeIffUniformValues(opts = {})`: checks `opts.characterId === "female"` -> overrides `clothStrength: 0`, `clothRgb: [0,0,0]`, `clothLumaGain: 1.0` while preserving Fresnel rim + hero fill.
  - `assetLoader.getPrototypes(characterId)`: backward-compatible (`getPrototypes()` with no arg returns `{ ...swatProto }` + `characters` map); `mountCharacterGltf(characterId, gltf)` hydrates `characterProtos[characterId]` and gracefully skips missing `soldier_female.glb` without throwing.
  - `assetLoader.getSoldierBodyMats(characterId)`: returns `{ ally, enemy, protectedAlly, protectedEnemy, protected }` for requested character (falling back to `swat` if not loaded).
  - `remoteMgr.buildSoldierVisual(team, playerId, relation, characterId)` + `updateRemotePlayers` detects `av.characterId !== nextCharId` and rebuilds avatar cleanly.
  - `bot_ai.js`: assigns alternating `characterId` (`i % 2 === 1 ? "female" : "swat"`) to bots and echoes `human.characterId` from `config.humanCharacterId` / `syncHumanState({ ..., characterId })` into `buildSnapshot()`.

- [ ] **Step 1: Add failing tests for `female` IFF recolor suppression, `decodeSnapshot` fallback, and bot `characterId` alternating distribution**

Append tests to `server/tests/test_iff_system.mjs` (`clothStrength === 0` when `characterId: "female"` across both `ally` and `enemy`), `server/tests/test_character_sync.mjs` (`bot_ai` alternates `swat`/`female` and forwards `humanCharacterId`), and `server/tests/test_soldier_anim.mjs` (`createRemotePlayersManager` fallback to `swat` when `female` prototype missing and rebuild trigger when `characterId` switches).

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `"C:\Program Files\nodejs\node.exe" --test server/tests/test_iff_system.mjs server/tests/test_character_sync.mjs server/tests/test_soldier_anim.mjs`
Expected: FAIL on new assertions.

- [ ] **Step 3: Implement updates in `iff_system.js`, `asset_loader.js`, `remote_players.js`, `bot_ai.js`, `net.js`, and `game.js`**

- In `public/js/iff_system.js`: inside `computeIffUniformValues`, resolve `const charMeta = getCharacterMeta(opts.characterId);`; when `!charMeta.clothRecolor`, set `clothStrength = 0` (`clothRgbSrgb` unchanged/unused when strength `0`).
- In `public/js/asset_loader.js`: store `characterEntries = { swat: { root, anims, bodyMats, textures }, female: ... }`. `loadAllSharedModelsAsync` loads `/model/dist/soldier.glb?v=20261129` (swat) and attempts `/model/dist/soldier_female.glb?v=20261129` (`try/catch` warning only when HTTP 404 in Phase 1). Keep `getPrototypes()` returning `swat` defaults plus `getPrototypes(charId)` & `getSoldierBodyMats(charId)` resolved via fallback chain `charId -> swat`. Also handle `characterEntries.female` team patches at armband/belt (`head_team_iff` excluded or armband-only).
- In `public/js/remote_players.js`: accept optional `getCharacterBodyMats(charId)` or read per-character mats via `getSoldierBodyMats(charId)`; track `av.characterId` and rebuild avatar if `pose.characterId` changes; pass `characterId` into `createRemoteAvatar` and `buildSoldierVisual`.
- In `public/js/bot_ai.js`: assign `characterId: i % 2 === 1 ? "female" : "swat"` on bots, set `human.characterId = normalizeCharacterId(cfg.characterId || cfg.humanCharacterId)`, propagate `p.characterId` in `buildSnapshot()`.
- In `public/js/net.js` & `public/js/game.js`: include persisted `characterId` in `MSG.HELLO`, `startBotMatch`, `applySnapshot`, and `rebuildAvatar` paths.

- [ ] **Step 4: Run Node test suites to verify pass**

Run: `"C:\Program Files\nodejs\node.exe" --test server/tests/test_*.mjs && "C:\Program Files\nodejs\node.exe" server/tests/test_lan_v2.js`
Expected: PASS (`0` failures).

---

### Task 4 (Phase 1): 3D Showcase Podium Inside `scene_manager.js` Over Active Map Backdrop

**Files:**
- Modify: `public/js/scene_manager.js:80-115,348-395,720-760,925-1017`
- Modify: `public/js/remote_players.js` (reuse `buildSoldierVisual` / `attachWeaponToRig` / `update` cleanly for preview rig or export standalone mixer update)
- Test: `server/tests/test_room_3d_preview.mjs` (unit verification of state/clean-disposal/single-context/orbit-lock contracts)

**Interfaces:**
- Consumes: `assetLoader.getPrototypes(charId)`, `remoteMgr.buildSoldierVisual`, `remoteMgr.attachWeaponToRig`
- Produces on `sceneMgr`:
  - `setRoomPreviewState({ active, characterId = "swat", mapId = activeMapId, yawOffset = 0 })`
  - `rotateRoomPreview(deltaRad)` (for drag-to-rotate model in Room left column)
  - `updateRoomPreview(dt)` (called inside `game.js` idle render loop to step preview mixer `idle` + glow ring pulse without allocating per frame)
  - `getRoomPreviewState() -> { active, characterId, mapId, yawOffset, hasMesh }`

- [ ] **Step 1: Write unit test checking `computeRoomPreviewPlacement(cam, distance, leftNdcX)` math & preview toggle contracts**

Create pure helper `computeRoomPreviewPose(camPosition, camQuaternion, forwardDist = 3.0, lateralShift = -0.78, yDrop = -0.92)` exported from `public/js/scene_manager.js` (or `public/js/room_preview_math.js` zero-Three dependency if easier for Node tests), and assert right/down placement + cleanup contract in `server/tests/test_room_3d_preview.mjs`.

- [ ] **Step 2: Run test to verify it fails**

Run: `"C:\Program Files\nodejs\node.exe" --test server/tests/test_room_3d_preview.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement `roomShowcaseGroup` + hologram ring + drag-rotation inside `public/js/scene_manager.js` and tick in `public/js/game.js`**

- Build lazy 1-time hologram floor disc (`RingGeometry` + subtle `CylinderGeometry` using `#2f80ff` / `--amber` additive accent matching project palette).
- When `setRoomPreviewState({ active: true, characterId })` triggers while `engineMode === "idle"`, position `roomShowcaseGroup` smoothly on a clean flat vantage point on `military` (`(0, 0, -28)` facing slightly angled plaza) or `harbor` (`(0, 0, 10)`) with `lobbyOrbitManualLock = true` and camera offset cleanly so the character sits at left `36%` of viewport (`screen X ~ -0.45`) while center-right leaves clear backdrop of the active 3D map!
- Attach `buildSoldierVisual("A", "__room_preview__", "ally", characterId)` + `m416WorldProto` clone on `weaponPivot` playing `idle` animation.
- Dispose previous character mesh cleanly on switch or when leaving `#screenRoom` (`active: false`) / starting match; never create a second `WebGLRenderer`.

- [ ] **Step 4: Run Node tests to verify pass**

Run: `"C:\Program Files\nodejs\node.exe" --test server/tests/test_room_3d_preview.mjs server/tests/test_*.mjs`
Expected: PASS.

---

### Task 5 (Phase 1): Upgrade Lobby Operator Selector & Demo-Matched 3D Waiting Room UI (`#screenRoom`)

**Files:**
- Modify: `public/FPS.html` (Top HUD character pill in `#screenLobby`, `#screenRoom` layout/CSS matching demo + project color tokens, bottom-left character switcher in `#screenRoom`)
- Modify: `public/js/lobby.js` (persist `fpsCharacter` in `localStorage`, send selected `characterId` on `ROOM_CREATE` / `ROOM_JOIN` / `ROOM_QUICK` & expose `getCharacterId()` / `setCharacterId()`)
- Modify: `public/js/room.js` (render left column `NHÂN VẬT ĐÃ CHỌN`, 2-column TDM with empty `+ TRỐNG` slots up to `maxPlayers/2` (capped clean display + scroll) & FFA mode tab, character badge `[VANGUARD]`/`[VALKYRIE]`, host quick `[Đấu Đội]/[Đấu Đơn]` + size pills `[5v5]/[8v8]/[9v9]` synced with `#roomSet*`, collapsible Settings drawer keeping all legacy IDs intact, live map thumbnail card, chat box, drag canvas pointer on left column, bottom-left character toggle sending `MSG.ROOM_CHARACTER`)
- Test: `server/tests/test_room_ui_state.mjs` & `server/tests/test_lan_v2.js`

**Interfaces:**
- Preserves ALL existing `#screenRoom` DOM IDs (`#roomTitle`, `#roomMeta`, `#roomTeamCols`, `#roomFfaCol`, `#teamAList`, `#teamBList`, `#ffaList`, `#roomSetMap`, `#roomSetMode`, `#roomSetKills`, `#roomSetTime`, `#roomSetMax`, `#roomSetPassword`, `#roomSetSolo`, `#btnSaveRoomSettings`, `#btnRoomSwitchTeam`, `#btnRoomReady`, `#btnRoomStart`, `#btnRoomLeave`, `#roomChatLog`, `#roomChatInput`, `#btnRoomChatSend`, `#roomCountdown`, `#roomError`).
- Adds: `#lobbyCharPicker` / `[data-char-select]`, `#roomCharStage`, `#roomSelectedCharName`, `#roomBtnToggleChar`, `#roomModeBtnTDM`, `#roomModeBtnFFA`, `#roomSizeQuickBar`, `#roomMapThumbImg`, `#roomMapThumbName`, `#roomSettingsPopover`.

- [ ] **Step 1: Write failing test checking room slot padding + character sync helpers**

Export pure helper `buildRoomRosterSlots(players, maxPlayers, isTdm)` in `public/js/room_utils.js` returning exact team counts, filled rows, and `+ TRỐNG` placeholder count per column (capped smoothly when `maxPlayers > 10` with scroll). Write failing assertions in `server/tests/test_room_ui_state.mjs`.

- [ ] **Step 2: Run test to verify it fails**

Run: `"C:\Program Files\nodejs\node.exe" --test server/tests/test_room_ui_state.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement `#screenRoom` demo-style 3D layout & styles in `public/FPS.html`, `public/js/room_utils.js`, `public/js/room.js`, `public/js/lobby.js`, and wire in `public/FPS.html` module script**

- Use project dark navy glass tokens (`#070c11`, `rgba(11,18,26,0.88)`, `--amber #f0b429`, `#2f80ff`, `#ff4d2e`), Chakra Petch display headers, subtle tactical corner accents, and semi-transparent vignette (`background: linear-gradient(90deg, rgba(5,10,16,0.18) 0%, rgba(5,10,16,0.28) 40%, rgba(5,10,16,0.68) 100%)`) so the live 3D map & left-side 3D character podium shine cleanly without obscuring map detail.
- Wire drag-to-rotate pointer handler on `#roomCharStage` (transparent left drop zone) -> `game.rotateRoomPreview(dx * 0.01)`.
- Wire bottom-left `NHÂN VẬT` / `ĐỔI NHÂN VẬT` button + Lobby picker to `localStorage("fpsCharacter")` + `net.send(MSG.ROOM_CHARACTER, { characterId })`.
- Update `room.js` to sync `#roomMapThumbImg` (`/assets/map_military_thumb.webp` or `/assets/map_harbor_thumb.webp`), quick host buttons `[Đấu Đội]/[Đấu Đơn]` and `[5v5]/[8v8]`, collapsible `#roomSettingsPopover` keeping all `#roomSet*` controls active, and call `setRoomPreviewState` on room open/update/leave/start!

- [ ] **Step 4: Run all Node unit + LAN E2E tests & live Chrome screenshot inspection of Phase 1**

Run:
`"C:\Program Files\nodejs\node.exe" --test server/tests/test_*.mjs`
`"C:\Program Files\nodejs\node.exe" server/tests/test_lan_v2.js`
`"C:\Program Files\nodejs\node.exe" scripts/build_static.mjs --out dist-static`
Plus Playwright capture of Lobby Picker + `#screenRoom` (TDM & FFA) on both `military` & `harbor` 3D maps to visually verify left 3D model, map background, team columns, and project color tone.

---

### Task 6 (Phase 2 — After User Provides Mixamo `idle.fbx`): Build `soldier_female.glb` & Complete Final Integration Verification

**Files:**
- Input from user: `model/assets/female_anims/idle.fbx` (Mixamo Auto-Rigged "With Skin")
- Modify: `scripts/blender/build_fsb_anims.py` (parameterize `--base-fbx`, `--prep-glb`, `--tex-dir`, `--tex-prefix`, `--patch-placement armband`, `--out-glb`, `--out-bundle`, `--bundle-key`)
- Generate: `model/dist/soldier_female.glb`, `model/dist/soldier_female.bundle.js`
- Modify (if shoulder/arm offsets differ noticeably on slender female rig): `public/js/remote_players.js`, `public/js/asset_loader.js`, `agents/context.md`, `README.md`
- Test: `model/tests/test_character_prep.py` (extend with `soldier_female.glb` joints/clips/weapon_mount checks), `server/tests/test_soldier_anim.mjs`, `verify_swat_states_e2e.py`, Playwright dual-character Showcase + 3-weapon live Chrome test

**Interfaces:**
- Consumes: `model/assets/female_anims/idle.fbx` + existing 9 FBX clips in `model/assets/fsb_anims/` + `model/assets/female_ready_for_rig.glb` + `model/assets/female_textures/female_basecolor.png`
- Produces: `model/dist/soldier_female.glb` (`41` Mixamo joints, `10` clips, `~27.5k` tris, `1024px` PNG, `"Female_Operator_PBR"`, armband/belt `TeamColor`, `weapon_mount`) and updated `dist-static/`.

- [ ] **Step 1: Extend Blender & Python tests for `soldier_female.glb` (`10` clips, `41` joints, `weapon_mount`, `"Female_Operator_PBR"`)**
- [ ] **Step 2: Generalize `build_fsb_anims.py` and run Mixamo female rig + 10-clip bake**

Run: `"C:\Program Files\Blender Foundation\Blender 5.3\blender.exe" --background --python scripts/blender/build_fsb_anims.py -- --anims-dir model/assets/fsb_anims --base-fbx model/assets/female_anims/idle.fbx --prep-glb model/assets/female_ready_for_rig.glb --tex-dir model/assets/female_textures --tex-prefix female --mat-name Female_Operator_PBR --patch-placement armband --out-glb model/dist/soldier_female.glb --out-bundle model/dist/soldier_female.bundle.js --bundle-key soldier_female --tex-size 1024`

- [ ] **Step 3: Visually inspect `female` in `#screenRoom` 3D Podium & in-match 3 weapons (`M416`, `Glock-17`, `AWM`) + 4-way crouch**

Verify zero weapon stretching/clipping, preserved natural skin/blonde hair, enemy red/yellow/purple Fresnel outline clarity, and zero console/page errors in Chrome WebGL. Adjust `remote_players.js` offsets per `characterId` only if needed.

- [ ] **Step 4: Run complete final verification (`test_*.mjs`, `test_lan_v2.js`, `model/tests`, `verify_swat_states_e2e.py`, `build_static.mjs`), OWASP check, and update `README.md` + `agents/context.md`**
