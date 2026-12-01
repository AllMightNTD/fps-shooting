/**
 * Three.js Scene Builder for Bio Lab 01 ("Phòng Thí Nghiệm" — 52m x 64m Indoor Facility).
 *
 * Visual & Performance Architecture:
 * - Multi-source industrial shadows: 1 overhead DirectionalLight + 3 targeted SpotLights
 *   (Central CATWALK grate cast, BIO LAB 01 cyan spill, SERVER ROOM cool spill) with
 *   0-cost PointLight shader fills, pre-baked PMREM bunker EnvMap, and static contact AO.
 * - Shader-invariant shadow scaling (16px parked frustums on Low, 256/512/1024px on Med/High)
 *   compatible with renderer.shadowMap.autoUpdate = false for rock-solid 60 FPS pacing.
 * - Alpha-cutout CATWALK steel grating using MeshDepthMaterial so overhead light casts
 *   crisp grid shadows across the wet stained concrete floor.
 */

import { BIOLAB_COLLIDERS, BIOLAB_LAYOUT } from "/js/biolab_map_data.js";
import { QUALITY_PRESETS, updateTexturesAnisotropyInPlace } from "/js/graphics_quality.js";
import { yieldToUI } from "/js/loading_manager.js";
import { buildTriangleBVH, createMapCollision } from "/js/map_collision.js";

const LAB_FOG_HEX = 0x070d12;
const LAB_HALF_X = 28.0;
const LAB_HALF_Z = 34.0;
const CEILING_Y = 8.4;

function decodeBase64ToArrayBuffer(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function hash2Lab(ix, iz) {
  let n = Math.imul(ix * 374761393 + iz * 668265263 + 70713, 1274126177);
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function noise2Lab(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const a = hash2Lab(ix, iz);
  const b = hash2Lab(ix + 1, iz);
  const c = hash2Lab(ix, iz + 1);
  const d = hash2Lab(ix + 1, iz + 1);
  return (a * (1 - ux) + b * ux) * (1 - uz) + (c * (1 - ux) + d * ux) * uz;
}

function fbm2Lab(x, z, octaves = 3) {
  let px = x;
  let pz = z;
  let v = 0;
  let amp = 0.54;
  for (let k = 0; k < octaves; k++) {
    v += amp * noise2Lab(px, pz);
    const nx = 0.8 * px + 0.6 * pz;
    const nz = -0.6 * px + 0.8 * pz;
    px = nx * 2.02 + 11.4;
    pz = nz * 2.02 - 7.8;
    amp *= 0.48;
  }
  return v;
}

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Deterministic puddle wetness [0..1] for wet concrete reflections & puddle footsteps. */
export function sampleBiolabPuddle(x, z) {
  const rCore = Math.hypot(x, z);
  const halo = rCore > 2.4 && rCore < 7.8 ? smoothstep(7.8, 4.0, rCore) * 0.22 : 0.0;
  const f = fbm2Lab(x * 0.14 + 4.2, z * 0.14 - 3.1, 3) + halo;
  return smoothstep(0.50, 0.66, f);
}

async function buildBiolabGroundMaskAsync(THREE, yieldFn) {
  const size = 512;
  const data = new Uint8Array(size * size * 4);
  for (let py = 0; py < size; py++) {
    if (py > 0 && py % 128 === 0 && yieldFn) await yieldFn();
    const wz = ((py / (size - 1)) * 2 - 1) * LAB_HALF_Z;
    for (let px = 0; px < size; px++) {
      const wx = ((px / (size - 1)) * 2 - 1) * LAB_HALF_X;
      const idx = (py * size + px) * 4;

      const wet = sampleBiolabPuddle(wx, wz);
      const grimeNoise = fbm2Lab(wx * 0.19 - 8.3, wz * 0.19 + 5.7, 3);
      const grime = smoothstep(0.42, 0.74, grimeNoise);
      // Curved wheel/cart scuff arcs curving through the central atrium toward BIO LAB 01 & SERVER ROOM
      const arcR = Math.hypot(wx + 4.5, wz - 6.0);
      const arcS = Math.hypot(wx - 4.5, wz + 6.0);
      const scuff = Math.max(
        Math.exp(-Math.pow((arcR - 9.2) / 0.35, 2)),
        Math.exp(-Math.pow((arcS - 9.2) / 0.35, 2)),
      ) * 0.65;
      // Floor slab tile joint grid (3.2m bays)
      const gx = Math.abs(((wx % 3.2) + 3.2) % 3.2 - 1.6);
      const gz = Math.abs(((wz % 3.2) + 3.2) % 3.2 - 1.6);
      const seam = gx < 0.035 || gz < 0.035 ? 1.0 : 0.0;

      data[idx] = Math.round(Math.min(1, wet) * 255);
      data[idx + 1] = Math.round(Math.min(1, grime) * 255);
      data[idx + 2] = Math.round(Math.min(1, scuff) * 255);
      data[idx + 3] = Math.round(seam * 255);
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

function mergeStaticBoxGeometries(THREE, boxesSpec) {
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const pAttr = unitBox.attributes.position;
  const nAttr = unitBox.attributes.normal;
  const uAttr = unitBox.attributes.uv;
  const baseIdx = unitBox.index.array;
  const vCount = pAttr.count;
  const iCount = baseIdx.length;

  const totalVerts = boxesSpec.length * vCount;
  const totalIdx = boxesSpec.length * iCount;
  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const idx = totalVerts > 65535 ? new Uint32Array(totalIdx) : new Uint16Array(totalIdx);

  for (let bi = 0; bi < boxesSpec.length; bi++) {
    const b = boxesSpec[bi];
    const sx = b.x1 - b.x0;
    const sy = b.y1 - b.y0;
    const sz = b.z1 - b.z0;
    const cx = (b.x0 + b.x1) * 0.5;
    const cy = (b.y0 + b.y1) * 0.5;
    const cz = (b.z0 + b.z1) * 0.5;
    const vOff = bi * vCount;
    const iOff = bi * iCount;

    for (let v = 0; v < vCount; v++) {
      const lx = pAttr.getX(v);
      const ly = pAttr.getY(v);
      const lz = pAttr.getZ(v);
      const nx = nAttr.getX(v);
      const ny = nAttr.getY(v);
      const nz = nAttr.getZ(v);

      const d3 = (vOff + v) * 3;
      pos[d3] = cx + lx * sx;
      pos[d3 + 1] = cy + ly * sy;
      pos[d3 + 2] = cz + lz * sz;
      norm[d3] = nx;
      norm[d3 + 1] = ny;
      norm[d3 + 2] = nz;

      // World-scale planar UVs so concrete panels tile crisply across any wall width/height
      const d2 = (vOff + v) * 2;
      if (Math.abs(nx) > 0.5) {
        uv[d2] = pos[d3 + 2] * 0.28;
        uv[d2 + 1] = pos[d3 + 1] * 0.28;
      } else if (Math.abs(ny) > 0.5) {
        uv[d2] = pos[d3] * 0.28;
        uv[d2 + 1] = pos[d3 + 2] * 0.28;
      } else {
        uv[d2] = pos[d3] * 0.28;
        uv[d2 + 1] = pos[d3 + 1] * 0.28;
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

async function buildBiolabEnvMapAsync(renderer, THREE, yieldFn) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileCubemapShader();
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x060b0f);

  const shell = new THREE.Mesh(
    new THREE.BoxGeometry(24, 10, 28),
    new THREE.MeshBasicMaterial({ color: 0x0c1318, side: THREE.BackSide }),
  );
  envScene.add(shell);

  // Cool white ceiling fluorescent strips for glossy concrete & brushed steel reflections
  const stripMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 2.8, 3.1) });
  for (const [sx, sz] of [[-5, -6], [5, -6], [-5, 6], [5, 6], [0, -10], [0, 10]]) {
    const strip = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 0.35), stripMat);
    strip.position.set(sx, 4.9, sz);
    strip.rotation.x = Math.PI * 0.5;
    envScene.add(strip);
  }
  // Central cyan reactor bounce + BIO LAB 01 left cyan spill + amber wall accents
  const cyanMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.35, 2.4, 2.3) });
  const coreGlow = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.1, 6.2, 12), cyanMat);
  envScene.add(coreGlow);

  const labSpill = new THREE.Mesh(new THREE.PlaneGeometry(4.0, 3.2), cyanMat);
  labSpill.position.set(-11.8, 0.0, 0.0);
  labSpill.rotation.y = Math.PI * 0.5;
  envScene.add(labSpill);

  const amberMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.3, 1.15, 0.32) });
  for (const [ax, az, ry] of [[-11.8, -4.5, Math.PI * 0.5], [-11.8, 4.5, Math.PI * 0.5], [11.8, -4.5, -Math.PI * 0.5], [11.8, 4.5, -Math.PI * 0.5]]) {
    const sconce = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.35), amberMat);
    sconce.position.set(ax, 1.4, az);
    sconce.rotation.y = ry;
    envScene.add(sconce);
  }

  const srvRedMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.0, 0.35, 0.42) });
  const srvGlow = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 2.8), srvRedMat);
  srvGlow.position.set(11.8, 0.0, 0.0);
  srvGlow.rotation.y = -Math.PI * 0.5;
  envScene.add(srvGlow);

  if (yieldFn) await yieldFn();
  const rt = pmrem.fromScene(envScene, 0.035);
  pmrem.dispose();
  shell.geometry.dispose();
  shell.material.dispose();
  stripMat.dispose();
  cyanMat.dispose();
  amberMat.dispose();
  srvRedMat.dispose();
  return rt.texture;
}

function loadTextureWithCache(THREE, url, { srgb = false, repeatX = 1, repeatY = 1, aniso = 8 } = {}) {
  const loader = new THREE.TextureLoader();
  const tex = loader.load(url);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = aniso;
  if (srgb && THREE.sRGBEncoding) tex.encoding = THREE.sRGBEncoding;
  return tex;
}

export function createBiolabMapLoader({ renderer, THREE }) {
  const protoCache = new Map();
  const bvhCache = new WeakMap();
  let maskCache = null;
  let envCache = null;

  function loadAssetProto(assetName) {
    const modelKey = `map_${assetName}`;
    if (protoCache.has(modelKey)) return protoCache.get(modelKey);

    const prom = new Promise((resolve, reject) => {
      if (typeof THREE.GLTFLoader !== "function") {
        reject(new Error("THREE.GLTFLoader unavailable"));
        return;
      }
      const loader = new THREE.GLTFLoader();
      const b64 = window.FPS_MODELS && window.FPS_MODELS[modelKey];
      const onDone = (gltf) => {
        const root = gltf.scene;
        root.updateMatrixWorld(true);
        const parts = [];
        root.traverse((obj) => {
          if (!obj.isMesh || !obj.geometry) return;
          const g = obj.geometry;
          if (!bvhCache.has(g) && g.attributes.position) {
            const pos = g.attributes.position.array;
            const idx = g.index ? g.index.array : null;
            bvhCache.set(g, buildTriangleBVH(pos, idx, 12));
          }
          parts.push({
            name: obj.name || modelKey,
            geometry: g,
            material: obj.material,
            localMatrix: obj.matrixWorld.clone(),
          });
        });
        resolve({ root, parts });
      };
      if (b64) {
        loader.parse(decodeBase64ToArrayBuffer(b64), "", onDone, reject);
      } else {
        loader.load(`/model/dist/${modelKey}.glb`, onDone, undefined, reject);
      }
    });
    protoCache.set(modelKey, prom);
    return prom;
  }

  async function buildBiolabScene({
    scene,
    initialPreset = QUALITY_PRESETS.high,
    onProgress = null,
    yieldFn = yieldToUI,
    deferActivate = false,
  }) {
    const stepYield = typeof yieldFn === "function" ? yieldFn : yieldToUI;
    const emit = (fraction, detail = "") => {
      if (typeof onProgress === "function") onProgress(fraction, detail);
    };

    const hwMaxAniso = Math.min(16, renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 16);
    const startAniso = Math.min(hwMaxAniso, initialPreset.maxAnisotropy || 8);

    emit(0.04, "Dựng phản chiếu bunker PMREM & mặt sàn bê tông ẩm...");
    if (!envCache) envCache = await buildBiolabEnvMapAsync(renderer, THREE, stepYield);
    if (!maskCache) maskCache = await buildBiolabGroundMaskAsync(THREE, stepYield);
    await stepYield();

    const layout = BIOLAB_LAYOUT;
    const colliders = BIOLAB_COLLIDERS;
    const assetNames = [
      "bio_core",
      "bio_stasis_pod",
      "bio_server_rack",
      "bio_desk_crt",
      "bio_pelican_case",
      "bio_stair",
      "bio_blast_door",
    ];
    const protos = {};
    for (let i = 0; i < assetNames.length; i++) {
      const name = assetNames[i];
      emit(0.14 + (i / assetNames.length) * 0.42, `Nạp mô hình Phòng Thí Nghiệm (${i + 1}/${assetNames.length}): ${name}`);
      protos[name] = await loadAssetProto(name);
      await stepYield();
    }

    emit(0.62, "Dựng kết cấu tường hầm, cầu thang & sàn lưới CATWALK...");
    const group = new THREE.Group();
    group.name = "BiolabMapGroup";
    if (deferActivate) group.visible = false;

    const managedTextures = new Set([maskCache, envCache]);
    const trackTex = (t) => {
      managedTextures.add(t);
      return t;
    };

    const concreteAlbedo = trackTex(loadTextureWithCache(THREE, "/assets/biolab_concrete_albedo.png", { srgb: true, repeatX: 1, repeatY: 1, aniso: startAniso }));
    const concreteMr = trackTex(loadTextureWithCache(THREE, "/assets/biolab_concrete_mr.png", { srgb: false, repeatX: 1, repeatY: 1, aniso: startAniso }));
    const concreteNormal = trackTex(loadTextureWithCache(THREE, "/assets/biolab_concrete_normal.png", { srgb: false, repeatX: 1, repeatY: 1, aniso: startAniso }));
    const floorAlbedo = trackTex(loadTextureWithCache(THREE, "/assets/biolab_concrete_albedo.png", { srgb: true, repeatX: 14, repeatY: 17, aniso: startAniso }));
    const floorMr = trackTex(loadTextureWithCache(THREE, "/assets/biolab_concrete_mr.png", { srgb: false, repeatX: 14, repeatY: 17, aniso: startAniso }));
    const floorNormal = trackTex(loadTextureWithCache(THREE, "/assets/biolab_concrete_normal.png", { srgb: false, repeatX: 14, repeatY: 17, aniso: startAniso }));
    const steelAlbedo = trackTex(loadTextureWithCache(THREE, "/assets/biolab_steel_albedo.png", { srgb: true, repeatX: 2, repeatY: 2, aniso: startAniso }));
    const steelMr = trackTex(loadTextureWithCache(THREE, "/assets/biolab_steel_mr.png", { srgb: false, repeatX: 2, repeatY: 2, aniso: startAniso }));
    const steelNormal = trackTex(loadTextureWithCache(THREE, "/assets/biolab_steel_normal.png", { srgb: false, repeatX: 2, repeatY: 2, aniso: startAniso }));
    const grateRgba = trackTex(loadTextureWithCache(THREE, "/assets/biolab_grate_rgba.png", { srgb: true, repeatX: 4, repeatY: 4, aniso: startAniso }));
    const grateMr = trackTex(loadTextureWithCache(THREE, "/assets/biolab_grate_mr.png", { srgb: false, repeatX: 4, repeatY: 4, aniso: startAniso }));
    const grateNormal = trackTex(loadTextureWithCache(THREE, "/assets/biolab_grate_normal.png", { srgb: false, repeatX: 4, repeatY: 4, aniso: startAniso }));

    // 1. Wet stained concrete floor with world-space puddles & crisp specular cyan/fluorescent reflections
    const floorMat = new THREE.MeshStandardMaterial({
      map: floorAlbedo,
      roughnessMap: floorMr,
      normalMap: floorNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 1.0,
      metalness: 0.08,
      envMap: envCache,
      envMapIntensity: 0.92,
    });
    floorMat.customProgramCacheKey = () => "biolab_wet_ground_v1";
    floorMat.onBeforeCompile = (shader) => {
      shader.uniforms.uBioMask = { value: maskCache };
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vBioWorldPos;")
        .replace(
          "#include <project_vertex>",
          "#include <project_vertex>\nvBioWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;",
        );
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vBioWorldPos;\nuniform sampler2D uBioMask;")
        .replace(
          "#include <map_fragment>",
          `#include <map_fragment>
          vec2 bUv = clamp(vBioWorldPos.xz / vec2(${LAB_HALF_X.toFixed(1)}, ${LAB_HALF_Z.toFixed(1)}) * 0.5 + 0.5, 0.0, 1.0);
          vec4 bMask = texture2D(uBioMask, bUv);
          float bWet = bMask.r;
          float bGrime = bMask.g;
          float bScuff = bMask.b;
          float bSeam = bMask.a;
          diffuseColor.rgb *= mix(1.0, 0.72, bGrime * 0.55);
          diffuseColor.rgb *= (1.0 - bSeam * 0.36);
          diffuseColor.rgb *= (1.0 - bScuff * 0.25);
          diffuseColor.rgb *= mix(1.0, 0.62, bWet);`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
          roughnessFactor = mix(roughnessFactor, 0.14, bWet);`,
        )
        .replace(
          "vec3 mapN = texture2D( normalMap, vUv ).xyz * 2.0 - 1.0;\n\tmapN.xy *= normalScale;",
          `vec3 mapN = texture2D( normalMap, vUv ).xyz * 2.0 - 1.0;
          mapN.xy *= normalScale * mix(1.0, 0.08, bWet);`,
        )
        .replace(
          "#include <lights_fragment_end>",
          `#include <lights_fragment_end>
          reflectedLight.indirectSpecular *= mix(1.0, 1.85, bWet);`,
        );
    };
    const groundMesh = new THREE.Mesh(new THREE.PlaneGeometry(54, 66), floorMat);
    groundMesh.rotation.x = -Math.PI / 2;
    groundMesh.receiveShadow = true;
    groundMesh.matrixAutoUpdate = false;
    groundMesh.updateMatrix();
    groundMesh.name = "biolab_ground";
    group.add(groundMesh);

    const wallMat = new THREE.MeshStandardMaterial({
      color: 0xb6c0c8,
      map: concreteAlbedo,
      roughnessMap: concreteMr,
      normalMap: concreteNormal,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughness: 0.88,
      metalness: 0.06,
      envMap: envCache,
      envMapIntensity: 0.64,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      map: steelAlbedo,
      roughnessMap: steelMr,
      normalMap: steelNormal,
      roughness: 0.46,
      metalness: 0.80,
      envMap: envCache,
      envMapIntensity: 1.05,
    });

    // 2. Concrete perimeter bunker walls, partition walls, pilasters & dark ceiling shell
    const bx0 = layout.bounds.minX;
    const bx1 = layout.bounds.maxX;
    const bz0 = layout.bounds.minZ;
    const bz1 = layout.bounds.maxZ;
    const wallSpecs = [
      { x0: bx0 - 0.6, x1: bx0, y0: 0, y1: CEILING_Y, z0: bz0 - 0.6, z1: bz1 + 0.6 },
      { x0: bx1, x1: bx1 + 0.6, y0: 0, y1: CEILING_Y, z0: bz0 - 0.6, z1: bz1 + 0.6 },
      { x0: bx0, x1: bx1, y0: 0, y1: CEILING_Y, z0: bz0 - 0.6, z1: bz0 },
      { x0: bx0, x1: bx1, y0: 0, y1: CEILING_Y, z0: bz1, z1: bz1 + 0.6 },
      { x0: bx0 - 0.6, x1: bx1 + 0.6, y0: CEILING_Y, y1: CEILING_Y + 0.45, z0: bz0 - 0.6, z1: bz1 + 0.6 },
      ...layout.walls,
    ];
    // Add architectural wall pilasters & dado skirting along atrium wing walls so light rakes cleanly across ribs
    for (const wz of [-15.6, -7.8, -3.8, 3.8, 7.8, 15.6]) {
      wallSpecs.push({ x0: -11.95, x1: -11.05, y0: 0, y1: CEILING_Y, z0: wz - 0.24, z1: wz + 0.24 });
      wallSpecs.push({ x0: 11.05, x1: 11.95, y0: 0, y1: CEILING_Y, z0: wz - 0.24, z1: wz + 0.24 });
    }
    const wallsMesh = new THREE.Mesh(mergeStaticBoxGeometries(THREE, wallSpecs), wallMat);
    wallsMesh.castShadow = true;
    wallsMesh.receiveShadow = true;
    wallsMesh.matrixAutoUpdate = false;
    wallsMesh.updateMatrix();
    wallsMesh.name = "biolab_concrete_structure";
    group.add(wallsMesh);

    const solidMeshes = [groundMesh, wallsMesh];
    const bvhEntries = [];

    // Register merged concrete walls for fast BVH/AABB occlusion if needed via world box
    // (Boxes in BIOLAB_COLLIDERS already cover every concrete pier/lintel cleanly)

    // 3. Elevated 2nd-floor CATWALK steel grate decks (alpha-cutout shadows!), I-beam girders, & handrails
    const grateMat = new THREE.MeshStandardMaterial({
      map: grateRgba,
      roughnessMap: grateMr,
      normalMap: grateNormal,
      alphaTest: 0.44,
      side: THREE.DoubleSide,
      roughness: 0.52,
      metalness: 0.84,
      envMap: envCache,
      envMapIntensity: 1.0,
    });
    const grateDepthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: grateRgba,
      alphaTest: 0.44,
    });

    const catwalkBeamBoxes = [];
    const railPosts = [];
    const railBars = [];
    for (const d of layout.catwalkDecks) {
      const dw = d.x1 - d.x0;
      const dd = d.z1 - d.z0;
      const deckGeo = new THREE.PlaneGeometry(dw, dd);
      deckGeo.rotateX(-Math.PI / 2);
      const uvAttr = deckGeo.attributes.uv;
      for (let i = 0; i < uvAttr.count; i++) {
        uvAttr.setXY(i, uvAttr.getX(i) * (dw * 0.55), uvAttr.getY(i) * (dd * 0.55));
      }
      const deckMesh = new THREE.Mesh(deckGeo, grateMat);
      deckMesh.customDepthMaterial = grateDepthMat;
      deckMesh.position.set((d.x0 + d.x1) * 0.5, d.y1 - 0.01, (d.z0 + d.z1) * 0.5);
      deckMesh.castShadow = true;
      deckMesh.receiveShadow = true;
      deckMesh.matrixAutoUpdate = false;
      deckMesh.updateMatrix();
      deckMesh.name = `${d.id}_grate`;
      group.add(deckMesh);

      // Supporting I-beam edge girders along long sides of each catwalk deck
      if (dw >= dd) {
        catwalkBeamBoxes.push(
          { x0: d.x0, x1: d.x1, y0: d.y0, y1: d.y1 - 0.02, z0: d.z0, z1: d.z0 + 0.14 },
          { x0: d.x0, x1: d.x1, y0: d.y0, y1: d.y1 - 0.02, z0: d.z1 - 0.14, z1: d.z1 },
        );
      } else {
        catwalkBeamBoxes.push(
          { x0: d.x0, x1: d.x0 + 0.14, y0: d.y0, y1: d.y1 - 0.02, z0: d.z0, z1: d.z1 },
          { x0: d.x1 - 0.14, x1: d.x1, y0: d.y0, y1: d.y1 - 0.02, z0: d.z0, z1: d.z1 },
        );
      }
    }

    // Overhead roof I-beams, HVAC ducts, and cable trays cleanly batched in steelMesh
    for (let rz = -28; rz <= 28; rz += 6.4) {
      catwalkBeamBoxes.push({ x0: bx0, x1: bx1, y0: CEILING_Y - 0.42, y1: CEILING_Y, z0: rz - 0.18, z1: rz + 0.18 });
    }
    for (const dx of [-15.5, -6.2, 6.2, 15.5]) {
      catwalkBeamBoxes.push({ x0: dx - 0.38, x1: dx + 0.38, y0: CEILING_Y - 0.72, y1: CEILING_Y - 0.28, z0: bz0, z1: bz1 });
    }
    // Pipe runs & conduit racks along atrium East/West walls
    for (const py of [2.62, 3.05, 6.15]) {
      catwalkBeamBoxes.push({ x0: -11.24, x1: -11.08, y0: py, y1: py + 0.12, z0: -17.0, z1: 17.0 });
      catwalkBeamBoxes.push({ x0: 11.08, x1: 11.24, y0: py, y1: py + 0.12, z0: -17.0, z1: 17.0 });
    }

    // Guard handrails along cross-bridges & inner gallery openings
    for (const cz of [-5.12, -2.78, 2.78, 5.12]) {
      railBars.push({ x0: -9.0, x1: 9.0, y0: 4.30, y1: 4.35, z0: cz - 0.025, z1: cz + 0.025 });
      railBars.push({ x0: -9.0, x1: 9.0, y0: 4.82, y1: 4.87, z0: cz - 0.03, z1: cz + 0.03 });
      for (let rx = -8.6; rx <= 8.6; rx += 2.15) {
        railPosts.push({ x0: rx - 0.025, x1: rx + 0.025, y0: 3.80, y1: 4.87, z0: cz - 0.025, z1: cz + 0.025 });
      }
    }
    for (const gx of [-9.03, 9.03]) {
      for (const [gz0, gz1] of [[-9.2, -5.15], [-2.75, 2.75], [5.15, 9.2]]) {
        railBars.push({ x0: gx - 0.025, x1: gx + 0.025, y0: 4.30, y1: 4.35, z0: gz0, z1: gz1 });
        railBars.push({ x0: gx - 0.03, x1: gx + 0.03, y0: 4.82, y1: 4.87, z0: gz0, z1: gz1 });
        for (let rz = gz0; rz <= gz1 + 0.05; rz += 2.2) {
          railPosts.push({ x0: gx - 0.025, x1: gx + 0.025, y0: 3.80, y1: 4.87, z0: rz - 0.025, z1: rz + 0.025 });
        }
      }
    }

    const girderGeo = mergeStaticBoxGeometries(THREE, [...catwalkBeamBoxes, ...railPosts, ...railBars]);
    const steelStructure = new THREE.Mesh(girderGeo, steelMat);
    steelStructure.castShadow = true;
    steelStructure.receiveShadow = true;
    steelStructure.matrixAutoUpdate = false;
    steelStructure.updateMatrix();
    steelStructure.name = "biolab_steel_trusses_and_rails";
    group.add(steelStructure);
    solidMeshes.push(steelStructure);

    // 4. Stenciled Concrete Wall Signage ("BIO LAB 01", "SERVER ROOM", "CATWALK")
    const signTextures = {
      "BIO LAB 01": trackTex(loadTextureWithCache(THREE, "/assets/biolab_sign_biolab.png", { srgb: true, aniso: startAniso })),
      "SERVER ROOM": trackTex(loadTextureWithCache(THREE, "/assets/biolab_sign_server.png", { srgb: true, aniso: startAniso })),
      "CATWALK": trackTex(loadTextureWithCache(THREE, "/assets/biolab_sign_catwalk.png", { srgb: true, aniso: startAniso })),
    };
    for (const st of Object.values(signTextures)) {
      st.wrapS = st.wrapT = THREE.ClampToEdgeWrapping;
      st.repeat.set(1, 1);
    }
    for (const s of layout.signage) {
      const sTex = signTextures[s.text];
      if (!sTex) continue;
      const sMat = new THREE.MeshBasicMaterial({
        map: sTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      });
      const sMesh = new THREE.Mesh(new THREE.PlaneGeometry(s.w, s.h), sMat);
      sMesh.position.set(s.pos[0], s.pos[1], s.pos[2]);
      sMesh.rotation.y = s.rotY;
      sMesh.matrixAutoUpdate = false;
      sMesh.updateMatrix();
      sMesh.name = s.id;
      group.add(sMesh);
    }

    // 5. Ceiling Cool-White Fluorescent Strips, Volumetric Light Cones, & Warm Amber Wall Sconces
    const fixtureSpots = [
      [-6.5, -12.0], [6.5, -12.0], [-6.5, 0.0], [6.5, 0.0], [-6.5, 12.0], [6.5, 12.0],
      [0.0, -22.5], [0.0, 22.5], [-18.5, -6.5], [-18.5, 6.5], [18.5, -6.5], [18.5, 6.5],
      [-18.5, -24.5], [18.5, -24.5], [-18.5, 24.5], [18.5, 24.5],
    ];
    const lampTubeGeo = new THREE.BoxGeometry(2.6, 0.07, 0.24);
    const lampTubeMat = new THREE.MeshBasicMaterial({ color: 0xdff5ff });
    const lampInst = new THREE.InstancedMesh(lampTubeGeo, lampTubeMat, fixtureSpots.length);
    lampInst.name = "biolab_ceiling_lights";
    const dummy = new THREE.Object3D();
    fixtureSpots.forEach(([fx, fz], i) => {
      dummy.position.set(fx, CEILING_Y - 0.16, fz);
      dummy.rotation.set(0, Math.abs(fx) > 12 ? Math.PI * 0.5 : 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      lampInst.setMatrixAt(i, dummy.matrix);
    });
    lampInst.instanceMatrix.needsUpdate = true;
    lampInst.matrixAutoUpdate = false;
    lampInst.updateMatrix();
    group.add(lampInst);

    // Soft faded additive light shafts descending from Atrium & Lab fixtures (zero dynamic light cost & no hard polygon edges)
    const shaftTexCanvas = document.createElement("canvas");
    shaftTexCanvas.width = 64;
    shaftTexCanvas.height = 64;
    const sg = shaftTexCanvas.getContext("2d");
    const sGrad = sg.createLinearGradient(0, 0, 0, 64);
    sGrad.addColorStop(0.0, "rgba(185, 244, 255, 0.0)");
    sGrad.addColorStop(0.18, "rgba(185, 244, 255, 0.55)");
    sGrad.addColorStop(0.70, "rgba(165, 232, 245, 0.22)");
    sGrad.addColorStop(1.0, "rgba(165, 232, 245, 0.0)");
    sg.fillStyle = sGrad;
    sg.fillRect(0, 0, 64, 64);
    const shaftTex = trackTex(new THREE.CanvasTexture(shaftTexCanvas));
    const coneGeo = new THREE.CylinderGeometry(0.45, 2.55, 6.4, 16, 1, true);
    const coneMat = new THREE.MeshBasicMaterial({
      color: 0x9ce8f2,
      map: shaftTex,
      transparent: true,
      opacity: 0.045,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const shaftSpots = [
      [-6.5, 5.0, -12.0], [6.5, 5.0, -12.0],
      [-6.5, 5.0, 0.0], [6.5, 5.0, 0.0],
      [-6.5, 5.0, 12.0], [6.5, 5.0, 12.0],
      [-18.5, 4.9, 0.0], [18.5, 4.9, 0.0],
    ];
    const shaftInst = new THREE.InstancedMesh(coneGeo, coneMat, shaftSpots.length);
    shaftInst.name = "biolab_light_shafts";
    shaftSpots.forEach(([sx, sy, sz], i) => {
      dummy.position.set(sx, sy, sz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      shaftInst.setMatrixAt(i, dummy.matrix);
    });
    shaftInst.instanceMatrix.needsUpdate = true;
    shaftInst.matrixAutoUpdate = false;
    shaftInst.updateMatrix();
    group.add(shaftInst);

    // Warm Amber Bulkhead Wall Sconces flanking BIO LAB 01 & SERVER ROOM doorways (signature orange contrast!)
    const sconceSpots = [
      [-11.20, 2.35, -3.1], [-11.20, 2.35, 3.1],
      [-11.20, 2.35, -8.8], [-11.20, 2.35, 8.8],
      [11.20, 2.35, -3.1], [11.20, 2.35, 3.1],
      [11.20, 2.35, -8.8], [11.20, 2.35, 8.8],
      [-5.6, 2.65, -17.16], [5.6, 2.65, -17.16],
      [-5.6, 2.65, 17.16], [5.6, 2.65, 17.16],
    ];
    const sconceGeo = new THREE.BoxGeometry(0.10, 0.14, 0.42);
    const sconceMat = new THREE.MeshBasicMaterial({ color: 0xffa63e });
    const sconceInst = new THREE.InstancedMesh(sconceGeo, sconceMat, sconceSpots.length);
    sconceInst.name = "biolab_amber_sconces";
    sconceSpots.forEach(([sx, sy, sz], i) => {
      dummy.position.set(sx, sy, sz);
      dummy.rotation.set(0, Math.abs(sz) > 15 ? Math.PI * 0.5 : 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      sconceInst.setMatrixAt(i, dummy.matrix);
    });
    sconceInst.instanceMatrix.needsUpdate = true;
    sconceInst.matrixAutoUpdate = false;
    sconceInst.updateMatrix();
    group.add(sconceInst);

    // 6. Hydrate GLB Props (Instanced + BVH-Exact Meshes) & Ground Contact Shadows
    emit(0.78, "Bố trí Lò Sinh Học, Tủ Server, Phòng Lab & Bóng tiếp xúc...");
    const hydratedMats = new Map();
    const getMat = (srcMat) => {
      if (hydratedMats.has(srcMat)) return hydratedMats.get(srcMat);
      const m = srcMat.clone();
      m.envMap = envCache;
      if (m.transparent) {
        m.depthWrite = false;
        m.envMapIntensity = 1.35;
      } else if (m.metalness > 0.55) {
        m.envMapIntensity = 1.05;
      } else {
        m.envMapIntensity = 0.65;
      }
      if (srcMat.userData && srcMat.userData.pbrPhysical) {
        const phys = srcMat.userData.pbrPhysical;
        if (typeof phys.emissiveIntensity === "number") m.emissiveIntensity = phys.emissiveIntensity;
        if (typeof phys.clearcoat === "number") m.clearcoat = phys.clearcoat;
      }
      if (m.map) { m.map.anisotropy = startAniso; managedTextures.add(m.map); }
      if (m.normalMap) { m.normalMap.anisotropy = startAniso; managedTextures.add(m.normalMap); }
      if (m.roughnessMap) { m.roughnessMap.anisotropy = startAniso; managedTextures.add(m.roughnessMap); }
      if (m.emissiveMap) { m.emissiveMap.anisotropy = startAniso; managedTextures.add(m.emissiveMap); }
      m.needsUpdate = true;
      hydratedMats.set(srcMat, m);
      return m;
    };

    const instancedBuckets = new Map();
    for (const obj of layout.objects) {
      const proto = protos[obj.asset];
      if (!proto) continue;

      if (obj.bvhCollision) {
        const cont = new THREE.Group();
        cont.name = obj.id;
        cont.position.set(obj.position[0], obj.position[1], obj.position[2]);
        cont.rotation.y = obj.rotationY || 0;
        for (const part of proto.parts) {
          const mMat = getMat(part.material);
          const mesh = new THREE.Mesh(part.geometry, mMat);
          mesh.applyMatrix4(part.localMatrix);
          mesh.castShadow = Boolean(obj.castShadow) && !mMat.transparent;
          mesh.receiveShadow = !mMat.transparent;
          if (mMat.alphaTest > 0 && mMat.map) {
            mesh.customDepthMaterial = new THREE.MeshDepthMaterial({
              depthPacking: THREE.RGBADepthPacking,
              map: mMat.map,
              alphaTest: mMat.alphaTest,
            });
          }
          if (mMat.transparent) mesh.renderOrder = 2;
          mesh.matrixAutoUpdate = false;
          mesh.name = `${obj.id}_${part.name}`;
          cont.add(mesh);
          solidMeshes.push(mesh);

          cont.updateMatrixWorld(true);
          mesh.updateMatrixWorld(true);
          const wb = new THREE.Box3().setFromObject(mesh);
          bvhEntries.push({
            id: mesh.name,
            tag: obj.asset,
            bvh: bvhCache.get(part.geometry),
            invMatrix: mesh.matrixWorld.clone().invert().elements,
            worldBox: {
              x0: wb.min.x, x1: wb.max.x,
              y0: wb.min.y, y1: wb.max.y,
              z0: wb.min.z, z1: wb.max.z,
            },
          });
        }
        cont.matrixAutoUpdate = false;
        cont.updateMatrix();
        group.add(cont);
      } else {
        if (!instancedBuckets.has(obj.asset)) instancedBuckets.set(obj.asset, []);
        instancedBuckets.get(obj.asset).push(obj);
      }
    }

    for (const [asset, items] of instancedBuckets.entries()) {
      const proto = protos[asset];
      if (!proto || !items.length) continue;
      for (const part of proto.parts) {
        const mMat = getMat(part.material);
        const inst = new THREE.InstancedMesh(part.geometry, mMat, items.length);
        inst.name = `inst_${asset}_${part.name}`;
        inst.castShadow = items.some((it) => it.castShadow) && !mMat.transparent;
        inst.receiveShadow = !mMat.transparent;
        if (mMat.transparent) inst.renderOrder = 2;
        items.forEach((it, idx) => {
          dummy.position.set(it.position[0], it.position[1], it.position[2]);
          dummy.rotation.set(0, it.rotationY || 0, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          inst.setMatrixAt(idx, dummy.matrix.clone().multiply(part.localMatrix));
        });
        inst.instanceMatrix.needsUpdate = true;
        inst.matrixAutoUpdate = false;
        inst.updateMatrix();
        group.add(inst);
      }
    }

    // Ground Contact Shadows under heavy machinery, reactor, racks & cases
    const csCanvas = document.createElement("canvas");
    csCanvas.width = 96;
    csCanvas.height = 96;
    const cg = csCanvas.getContext("2d");
    const rad = cg.createRadialGradient(48, 48, 6, 48, 48, 46);
    rad.addColorStop(0.0, "rgba(2, 5, 8, 0.88)");
    rad.addColorStop(0.55, "rgba(3, 6, 10, 0.42)");
    rad.addColorStop(1.0, "rgba(3, 6, 10, 0.0)");
    cg.fillStyle = rad;
    cg.fillRect(0, 0, 96, 96);
    const csTex = trackTex(new THREE.CanvasTexture(csCanvas));
    const csGeo = new THREE.PlaneGeometry(1, 1);
    csGeo.rotateX(-Math.PI / 2);
    const csMat = new THREE.MeshBasicMaterial({
      map: csTex,
      transparent: true,
      opacity: 0.90,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const csItems = layout.objects.filter((o) => o.position[1] < 0.1 && o.asset !== "bio_blast_door" && o.asset !== "bio_stair");
    const csInst = new THREE.InstancedMesh(csGeo, csMat, Math.max(1, csItems.length));
    csInst.name = "biolab_contact_shadows";
    csItems.forEach((o, i) => {
      let sx = 1.6, sz = 1.6;
      if (o.asset === "bio_core") { sx = 6.2; sz = 6.2; }
      else if (o.asset === "bio_stasis_pod") { sx = 2.0; sz = 2.0; }
      else if (o.asset === "bio_server_rack") { sx = 1.6; sz = 1.6; }
      else if (o.asset === "bio_desk_crt") { sx = 2.3; sz = 1.5; }
      else if (o.asset === "bio_pelican_case") { sx = 1.8; sz = 1.4; }
      dummy.position.set(o.position[0], 0.015, o.position[2]);
      dummy.rotation.set(0, o.rotationY || 0, 0);
      dummy.scale.set(sx, 1, sz);
      dummy.updateMatrix();
      csInst.setMatrixAt(i, dummy.matrix);
    });
    csInst.instanceMatrix.needsUpdate = true;
    csInst.matrixAutoUpdate = false;
    csInst.updateMatrix();
    group.add(csInst);

    // 7. Multi-Source Industrial Lighting & Shader-Invariant Dynamic Shadows (60 FPS safe!)
    emit(0.90, "Cân chỉnh ánh sáng công nghiệp & đổ bóng đa nguồn...");
    const hemi = new THREE.HemisphereLight(0x3a627a, 0x0d141b, 0.42);
    hemi.layers.enableAll();
    group.add(hemi);

    const dirLight = new THREE.DirectionalLight(0xc2e0f4, 0.52);
    dirLight.position.set(-7, 22, 6);
    dirLight.castShadow = true;
    dirLight.shadow.bias = -0.0005;
    dirLight.shadow.normalBias = 0.022;
    dirLight.layers.enableAll();
    group.add(dirLight, dirLight.target);

    // 3 Targeted SpotLights casting directional multi-angle industrial shadows:
    //  1) Central overhead fluorescent onto CATWALK steel grate bridges + reactor frame
    //  2) BIO LAB 01 cyan interior doorway spill onto West Atrium desks/crates
    //  3) SERVER ROOM cool blue interior doorway spill onto East Atrium crates
    const spotCenter = new THREE.SpotLight(0xd4f0ff, 1.48, 25, 0.94, 0.84, 1.35);
    spotCenter.position.set(0, CEILING_Y - 0.18, 0);
    spotCenter.target.position.set(0, 0, 0);
    spotCenter.castShadow = true;
    spotCenter.shadow.bias = -0.0006;
    spotCenter.shadow.normalBias = 0.022;

    const spotWestLab = new THREE.SpotLight(0x28ecec, 4.1, 24, 0.68, 0.62, 1.35);
    spotWestLab.position.set(-14.6, 2.65, 0);
    spotWestLab.target.position.set(1.5, 0.2, 0);
    spotWestLab.castShadow = true;
    spotWestLab.shadow.bias = -0.0006;
    spotWestLab.shadow.normalBias = 0.02;

    const spotEastSrv = new THREE.SpotLight(0x64b2ff, 3.4, 24, 0.68, 0.62, 1.35);
    spotEastSrv.position.set(14.6, 2.65, 0);
    spotEastSrv.target.position.set(-1.5, 0.2, 0);
    spotEastSrv.castShadow = true;
    spotEastSrv.shadow.bias = -0.0006;
    spotEastSrv.shadow.normalBias = 0.02;

    const shadowSpots = [
      { light: spotCenter, basePos: [0, CEILING_Y - 0.18, 0], target: [0, 0, 0], near: 0.8, far: 18, baseSize: 512 },
      { light: spotWestLab, basePos: [-14.6, 2.65, 0], target: [1.5, 0.2, 0], near: 1.0, far: 21, baseSize: 512 },
      { light: spotEastSrv, basePos: [14.6, 2.65, 0], target: [-1.5, 0.2, 0], near: 1.0, far: 21, baseSize: 512 },
    ];
    for (const s of shadowSpots) {
      s.light.layers.enableAll();
      group.add(s.light, s.light.target);
    }

    // Zero-shadow accent PointLights for Reactor core glow & North/South wing visibility
    const ptCoreCyan = new THREE.PointLight(0x28f2e4, 2.0, 15, 1.7);
    ptCoreCyan.position.set(0, 2.6, 0);
    const ptCoreAmber = new THREE.PointLight(0xff842e, 1.8, 9, 1.8);
    ptCoreAmber.position.set(0, 1.15, 0);
    const ptSpawnN = new THREE.PointLight(0xcbe8ff, 1.25, 22, 1.6);
    ptSpawnN.position.set(0, 6.2, -24.5);
    const ptSpawnS = new THREE.PointLight(0xcbe8ff, 1.25, 22, 1.6);
    ptSpawnS.position.set(0, 6.2, 24.5);
    group.add(ptCoreCyan, ptCoreAmber, ptSpawnN, ptSpawnS);

    let currentDirSize = -1;
    let currentSpotSize = -1;

    const resizeLightShadow = (light, nextSize) => {
      if (light.shadow.mapSize.x === nextSize) return;
      light.shadow.mapSize.set(nextSize, nextSize);
      if (light.shadow.map) {
        light.shadow.map.dispose();
        light.shadow.map = null;
      }
    };

    const applyShadowFrustums = (useActive) => {
      if (useActive) {
        const ext = 22;
        dirLight.target.position.set(0, 0, 0);
        dirLight.target.updateMatrixWorld();
        dirLight.position.set(-7, 22, 6);
        Object.assign(dirLight.shadow.camera, { left: -ext, right: ext, top: ext, bottom: -ext, near: 4, far: 48 });
        dirLight.shadow.camera.updateProjectionMatrix();

        for (const sp of shadowSpots) {
          sp.light.position.set(sp.basePos[0], sp.basePos[1], sp.basePos[2]);
          sp.light.target.position.set(sp.target[0], sp.target[1], sp.target[2]);
          sp.light.target.updateMatrixWorld();
          sp.light.shadow.camera.near = sp.near;
          sp.light.shadow.camera.far = sp.far;
          sp.light.shadow.camera.updateProjectionMatrix();
        }
      } else {
        // Park tiny 16x16 shadow frustums cleanly above geometry -> ~0ms GPU shadow cost on Low!
        dirLight.target.position.set(0, 500, 0);
        dirLight.target.updateMatrixWorld();
        dirLight.position.set(-7, 522, 6);
        Object.assign(dirLight.shadow.camera, { left: -0.05, right: 0.05, top: 0.05, bottom: -0.05, near: 0.1, far: 1.0 });
        dirLight.shadow.camera.updateProjectionMatrix();

        for (const sp of shadowSpots) {
          sp.light.position.set(sp.basePos[0], 500 + sp.basePos[1], sp.basePos[2]);
          sp.light.target.position.set(sp.target[0], 500 + sp.target[1], sp.target[2]);
          sp.light.target.updateMatrixWorld();
          sp.light.shadow.camera.near = 0.1;
          sp.light.shadow.camera.far = 0.4;
          sp.light.shadow.camera.updateProjectionMatrix();
        }
      }
    };

    const applyQualityPreset = (preset = QUALITY_PRESETS.high) => {
      const shEnabled = Boolean(preset.shadowsEnabled);
      // Keep castShadow = true strictly invariant across Low/Med/High so shaders NEVER recompile!
      dirLight.castShadow = true;
      const nextDirSize = shEnabled ? (preset.id === "high" ? 1024 : 512) : 16;
      const nextSpotSize = shEnabled ? (preset.id === "high" ? 512 : 256) : 16;

      if (nextDirSize !== currentDirSize) {
        currentDirSize = nextDirSize;
        resizeLightShadow(dirLight, nextDirSize);
      }
      if (nextSpotSize !== currentSpotSize) {
        currentSpotSize = nextSpotSize;
        for (const sp of shadowSpots) resizeLightShadow(sp.light, nextSpotSize);
      }

      applyShadowFrustums(shEnabled);
      shaftInst.visible = preset.id !== "low";
      const nextAniso = Math.min(hwMaxAniso, preset.maxAnisotropy || 4);
      updateTexturesAnisotropyInPlace(renderer, managedTextures, nextAniso);
    };

    const setWarmupPassActive = (active, preset = QUALITY_PRESETS.high) => {
      if (active) {
        // Place real frustums on arena during warmup render so shadow depth shaders compile BEFORE gameplay!
        applyShadowFrustums(true);
        shaftInst.visible = true;
      } else {
        applyQualityPreset(preset);
      }
    };

    const updateAtmosphere = (tSec) => {
      // Gentle living pulse on central cyan reactor & warm amber core (zero allocations)
      const pulse = Math.sin(tSec * 2.1);
      ptCoreCyan.intensity = 1.95 + pulse * 0.22;
      ptCoreAmber.intensity = 1.72 - pulse * 0.16;
      return false;
    };

    applyQualityPreset(initialPreset);

    const collision = createMapCollision({
      bounds: colliders.bounds,
      boxes: colliders.boxes,
      obbs: colliders.obbs,
      walkableSlabs: colliders.walkableSlabs,
      ladders: colliders.ladders,
      bvhEntries,
    });

    scene.add(group);
    if (!deferActivate) {
      scene.background = new THREE.Color(LAB_FOG_HEX);
      scene.fog = new THREE.FogExp2(LAB_FOG_HEX, 0.0175);
    }

    emit(1.0, "Hoàn tất dựng bản đồ Phòng Thí Nghiệm (Bio Lab 01)");

    return {
      mapId: "biolab",
      group,
      groundMesh,
      solidMeshes,
      layout,
      colliders,
      collision,
      envMap: envCache,
      extraTextures: Array.from(managedTextures),
      fogColor: LAB_FOG_HEX,
      fogDensity: 0.0175,
      applyQualityPreset,
      setWarmupPassActive,
      updateAtmosphere,
      samplePuddle: sampleBiolabPuddle,
      sampleDirt: () => 0,
      shadowLightCount: 4,
      isRainy: false,
    };
  }

  return {
    buildBiolabScene,
  };
}
