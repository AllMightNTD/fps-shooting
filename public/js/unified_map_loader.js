import { createMapAssetCache } from "./map_cache.js";
import { MAPS_MANIFEST } from "./maps_manifest.js";
import { createMapCollision, hydrateBakedTriangleBVH } from "./map_collision.js";
import { QUALITY_PRESETS } from "./graphics_quality.js";
import { normalizeMapId, yieldToUI, collectSceneTextures } from "./loading_manager.js";
import { hydrateMapRuntimeHooks } from "./map_runtime_hooks.js";

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

export function parseGlbRaw(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 20) {
    throw new Error("Invalid GLB buffer");
  }
  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  const totalLen = view.getUint32(8, true);
  if (magic !== GLB_MAGIC || version !== 2 || totalLen > buffer.byteLength) {
    throw new Error("Corrupted GLB header");
  }

  let json = null;
  let binBytes = new Uint8Array(0);
  let offset = 12;
  while (offset + 8 <= totalLen) {
    const chunkLen = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    if (dataStart + chunkLen > totalLen) {
      throw new Error("Truncated GLB chunk");
    }
    if (chunkType === CHUNK_JSON) {
      const text = new TextDecoder("utf-8").decode(new Uint8Array(buffer, dataStart, chunkLen));
      json = JSON.parse(text);
    } else if (chunkType === CHUNK_BIN) {
      binBytes = new Uint8Array(buffer, dataStart, chunkLen);
    }
    offset = dataStart + chunkLen;
  }
  if (!json) {
    throw new Error("GLB missing JSON chunk");
  }
  return { json, binBytes };
}

export function sliceBufferViewTypedArray(binBytes, bufferView, TypedArrayCtor) {
  if (!bufferView || typeof bufferView.byteLength !== "number") {
    throw new Error("Invalid GLTF bufferView");
  }
  const bvOffset = bufferView.byteOffset || 0;
  const bvLen = bufferView.byteLength;
  const elemCount = Math.floor(bvLen / TypedArrayCtor.BYTES_PER_ELEMENT);
  const absOffset = binBytes.byteOffset + bvOffset;
  if (absOffset % TypedArrayCtor.BYTES_PER_ELEMENT === 0) {
    return new TypedArrayCtor(binBytes.buffer, absOffset, elemCount);
  }
  const aligned = binBytes.slice(bvOffset, bvOffset + bvLen);
  return new TypedArrayCtor(aligned.buffer, aligned.byteOffset, elemCount);
}

const LINEAR_WRAP_TEX = new Set([
  "military_terrain_detail",
  "military_terrain_mottle",
  "military_cloud_noise",
  "military_cloud_cirrus",
  "harbor_asphalt_detail",
]);

const WORLD_MASK_TEX = new Set([
  "uWorldMask",
  "uWorldMaskTire",
  "uBioMask",
  "desertMask",
  "desertMaskStrata",
]);

const SPRITE_CLAMP_TEX = new Set([
  "military_sun_flare",
  "desert_dust_sprite",
  "harbor_lamp_halo",
  "harbor_mist",
  "biolab_shaft_grad",
  "biolab_cool_glow",
  "biolab_amber_glow",
  "biolab_red_glow",
  "biolab_steam_plume",
]);

function configureExtractedTexture(THREE, key, tex, isLinear) {
  if (!tex) return;
  if (WORLD_MASK_TEX.has(key)) {
    if (THREE.LinearEncoding !== undefined) tex.encoding = THREE.LinearEncoding;
    if (THREE.ClampToEdgeWrapping !== undefined) tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    if (THREE.LinearFilter !== undefined) {
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearFilter;
    }
    tex.generateMipmaps = false;
  } else if (isLinear || LINEAR_WRAP_TEX.has(key)) {
    if (THREE.LinearEncoding !== undefined) tex.encoding = THREE.LinearEncoding;
    if (THREE.RepeatWrapping !== undefined) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  } else if (SPRITE_CLAMP_TEX.has(key)) {
    if (THREE.ClampToEdgeWrapping !== undefined) tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  } else if (THREE.RepeatWrapping !== undefined) {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  }
  tex.needsUpdate = true;
}

function extractTexturesFromCarrierRoot(THREE, texRoot) {
  const texturesMap = {};
  if (!texRoot) return texturesMap;
  texRoot.traverse((child) => {
    if (!child.name || !child.name.startsWith("tex_") || !child.material) return;
    const key = child.name.slice(4);
    const mat = child.material;
    if (mat.map) {
      configureExtractedTexture(THREE, key, mat.map, false);
      texturesMap[key] = mat.map;
    }
    if (mat.normalMap) {
      configureExtractedTexture(THREE, `${key}_normal`, mat.normalMap, true);
      texturesMap[`${key}_normal`] = mat.normalMap;
    }
    const mr = mat.roughnessMap || mat.metalnessMap;
    if (mr) {
      configureExtractedTexture(THREE, `${key}_mr`, mr, true);
      texturesMap[`${key}_mr`] = mr;
    }
  });
  return texturesMap;
}

function applyStylesAndExtras(THREE, obj, extras, batchStyles) {
  const name = obj.name || "";
  if (extras) {
    if (extras.castShadow !== undefined) obj.castShadow = Boolean(extras.castShadow);
    if (extras.receiveShadow !== undefined) obj.receiveShadow = Boolean(extras.receiveShadow);
    if (extras.renderOrder !== undefined) obj.renderOrder = extras.renderOrder;
    if (extras.windFlag) obj.userData.windFlag = true;
    if (extras.isDesertTerrain) obj.userData.isDesertTerrain = true;
    if (extras.wallWeathering) obj.userData.wallWeathering = true;
  }

  const mats = obj.material ? (Array.isArray(obj.material) ? obj.material : [obj.material]) : [];
  const depthWriteFalseSet = new Set(batchStyles?.depthWriteFalse || []);
  const polyOffsetSet = new Set(batchStyles?.polygonOffset || []);

  for (const mat of mats) {
    if (!mat) continue;
    if (extras?.depthWrite === false || depthWriteFalseSet.has(name)) {
      mat.depthWrite = false;
    }
    if (extras?.blending === "additive" && THREE.AdditiveBlending !== undefined) {
      mat.blending = THREE.AdditiveBlending;
    }
    if (polyOffsetSet.has(name)) {
      mat.polygonOffset = true;
      mat.polygonOffsetFactor = -2;
      mat.polygonOffsetUnits = -2;
    }
    if (obj.castShadow && mat.alphaTest > 0 && !obj.customDepthMaterial && THREE.MeshDepthMaterial) {
      obj.customDepthMaterial = new THREE.MeshDepthMaterial({
        depthPacking: THREE.RGBADepthPacking,
        map: mat.map || null,
        alphaTest: mat.alphaTest,
      });
    }
  }
}

export function createUnifiedMapLoader({ renderer, THREE, mapCache = null, manifest = MAPS_MANIFEST, fetchFn = null } = {}) {
  const _fetch = fetchFn || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const cache = mapCache || createMapAssetCache({ fetchFn: _fetch });

  async function loadMapScene({
    mapId: rawMapId,
    scene,
    initialPreset = QUALITY_PRESETS.high,
    onProgress,
    yieldFn = yieldToUI,
    deferActivate = false,
  }) {
    const mapId = normalizeMapId(rawMapId);
    const entry = manifest?.maps?.[mapId];
    if (!entry) {
      throw new Error(`Unknown mapId in manifest: ${mapId}`);
    }
    const emit = (pct, msg) => {
      if (typeof onProgress === "function") onProgress({ pct, msg });
    };

    emit(0.05, `Đang tải dữ liệu bản đồ ${mapId}...`);
    const [glbRes, collidersRes] = await Promise.all([
      cache.loadMapGlbCached(mapId, entry),
      _fetch(entry.colliders).then(async (res) => {
        if (!res.ok) throw new Error(`Failed to fetch colliders (${res.status}) for ${mapId}`);
        return res.json();
      }),
    ]);

    emit(0.35, `Đang giải mã hình học ${mapId}...`);
    if (yieldFn) await yieldFn();

    const { json, binBytes } = parseGlbRaw(glbRes.buffer);
    const meta = json.scenes?.[0]?.extras?.fpsMapMeta || {};
    const gltfExtrasByName = new Map();
    for (const nodeDef of json.nodes || []) {
      if (nodeDef.name && nodeDef.extras) {
        gltfExtrasByName.set(nodeDef.name, nodeDef.extras);
      }
    }

    const gltfLoader = new THREE.GLTFLoader();
    const gltf = await new Promise((resolve, reject) => {
      gltfLoader.parse(glbRes.buffer, "", resolve, reject);
    });

    const gltfRoot = gltf.scene;
    const staticRoot = gltfRoot.getObjectByName("StaticRoot");
    const protoRoot = gltfRoot.getObjectByName("PrototypesRoot");
    const texRoot = gltfRoot.getObjectByName("TexturesRoot");

    const texturesMap = extractTexturesFromCarrierRoot(THREE, texRoot);
    const protoByName = new Map();
    const registerProtos = (root) => {
      if (!root) return;
      root.traverse((o) => {
        if (o.isMesh && o.name && !protoByName.has(o.name)) {
          protoByName.set(o.name, o);
        }
      });
    };
    registerProtos(protoRoot);
    registerProtos(staticRoot);

    const group = new THREE.Group();
    group.name = `${mapId}_map_root`;

    const staticMap = {};
    if (staticRoot) {
      for (const child of [...staticRoot.children]) {
        staticRoot.remove(child);
        group.add(child);
        child.traverse((o) => {
          if (o.name) staticMap[o.name] = o;
        });
      }
    }

    emit(0.58, `Đang khởi tạo thực thể bản đồ ${mapId}...`);
    if (yieldFn) await yieldFn();

    const instancedMap = {};
    const instGroups = Array.isArray(meta.instancedGroups)
      ? meta.instancedGroups
      : Object.entries(meta.instancedGroups || {}).map(([name, grp]) => ({ name, ...grp }));
    for (const grp of instGroups) {
      const protoMesh = protoByName.get(grp.protoNodeName || grp.nodeName || grp.name);
      if (!protoMesh || !grp.count) continue;
      const mats = sliceBufferViewTypedArray(binBytes, json.bufferViews[grp.matricesBv], Float32Array);
      const inst = new THREE.InstancedMesh(protoMesh.geometry, protoMesh.material, grp.count);
      inst.name = grp.name;
      if (grp.castShadow !== undefined) inst.castShadow = Boolean(grp.castShadow);
      if (grp.receiveShadow !== undefined) inst.receiveShadow = Boolean(grp.receiveShadow);
      if (grp.frustumCulled !== undefined) inst.frustumCulled = Boolean(grp.frustumCulled);
      if (grp.renderOrder !== undefined) inst.renderOrder = grp.renderOrder;
      if (grp.qualityRole) inst.userData.qualityRole = grp.qualityRole;
      inst.instanceMatrix.array.set(mats.subarray(0, grp.count * 16));
      inst.instanceMatrix.needsUpdate = true;

      if (grp.colorsBv !== null && grp.colorsBv !== undefined) {
        const cols = sliceBufferViewTypedArray(binBytes, json.bufferViews[grp.colorsBv], Float32Array);
        const colSlice = new Float32Array(cols.subarray(0, grp.count * 3));
        if (inst.instanceColor && inst.instanceColor.array) {
          inst.instanceColor.array.set(colSlice);
          inst.instanceColor.needsUpdate = true;
        } else {
          inst.instanceColor = new THREE.BufferAttribute(colSlice, 3);
          inst.instanceColor.needsUpdate = true;
        }
      }
      inst.matrixAutoUpdate = false;
      inst.updateMatrix();
      group.add(inst);
      instancedMap[inst.name] = inst;
    }

    // Apply extras, batchStyles, customDepthMaterial & freeze static matrices
    const batchStyles = meta.batchStyles || {};
    group.traverse((obj) => {
      if (obj === group) return;
      const mergedExtras = {
        ...(gltfExtrasByName.get(obj.name) || {}),
        ...(obj.userData || {}),
      };
      applyStylesAndExtras(THREE, obj, mergedExtras, batchStyles);
      if (!obj.name || !obj.name.startsWith("biolab_steam_")) {
        obj.matrixAutoUpdate = false;
        obj.updateMatrix();
      }
    });

    // Hydrate pre-baked BVHs
    emit(0.72, `Đang nạp va chạm BVH ${mapId}...`);
    const bakedBvhMap = new Map();
    for (const [protoKey, bp] of Object.entries(meta.bvhPrototypes || {})) {
      const protoMesh = protoByName.get(bp.nodeName || protoKey);
      const posAttr = protoMesh?.geometry?.attributes?.position;
      if (!posAttr) continue;
      const triOrder = sliceBufferViewTypedArray(binBytes, json.bufferViews[bp.triOrderBv], Uint32Array);
      const nodeBounds = sliceBufferViewTypedArray(binBytes, json.bufferViews[bp.nodeBoundsBv], Float32Array);
      const nodeMeta = sliceBufferViewTypedArray(binBytes, json.bufferViews[bp.nodeMetaBv], Int32Array);
      const bvh = hydrateBakedTriangleBVH(
        posAttr.array,
        protoMesh.geometry.index ? protoMesh.geometry.index.array : null,
        triOrder,
        nodeBounds,
        nodeMeta,
      );
      if (bvh) bakedBvhMap.set(protoKey, bvh);
    }

    const bvhEntries = [];
    for (const inst of meta.bvhInstances || []) {
      const bvh = bakedBvhMap.get(inst.protoName);
      if (bvh) {
        bvhEntries.push({
          id: inst.id,
          tag: inst.tag || inst.protoName,
          protoName: inst.protoName,
          bvh,
          invMatrix: inst.invMatrix,
          worldBox: inst.worldBox,
        });
      }
    }

    const collision = createMapCollision({
      bounds: collidersRes.bounds || meta.bounds,
      boxes: collidersRes.boxes,
      obbs: collidersRes.obbs,
      walkableSlabs: collidersRes.walkableSlabs,
      ladders: collidersRes.ladders,
      heightfield: collidersRes.heightfield,
      spawns: collidersRes.spawns || meta.spawns,
      bvhEntries,
    });

    // Cleanly detach & dispose carrier/unused prototype nodes
    const usedGeos = new Set();
    const usedMats = new Set();
    group.traverse((o) => {
      if (o.geometry) usedGeos.add(o.geometry);
      if (o.material) {
        const ms = Array.isArray(o.material) ? o.material : [o.material];
        ms.forEach((m) => usedMats.add(m));
      }
    });
    if (texRoot) {
      texRoot.traverse((o) => {
        if (o.geometry && !usedGeos.has(o.geometry)) o.geometry.dispose?.();
        if (o.material && !usedMats.has(o.material)) o.material.dispose?.();
      });
      gltfRoot.remove(texRoot);
    }
    if (protoRoot) {
      protoRoot.traverse((o) => {
        if (o.geometry && !usedGeos.has(o.geometry)) o.geometry.dispose?.();
        if (o.material && !usedMats.has(o.material)) o.material.dispose?.();
      });
      gltfRoot.remove(protoRoot);
    }

    const managedTextures = new Set(collectSceneTextures(group));
    for (const tex of Object.values(texturesMap)) {
      if (tex) managedTextures.add(tex);
    }

    emit(0.86, `Đang kích hoạt hiệu ứng & ánh sáng ${mapId}...`);
    const hooks = await hydrateMapRuntimeHooks({
      mapId,
      THREE,
      renderer,
      group,
      rootScene: scene,
      meta,
      texturesMap,
      instancedMap,
      staticMap,
      managedTextures,
      initialPreset,
      yieldFn,
    });

    if (scene) {
      scene.add(group);
      if (!deferActivate) {
        scene.background = new THREE.Color(hooks.fogColor);
        scene.fog = new THREE.FogExp2(hooks.fogColor, hooks.fogDensity);
      }
    }

    emit(1.0, `Hoàn tất nạp bản đồ ${mapId}`);
    return {
      mapId,
      group,
      collision,
      colliders: collidersRes,
      spawns: collidersRes.spawns || meta.spawns || { A: [], B: [] },
      meta,
      extraTextures: Array.from(managedTextures),
      source: glbRes.source,
      ...hooks,
    };
  }

  return { loadMapScene };
}
