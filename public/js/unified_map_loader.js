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
  const linearSpace = THREE.NoColorSpace !== undefined ? THREE.NoColorSpace : THREE.LinearSRGBColorSpace;
  if (WORLD_MASK_TEX.has(key)) {
    if (linearSpace !== undefined) tex.colorSpace = linearSpace;
    if (THREE.LinearEncoding !== undefined) tex.encoding = THREE.LinearEncoding;
    if (THREE.ClampToEdgeWrapping !== undefined) tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    if (THREE.LinearFilter !== undefined) {
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearFilter;
    }
    tex.generateMipmaps = false;
  } else if (isLinear || LINEAR_WRAP_TEX.has(key)) {
    if (linearSpace !== undefined) tex.colorSpace = linearSpace;
    if (THREE.LinearEncoding !== undefined) tex.encoding = THREE.LinearEncoding;
    if (THREE.RepeatWrapping !== undefined) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  } else if (SPRITE_CLAMP_TEX.has(key)) {
    if (THREE.SRGBColorSpace !== undefined) tex.colorSpace = THREE.SRGBColorSpace;
    if (THREE.ClampToEdgeWrapping !== undefined) tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  } else {
    if (THREE.SRGBColorSpace !== undefined) tex.colorSpace = THREE.SRGBColorSpace;
    if (THREE.RepeatWrapping !== undefined) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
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

function hydrateSinglePbrMaterial(THREE, srcMat, hydratedMats, replacedSourceMats) {
  if (!srcMat) return srcMat;
  if (hydratedMats.has(srcMat)) return hydratedMats.get(srcMat);

  const phys = srcMat.userData?.pbrPhysical;
  if (!phys) {
    hydratedMats.set(srcMat, srcMat);
    return srcMat;
  }

  if (phys.unlit) {
    const hasEmissive = srcMat.emissive && typeof srcMat.emissive.getHex === "function" && srcMat.emissive.getHex() !== 0;
    const col = hasEmissive ? srcMat.emissive : srcMat.color;
    const basic = new THREE.MeshBasicMaterial({
      name: srcMat.name || "",
      color: col?.clone ? col.clone() : (col ?? 0xffffff),
      map: srcMat.map || null,
      transparent: Boolean(srcMat.transparent),
      opacity: srcMat.opacity ?? 1,
      alphaTest: srcMat.alphaTest ?? 0,
      side: srcMat.side ?? THREE.FrontSide,
      depthWrite: srcMat.depthWrite ?? true,
      blending: srcMat.blending ?? THREE.NormalBlending,
      polygonOffset: Boolean(srcMat.polygonOffset),
      polygonOffsetFactor: srcMat.polygonOffsetFactor ?? 0,
      polygonOffsetUnits: srcMat.polygonOffsetUnits ?? 0,
      vertexColors: Boolean(srcMat.vertexColors),
      fog: srcMat.fog !== undefined ? srcMat.fog : true,
      toneMapped: srcMat.toneMapped !== undefined ? srcMat.toneMapped : true,
    });
    basic.userData = { ...(srcMat.userData || {}) };
    hydratedMats.set(srcMat, basic);
    replacedSourceMats.add(srcMat);
    return basic;
  }

  const needsPhysical =
    (phys.clearcoat > 0 || phys.transmission > 0 || phys.sheenColor !== undefined) &&
    typeof THREE.MeshPhysicalMaterial === "function" &&
    !(srcMat instanceof THREE.MeshPhysicalMaterial);
  if (needsPhysical) {
    const physMat = new THREE.MeshPhysicalMaterial({
      name: srcMat.name || "",
      color: srcMat.color?.clone ? srcMat.color.clone() : (srcMat.color ?? 0xffffff),
      map: srcMat.map || null,
      aoMap: srcMat.aoMap || null,
      aoMapIntensity: srcMat.aoMapIntensity ?? 1,
      metalness: srcMat.metalness ?? 0,
      roughness: srcMat.roughness ?? 1,
      roughnessMap: srcMat.roughnessMap || null,
      metalnessMap: srcMat.metalnessMap || null,
      normalMap: srcMat.normalMap || null,
      normalScale: srcMat.normalScale?.clone ? srcMat.normalScale.clone() : srcMat.normalScale,
      emissive: srcMat.emissive?.clone ? srcMat.emissive.clone() : srcMat.emissive,
      emissiveMap: srcMat.emissiveMap || null,
      emissiveIntensity: typeof phys.emissiveIntensity === "number" ? phys.emissiveIntensity : (srcMat.emissiveIntensity ?? 1),
      envMap: srcMat.envMap || null,
      envMapIntensity: srcMat.envMapIntensity ?? 1,
      transparent: Boolean(srcMat.transparent),
      opacity: srcMat.opacity ?? 1,
      alphaTest: srcMat.alphaTest ?? 0,
      side: srcMat.side ?? THREE.FrontSide,
      depthWrite: srcMat.depthWrite ?? true,
      blending: srcMat.blending ?? THREE.NormalBlending,
      polygonOffset: Boolean(srcMat.polygonOffset),
      polygonOffsetFactor: srcMat.polygonOffsetFactor ?? 0,
      polygonOffsetUnits: srcMat.polygonOffsetUnits ?? 0,
      vertexColors: Boolean(srcMat.vertexColors),
      fog: srcMat.fog !== undefined ? srcMat.fog : true,
      toneMapped: srcMat.toneMapped !== undefined ? srcMat.toneMapped : true,
      clearcoat: phys.clearcoat ?? 0,
      clearcoatRoughness: phys.clearcoatRoughness ?? 0,
      transmission: phys.transmission ?? 0,
      ior: phys.ior ?? 1.5,
    });
    if (phys.sheenColor !== undefined && THREE.Color) {
      if ("sheenColor" in physMat) {
        physMat.sheen = typeof phys.sheen === "number" ? phys.sheen : 0.65;
        physMat.sheenColor = new THREE.Color(phys.sheenColor);
      } else {
        physMat.sheen = new THREE.Color(phys.sheenColor);
      }
    }
    physMat.userData = { ...(srcMat.userData || {}) };
    hydratedMats.set(srcMat, physMat);
    replacedSourceMats.add(srcMat);
    return physMat;
  }

  if (typeof phys.emissiveIntensity === "number") srcMat.emissiveIntensity = phys.emissiveIntensity;
  if (typeof phys.clearcoat === "number") srcMat.clearcoat = phys.clearcoat;
  if (typeof phys.clearcoatRoughness === "number") srcMat.clearcoatRoughness = phys.clearcoatRoughness;
  if (typeof phys.transmission === "number") srcMat.transmission = phys.transmission;
  if (typeof phys.ior === "number") srcMat.ior = phys.ior;
  if (phys.sheenColor !== undefined && THREE.Color) {
    if ("sheenColor" in srcMat) {
      srcMat.sheen = typeof phys.sheen === "number" ? phys.sheen : 0.65;
      srcMat.sheenColor = new THREE.Color(phys.sheenColor);
    } else {
      srcMat.sheen = new THREE.Color(phys.sheenColor);
    }
  }
  srcMat.needsUpdate = true;
  hydratedMats.set(srcMat, srcMat);
  return srcMat;
}

function hydrateRootPbrMaterials(THREE, root, hydratedMats, replacedSourceMats) {
  if (!root) return;
  root.traverse((o) => {
    if (!o.material) return;
    if (Array.isArray(o.material)) {
      o.material = o.material.map((m) => hydrateSinglePbrMaterial(THREE, m, hydratedMats, replacedSourceMats));
    } else {
      o.material = hydrateSinglePbrMaterial(THREE, o.material, hydratedMats, replacedSourceMats);
    }
  });
}

function applyStylesAndExtras(THREE, obj, extras, styleSets) {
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
  const hasPolyOffsetExtra = extras?.polygonOffset !== undefined && extras.polygonOffset !== false;

  for (const mat of mats) {
    if (!mat) continue;
    let dirty = false;
    if (extras?.depthWrite === false || styleSets.depthWriteFalse.has(name)) {
      mat.depthWrite = false;
      dirty = true;
    }
    if ((extras?.blending === "additive" || styleSets.additive.has(name)) && THREE.AdditiveBlending !== undefined) {
      mat.blending = THREE.AdditiveBlending;
      dirty = true;
    }
    if (hasPolyOffsetExtra || styleSets.polygonOffset.has(name)) {
      const factor = typeof extras?.polygonOffset === "number" ? extras.polygonOffset : -2;
      mat.polygonOffset = true;
      mat.polygonOffsetFactor = factor;
      mat.polygonOffsetUnits = typeof extras?.polygonOffsetUnits === "number" ? extras.polygonOffsetUnits : factor;
      dirty = true;
    }
    if (dirty) mat.needsUpdate = true;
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
    deferEnvMap = false,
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
    if (yieldFn) await yieldFn();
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
    if (yieldFn) await yieldFn();

    const gltfRoot = gltf.scene;
    const staticRoot = gltfRoot.getObjectByName("StaticRoot");
    const protoRoot = gltfRoot.getObjectByName("PrototypesRoot");
    const texRoot = gltfRoot.getObjectByName("TexturesRoot");

    const texturesMap = extractTexturesFromCarrierRoot(THREE, texRoot);
    const hydratedMats = new Map();
    const replacedSourceMats = new Set();
    hydrateRootPbrMaterials(THREE, staticRoot, hydratedMats, replacedSourceMats);
    hydrateRootPbrMaterials(THREE, protoRoot, hydratedMats, replacedSourceMats);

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
    let instBuilt = 0;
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
      const protoExtras = {
        ...(gltfExtrasByName.get(protoMesh.name) || {}),
        ...(protoMesh.userData || {}),
      };
      if (Object.keys(protoExtras).length > 0) {
        inst.userData = { ...protoExtras, ...inst.userData };
      }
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
      instBuilt++;
      if (yieldFn && instBuilt % 4 === 0) await yieldFn();
    }

    // Apply extras, batchStyles, customDepthMaterial & freeze static matrices
    const batchStyles = meta.batchStyles || {};
    const styleSets = {
      additive: new Set(batchStyles.additive || []),
      depthWriteFalse: new Set(batchStyles.depthWriteFalse || []),
      polygonOffset: new Set(batchStyles.polygonOffset || []),
    };
    group.traverse((obj) => {
      if (obj === group) return;
      const nodeExtras = gltfExtrasByName.get(obj.name);
      if (nodeExtras) {
        obj.userData = { ...nodeExtras, ...(obj.userData || {}) };
      }
      applyStylesAndExtras(THREE, obj, obj.userData, styleSets);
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
      if (yieldFn) await yieldFn();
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

    const rawBounds = collidersRes.bounds || meta.bounds;
    // Clamp Harbor bounds to ±48 so client matches RoomManager.js and stays inside [-50, 50] perimeter walls (no corner gaps)
    const bounds =
      mapId === "harbor" && rawBounds
        ? {
            ...rawBounds,
            minX: Math.max(-48, rawBounds.minX ?? -48),
            maxX: Math.min(48, rawBounds.maxX ?? 48),
            minZ: Math.max(-48, rawBounds.minZ ?? -48),
            maxZ: Math.min(48, rawBounds.maxZ ?? 48),
          }
        : rawBounds;

    const collision = createMapCollision({
      bounds,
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
    const disposeUnusedRoot = (root) => {
      if (!root) return;
      root.traverse((o) => {
        if (o.geometry && !usedGeos.has(o.geometry)) o.geometry.dispose?.();
        if (o.material) {
          const ms = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of ms) {
            if (m && !usedMats.has(m)) m.dispose?.();
          }
        }
      });
      gltfRoot.remove(root);
    };
    disposeUnusedRoot(texRoot);
    disposeUnusedRoot(protoRoot);
    for (const oldMat of replacedSourceMats) {
      if (!usedMats.has(oldMat)) oldMat.dispose?.();
    }

    const managedTextures = new Set(collectSceneTextures(group));
    for (const tex of Object.values(texturesMap)) {
      if (tex) managedTextures.add(tex);
    }

    if (yieldFn) await yieldFn();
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
      deferEnvMap,
    });

    if (scene) {
      if (deferActivate) group.visible = false;
      scene.add(group);
      if (!deferActivate) {
        scene.background = new THREE.Color(hooks.fogColor);
        scene.fog = new THREE.FogExp2(hooks.fogColor, hooks.fogDensity);
      }
    }

    emit(1.0, `Hoàn tất nạp bản đồ ${mapId}`);
    return Object.defineProperties(
      {
        mapId,
        group,
        collision,
        colliders: collidersRes,
        spawns: collidersRes.spawns || meta.spawns || { A: [], B: [] },
        meta,
        extraTextures: Array.from(managedTextures),
        source: glbRes.source,
      },
      Object.getOwnPropertyDescriptors(hooks),
    );
  }

  return { loadMapScene };
}
