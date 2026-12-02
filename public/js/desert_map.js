/**
 * Three.js Scene Builder for Map 4 — Khu Sa Mạc (Desert Canyon Compound, 84m x 76m — Photorealism Pass).
 *
 * Visual & Performance Architecture:
 * - Ridged + domain-warped Python canyon heightmap with steep stratified quarry pit walls,
 *   sculpted cliff buttress/overhang .glb formations, and flat-topped rocky sandstone mesa horizon.
 * - Vertex-baked 8-direction Horizon Cavity AO on terrain + wall-base grime/dust shader hook on
 *   Adobe & Bunker walls (zero-pass GTAO/AO grounding preserving MSAA & 60fps).
 * - Single-program 3-Layer Ground Splat (Sand + Compacted Dirt Road/Ruts + Coarse Gravel Scree) +
 *   Dual-Scale Anti-Tiling Triplanar Stratified Sandstone GLSL (`desert_terrain_triplanar_v2`).
 * - Harsh raking desert sunlight + low terracotta bounce hemisphere + warm orange-sand Exp2 fog
 *   + perforated camo netting casting dappled shadows via MeshDepthMaterial.
 * - Strictly 1 shadow-casting DirectionalLight (`castShadow = true` always invariant so Low->High
 *   produces 0 compileShader / 0 linkProgram).
 */

import { attachDesertAtmosphereDetails } from "/js/desert_details.js";
import { DESERT_COLLIDERS, DESERT_LAYOUT } from "/js/desert_map_data.js";
import { QUALITY_PRESETS, updateTexturesAnisotropyInPlace } from "/js/graphics_quality.js";
import { yieldToUI } from "/js/loading_manager.js";
import { buildTriangleBVH, createMapCollision } from "/js/map_collision.js";
import { sampleHeightfield } from "/js/spawn_rules.js";

export const DESERT_FOG_HEX = 0xd9a878;
export const DESERT_SUN_POS = Object.freeze({ x: -58, y: 36, z: -26 });

const DESERT_CONTAINER_PALETTE = [0x465c6e, 0x824c32, 0x525d42];
const DESERT_BARREL_PALETTE = [0x505a42, 0x7c3e2a, 0x4c5054];

function decodeBase64ToArrayBuffer(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function hash2Des(ix, iz) {
  let n = Math.imul(ix * 374761393 + iz * 668265263 + 90917, 1274126177);
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function noise2Des(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const a = hash2Des(ix, iz);
  const b = hash2Des(ix + 1, iz);
  const c = hash2Des(ix, iz + 1);
  const d = hash2Des(ix + 1, iz + 1);
  return (a * (1 - ux) + b * ux) * (1 - uz) + (c * (1 - ux) + d * ux) * uz;
}

function fbm2Des(x, z, octaves = 3) {
  let px = x;
  let pz = z;
  let v = 0;
  let a = 0.54;
  for (let k = 0; k < octaves; k++) {
    v += a * noise2Des(px, pz);
    const nx = 0.8 * px + 0.6 * pz;
    const nz = -0.6 * px + 0.8 * pz;
    px = nx * 2.02 + 13.1;
    pz = nz * 2.02 - 8.7;
    a *= 0.48;
  }
  return v;
}

function ridged2Des(x, z, octaves = 3) {
  let px = x;
  let pz = z;
  let v = 0;
  let a = 0.55;
  let norm = 0;
  for (let k = 0; k < octaves; k++) {
    const r = 1.0 - Math.abs(2.0 * noise2Des(px, pz) - 1.0);
    v += a * r * r;
    norm += a;
    const nx = 0.8 * px + 0.6 * pz;
    const nz = -0.6 * px + 0.8 * pz;
    px = nx * 2.05 + 7.4;
    pz = nz * 2.05 - 9.2;
    a *= 0.46;
  }
  return v / Math.max(1e-5, norm);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Determine footstep surface audio type on Khu Sa Mạc ("metal" | "concrete" | "dirt").
 */
export function sampleDesertSurface(x, y, z) {
  if (y >= 7.85) return "metal";
  if (y >= 3.6 && y <= 4.5) {
    if (x >= 1.0 && x <= 4.0 && z >= -15.4 && z <= 12.8) return "metal";
    if (x >= 3.8 && x <= 11.2 && z >= 8.0 && z <= 11.0) return "metal";
    if (x >= -15.0 && x <= 1.2 && z >= -7.6 && z <= -4.8) return "metal";
  }
  if (x >= 19.5 && x <= 34.8 && z >= -11.8 && z <= 14.6 && y >= 4.0) return "concrete";
  return "dirt";
}

/**
 * Bake 256x256 world-space 3-layer desert ground splat & geological mask:
 * R = compacted dirt road + dual vehicle wheel tracks encircling pit, North Pass & SE ramp
 * G = coarse fractured sandstone gravel / scree (pit floor, ravine, cliff toes & stony patches)
 * B = macro organic earth tone blotches + subtle crevice darkening
 * A = macro sandstone geological strata phase warp
 */
async function buildDesertWorldMaskAsync(THREE, heightfield, yieldFn) {
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  const { minX, maxX, minZ, maxZ } = heightfield;

  for (let py = 0; py < size; py++) {
    if (py % 128 === 0 && py > 0 && yieldFn) await yieldFn();
    const wz = minZ + (py / (size - 1)) * (maxZ - minZ);
    for (let px = 0; px < size; px++) {
      const wx = minX + (px / (size - 1)) * (maxX - minX);
      const idx = (py * size + px) * 4;
      const h = sampleHeightfield(heightfield, wx, wz);

      // 1. Compacted dirt roads + realistic dual tire-rut tracks
      const warpRoad = (fbm2Des(wx * 0.08 + 1.3, wz * 0.08 - 2.7, 2) - 0.5) * 1.65;
      const rx = Math.abs(wx) + warpRoad * 0.55;
      const rz = Math.abs(wz + 1.0) + warpRoad * 0.45;
      const ringDist = Math.max(rx / 18.2, rz / 17.2);
      const onRingRoad = h > 3.65 && h < 4.7 ? Math.exp(-Math.pow((ringDist - 1.0) / 0.21, 2)) : 0.0;
      const onNorthPass = h > 3.7 && h < 5.1 && wz < -14.5 ? Math.exp(-Math.pow((wx + warpRoad * 0.7) / 5.4, 2)) * 0.92 : 0.0;
      const onSeRamp = wx > 20.0 && wx < 32.5 && wz > 9.5 && wz < 29.0
        ? Math.exp(-Math.pow((wx - 27.6 + warpRoad * 0.5) / 3.8, 2)) * 0.88
        : 0.0;
      const onAdobeLane = h > 3.8 && h < 4.6 && wx > -35.0 && wx < -24.0 && wz > -6.5 && wz < 17.5 ? 0.62 : 0.0;

      // Parallel wheel ruts carved cleanly into compacted dirt roads
      const rutRing = Math.exp(-Math.pow(Math.abs(ringDist - 0.94) / 0.032, 2)) + Math.exp(-Math.pow(Math.abs(ringDist - 1.06) / 0.032, 2));
      const rutNorth = wz < -15.0 ? Math.exp(-Math.pow(Math.abs(Math.abs(wx + warpRoad * 0.4) - 1.05) / 0.42, 2)) : 0.0;
      const rutFactor = 0.74 + 0.26 * clamp(Math.max(rutRing * onRingRoad, rutNorth * onNorthPass), 0, 1);
      const dirtRoad = clamp(Math.max(onRingRoad, onNorthPass, onSeRamp, onAdobeLane) * rutFactor, 0, 1);

      // 2. Coarse rocky gravel & talus scree (pit floor edges, South ravine, cliff bases & patchy rubble)
      const nMacro = fbm2Des(wx * 0.078 + 4.1, wz * 0.078 - 2.9, 3);
      const nDetail = fbm2Des(wx * 0.21 - 5.2, wz * 0.21 + 3.4, 2);
      const inPit = h < 0.85 && wz < 14.0;
      const inRavine = h < 1.15 && wz > 18.0;
      const pitWallToe = inPit ? smoothstep(6.2, 12.2, Math.max(Math.abs(wx), Math.abs(wz + 1.0) * 1.08)) : 0.0;
      const pitPatch = inPit ? smoothstep(0.36, 0.72, nMacro) * 0.68 : 0.0;
      const cliffToe = smoothstep(4.35, 5.8, h) * (1.0 - smoothstep(6.2, 10.5, h));
      const openScree = smoothstep(0.56, 0.80, nMacro * 0.7 + nDetail * 0.3) * (1.0 - dirtRoad * 0.65) * 0.58;
      const gravel = clamp(
        Math.max(
          pitWallToe * 0.92,
          pitPatch,
          inRavine ? 0.68 + nDetail * 0.3 : 0.0,
          cliffToe * 0.88,
          openScree,
        ),
        0,
        1,
      );

      // 3. Macro organic soil blotches (value around 0.5 = neutral, <0.5 = darker damp ochre, >0.5 = sunlit pale sand)
      const blotch = clamp(fbm2Des(wx * 0.055 - 3.3, wz * 0.055 + 8.1, 3), 0, 1);

      // 4. Geological strata warp
      const strataWarp = clamp(fbm2Des(wx * 0.042 - 7.2, wz * 0.042 + 6.4, 2), 0, 1);

      data[idx] = Math.round(dirtRoad * 255);
      data[idx + 1] = Math.round(gravel * 255);
      data[idx + 2] = Math.round(blotch * 255);
      data[idx + 3] = Math.round(strataWarp * 255);
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Inject lightweight wall-base grime, desert dust & subtle weathering streaks into static masonry materials.
 * Uses 0 extra textures and shares a single cache key for Adobe & Concrete Bunker walls.
 */
function injectDesertWallWeathering(mat, cacheKey = "desert_wall_weather_v1") {
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vWallWPos;
        varying vec3 vWallWNrm;`,
      )
      .replace(
        "#include <beginnormal_vertex>",
        `#include <beginnormal_vertex>
        vWallWNrm = normalize( mat3( modelMatrix ) * objectNormal );`,
      )
      .replace(
        "#include <worldpos_vertex>",
        `#include <worldpos_vertex>
        vWallWPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vWallWPos;
        varying vec3 vWallWNrm;`,
      )
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        float wTier = vWallWPos.y < 3.95 ? 0.0 : (vWallWPos.y < 7.25 ? 4.2 : 7.6);
        float wAbove = max(0.0, vWallWPos.y - wTier);
        float wFoot = 1.0 - smoothstep(0.0, 1.35, wAbove);
        float wVert = 1.0 - abs(normalize(vWallWNrm).y);
        float wStreak = 0.5 + 0.5 * sin(vWallWPos.x * 1.9 + vWallWPos.z * 2.1 + sin(vWallWPos.x * 0.55 - vWallWPos.z * 0.48) * 2.6);
        // Ground-contact grime & sandy dust creep along wall feet so structures never look pasted on
        float wAo = 1.0 - wFoot * wVert * (0.40 + 0.14 * wStreak);
        vec3 wDustTint = vec3(0.84, 0.64, 0.46);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * wDustTint, wFoot * wVert * 0.42) * wAo;
        // Subtle macro weathering variation breaking uniformity across long bunker & adobe facades
        float wMacro = 0.90 + 0.13 * sin(vWallWPos.x * 0.33 + vWallWPos.z * 0.37) * cos(vWallWPos.y * 0.48 + 0.7);
        diffuseColor.rgb *= wMacro;`,
      );
  };
}

/**
 * Merge axis-aligned or rotated box specs into 1 static BufferGeometry with consistent world-meter UVs.
 * Accepts either { x0, x1, y0, y1, z0, z1 } or { sx, sy, sz, pos: [x,y,z], rotY?, rot?, parentRotY? }.
 */
function mergeStaticBoxesWithWorldUV(THREE, boxesSpec, uvScale = 0.28) {
  if (!boxesSpec || !boxesSpec.length) return null;
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const pAttr = unitBox.attributes.position;
  const nAttr = unitBox.attributes.normal;
  const baseIdx = unitBox.index.array;
  const vCount = pAttr.count;
  const iCount = baseIdx.length;

  const totalVerts = boxesSpec.length * vCount;
  const totalIdx = boxesSpec.length * iCount;
  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const idx = totalVerts > 65535 ? new Uint32Array(totalIdx) : new Uint16Array(totalIdx);

  const qParent = new THREE.Quaternion();
  const qChild = new THREE.Quaternion();
  const euler = new THREE.Euler(0, 0, 0, "XYZ");
  const vPos = new THREE.Vector3();
  const vNrm = new THREE.Vector3();

  for (let bi = 0; bi < boxesSpec.length; bi++) {
    const b = boxesSpec[bi];
    const hasBounds = b.x0 !== undefined;
    const sx = hasBounds ? b.x1 - b.x0 : b.sx;
    const sy = hasBounds ? b.y1 - b.y0 : b.sy;
    const sz = hasBounds ? b.z1 - b.z0 : b.sz;
    const cx = hasBounds ? 0.5 * (b.x0 + b.x1) : b.pos[0];
    const cy = hasBounds ? 0.5 * (b.y0 + b.y1) : b.pos[1];
    const cz = hasBounds ? 0.5 * (b.z0 + b.z1) : b.pos[2];
    const hasRot = Boolean(!hasBounds && (b.rot || b.rotY || b.parentRotY));
    if (hasRot) {
      qParent.setFromEuler(euler.set(0, b.parentRotY ?? b.rotY ?? 0, 0));
      if (b.rot) {
        qChild.setFromEuler(euler.set(b.rot[0], b.rot[1], b.rot[2]));
        qParent.multiply(qChild);
      }
    }

    const vOff = bi * vCount;
    const iOff = bi * iCount;

    for (let v = 0; v < vCount; v++) {
      const lx = pAttr.getX(v);
      const ly = pAttr.getY(v);
      const lz = pAttr.getZ(v);
      const nx = nAttr.getX(v);
      const ny = nAttr.getY(v);
      const nz = nAttr.getZ(v);

      let wx;
      let wy;
      let wz;
      let wnx;
      let wny;
      let wnz;
      if (hasRot) {
        vPos.set(lx * sx, ly * sy, lz * sz).applyQuaternion(qParent);
        wx = cx + vPos.x;
        wy = cy + vPos.y;
        wz = cz + vPos.z;
        vNrm.set(nx, ny, nz).applyQuaternion(qParent);
        wnx = vNrm.x;
        wny = vNrm.y;
        wnz = vNrm.z;
      } else {
        wx = cx + lx * sx;
        wy = cy + ly * sy;
        wz = cz + lz * sz;
        wnx = nx;
        wny = ny;
        wnz = nz;
      }

      const d3 = (vOff + v) * 3;
      pos[d3] = wx;
      pos[d3 + 1] = wy;
      pos[d3 + 2] = wz;
      norm[d3] = wnx;
      norm[d3 + 1] = wny;
      norm[d3 + 2] = wnz;

      const d2 = (vOff + v) * 2;
      if (Math.abs(wny) > 0.5) {
        uv[d2] = wx * uvScale;
        uv[d2 + 1] = wz * uvScale;
      } else if (Math.abs(wnx) > 0.5) {
        uv[d2] = wz * uvScale;
        uv[d2 + 1] = wy * uvScale;
      } else {
        uv[d2] = wx * uvScale;
        uv[d2 + 1] = wy * uvScale;
      }
    }
    for (let k = 0; k < iCount; k++) {
      idx[iOff + k] = baseIdx[k] + vOff;
    }
  }

  unitBox.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(norm, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  return geo;
}

function pushLocalBox(targetArr, origin, parentRotY, lx, ly, lz, sx, sy, sz, rot = null) {
  const yaw = parentRotY || 0;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  targetArr.push({
    sx,
    sy,
    sz,
    pos: [origin[0] + lx * cosY + lz * sinY, origin[1] + ly, origin[2] - lx * sinY + lz * cosY],
    parentRotY: yaw,
    ...(rot ? { rot } : null),
  });
}

function mergeCamoCanopyGeometries(THREE, camoCanopySpecs) {
  if (!camoCanopySpecs || !camoCanopySpecs.length) return null;
  const parts = [];
  let totalVerts = 0;
  let totalIdx = 0;
  const mat4 = new THREE.Matrix4();
  const posVec = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const unitScale = new THREE.Vector3(1, 1, 1);

  for (const [ax, ay, az, aw, ad, tiltX, tiltZ] of camoCanopySpecs) {
    const cGeo = new THREE.PlaneGeometry(aw, ad, 4, 4);
    const cp = cGeo.attributes.position;
    for (let vi = 0; vi < cp.count; vi++) {
      const vx = cp.getX(vi) / (aw * 0.5);
      const vy = cp.getY(vi) / (ad * 0.5);
      cp.setZ(vi, -0.26 * (1.0 - vx * vx) * (1.0 - vy * vy));
    }
    cGeo.computeVertexNormals();
    quat.setFromEuler(euler.set(-Math.PI * 0.5 + tiltX, 0, tiltZ));
    mat4.compose(posVec.set(ax, ay, az), quat, unitScale);
    cGeo.applyMatrix4(mat4);
    totalVerts += cGeo.attributes.position.count;
    totalIdx += cGeo.index.array.length;
    parts.push(cGeo);
  }

  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const idx = new Uint16Array(totalIdx);
  let vOff = 0;
  let iOff = 0;
  for (const g of parts) {
    const pArr = g.attributes.position.array;
    const nArr = g.attributes.normal.array;
    const uArr = g.attributes.uv.array;
    const iArr = g.index.array;
    pos.set(pArr, vOff * 3);
    norm.set(nArr, vOff * 3);
    uv.set(uArr, vOff * 2);
    for (let k = 0; k < iArr.length; k++) idx[iOff + k] = iArr[k] + vOff;
    vOff += g.attributes.position.count;
    iOff += iArr.length;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  merged.setAttribute("normal", new THREE.BufferAttribute(norm, 3));
  merged.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  merged.setIndex(new THREE.BufferAttribute(idx, 1));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Build terrain BufferGeometry from Python heightfield (97x89) with offline 8-direction Horizon Cavity AO
 * baked directly into vertex colors (deepens pit walls, rock crevices, ravine corners & cliff toes at 0ms GPU cost).
 */
function buildHeightfieldGeometry(THREE, hf) {
  const { gridW, gridD, minX, maxX, minZ, maxZ, heights } = hf;
  const vCount = gridW * gridD;
  const pos = new Float32Array(vCount * 3);
  const uv = new Float32Array(vCount * 2);
  const colors = new Float32Array(vCount * 3);

  const dirs = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
    [0.707, 0.707], [-0.707, 0.707], [0.707, -0.707], [-0.707, -0.707],
  ];
  const radii = [1.4, 3.2, 6.5];

  for (let iz = 0; iz < gridD; iz++) {
    const wz = minZ + (iz / (gridD - 1)) * (maxZ - minZ);
    for (let ix = 0; ix < gridW; ix++) {
      const wx = minX + (ix / (gridW - 1)) * (maxX - minX);
      const i = iz * gridW + ix;
      const h = heights[i];
      pos[i * 3] = wx;
      pos[i * 3 + 1] = h;
      pos[i * 3 + 2] = wz;
      uv[i * 2] = wx * 0.24;
      uv[i * 2 + 1] = wz * 0.24;

      // 8-direction horizon occlusion (GTAO-style baked cavity darkening)
      let occSum = 0.0;
      for (let d = 0; d < dirs.length; d++) {
        const dx = dirs[d][0];
        const dz = dirs[d][1];
        let maxSin = 0.0;
        for (let r = 0; r < radii.length; r++) {
          const dist = radii[r];
          const sh = sampleHeightfield(hf, wx + dx * dist, wz + dz * dist);
          const dh = sh - h;
          if (dh > 0.04) {
            const sinAng = dh / Math.hypot(dist, dh);
            if (sinAng > maxSin) maxSin = sinAng;
          }
        }
        occSum += maxSin;
      }
      const meanOcc = occSum / dirs.length;
      // Warm-shifted shadow darkening in deep crevices, pit corners & cliff bases
      const ao = clamp(1.0 - meanOcc * 0.88, 0.34, 1.0);
      // Slight elevation warmth shift (deeper terracotta in low crevices, sun-bleached ochre high up)
      const elevTint = smoothstep(5.0, 20.0, h);
      colors[i * 3] = clamp(ao * (0.98 + elevTint * 0.04), 0.28, 1.0);
      colors[i * 3 + 1] = clamp(Math.pow(ao, 1.09) * (0.96 + elevTint * 0.02), 0.24, 1.0);
      colors[i * 3 + 2] = clamp(Math.pow(ao, 1.18) * (0.93 - elevTint * 0.03), 0.20, 1.0);
    }
  }

  const quadCount = (gridW - 1) * (gridD - 1);
  const indices = new Uint32Array(quadCount * 6);
  let ptr = 0;
  for (let iz = 0; iz < gridD - 1; iz++) {
    for (let ix = 0; ix < gridW - 1; ix++) {
      const a = iz * gridW + ix;
      const b = a + 1;
      const c = a + gridW;
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Build flat-topped layered red-sandstone outer mesa plateau extending from heightfield out to r = 240m.
 * Eliminates smooth yellow dunes peeking above cliff rims; keeps North Canyon Gorge open to warm dusty haze.
 */
function buildOuterMesaSkirtGeometry(THREE, hf) {
  const rings = 14;
  const segs = 104;
  const verts = (rings + 1) * (segs + 1);
  const pos = new Float32Array(verts * 3);
  const uv = new Float32Array(verts * 2);
  const colors = new Float32Array(verts * 3);
  const hx = hf.maxX - 1.0;
  const hz = hf.maxZ - 1.0;

  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const scale = 1.0 + Math.pow(t, 1.6) * 4.2;
    for (let s = 0; s <= segs; s++) {
      const ang = (s / segs) * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const expP = 0.22 + 0.78 * t;
      const rx = Math.sign(ca) * Math.pow(Math.abs(ca), expP) * hx * scale;
      const rz = Math.sign(sa) * Math.pow(Math.abs(sa), expP) * hz * scale;

      const edgeH = sampleHeightfield(hf, clamp(rx, hf.minX, hf.maxX), clamp(rz, hf.minZ, hf.maxZ));
      let wy;
      let ao = 0.94;
      if (r === 0) {
        wy = edgeH - 0.14;
      } else {
        const isNorthPass = rz < -36 && Math.abs(rx) < 17.0;
        const passDip = isNorthPass ? (1.0 - smoothstep(5.5, 16.5, Math.abs(rx))) * 0.86 : 0.0;
        const ridge = ridged2Des(rx * 0.022 + 2.4, rz * 0.022 - 3.7, 3);
        const flatCut = fbm2Des(rx * 0.015 - 4.1, rz * 0.015 + 5.2, 2);
        // Flat-topped terraced canyon tableland around y = 19..26m (never bulging round yellow dunes!)
        const plateauBase = 19.8 + (ridge - 0.45) * 6.5 + (flatCut - 0.5) * 3.8;
        const stepH = 3.2;
        const frac = ((plateauBase % stepH) + stepH) % stepH / stepH;
        const tiered = Math.floor(plateauBase / stepH) * stepH + smoothstep(0.12, 0.44, frac) * stepH;
        const passFloor = 5.4 + smoothstep(0.0, 0.7, t) * 4.5 + ridge * 2.2;
        const targetH = tiered * (1.0 - passDip) + passFloor * passDip;
        const blend = smoothstep(0.0, 0.22, t);
        wy = edgeH * (1.0 - blend) + targetH * blend;
        // Subtle horizon drop past r > 170m so distant mesas blend naturally into warm fog
        wy -= smoothstep(0.76, 1.0, t) * 5.5;
        ao = clamp(0.76 + 0.24 * ridge - passDip * 0.18, 0.58, 1.0);
      }

      const i = r * (segs + 1) + s;
      pos[i * 3] = rx;
      pos[i * 3 + 1] = wy;
      pos[i * 3 + 2] = rz;
      uv[i * 2] = rx * 0.14;
      uv[i * 2 + 1] = rz * 0.14;
      colors[i * 3] = ao;
      colors[i * 3 + 1] = ao * 0.96;
      colors[i * 3 + 2] = ao * 0.91;
    }
  }

  const indices = new Uint32Array(rings * segs * 6);
  let ptr = 0;
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segs; s++) {
      const a = r * (segs + 1) + s;
      const b = a + 1;
      const c = a + (segs + 1);
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = d;
      indices[ptr++] = c;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Single-program 3-Layer Splat (Sand + Compacted Dirt Road + Coarse Gravel) + Dual-Scale Anti-Tiling
 * Triplanar Stratified Sandstone MeshStandardMaterial (`desert_terrain_triplanar_v2`).
 */
function createTriplanarTerrainMaterial({ THREE, sandMaps, dirtAlbedo, gravelAlbedo, rockAlbedo, desertMask, hf }) {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    map: sandMaps.albedo,
    normalMap: sandMaps.normal,
    normalScale: new THREE.Vector2(1.32, 1.32),
    roughnessMap: sandMaps.mr,
    roughness: 0.95,
    metalness: 0.0,
    envMapIntensity: 0.42,
  });

  const maskBounds = new THREE.Vector4(hf.minX, hf.minZ, hf.maxX - hf.minX, hf.maxZ - hf.minZ);
  mat.customProgramCacheKey = () => "desert_terrain_triplanar_v2";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRockMap = { value: rockAlbedo };
    shader.uniforms.uDirtMap = { value: dirtAlbedo };
    shader.uniforms.uGravelMap = { value: gravelAlbedo };
    shader.uniforms.uDesertMask = { value: desertMask };
    shader.uniforms.uMaskBounds = { value: maskBounds };

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vDesertWPos;
        varying vec3 vDesertWNrm;`,
      )
      .replace(
        "#include <beginnormal_vertex>",
        `#include <beginnormal_vertex>
        vDesertWNrm = normalize( mat3( modelMatrix ) * objectNormal );`,
      )
      .replace(
        "#include <worldpos_vertex>",
        `#include <worldpos_vertex>
        vDesertWPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform sampler2D uRockMap;
        uniform sampler2D uDirtMap;
        uniform sampler2D uGravelMap;
        uniform sampler2D uDesertMask;
        uniform vec4 uMaskBounds;
        varying vec3 vDesertWPos;
        varying vec3 vDesertWNrm;
        vec3 sampleTriplanarRock(sampler2D tex, vec3 wp, vec3 tw, float sc, vec2 off) {
          vec3 rx = mapTexelToLinear(texture2D(tex, wp.zy * sc + off)).rgb;
          vec3 ry = mapTexelToLinear(texture2D(tex, wp.xz * sc + off)).rgb;
          vec3 rz = mapTexelToLinear(texture2D(tex, wp.xy * sc + off)).rgb;
          return rx * tw.x + ry * tw.y + rz * tw.z;
        }`,
      )
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        vec2 dMaskUv = clamp((vDesertWPos.xz - uMaskBounds.xy) / uMaskBounds.zw, 0.0, 1.0);
        vec4 dMask = texture2D(uDesertMask, dMaskUv);
        vec3 dWN = normalize(vDesertWNrm);
        float dUp = clamp(dWN.y, 0.0, 1.0);

        // 1. 3-Layer Ground Splat + Dual-Scale Anti-Tiling Triplanar Sandstone (branch-guarded for high FPS!)
        float dPitWall = (1.0 - smoothstep(3.65, 4.08, vDesertWPos.y)) * (1.0 - smoothstep(0.68, 0.92, dUp));
        float dSlopeRock = 1.0 - smoothstep(0.54, 0.86, dUp);
        float dHighMesa = smoothstep(5.4, 9.8, vDesertWPos.y) * 0.90;
        float dRockW = clamp(max(max(dSlopeRock, dPitWall), dHighMesa) + dMask.g * 0.18, 0.0, 1.0);

        vec3 dGroundCol = diffuseColor.rgb;
        vec3 dDirtCol = diffuseColor.rgb;
        if (dRockW < 0.99 || dUp > 0.78) {
          vec2 gUvA = vDesertWPos.xz * 0.28;
          vec2 gUvRot = vec2(vDesertWPos.x * 0.8 + vDesertWPos.z * 0.6, -vDesertWPos.x * 0.6 + vDesertWPos.z * 0.8);
          vec3 dDirtMacro = mapTexelToLinear(texture2D(uDirtMap, gUvA)).rgb;
          vec3 dDirtMicro = mapTexelToLinear(texture2D(uDirtMap, gUvRot * 0.86 + vec2(0.41, 0.17))).rgb;
          dDirtCol = mix(dDirtMacro, dDirtMicro, 0.44);
          // Fine sandy mineral grain breaks macro tiling & foreground blur at 1m distance
          dGroundCol = mix(dGroundCol, dGroundCol * (0.86 + 0.30 * dDirtMicro), 0.55);
          if (dRockW < 0.99) {
            vec3 dGravelMacro = mapTexelToLinear(texture2D(uGravelMap, vDesertWPos.xz * 0.36)).rgb;
            vec3 dGravelMicro = mapTexelToLinear(texture2D(uGravelMap, gUvRot * 1.02 + vec2(0.23, 0.67))).rgb;
            vec3 dGravelCol = mix(dGravelMacro, dGravelMicro, 0.42);
            dGroundCol = mix(dGroundCol, dDirtCol, clamp(dMask.r * 0.92, 0.0, 1.0));
            dGroundCol = mix(dGroundCol, dGravelCol, clamp(dMask.g * 0.88, 0.0, 1.0));
            float dBlotch = 0.84 + 0.30 * dMask.b;
            dGroundCol *= mix(vec3(0.95, 0.89, 0.82), vec3(1.06, 1.02, 0.96), dMask.b) * dBlotch;
          }
        }

        vec3 dRockCol = dGroundCol;
        if (dRockW > 0.01) {
          vec3 dAbsN = abs(dWN);
          vec3 dTriW = pow(dAbsN, vec3(4.5));
          dTriW /= max(dTriW.x + dTriW.y + dTriW.z, 1e-4);
          // Macro 3-axis triplanar + single dominant-axis non-harmonic fine rock tap kills tiling at half cost
          vec3 dRockMacro = sampleTriplanarRock(uRockMap, vDesertWPos, dTriW, 0.082, vec2(0.0, 0.0));
          vec2 dFineUv = dAbsN.y > max(dAbsN.x, dAbsN.z)
            ? vDesertWPos.xz
            : (dAbsN.x > dAbsN.z ? vDesertWPos.zy : vDesertWPos.xy);
          vec3 dRockFine = mapTexelToLinear(texture2D(uRockMap, dFineUv * 0.213 + vec2(0.37, 0.73))).rgb;
          dRockCol = mix(dRockMacro, dRockFine, 0.42);

          // Rich height-driven geological strata palette (Navajo terracotta / sienna / pale buff)
          float dStrataPhase = vDesertWPos.y * 1.18 + dMask.a * 4.4 + sin(vDesertWPos.x * 0.045 - vDesertWPos.z * 0.042) * 0.85;
          float dBandA = 0.5 + 0.5 * sin(dStrataPhase);
          float dBandB = 0.5 + 0.5 * sin(dStrataPhase * 2.75 + 1.3);
          float dFissure = smoothstep(0.92, 0.995, abs(sin(dStrataPhase * 1.95)));
          vec3 dGeoTint = mix(vec3(0.88, 0.70, 0.58), vec3(1.10, 0.96, 0.84), dBandA);
          dGeoTint *= mix(vec3(0.94, 0.88, 0.82), vec3(1.05, 0.99, 0.92), dBandB);
          dRockCol *= dGeoTint * (1.0 - dFissure * 0.16);

          // Dusting of ochre sand settled lightly onto flat horizontal cliff benches & mesa tops
          float dTopDust = smoothstep(0.80, 0.96, dUp) * smoothstep(5.5, 14.0, vDesertWPos.y) * 0.36;
          dRockCol = mix(dRockCol, dDirtCol * 1.04, dTopDust);
        }

        diffuseColor.rgb = mix(dGroundCol, dRockCol, dRockW);`,
      );
  };
  return mat;
}

/**
 * Procedural Rayleigh desert sky dome (deep azure zenith -> warm apricot desert dust horizon + solar glare).
 */
function buildDesertSkyDome(THREE, sunDir) {
  const skyGeo = new THREE.SphereGeometry(320, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float elev = clamp(d.y, 0.0, 1.0);
        vec3 zenith = vec3(0.18, 0.42, 0.74);
        vec3 midSky = vec3(0.56, 0.70, 0.82);
        vec3 horizon = vec3(0.92, 0.74, 0.54);
        vec3 col = mix(horizon, midSky, pow(elev, 0.34));
        col = mix(col, zenith, pow(elev, 1.10));
        // Warm airborne desert dust horizon scatter + backlit Mie sun halo
        col += vec3(0.95, 0.72, 0.44) * (1.0 - smoothstep(0.0, 0.28, elev)) * 0.14;
        float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
        col += vec3(1.0, 0.82, 0.54) * pow(sunDot, 3.0) * 0.20;
        col += vec3(1.0, 0.86, 0.60) * pow(sunDot, 10.0) * 0.42;
        col += vec3(1.0, 0.95, 0.84) * smoothstep(0.9980, 0.9993, sunDot) * 1.5;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(skyGeo, skyMat);
  mesh.name = "desert_sky_dome";
  mesh.renderOrder = -10;
  return mesh;
}

/**
 * Pre-bake procedural desert canyon PMREM EnvMap (crisp azure sky + warm sunlit sand bounce + solar specular spot).
 */
function buildDesertEnvMap(THREE, renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envScene = new THREE.Scene();
  const sunDir = new THREE.Vector3(DESERT_SUN_POS.x, DESERT_SUN_POS.y, DESERT_SUN_POS.z).normalize();
  envScene.add(buildDesertSkyDome(THREE, sunDir));
  const bounceGeo = new THREE.SphereGeometry(200, 16, 12, 0, Math.PI * 2, Math.PI * 0.5, Math.PI * 0.5);
  const bounceMat = new THREE.MeshBasicMaterial({ color: 0xb87e4c, side: THREE.BackSide });
  envScene.add(new THREE.Mesh(bounceGeo, bounceMat));
  // Overhead bright sky fill panel + warm desert bounce key so gunmetal/steel receivers gleam crisply
  const specSpotGeo = new THREE.SphereGeometry(22, 12, 8);
  const specSpotMat = new THREE.MeshBasicMaterial({ color: 0xfff0d0 });
  const specSpot = new THREE.Mesh(specSpotGeo, specSpotMat);
  specSpot.position.copy(sunDir).multiplyScalar(140);
  envScene.add(specSpot);
  const rt = pmrem.fromScene(envScene, 0.026);
  pmrem.dispose();
  bounceGeo.dispose();
  bounceMat.dispose();
  specSpotGeo.dispose();
  specSpotMat.dispose();
  return rt.texture;
}

/**
 * Generate stair step visual boxes + solid concrete cheek walls & tubular steel handrails.
 */
function collectMasonryStairVisualBoxes(stairs) {
  const stoneBoxes = [];
  const concreteBoxes = [];
  const woodBoxes = [];
  const steelRails = [];

  for (const st of stairs || []) {
    if (st.kind === "steel_glb") continue;
    const target = st.kind === "concrete" ? concreteBoxes : st.kind === "wood" ? woodBoxes : stoneBoxes;
    const n = st.steps;
    const baseY = st.baseY;
    const topY = st.topY;
    const stepH = (topY - baseY) / n;

    if (st.axis === "+z" || st.axis === "-z") {
      const dz = (st.endZ - st.startZ) / n;
      for (let i = 0; i < n; i++) {
        const za = st.startZ + i * dz;
        const zb = st.startZ + (i + 1) * dz;
        const yTop = baseY + (i + 1) * stepH;
        const yBot = st.kind === "wood" ? Math.max(baseY, yTop - 0.16) : baseY;
        target.push({ x0: st.x0, x1: st.x1, y0: yBot, y1: yTop, z0: Math.min(za, zb), z1: Math.max(za, zb) });
        // Stepped solid concrete side cheek walls on exterior Bunker stairs (matching concept art!)
        if (st.kind === "concrete") {
          const zLo = Math.min(za, zb);
          const zHi = Math.max(za, zb);
          concreteBoxes.push(
            { x0: st.x0 - 0.22, x1: st.x0, y0: baseY, y1: yTop + 0.56, z0: zLo, z1: zHi },
            { x0: st.x1, x1: st.x1 + 0.22, y0: baseY, y1: yTop + 0.56, z0: zLo, z1: zHi },
          );
        } else if (st.kind === "stone") {
          const zLo = Math.min(za, zb);
          const zHi = Math.max(za, zb);
          stoneBoxes.push(
            { x0: st.x0 - 0.16, x1: st.x0, y0: baseY, y1: yTop + 0.42, z0: zLo, z1: zHi },
          );
        }
      }
      if (st.kind === "concrete") {
        // Steel safety rail posts along concrete stair cheeks
        for (const sx of [st.x0 - 0.11, st.x1 + 0.11]) {
          for (let k = 0; k <= 5; k++) {
            const frac = k / 5;
            const pz = st.startZ + frac * (st.endZ - st.startZ);
            const py = baseY + frac * (topY - baseY);
            steelRails.push({ x0: sx - 0.035, x1: sx + 0.035, y0: py + 0.52, y1: py + 1.06, z0: pz - 0.035, z1: pz + 0.035 });
          }
        }
      }
    } else {
      const dx = (st.endX - st.startX) / n;
      for (let i = 0; i < n; i++) {
        const xa = st.startX + i * dx;
        const xb = st.startX + (i + 1) * dx;
        const yTop = baseY + (i + 1) * stepH;
        const xLo = Math.min(xa, xb);
        const xHi = Math.max(xa, xb);
        target.push({ x0: xLo, x1: xHi, y0: baseY, y1: yTop, z0: st.z0, z1: st.z1 });
        // Low weathered stone side curb cheeks on SW ravine stone staircase
        if (st.kind === "stone") {
          stoneBoxes.push(
            { x0: xLo, x1: xHi, y0: baseY, y1: yTop + 0.34, z0: st.z0 - 0.22, z1: st.z0 },
            { x0: xLo, x1: xHi, y0: baseY, y1: yTop + 0.34, z0: st.z1, z1: st.z1 + 0.22 },
          );
        }
      }
    }
  }
  return { stoneBoxes, concreteBoxes, woodBoxes, steelRails };
}

/**
 * Add Adobe architectural details (stepped courtyard arch corbels, bold timber doorway lintels,
 * recessed dark window frames & wooden mullions, protruding rounded vigas, corner mudbrick buttresses).
 */
function appendAdobeArchitecturalDetails({ adobeBoxes, woodBoxes, darkRecessBoxes }) {
  // 1. Stepped masonry arch corbels & capstone on South Adobe Courtyard Gateway (z=15.6, x in [-29.2, -25.2])
  adobeBoxes.push(
    { x0: -29.45, x1: -28.95, y0: 4.2, y1: 7.75, z0: 15.10, z1: 16.10 },
    { x0: -25.45, x1: -24.95, y0: 4.2, y1: 7.75, z0: 15.10, z1: 16.10 },
    { x0: -29.20, x1: -28.45, y0: 6.35, y1: 6.75, z0: 15.22, z1: 15.98 },
    { x0: -25.95, x1: -25.20, y0: 6.35, y1: 6.75, z0: 15.22, z1: 15.98 },
    { x0: -29.40, x1: -25.00, y0: 7.65, y1: 7.95, z0: 15.12, z1: 16.08 },
    // Courtyard mudbrick corner buttresses & rooftop parapet stepped vents/chimneys
    { x0: -34.72, x1: -34.22, y0: 4.2, y1: 7.5, z0: -15.0, z1: -14.5 },
    { x0: -24.78, x1: -24.28, y0: 4.2, y1: 7.5, z0: -15.0, z1: -14.5 },
    { x0: -20.05, x1: -19.55, y0: 4.2, y1: 7.5, z0: -2.8, z1: -2.3 },
    { x0: -20.05, x1: -19.55, y0: 4.2, y1: 7.5, z0: 5.9, z1: 6.4 },
    { x0: -34.0, x1: -32.6, y0: 7.4, y1: 8.65, z0: -14.4, z1: -13.1 },
    { x0: -35.6, x1: -34.2, y0: 7.4, y1: 8.55, z0: 12.6, z1: 13.8 },
    // Grounded mudbrick exterior plinth aprons grounding Adobe walls into sand
    { x0: -34.62, x1: -24.42, y0: 4.2, y1: 4.62, z0: -14.94, z1: -14.70 },
    { x0: -36.34, x1: -27.86, y0: 4.2, y1: 4.62, z0: 14.08, z1: 14.32 },
    { x0: -20.14, x1: -19.86, y0: 4.2, y1: 4.62, z0: -2.6, z1: 6.2 },
  );

  // 2. Heavy dark timber doorway lintel headers across Adobe portals & courtyard archway
  const lintels = [
    { x0: -31.35, x1: -27.65, y0: 6.48, y1: 6.72, z0: -6.96, z1: -6.28 },
    { x0: -25.08, x1: -24.38, y0: 6.48, y1: 6.72, z0: -12.3, z1: -9.2 },
    { x0: -24.75, x1: -21.25, y0: 6.48, y1: 6.72, z0: -2.72, z1: -2.06 },
    { x0: -24.75, x1: -21.25, y0: 6.48, y1: 6.72, z0: 5.66, z1: 6.32 },
    { x0: -26.32, x1: -25.66, y0: 6.48, y1: 6.72, z0: 0.1, z1: 3.3 },
    { x0: -28.54, x1: -27.88, y0: 6.48, y1: 6.72, z0: 8.3, z1: 11.5 },
    { x0: -33.55, x1: -30.25, y0: 6.48, y1: 6.72, z0: 5.48, z1: 6.14 },
    { x0: -29.55, x1: -24.85, y0: 6.68, y1: 6.96, z0: 15.16, z1: 16.04 },
  ];
  woodBoxes.push(...lintels);

  // 3. Recessed timber window sills, lintels & vertical wooden mullion bars on actual open firing windows
  const openWindows = [
    { x: -24.72, z0: -8.5, z1: -7.2 },
    { x: -20.01, z0: -0.8, z1: 1.0 },
    { x: -20.01, z0: 2.6, z1: 4.4 },
  ];
  for (const w of openWindows) {
    woodBoxes.push(
      { x0: w.x - 0.30, x1: w.x + 0.30, y0: 5.24, y1: 5.36, z0: w.z0 - 0.14, z1: w.z1 + 0.14 },
      { x0: w.x - 0.32, x1: w.x + 0.32, y0: 6.44, y1: 6.62, z0: w.z0 - 0.24, z1: w.z1 + 0.24 },
      { x0: w.x - 0.24, x1: w.x + 0.24, y0: 5.32, y1: 6.48, z0: w.z0 - 0.04, z1: w.z0 + 0.08 },
      { x0: w.x - 0.24, x1: w.x + 0.24, y0: 5.32, y1: 6.48, z0: w.z1 - 0.08, z1: w.z1 + 0.04 },
    );
  }

  // 4. Decorative dark recessed upper/side adobe windows (gives rich lived-in village facades matching concept!)
  const facadeWindows = [
    // South wall of Adobe South-West house facing South Ring Road (z = 14.2)
    { x0: -34.2, x1: -32.8, y0: 5.35, y1: 6.45, z0: 14.12, z1: 14.26, face: "z" },
    { x0: -31.2, x1: -29.8, y0: 5.35, y1: 6.45, z0: 14.12, z1: 14.26, face: "z" },
    // North wall of Adobe North house facing North ring road (z = -14.8)
    { x0: -32.4, x1: -30.9, y0: 5.35, y1: 6.45, z0: -14.88, z1: -14.74, face: "z" },
    { x0: -28.0, x1: -26.5, y0: 5.35, y1: 6.45, z0: -14.88, z1: -14.74, face: "z" },
    // East facade of Adobe North house upper vent slot
    { x0: -24.54, x1: -24.42, y0: 5.45, y1: 6.35, z0: -13.7, z1: -12.7, face: "x" },
    // Courtyard-facing walls
    { x0: -34.12, x1: -33.98, y0: 5.40, y1: 6.40, z0: -13.6, z1: -12.6, face: "x" },
    { x0: -35.84, x1: -35.70, y0: 5.40, y1: 6.40, z0: 7.4, z1: 8.6, face: "x" },
    { x0: -35.84, x1: -35.70, y0: 5.40, y1: 6.40, z0: 10.4, z1: 11.6, face: "x" },
  ];
  for (const fw of facadeWindows) {
    darkRecessBoxes.push({ x0: fw.x0, x1: fw.x1, y0: fw.y0, y1: fw.y1, z0: fw.z0, z1: fw.z1 });
    if (fw.face === "z") {
      const zMid = 0.5 * (fw.z0 + fw.z1);
      const xMid = 0.5 * (fw.x0 + fw.x1);
      woodBoxes.push(
        { x0: fw.x0 - 0.18, x1: fw.x1 + 0.18, y0: fw.y1, y1: fw.y1 + 0.16, z0: zMid - 0.12, z1: zMid + 0.12 },
        { x0: fw.x0 - 0.10, x1: fw.x1 + 0.10, y0: fw.y0 - 0.10, y1: fw.y0, z0: zMid - 0.10, z1: zMid + 0.10 },
        { x0: xMid - 0.04, x1: xMid + 0.04, y0: fw.y0, y1: fw.y1, z0: zMid - 0.06, z1: zMid + 0.06 },
      );
    } else {
      const xMid = 0.5 * (fw.x0 + fw.x1);
      const zMid = 0.5 * (fw.z0 + fw.z1);
      woodBoxes.push(
        { x0: xMid - 0.12, x1: xMid + 0.12, y0: fw.y1, y1: fw.y1 + 0.16, z0: fw.z0 - 0.18, z1: fw.z1 + 0.18 },
        { x0: xMid - 0.10, x1: xMid + 0.10, y0: fw.y0 - 0.10, y1: fw.y0, z0: fw.z0 - 0.10, z1: fw.z1 + 0.10 },
        { x0: xMid - 0.06, x1: xMid + 0.06, y0: fw.y0, y1: fw.y1, z0: zMid - 0.04, z1: zMid + 0.04 },
      );
    }
  }

  // 5. Bold protruding wooden roof vigas (sticking 0.44m out of all Adobe facades)
  for (const roof of DESERT_LAYOUT.adobeRoofs) {
    const vy = roof.y0 - 0.16;
    for (let z = roof.z0 + 0.9; z < roof.z1 - 0.7; z += 1.32) {
      woodBoxes.push({ x0: roof.x0 - 0.44, x1: roof.x1 + 0.44, y0: vy, y1: vy + 0.16, z0: z - 0.08, z1: z + 0.08 });
    }
    for (let x = roof.x0 + 1.1; x < roof.x1 - 0.8; x += 1.55) {
      woodBoxes.push({ x0: x - 0.08, x1: x + 0.08, y0: vy, y1: vy + 0.16, z0: roof.z0 - 0.40, z1: roof.z1 + 0.40 });
    }
  }
}

/**
 * Add Concrete Bunker architectural details (corbeled cornice belt, armored steel embrasure frames,
 * blast door lintels, upper parapet safety railings, rooftop HVAC/vent box & comms radio antenna).
 */
function appendBunkerArchitecturalDetails({ bunkerBoxes, steelBoxes, darkRecessBoxes }) {
  // Heavy concrete overhanging deck cornice rim & horizontal reinforcement belt
  bunkerBoxes.push(
    { x0: 21.65, x1: 22.25, y0: 7.22, y1: 7.64, z0: -10.95, z1: 9.15 },
    { x0: 21.85, x1: 34.55, y0: 7.26, y1: 7.64, z0: -11.05, z1: -10.75 },
    { x0: 21.85, x1: 34.55, y0: 7.26, y1: 7.64, z0: 8.95, z1: 9.25 },
    // Rooftop armored concrete vent turret & armored comms pedestal atop upper casemate (y=10.76m)
    { x0: 31.4, x1: 33.4, y0: 10.76, y1: 11.95, z0: -4.4, z1: -2.4 },
    { x0: 29.4, x1: 30.8, y0: 10.76, y1: 11.45, z0: 0.8, z1: 2.2 },
  );

  // Heavy dark steel embrasure frames, blast doorway headers & interior gunport trim
  steelBoxes.push(
    // Lower West main portal steel blast-frame header & jambs
    { x0: 22.02, x1: 23.02, y0: 6.56, y1: 6.76, z0: -2.05, z1: 2.05 },
    { x0: 22.05, x1: 22.98, y0: 4.20, y1: 6.62, z0: -2.05, z1: -1.85 },
    { x0: 22.05, x1: 22.98, y0: 4.20, y1: 6.62, z0: 1.85, z1: 2.05 },
    // Lower West firing embrasure heavy steel armored hoods & sills
    { x0: 21.95, x1: 22.96, y0: 6.46, y1: 6.66, z0: -8.50, z1: -4.10 },
    { x0: 22.02, x1: 22.96, y0: 5.26, y1: 5.38, z0: -8.45, z1: -4.15 },
    { x0: 21.95, x1: 22.96, y0: 6.46, y1: 6.66, z0: 3.90, z1: 7.70 },
    { x0: 22.02, x1: 22.96, y0: 5.26, y1: 5.38, z0: 3.95, z1: 7.65 },
    // Upper Casemate pillbox armored steel firing-slit visors
    { x0: 28.48, x1: 29.45, y0: 9.65, y1: 9.86, z0: -3.72, z1: -0.28 },
    { x0: 28.48, x1: 29.45, y0: 9.65, y1: 9.86, z0: 0.88, z1: 2.92 },
    // Steel ventilation louver grilles on rooftop turret & tall comms radio mast
    { x0: 31.34, x1: 31.46, y0: 11.05, y1: 11.75, z0: -4.15, z1: -2.65 },
    { x0: 32.32, x1: 32.48, y0: 11.95, y1: 16.40, z0: -3.48, z1: -3.32 },
    { x0: 31.80, x1: 33.00, y0: 14.80, y1: 14.88, z0: -3.44, z1: -3.36 },
    { x0: 32.36, x1: 32.44, y0: 15.65, y1: 15.73, z0: -4.00, z1: -2.80 },
    // Steel safety top rails mounted along concrete upper terrace parapets
    { x0: 22.24, x1: 22.36, y0: 8.70, y1: 9.02, z0: -9.80, z1: -5.90 },
    { x0: 22.24, x1: 22.36, y0: 8.70, y1: 9.02, z0: -1.90, z1: 2.40 },
    { x0: 22.24, x1: 22.36, y0: 8.70, y1: 9.02, z0: 3.40, z1: 8.00 },
  );

  // Deep shadow recess strips inside casemate vents
  darkRecessBoxes.push(
    { x0: 31.36, x1: 31.44, y0: 11.10, y1: 11.70, z0: -4.10, z1: -2.70 },
  );
}

/**
 * Create the Map 4 (Khu Sa Mạc) Three.js scene loader.
 */
export function createDesertMapLoader({ renderer, THREE }) {
  const gltfLoader = new THREE.GLTFLoader();
  const texLoader = new THREE.TextureLoader();

  function loadTexture(url, isColor, maxAniso) {
    return new Promise((resolve, reject) => {
      texLoader.load(
        url,
        (t) => {
          t.wrapS = t.wrapT = THREE.RepeatWrapping;
          t.anisotropy = maxAniso;
          t.encoding = isColor ? THREE.sRGBEncoding : THREE.LinearEncoding;
          t.needsUpdate = true;
          resolve(t);
        },
        undefined,
        reject,
      );
    });
  }

  async function loadPbrSet(prefix, maxAniso, tracked, vTag) {
    const [albedo, mr, normal] = await Promise.all([
      loadTexture(`/assets/desert_${prefix}_albedo.png${vTag}`, true, maxAniso),
      loadTexture(`/assets/desert_${prefix}_mr.png${vTag}`, false, maxAniso),
      loadTexture(`/assets/desert_${prefix}_normal.png${vTag}`, false, maxAniso),
    ]);
    tracked.push(albedo, mr, normal);
    return { albedo, mr, normal };
  }

  function loadGlbModel(modelKey, url) {
    return new Promise((resolve, reject) => {
      const bundle = typeof window !== "undefined" && window.FPS_MODELS && window.FPS_MODELS[modelKey];
      if (bundle) {
        try {
          const buf = decodeBase64ToArrayBuffer(bundle);
          gltfLoader.parse(buf, "", (g) => resolve(g.scene), reject);
          return;
        } catch {}
      }
      gltfLoader.load(url, (g) => resolve(g.scene), undefined, reject);
    });
  }

  const IDENTITY_MAT4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

  function registerMeshBvh(mesh, tag, bvhEntries) {
    if (!mesh || !mesh.geometry) return;
    mesh.updateMatrixWorld(true);
    const geo = mesh.geometry;
    const pos = geo.attributes.position;
    if (!pos) return;
    const worldPos = new Float32Array(pos.count * 3);
    const v = new THREE.Vector3();
    let x0 = Infinity, y0 = Infinity, z0 = Infinity;
    let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      worldPos[i * 3] = v.x;
      worldPos[i * 3 + 1] = v.y;
      worldPos[i * 3 + 2] = v.z;
      if (v.x < x0) x0 = v.x;
      if (v.y < y0) y0 = v.y;
      if (v.z < z0) z0 = v.z;
      if (v.x > x1) x1 = v.x;
      if (v.y > y1) y1 = v.y;
      if (v.z > z1) z1 = v.z;
    }
    const idx = geo.index ? geo.index.array : null;
    const bvh = buildTriangleBVH(worldPos, idx);
    if (bvh) {
      bvhEntries.push({
        tag,
        bvh,
        invMatrix: IDENTITY_MAT4,
        worldBox: { x0, x1, y0, y1, z0, z1 },
      });
    }
  }

  async function buildDesertScene({
    scene,
    initialPreset = QUALITY_PRESETS.medium,
    onProgress = null,
    yieldFn = yieldToUI,
    deferActivate = false,
  } = {}) {
    const emit = (f, msg) => {
      if (typeof onProgress === "function") onProgress(f, msg);
    };

    const group = new THREE.Group();
    group.name = "desert_map_root";
    group.visible = !deferActivate;
    scene.add(group);

    const trackedTextures = [];
    const trackTex = (t) => {
      if (t) trackedTextures.push(t);
      return t;
    };

    const maxAniso = Math.min(
      renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 8,
      initialPreset.maxAnisotropy || 8,
    );

    emit(0.05, "Tải vật liệu PBR & splat map Khu Sa Mạc...");

    // 1. Load all 8 PBR surface sets + steel grate + perforated camo netting in parallel
    const vTag = "?v=20261202c";
    const [
      sandMaps,
      dirtMaps,
      gravelMaps,
      rockMaps,
      adobeMaps,
      bunkerMaps,
      woodMaps,
      steelMaps,
      grateRgba,
      grateMr,
      grateNorm,
      camoNetRgba,
    ] = await Promise.all([
      loadPbrSet("sand", maxAniso, trackedTextures, vTag),
      loadPbrSet("dirt", maxAniso, trackedTextures, vTag),
      loadPbrSet("gravel", maxAniso, trackedTextures, vTag),
      loadPbrSet("rock", maxAniso, trackedTextures, vTag),
      loadPbrSet("adobe", maxAniso, trackedTextures, vTag),
      loadPbrSet("bunker", maxAniso, trackedTextures, vTag),
      loadPbrSet("wood", maxAniso, trackedTextures, vTag),
      loadPbrSet("steel", maxAniso, trackedTextures, vTag),
      loadTexture(`/assets/desert_grate_rgba.png${vTag}`, true, maxAniso),
      loadTexture(`/assets/desert_grate_mr.png${vTag}`, false, maxAniso),
      loadTexture(`/assets/desert_grate_normal.png${vTag}`, false, maxAniso),
      loadTexture(`/assets/desert_camo_net_rgba.png${vTag}`, true, maxAniso),
    ]);
    trackedTextures.push(grateRgba, grateMr, grateNorm, camoNetRgba);
    if (yieldFn) await yieldFn();

    emit(0.22, "Dựng địa hình hẻm núi, Horizon AO & Triplanar 3 lớp...");

    // 2. Build 256x256 Splat Mask & Multi-Scale Anti-Tiling Triplanar Terrain + Flat-Topped Rocky Mesa Skirt
    const hf = DESERT_COLLIDERS.heightfield;
    const desertMask = trackTex(await buildDesertWorldMaskAsync(THREE, hf, yieldFn));
    const terrainMat = createTriplanarTerrainMaterial({
      THREE,
      sandMaps,
      dirtAlbedo: dirtMaps.albedo,
      gravelAlbedo: gravelMaps.albedo,
      rockAlbedo: rockMaps.albedo,
      desertMask,
      hf,
    });

    const terrainGeo = buildHeightfieldGeometry(THREE, hf);
    const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
    terrainMesh.name = "desert_canyon_terrain";
    terrainMesh.receiveShadow = true;
    terrainMesh.castShadow = true;
    terrainMesh.matrixAutoUpdate = false;
    terrainMesh.updateMatrix();
    group.add(terrainMesh);

    const outerGeo = buildOuterMesaSkirtGeometry(THREE, hf);
    const outerMesh = new THREE.Mesh(outerGeo, terrainMat);
    outerMesh.name = "desert_outer_mesa_skirt";
    outerMesh.receiveShadow = true;
    outerMesh.castShadow = false;
    outerMesh.matrixAutoUpdate = false;
    outerMesh.updateMatrix();
    group.add(outerMesh);

    // 3. Shared Modular Architectural PBR Materials (low matte envMapIntensity for punchy desert sun contrast!)
    const adobeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: adobeMaps.albedo,
      roughnessMap: adobeMaps.mr,
      normalMap: adobeMaps.normal,
      normalScale: new THREE.Vector2(1.25, 1.25),
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.42,
    });
    injectDesertWallWeathering(adobeMat, "desert_wall_weather_v1");

    const bunkerMat = new THREE.MeshStandardMaterial({
      color: 0xf4e4cf,
      map: bunkerMaps.albedo,
      roughnessMap: bunkerMaps.mr,
      normalMap: bunkerMaps.normal,
      normalScale: new THREE.Vector2(1.28, 1.28),
      roughness: 0.90,
      metalness: 0.03,
      envMapIntensity: 0.44,
    });
    injectDesertWallWeathering(bunkerMat, "desert_wall_weather_v1");

    const dirtRoadMat = new THREE.MeshStandardMaterial({
      color: 0xf4e4ce,
      map: dirtMaps.albedo,
      roughnessMap: dirtMaps.mr,
      normalMap: dirtMaps.normal,
      normalScale: new THREE.Vector2(1.25, 1.25),
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.42,
    });

    const woodMat = new THREE.MeshStandardMaterial({
      color: 0xead8c0,
      map: woodMaps.albedo,
      roughnessMap: woodMaps.mr,
      normalMap: woodMaps.normal,
      normalScale: new THREE.Vector2(1.30, 1.30),
      roughness: 0.90,
      metalness: 0.0,
      envMapIntensity: 0.42,
    });

    const steelMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: steelMaps.albedo,
      roughnessMap: steelMaps.mr,
      metalnessMap: steelMaps.mr,
      normalMap: steelMaps.normal,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughness: 0.62,
      metalness: 0.72,
      envMapIntensity: 0.78,
    });

    const rockMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: rockMaps.albedo,
      roughnessMap: rockMaps.mr,
      normalMap: rockMaps.normal,
      normalScale: new THREE.Vector2(1.55, 1.55),
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.40,
    });

    // Clean 512px PBR materials shared across Desert GLB props (replaces duplicate 256px embedded GLB textures)
    const concretePropMat = new THREE.MeshStandardMaterial({
      color: 0xf4f0e8,
      map: bunkerMaps.albedo,
      roughnessMap: bunkerMaps.mr,
      normalMap: bunkerMaps.normal,
      normalScale: new THREE.Vector2(1.28, 1.28),
      roughness: 0.90,
      metalness: 0.03,
      envMapIntensity: 0.44,
    });
    const concreteDishMat = new THREE.MeshStandardMaterial({
      color: 0xdcd7cd,
      map: bunkerMaps.albedo,
      roughnessMap: bunkerMaps.mr,
      normalMap: bunkerMaps.normal,
      normalScale: new THREE.Vector2(1.10, 1.10),
      roughness: 0.86,
      metalness: 0.06,
      envMapIntensity: 0.48,
      side: THREE.DoubleSide,
    });
    const towerRoofMat = new THREE.MeshStandardMaterial({
      color: 0x6b5c4d,
      map: steelMaps.albedo,
      roughnessMap: steelMaps.mr,
      metalnessMap: steelMaps.mr,
      normalMap: steelMaps.normal,
      normalScale: new THREE.Vector2(1.05, 1.05),
      roughness: 0.78,
      metalness: 0.35,
      envMapIntensity: 0.55,
    });

    const vColMatCache = new WeakMap();
    const resolveGlbSharedMat = (matName, hasVertexColor) => {
      const table = {
        DesertTower_Wood: woodMat,
        DesertBridge_Wood: woodMat,
        Desert_Wood: woodMat,
        DesertJeep_Steel: steelMat,
        DesertTower_Steel: steelMat,
        DesertStair_Steel: steelMat,
        DesertStair_Tread: steelMat,
        DesertBridge_Cable: steelMat,
        DesertRadar_Steel: steelMat,
        DesertBarrier_Steel: steelMat,
        DesertAmmo_Steel: steelMat,
        Desert_Steel: steelMat,
        DesertTower_Roof: towerRoofMat,
        DesertRadar_Base: concretePropMat,
        DesertBarrier_Concrete: concretePropMat,
        Desert_Concrete: concretePropMat,
        DesertRadar_Dish: concreteDishMat,
        DesertCliffButtress_Rock: rockMat,
        DesertRockCluster_Rock: rockMat,
        Desert_Sandstone: rockMat,
      };
      const base = table[matName];
      if (!base) return null;
      if (!hasVertexColor) return base;
      let vMat = vColMatCache.get(base);
      if (!vMat) {
        vMat = base.clone();
        vMat.vertexColors = true;
        vColMatCache.set(base, vMat);
      }
      return vMat;
    };

    const darkRecessMat = new THREE.MeshStandardMaterial({
      color: 0x160f0b,
      roughness: 0.98,
      metalness: 0.0,
      envMapIntensity: 0.05,
    });

    const grateMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: grateRgba,
      roughnessMap: grateMr,
      metalnessMap: grateMr,
      normalMap: grateNorm,
      alphaTest: 0.42,
      roughness: 0.65,
      metalness: 0.68,
      envMapIntensity: 0.72,
      side: THREE.DoubleSide,
    });
    const grateDepthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: grateRgba,
      alphaTest: 0.42,
    });

    const camoNetMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: camoNetRgba,
      alphaTest: 0.36,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.38,
      side: THREE.DoubleSide,
    });
    const camoDepthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: camoNetRgba,
      alphaTest: 0.36,
    });

    emit(0.38, "Ghép kiến trúc Adobe, Boong-ke, Catwalk, Hầm đá & Lưới ngụy trang...");

    // 4. Merge Modular Architectural Meshes (tiny draw call budget!)
    const stairVis = collectMasonryStairVisualBoxes(DESERT_LAYOUT.stairs);
    const adobeBoxes = [...DESERT_LAYOUT.adobeWalls, ...DESERT_LAYOUT.adobeRoofs, ...stairVis.stoneBoxes];
    const bunkerBoxes = [...DESERT_LAYOUT.bunkerWalls, ...DESERT_LAYOUT.bunkerFloors, ...stairVis.concreteBoxes];
    const woodBoxes = [...stairVis.woodBoxes];
    const steelBoxes = [...stairVis.steelRails];
    const grateBoxes = [];
    const darkRecessBoxes = [];

    appendAdobeArchitecturalDetails({ adobeBoxes, woodBoxes, darkRecessBoxes });
    appendBunkerArchitecturalDetails({ bunkerBoxes, steelBoxes, darkRecessBoxes });

    // South Rock-Arch Tunnel Overpasses with rugged stepped sandstone corbels & dark inner tunnel framing
    const rockArchBoxes = [];
    const sandRoadCapBoxes = [];
    for (const arch of DESERT_LAYOUT.rockArches) {
      rockArchBoxes.push(
        { x0: arch.x0, x1: arch.x1, y0: 0.0, y1: arch.deckY0, z0: arch.z0, z1: arch.tunnelZ0 },
        { x0: arch.x0, x1: arch.x1, y0: 0.0, y1: arch.deckY0, z0: arch.tunnelZ1, z1: arch.z1 },
        { x0: arch.x0 - 0.35, x1: arch.x1 + 0.35, y0: arch.deckY0, y1: arch.deckY1 - 0.14, z0: arch.z0, z1: arch.z1 },
        // Multi-tiered jagged sandstone arch corbels framing both tunnel mouths
        { x0: arch.x0 - 0.45, x1: arch.x1 + 0.45, y0: arch.deckY0 - 0.48, y1: arch.deckY0, z0: arch.tunnelZ0, z1: arch.tunnelZ0 + 0.72 },
        { x0: arch.x0 - 0.45, x1: arch.x1 + 0.45, y0: arch.deckY0 - 0.48, y1: arch.deckY0, z0: arch.tunnelZ1 - 0.72, z1: arch.tunnelZ1 },
        { x0: arch.x0 - 0.28, x1: arch.x1 + 0.28, y0: arch.deckY0 - 0.96, y1: arch.deckY0 - 0.46, z0: arch.tunnelZ0, z1: arch.tunnelZ0 + 0.36 },
        { x0: arch.x0 - 0.28, x1: arch.x1 + 0.28, y0: arch.deckY0 - 0.96, y1: arch.deckY0 - 0.46, z0: arch.tunnelZ1 - 0.36, z1: arch.tunnelZ1 },
      );
      sandRoadCapBoxes.push({
        x0: arch.x0,
        x1: arch.x1,
        y0: arch.deckY1 - 0.14,
        y1: arch.deckY1,
        z0: arch.z0,
        z1: arch.z1,
      });
    }

    // Adobe center house rooftop wooden ladder (matches ladder_adobe_center at x=-26.45, z=-0.85)
    woodBoxes.push(
      { x0: -26.46, x1: -26.36, y0: 4.2, y1: 7.65, z0: -1.16, z1: -1.08 },
      { x0: -26.46, x1: -26.36, y0: 4.2, y1: 7.65, z0: -0.62, z1: -0.54 },
    );
    for (let ry = 4.48; ry <= 7.35; ry += 0.34) {
      woodBoxes.push({ x0: -26.44, x1: -26.36, y0: ry, y1: ry + 0.05, z0: -1.10, z1: -0.60 });
    }

    // Wooden structures: East ravine bridge, Pit shack, SW timber platform
    for (const ws of DESERT_LAYOUT.woodStructures) {
      if (ws.kind === "bridge") {
        for (let z = ws.z0; z < ws.z1 - 0.1; z += 0.42) {
          woodBoxes.push({ x0: ws.x0, x1: ws.x1, y0: ws.y1 - 0.11, y1: ws.y1, z0: z, z1: z + 0.34 });
        }
        for (const bx of [ws.x0 + 0.45, 0.5 * (ws.x0 + ws.x1), ws.x1 - 0.45]) {
          woodBoxes.push({ x0: bx - 0.14, x1: bx + 0.14, y0: ws.y0, y1: ws.y1 - 0.11, z0: ws.z0, z1: ws.z1 });
        }
        for (const bx of [ws.x0 + 0.35, ws.x1 - 0.35]) {
          for (const bz of [ws.z0 + 1.1, ws.z1 - 1.1]) {
            woodBoxes.push({ x0: bx - 0.17, x1: bx + 0.17, y0: 0.0, y1: ws.y0, z0: bz - 0.17, z1: bz + 0.17 });
          }
        }
        woodBoxes.push(
          { x0: ws.x0 - 0.08, x1: ws.x0 + 0.12, y0: ws.y1, y1: ws.y1 + 0.24, z0: ws.z0, z1: ws.z1 },
          { x0: ws.x1 - 0.12, x1: ws.x1 + 0.08, y0: ws.y1, y1: ws.y1 + 0.24, z0: ws.z0, z1: ws.z1 },
        );
      } else if (ws.kind === "shack") {
        woodBoxes.push(
          { x0: ws.x0, x1: ws.x1, y0: ws.y0, y1: ws.y1 - 0.18, z0: ws.z0, z1: ws.z0 + 0.22 },
          { x0: ws.x1 - 0.22, x1: ws.x1, y0: ws.y0, y1: ws.y1 - 0.18, z0: ws.z0, z1: ws.z1 },
          { x0: ws.x0, x1: ws.x0 + 0.18, y0: ws.y0, y1: ws.y1 - 0.18, z0: ws.z1 - 0.18, z1: ws.z1 },
        );
        steelBoxes.push({ x0: ws.x0 - 0.25, x1: ws.x1 + 0.25, y0: ws.y1 - 0.18, y1: ws.y1, z0: ws.z0 - 0.25, z1: ws.z1 + 0.25 });
      } else if (ws.kind === "platform") {
        woodBoxes.push({ x0: ws.x0, x1: ws.x1, y0: ws.y1 - 0.16, y1: ws.y1, z0: ws.z0, z1: ws.z1 });
        for (const px of [ws.x0 + 0.22, ws.x1 - 0.22]) {
          for (const pz of [ws.z0 + 0.22, ws.z1 - 0.22]) {
            woodBoxes.push({ x0: px - 0.14, x1: px + 0.14, y0: ws.y0, y1: ws.y1 - 0.16, z0: pz - 0.14, z1: pz + 0.14 });
          }
        }
      }
    }

    // Elevated Steel Catwalk grating decks, heavy side I-beam girders, support trestles & open handrails
    for (const cw of DESERT_LAYOUT.catwalkDecks) {
      grateBoxes.push({ x0: cw.x0 + 0.10, x1: cw.x1 - 0.10, y0: cw.y1 - 0.05, y1: cw.y1, z0: cw.z0 + 0.10, z1: cw.z1 - 0.10 });
      const alongZ = (cw.z1 - cw.z0) >= (cw.x1 - cw.x0);
      if (alongZ) {
        steelBoxes.push(
          { x0: cw.x0, x1: cw.x0 + 0.14, y0: cw.y0, y1: cw.y1 + 0.04, z0: cw.z0, z1: cw.z1 },
          { x0: cw.x1 - 0.14, x1: cw.x1, y0: cw.y0, y1: cw.y1 + 0.04, z0: cw.z0, z1: cw.z1 },
        );
        for (let cz = cw.z0 + 3.2; cz < cw.z1 - 2.0; cz += 6.4) {
          steelBoxes.push(
            { x0: cw.x0 + 0.06, x1: cw.x0 + 0.26, y0: 0.0, y1: cw.y0, z0: cz - 0.10, z1: cz + 0.10 },
            { x0: cw.x1 - 0.26, x1: cw.x1 - 0.06, y0: 0.0, y1: cw.y0, z0: cz - 0.10, z1: cz + 0.10 },
            { x0: cw.x0 + 0.10, x1: cw.x1 - 0.10, y0: cw.y0 - 0.22, y1: cw.y0, z0: cz - 0.08, z1: cz + 0.08 },
            { x0: cw.x0 + 0.10, x1: cw.x1 - 0.10, y0: 1.9, y1: 2.06, z0: cz - 0.07, z1: cz + 0.07 },
          );
        }
      } else {
        steelBoxes.push(
          { x0: cw.x0, x1: cw.x1, y0: cw.y0, y1: cw.y1 + 0.04, z0: cw.z0, z1: cw.z0 + 0.14 },
          { x0: cw.x0, x1: cw.x1, y0: cw.y0, y1: cw.y1 + 0.04, z0: cw.z1 - 0.14, z1: cw.z1 },
        );
        for (let cx = cw.x0 + 3.0; cx < cw.x1 - 2.0; cx += 5.4) {
          steelBoxes.push(
            { x0: cx - 0.10, x1: cx + 0.10, y0: 0.0, y1: cw.y0, z0: cw.z0 + 0.06, z1: cw.z0 + 0.26 },
            { x0: cx - 0.10, x1: cx + 0.10, y0: 0.0, y1: cw.y0, z0: cw.z1 - 0.26, z1: cw.z1 - 0.06 },
            { x0: cx - 0.08, x1: cx + 0.08, y0: cw.y0 - 0.22, y1: cw.y0, z0: cw.z0 + 0.10, z1: cw.z1 - 0.10 },
          );
        }
      }
    }

    // Visual open tubular steel handrails aligned with catwalk_curb colliders
    for (const b of DESERT_COLLIDERS.boxes) {
      if (b.tag !== "catwalk_curb") continue;
      const sx = b.x1 - b.x0;
      const sz = b.z1 - b.z0;
      const cx = 0.5 * (b.x0 + b.x1);
      const cz = 0.5 * (b.z0 + b.z1);
      steelBoxes.push(
        { x0: b.x0 + 0.06, x1: b.x1 - 0.06, y0: b.y0 + 0.90, y1: b.y0 + 0.97, z0: b.z0 + 0.06, z1: b.z1 - 0.06 },
        { x0: b.x0 + 0.07, x1: b.x1 - 0.07, y0: b.y0 + 0.48, y1: b.y0 + 0.53, z0: b.z0 + 0.07, z1: b.z1 - 0.07 },
      );
      if (sz >= sx) {
        for (let z = b.z0 + 0.12; z <= b.z1 - 0.08; z += 2.2) {
          steelBoxes.push({ x0: cx - 0.03, x1: cx + 0.03, y0: b.y0, y1: b.y0 + 0.95, z0: z - 0.03, z1: z + 0.03 });
        }
      } else {
        for (let x = b.x0 + 0.12; x <= b.x1 - 0.08; x += 2.2) {
          steelBoxes.push({ x0: x - 0.03, x1: x + 0.03, y0: b.y0, y1: b.y0 + 0.95, z0: cz - 0.03, z1: cz + 0.03 });
        }
      }
    }

    // 4b. Merge Dark Rock-Cut Mine Alcoves, Cliffside Vista Outposts & Camo Canopy Poles into static batches (0 extra draw calls)
    for (const alc of DESERT_LAYOUT.pitAlcoves || []) {
      const rotY = alc.rotY || 0;
      const w = alc.width || 3.4;
      const h = alc.height || 3.1;
      const d = alc.depth || 1.6;
      pushLocalBox(darkRecessBoxes, alc.pos, rotY, 0, (h - 0.45) * 0.5, -d * 0.42, w - 0.5, h - 0.45, d);
      pushLocalBox(rockArchBoxes, alc.pos, rotY, 0, h + 0.32, -0.15, w + 1.5, 1.15, d + 0.55);
      pushLocalBox(rockArchBoxes, alc.pos, rotY, -w * 0.5 - 0.2, h * 0.5, -0.12, 0.95, h + 0.2, d + 0.4);
      pushLocalBox(rockArchBoxes, alc.pos, rotY, w * 0.5 + 0.2, h * 0.5, -0.12, 0.95, h + 0.2, d + 0.4);
      pushLocalBox(woodBoxes, alc.pos, rotY, -w * 0.5 + 0.28, (h - 0.2) * 0.5, 0.14, 0.24, h - 0.2, 0.24);
      pushLocalBox(woodBoxes, alc.pos, rotY, w * 0.5 - 0.28, (h - 0.2) * 0.5, 0.14, 0.24, h - 0.2, 0.24);
      pushLocalBox(woodBoxes, alc.pos, rotY, 0, h - 0.26, 0.16, w + 0.2, 0.26, 0.28);
    }

    for (const op of DESERT_LAYOUT.cliffOutposts || []) {
      const rotY = op.rotY || 0;
      const len = op.walkwayLen || 12.0;
      pushLocalBox(woodBoxes, op.pos, rotY, 0, 0, 0, len, 0.24, 2.6);
      const colSteps = Math.max(3, Math.round(len / 3.2));
      for (let ci = 0; ci < colSteps; ci++) {
        const lx = -len * 0.44 + (colSteps > 1 ? (ci / (colSteps - 1)) * (len * 0.88) : 0);
        pushLocalBox(woodBoxes, op.pos, rotY, lx, -2.85, 0.96, 0.34, 5.7, 0.34);
        pushLocalBox(woodBoxes, op.pos, rotY, lx, -2.85, -0.96, 0.34, 5.7, 0.34);
        pushLocalBox(woodBoxes, op.pos, rotY, lx, -1.35, -0.35, 0.24, 2.9, 0.24, [-0.52, 0, 0]);
      }
      pushLocalBox(steelBoxes, op.pos, rotY, 0, 0.96, 1.18, len, 0.08, 0.08);
      pushLocalBox(steelBoxes, op.pos, rotY, 0, 0.50, 1.18, len, 0.06, 0.06);
      const postSteps = Math.max(4, Math.round(len / 2.2));
      for (let pi = 0; pi <= postSteps; pi++) {
        const px = -len * 0.48 + (pi / postSteps) * (len * 0.96);
        pushLocalBox(steelBoxes, op.pos, rotY, px, 0.49, 1.18, 0.07, 0.98, 0.07);
      }
      pushLocalBox(darkRecessBoxes, op.pos, rotY, 0, 1.30, -0.32, 3.2, 2.35, 2.1);
      pushLocalBox(adobeBoxes, op.pos, rotY, 0, 1.52, -1.46, 4.2, 2.8, 0.36);
      pushLocalBox(adobeBoxes, op.pos, rotY, -1.92, 1.52, -0.32, 0.36, 2.8, 2.6);
      pushLocalBox(adobeBoxes, op.pos, rotY, 1.92, 1.52, -0.32, 0.36, 2.8, 2.6);
      pushLocalBox(adobeBoxes, op.pos, rotY, -1.55, 1.52, 0.86, 1.10, 2.8, 0.34);
      pushLocalBox(adobeBoxes, op.pos, rotY, 1.55, 1.52, 0.86, 1.10, 2.8, 0.34);
      pushLocalBox(adobeBoxes, op.pos, rotY, 0, 2.48, 0.86, 2.2, 0.88, 0.34);
      pushLocalBox(adobeBoxes, op.pos, rotY, 0.42, 0.62, 0.86, 1.25, 1.0, 0.34);
      pushLocalBox(adobeBoxes, op.pos, rotY, 0, 3.04, -0.28, 4.55, 0.34, 3.05);
      for (const vx of [-1.5, -0.5, 0.5, 1.5]) {
        pushLocalBox(woodBoxes, op.pos, rotY, vx, 2.94, -0.18, 0.16, 0.16, 3.65);
      }
    }

    // 4c. Perforated Olive-Tan Military Camo Netting Canopies (4 sagged planes merged into 1 draw call; poles merged into woodMesh)
    const camoCanopySpecs = [
      // Adobe rooftops (replaces flat white cloth!)
      [-31.2, 8.95, -10.8, 4.2, 3.2, 0.10, 0.08],
      [-23.0, 8.90, 1.4, 3.6, 2.9, -0.09, -0.05],
      // Pit Supply Shack tactical camo canopy overhang
      [5.7, 2.86, -2.7, 4.8, 4.0, 0.06, 0.04],
      // Concrete Bunker Upper Terrace gunpost camo shade net
      [25.6, 10.15, -7.8, 4.8, 3.6, 0.08, -0.06],
    ];
    for (const [ax, ay, az, aw, ad] of camoCanopySpecs) {
      const poleH = ay > 9.5 ? 2.55 : ay < 4.0 ? 2.86 : 1.55;
      for (const sx of [-aw * 0.45, aw * 0.45]) {
        for (const sz of [-ad * 0.45, ad * 0.45]) {
          woodBoxes.push({
            x0: ax + sx - 0.045,
            x1: ax + sx + 0.045,
            y0: ay - poleH,
            y1: ay,
            z0: az + sz - 0.045,
            z1: az + sz + 0.045,
          });
        }
      }
    }
    const camoGeo = mergeCamoCanopyGeometries(THREE, camoCanopySpecs);
    if (camoGeo) {
      const camoMesh = new THREE.Mesh(camoGeo, camoNetMat);
      camoMesh.name = "desert_camo_canopies";
      camoMesh.castShadow = true;
      camoMesh.receiveShadow = true;
      camoMesh.customDepthMaterial = camoDepthMat;
      camoMesh.matrixAutoUpdate = false;
      camoMesh.updateMatrix();
      group.add(camoMesh);
    }

    const addMerged = (boxesArr, mat, name, uvScale, extra = {}) => {
      const geo = mergeStaticBoxesWithWorldUV(THREE, boxesArr, uvScale);
      if (!geo) return null;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name;
      mesh.castShadow = extra.castShadow !== false;
      mesh.receiveShadow = extra.receiveShadow !== false;
      if (extra.depthMat) mesh.customDepthMaterial = extra.depthMat;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      group.add(mesh);
      return mesh;
    };

    addMerged(adobeBoxes, adobeMat, "desert_adobe_village", 0.28);
    // Low uvScale=0.16 gives monumental monolithic poured-concrete bands instead of small tiles!
    addMerged(bunkerBoxes, bunkerMat, "desert_concrete_bunker", 0.16);
    addMerged(rockArchBoxes, rockMat, "desert_south_rock_arches", 0.16);
    addMerged(sandRoadCapBoxes, dirtRoadMat, "desert_overpass_road_cap", 0.24);
    addMerged(woodBoxes, woodMat, "desert_wood_structures", 0.40);
    addMerged(steelBoxes, steelMat, "desert_steel_catwalk_frame", 0.45);
    addMerged(grateBoxes, grateMat, "desert_steel_catwalk_grates", 2.25, { depthMat: grateDepthMat });
    addMerged(darkRecessBoxes, darkRecessMat, "desert_arch_dark_recesses", 0.5, { castShadow: false, receiveShadow: false });

    if (yieldFn) await yieldFn();
    emit(0.55, "Tải mô hình 3D Vách đá, Jeep, Tháp canh, Rào bê tông & Thùng đạn...");

    // 5. Load 9 Desert GLBs + 5 reused Military GLBs in parallel (zero sequential stalls!)
    const assetPaths = {
      desert_jeep: `/model/dist/map_desert_jeep.glb${vTag}`,
      desert_watchtower: `/model/dist/map_desert_watchtower.glb${vTag}`,
      desert_catwalk_stair: `/model/dist/map_desert_catwalk_stair.glb${vTag}`,
      desert_suspension_bridge: `/model/dist/map_desert_suspension_bridge.glb${vTag}`,
      desert_radar: `/model/dist/map_desert_radar.glb${vTag}`,
      desert_cliff_buttress: `/model/dist/map_desert_cliff_buttress.glb${vTag}`,
      desert_rock_cluster: `/model/dist/map_desert_rock_cluster.glb${vTag}`,
      desert_jersey_barrier: `/model/dist/map_desert_jersey_barrier.glb${vTag}`,
      desert_ammo_crate: `/model/dist/map_desert_ammo_crate.glb${vTag}`,
      container: "/model/dist/map_container.glb",
      wood_crate: "/model/dist/map_wood_crate.glb",
      sandbag: `/model/dist/map_desert_sandbag.glb${vTag}`,
      oil_barrel: "/model/dist/map_oil_barrel.glb",
      barbed_wire: "/model/dist/map_barbed_wire.glb",
    };

    const keys = Object.keys(assetPaths);
    const loadedProtos = {};
    const scenes = await Promise.all(
      keys.map((k) => loadGlbModel(k === "sandbag" ? "map_desert_sandbag" : `map_${k}`, assetPaths[k])),
    );
    for (let i = 0; i < keys.length; i++) {
      const assetKey = keys[i];
      const proto = scenes[i];
      proto.traverse((node) => {
        if (!node.isMesh) return;
        node.castShadow = true;
        node.receiveShadow = true;
        const hasVCol = Boolean(node.geometry && node.geometry.attributes && node.geometry.attributes.color);
        const bindSharedOrPrep = (m) => {
          if (!m) return m;
          const shared = resolveGlbSharedMat(m.name, hasVCol);
          if (shared) return shared;
          if (assetKey === "oil_barrel") {
            m.roughness = Math.min(0.92, (m.roughness || 0.7) + 0.14);
            m.envMapIntensity = 0.48;
          } else if ("envMapIntensity" in m) {
            m.envMapIntensity = (m.metalness || 0) > 0.35 ? 0.78 : 0.44;
          }
          for (const slot of ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap"]) {
            if (m[slot]) {
              m[slot].anisotropy = maxAniso;
              trackedTextures.push(m[slot]);
            }
          }
          return m;
        };
        if (Array.isArray(node.material)) {
          node.material = node.material.map(bindSharedOrPrep);
        } else {
          node.material = bindSharedOrPrep(node.material);
        }
      });
      loadedProtos[assetKey] = proto;
    }

    if (yieldFn) await yieldFn();
    emit(0.76, "Bố trí khối đá vách hẻm núi, props quân sự & bụi cát...");

    // 6. Place GLB instances: batch repeated props, cliff buttresses & rock clusters into InstancedMesh
    // (cuts ~170 draw calls down to ~12 InstancedMesh draw calls for silky 60fps & fast shadow pass!)
    const bvhEntries = [];
    const propGroup = new THREE.Group();
    propGroup.name = "desert_glb_props";
    group.add(propGroup);

    function addInstancedGlbBatch(proto, placements, batchName, { castShadow = true, receiveShadow = true } = {}) {
      if (!proto || !placements.length) return;
      proto.updateMatrixWorld(true);
      const subMeshes = [];
      proto.traverse((n) => {
        if (n.isMesh && n.geometry && n.material) subMeshes.push(n);
      });
      const dummy = new THREE.Object3D();
      const matFinal = new THREE.Matrix4();
      const color = new THREE.Color();
      for (let si = 0; si < subMeshes.length; si++) {
        const src = subMeshes[si];
        const inst = new THREE.InstancedMesh(src.geometry, src.material, placements.length);
        inst.name = `${batchName}_${si}`;
        inst.castShadow = castShadow;
        inst.receiveShadow = receiveShadow;
        inst.frustumCulled = false;
        let hasTint = false;
        for (let i = 0; i < placements.length; i++) {
          const p = placements[i];
          dummy.position.set(p.pos[0], p.pos[1], p.pos[2]);
          dummy.rotation.set(0, p.rotY || 0, 0);
          if (p.scale) dummy.scale.set(p.scale[0], p.scale[1], p.scale[2]);
          else dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          matFinal.multiplyMatrices(dummy.matrix, src.matrixWorld);
          inst.setMatrixAt(i, matFinal);
          if (p.colorHex !== undefined) {
            color.setHex(p.colorHex);
            inst.setColorAt(i, color);
            hasTint = true;
          }
        }
        inst.instanceMatrix.needsUpdate = true;
        if (hasTint && inst.instanceColor) inst.instanceColor.needsUpdate = true;
        inst.matrixAutoUpdate = false;
        inst.updateMatrix();
        propGroup.add(inst);
      }
    }

    const INSTANCED_PROP_ASSETS = new Set([
      "wood_crate",
      "sandbag",
      "barbed_wire",
      "oil_barrel",
      "desert_jersey_barrier",
      "desert_ammo_crate",
    ]);
    const batchedByAsset = new Map();
    const containerMatCache = new Map();

    for (const obj of DESERT_LAYOUT.objects) {
      const proto = loadedProtos[obj.asset];
      if (!proto) continue;
      if (INSTANCED_PROP_ASSETS.has(obj.asset) && !obj.bvhCollision) {
        if (!batchedByAsset.has(obj.asset)) batchedByAsset.set(obj.asset, []);
        const item = {
          pos: obj.position,
          rotY: obj.rotationY || 0,
          castShadow: obj.castShadow !== false,
        };
        if (obj.asset === "oil_barrel") {
          item.colorHex = DESERT_BARREL_PALETTE[(obj.colorVariant || 0) % DESERT_BARREL_PALETTE.length];
        }
        batchedByAsset.get(obj.asset).push(item);
        continue;
      }

      const clone = proto.clone(true);
      clone.name = obj.id;
      clone.position.set(obj.position[0], obj.position[1], obj.position[2]);
      clone.rotation.y = obj.rotationY || 0;

      if (obj.asset === "container") {
        const tintHex = DESERT_CONTAINER_PALETTE[(obj.colorVariant || 0) % DESERT_CONTAINER_PALETTE.length];
        clone.traverse((n) => {
          if (n.isMesh && n.material && !Array.isArray(n.material)) {
            const cacheKey = `${n.material.uuid}_${tintHex}`;
            let mat = containerMatCache.get(cacheKey);
            if (!mat) {
              mat = n.material.clone();
              mat.color.setHex(tintHex);
              mat.roughness = Math.min(0.92, (mat.roughness || 0.7) + 0.14);
              mat.envMapIntensity = 0.48;
              containerMatCache.set(cacheKey, mat);
            }
            n.material = mat;
          }
        });
      }

      clone.traverse((n) => {
        if (n.isMesh) {
          n.castShadow = obj.castShadow !== false;
          n.receiveShadow = true;
        }
      });
      clone.updateMatrixWorld(true);
      propGroup.add(clone);

      if (obj.bvhCollision) {
        clone.traverse((n) => {
          if (n.isMesh) registerMeshBvh(n, obj.asset, bvhEntries);
        });
      }
    }

    for (const [assetName, items] of batchedByAsset.entries()) {
      addInstancedGlbBatch(loadedProtos[assetName], items, `desert_inst_${assetName}`, {
        castShadow: assetName !== "barbed_wire",
        receiveShadow: true,
      });
    }

    // 6b. Batch Sculpted Red-Sandstone Canyon Spurs into 1 InstancedMesh with subtle palette variety!
    const rockTintPalette = [0xf7e8dc, 0xedd3c0, 0xf2decb, 0xe4c2ae, 0xf5e2d2];
    if (loadedProtos.desert_cliff_buttress && Array.isArray(DESERT_LAYOUT.cliffButtresses)) {
      const cliffPlacements = DESERT_LAYOUT.cliffButtresses.map((cb, idx) => ({
        ...cb,
        colorHex: rockTintPalette[idx % rockTintPalette.length],
      }));
      addInstancedGlbBatch(
        loadedProtos.desert_cliff_buttress,
        cliffPlacements,
        "desert_inst_cliff_buttresses",
        { castShadow: true, receiveShadow: true },
      );
    }

    // 6c. Batch Grounded Chiseled Angular Sandstone Rock Clusters into 1 InstancedMesh!
    if (loadedProtos.desert_rock_cluster && Array.isArray(DESERT_LAYOUT.rockClusters)) {
      const rockPlacements = DESERT_LAYOUT.rockClusters.map((rc, idx) => {
        const rx = rc.pos[0];
        const rz = rc.pos[2];
        const ry = Math.min(rc.pos[1], sampleHeightfield(hf, rx, rz));
        return {
          pos: [rx, ry - 0.06, rz],
          rotY: rc.rotY || 0,
          scale: rc.scale,
          colorHex: rockTintPalette[(idx + 2) % rockTintPalette.length],
        };
      });
      addInstancedGlbBatch(
        loadedProtos.desert_rock_cluster,
        rockPlacements,
        "desert_inst_rock_clusters",
        { castShadow: false, receiveShadow: true },
      );
    }

    // Terrain & axis-aligned structures already hit heightfield + DESERT_COLLIDERS.boxes; keep BVH solely for curved/non-box GLBs above.

    // 7. Attach Instanced Details (rim fences, angular rubble pebbles, dry scrub, AO, sunlit pit dust)
    const details = attachDesertAtmosphereDetails({
      THREE,
      group,
      layout: DESERT_LAYOUT,
      heightfield: hf,
      woodMat,
      rockMat,
      trackTex,
    });

    // 8. Dramatic High-Contrast Desert Lighting Rig (1 shadow DirectionalLight + low warm bounce Hemisphere + Sky Dome)
    const sunDir = new THREE.Vector3(DESERT_SUN_POS.x, DESERT_SUN_POS.y, DESERT_SUN_POS.z).normalize();
    const skyDome = buildDesertSkyDome(THREE, sunDir);
    group.add(skyDome);

    const sunLight = new THREE.DirectionalLight(0xffe8be, 3.15);
    sunLight.position.set(DESERT_SUN_POS.x, DESERT_SUN_POS.y, DESERT_SUN_POS.z);
    // Keep castShadow = true invariant across Low/Med/High so Low->High never recompiles shaders!
    sunLight.castShadow = true;
    sunLight.shadow.bias = -0.00035;
    sunLight.shadow.normalBias = 0.016;
    sunLight.shadow.camera.near = 8;
    sunLight.shadow.camera.far = 210;
    sunLight.layers.enableAll();
    group.add(sunLight);
    group.add(sunLight.target);

    // Warm sunlit terracotta ground bounce keeps shadowed soldier gear & interiors readable while shadows remain deep
    const hemiLight = new THREE.HemisphereLight(0x88b6e2, 0xb06a34, 0.66);
    hemiLight.layers.enableAll();
    group.add(hemiLight);

    const envMap = trackTex(buildDesertEnvMap(THREE, renderer));

    let lastShadowX = 0;
    let lastShadowZ = 0;
    let shadowsActive = Boolean(initialPreset.shadowsEnabled);

    function updateShadowCenter(focusPos) {
      if (!focusPos) return false;
      if (!shadowsActive) {
        sunLight.target.position.set(0, -400, 0);
        sunLight.target.updateMatrixWorld();
        sunLight.position.set(0, -380, 0);
        sunLight.updateMatrixWorld();
        return false;
      }
      const fx = clamp(focusPos.x, -26, 26);
      const fz = clamp(focusPos.z, -24, 24);
      sunLight.target.position.set(fx, 3.0, fz);
      sunLight.target.updateMatrixWorld();
      sunLight.position.set(fx + DESERT_SUN_POS.x, DESERT_SUN_POS.y, fz + DESERT_SUN_POS.z);
      sunLight.updateMatrixWorld();
      lastShadowX = fx;
      lastShadowZ = fz;
      return true;
    }

    function applyQualityPreset(preset, focusPos = null) {
      const p = preset || QUALITY_PRESETS.medium;
      const enableSh = Boolean(p.shadowsEnabled);
      shadowsActive = enableSh;
      const mapSz = enableSh ? (p.shadowMapSize || 1024) : 16;
      const extent = enableSh ? (p.shadowExtent || 22) + 26 : 1.0;

      // Never toggle sunLight.castShadow (avoids NUM_DIR_LIGHT_SHADOWS shader recompile)
      sunLight.castShadow = true;
      if (sunLight.shadow.mapSize.width !== mapSz) {
        sunLight.shadow.mapSize.set(mapSz, mapSz);
        if (sunLight.shadow.map) {
          sunLight.shadow.map.dispose();
          sunLight.shadow.map = null;
        }
      }
      sunLight.shadow.camera.left = -extent;
      sunLight.shadow.camera.right = extent;
      sunLight.shadow.camera.top = extent;
      sunLight.shadow.camera.bottom = -extent;
      sunLight.shadow.camera.updateProjectionMatrix();

      updateShadowCenter(focusPos || { x: 0, y: 3.0, z: 0 });
      updateTexturesAnisotropyInPlace(renderer, trackedTextures, p.maxAnisotropy || 8);
      details.updateDetails(0, p);
    }

    applyQualityPreset(initialPreset, { x: 0, y: 3.0, z: 0 });

    const collision = createMapCollision({
      bounds: DESERT_COLLIDERS.bounds,
      boxes: DESERT_COLLIDERS.boxes,
      obbs: DESERT_COLLIDERS.obbs,
      walkableSlabs: DESERT_COLLIDERS.walkableSlabs,
      ladders: DESERT_COLLIDERS.ladders,
      heightfield: DESERT_COLLIDERS.heightfield,
      bvhEntries,
    });

    emit(1.0, "Hoàn tất nạp Khu Sa Mạc");

    return {
      mapId: "desert",
      group,
      collision,
      envMap,
      fogColor: DESERT_FOG_HEX,
      fogDensity: initialPreset.id === "low" ? 0.0088 : initialPreset.id === "medium" ? 0.0080 : 0.0074,
      extraTextures: trackedTextures,
      applyQualityPreset,
      updateShadowCenter,
      updateAtmosphere(t, camPos, preset) {
        let movedShadow = false;
        if (camPos) {
          if (skyDome) skyDome.position.set(camPos.x, 0, camPos.z);
          if (shadowsActive && Math.hypot(camPos.x - lastShadowX, camPos.z - lastShadowZ) > 14.0) {
            movedShadow = updateShadowCenter(camPos);
          }
        }
        details.updateDetails(t, preset || initialPreset);
        return movedShadow;
      },
      setWarmupPassActive(active, preset, focusPos) {
        if (active) {
          // Temporarily unpark shadow frustum over arena during startup warmup so all MeshDepthMaterial/Instanced shadow programs compile upfront (0 recompile on Low->High)
          shadowsActive = true;
          sunLight.shadow.camera.left = -52;
          sunLight.shadow.camera.right = 52;
          sunLight.shadow.camera.top = 52;
          sunLight.shadow.camera.bottom = -52;
          sunLight.shadow.camera.updateProjectionMatrix();
          updateShadowCenter(focusPos || { x: 0, y: 3.0, z: 0 });
          details.updateDetails(0, QUALITY_PRESETS.high);
        } else {
          applyQualityPreset(preset || initialPreset, focusPos || { x: 0, y: 3.0, z: 0 });
        }
      },
    };
  }

  return {
    buildDesertScene,
  };
}
