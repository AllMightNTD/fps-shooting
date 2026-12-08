# Room Invite Link, 6-Char Room Code, Expiry & Private/Public Join Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable hosts to invite players via a shareable time-limited URL (`?room=<6-char-code>&invite=<token>`, default 30-minute expiry), manage Private (password) vs Public (no password) room visibility, refresh/revoke invite links, and let recipients auto-join from the link or manually enter a 6-char room code/link in the LAN Lobby.

**Architecture:** Generate unique 6-char room codes, cryptographically random `inviteToken`, and `inviteExpiresAt` (`DEFAULT_INVITE_TTL_MS = 30 * 60 * 1000`) inside `server/Room.js` & `server/RoomManager.js`, validating expiry/token on `MSG.ROOM_JOIN` and host-only rotation on `MSG.ROOM_INVITE_REFRESH`. Share pure URL/code parsing & countdown formatting helpers in `public/js/room_utils.js`, wire the Waiting Room invite pill/countdown/copy/refresh controls in `public/js/room.js` + `public/FPS.html`, wire Lobby code/link quick-join & Private/Public labels in `public/js/lobby.js`, and wire `?room=&invite=` auto-join on `MSG.WELCOME` in `public/js/main.js`.

**Tech Stack:** Node.js v22 (`node:test`, `node:crypto`), WebSocket JSON protocol, ES Modules, `esbuild`, Playwright (`chrome`).

## Global Constraints

- **Default Invite Expiry:** `30 minutes` (`1_800_000 ms`), selectable by Host among `[5, 15, 30, 60]` minutes.
- **Private vs Public Semantics:** Room with password = `Riêng tư (Private)` (`hasPassword: true`), without password = `Công khai (Public)` (`hasPassword: false`). A valid, unexpired `inviteToken` bypasses the password prompt when joining via invite link; manual code/list join on a Private room still requires password (`#pwModal`).
- **Security:** Never expose `inviteToken` or `password` in public `getSummary()` / `MSG.ROOM_LIST` broadcasts (`serializeRoom()` exposes `inviteToken` + `inviteExpiresAt` only to joined room members).
- **Bundle Rebuild:** Rebuild `public/dist/` (`node scripts/build_client.mjs --skip-glb`) and `dist-static/` (`node scripts/build_static.mjs`) after client changes.

---

### Task 1: Server Protocol, Room Code, Invite Token & Expiry Validation (`server/protocol.js`, `server/Room.js`, `server/RoomManager.js`, `server/index.js`)

**Files:**
- Modify: `server/protocol.js:55-118`
- Modify: `server/Room.js:12-180,295-360`
- Modify: `server/RoomManager.js:204-270`
- Modify: `server/index.js:178-255`
- Test: `server/tests/test_room_invite_link.mjs` (Create)

**Interfaces:**
- Produces in `server/protocol.js`:
  - `MSG.ROOM_INVITE_REFRESH: "room.inviteRefresh"`
  - `ERR.INVITE_EXPIRED: "INVITE_EXPIRED"`
  - `ERR.INVITE_INVALID: "INVITE_INVALID"`
- Produces in `server/Room.js`:
  - `DEFAULT_INVITE_TTL_MS = 30 * 60 * 1000`
  - `ALLOWED_INVITE_TTL_MINS = [5, 15, 30, 60]`
  - `room.code` (6-char uppercase code), `room.inviteToken`, `room.inviteExpiresAt`, `room.inviteTtlMs`
  - `room.refreshInvite(playerId, ttlMinutes, nowMs)` (host-only, rotates `inviteToken`, updates `inviteExpiresAt`, broadcasts room update)
  - `room.join(session, password, preferredTeam, now, inviteToken)` (validates `inviteToken` + expiry if provided; bypasses `password` when `inviteToken` is valid & active)
- Produces in `server/RoomManager.js`:
  - `findRoomByIdOrCode(idOrCode)`
  - `joinRoom(session, roomIdOrCode, password, preferredTeam, playerName, characterId, inviteToken)`

- [ ] **Step 1: Write failing server unit tests in `server/tests/test_room_invite_link.mjs`**

Test:
1. Created room automatically gets a 6-char `code` (no `0/O/1/I/L`), `inviteToken`, and `inviteExpiresAt === now + 30 * 60 * 1000` (`DEFAULT_INVITE_TTL_MS`); `listRooms()` summary exposes `code` & `hasPassword` without leaking `inviteToken`.
2. Joining a Private (password-protected) room by `roomCode` + valid `inviteToken` succeeds WITHOUT providing `password`.
3. Joining after `now` advances past `inviteExpiresAt` fails with `ERR.INVITE_EXPIRED`.
4. Joining with a tampered `inviteToken` fails with `ERR.INVITE_INVALID`.
5. Host calling `refreshInvite(hostId, 15)` rotates `inviteToken`, sets `inviteExpiresAt = now + 15 * 60 * 1000`, and invalidates the previous token; non-host receives `ERR.NOT_HOST`.
6. Manual join by `roomCode` (no `inviteToken`) on a Private room still enforces `password` (`ERR.WRONG_PASSWORD` if wrong, succeeds if right).

- [ ] **Step 2: Run test to verify failure**

Run: `node --test server/tests/test_room_invite_link.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement protocol, Room, RoomManager, and `server/index.js` WS handler**

- Add `ROOM_INVITE_REFRESH`, `INVITE_EXPIRED`, `INVITE_INVALID` to `server/protocol.js`.
- Update `Room` constructor (`options.code`, `options.inviteTtlMinutes`), `getSummary()` (`code`), `serializeRoom()` (`code`, `inviteToken`, `inviteExpiresAt`, `inviteTtlMs`), `join(..., inviteToken = null)`, and `refreshInvite(playerId, ttlMinutes, now)`.
- Update `RoomManager` to generate collision-free 6-char `code`, support `findRoomByIdOrCode`, pass `inviteToken` in `joinRoom`, and handle `ROOM_INVITE_REFRESH` in `server/index.js`.
- Also include `roomCode` on `ERR.WRONG_PASSWORD` responses if joined via code so client `#pwModal` knows which room to unlock.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --test server/tests/test_room_invite_link.mjs server/tests/test_lan_v2.js server/tests/test_weapon_rule_modes.mjs`
Expected: ALL pass.

---

### Task 2: Pure Invite URL / Code Parser & Countdown Formatter (`public/js/room_utils.js`)

**Files:**
- Modify: `public/js/room_utils.js:115-187`
- Modify: `server/tests/test_room_invite_link.mjs`

**Interfaces:**
- Produces in `public/js/room_utils.js`:
  - `buildRoomInviteUrl({ baseOrigin, pathname = "/FPS.html", roomCode, inviteToken })` -> `http://<origin>/FPS.html?room=AB12CD&invite=<token>`
  - `parseRoomInviteInput(rawInput)` -> `{ roomCode, inviteToken }` (extracts from full URL `?room=...&invite=...`, hash/query, or bare 6-char room code; returns `null` if invalid)
  - `formatInviteRemaining(expiresAtMs, nowMs)` -> `{ expired: boolean, remainingMs: number, label: string, urgent: boolean }` (`"29:45"`, `"Hết hạn"`)
  - `pickShareableOrigin(currentOrigin, lanUrls = [])` -> prefers real LAN IP origin (`http://192.168.x.x:3001`) when `currentOrigin` is `localhost`/`127.0.0.1` and a non-loopback LAN URL exists.

- [ ] **Step 1: Add unit tests for `buildRoomInviteUrl`, `parseRoomInviteInput`, `formatInviteRemaining`, and `pickShareableOrigin` to `server/tests/test_room_invite_link.mjs`**

- [ ] **Step 2: Run test to verify failure**

Run: `node --test server/tests/test_room_invite_link.mjs`

- [ ] **Step 3: Implement helpers in `public/js/room_utils.js` and re-run test**

Run: `node --test server/tests/test_room_invite_link.mjs`
Expected: ALL pass.

---

### Task 3: Waiting Room Invite Controls, Create-Room Private/Public Clarity & Lobby Quick-Join (`public/FPS.html`, `public/css/fps.css`, `public/js/room.js`, `public/js/lobby.js`, `public/js/main.js`)

**Files:**
- Modify: `public/FPS.html` (Room invite pill + TTL select + copy/refresh buttons; Create-room Private/Public label; Lobby code/link input bar)
- Modify: `public/css/fps.css` (mirror room invite pill & lobby code bar styles)
- Modify: `public/js/room.js` (render room code, Public/Private badge, live 1s invite expiry countdown, copy link with `pickShareableOrigin` + toast, host TTL change & refresh button)
- Modify: `public/js/lobby.js` (render `[Riêng tư]` / `[Công khai]` + room code in room list, wire `#lobbyCodeInput` + `#btnJoinByCode` using `parseRoomInviteInput`, expose `joinRoomByInvite({ roomCode, inviteToken })` & `promptPasswordForRoom(roomIdOrCode)`)
- Modify: `public/js/main.js` (parse `location.search` on startup, clean URL via `history.replaceState`, auto-join on `MSG.WELCOME` when not resumed, handle `ERR.WRONG_PASSWORD` / `ERR.INVITE_EXPIRED` / `ERR.INVITE_INVALID`)

**Interfaces:**
- Consumes: `buildRoomInviteUrl`, `parseRoomInviteInput`, `formatInviteRemaining`, `pickShareableOrigin` from `/js/room_utils.js`.
- Produces:
  - Waiting Room UI: `#roomInviteBar` (`#roomCodeBadge`, `#roomVisibilityBadge`, `#roomInviteTimer`, `#roomInviteTtl`, `#btnCopyInvite`, `#btnRefreshInvite`).
  - Lobby UI: `#lobbyCodeInput`, `#btnJoinByCode` + Create-Room helper hint `#createPwVisibilityHint` toggling `"🌐 Công khai (Public)"` vs `"🔒 Riêng tư (Private)"` live as user types password.

- [ ] **Step 1: Add UI markup & styles in `public/FPS.html` and `public/css/fps.css`**

- [ ] **Step 2: Implement Waiting Room invite bar, live countdown, copy & refresh in `public/js/room.js`**

- [ ] **Step 3: Implement Private/Public badges, Lobby code/link quick-join, and URL auto-join in `public/js/lobby.js` & `public/js/main.js`**

- [ ] **Step 4: Run syntax check & Node test suite**

Run:
```bash
node --check server/protocol.js server/Room.js server/RoomManager.js server/index.js public/js/room_utils.js public/js/room.js public/js/lobby.js public/js/main.js
node --test server/tests/test_room_invite_link.mjs server/tests/test_room_ui_state.mjs server/tests/test_lan_v2.js server/tests/test_weapon_rule_modes.mjs
```

---

### Task 4: Rebuild Bundles & Run Playwright Chrome E2E Verification

**Files:**
- Create: `server/tests/verify_room_invite_e2e.py`
- Rebuild: `public/dist/*`, `dist-static/*`

- [ ] **Step 1: Rebuild client & static bundles**

Run:
```bash
node scripts/build_client.mjs --skip-glb
node scripts/build_static.mjs
```

- [ ] **Step 2: Write and run `server/tests/verify_room_invite_e2e.py` with two headless Chrome browser contexts (Host + Guest)**

Verify end-to-end:
1. Host creates a **Private (password)** room -> `#roomCodeBadge` displays 6-char code, `#roomVisibilityBadge` shows `Riêng tư`, `#roomInviteTimer` counts down from `30:00`, and invite URL contains `?room=<code>&invite=<token>`.
2. Guest opens that invite URL directly -> auto-joins Host's Private room without password prompt (`#screenRoom` visible, both players in roster).
3. Host clicks **"Làm mới link"** -> `inviteToken` changes; a second Guest opening the **old** invite URL receives `"Link mời không hợp lệ"` error in Lobby and is NOT admitted.
4. Guest entering the 6-char code manually in `#lobbyCodeInput` on a Private room triggers `#pwModal` -> entering the password joins successfully.

- [ ] **Step 3: Restart live server daemon on port 3001 & update `agents/context.md`**

