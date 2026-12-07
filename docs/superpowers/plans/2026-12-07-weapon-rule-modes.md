# Optional Weapon-Rule Modes: Súng ngắm (AWM) & Đấu dao Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add two optional combat rules — **Súng ngắm (AWM)** (`SNIPER`: players & bots can only use AWM `[3]` + Knife `[4]`) and **Đấu dao** (`KNIFE`: players & bots can only use Knife `[4]`) — as an orthogonal `weaponRule` (`ALL | SNIPER | KNIFE`) usable with both **TDM** and **FFA** across **LAN Multiplayer** and **Offline Bot AI**, with HUD slot filtering, spawn auto-equip, and server/client enforcement.

**Architecture:** `server/weapons.js` defines the single source of truth `WEAPON_RULE` (`ALL`, `SNIPER`, `KNIFE`), allowed slot lists, default spawn weapon, and validation helpers imported by server (`Room.js`, `Match.js`, `RoomManager.js`) and client (`combat.js`, `game.js`, `hud_ui.js`, `bot_ai.js`, `lobby.js`, `room.js`). Server `Match` and `bot_ai` enforce `weaponRule` on spawn, `switchWeapon`, and `fire`; Client `combat.js`/`game.js`/`hud_ui.js` auto-equip the mode's default weapon, hide locked HUD slot pills, and restrict `1-4`/`Q`/scroll wheel to allowed slots.

**Tech Stack:** Node.js v22 (`node:test`), ES Modules shared between Node & Browser, WebSocket protocol (`server/protocol.js`), Playwright E2E (`python3`).

## Global Constraints

- **Orthogonal Weapon Rule (`ALL | SNIPER | KNIFE`):** Combines cleanly with both `TDM` and `FFA` across LAN rooms and Bot matches without duplicating scoring/team logic.
- **Strict Enforcement:**
  - `ALL`: slots `[1, 2, 3, 4]`, spawn default `"m416"`.
  - `SNIPER`: slots `[3, 4]` (`"sniper"` + `"knife"`), spawn default `"sniper"`. Disallows `"m416"` and `"pistol"` in `switchWeapon`, `fire`, scroll wheel, and `Q` (`switchPrev`).
  - `KNIFE`: slots `[4]` (`"knife"` only), spawn default `"knife"`. Disallows all firearms.
- **Standard Combat Balance:** Keep `100 HP`, standard AWM ballistics/damage, and standard Valorant Knife LMB/RMB/Backstab damage & speeds.

---

### Task 1: Shared `WEAPON_RULE` Config, Room Serialization & Server Match Authority

**Files:**
- Modify: `server/weapons.js:53-55,132-178`
- Modify: `server/Room.js:1-129,187-190,336-376`
- Modify: `server/RoomManager.js:258-280`
- Modify: `server/Match.js:21-31,106-155,334-360,413-440`
- Create: `server/tests/test_weapon_rule_modes.mjs`

**Interfaces:**
- Produces in `server/weapons.js`:
  - `WEAPON_RULE = Object.freeze({ ALL: "ALL", SNIPER: "SNIPER", KNIFE: "KNIFE" })`
  - `WEAPON_RULE_META` (`label`, `shortLabel`, `allowedSlots`, `defaultWeaponId`)
  - `normalizeWeaponRule(raw) -> "ALL" | "SNIPER" | "KNIFE"`
  - `getAllowedSlotsForRule(rule) -> readonly number[]`
  - `getDefaultWeaponForRule(rule) -> "m416" | "sniper" | "knife"`
  - `isWeaponAllowedForRule(weaponOrId, rule) -> boolean`

- [ ] **Step 1: Write failing tests in `server/tests/test_weapon_rule_modes.mjs`**

Create `server/tests/test_weapon_rule_modes.mjs`:
```js
import test from "node:test";
import assert from "node:assert/strict";

import {
  WEAPON_RULE,
  normalizeWeaponRule,
  getAllowedSlotsForRule,
  getDefaultWeaponForRule,
  isWeaponAllowedForRule,
  FLAG,
} from "../weapons.js";
import { ERR, GAME_MODE } from "../protocol.js";
import { RoomManager } from "../RoomManager.js";

test("WEAPON_RULE helpers normalize and restrict slots & weapons for SNIPER and KNIFE", () => {
  assert.equal(normalizeWeaponRule("SNIPER"), WEAPON_RULE.SNIPER);
  assert.equal(normalizeWeaponRule("knife"), WEAPON_RULE.KNIFE);
  assert.equal(normalizeWeaponRule("invalid"), WEAPON_RULE.ALL);

  assert.deepEqual(getAllowedSlotsForRule(WEAPON_RULE.ALL), [1, 2, 3, 4]);
  assert.deepEqual(getAllowedSlotsForRule(WEAPON_RULE.SNIPER), [3, 4]);
  assert.deepEqual(getAllowedSlotsForRule(WEAPON_RULE.KNIFE), [4]);

  assert.equal(getDefaultWeaponForRule(WEAPON_RULE.ALL), "m416");
  assert.equal(getDefaultWeaponForRule(WEAPON_RULE.SNIPER), "sniper");
  assert.equal(getDefaultWeaponForRule(WEAPON_RULE.KNIFE), "knife");

  assert.equal(isWeaponAllowedForRule("sniper", WEAPON_RULE.SNIPER), true);
  assert.equal(isWeaponAllowedForRule("knife", WEAPON_RULE.SNIPER), true);
  assert.equal(isWeaponAllowedForRule("m416", WEAPON_RULE.SNIPER), false);
  assert.equal(isWeaponAllowedForRule("pistol", WEAPON_RULE.SNIPER), false);

  assert.equal(isWeaponAllowedForRule("knife", WEAPON_RULE.KNIFE), true);
  assert.equal(isWeaponAllowedForRule("sniper", WEAPON_RULE.KNIFE), false);
  assert.equal(isWeaponAllowedForRule("m416", WEAPON_RULE.KNIFE), false);
});

test("Server Room & Match enforce SNIPER (AWM + Knife) and KNIFE (Knife only) rules", () => {
  let now = 200_000;
  const mkWs = () => ({ closed: false, sendText() { return true; }, sendJson() { return true; }, sendPing() { return true; }, close() {} });
  const mgr = new RoomManager(() => now);
  const sA = mgr.handleHello(mkWs(), { name: "SniperHost" });
  const sB = mgr.handleHello(mkWs(), { name: "Guest" });

  // 1. SNIPER room (TDM)
  const roomSniper = mgr.createRoom(sA, { mode: GAME_MODE.TDM, weaponRule: WEAPON_RULE.SNIPER }).room;
  assert.equal(roomSniper.weaponRule, WEAPON_RULE.SNIPER);
  assert.equal(roomSniper.getSummary().weaponRule, WEAPON_RULE.SNIPER);
  mgr.joinRoom(sB, roomSniper.id);
  roomSniper.setReady(sB.id, true);
  roomSniper.startMatch(sA.id, now);
  for (let i = 0; i < 5; i++) { now += 1000; mgr.stepAll(now); }

  const pA = roomSniper.players.get(sA.id);
  assert.equal(pA.activeWeaponId, "sniper");
  assert.equal(roomSniper.match.handleSwitchWeapon(pA, { slot: 1 }, now), false);
  assert.equal(roomSniper.match.handleSwitchWeapon(pA, { slot: 2 }, now), false);
  assert.equal(pA.activeWeaponId, "sniper");
  assert.equal(roomSniper.match.handleSwitchWeapon(pA, { slot: 4 }, now), true);
  assert.equal(pA.activeWeaponId, "knife");
  assert.equal(roomSniper.match.handleSwitchWeapon(pA, { slot: 3 }, now), true);
  assert.equal(pA.activeWeaponId, "sniper");

  // 2. KNIFE room (FFA) via updateSettings
  const sC = mgr.handleHello(mkWs(), { name: "KnifeHost" });
  const sD = mgr.handleHello(mkWs(), { name: "KnifeGuest" });
  const roomKnife = mgr.createRoom(sC, { mode: GAME_MODE.FFA }).room;
  assert.equal(roomKnife.updateSettings(sC.id, { weaponRule: WEAPON_RULE.KNIFE }).ok, true);
  assert.equal(roomKnife.weaponRule, WEAPON_RULE.KNIFE);
  mgr.joinRoom(sD, roomKnife.id);
  roomKnife.setReady(sD.id, true);
  roomKnife.startMatch(sC.id, now);
  for (let i = 0; i < 5; i++) { now += 1000; mgr.stepAll(now); }

  const pC = roomKnife.players.get(sC.id);
  assert.equal(pC.activeWeaponId, "knife");
  assert.equal(roomKnife.match.handleSwitchWeapon(pC, { slot: 1 }, now), false);
  assert.equal(roomKnife.match.handleSwitchWeapon(pC, { slot: 3 }, now), false);
  assert.equal(pC.activeWeaponId, "knife");

  // Tampering activeWeaponId directly on server fails handleFire rule guard
  pC.activeWeaponId = "m416";
  const badFire = roomKnife.match.handleFire(pC, { origin: { x: 0, y: 1.6, z: 0 }, dir: { x: 0, y: 0, z: -1 }, flags: 0, clientTime: now }, now);
  assert.equal(badFire.ok, false);
  assert.equal(badFire.code, ERR.INVALID_STATE);
});
```

- [ ] **Step 2: Run failing tests**

Run: `node --test server/tests/test_weapon_rule_modes.mjs`
Expected: FAIL (`WEAPON_RULE` not exported).

- [ ] **Step 3: Implement `WEAPON_RULE` in `server/weapons.js`, `server/Room.js`, `server/RoomManager.js`, and `server/Match.js`**

1. **`server/weapons.js`** (add `WEAPON_RULE` & helpers):
```js
export const WEAPON_RULE = Object.freeze({
  ALL: "ALL",
  SNIPER: "SNIPER",
  KNIFE: "KNIFE",
});

export const WEAPON_RULE_META = Object.freeze({
  ALL: Object.freeze({
    id: "ALL",
    label: "Đủ vũ khí",
    shortLabel: "Tất cả",
    allowedSlots: Object.freeze([1, 2, 3, 4]),
    defaultWeaponId: "m416",
  }),
  SNIPER: Object.freeze({
    id: "SNIPER",
    label: "Súng ngắm (AWM)",
    shortLabel: "Súng ngắm",
    allowedSlots: Object.freeze([3, 4]),
    defaultWeaponId: "sniper",
  }),
  KNIFE: Object.freeze({
    id: "KNIFE",
    label: "Đấu dao (Chỉ Dao)",
    shortLabel: "Đấu dao",
    allowedSlots: Object.freeze([4]),
    defaultWeaponId: "knife",
  }),
});

export function normalizeWeaponRule(raw) {
  if (typeof raw !== "string") return WEAPON_RULE.ALL;
  const upper = raw.trim().toUpperCase();
  return WEAPON_RULE_META[upper] ? upper : WEAPON_RULE.ALL;
}

export function getAllowedSlotsForRule(rule) {
  return (WEAPON_RULE_META[normalizeWeaponRule(rule)] || WEAPON_RULE_META.ALL).allowedSlots;
}

export function getDefaultWeaponForRule(rule) {
  return (WEAPON_RULE_META[normalizeWeaponRule(rule)] || WEAPON_RULE_META.ALL).defaultWeaponId;
}

export function isWeaponAllowedForRule(weaponOrId, rule) {
  const cfg = typeof weaponOrId === "string" || typeof weaponOrId === "number"
    ? resolveWeaponConfig(weaponOrId)
    : weaponOrId;
  if (!cfg) return false;
  return getAllowedSlotsForRule(rule).includes(cfg.slot);
}
```

2. **`server/Room.js`**:
- Import `getDefaultWeaponForRule, normalizeWeaponRule` from `./weapons.js`.
- In `constructor`: `this.weaponRule = normalizeWeaponRule(options.weaponRule);`
- In `getSummary()`: include `weaponRule: this.weaponRule`.
- In `join()`: initialize `const defWid = getDefaultWeaponForRule(this.weaponRule); activeWeaponId: defWid, prevWeaponId: defWid`.
- In `updateSettings()`:
```js
    if (settings.weaponRule !== undefined) {
      this.weaponRule = normalizeWeaponRule(settings.weaponRule);
    }
```

3. **`server/RoomManager.js`**:
- In `quickJoin`: accept optional `options.weaponRule`: if provided (non-empty and not `"ALL"` or matching normalized rule), filter/create with `weaponRule`.

4. **`server/Match.js`**:
- Import `getDefaultWeaponForRule, isWeaponAllowedForRule` from `./weapons.js`.
- In `start(now)`: initialize `const defWid = getDefaultWeaponForRule(this.room.weaponRule); p.activeWeaponId = defWid; p.prevWeaponId = defWid;`.
- In `spawnPlayer(player, now)`: enforce `const defWid = getDefaultWeaponForRule(this.room.weaponRule); player.activeWeaponId = player.activeWeaponId && isWeaponAllowedForRule(player.activeWeaponId, this.room.weaponRule) ? player.activeWeaponId : defWid;`.
- In `handleSwitchWeapon(player, msg, now)`:
```js
    const targetCfg = resolveWeaponConfig(msg.slot ?? msg.id);
    if (!targetCfg || !player.weapons[targetCfg.id]) return false;
    if (!isWeaponAllowedForRule(targetCfg, this.room.weaponRule)) return false;
```
- In `handleFire(player, msg, now)`: right after resolving `cfg`:
```js
    if (!isWeaponAllowedForRule(cfg, this.room.weaponRule)) {
      return { ok: false, code: ERR.INVALID_STATE, message: "Vũ khí này bị khóa trong chế độ hiện tại" };
    }
```

- [ ] **Step 4: Run Task 1 tests**

Run: `node --test server/tests/test_weapon_rule_modes.mjs server/tests/test_knife_combat.mjs server/tests/test_lan_v2.js`
Expected: ALL pass (`fail 0`).

---

### Task 2: Bot AI Support for `SNIPER` & `KNIFE` Rules (`public/js/bot_ai.js`)

**Files:**
- Modify: `public/js/bot_ai.js:237-262,295-301,354,395-397,446-455,509-517,721-726,755-764,870-900`
- Modify: `server/tests/test_weapon_rule_modes.mjs`

- [ ] **Step 1: Append Bot AI `SNIPER` & `KNIFE` unit tests to `server/tests/test_weapon_rule_modes.mjs`**

```js
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const PUBLIC_JS_DIR = path.resolve("public/js");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("/js/")) {
      return { shortCircuit: true, url: pathToFileURL(path.join(PUBLIC_JS_DIR, specifier.slice(4))).href };
    }
    return nextResolve(specifier, context);
  },
});

import * as weaponsApi from "../weapons.js";
const { createBotMatchController } = await import("../../public/js/bot_ai.js");

test("Bot AI enforces SNIPER (only sniper + CQB knife) and KNIFE (only knife rush)", () => {
  let now = 100_000;
  const sniperCtrl = createBotMatchController({
    config: { mode: "TDM", weaponRule: WEAPON_RULE.SNIPER, botCount: 5, difficulty: "medium" },
    weaponsApi,
    nowFn: () => now,
    rngFn: () => 0.25,
  });
  const sSnap = sniperCtrl.step(0.016, now);
  assert.equal(sniperCtrl.config.weaponRule, WEAPON_RULE.SNIPER);
  assert.equal(sniperCtrl.getHuman().activeWeaponId, "sniper");
  for (const p of sSnap.players) {
    if (p.id === "human-local") continue;
    assert.equal(p.weaponId, "sniper");
  }
  assert.equal(sniperCtrl.handleHumanFire("m416", { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: -1 }, now).hit, false);

  const knifeCtrl = createBotMatchController({
    config: { mode: "FFA", weaponRule: WEAPON_RULE.KNIFE, botCount: 4, difficulty: "medium" },
    weaponsApi,
    nowFn: () => now,
    rngFn: () => 0.25,
  });
  const kSnap = knifeCtrl.step(0.016, now);
  assert.equal(knifeCtrl.config.weaponRule, WEAPON_RULE.KNIFE);
  assert.equal(knifeCtrl.getHuman().activeWeaponId, "knife");
  for (const p of kSnap.players) {
    assert.equal(p.weaponId, "knife");
  }
  assert.equal(knifeCtrl.handleHumanFire("sniper", { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: -1 }, now).hit, false);
});
```

- [ ] **Step 2: Run failing Bot AI tests**

Run: `node --test server/tests/test_weapon_rule_modes.mjs`
Expected: FAIL (`p.weaponId !== "sniper"` and `p.weaponId !== "knife"`).

- [ ] **Step 3: Update `public/js/bot_ai.js`**

- Import / read `WEAPON_RULE`, `normalizeWeaponRule`, `getDefaultWeaponForRule`, `isWeaponAllowedForRule` from `weaponsApi` (with safe fallbacks so existing callers passing partial `weaponsApi` continue working).
- In `normalizeBotConfig(raw)`:
```js
  const weaponRule = raw.weaponRule === "SNIPER" ? "SNIPER" : raw.weaponRule === "KNIFE" ? "KNIFE" : "ALL";
  return { mode, weaponRule, mapId, difficulty, botCount, killLimit, timeLimitSec, characterId };
```
- In `assignBotPrimaryRole(idx, weaponRule)`:
```js
function assignBotPrimaryRole(idx, weaponRule = "ALL") {
  if (weaponRule === "SNIPER") return "sniper";
  if (weaponRule === "KNIFE") return "knife";
  const mod = idx % 6;
  if (mod === 2) return "sniper";
  if (mod === 5) return "pistol";
  return "m416";
}
```
- Human initial `activeWeaponId: defaultWid` (`getDefaultWeaponForRule(cfg.weaponRule)`).
- In `handleHumanFire(weaponId, ...)`: reject with `{ hit: false }` if `!isWeaponAllowedForRule(weaponId, cfg.weaponRule)`.
- In `switchBotWeapon(bot, targetWeaponId, tNow)`: guard `if (!isWeaponAllowedForRule(targetWeaponId, cfg.weaponRule)) return;`.
- In `updateBot`:
  - `if (cfg.weaponRule === "KNIFE")`: skip gun switching entirely (`preferredWeaponId === "knife"`).
  - `if (cfg.weaponRule === "SNIPER")`: skip `pistol` switching (`visibleTarget.dist < 2.2 || (activeW.mag <= 0 && visibleTarget.dist < 2.8)` -> `"knife"`, `dist > 4.2 && activeW_sniper.mag > 0` -> `"sniper"`).
- In `finishMatch`: include `weaponRule: cfg.weaponRule`.

- [ ] **Step 4: Run Task 2 tests**

Run: `node --test server/tests/test_weapon_rule_modes.mjs server/tests/test_knife_combat.mjs`
Expected: ALL pass (`fail 0`).

---

### Task 3: Client Combat, HUD Filtering, Lobby/Room UI & E2E Verification

**Files:**
- Modify: `public/js/combat.js:139-145,378-411,978-1008`
- Modify: `public/js/hud_ui.js:263-270`
- Modify: `public/js/game.js:560-575,1382-1395,1695-1905,2280-2295`
- Modify: `public/FPS.html:3268-3275,3707-3715,3885-3918`
- Modify: `public/js/lobby.js:75-125,173-206,305-320,505-595`
- Modify: `public/js/room.js:40-55,172-275,390-420`
- Create: `server/tests/verify_weapon_rules_e2e.py`
- Modify: `agents/context.md`

- [ ] **Step 1: Update `combat.js`, `hud_ui.js`, and `game.js`**

1. **`public/js/combat.js`**:
- Import or receive `WEAPON_RULE`, `normalizeWeaponRule`, `getAllowedSlotsForRule`, `getDefaultWeaponForRule`, `isWeaponAllowedForRule` (from `weapons.js` or options).
- Track `let activeWeaponRule = "ALL";`.
- Add `setWeaponRule(rule)`:
  - Sets `activeWeaponRule = normalizeWeaponRule(rule)`.
  - Computes `allowed = getAllowedSlotsForRule(activeWeaponRule)` and `defId = getDefaultWeaponForRule(activeWeaponRule)`.
  - Sets `activeSlot = WEAPONS[defId].slot`, `prevSlot = allowed.find((s) => s !== activeSlot) || activeSlot`, `pendingKnifeAttack = null`, `assetLoader.applyViewmodelWeapon(defId)`.
- In `switchWeapon(targetSlot)`:
```js
    if (!getAllowedSlotsForRule(activeWeaponRule).includes(targetSlot)) return false;
```
- Export `setWeaponRule`, `getWeaponRule: () => activeWeaponRule`, `getAllowedSlots: () => getAllowedSlotsForRule(activeWeaponRule)`.

2. **`public/js/hud_ui.js`** (`lines 263-270`):
- Check `const allowedSlots = typeof combat.getAllowedSlots === "function" ? combat.getAllowedSlots() : WEAPON_SLOTS;`
- Update `#slotPill${s}` every HUD sync when `activeSlot` or `allowedSlots` changes:
```js
    const allowedSlots = typeof combat.getAllowedSlots === "function" ? combat.getAllowedSlots() : WEAPON_SLOTS;
    const allowedKey = allowedSlots.join(",");
    if (_hudCache.activeSlot !== activeSlot || _hudCache.allowedKey !== allowedKey) {
      _hudCache.activeSlot = activeSlot;
      _hudCache.allowedKey = allowedKey;
      for (const s of WEAPON_SLOTS) {
        const pNode = $(`slotPill${s}`);
        if (!pNode) continue;
        const isAllowed = allowedSlots.includes(s);
        pNode.style.display = isAllowed ? "" : "none";
        pNode.classList.toggle("active", isAllowed && s === activeSlot);
      }
    }
```

3. **`public/js/game.js`**:
- In `startSolo`: `combat.setWeaponRule("ALL");`.
- In `startLanMatch(room, initialSnapshot)`: `combat.setWeaponRule(room && room.weaponRule ? room.weaponRule : "ALL");`.
- In `startBotMatch(botConfig)`: `combat.setWeaponRule(activeBotMatch.config.weaponRule || "ALL");` (replacing hardcoded `combat.setActiveSlot(1)` / `applyViewmodelWeapon("m416")`).
- In `updateGameplay` scroll wheel (`wDir !== 0`):
```js
      const wDir = input.consumeWheel();
      if (wDir !== 0) {
        const slots = combat.getAllowedSlots();
        if (slots.length > 1) {
          const curIdx = Math.max(0, slots.indexOf(combat.getActiveSlot()));
          const nextIdx = (curIdx + (wDir > 0 ? 1 : -1) + slots.length) % slots.length;
          combat.switchWeapon(slots[nextIdx]);
        }
      }
```
- Expose `weaponRule: combat.getWeaponRule()` and `allowedSlots: combat.getAllowedSlots()` in `getState().getWeapons()`.

- [ ] **Step 2: Update `public/FPS.html`, `public/js/lobby.js`, and `public/js/room.js`**

1. **`public/FPS.html`**:
- In `#lobbyBotView` right below `.botModeGrid`: add Bot Weapon Rule picker:
```html
          <div class="botWeaponRuleRow" role="group" aria-label="Luật vũ khí đấu máy">
            <button type="button" class="botRuleBtn selected" data-bot-weapon-rule="ALL" aria-pressed="true">Đủ vũ khí</button>
            <button type="button" class="botRuleBtn" data-bot-weapon-rule="SNIPER" aria-pressed="false">Súng ngắm (AWM + Dao)</button>
            <button type="button" class="botRuleBtn" data-bot-weapon-rule="KNIFE" aria-pressed="false">Đấu dao (Chỉ Dao)</button>
          </div>
```
  (with clean `.botWeaponRuleRow` / `.botRuleBtn` CSS matching `.botDiffBtn` styling).
- In `#createRoomPanel` next to `#createMode`:
```html
                <select id="createWeaponRule" aria-label="Luật vũ khí">
                  <option value="ALL" selected>Đủ vũ khí</option>
                  <option value="SNIPER">Súng ngắm (AWM + Dao)</option>
                  <option value="KNIFE">Đấu dao (Chỉ Dao)</option>
                </select>
```
- In `#lobbyRoomView`:
  - Inside `.roomQuickBar` add quick weapon-rule tabs (`data-room-quick-rule="ALL|SNIPER|KNIFE"`).
  - Inside `#roomSettingsPopover` right after `#roomSetMode`:
```html
            <select id="roomSetWeaponRule" aria-label="Luật vũ khí">
              <option value="ALL">Đủ vũ khí</option>
              <option value="SNIPER">Súng ngắm (AWM + Dao)</option>
              <option value="KNIFE">Đấu dao (Chỉ Dao)</option>
            </select>
```

2. **`public/js/lobby.js`**:
- Add `weaponRule: "ALL"` to `botConfig`.
- Bind `[data-bot-weapon-rule]` buttons, sync `.selected` & `aria-pressed` in `syncBotSetupUI()`.
- Read `#createWeaponRule` in `btnCreateSubmit` and pass `weaponRule` in `MSG.ROOM_CREATE`.
- Show rule badge in `renderRooms()` (`r.weaponRule === "SNIPER" ? " • Súng ngắm" : r.weaponRule === "KNIFE" ? " • Đấu dao" : ""`).

3. **`public/js/room.js`**:
- Read/sync `setWeaponRuleEl` (`#roomSetWeaponRule`) and `[data-room-quick-rule]` buttons in `sendRoomSettingsPatch`, `renderQuickBar`, and `renderRoom`, and append rule label into `metaEl.textContent` & `mapModeNoteEl.textContent`.

- [ ] **Step 3: Write & run Playwright E2E `server/tests/verify_weapon_rules_e2e.py`**

Create `server/tests/verify_weapon_rules_e2e.py` testing:
1. Bot `SNIPER` mode launch via UI (`[data-bot-weapon-rule="SNIPER"]` + `#btnBotStart`): verifies `activeWeaponId === "sniper"`, `#slotPill1`/`#slotPill2` hidden, `#slotPill3`/`#slotPill4` visible, pressing `Digit1`/`Digit2` keeps `sniper`, pressing `Digit4` switches to `knife`, pressing `Digit3` switches back to `sniper`.
2. Bot `KNIFE` mode launch via UI (`[data-bot-weapon-rule="KNIFE"]` + `#btnBotStart`): verifies `activeWeaponId === "knife"`, `#slotPill1`/`#slotPill2`/`#slotPill3` hidden, `#slotPill4` active, pressing `Digit1`/`Digit2`/`Digit3` keeps `knife`.

Run full verification suite:
```bash
node --test server/tests/test_*.mjs server/tests/test_lan_v2.js && python3 server/tests/verify_weapon_rules_e2e.py && python3 server/tests/verify_knife_e2e.py && node scripts/build_static.mjs
```
Expected: ALL tests & E2E pass (`0` errors) and `dist-static` builds cleanly. Update `agents/context.md`.

