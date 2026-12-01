/**
 * AAA unit & integration tests for Map 3 ("biolab" - Phòng Thí Nghiệm):
 * - Server MAP_LIST, RoomManager arena loading, Room creation/start on "biolab"
 * - Bot AI waypoint normalization & upper CATWALK/ground simulation
 * - HTTP static routes (/shared/maps/biolab_colliders.json, /model/dist/bio_core.glb, /assets/biolab_*.png)
 */

import assert from "node:assert/strict";
import test from "node:test";

import { buildArenaWaypoints, createBotMatchController, normalizeBotConfig } from "../../public/js/bot_ai.js";
import { createMapCollision } from "../../public/js/map_collision.js";
import { RoomManager } from "../RoomManager.js";
import { createLanServer } from "../index.js";
import { GAME_MODE, MAP_LIST, ROOM_STATE } from "../protocol.js";
import { loadBiolabArena } from "../spawn.js";
import * as weaponsApi from "../weapons.js";

function makeMockWs() {
  const sent = [];
  return {
    closed: false,
    sent,
    sendText(t) { sent.push(JSON.parse(t)); return true; },
    sendJson(o) { sent.push(o); return true; },
    sendPing() { return true; },
    close() { this.closed = true; },
  };
}

test("MAP_LIST and RoomManager register biolab with N-S symmetrical spawns & Room match lifecycle", () => {
  // Arrange
  assert.ok(MAP_LIST.some((m) => m.id === "biolab"), "MAP_LIST must expose biolab");
  let now = 20_000;
  const mgr = new RoomManager(() => now);
  const sA = mgr.handleHello(makeMockWs(), { name: "Lead" });
  const sB = mgr.handleHello(makeMockWs(), { name: "Wing" });

  // Act: Create & start a TDM room on biolab
  const created = mgr.createRoom(sA, { mode: GAME_MODE.TDM, map: "biolab", killLimit: 10 });
  assert.equal(created.ok, true);
  assert.equal(created.room.map, "biolab");
  mgr.joinRoom(sB, created.room.id);
  created.room.setReady(sB.id, true);
  created.room.startMatch(sA.id, now);
  for (let i = 0; i < 6; i++) {
    now += 1000;
    mgr.stepAll(now);
  }

  // Assert match enters PLAYING on biolab arena with opposite Team A (-Z) & Team B (+Z) spawns
  assert.equal(created.room.state, ROOM_STATE.PLAYING);
  assert.equal(created.room.arena.mapId, "biolab");
  const pA = created.room.players.get(sA.id);
  const pB = created.room.players.get(sB.id);
  assert.ok(pA.z < -15, `Team A should spawn North (-Z), got z=${pA.z}`);
  assert.ok(pB.z > 15, `Team B should spawn South (+Z), got z=${pB.z}`);

  // Unhappy path: invalid map id safely falls back to default military arena without throwing
  const sC = mgr.handleHello(makeMockWs(), { name: "Guest" });
  const bad = mgr.createRoom(sC, { mode: GAME_MODE.TDM, map: "nonexistent_map" });
  assert.equal(bad.ok, true);
  assert.equal(bad.room.map, "military");
});

test("Bot AI normalizes biolab config, generates atrium/wing/catwalk waypoints, and steps cleanly", () => {
  // Arrange
  const arena = loadBiolabArena();
  const cfg = normalizeBotConfig({ mode: "TDM", mapId: "biolab", difficulty: "hard", botCount: 6 });
  assert.equal(cfg.mapId, "biolab");
  assert.equal(cfg.botCount, 7);

  const waypoints = buildArenaWaypoints(arena);
  assert.ok(waypoints.length >= 16, `Expected >=16 valid biolab waypoints, got ${waypoints.length}`);
  for (const wp of waypoints) {
    assert.ok(wp.x >= arena.bounds.minX && wp.x <= arena.bounds.maxX);
    assert.ok(wp.z >= arena.bounds.minZ && wp.z <= arena.bounds.maxZ);
  }

  // Act: step bot simulation
  let t = 50_000;
  const match = createBotMatchController({
    arena,
    config: cfg,
    weaponsApi,
    humanId: "h1",
    humanName: "Player",
    nowFn: () => t,
  });
  for (let i = 0; i < 60; i++) {
    t += 17;
    match.step(1 / 60, t);
  }

  // Assert every player remains finite & within arena bounds
  const snap = match.buildSnapshot(t);
  assert.equal(snap.players.length, 8);
  for (const p of snap.players) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
    assert.ok(p.x >= arena.bounds.minX && p.x <= arena.bounds.maxX);
  }
});

test("MapCollision allows bullets through bio_core cylindrical periphery (moveOnly plinth) and door openings", () => {
  const arena = loadBiolabArena();
  const collision = createMapCollision(arena);

  // Bullets shoot cleanly straight through the central BIO LAB 01 & SERVER ROOM wide doorways (x = -11.5..+11.5 at z=12)
  const hitThroughPortal = collision.raycastShot(-15.0, 1.5, 12.0, 1, 0, 0, 10.0);
  assert.equal(hitThroughPortal, null, "Bullets should pass straight through the open blast-door corridor at z=12");

  // Solid perimeter wall stops bullets at x = +26
  const hitWall = collision.raycastShot(20.0, 1.5, 0.0, 1, 0, 0, 20.0);
  assert.ok(hitWall && Math.abs(hitWall.x - 26.0) < 0.05);
});

test("HTTP server serves biolab colliders, GLBs, PBR PNGs and blocks traversal", async () => {
  const srv = createLanServer();
  const port = await srv.start(0, "127.0.0.1");
  try {
    const colRes = await fetch(`http://127.0.0.1:${port}/shared/maps/biolab_colliders.json`);
    assert.equal(colRes.status, 200);
    const colJson = await colRes.json();
    assert.equal(colJson.mapId, "biolab");

    const glbRes = await fetch(`http://127.0.0.1:${port}/model/dist/map_bio_core.glb`);
    assert.equal(glbRes.status, 200);
    const glbBuf = Buffer.from(await glbRes.arrayBuffer());
    assert.equal(glbBuf.subarray(0, 4).toString("ascii"), "glTF");

    const texRes = await fetch(`http://127.0.0.1:${port}/assets/biolab_concrete_albedo.png`);
    assert.equal(texRes.status, 200);
    assert.equal(texRes.headers.get("content-type"), "image/png");

    for (const assetPath of [
      "/assets/biolab_floor_albedo.png",
      "/assets/biolab_floor_normal.png",
      "/assets/biolab_decal_oil.png",
      "/assets/biolab_decal_crack.png",
      "/assets/biolab_decal_hazard.png",
    ]) {
      const r = await fetch(`http://127.0.0.1:${port}${assetPath}`);
      assert.equal(r.status, 200, `Expected 200 for ${assetPath}`);
      assert.equal(r.headers.get("content-type"), "image/png");
    }

    const detailsJs = await fetch(`http://127.0.0.1:${port}/js/biolab_details.js`);
    assert.equal(detailsJs.status, 200);

    const badRes = await fetch(`http://127.0.0.1:${port}/shared/maps/..%2f..%2fpackage.json`);
    assert.equal(badRes.status, 404);
  } finally {
    await srv.stop();
  }
});
