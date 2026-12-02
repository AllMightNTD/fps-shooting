/**
 * Khu Sa Mạc rich instanced details (Photorealism Pass):
 * - Rustic timber rim & roadside guard fences (InstancedMesh)
 * - ~260 instanced chiseled angular sandstone rubble pebbles along roadsides, pit toes & cliff bases
 * - ~85 alpha-cutout dry desert sagebrush/grass scrub tufts tucked near rocks, walls & mesa rims
 * - Heavy-braced timber cliffside vista outposts bolted into sandstone shelves on North canyon walls
 * - Deepened warm-umber Wall-Base & Prop Contact AO (containers, jeeps, barriers, ammo crates, sandbags)
 * - Sunlit golden pit dust haze puffs + drifting fine dust motes (THREE.Points, strictly zero-GC update)
 */

import { sampleHeightfield } from "/js/spawn_rules.js";

function hashDet(i, seed = 909) {
  let n = Math.imul(i * 374761393 + seed * 668265263, 1274126177);
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function createDesertAoGradientTexture(THREE) {
  const c = document.createElement("canvas");
  c.width = 16;
  c.height = 64;
  const ctx = c.getContext("2d");
  const g = ctx.createLinearGradient(0, 0, 0, 64);
  g.addColorStop(0.0, "rgba(28, 15, 7, 0.72)");
  g.addColorStop(0.32, "rgba(36, 20, 10, 0.36)");
  g.addColorStop(0.70, "rgba(44, 24, 12, 0.10)");
  g.addColorStop(1.0, "rgba(48, 28, 16, 0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 16, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createRadialContactAoTexture(THREE) {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(32, 32, 4, 32, 32, 31);
  g.addColorStop(0.0, "rgba(22, 11, 5, 0.78)");
  g.addColorStop(0.50, "rgba(26, 14, 6, 0.44)");
  g.addColorStop(0.82, "rgba(36, 20, 10, 0.12)");
  g.addColorStop(1.0, "rgba(44, 24, 12, 0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createSoftDustSpriteTexture(THREE) {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0.0, "rgba(255, 224, 172, 0.85)");
  g.addColorStop(0.40, "rgba(232, 180, 118, 0.42)");
  g.addColorStop(0.76, "rgba(206, 144, 84, 0.12)");
  g.addColorStop(1.0, "rgba(190, 128, 72, 0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural alpha-cutout dry desert sagebrush & wild grass card texture (zero external image needed).
 */
function createDryScrubTexture(THREE) {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, 128, 128);

  // Draw 24 sunlit dry desert grass & sagebrush stems radiating naturally from base center
  for (let i = 0; i < 24; i++) {
    const t = i / 23;
    const spread = (t - 0.5) * 2.1;
    const startX = 64 + (hashDet(i, 301) - 0.5) * 18;
    const tipX = 64 + spread * 48 + (hashDet(i, 302) - 0.5) * 14;
    const tipY = 20 + Math.abs(spread) * 30 + hashDet(i, 303) * 24;
    const ctrlX = (startX + tipX) * 0.5 + spread * 12;
    const ctrlY = 74 + hashDet(i, 304) * 18;

    const shade = hashDet(i, 305);
    const r = Math.round(146 + shade * 42);
    const g = Math.round(132 + shade * 38);
    const b = Math.round(80 + shade * 26);
    ctx.strokeStyle = `rgb(${r},${g},${b})`;
    ctx.lineWidth = 3.2 + hashDet(i, 306) * 2.6;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(startX, 124);
    ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
    ctx.stroke();

    // Small sagebrush clusters along upper stems
    for (let k = 0; k < 3; k++) {
      const f = 0.45 + k * 0.22;
      const lx = (1 - f) * (1 - f) * startX + 2 * (1 - f) * f * ctrlX + f * f * tipX;
      const ly = (1 - f) * (1 - f) * 124 + 2 * (1 - f) * f * ctrlY + f * f * tipY;
      ctx.fillStyle = `rgb(${r + 14},${g + 12},${b + 8})`;
      ctx.beginPath();
      ctx.ellipse(lx + (k % 2 ? 4 : -4), ly, 4.5, 2.2, spread * 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.encoding = THREE.sRGBEncoding;
  tex.needsUpdate = true;
  return tex;
}

function buildInstanced(THREE, geo, mat, entries, name, { castShadow = false, receiveShadow = false } = {}) {
  if (!entries.length) return null;
  const inst = new THREE.InstancedMesh(geo, mat, entries.length);
  inst.name = name;
  inst.castShadow = castShadow;
  inst.receiveShadow = receiveShadow;
  inst.frustumCulled = false;
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let hasColor = false;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    dummy.position.set(e.p[0], e.p[1], e.p[2]);
    dummy.rotation.set(e.r ? e.r[0] : 0, e.r ? e.r[1] : 0, e.r ? e.r[2] : 0);
    dummy.scale.set(e.s ? e.s[0] : 1, e.s ? e.s[1] : 1, e.s ? e.s[2] : 1);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
    if (e.c !== undefined) {
      color.setHex(e.c);
      inst.setColorAt(i, color);
      hasColor = true;
    }
  }
  inst.instanceMatrix.needsUpdate = true;
  if (hasColor && inst.instanceColor) inst.instanceColor.needsUpdate = true;
  inst.matrixAutoUpdate = false;
  inst.updateMatrix();
  return inst;
}

/**
 * Add rustic wooden fence runs along pit rims, South ring road, and SE cliff road (single-source from layout.rimFences).
 */
function addRimTimberFences({ THREE, group, layout, woodMat, heightfield }) {
  const runs = (layout && Array.isArray(layout.rimFences) ? layout.rimFences : []).map((rf) => [rf.p0, rf.p1]);

  const postEntries = [];
  const railEntries = [];

  for (const [p0, p1] of runs) {
    const dx = p1[0] - p0[0];
    const dz = p1[1] - p0[1];
    const len = Math.hypot(dx, dz);
    if (len < 0.8) continue;
    const yaw = Math.atan2(dx, dz);
    const segs = Math.max(1, Math.round(len / 2.1));
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const x = p0[0] + dx * t;
      const z = p0[1] + dz * t;
      const y = sampleHeightfield(heightfield, x, z);
      const tilt = (hashDet(Math.round(x * 7 + z * 13), 401) - 0.5) * 0.09;
      postEntries.push({ p: [x, y + 0.52, z], r: [tilt, yaw, tilt * 0.6], s: [1, 1, 1] });
    }
    for (let i = 0; i < segs; i++) {
      const t0 = i / segs;
      const t1 = (i + 1) / segs;
      const ax = p0[0] + dx * t0;
      const az = p0[1] + dz * t0;
      const bx = p0[0] + dx * t1;
      const bz = p0[1] + dz * t1;
      const ay = sampleHeightfield(heightfield, ax, az);
      const by = sampleHeightfield(heightfield, bx, bz);
      const mx = 0.5 * (ax + bx);
      const mz = 0.5 * (az + bz);
      const my = 0.5 * (ay + by);
      const segLen = Math.hypot(bx - ax, bz - az);
      const pitch = -Math.atan2(by - ay, segLen);
      railEntries.push({ p: [mx, my + 0.84, mz], r: [pitch, yaw, 0], s: [1, 1, segLen + 0.08] });
      railEntries.push({ p: [mx, my + 0.44, mz], r: [pitch, yaw, 0], s: [1, 1, segLen + 0.08] });
    }
  }

  const postGeo = new THREE.BoxGeometry(0.11, 1.12, 0.11);
  const railGeo = new THREE.BoxGeometry(0.06, 0.11, 1.0);
  const posts = buildInstanced(THREE, postGeo, woodMat, postEntries, "desert_fence_posts", { castShadow: true, receiveShadow: true });
  const rails = buildInstanced(THREE, railGeo, woodMat, railEntries, "desert_fence_rails", { castShadow: true, receiveShadow: true });
  if (posts) group.add(posts);
  if (rails) group.add(rails);
}

/**
 * Scatter ~260 multi-faceted 3D sandstone boulders/pebbles (0.18..0.46m thick, foot-darkened AO)
 * along pit edges, cliff toes, road verges, and South ravine banks.
 */
function addAngularRubblePebbles({ THREE, group, rockMat, heightfield }) {
  // 12-faced sculpted angular sandstone chunk (no flat dried-leaf octagons!)
  const baseGeo = new THREE.DodecahedronGeometry(0.26, 0);
  const pos = baseGeo.attributes.position;
  const colArr = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const key =
      Math.round(vx * 128) * 73856093 ^
      Math.round(vy * 128) * 19349663 ^
      Math.round(vz * 128) * 83492791;
    const jx = 0.84 + 0.38 * hashDet(key, 617);
    const jy = vy < 0 ? 0.55 : (0.78 + 0.34 * hashDet(key, 619));
    const jz = 0.84 + 0.38 * hashDet(key, 623);
    pos.setXYZ(i, vx * jx, vy * jy, vz * jz);
    // Ground-contact vertex darkening at pebble bottom so stones settle naturally in sand
    const footShade = vy < -0.05 ? 0.50 : vy < 0.08 ? 0.80 : 1.0;
    colArr[i * 3] = footShade;
    colArr[i * 3 + 1] = footShade * 0.97;
    colArr[i * 3 + 2] = footShade * 0.94;
  }
  baseGeo.setAttribute("color", new THREE.BufferAttribute(colArr, 3));
  baseGeo.computeVertexNormals();
  const rubbleMat = rockMat.clone();
  rubbleMat.vertexColors = true;

  const stonePalette = [0xc28a62, 0xa86f4c, 0xd4a478, 0x8f5b3e, 0xb8825b];
  const entries = [];

  // Curated scatter bands: pit perimeter, cliff toes, South ravine banks & road edges
  const totalCandidates = 340;
  for (let i = 0; i < totalCandidates && entries.length < 260; i++) {
    const band = i % 4;
    let rx, rz;
    if (band === 0) {
      // Pit perimeter talus & pit floor corners
      const ang = hashDet(i, 711) * Math.PI * 2;
      const rad = 7.5 + hashDet(i, 712) * 5.2;
      rx = Math.cos(ang) * rad;
      rz = Math.sin(ang) * (rad * 0.88) - 1.0;
    } else if (band === 1) {
      // South ravine banks & underpass approaches
      rx = -20.5 + hashDet(i, 713) * 44.0;
      rz = 21.2 + hashDet(i, 714) * 9.8;
    } else if (band === 2) {
      // Outer ring shoulders & cliff toes
      const side = i % 8;
      if (side < 2) {
        rx = -36.8 + hashDet(i, 715) * 4.5;
        rz = -28.0 + hashDet(i, 716) * 56.0;
      } else if (side < 4) {
        rx = 32.5 + hashDet(i, 715) * 4.5;
        rz = -28.0 + hashDet(i, 716) * 56.0;
      } else if (side < 6) {
        rx = -34.0 + hashDet(i, 715) * 68.0;
        rz = -30.5 + hashDet(i, 716) * 8.5;
      } else {
        rx = -28.0 + hashDet(i, 715) * 56.0;
        rz = 13.0 + hashDet(i, 716) * 8.2;
      }
    } else {
      // Sparse roadside gravel stones around pit rim & North Pass
      rx = -24.0 + hashDet(i, 717) * 48.0;
      rz = -26.5 + hashDet(i, 718) * 46.0;
    }

    // Keep building footprints clear
    const inAdobe = rx > -36.5 && rx < -19.5 && rz > -15.2 && rz < 14.8;
    const inBunker = rx > 21.2 && rx < 34.8 && rz > -11.4 && rz < 9.6;
    if (inAdobe || inBunker) continue;

    const ry = sampleHeightfield(heightfield, rx, rz);
    if (ry > 9.5) continue;

    const sx = 0.62 + hashDet(i, 721) * 1.12;
    const sy = 0.68 + hashDet(i, 722) * 0.72;
    const sz = 0.62 + hashDet(i, 723) * 1.12;
    entries.push({
      p: [rx, ry + 0.08 * sy, rz],
      r: [hashDet(i, 724) * 0.55, hashDet(i, 725) * Math.PI * 2, hashDet(i, 726) * 0.55],
      s: [sx, sy, sz],
      c: stonePalette[i % stonePalette.length],
    });
  }

  const inst = buildInstanced(THREE, baseGeo, rubbleMat, entries, "desert_rubble_pebbles", {
    castShadow: false,
    receiveShadow: true,
  });
  if (inst) group.add(inst);
  return inst;
}

/**
 * Add ~85 alpha-cutout dry desert sagebrush & wild grass scrub tufts tucked near cliff rocks, walls & mesa rims.
 */
function addDesertScrubTufts({ THREE, group, heightfield, trackTex }) {
  const scrubTex = trackTex(createDryScrubTexture(THREE));
  const scrubMat = new THREE.MeshStandardMaterial({
    color: 0xd8cca0,
    map: scrubTex,
    alphaTest: 0.34,
    roughness: 0.96,
    metalness: 0.0,
    envMapIntensity: 0.35,
    side: THREE.DoubleSide,
  });

  // 3-plane crossed bush silhouette (anchored with bottom at y=0)
  const p1 = new THREE.PlaneGeometry(0.82, 0.62);
  p1.translate(0, 0.28, 0);
  const p2 = p1.clone();
  p2.rotateY(Math.PI / 3);
  const p3 = p1.clone();
  p3.rotateY((Math.PI * 2) / 3);
  const geos = [p1, p2, p3];
  const vCount = p1.attributes.position.count;
  const posArr = new Float32Array(vCount * 3 * 3);
  const nrmArr = new Float32Array(vCount * 3 * 3);
  const uvArr = new Float32Array(vCount * 2 * 3);
  const idxArr = [];
  for (let g = 0; g < 3; g++) {
    posArr.set(geos[g].attributes.position.array, g * vCount * 3);
    nrmArr.set(geos[g].attributes.normal.array, g * vCount * 3);
    uvArr.set(geos[g].attributes.uv.array, g * vCount * 2);
    const id = geos[g].index.array;
    for (let k = 0; k < id.length; k++) idxArr.push(id[k] + g * vCount);
    geos[g].dispose();
  }
  const tuftGeo = new THREE.BufferGeometry();
  tuftGeo.setAttribute("position", new THREE.BufferAttribute(posArr, 3));
  tuftGeo.setAttribute("normal", new THREE.BufferAttribute(nrmArr, 3));
  tuftGeo.setAttribute("uv", new THREE.BufferAttribute(uvArr, 2));
  tuftGeo.setIndex(idxArr);

  const spots = [
    [-19.5, 20.9], [-14.2, 20.8], [-3.8, 20.8], [4.4, 20.8], [13.2, 20.9], [19.5, 20.8],
    [-16.8, -14.6], [-8.8, -14.9], [8.8, -14.8], [16.5, -14.6],
    [-21.5, -24.0], [-10.5, -27.2], [10.8, -26.5], [20.5, -24.5],
    [-12.2, 10.6], [12.0, -9.8], [-11.8, -10.8], [11.8, 9.6],
    [-25.2, 21.8], [-22.4, 18.2], [23.0, 18.6], [31.2, 24.5], [32.2, 18.8],
    [-36.2, -14.2], [-36.2, 14.8], [36.2, -12.0], [36.2, 11.2],
  ];
  // Add scrub tufts tucked specifically along cliff toes & outer rim rocks (no floating bushes on bare center road!)
  for (let i = 0; i < 42; i++) {
    let sx, sz;
    if (i % 2 === 0) {
      sx = -35.0 + hashDet(i, 831) * 70.0;
      sz = i % 4 === 0 ? -30.5 + hashDet(i, 832) * 3.8 : 28.8 + hashDet(i, 832) * 3.8;
    } else {
      sx = i % 4 === 1 ? -38.0 + hashDet(i, 833) * 3.0 : 35.0 + hashDet(i, 833) * 3.0;
      sz = -26.0 + hashDet(i, 834) * 52.0;
    }
    spots.push([sx, sz]);
  }

  const scrubColors = [0xd4c892, 0xc4b882, 0xdfd4a0, 0xb8ad76];
  const entries = spots.map(([sx, sz], i) => {
    const sy = sampleHeightfield(heightfield, sx, sz);
    const sc = 0.68 + hashDet(i, 811) * 0.72;
    return {
      p: [sx, sy - 0.03, sz],
      r: [(hashDet(i, 813) - 0.5) * 0.14, hashDet(i, 812) * Math.PI * 2, (hashDet(i, 814) - 0.5) * 0.14],
      s: [sc, sc * (0.85 + hashDet(i, 815) * 0.35), sc],
      c: scrubColors[i % scrubColors.length],
    };
  });

  const inst = buildInstanced(THREE, tuftGeo, scrubMat, entries, "desert_scrub_tufts", {
    castShadow: false,
    receiveShadow: true,
  });
  if (inst) group.add(inst);
  return inst;
}

/**
 * Deepened Baked Contact / Wall-Base AO strips under adobe walls, concrete bunker, tunnels & tactical props.
 */
function addDesertBakedContactAo({ THREE, group, layout, heightfield, trackTex }) {
  const aoTex = trackTex(createDesertAoGradientTexture(THREE));
  const aoMat = new THREE.MeshBasicMaterial({
    map: aoTex,
    transparent: true,
    opacity: 0.86,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  });

  const stripEntries = [];
  const pushWallFoot = (w, floorY) => {
    const by0 = w.y0 ?? 0;
    if (Math.abs(by0 - floorY) > 0.35) return;
    const sx = w.x1 - w.x0;
    const sz = w.z1 - w.z0;
    const cx = 0.5 * (w.x0 + w.x1);
    const cz = 0.5 * (w.z0 + w.z1);
    if (sx >= sz) {
      stripEntries.push({ p: [cx, floorY + 0.026, w.z0 - 0.42], r: [-Math.PI * 0.5, 0, Math.PI], s: [sx + 0.35, 0.96, 1] });
      stripEntries.push({ p: [cx, floorY + 0.026, w.z1 + 0.42], r: [-Math.PI * 0.5, 0, 0], s: [sx + 0.35, 0.96, 1] });
    } else {
      stripEntries.push({ p: [w.x0 - 0.42, floorY + 0.026, cz], r: [-Math.PI * 0.5, 0, -Math.PI * 0.5], s: [sz + 0.35, 0.96, 1] });
      stripEntries.push({ p: [w.x1 + 0.42, floorY + 0.026, cz], r: [-Math.PI * 0.5, 0, Math.PI * 0.5], s: [sz + 0.35, 0.96, 1] });
    }
  };

  for (const w of layout.adobeWalls || []) pushWallFoot(w, 4.2);
  for (const w of layout.bunkerWalls || []) {
    pushWallFoot(w, 4.2);
    pushWallFoot(w, 7.6);
  }
  for (const arch of layout.rockArches || []) {
    const cx = 0.5 * (arch.x0 + arch.x1);
    const len = arch.x1 - arch.x0;
    stripEntries.push({ p: [cx, 0.03, arch.tunnelZ0 + 0.65], r: [-Math.PI * 0.5, 0, 0], s: [len + 0.6, 1.55, 1] });
    stripEntries.push({ p: [cx, 0.03, arch.tunnelZ1 - 0.65], r: [-Math.PI * 0.5, 0, Math.PI], s: [len + 0.6, 1.55, 1] });
  }

  // Contact AO strips under rustic rim fences & wood supply shack
  for (const rf of layout.rimFences || []) {
    const [x0, z0] = rf.p0;
    const [x1, z1] = rf.p1;
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 0.6) continue;
    const mx = 0.5 * (x0 + x1);
    const mz = 0.5 * (z0 + z1);
    const fy = Math.min(sampleHeightfield(heightfield, x0, z0), sampleHeightfield(heightfield, x1, z1), 4.2);
    const yaw = Math.atan2(dx, dz);
    stripEntries.push({ p: [mx, fy + 0.025, mz], r: [-Math.PI * 0.5, 0, -yaw], s: [0.58, len + 0.25, 1] });
  }

  const stripGeo = new THREE.PlaneGeometry(1, 1);
  const wallAo = buildInstanced(THREE, stripGeo, aoMat, stripEntries, "desert_wall_contact_ao");
  if (wallAo) group.add(wallAo);

  // Soft radial dark under-prop contact ovals anchoring containers, jeeps, jersey barriers, ammo crates, sandbags & rock clusters
  const ovalEntries = [];
  for (const obj of layout.objects || []) {
    const [px, py, pz] = obj.position;
    const yaw = obj.rotationY || 0;
    if (obj.asset === "container") {
      ovalEntries.push({ p: [px, py + 0.026, pz], r: [-Math.PI * 0.5, 0, -yaw], s: [8.0, 4.0, 1] });
    } else if (obj.asset === "desert_jeep") {
      ovalEntries.push({ p: [px, py + 0.026, pz], r: [-Math.PI * 0.5, 0, -yaw], s: [3.0, 5.1, 1] });
    } else if (obj.asset === "desert_jersey_barrier") {
      ovalEntries.push({ p: [px, py + 0.024, pz], r: [-Math.PI * 0.5, 0, -yaw], s: [3.4, 1.55, 1] });
    } else if (obj.asset === "desert_ammo_crate") {
      ovalEntries.push({ p: [px, py + 0.024, pz], r: [-Math.PI * 0.5, 0, -yaw], s: [1.95, 1.45, 1] });
    } else if (obj.asset === "sandbag") {
      ovalEntries.push({ p: [px, py + 0.024, pz], r: [-Math.PI * 0.5, 0, -yaw], s: [3.10, 1.65, 1] });
    } else if (obj.asset === "wood_crate") {
      ovalEntries.push({ p: [px, py + 0.024, pz], r: [-Math.PI * 0.5, 0, -yaw], s: [1.85, 1.85, 1] });
    } else if (obj.asset === "oil_barrel") {
      ovalEntries.push({ p: [px, py + 0.024, pz], r: [-Math.PI * 0.5, 0, 0], s: [1.15, 1.15, 1] });
    }
  }
  for (const rc of layout.rockClusters || []) {
    const [rx, rawY, rz] = rc.pos;
    const ry = Math.min(rawY, sampleHeightfield(heightfield, rx, rz));
    const sx = rc.scale ? rc.scale[0] : 1;
    const sz = rc.scale ? rc.scale[2] : 1;
    ovalEntries.push({ p: [rx, ry + 0.025, rz], r: [-Math.PI * 0.5, 0, -(rc.rotY || 0)], s: [3.4 * sx, 2.8 * sz, 1] });
  }
  const radialAoTex = trackTex(createRadialContactAoTexture(THREE));
  const ovalGeo = new THREE.PlaneGeometry(1, 1);
  const ovalMat = new THREE.MeshBasicMaterial({
    map: radialAoTex,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  const propAo = buildInstanced(THREE, ovalGeo, ovalMat, ovalEntries, "desert_prop_contact_ao");
  if (propAo) group.add(propAo);
}

/**
 * Dual-layer desert dust system:
 * 1) 340 fine sunlit drifting dust motes across the pit & canyon basin
 * 2) 26 soft large golden volumetric-feel dust haze puffs drifting inside the sunlit central quarry pit
 */
function addDesertDustPoints({ THREE, group, trackTex }) {
  const dustTex = trackTex(createSoftDustSpriteTexture(THREE));

  // Layer 1: Fine drifting dust motes (small subtle sunlit airborne sand grains — no large bokeh circles)
  const maxCount = 240;
  const positions = new Float32Array(maxCount * 3);
  const basePos = new Float32Array(maxCount * 3);
  const phases = new Float32Array(maxCount);

  for (let i = 0; i < maxCount; i++) {
    const inPit = i < maxCount * 0.65;
    const x = inPit ? (hashDet(i, 921) - 0.5) * 26.0 : (hashDet(i, 921) - 0.5) * 68.0;
    const z = inPit ? (hashDet(i, 922) - 0.5) * 24.0 - 1.0 : (hashDet(i, 922) - 0.5) * 58.0;
    const y = inPit ? 0.6 + hashDet(i, 923) * 6.8 : 4.6 + hashDet(i, 923) * 8.0;
    basePos[i * 3] = x;
    basePos[i * 3 + 1] = y;
    basePos[i * 3 + 2] = z;
    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;
    phases[i] = hashDet(i, 924) * Math.PI * 2;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setDrawRange(0, maxCount);

  const mat = new THREE.PointsMaterial({
    map: dustTex,
    color: 0xe6b478,
    size: 0.19,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
    sizeAttenuation: true,
  });

  const points = new THREE.Points(geo, mat);
  points.name = "desert_pit_dust_points";
  points.frustumCulled = false;
  group.add(points);

  // Layer 2: Soft sunlit golden dust haze puffs floating inside central quarry pit & North gorge!
  const puffCount = 12;
  const puffPos = new Float32Array(puffCount * 3);
  const puffBase = new Float32Array(puffCount * 3);
  const puffPhase = new Float32Array(puffCount);
  for (let i = 0; i < puffCount; i++) {
    const isGorge = i >= 8;
    const x = isGorge ? (hashDet(i, 951) - 0.5) * 14.0 : (hashDet(i, 951) - 0.5) * 18.0;
    const z = isGorge ? -28.0 - hashDet(i, 952) * 14.0 : (hashDet(i, 952) - 0.5) * 16.0 - 1.5;
    const y = isGorge ? 6.5 + hashDet(i, 953) * 4.5 : 2.2 + hashDet(i, 953) * 3.5;
    puffBase[i * 3] = x;
    puffBase[i * 3 + 1] = y;
    puffBase[i * 3 + 2] = z;
    puffPos[i * 3] = x;
    puffPos[i * 3 + 1] = y;
    puffPos[i * 3 + 2] = z;
    puffPhase[i] = hashDet(i, 954) * Math.PI * 2;
  }
  const puffGeo = new THREE.BufferGeometry();
  puffGeo.setAttribute("position", new THREE.BufferAttribute(puffPos, 3));
  const puffMat = new THREE.PointsMaterial({
    map: dustTex,
    color: 0xdfb27c,
    size: 9.2,
    transparent: true,
    opacity: 0.085,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const puffPoints = new THREE.Points(puffGeo, puffMat);
  puffPoints.name = "desert_pit_haze_puffs";
  puffPoints.frustumCulled = false;
  group.add(puffPoints);

  return {
    points,
    geo,
    positions,
    basePos,
    phases,
    maxCount,
    puffPoints,
    puffGeo,
    puffPos,
    puffBase,
    puffPhase,
    puffCount,
  };
}

/**
 * Attach all instanced details, baked contact AO, sturdy cliffside outposts, and sunlit pit dust.
 */
export function attachDesertAtmosphereDetails({
  THREE,
  group,
  layout,
  heightfield,
  woodMat,
  rockMat,
  trackTex,
}) {
  addRimTimberFences({ THREE, group, layout, woodMat, heightfield });
  const rubbleInst = addAngularRubblePebbles({ THREE, group, rockMat, heightfield });
  const scrubInst = addDesertScrubTufts({ THREE, group, heightfield, trackTex });
  // Cliffside vista outposts & pit alcoves are statically merged inside desert_map.js (-106 draw calls)
  addDesertBakedContactAo({ THREE, group, layout, heightfield, trackTex });
  const dust = addDesertDustPoints({ THREE, group, trackTex });

  let lastUpdateT = -1;

  function updateDetails(t, preset) {
    const showDust = Boolean(preset && preset.dustEnabled !== false);
    const isLow = preset && preset.id === "low";
    const isMed = preset && preset.id === "medium";
    dust.points.visible = showDust && !isLow;
    dust.puffPoints.visible = showDust && !isLow;
    if (scrubInst) scrubInst.visible = !isLow;

    if (!dust.points.visible) return;
    const activeCount = isMed ? 170 : dust.maxCount;
    if (dust.geo.drawRange.count !== activeCount) {
      dust.geo.setDrawRange(0, activeCount);
    }

    if (lastUpdateT >= 0 && Math.abs(t - lastUpdateT) < 0.032) return;
    lastUpdateT = t;

    const pos = dust.positions;
    const base = dust.basePos;
    const ph = dust.phases;
    for (let i = 0; i < activeCount; i++) {
      const idx = i * 3;
      const p = ph[i];
      const driftX = ((t * 0.72 + p * 3.1) % 14.0) - 7.0;
      const driftZ = Math.sin(t * 0.45 + p) * 1.15;
      const driftY = Math.sin(t * 0.62 + p * 1.7) * 0.48;
      pos[idx] = base[idx] + driftX;
      pos[idx + 1] = base[idx + 1] + driftY;
      pos[idx + 2] = base[idx + 2] + driftZ;
    }
    dust.geo.attributes.position.needsUpdate = true;

    const pPos = dust.puffPos;
    const pBase = dust.puffBase;
    const pPh = dust.puffPhase;
    for (let i = 0; i < dust.puffCount; i++) {
      const idx = i * 3;
      const p = pPh[i];
      pPos[idx] = pBase[idx] + Math.sin(t * 0.18 + p) * 2.4;
      pPos[idx + 1] = pBase[idx + 1] + Math.sin(t * 0.25 + p * 1.3) * 0.55;
      pPos[idx + 2] = pBase[idx + 2] + Math.cos(t * 0.16 + p) * 1.8;
    }
    dust.puffGeo.attributes.position.needsUpdate = true;
  }

  return {
    rubbleInst,
    scrubInst,
    dustPoints: dust.points,
    puffPoints: dust.puffPoints,
    updateDetails,
  };
}
