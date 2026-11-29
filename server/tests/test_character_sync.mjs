import test from "node:test";
import assert from "node:assert/strict";

import {
  CHARACTER_IDS,
  CHARACTER_META,
  ERR,
  GAME_MODE,
  MSG,
  ROOM_STATE,
  getCharacterMeta,
  normalizeCharacterId,
  unpackSnapshot,
} from "../protocol.js";
import { RoomManager } from "../RoomManager.js";

function makeMockWs() {
  const sent = [];
  return {
    closed: false,
    sent,
    sendText(raw) {
      sent.push(JSON.parse(raw));
    },
    sendJson(obj) {
      sent.push(obj);
    },
    close() {
      this.closed = true;
    },
  };
}

test("CHARACTER_META & normalizeCharacterId handle valid and untrusted inputs safely", () => {
  assert.deepEqual(CHARACTER_IDS, ["swat", "female"]);
  assert.equal(CHARACTER_META.swat.callsign, "VANGUARD");
  assert.equal(CHARACTER_META.female.callsign, "VALKYRIE");
  assert.equal(CHARACTER_META.swat.clothRecolor, true);
  assert.equal(CHARACTER_META.female.clothRecolor, false);

  assert.equal(normalizeCharacterId("female"), "female");
  assert.equal(normalizeCharacterId("swat"), "swat");
  assert.equal(normalizeCharacterId("FEMALE"), "swat");
  assert.equal(normalizeCharacterId("<script>alert(1)</script>"), "swat");
  assert.equal(normalizeCharacterId(null), "swat");
  assert.equal(normalizeCharacterId({ id: "female" }), "swat");
  assert.equal(getCharacterMeta("unknown").id, "swat");
});

test("RoomManager & Room preserve characterId, reject switching outside WAITING, and pack bit 5 in 20Hz snapshot", () => {
  const rm = new RoomManager(() => 10000);
  const ws1 = makeMockWs();
  const ws2 = makeMockWs();

  const s1 = rm.handleHello(ws1, { name: "Alpha", characterId: "female" });
  const s2 = rm.handleHello(ws2, { name: "Bravo", characterId: "<bad>" });
  assert.equal(s1.characterId, "female");
  assert.equal(s2.characterId, "swat");

  const cRes = rm.createRoom(s1, {
    name: "CharRoom",
    mode: GAME_MODE.TDM,
    map: "military",
    allowSoloTest: true,
  });
  assert.equal(cRes.ok, true);
  const jRes = rm.joinRoom(s2, cRes.room.id, null, null, "Bravo");
  assert.equal(jRes.ok, true);

  let ser = cRes.room.serializeRoom();
  assert.equal(ser.players.find((p) => p.id === s1.id).characterId, "female");
  assert.equal(ser.players.find((p) => p.id === s2.id).characterId, "swat");

  // Switching in WAITING works and sanitizes unknown input
  assert.equal(typeof MSG.ROOM_CHARACTER, "string");
  const swOk = cRes.room.setCharacter(s2.id, "female");
  assert.equal(swOk.ok, true);
  assert.equal(cRes.room.players.get(s2.id).characterId, "female");

  const swInvalid = cRes.room.setCharacter(s2.id, "evil_skin");
  assert.equal(swInvalid.ok, true);
  assert.equal(cRes.room.players.get(s2.id).characterId, "swat");

  // Start match -> verify 17-tuple snapshot length preserved and st bit 5 (32) carries characterId
  cRes.room.setReady(s2.id, true);
  const startRes = cRes.room.startMatch(s1.id, 10000);
  assert.equal(startRes.ok, true);
  cRes.room.state = ROOM_STATE.PLAYING;

  const lockedRes = cRes.room.setCharacter(s1.id, "swat");
  assert.equal(lockedRes.ok, false);
  assert.equal(lockedRes.code, ERR.INVALID_STATE);

  const rawSnap = cRes.room.match.buildSnapshot(11000);
  assert.equal(rawSnap.p[0].length, 17);
  const unpacked = unpackSnapshot(rawSnap);
  assert.equal(unpacked.players.find((p) => p.id === s1.id).characterId, "female");
  assert.equal(unpacked.players.find((p) => p.id === s2.id).characterId, "swat");
});

import { CHARACTER_META as CATALOG_META, normalizeCharacterId as normCatalogId } from "../../public/js/character_catalog.js";
import { createBotMatchController } from "../../public/js/bot_ai.js";
import {
  BASE_MOVE_SPEED,
  FLAG,
  WEAPONS,
  computeWeaponDamage,
  computeWeaponSpread,
  createDefaultWeaponsState,
  getMoveSpeedMultiplier,
  getReloadDurationMs,
  resolveWeaponConfig,
} from "../weapons.js";

test("character_catalog matches protocol metadata and bot_ai distributes swat/female across bots + human", () => {
  assert.deepEqual(Object.keys(CATALOG_META), ["swat", "female"]);
  assert.equal(normCatalogId("female"), "female");
  assert.equal(normCatalogId("bad"), "swat");

  const botMatch = createBotMatchController({
    arena: {
      mapId: "military",
      bounds: { minX: -48, maxX: 48, minZ: -48, maxZ: 48 },
      boxes: [],
      obbs: [],
      walkableSlabs: [],
      ladders: [],
      spawns: { A: [{ x: 0, y: 0, z: 20, yaw: 0 }], B: [{ x: 0, y: 0, z: -20, yaw: Math.PI }], FFA: [{ x: 0, y: 0, z: 0, yaw: 0 }] },
    },
    config: { mode: "TDM", mapId: "military", difficulty: "medium", botCount: 5, characterId: "female" },
    weaponsApi: {
      BASE_MOVE_SPEED,
      FLAG,
      WEAPONS,
      computeWeaponDamage,
      computeWeaponSpread,
      createDefaultWeaponsState,
      getMoveSpeedMultiplier,
      getReloadDurationMs,
      resolveWeaponConfig,
    },
    rngFn: () => 0.5,
    nowFn: () => 1000,
  });

  const snap = botMatch.buildSnapshot(1000);
  const humanSnap = snap.players.find((p) => p.id === "human-local");
  const botChars = snap.players.filter((p) => p.isBot).map((p) => p.characterId);
  assert.equal(humanSnap.characterId, "female");
  assert.ok(botChars.includes("swat"), `Expected swat bots in mix: ${botChars}`);
  assert.ok(botChars.includes("female"), `Expected female bots in mix: ${botChars}`);
});
