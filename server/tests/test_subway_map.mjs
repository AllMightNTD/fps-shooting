import test from "node:test";
import assert from "node:assert/strict";
import { MAP_LIST } from "../protocol.js";
import { loadSubwayArena, raycastArenaDistance } from "../spawn.js";
import { RoomManager } from "../RoomManager.js";
import { createMapCollision } from "../../public/js/map_collision.js";
import { buildArenaWaypoints, normalizeBotConfig } from "../../public/js/bot_ai.js";

test("MAP_LIST, RoomManager, and loadSubwayArena register Ga Tàu Điện Bỏ Hoang cleanly", () => {
  assert.ok(MAP_LIST.some((m) => m.id === "subway" && m.name.includes("Ga Tàu Điện")));
  const arena = loadSubwayArena();
  assert.equal(arena.mapId, "subway");
  assert.ok(arena.boxes.length > 30);
  assert.ok(arena.walkableSlabs.length >= 10);
  assert.equal(arena.ladders.length, 2);
  assert.ok(arena.spawns.A.length >= 8 && arena.spawns.B.length >= 8 && arena.spawns.FFA.length >= 10);

  const mgr = new RoomManager();
  assert.ok(mgr.arenas.subway);
  assert.equal(mgr.arenas.subway.mapId, "subway");
});

test("Subway tactical mechanics: broken ticket booth glass LoS, 1.30m crouch rolling shutter, and train roof climb", () => {
  const arena = loadSubwayArena();
  const col = createMapCollision(arena);

  // 1. Ticket Booth (X in [-1.2, 3.0], Z in [-3, 3]):
  // Bullets pass through broken glass (y = 2.8m) but are blocked by solid lower counter (y = 1.6m)
  const throughGlass = raycastArenaDistance(-4.0, 2.8, 0.0, 1, 0, 0, 10.0, arena);
  assert.equal(throughGlass, null, "Bullets must pass through broken Ticket Booth glass at y=2.8");
  const hitCounter = raycastArenaDistance(-4.0, 1.6, 0.0, 1, 0, 0, 10.0, arena);
  assert.ok(hitCounter !== null && hitCounter.dist > 0, "Solid Ticket Booth counter at y=1.6 must block bullets");

  // 2. Half-Open Rolling Shutter at Z=0 (X in [18.0, 26.8], y0=2.40, platformY=1.10):
  // Bullets pass cleanly through 1.30m gap underneath (y = 1.75m), blocked by shutter curtain above (y = 3.2m)
  const underShutter = raycastArenaDistance(22.0, 1.75, -4.0, 0, 0, 1, 8.0, arena);
  assert.equal(underShutter, null, "Bullets must pass through 1.30m rolling shutter gap at y=1.75");
  const hitShutter = raycastArenaDistance(22.0, 3.2, -4.0, 0, 0, 1, 8.0, arena);
  assert.ok(hitShutter !== null && hitShutter.dist > 0, "Rolling shutter curtain at y=3.2 must block bullets");

  // 3. Walkable elevations: Track Pit (0.0), Main Platform (1.10), Train Roof (4.10), Catwalk (5.10)
  assert.ok(Math.abs(col.getSupportFloorY(-20.0, 0.0, 0.2) - 0.0) < 0.05);
  assert.ok(Math.abs(col.getSupportFloorY(0.0, -15.0, 1.3) - 1.1) < 0.05);
  assert.ok(Math.abs(col.getSupportFloorY(-24.0, 0.0, 4.3) - 4.1) < 0.05);
  assert.ok(Math.abs(col.getSupportFloorY(0.0, 0.0, 5.3) - 5.1) < 0.05);

  // 4. Bot AI normalizes subway config & generates multi-lane waypoints
  const cfg = normalizeBotConfig({ mapId: "subway", mode: "TDM" });
  assert.equal(cfg.mapId, "subway");
  const wps = buildArenaWaypoints(arena);
  assert.ok(wps.length >= 12, `Expected >= 12 subway bot waypoints, got ${wps.length}`);
});
