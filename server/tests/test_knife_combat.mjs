import test from "node:test";
import assert from "node:assert/strict";

import {
  WEAPON_SLOTS,
  SLOT_TO_WEAPON_ID,
  WEAPONS,
  FLAG,
  resolveWeaponConfig,
  computeWeaponDamage,
} from "../weapons.js";
import { SNAPSHOT_WEAPONS, SNAPSHOT_WEAPON_CODE, unpackSnapshot, MSG, ERR, GAME_MODE } from "../protocol.js";
import { resolveAuthoritativeShot, isMeleeBackstab } from "../../public/js/hitreg.js";
import { RoomManager } from "../RoomManager.js";

test("Weapons & protocol expose Slot 4 Knife with locked Valorant standard LMB/RMB & Backstab stats", () => {
  assert.deepEqual(WEAPON_SLOTS, [1, 2, 3, 4]);
  assert.equal(SLOT_TO_WEAPON_ID[4], "knife");
  const k = resolveWeaponConfig("knife");
  assert.equal(k.isMelee, true);
  assert.equal(k.fireInterval, 460);
  assert.equal(k.heavyFireInterval, 880);
  assert.equal(k.maxRange, 2.35);
  assert.equal(k.heavyMaxRange, 2.55);
  assert.equal(k.moveSpeedMult, 1.12);

  assert.equal(computeWeaponDamage(k, "head", 1.8, "light", false), 75);
  assert.equal(computeWeaponDamage(k, "body", 1.8, "light", false), 50);
  assert.equal(computeWeaponDamage(k, "limb", 1.8, "light", false), 40);
  assert.equal(computeWeaponDamage(k, "head", 2.45, "light", false), 0);

  assert.equal(computeWeaponDamage(k, "head", 2.45, "heavy", false), 150);
  assert.equal(computeWeaponDamage(k, "body", 2.45, "heavy", false), 75);
  assert.equal(computeWeaponDamage(k, "limb", 2.45, "heavy", false), 60);
  assert.equal(computeWeaponDamage(k, "body", 2.45, "heavy", true), 150);
  assert.equal(computeWeaponDamage(k, "limb", 2.45, "heavy", true), 150);
  assert.equal(computeWeaponDamage(k, "head", 2.65, "heavy", true), 0);

  assert.equal(SNAPSHOT_WEAPONS.includes("knife"), true);
  assert.equal(SNAPSHOT_WEAPON_CODE.knife, 3);
  const samplePacked = ["p1", 0, 0, 0, 0, 0, 0, 0, 0, 1, SNAPSHOT_WEAPON_CODE.knife];
  assert.equal(unpackSnapshot({ p: [samplePacked] }).players[0].weaponId, "knife");
});

test("Melee cone hitreg detects rear-arc Backstab, sweeps offsets, and honors walls & reach", () => {
  // Victim facing -Z (yaw = 0); attacker stabbing toward -Z hits from behind -> backstab
  assert.equal(isMeleeBackstab({ x: 0, z: -1 }, 0), true);
  // Victim facing +Z (yaw = Math.PI) -> face-to-face -> NOT backstab
  assert.equal(isMeleeBackstab({ x: 0, z: -1 }, Math.PI), false);

  const k = WEAPONS.knife;
  const targetsBack = [{ id: "t1", x: 0.14, y: 0, z: -2.1, yaw: 0, flags: 0, alive: true }];
  const hitLight = resolveAuthoritativeShot({
    shooterId: "s1",
    weaponCfg: k,
    origin: { x: 0, y: 1.5, z: 0 },
    dir: { x: 0, y: 0, z: -1 },
    arena: null,
    targets: targetsBack,
    attackMode: "light",
  });
  assert.equal(hitLight.hit, true);
  assert.equal(hitLight.backstab, true);

  // Front torso at -2.62 (+0.19 hx/hz = -2.43m) misses light (2.35m) but connects heavy (2.55m)
  const farFront = [{ id: "t2", x: 0, y: 0, z: -2.62, yaw: Math.PI, flags: 0, alive: true }];
  assert.equal(
    resolveAuthoritativeShot({
      shooterId: "s1",
      weaponCfg: k,
      origin: { x: 0, y: 1.4, z: 0 },
      dir: { x: 0, y: 0, z: -1 },
      arena: null,
      targets: farFront,
      attackMode: "light",
    }).hit,
    false,
  );
  const heavyFront = resolveAuthoritativeShot({
    shooterId: "s1",
    weaponCfg: k,
    origin: { x: 0, y: 1.4, z: 0 },
    dir: { x: 0, y: 0, z: -1 },
    arena: null,
    targets: farFront,
    attackMode: "heavy",
  });
  assert.equal(heavyFront.hit, true);
  assert.equal(heavyFront.backstab, false);

  // Blocked by wall in front of enemy
  const walledArena = { boxes: [{ x0: -1, x1: 1, y0: 0, y1: 2.5, z0: -1.6, z1: -1.4 }] };
  assert.equal(
    resolveAuthoritativeShot({
      shooterId: "s1",
      weaponCfg: k,
      origin: { x: 0, y: 1.4, z: 0 },
      dir: { x: 0, y: 0, z: -1 },
      arena: walledArena,
      targets: [{ id: "t3", x: 0, y: 0, z: -2.0, yaw: 0, flags: 0, alive: true }],
      attackMode: "heavy",
    }).hit,
    false,
  );
});

test("Server Match enforces Valorant LMB/RMB/Backstab damage, cooldowns, no ammo use & Sprint guard", () => {
  let now = 500_000;
  const events = [];
  const mkWs = () => ({
    closed: false,
    sendText(t) { events.push(JSON.parse(t)); return true; },
    sendJson(o) { events.push(o); return true; },
    sendPing() { return true; },
    close() {},
  });
  const mgr = new RoomManager(() => now);
  const sA = mgr.handleHello(mkWs(), { name: "Knifer" });
  const sB = mgr.handleHello(mkWs(), { name: "Target" });
  const room = mgr.createRoom(sA, { mode: GAME_MODE.TDM, killLimit: 10 }).room;
  mgr.joinRoom(sB, room.id);
  room.setReady(sB.id, true);
  room.startMatch(sA.id, now);
  for (let i = 0; i < 5; i++) {
    now += 1000;
    mgr.stepAll(now);
  }

  const pA = room.players.get(sA.id);
  const pB = room.players.get(sB.id);
  Object.assign(pA, { x: 0, y: 0, z: 0, yaw: 0, pitch: -0.18, flags: 0, invulnerableUntil: 0, iFramesUntil: 0 });
  Object.assign(pB, { x: 0, y: 0, z: -2.0, yaw: Math.PI, pitch: 0, flags: 0, invulnerableUntil: 0, iFramesUntil: 0 });
  const chestAimDir = { x: 0, y: -0.179, z: -0.9838 };
  const eyeOrig = { x: 0, y: 1.62, z: 0 };

  assert.equal(room.match.handleSwitchWeapon(pA, { slot: 4 }, now), true);
  now += 500;
  room.match.poseHistory.record(pB, now);

  // Sprint attack rejected
  assert.equal(
    room.match.handleFire(pA, { origin: eyeOrig, dir: chestAimDir, flags: FLAG.SPRINT, meleeMode: "light", clientTime: now }, now).ok,
    false,
  );

  // Front LMB chest = 50 dmg
  events.length = 0;
  const rLight = room.match.handleFire(pA, { origin: eyeOrig, dir: chestAimDir, flags: 0, meleeMode: "light", clientTime: now }, now);
  assert.equal(rLight.ok, true);
  assert.equal(rLight.damage, 50);
  assert.equal(pB.hp, 50);
  const fireEvt = events.find((e) => e.type === MSG.EVENT_FIRE);
  assert.equal(fireEvt.weapon, "knife");
  assert.equal(fireEvt.meleeMode, "light");

  // Too fast under 460ms rejected
  assert.equal(
    room.match.handleFire(pA, { origin: eyeOrig, dir: chestAimDir, flags: 0, meleeMode: "light", clientTime: now + 200 }, now + 200).code,
    ERR.RATE_LIMITED,
  );

  // Turn pB away (yaw = 0) -> RMB Backstab deals 150 dmg One-Hit Kill
  now += 500;
  pB.hp = 100;
  pB.yaw = 0;
  room.match.poseHistory.record(pB, now);
  const rBackstab = room.match.handleFire(pA, { origin: eyeOrig, dir: chestAimDir, flags: 0, meleeMode: "heavy", clientTime: now }, now);
  assert.equal(rBackstab.ok, true);
  assert.equal(rBackstab.damage, 150);
  assert.equal(pB.alive, false);

  // Next LMB under 880ms heavy cooldown -> RATE_LIMITED; after 885ms -> accepted cleanly
  assert.equal(
    room.match.handleFire(pA, { origin: eyeOrig, dir: chestAimDir, flags: 0, meleeMode: "light", clientTime: now + 600 }, now + 600).code,
    ERR.RATE_LIMITED,
  );
  assert.equal(
    room.match.handleFire(pA, { origin: eyeOrig, dir: chestAimDir, flags: 0, meleeMode: "light", clientTime: now + 885 }, now + 885).ok,
    true,
  );
});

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

test("Bot AI switches to knife in CQB (< 2.0m) and resolves human backstab RMB (150 dmg)", () => {
  let now = 100_000;
  const switchEvents = [];
  const ctrl = createBotMatchController({
    config: { mode: "FFA", difficulty: "hard", botCount: 1, timeLimitSec: 120 },
    weaponsApi,
    nowFn: () => now,
    rngFn: () => 0.1,
    callbacks: { onEventSwitchWeapon: (ev) => switchEvents.push(ev) },
  });

  const snap0 = ctrl.step(0.016, now);
  const botSnap = snap0.players.find((p) => p.id !== "human-local");
  now += 6000;
  ctrl.syncHumanState({ pos: { x: botSnap.x, y: botSnap.y, z: botSnap.z + 1.5 }, yaw: 0, pitch: -0.18, activeWeaponId: "knife" }, now);
  const snap1 = ctrl.step(0.016, now);
  const botAfter = snap1.players.find((p) => p.id === botSnap.id);
  assert.equal(botAfter.weaponId === "knife" || switchEvents.some((e) => e.weaponId === "knife"), true);

  // Position human 1.5m directly behind botActor along botActor's facing vector -> backstab 150 dmg
  const botActor = ctrl.step(0.016, now + 400).players.find((p) => p.id === botSnap.id);
  now += 2000;
  const bx = botActor.x + Math.sin(botActor.yaw) * 1.5;
  const bz = botActor.z + Math.cos(botActor.yaw) * 1.5;
  ctrl.syncHumanState({ pos: { x: bx, y: botActor.y, z: bz }, yaw: botActor.yaw, pitch: -0.18, activeWeaponId: "knife" }, now);
  const resBack = ctrl.handleHumanFire(
    "knife",
    { x: bx, y: (botActor.y || 0) + 1.62, z: bz },
    { x: -Math.sin(botActor.yaw), y: -0.179, z: -Math.cos(botActor.yaw) },
    now,
    { attackMode: "heavy" },
  );
  assert.equal(resBack.hit, true);
  assert.equal(resBack.damage, 150);
});
