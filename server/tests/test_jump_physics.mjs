/**
 * AAA unit & integration tests (Happy & Unhappy paths) for Phương án A Jump Physics:
 * - computePropSupportFloorY & getSupportFloorY (whitelisted props, OBB truck surfaces, slab preservation, container exclusion)
 * - Normal Jump landing on tire_stack (0.62m), oil_barrel (0.88m), sandbag (1.10m), wood_crate (1.20m)
 * - Crouch-Jump landing on truck_hood (1.38m OBB) & truck_bed (1.56m OBB) — blocked without Crouch-Jump
 * - warehouse_sill (1.05m) window pass-through (into & out of warehouse under 2.15m lintel)
 * - Auto Step-Up (≤ 0.44m) across adjacent props & Harbor / container climbing prevention
 * - Server clampAndResolvePlayerPos & Match.handleState Anti-Cheat compatibility + Bot AI prop landing
 */

import assert from "node:assert/strict";
import test from "node:test";

import { createBotMatchController, normalizeBotConfig } from "../../public/js/bot_ai.js";
import { createMapCollision } from "../../public/js/map_collision.js";
import { RoomManager } from "../RoomManager.js";
import { GAME_MODE, ROOM_STATE } from "../protocol.js";
import { buildHarborMap, loadBiolabArena, loadMilitaryArena } from "../spawn.js";
import {
  MAX_WALKABLE_PROP_Y,
  WALKABLE_PROP_TAGS,
  clampAndResolvePlayerPos,
  computePropSupportFloorY,
} from "../spawn_rules.js";
import * as weaponsApi from "../weapons.js";
const { FLAG } = weaponsApi;

function simulatePlayerArc(collision, { startX, startY = 0, startZ, dx = 0, dz = 0, speed = 4.5, vy0 = 7.7, crouched = false, holdMoveFrames = 45, totalFrames = 90 }) {
  const state = { x: startX, y: startY, z: startZ, vy: vy0, grounded: vy0 === 0 && startY === 0, onLadder: false };
  const len = Math.hypot(dx, dz) || 1;
  const vx = (dx / len) * speed;
  const vz = (dz / len) * speed;
  let maxY = state.y;

  for (let i = 0; i < totalFrames; i++) {
    const moving = i < holdMoveFrames && speed > 0;
    if (moving) {
      state.x += vx * (1 / 60);
      state.z += vz * (1 / 60);
    }
    collision.stepPlayerMovement(
      state,
      {
        moveForward: moving ? 1 : 0,
        isMoving: moving,
        crouched,
        airCrouched: !state.grounded && crouched,
        radius: 0.5,
      },
      1 / 60,
    );
    if (state.y > maxY) maxY = state.y;
    if (state.grounded && i > 2) break;
  }
  return { state, maxY };
}

test("computePropSupportFloorY returns walkable prop tops and excludes containers/walls", () => {
  // Arrange
  const arena = loadMilitaryArena();
  const collision = createMapCollision(arena);
  const cont = arena.boxes.find((b) => b.tag === "container" && !b.bulletOnly && b.y1 > MAX_WALKABLE_PROP_Y);
  const wall = arena.boxes.find((b) => b.tag === "concrete_wall" && b.y1 > 2.0);
  const slab = arena.walkableSlabs[0];
  assert.ok(cont && wall && slab);

  // Act & Assert: Walkable prop tops report exact y1 when player feet are near/above top
  assert.equal(collision.getSupportFloorY(5.2, -35.6, 0.70), 0.62); // tire_stack
  assert.equal(collision.getSupportFloorY(-4.2, -35.4, 0.92), 0.88); // oil_barrel
  assert.equal(collision.getSupportFloorY(7.2, -34.2, 1.15), 1.10); // sandbag
  assert.equal(collision.getSupportFloorY(-7.2, -35.2, 1.25), 1.20); // wood_crate
  assert.equal(collision.getSupportFloorY(-7.23, -13.88, 1.40), 1.38); // truck_hood OBB
  assert.equal(collision.getSupportFloorY(-5.19, -10.76, 1.60), 1.56); // truck_bed OBB

  // Watchtower slab preserved at 4.0m
  assert.equal(
    computePropSupportFloorY(4.0, 0.0, 4.0, arena.walkableSlabs, arena.boxes, arena.obbs),
    slab.y1,
  );

  // Unhappy paths: containers, tall concrete walls, warehouse_sill (pass-through), and Harbor boxes return 0
  assert.equal(
    collision.getSupportFloorY((cont.x0 + cont.x1) / 2, (cont.z0 + cont.z1) / 2, cont.y1 + 0.1),
    0,
  );
  assert.equal(
    collision.getSupportFloorY((wall.x0 + wall.x1) / 2, (wall.z0 + wall.z1) / 2, wall.y1 + 0.1),
    0,
  );
  assert.equal(collision.getSupportFloorY(-26.82, -18.1, 1.05), 0); // warehouse_sill intentionally non-sticky
  assert.equal(WALKABLE_PROP_TAGS.has("container"), false);

  const harbor = buildHarborMap();
  const c0 = harbor.containers[0];
  assert.equal(computePropSupportFloorY(c0.x, c0.z, 3.0, [], harbor.boxes, []), 0);
});

test("Normal jump (vy=7.7) lands on tire_stack, oil_barrel, sandbag & wood_crate without Crouch-Jump", () => {
  // Arrange
  const arena = loadMilitaryArena();
  const collision = createMapCollision(arena);

  // Act & Assert: 1. tire_stack (0.62m)
  const tire = simulatePlayerArc(collision, {
    startX: 4.0, startZ: -35.6, dx: 1, speed: 3.0, holdMoveFrames: 28,
  });
  assert.equal(tire.state.grounded, true);
  assert.equal(tire.state.y, 0.62);
  assert.ok(tire.maxY > 1.2, "Should follow full jump arc before landing on tire_stack");

  // Act & Assert: 2. oil_barrel (0.88m)
  const barrel = simulatePlayerArc(collision, {
    startX: -5.2, startZ: -35.4, dx: 1, speed: 3.5, holdMoveFrames: 22,
  });
  assert.equal(barrel.state.grounded, true);
  assert.equal(barrel.state.y, 0.88);

  // Act & Assert: 3. sandbag (1.10m)
  const sandbag = simulatePlayerArc(collision, {
    startX: 7.2, startZ: -35.4, dz: 1, speed: 3.5, holdMoveFrames: 22,
  });
  assert.equal(sandbag.state.grounded, true);
  assert.equal(sandbag.state.y, 1.1);

  // Act & Assert: 4. wood_crate (1.20m, jumping cleanly over foreground tire_stack)
  const crate = simulatePlayerArc(collision, {
    startX: -9.0, startZ: -35.2, dx: 1, speed: 4.5, holdMoveFrames: 30,
  });
  assert.equal(crate.state.grounded, true);
  assert.equal(crate.state.y, 1.2);
});

test("Crouch-Jump climbs truck_hood (1.38m) & truck_bed (1.56m), while Normal Jump and container climb are blocked", () => {
  // Arrange
  const arena = loadMilitaryArena();
  const collision = createMapCollision(arena);

  // Unhappy path: Normal Jump CANNOT land on truck_hood (1.38m) or truck_bed (1.56m)
  const hoodFail = simulatePlayerArc(collision, {
    startX: -8.9, startZ: -13.88, dx: 1, speed: 5.0, crouched: false, holdMoveFrames: 35,
  });
  assert.equal(hoodFail.state.y, 0);

  const bedFail = simulatePlayerArc(collision, {
    startX: -3.2, startZ: -10.76, dx: -1, speed: 5.0, crouched: false, holdMoveFrames: 35,
  });
  assert.equal(bedFail.state.y, 0);

  // Happy path: Crouch-Jump lands cleanly on truck_hood (1.38m) & truck_bed (1.56m)
  const hoodOk = simulatePlayerArc(collision, {
    startX: -8.9, startZ: -13.88, dx: 1, speed: 5.0, crouched: true, holdMoveFrames: 35,
  });
  assert.equal(hoodOk.state.grounded, true);
  assert.equal(hoodOk.state.y, 1.38);

  const bedOk = simulatePlayerArc(collision, {
    startX: -3.2, startZ: -10.76, dx: -1, speed: 5.0, crouched: true, holdMoveFrames: 35,
  });
  assert.equal(bedOk.state.grounded, true);
  assert.equal(bedOk.state.y, 1.56);

  // Unhappy path: Container (2.575m) stays blocked even with Crouch-Jump
  const cont = arena.boxes.find((b) => b.tag === "container" && !b.bulletOnly && b.y1 < 3);
  const contFail = simulatePlayerArc(collision, {
    startX: cont.x0 - 1.2, startZ: (cont.z0 + cont.z1) / 2, dx: 1, speed: 5.8, crouched: true, holdMoveFrames: 45,
  });
  assert.equal(contFail.state.y, 0);
  assert.ok(contFail.state.x <= cont.x0 - 0.49);
});

test("warehouse_sill window (1.05m..2.15m) allows Crouch-Jump pass-through into and out of warehouse", () => {
  // Arrange
  const arena = loadMilitaryArena();
  const collision = createMapCollision(arena);

  // Unhappy path: Upright Normal Jump collides with lintel overhead and stays outside (-27.50)
  const standBlocked = simulatePlayerArc(collision, {
    startX: -27.7, startZ: -18.1, dx: 1, speed: 5.8, crouched: false, holdMoveFrames: 45,
  });
  assert.ok(standBlocked.state.x <= -27.49, `Upright jump must stay outside window, got x=${standBlocked.state.x}`);

  // Happy path 1: Crouch-Jump from outside (-27.55) clears sill (1.05) under lintel (2.15) into warehouse
  const enterOk = simulatePlayerArc(collision, {
    startX: -27.55, startZ: -18.1, dx: 1, speed: 3.19, crouched: true, holdMoveFrames: 45,
  });
  assert.ok(enterOk.state.x > -26.2, `Expected Crouch-Jump inside warehouse x > -26.2, got x=${enterOk.state.x}`);
  assert.equal(enterOk.state.y, 0);
  assert.equal(enterOk.state.grounded, true);

  // Happy path 2: Crouch-Jump from inside (-26.0) exits cleanly back outside (x < -27.4)
  const exitOk = simulatePlayerArc(collision, {
    startX: -26.0, startZ: -18.1, dx: -1, speed: 3.19, crouched: true, holdMoveFrames: 45,
  });
  assert.ok(exitOk.state.x < -27.4, `Expected Crouch-Jump outside window x < -27.4, got x=${exitOk.state.x}`);
  assert.equal(exitOk.state.y, 0);
});

test("Auto Step-Up climbs ≤ 0.44m adjacent ledges and walking off crate drops cleanly to ground", () => {
  // Arrange: build two adjacent synthetic crates spaced +0.40m apart (0.40m & 0.80m)
  const boxes = [
    { x0: 0, x1: 2, y0: 0, y1: 0.4, z0: -1, z1: 1, tag: "tire_stack" },
    { x0: 2, x1: 4, y0: 0, y1: 0.8, z0: -1, z1: 1, tag: "oil_barrel" },
  ];
  const col = createMapCollision({ bounds: { minX: -10, maxX: 10, minZ: -10, maxZ: 10 }, boxes });

  // Act: Walk grounded (vy=0, no jump) with sideways movement (isMoving=true, moveForward=0)
  const s = { x: -0.6, y: 0, z: 0, vy: 0, grounded: true, onLadder: false };
  for (let i = 0; i < 40; i++) {
    s.x += 4.0 * (1 / 60);
    col.stepPlayerMovement(s, { moveForward: 0, isMoving: true, crouched: false, radius: 0.5 }, 1 / 60);
  }
  // Assert: Auto step-up climbed 0 -> 0.40 -> 0.80 without jumping
  assert.equal(s.y, 0.8);
  assert.equal(s.grounded, true);

  // Act: Continue walking off far edge past x=4.5 -> drops back to y=0
  for (let i = 0; i < 60; i++) {
    s.x += 4.0 * (1 / 60);
    col.stepPlayerMovement(s, { moveForward: 0, isMoving: true, crouched: false, radius: 0.5 }, 1 / 60);
  }
  assert.ok(s.x > 4.5);
  assert.equal(s.y, 0);
  assert.equal(s.grounded, true);
});

test("Server clampAndResolvePlayerPos & Match.handleState accept prop landings & Bot AI lands on props", () => {
  // Arrange: Start TDM match on military arena
  let now = 30_000;
  const mgr = new RoomManager(() => now);
  const makeWs = () => ({ closed: false, sent: [], sendText() { return true; }, sendJson() { return true; }, sendPing() { return true; }, close() {} });
  const sA = mgr.handleHello(makeWs(), { name: "Alpha" });
  const sB = mgr.handleHello(makeWs(), { name: "Bravo" });
  const room = mgr.createRoom(sA, { mode: GAME_MODE.TDM, map: "military", killLimit: 5 }).room;
  mgr.joinRoom(sB, room.id);
  room.setReady(sB.id, true);
  room.startMatch(sA.id, now);
  for (let i = 0; i < 5; i++) {
    now += 1000;
    mgr.stepAll(now);
  }
  assert.equal(room.state, ROOM_STATE.PLAYING);
  const pA = room.players.get(sA.id);

  // Act 1: Player jumps onto wood_crate (1.20m) & truck_bed (1.56m) — server preserves y without anti-cheat violations
  now += 500;
  Object.assign(pA, { x: -7.2, y: 0, z: -35.2, lastStateAt: now });
  room.match.handleState(pA, { pos: { x: -7.2, y: 1.20, z: -35.2 }, flags: 0 }, now + 500);
  assert.equal(pA.y, 1.2);
  assert.equal(room.match.antiCheat.getScore(pA.id, now + 500), 0);

  Object.assign(pA, { x: -5.19, y: 0, z: -10.76, lastStateAt: now + 500 });
  room.match.handleState(pA, { pos: { x: -5.19, y: 1.56, z: -10.76 }, flags: 0 }, now + 1000);
  assert.equal(pA.y, 1.56);

  // Act 2: Server accepts mid-air Crouch-Jump through warehouse_sill window without pushing back
  const windowPos = { x: -26.82, y: 0.78, z: -18.1 };
  const clampedWin = clampAndResolvePlayerPos(windowPos, room.arena, 0.45, FLAG.CROUCH | FLAG.AIR);
  assert.equal(clampedWin.x, -26.82);
  assert.equal(clampedWin.y, 0.78);

  // Unhappy path: Server rejects standing above container height (2.575m) -> clamped down
  const cont = room.arena.boxes.find((b) => b.tag === "container" && !b.bulletOnly && b.y1 < 3);
  const cx = (cont.x0 + cont.x1) / 2;
  const cz = (cont.z0 + cont.z1) / 2;
  const clampedCont = clampAndResolvePlayerPos({ x: cx, y: cont.y1 + 0.05, z: cz }, room.arena, 0.45, 0);
  assert.ok(clampedCont.y < cont.y1, `Container y=${clampedCont.y} must be clamped below ${cont.y1}`);

  // Act 3: Bot AI descending over wood_crate (1.20m) lands at y=1.20 rather than falling through to 0
  let botNow = 50_000;
  const botMatch = createBotMatchController({
    arena: room.arena,
    config: normalizeBotConfig({ mode: "TDM", mapId: "military", difficulty: "medium", botCount: 5 }),
    weaponsApi,
    humanId: "h1",
    humanName: "Player",
    nowFn: () => botNow,
  });
  const human = botMatch.getHuman();
  const bot = Array.from(botMatch.players.values()).find((p) => p.isBot);
  Object.assign(human, { x: 25, y: 0, z: 40 });
  Object.assign(bot, { x: -7.2, y: 1.32, z: -35.2, vy: -1.5, grounded: false, pauseUntil: botNow + 5000 });
  for (let i = 0; i < 20; i++) {
    botNow += 17;
    botMatch.step(1 / 60, botNow);
    if (bot.grounded) break;
  }
  assert.equal(bot.grounded, true);
  assert.equal(bot.y, 1.2);
});

test("Bio Lab 01 staircase Auto Step-Up reaches 3.80m CATWALK & guardrails stop walking off while bullets shoot over", () => {
  // Arrange
  const arena = loadBiolabArena();
  const collision = createMapCollision(arena);

  // Act 1: Walk smoothly from ground atrium (-4.3, 0, 10.2) west up stair_sw onto CATWALK gallery (-9.8, 3.80, 10.2)
  const climber = { x: -4.3, y: 0, z: 10.2, vy: 0, grounded: true, onLadder: false };
  for (let i = 0; i < 95; i++) {
    climber.x -= 4.2 * (1 / 60);
    collision.stepPlayerMovement(climber, { moveForward: 1, isMoving: true, crouched: false, radius: 0.45 }, 1 / 60);
  }
  assert.ok(climber.x <= -9.5, `Expected climber to reach West gallery x <= -9.5, got x=${climber.x}`);
  assert.equal(climber.y, 3.8);
  assert.equal(climber.grounded, true);

  // Act 2: Walk onto South cross-bridge (0, 3.80, 3.95) toward South guardrail at z=5.15 (0.75m tall)
  const walker = { x: 0, y: 3.8, z: 4.1, vy: 0, grounded: true, onLadder: false };
  for (let i = 0; i < 40; i++) {
    walker.z += 4.5 * (1 / 60);
    collision.stepPlayerMovement(walker, { moveForward: 1, isMoving: true, crouched: false, radius: 0.45 }, 1 / 60);
  }
  assert.ok(walker.z <= 5.12, `CATWALK 0.75m guardrail must stop walking off edge, got z=${walker.z}`);
  assert.equal(walker.y, 3.8);

  // Bullets pass freely above deck through moveOnly guardrail
  const shotThroughRail = collision.raycastShot(0, 4.15, 4.1, 0, 0, 1, 4.0);
  assert.equal(shotThroughRail, null, "moveOnly catwalk_curb must not block gunfire over waist-high railing");

  // Act 3: Server clampAndResolvePlayerPos preserves player elevation on CATWALK deck y=3.80
  const srvClamped = clampAndResolvePlayerPos({ x: 0, y: 3.8, z: 3.95 }, arena, 0.45, 0);
  assert.equal(srvClamped.y, 3.8);
});
