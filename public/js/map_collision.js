/**
 * MapCollision: AABB/OBB wall sliding, elevated walkable slabs, ladder climbing,
 * and pure-JS Triangle-BVH raycasting for bullet occlusion through windows & wrecks.
 * Dependency-free ES module (runs identically in Browser and Node.js tests).
 */

import {
  AUTO_STEP_HEIGHT,
  MAX_LEDGE_ASSIST_DROP,
  PLAYER_RADIUS,
  STAND_UP_CLEARANCE,
  WALKABLE_PROP_TAGS,
  computePropSupportFloorY,
  getColliderProfile,
  raycastHeightfield,
  resolveHorizontalCollision,
  sampleHeightfieldNormal,
} from "./spawn_rules.js";

export function rayIntersectsAABBWithNormal(ox, oy, oz, dx, dy, dz, box, maxDist = 200) {
  let tmin = 0.0;
  let tmax = maxDist;
  let hitAxis = -1;
  let hitSign = 1;
  const axes = [
    [ox, dx, box.x0, box.x1],
    [oy, dy, box.y0, box.y1],
    [oz, dz, box.z0, box.z1],
  ];
  for (let i = 0; i < 3; i++) {
    const o = axes[i][0];
    const d = axes[i][1];
    const b0 = axes[i][2];
    const b1 = axes[i][3];
    if (Math.abs(d) < 1e-8) {
      if (o < b0 || o > b1) return null;
      continue;
    }
    let t1 = (b0 - o) / d;
    let t2 = (b1 - o) / d;
    let s1 = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      s1 = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      hitAxis = i;
      hitSign = s1;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  if (tmin > tmax || tmin < 0) return null;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  if (hitAxis === 0) nx = hitSign;
  else if (hitAxis === 1) ny = hitSign;
  else if (hitAxis === 2) nz = hitSign;
  else {
    // Ray originated inside box: fall back to opposing ray direction
    const l = Math.hypot(dx, dy, dz) || 1;
    nx = -dx / l;
    ny = -dy / l;
    nz = -dz / l;
  }
  return { dist: tmin, nx, ny, nz };
}

export function rayIntersectsAABB(ox, oy, oz, dx, dy, dz, box, maxDist = 200) {
  const hit = rayIntersectsAABBWithNormal(ox, oy, oz, dx, dy, dz, box, maxDist);
  return hit ? hit.dist : null;
}

export function rayIntersectsOBBWithNormal(ox, oy, oz, dx, dy, dz, obb, maxDist = 200) {
  const c = Math.cos(obb.yaw);
  const s = Math.sin(obb.yaw);
  // World -> local (inverse rotation by -yaw around Y)
  const rx = ox - obb.cx;
  const ry = oy - obb.cy;
  const rz = oz - obb.cz;
  const lox = rx * c - rz * s;
  const loz = rx * s + rz * c;
  const ldx = dx * c - dz * s;
  const ldz = dx * s + dz * c;
  const hit = rayIntersectsAABBWithNormal(
    lox,
    ry,
    loz,
    ldx,
    dy,
    ldz,
    { x0: -obb.hx, x1: obb.hx, y0: -obb.hy, y1: obb.hy, z0: -obb.hz, z1: obb.hz },
    maxDist,
  );
  if (!hit) return null;
  // Local -> world normal rotation by +yaw around Y
  return {
    dist: hit.dist,
    nx: hit.nx * c + hit.nz * s,
    ny: hit.ny,
    nz: -hit.nx * s + hit.nz * c,
  };
}

export function rayIntersectsOBB(ox, oy, oz, dx, dy, dz, obb, maxDist = 200) {
  const hit = rayIntersectsOBBWithNormal(ox, oy, oz, dx, dy, dz, obb, maxDist);
  return hit ? hit.dist : null;
}

/**
 * Build a compact median-split AABB BVH over indexed triangle geometry.
 */
export function buildTriangleBVH(positions, indices, maxLeafTris = 12) {
  const triCount = indices ? (indices.length / 3) | 0 : (positions.length / 9) | 0;
  if (triCount <= 0) return null;

  const triBounds = new Float32Array(triCount * 6);
  const triCentroids = new Float32Array(triCount * 3);
  const triOrder = new Uint32Array(triCount);

  for (let t = 0; t < triCount; t++) {
    triOrder[t] = t;
    const i0 = (indices ? indices[t * 3] : t * 3) * 3;
    const i1 = (indices ? indices[t * 3 + 1] : t * 3 + 1) * 3;
    const i2 = (indices ? indices[t * 3 + 2] : t * 3 + 2) * 3;

    const x0 = positions[i0], y0 = positions[i0 + 1], z0 = positions[i0 + 2];
    const x1 = positions[i1], y1 = positions[i1 + 1], z1 = positions[i1 + 2];
    const x2 = positions[i2], y2 = positions[i2 + 1], z2 = positions[i2 + 2];

    const b = t * 6;
    triBounds[b] = Math.min(x0, x1, x2);
    triBounds[b + 1] = Math.min(y0, y1, y2);
    triBounds[b + 2] = Math.min(z0, z1, z2);
    triBounds[b + 3] = Math.max(x0, x1, x2);
    triBounds[b + 4] = Math.max(y0, y1, y2);
    triBounds[b + 5] = Math.max(z0, z1, z2);

    const c = t * 3;
    triCentroids[c] = (x0 + x1 + x2) / 3;
    triCentroids[c + 1] = (y0 + y1 + y2) / 3;
    triCentroids[c + 2] = (z0 + z1 + z2) / 3;
  }

  const nodes = [];
  function buildNode(start, end) {
    const nodeIdx = nodes.length;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let k = start; k < end; k++) {
      const b = triOrder[k] * 6;
      if (triBounds[b] < minX) minX = triBounds[b];
      if (triBounds[b + 1] < minY) minY = triBounds[b + 1];
      if (triBounds[b + 2] < minZ) minZ = triBounds[b + 2];
      if (triBounds[b + 3] > maxX) maxX = triBounds[b + 3];
      if (triBounds[b + 4] > maxY) maxY = triBounds[b + 4];
      if (triBounds[b + 5] > maxZ) maxZ = triBounds[b + 5];
    }
    const count = end - start;
    const node = { minX, minY, minZ, maxX, maxY, maxZ, left: -1, right: -1, start, count };
    nodes.push(node);

    if (count <= maxLeafTris) return nodeIdx;

    const ex = maxX - minX, ey = maxY - minY, ez = maxZ - minZ;
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const midVal =
      axis === 0 ? 0.5 * (minX + maxX) : axis === 1 ? 0.5 * (minY + maxY) : 0.5 * (minZ + maxZ);

    let i = start;
    let j = end - 1;
    while (i <= j) {
      const cVal = triCentroids[triOrder[i] * 3 + axis];
      if (cVal < midVal) {
        i++;
      } else {
        const tmp = triOrder[i];
        triOrder[i] = triOrder[j];
        triOrder[j] = tmp;
        j--;
      }
    }
    let split = i;
    if (split === start || split === end) {
      split = start + (count >> 1);
    }

    node.left = buildNode(start, split);
    node.right = buildNode(split, end);
    node.count = 0;
    return nodeIdx;
  }

  buildNode(0, triCount);
  return { positions, indices, triOrder, nodes };
}

/**
 * Reconstruct a triangle BVH object directly from pre-baked flat typed arrays.
 */
export function hydrateBakedTriangleBVH(positions, indices, triOrder, nodeBounds, nodeMeta) {
  if (!positions || !triOrder || !nodeBounds || !nodeMeta) return null;
  if (positions.length < 9 || positions.length % 3 !== 0) return null;
  if (indices && (indices.length < 3 || indices.length % 3 !== 0)) return null;
  if (nodeMeta.length === 0 || nodeMeta.length % 4 !== 0) return null;

  const nodeCount = nodeMeta.length / 4;
  if (nodeBounds.length < nodeCount * 6 || triOrder.length === 0) return null;

  const triCount = indices ? indices.length / 3 : Math.floor(positions.length / 9);
  const nodes = new Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) {
    const b = i * 6;
    const m = i * 4;
    const minX = nodeBounds[b];
    const minY = nodeBounds[b + 1];
    const minZ = nodeBounds[b + 2];
    const maxX = nodeBounds[b + 3];
    const maxY = nodeBounds[b + 4];
    const maxZ = nodeBounds[b + 5];
    if (
      !Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(minZ) ||
      !Number.isFinite(maxX) || !Number.isFinite(maxY) || !Number.isFinite(maxZ) ||
      minX > maxX || minY > maxY || minZ > maxZ
    ) {
      return null;
    }

    const left = nodeMeta[m];
    const right = nodeMeta[m + 1];
    const start = nodeMeta[m + 2];
    const count = nodeMeta[m + 3];
    if (start < 0 || count < 0) return null;

    if (count > 0) {
      if (start + count > triOrder.length) return null;
      for (let k = start; k < start + count; k++) {
        const t = triOrder[k];
        if (t < 0 || t >= triCount) return null;
      }
    } else {
      if (
        left < -1 || left >= nodeCount || right < -1 || right >= nodeCount ||
        left === i || right === i || left === 0 || right === 0
      ) {
        return null;
      }
    }

    nodes[i] = { minX, minY, minZ, maxX, maxY, maxZ, left, right, start, count };
  }
  return { positions, indices: indices || null, triOrder, nodes };
}

function rayAABBNode(ox, oy, oz, invX, invY, invZ, n, maxDist) {
  let t1 = (n.minX - ox) * invX;
  let t2 = (n.maxX - ox) * invX;
  let tmin = Math.min(t1, t2);
  let tmax = Math.max(t1, t2);

  t1 = (n.minY - oy) * invY;
  t2 = (n.maxY - oy) * invY;
  tmin = Math.max(tmin, Math.min(t1, t2));
  tmax = Math.min(tmax, Math.max(t1, t2));

  t1 = (n.minZ - oz) * invZ;
  t2 = (n.maxZ - oz) * invZ;
  tmin = Math.max(tmin, Math.min(t1, t2));
  tmax = Math.min(tmax, Math.max(t1, t2));

  return tmax >= Math.max(0.0, tmin) && tmin <= maxDist;
}

/**
 * Raycast against a local-space TriangleBVH using Moller-Trumbore intersection.
 */
export function raycastTriangleBVH(bvh, ox, oy, oz, dx, dy, dz, maxDist = 200) {
  if (!bvh || !bvh.nodes.length) return null;
  const invX = Math.abs(dx) > 1e-10 ? 1.0 / dx : 1e12;
  const invY = Math.abs(dy) > 1e-10 ? 1.0 / dy : 1e12;
  const invZ = Math.abs(dz) > 1e-10 ? 1.0 / dz : 1e12;
  const { positions, indices, triOrder, nodes } = bvh;

  let bestT = maxDist;
  let hitTri = -1;
  let hitNx = 0, hitNy = 1, hitNz = 0;
  const stack = [0];

  while (stack.length > 0) {
    const n = nodes[stack.pop()];
    if (!rayAABBNode(ox, oy, oz, invX, invY, invZ, n, bestT)) continue;

    if (n.count > 0) {
      for (let k = n.start; k < n.start + n.count; k++) {
        const t = triOrder[k];
        const i0 = (indices ? indices[t * 3] : t * 3) * 3;
        const i1 = (indices ? indices[t * 3 + 1] : t * 3 + 1) * 3;
        const i2 = (indices ? indices[t * 3 + 2] : t * 3 + 2) * 3;

        const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
        const e1x = positions[i1] - ax, e1y = positions[i1 + 1] - ay, e1z = positions[i1 + 2] - az;
        const e2x = positions[i2] - ax, e2y = positions[i2 + 1] - ay, e2z = positions[i2 + 2] - az;

        const px = dy * e2z - dz * e2y;
        const py = dz * e2x - dx * e2z;
        const pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-8) continue;

        const invDet = 1.0 / det;
        const tx = ox - ax, ty = oy - ay, tz = oz - az;
        const u = (tx * px + ty * py + tz * pz) * invDet;
        if (u < 0.0 || u > 1.0) continue;

        const qx = ty * e1z - tz * e1y;
        const qy = tz * e1x - tx * e1z;
        const qz = tx * e1y - ty * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * invDet;
        if (v < 0.0 || u + v > 1.0) continue;

        const dist = (e2x * qx + e2y * qy + e2z * qz) * invDet;
        if (dist >= 1e-4 && dist < bestT) {
          bestT = dist;
          hitTri = t;
          const nx = e1y * e2z - e1z * e2y;
          const ny = e1z * e2x - e1x * e2z;
          const nz = e1x * e2y - e1y * e2x;
          const nl = Math.hypot(nx, ny, nz) || 1.0;
          hitNx = nx / nl;
          hitNy = ny / nl;
          hitNz = nz / nl;
        }
      }
    } else {
      if (n.left >= 0) stack.push(n.left);
      if (n.right >= 0) stack.push(n.right);
    }
  }

  return hitTri >= 0 ? { dist: bestT, nx: hitNx, ny: hitNy, nz: hitNz } : null;
}

/**
 * Create a unified collision & raycast controller for a loaded map.
 */
export function createMapCollision({
  bounds = { minX: -35, maxX: 35, minZ: -45, maxZ: 45 },
  boxes = [],
  obbs = [],
  walkableSlabs = [],
  ladders = [],
  bvhEntries = [],
  heightfield = null,
} = {}) {
  const bvhTags = new Set(["warehouse_wall", "warehouse_lintel", "warehouse_sill", "warehouse_roof", "truck_hood", "truck_cab_lower", "truck_cab_roof", "truck_bed", "watchtower_leg", "watchtower_deck", "watchtower_parapet", "watchtower_roof"]);

  function getSupportFloorY(x, z, curY) {
    // Delegates to shared heightfield + prop-surface logic (walkableSlabs + walkable prop tops + OBBs).
    return computePropSupportFloorY(x, z, curY, walkableSlabs, boxes, obbs, heightfield);
  }

  function findLadder(x, y, z) {
    for (let i = 0; i < ladders.length; i++) {
      const l = ladders[i];
      const d = Math.hypot(x - l.x, z - l.z);
      if (d <= (l.radius || 0.72) && y >= l.minY - 0.15 && y <= l.maxY + 0.15) {
        return l;
      }
    }
    return null;
  }

  function resolveHorizontal(pos, crouched, radius = PLAYER_RADIUS, prone = false, airCrouched = false, grounded = true, vy = 0) {
    resolveHorizontalCollision(pos, {
      boxes,
      obbs,
      walkableSlabs,
      heightfield,
      bounds,
      radius,
      crouched,
      prone,
      grounded,
      airCrouched,
      vy,
    });
  }

  function canStandUp(x, y, z, radius = PLAYER_RADIUS - 0.03, targetHeight = STAND_UP_CLEARANCE) {
    const minCheckY = targetHeight < 1.5 ? 0.52 : 1.05;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b.bulletOnly) continue;
      if (x >= b.x0 - radius && x <= b.x1 + radius && z >= b.z0 - radius && z <= b.z1 + radius) {
        const baseY = b.y0 ?? 0;
        if (baseY > y + minCheckY && baseY < y + targetHeight) return false;
      }
    }
    return true;
  }

  /** Clamp upward vertical motion under overhead overhangs/lintels instead of pushing backward horizontally. */
  function clampAgainstCeiling(state, prevY, pHeight, radius) {
    if (state.vy <= 0) return;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b.bulletOnly) continue;
      const by0 = b.y0 ?? 0;
      if (by0 <= prevY + 0.5) continue;
      if (state.x < b.x0 - radius || state.x > b.x1 + radius ||
          state.z < b.z0 - radius || state.z > b.z1 + radius) continue;
      if (prevY + pHeight <= by0 + 0.06 && state.y + pHeight > by0) {
        state.y = by0 - pHeight - 0.01;
        state.vy = 0;
      }
    }
  }

  function stepLadderClimb(state, ladder, moveForward, jumpHeld, dt) {
    state.onLadder = true;
    const climbInput = jumpHeld ? 1 : moveForward;
    state.vy = climbInput > 0.1 ? 3.8 : climbInput < -0.1 ? -3.4 : 0.0;
    state.y += state.vy * dt;
    state.x += (ladder.x - state.x) * Math.min(1, 10 * dt);
    state.z += (ladder.z - state.z) * Math.min(1, 10 * dt);
    state.grounded = false;

    if (state.y >= ladder.maxY - 0.04 && climbInput > 0) {
      state.y = ladder.maxY;
      state.x = ladder.exitX;
      state.z = ladder.exitZ;
      state.vy = 0;
      state.onLadder = false;
      state.grounded = true;
    } else if (state.y <= ladder.minY) {
      state.y = ladder.minY;
      state.vy = 0;
      state.onLadder = false;
      state.grounded = true;
    }
  }

  /**
   * Step vertical motion, walkable slab/prop landings, heightfield cliff slide, ladder climb,
   * auto step-up (≤ 0.50m), shared Ledge-Assist, and anti-tunneling fixed sub-stepping (max 4 steps).
   */
  function stepPlayerMovementSingle(state, { moveForward = 0, isMoving = false, jumpHeld = false, crouched = false, prone = false, airCrouched = false, radius = PLAYER_RADIUS }, dt) {
    const ladder = prone ? null : findLadder(state.x, state.y, state.z);
    if (ladder && (state.onLadder || (moveForward > 0.1 || jumpHeld) || (state.y > 0.2 && moveForward < -0.1))) {
      stepLadderClimb(state, ladder, moveForward, jumpHeld, dt);
      return;
    }

    const wasGrounded = state.grounded;
    const { pHeight, isAirCrouch } = getColliderProfile({ crouched, prone, grounded: wasGrounded, airCrouched });
    const prevY = state.y;
    state.onLadder = false;
    state.vy -= 22 * dt;
    state.y += state.vy * dt;
    clampAgainstCeiling(state, prevY, pHeight, radius);

    const floorY = getSupportFloorY(state.x, state.z, state.y);
    // Allow snappy landings on walkable slabs/props while protecting Crouch-Jump gate on >1.22m vehicles
    const maxSnapUp = (wasGrounded || isAirCrouch) ? (AUTO_STEP_HEIGHT + 0.04) : MAX_LEDGE_ASSIST_DROP;
    const canLandOnFloor = state.vy <= 0 && prevY >= floorY - maxSnapUp;
    const stickDownSlope =
      wasGrounded &&
      !jumpHeld &&
      state.vy <= 0 &&
      prevY > floorY &&
      prevY - floorY <= AUTO_STEP_HEIGHT + 0.02;
    if (state.y <= 0 || (canLandOnFloor && state.y <= floorY) || stickDownSlope) {
      state.y = Math.max(0, floorY);
      state.vy = 0;
      state.grounded = true;
    } else {
      state.grounded = false;
    }

    const inAir = !state.grounded;
    resolveHorizontal(state, crouched, radius, prone, inAir && (airCrouched || crouched), state.grounded, state.vy);

    // Auto Step-Up (≤ 0.50m): run after wall/cliff slide so grounded lateral movement steps smoothly without snagging
    if (state.grounded && (isMoving || moveForward !== 0)) {
      const stepFloor = getSupportFloorY(state.x, state.z, state.y + AUTO_STEP_HEIGHT + 1e-4);
      if (stepFloor > state.y && stepFloor <= state.y + AUTO_STEP_HEIGHT + 1e-4) {
        state.y = stepFloor;
        state.vy = 0;
      }
    }
  }

  function stepPlayerMovement(state, opts = {}, rawDt = 1 / 60) {
    const dt = Math.min(Math.max(Number(rawDt) || 0, 0), 1 / 12);
    const subSteps = Math.min(4, Math.max(1, Math.ceil(dt / (1 / 60))));
    const subDt = subSteps > 0 ? dt / subSteps : dt;
    const hasPrev = Number.isFinite(opts.prevX) && Number.isFinite(opts.prevZ) && subSteps > 1;
    const stepDx = hasPrev ? (state.x - opts.prevX) / subSteps : 0;
    const stepDz = hasPrev ? (state.z - opts.prevZ) / subSteps : 0;
    if (hasPrev) {
      state.x = opts.prevX;
      state.z = opts.prevZ;
    }
    for (let s = 0; s < subSteps; s++) {
      if (hasPrev) {
        state.x += stepDx;
        state.z += stepDz;
      }
      stepPlayerMovementSingle(state, opts, subDt);
    }
  }

  /**
   * Raycast shot against ground, static AABBs, and exact Triangle-BVH entries.
   */
  function raycastShot(ox, oy, oz, dx, dy, dz, maxDist = 200) {
    let bestDist = maxDist;
    let bestHit = null;

    if (heightfield) {
      const hfT = raycastHeightfield(heightfield, ox, oy, oz, dx, dy, dz, bestDist);
      if (hfT !== null && hfT < bestDist) {
        bestDist = hfT;
        const hx = ox + dx * hfT;
        const hy = oy + dy * hfT;
        const hz = oz + dz * hfT;
        const nrm = sampleHeightfieldNormal(heightfield, hx, hz);
        bestHit = {
          dist: hfT,
          x: hx,
          y: hy,
          z: hz,
          nx: nrm.nx,
          ny: nrm.ny,
          nz: nrm.nz,
          tag: "terrain",
        };
      }
    } else if (dy < -1e-6 && oy > 0) {
      const tGround = -oy / dy;
      if (tGround >= 0 && tGround < bestDist) {
        bestDist = tGround;
        bestHit = {
          dist: tGround,
          x: ox + dx * tGround,
          y: 0,
          z: oz + dz * tGround,
          nx: 0,
          ny: 1,
          nz: 0,
          tag: "ground",
        };
      }
    }

    const useBvh = bvhEntries.length > 0;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b.moveOnly) continue;
      if (useBvh && b.tag && bvhTags.has(b.tag)) continue;
      const hit = rayIntersectsAABBWithNormal(ox, oy, oz, dx, dy, dz, b, bestDist);
      if (hit !== null && hit.dist < bestDist) {
        bestDist = hit.dist;
        bestHit = {
          dist: hit.dist,
          x: ox + dx * hit.dist,
          y: oy + dy * hit.dist,
          z: oz + dz * hit.dist,
          nx: hit.nx,
          ny: hit.ny,
          nz: hit.nz,
          tag: b.tag || "box",
        };
      }
    }

    for (let i = 0; i < obbs.length; i++) {
      const o = obbs[i];
      if (o.moveOnly) continue;
      if (useBvh && o.tag && bvhTags.has(o.tag)) continue;
      const hit = rayIntersectsOBBWithNormal(ox, oy, oz, dx, dy, dz, o, bestDist);
      if (hit !== null && hit.dist < bestDist) {
        bestDist = hit.dist;
        bestHit = {
          dist: hit.dist,
          x: ox + dx * hit.dist,
          y: oy + dy * hit.dist,
          z: oz + dz * hit.dist,
          nx: hit.nx,
          ny: hit.ny,
          nz: hit.nz,
          tag: o.tag || "obb",
        };
      }
    }

    if (useBvh) {
      for (let i = 0; i < bvhEntries.length; i++) {
        const entry = bvhEntries[i];
        if (entry.worldBox) {
          const tb = rayIntersectsAABB(ox, oy, oz, dx, dy, dz, entry.worldBox, bestDist);
          if (tb === null) continue;
        }
        // Transform ray to mesh local space via inverse 4x4 matrix array (column-major)
        const m = entry.invMatrix;
        const lox = m[0] * ox + m[4] * oy + m[8] * oz + m[12];
        const loy = m[1] * ox + m[5] * oy + m[9] * oz + m[13];
        const loz = m[2] * ox + m[6] * oy + m[10] * oz + m[14];
        const ldx = m[0] * dx + m[4] * dy + m[8] * dz;
        const ldy = m[1] * dx + m[5] * dy + m[9] * dz;
        const ldz = m[2] * dx + m[6] * dy + m[10] * dz;
        const scaleLen = Math.hypot(ldx, ldy, ldz) || 1.0;
        const hit = raycastTriangleBVH(
          entry.bvh,
          lox,
          loy,
          loz,
          ldx / scaleLen,
          ldy / scaleLen,
          ldz / scaleLen,
          bestDist * scaleLen,
        );
        if (hit) {
          const wDist = hit.dist / scaleLen;
          if (wDist < bestDist) {
            bestDist = wDist;
            // Transform local face normal to world space via (invMatrix^T) and orient toward incoming ray
            let wnx = m[0] * hit.nx + m[1] * hit.ny + m[2] * hit.nz;
            let wny = m[4] * hit.nx + m[5] * hit.ny + m[6] * hit.nz;
            let wnz = m[8] * hit.nx + m[9] * hit.ny + m[10] * hit.nz;
            const nLen = Math.hypot(wnx, wny, wnz) || 1.0;
            wnx /= nLen;
            wny /= nLen;
            wnz /= nLen;
            if (wnx * dx + wny * dy + wnz * dz > 0) {
              wnx = -wnx;
              wny = -wny;
              wnz = -wnz;
            }
            bestHit = {
              dist: wDist,
              x: ox + dx * wDist,
              y: oy + dy * wDist,
              z: oz + dz * wDist,
              nx: wnx,
              ny: wny,
              nz: wnz,
              tag: entry.tag || "bvh",
            };
          }
        }
      }
    }

    return bestHit;
  }

  return {
    bounds,
    boxes,
    obbs,
    walkableSlabs,
    ladders,
    heightfield,
    bvhEntries,
    getSupportFloorY,
    findLadder,
    resolveHorizontal,
    canStandUp,
    stepPlayerMovement,
    raycastShot,
  };
}

/**
 * Build lightweight color-coded wireframe overlay (`F3` debug) visualizing boxes, OBBs, walkable slabs, and steep heightfield cliffs.
 */
export function buildColliderDebugGroup(THREE, collision) {
  const grp = new THREE.Group();
  grp.name = "collider_debug_overlay";
  if (!collision) return grp;

  const WALKABLE_TAGS = WALKABLE_PROP_TAGS;
  const solidBoxVerts = [];
  const walkableVerts = [];
  const moveOnlyVerts = [];
  const solidObbVerts = [];
  const cliffVerts = [];

  const pushBox = (arr, cx, cy, cz, hx, hy, hz, yaw = 0) => {
    const c = yaw ? Math.cos(yaw) : 1;
    const s = yaw ? Math.sin(yaw) : 0;
    const pts = [];
    for (const sy of [-1, 1]) {
      for (const [lx, lz] of [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]]) {
        pts.push(cx + lx * c + lz * s, cy + sy * hy, cz - lx * s + lz * c);
      }
    }
    const edges = [
      0, 1, 1, 2, 2, 3, 3, 0,
      4, 5, 5, 6, 6, 7, 7, 4,
      0, 4, 1, 5, 2, 6, 3, 7,
    ];
    for (let i = 0; i < edges.length; i++) {
      const idx = edges[i] * 3;
      arr.push(pts[idx], pts[idx + 1], pts[idx + 2]);
    }
  };

  for (const b of collision.boxes || []) {
    if (b.bulletOnly) continue;
    const by0 = b.y0 ?? 0;
    const cx = 0.5 * (b.x0 + b.x1);
    const cy = 0.5 * (by0 + b.y1);
    const cz = 0.5 * (b.z0 + b.z1);
    const hx = 0.5 * (b.x1 - b.x0);
    const hy = 0.5 * (b.y1 - by0);
    const hz = 0.5 * (b.z1 - b.z0);
    const target = b.moveOnly
      ? moveOnlyVerts
      : WALKABLE_TAGS.has(b.tag)
        ? walkableVerts
        : solidBoxVerts;
    pushBox(target, cx, cy, cz, hx, hy, hz, 0);
  }
  for (const s of collision.walkableSlabs || []) {
    pushBox(
      walkableVerts,
      0.5 * (s.x0 + s.x1),
      0.5 * (s.y0 + s.y1),
      0.5 * (s.z0 + s.z1),
      0.5 * (s.x1 - s.x0),
      0.5 * (s.y1 - s.y0),
      0.5 * (s.z1 - s.z0),
      0,
    );
  }
  for (const o of collision.obbs || []) {
    if (o.bulletOnly) continue;
    const target = o.moveOnly
      ? moveOnlyVerts
      : WALKABLE_TAGS.has(o.tag)
        ? walkableVerts
        : solidObbVerts;
    pushBox(target, o.cx, o.cy, o.cz, o.hx, o.hy, o.hz, o.yaw || 0);
  }
  const hf = collision.heightfield;
  if (hf && Array.isArray(hf.heights) && hf.heights.length) {
    const { gridW, gridD, minX, maxX, minZ, maxZ, heights } = hf;
    const cellX = (maxX - minX) / Math.max(1, gridW - 1);
    const cellZ = (maxZ - minZ) / Math.max(1, gridD - 1);
    for (let iz = 1; iz < gridD - 1; iz++) {
      const wz = minZ + iz * cellZ;
      for (let ix = 1; ix < gridW - 1; ix++) {
        const wx = minX + ix * cellX;
        const i = iz * gridW + ix;
        const n = sampleHeightfieldNormal(hf, wx, wz);
        if (n.ny < 0.62) {
          const h0 = heights[i] + 0.06;
          const hx1 = heights[i + 1] + 0.06;
          const hz1 = heights[i + gridW] + 0.06;
          cliffVerts.push(wx, h0, wz, wx + cellX, hx1, wz, wx, h0, wz, wx, hz1, wz + cellZ);
        }
      }
    }
  }

  const addLayer = (verts, colorHex, name) => {
    if (!verts.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    const mat = new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.85, depthWrite: false });
    const lines = new THREE.LineSegments(geo, mat);
    lines.name = name;
    lines.frustumCulled = false;
    grp.add(lines);
  };
  addLayer(solidBoxVerts, 0x00e5ff, "debug_solid_boxes");
  addLayer(solidObbVerts, 0xff44ff, "debug_solid_obbs");
  addLayer(walkableVerts, 0x4dff6e, "debug_walkable_surfaces");
  addLayer(moveOnlyVerts, 0xffd633, "debug_move_only");
  addLayer(cliffVerts, 0xff5522, "debug_heightfield_cliffs");
  return grp;
}

