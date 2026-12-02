import assert from "node:assert/strict";
import test from "node:test";

import { createBotMatchController, normalizeBotConfig } from "../../public/js/bot_ai.js";
import { DESERT_COLLIDERS, DESERT_LAYOUT } from "../../public/js/desert_map_data.js";
import { computeIffUniformValues } from "../../public/js/iff_system.js";
import { normalizeMapId } from "../../public/js/loading_manager.js";
import { createMapCollision } from "../../public/js/map_collision.js";
import { computeRoomPreviewPlacement } from "../../public/js/room_preview_math.js";
import { ROOM_MAP_ASSETS } from "../../public/js/room_utils.js";
import {
  clampAndResolvePlayerPos,
  computePropSupportFloorY,
  hasLineOfSight,
  isPointClear,
  raycastArenaDistance,
  raycastHeightfield,
  sampleHeightfield,
} from "../../public/js/spawn_rules.js";
import { createLanServer } from "../index.js";
import { GAME_MODE, MAP_LIST } from "../protocol.js";
import { RoomManager } from "../RoomManager.js";
import { loadDesertArena } from "../spawn.js";
import * as weaponsApi from "../weapons.js";

test("MAP_LIST and loadDesertArena expose Khu Sa Mạc with heightfield & 3-tier bounds", () => {
  const entry = MAP_LIST.find((m) => m.id === "desert");
  assert.ok(entry, "desert must be registered in MAP_LIST");
  assert.equal(entry.name, "Khu Sa Mạc");

  const arena = loadDesertArena();
  assert.equal(arena.mapId, "desert");
  assert.ok(arena.heightfield && arena.heightfield.gridW === 97 && arena.heightfield.gridD === 89);
  assert.ok(arena.bounds.maxY >= 12.0);
  assert.equal(arena.spawns.A.length, 9);
  assert.equal(arena.spawns.B.length, 9);
  assert.ok(arena.spawns.FFA.length >= 10);
});

test("sampleHeightfield & raycastHeightfield accurately match pit, ring road, SE ramp, and canyon cliffs", () => {
  const hf = DESERT_COLLIDERS.heightfield;
  assert.ok(Math.abs(sampleHeightfield(hf, 0, 0) - 0.0) < 0.05);
  assert.ok(Math.abs(sampleHeightfield(hf, -30, 0) - 4.2) < 0.12);
  assert.ok(Math.abs(sampleHeightfield(hf, 30, 0) - 4.2) < 0.12);
  assert.ok(Math.abs(sampleHeightfield(hf, -8, 26) - 0.0) < 0.05);
  assert.ok(sampleHeightfield(hf, -46, 0) >= 13.0);

  // Horizontal ray from inside pit (y=1.2) toward West rim (x=-22, y=1.2) must hit sandstone pit wall
  const hit = raycastHeightfield(hf, 0, 1.2, 0, -1, 0, 0, 30);
  assert.ok(hit !== null && hit > 11.5 && hit < 15.5, `Expected pit rim hit near 13m, got ${hit}`);

  // High horizontal ray above pit (y=5.5) across the pit must NOT hit pit floor
  const clearHit = raycastHeightfield(hf, -16, 5.5, 0, 1, 0, 0, 32);
  assert.equal(clearHit, null);

  // Arena LoS from pit floor (y=1.6) to West Adobe courtyard (y=5.8) must be occluded by pit rim terrain
  assert.equal(hasLineOfSight(0, 1.6, 0, -30, 5.8, 0, DESERT_COLLIDERS), false);
});

test("South rock-arch tunnel & wooden bridge support true walk-under AND walk-over", () => {
  const col = createMapCollision(DESERT_COLLIDERS);

  // 1) Walking UNDER West rock arch tunnel at (-9, y=0, z=26): floor stays 0.0, ceiling blocks jump at 3.2m
  const underFloor = col.getSupportFloorY(-9.0, 26.0, 0.0);
  assert.ok(Math.abs(underFloor - 0.0) < 0.05, `Expected 0.0m under tunnel, got ${underFloor}`);
  assert.equal(col.canStandUp(-9.0, 0.0, 26.0), true, "Player must stand comfortably under 3.2m tunnel arch");

  // Jumping inside tunnel must clamp head cleanly against arch ceiling (y0 = 3.2m)
  const stJump = { x: -9.0, y: 0.0, z: 26.0, vy: 8.0, grounded: false, onLadder: false };
  for (let i = 0; i < 30; i++) {
    col.stepPlayerMovement(stJump, { moveForward: 0, isMoving: false, jumpHeld: false }, 1 / 60);
    assert.ok(stJump.y + 1.94 <= 3.22, `Head pierced tunnel ceiling: y=${stJump.y}`);
  }

  // 2) Walking OVER West rock arch overpass & East wooden bridge at y=4.2m
  assert.ok(Math.abs(col.getSupportFloorY(-9.0, 26.0, 4.2) - 4.2) < 0.05);
  assert.ok(Math.abs(col.getSupportFloorY(8.0, 26.0, 4.2) - 4.2) < 0.05);

  // 3) Server anti-cheat clamp agrees for both under-tunnel and over-bridge positions
  const underClamped = clampAndResolvePlayerPos({ x: -9.0, y: 0.0, z: 26.0 }, DESERT_COLLIDERS);
  const overClamped = clampAndResolvePlayerPos({ x: -9.0, y: 4.2, z: 26.0 }, DESERT_COLLIDERS);
  assert.ok(Math.abs(underClamped.y - 0.0) < 0.05);
  assert.ok(Math.abs(overClamped.y - 4.2) < 0.05);
});

test("Relative prop height allows jumping onto crates/sandbags on y=4.2m ring road & stairs auto-step-up", () => {
  // Crate on ring road: crate_adobe_c1 at (-27.8, 4.2, -3.5) -> top y = 5.4m
  const crateFloor = computePropSupportFloorY(
    -27.8,
    -3.5,
    5.42,
    DESERT_COLLIDERS.walkableSlabs,
    DESERT_COLLIDERS.boxes,
    DESERT_COLLIDERS.obbs,
    DESERT_COLLIDERS.heightfield,
  );
  assert.ok(Math.abs(crateFloor - 5.4) < 0.06, `Expected ring-road crate top ~5.4m, got ${crateFloor}`);

  // Walk smoothly up Pit SE steel stairs from (9.6, 0.0, 2.5) -> (9.6, 4.2, 8.6) via auto step-up (no jump!)
  const col = createMapCollision(DESERT_COLLIDERS);
  const st = { x: 9.6, y: 0.0, z: 2.5, vy: 0, grounded: true, onLadder: false };
  for (let i = 0; i < 120; i++) {
    st.z += 0.055;
    col.stepPlayerMovement(st, { moveForward: 1, isMoving: true, jumpHeld: false }, 1 / 60);
  }
  assert.ok(st.y >= 4.05 && st.y <= 4.35, `Expected player to climb pit stairs to 4.2m, got y=${st.y}`);

  // Walk smoothly downhill along SE sand ramp from (28.0, 4.2, 13.0) -> (28.0, ~1.6, 26.0) staying grounded (slope-sticking)
  const stRamp = { x: 28.0, y: 4.2, z: 13.0, vy: 0, grounded: true, onLadder: false };
  let groundedTicks = 0;
  for (let i = 0; i < 130; i++) {
    stRamp.z += 0.10;
    col.stepPlayerMovement(stRamp, { moveForward: 1, isMoving: true, jumpHeld: false }, 1 / 60);
    if (stRamp.grounded) groundedTicks++;
  }
  assert.ok(stRamp.y < 2.1, `Expected descent along SE sand ramp, got y=${stRamp.y}`);
  assert.ok(groundedTicks >= 115, `Expected smooth slope sticking on SE ramp, groundedTicks=${groundedTicks}/130`);

  // Climb North-West watchtower ladder from 4.2m -> 8.2m
  const stLad = { x: -13.6, y: 4.2, z: -18.45, vy: 0, grounded: true, onLadder: false };
  for (let i = 0; i < 90; i++) {
    col.stepPlayerMovement(stLad, { moveForward: 1, isMoving: true, jumpHeld: false }, 1 / 60);
  }
  assert.ok(Math.abs(stLad.y - 8.2) < 0.08, `Expected watchtower deck 8.2m, got y=${stLad.y}`);

  // Climbing any Desert ladder in LAN Match.handleState must not trigger SPEED_TAMPER or desync on exit
  let now = 10_000;
  const rmLad = new RoomManager(() => now);
  const wsLad = { closed: false, sendText() {}, sendJson() {}, sendPing() {}, close() {} };
  const sessLad = rmLad.handleHello(wsLad, { name: "Climber" });
  const roomLad = rmLad.createRoom(sessLad, { mode: GAME_MODE.TDM, map: "desert", allowSoloTest: true }).room;
  roomLad.startMatch(sessLad.id, now);
  for (let i = 0; i < 5; i++) { now += 1000; rmLad.stepAll(now); }
  const pLad = roomLad.players.get(sessLad.id);
  for (const lad of DESERT_COLLIDERS.ladders) {
    now += 1000;
    Object.assign(pLad, { x: lad.x, y: lad.minY, z: lad.z, flags: 0, prevFlags: 0, moveAllowance: 1.2, lastStateAt: now });
    const stL = { x: lad.x, y: lad.minY, z: lad.z, vy: 0, grounded: true, onLadder: false };
    for (let f = 1; f <= 120; f++) {
      now += 16.6667;
      col.stepPlayerMovement(stL, { moveForward: 1, isMoving: true, jumpHeld: false }, 1 / 60);
      if (f % 3 === 0 || !stL.onLadder) {
        roomLad.match.handleState(pLad, { pos: { x: stL.x, y: stL.y, z: stL.z }, flags: stL.grounded ? 0 : 8 }, Math.round(now));
      }
      if (stL.y >= lad.maxY && stL.grounded) break;
    }
    assert.equal(roomLad.match.antiCheat.getScore(pLad.id, now), 0, `Ladder ${lad.id} must not trigger SPEED_TAMPER`);
    assert.ok(Math.hypot(pLad.x - stL.x, pLad.z - stL.z) < 0.05, `Ladder ${lad.id} exit desynced client/server`);
  }
});

test("All Desert spawns are elevation-clear and Bot AI + RoomManager run cleanly on desert", () => {
  for (const list of [DESERT_COLLIDERS.spawns.A, DESERT_COLLIDERS.spawns.B, DESERT_COLLIDERS.spawns.FFA]) {
    for (const sp of list) {
      assert.equal(
        isPointClear(sp.x, sp.z, DESERT_COLLIDERS, 0.52, sp.y),
        true,
        `Spawn (${sp.x}, ${sp.y}, ${sp.z}) reported blocked by isPointClear`,
      );
    }
  }

  // Bot config accepts desert
  const cfg = normalizeBotConfig({ mapId: "desert", mode: "TDM", botCount: 9, difficulty: "medium" });
  assert.equal(cfg.mapId, "desert");

  // Simulate 240 ticks (4 seconds at 60Hz) of offline TDM bot match on Khu Sa Mạc
  let simNow = 1000;
  const ctrl = createBotMatchController({
    arena: DESERT_COLLIDERS,
    config: cfg,
    weaponsApi,
    nowFn: () => simNow,
  });
  for (let t = 0; t < 240; t++) {
    simNow += 16.6667;
    ctrl.step(1 / 60);
  }
  const snap = ctrl.buildSnapshot();
  assert.equal(snap.players.length, 10);
  for (const p of snap.players) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z), `NaN pos on ${p.id}`);
    assert.ok(p.y >= 0 && p.y <= 12.0, `Out-of-range y=${p.y} on ${p.id}`);
  }

  // RoomManager hosts and starts a LAN room on desert
  const rm = new RoomManager(() => 1000);
  assert.ok(rm.arenas.desert && rm.arenas.desert.mapId === "desert");
  const fakeWs = { sendJson() {}, close() {} };
  const s1 = rm.handleHello(fakeWs, { name: "Alpha" });
  const created = rm.createRoom(s1, { name: "Sa Mac Test", map: "desert", mode: GAME_MODE.TDM, allowSoloTest: true });
  assert.equal(created.ok, true);
  assert.equal(created.room.map, "desert");
  assert.equal(created.room.arena.mapId, "desert");
});

test("UI/Showcase/IFF helpers and HTTP server expose all Khu Sa Mạc assets cleanly", async () => {
  assert.equal(normalizeMapId("desert"), "desert");
  assert.equal(ROOM_MAP_ASSETS.desert.name, "KHU SA MẠC");
  const placement = computeRoomPreviewPlacement({ mapId: "desert" });
  assert.equal(placement.mapId, "desert");
  assert.ok(placement.podiumPos.y === 4.2);

  // Regression gate: every visual group in DESERT_LAYOUT has matching collider coverage
  assert.ok(DESERT_LAYOUT.rimFences.length >= 13);
  for (const rf of DESERT_LAYOUT.rimFences) {
    const mx = 0.5 * (rf.p0[0] + rf.p1[0]);
    const mz = 0.5 * (rf.p0[1] + rf.p1[1]);
    assert.ok(
      DESERT_COLLIDERS.obbs.some((o) => o.tag === "rim_fence" && Math.hypot(o.cx - mx, o.cz - mz) < 0.1),
      `Missing rim_fence collider for ${rf.id}`,
    );
  }
  for (const cb of DESERT_LAYOUT.cliffButtresses) {
    assert.ok(
      DESERT_COLLIDERS.obbs.some((o) => o.tag === "cliff_buttress" && Math.hypot(o.cx - cb.pos[0], o.cz - cb.pos[2]) < 4.5),
      `Missing cliff_buttress collider near (${cb.pos.join(",")})`,
    );
  }
  for (const rc of DESERT_LAYOUT.rockClusters) {
    assert.ok(
      DESERT_COLLIDERS.obbs.some((o) => (o.tag === "desert_rock_walkable" || o.tag === "desert_rock_wall") && Math.hypot(o.cx - rc.pos[0], o.cz - rc.pos[2]) < 2.2),
      `Missing rockCluster collider near (${rc.pos.join(",")})`,
    );
  }

  const iff = computeIffUniformValues({ relation: "enemy", mapId: "desert", characterId: "swat" });
  assert.ok(iff.intensity > 0 && iff.hdrBoost > 0);

  const srv = createLanServer();
  const port = await srv.start(0, "127.0.0.1");
  try {
    const colRes = await fetch(`http://127.0.0.1:${port}/shared/maps/desert_colliders.json`);
    assert.equal(colRes.status, 200);
    const colJson = await colRes.json();
    assert.equal(colJson.mapId, "desert");
    assert.equal(colJson.heightfield.gridW, 97);

    const glbRes = await fetch(`http://127.0.0.1:${port}/model/dist/map_desert_jeep.glb`);
    assert.equal(glbRes.status, 200);
    const glbBuf = Buffer.from(await glbRes.arrayBuffer());
    assert.equal(glbBuf.subarray(0, 4).toString("ascii"), "glTF");

    for (const p of [
      "/model/dist/map_desert_watchtower.glb",
      "/model/dist/map_desert_catwalk_stair.glb",
      "/model/dist/map_desert_suspension_bridge.glb",
      "/model/dist/map_desert_radar.glb",
      "/assets/desert_sand_albedo.png",
      "/assets/desert_rock_albedo.png",
      "/assets/desert_adobe_albedo.png",
      "/assets/desert_bunker_albedo.png",
      "/assets/desert_wood_albedo.png",
      "/assets/desert_grate_rgba.png",
      "/js/desert_map.js",
      "/js/desert_details.js",
      "/js/desert_map_data.js",
    ]) {
      const r = await fetch(`http://127.0.0.1:${port}${p}`);
      assert.equal(r.status, 200, `Expected 200 for ${p}`);
    }

    const badRes = await fetch(`http://127.0.0.1:${port}/shared/maps/..%2f..%2fpackage.json`);
    assert.equal(badRes.status, 404);
  } finally {
    await srv.stop();
  }
});

test("Desert heightfield cliff slide, 0.50m Auto Step-Up, shared Ledge-Assist, rock climbing & anti-tunneling sub-steps", () => {
  const col = createMapCollision(DESERT_COLLIDERS);

  // 1. Walking from center pit toward steep West pit cliff without stairs must slide cleanly along cliff, not clip into heightfield
  const stCliff = { x: -10.2, y: 0.0, z: -2.0, vy: 0, grounded: true, onLadder: false };
  for (let i = 0; i < 60; i++) {
    const prevX = stCliff.x;
    const prevZ = stCliff.z;
    stCliff.x -= 5.8 * (1 / 60);
    stCliff.z -= 2.5 * (1 / 60);
    col.stepPlayerMovement(stCliff, { prevX, prevZ, moveForward: 1, isMoving: true, radius: 0.5 }, 1 / 60);
  }
  assert.ok(stCliff.x > -13.4, `Player penetrated steep West pit wall: x=${stCliff.x}`);
  assert.ok(stCliff.y < 1.0, `Player climbed shear pit wall without stairs: y=${stCliff.y}`);
  assert.ok(stCliff.z < -3.0, `Player failed to slide laterally along cliff edge: z=${stCliff.z}`);

  // 2. Auto Step-Up climbs 0.50m ledges smoothly without jumping, while blocking 0.56m wall
  const stepBoxes = [
    { x0: 0, x1: 2, y0: 0, y1: 0.5, z0: -1, z1: 1, tag: "wood_crate" },
    { x0: 2, x1: 4, y0: 0, y1: 1.0, z0: -1, z1: 1, tag: "sandbag" },
  ];
  const stepCol = createMapCollision({ bounds: { minX: -10, maxX: 10, minZ: -10, maxZ: 10 }, boxes: stepBoxes });
  const stStep = { x: -0.6, y: 0, z: 0, vy: 0, grounded: true, onLadder: false };
  for (let i = 0; i < 52; i++) {
    stStep.x += 4.5 * (1 / 60);
    stepCol.stepPlayerMovement(stStep, { moveForward: 1, isMoving: true, radius: 0.5 }, 1 / 60);
  }
  assert.equal(stStep.y, 1.0, `Expected 0.50m Auto Step-Up to reach 1.0m, got y=${stStep.y}`);

  // 3. Shared Ledge-Assist lets normal jump onto walkable desert rock boulder & Server clampAndResolvePlayerPos agrees
  const rockObb = DESERT_COLLIDERS.obbs.find((o) => o.tag === "desert_rock_walkable" && Math.abs(o.cx) < 8 && o.cy < 1.5);
  assert.ok(rockObb, "Expected walkable pit desert_rock_walkable boulder in colliders");
  const topRockY = rockObb.cy + rockObb.hy;
  const rockJump = { x: rockObb.cx, y: 0.0, z: rockObb.cz + rockObb.hz + 1.05, vy: 7.7, grounded: false, onLadder: false };
  for (let i = 0; i < 65; i++) {
    const prevX = rockJump.x;
    const prevZ = rockJump.z;
    if (i < 42) rockJump.z -= 4.8 * (1 / 60);
    col.stepPlayerMovement(rockJump, { prevX, prevZ, moveForward: i < 42 ? 1 : 0, isMoving: i < 42, radius: 0.5 }, 1 / 60);
    if (rockJump.grounded && i > 4) break;
  }
  assert.ok(rockJump.y >= topRockY - 0.08, `Expected normal jump with Ledge-Assist to land on boulder (${topRockY.toFixed(2)}m), got y=${rockJump.y}`);
  const srvRockClamp = clampAndResolvePlayerPos({ x: rockJump.x, y: rockJump.y, z: rockJump.z }, DESERT_COLLIDERS, 0.45, 0);
  assert.ok(Math.abs(srvRockClamp.y - rockJump.y) < 0.08, `Server clamp disagreed on boulder top: ${srvRockClamp.y} vs ${rockJump.y}`);

  // 4. Thin rim_fence blocks movement cleanly without tunneling even under heavy lag dt = 1/15s
  const fence = DESERT_COLLIDERS.obbs.find((o) => o.tag === "rim_fence" && o.hx < 0.3 && Math.abs(o.yaw) < 1e-3);
  if (fence) {
    const startZ = fence.cz + 1.0;
    const lagState = { x: fence.cx, y: fence.cy - fence.hy, z: startZ, vy: 0, grounded: true, onLadder: false };
    for (let i = 0; i < 10; i++) {
      const prevX = lagState.x;
      const prevZ = lagState.z;
      lagState.z -= 7.8 * (1 / 15);
      col.stepPlayerMovement(lagState, { prevX, prevZ, moveForward: 1, isMoving: true, radius: 0.5 }, 1 / 15);
    }
    assert.ok(lagState.z >= fence.cz + fence.hz + 0.35, `Anti-tunneling failed on rim_fence: z=${lagState.z} vs ${fence.cz}`);
  }
});
