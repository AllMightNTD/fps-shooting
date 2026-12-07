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
    assert.equal(p.weaponId === "sniper" || p.weaponId === "knife", true);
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
