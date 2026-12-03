import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { registerHooks } from "node:module";

const PUBLIC_JS_DIR = path.resolve("public/js");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("/js/")) {
      const target = pathToFileURL(path.join(PUBLIC_JS_DIR, specifier.slice(4))).href;
      return { shortCircuit: true, url: target };
    }
    return nextResolve(specifier, context);
  },
});

const { createAssetLoader } = await import("../../public/js/asset_loader.js");
import { TEAM_META } from "../weapons.js";

function makeMockThree(textureLoaderFactory) {
  class Vector2 {
    constructor(x = 0, y = 0) {
      this.x = x;
      this.y = y;
    }
    clone() {
      return new Vector2(this.x, this.y);
    }
    set(x, y) {
      this.x = x;
      this.y = y;
      return this;
    }
  }

  class Vector3 {
    constructor(x = 0, y = 0, z = 0) {
      this.x = x;
      this.y = y;
      this.z = z;
    }
    set(x, y, z) {
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    }
    copy(v) {
      this.x = v.x;
      this.y = v.y;
      this.z = v.z;
      return this;
    }
    clone() {
      return new Vector3(this.x, this.y, this.z);
    }
    add(v) {
      this.x += v.x;
      this.y += v.y;
      this.z += v.z;
      return this;
    }
    sub(v) {
      this.x -= v.x;
      this.y -= v.y;
      this.z -= v.z;
      return this;
    }
    subVectors(a, b) {
      this.x = a.x - b.x;
      this.y = a.y - b.y;
      this.z = a.z - b.z;
      return this;
    }
    addScaledVector(v, s) {
      this.x += v.x * s;
      this.y += v.y * s;
      this.z += v.z * s;
      return this;
    }
    length() {
      return Math.hypot(this.x, this.y, this.z);
    }
    normalize() {
      const l = this.length() || 1;
      this.x /= l;
      this.y /= l;
      this.z /= l;
      return this;
    }
    dot(v) {
      return this.x * v.x + this.y * v.y + this.z * v.z;
    }
    crossVectors(a, b) {
      const ax = a.x;
      const ay = a.y;
      const az = a.z;
      const bx = b.x;
      const by = b.y;
      const bz = b.z;
      this.x = ay * bz - az * by;
      this.y = az * bx - ax * bz;
      this.z = ax * by - ay * bx;
      return this;
    }
    applyQuaternion() {
      return this;
    }
  }

  class Vector4 {
    constructor(x = 0, y = 0, z = 0, w = 1) {
      this.x = x;
      this.y = y;
      this.z = z;
      this.w = w;
    }
    set(x, y, z, w) {
      this.x = x;
      this.y = y;
      this.z = z;
      this.w = w;
      return this;
    }
  }

  class Euler {
    constructor(x = 0, y = 0, z = 0, order = "XYZ") {
      this.x = x;
      this.y = y;
      this.z = z;
      this.order = order;
    }
    set(x, y, z) {
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    }
  }

  class Quaternion {
    constructor(x = 0, y = 0, z = 0, w = 1) {
      this.x = x;
      this.y = y;
      this.z = z;
      this.w = w;
    }
    clone() {
      return new Quaternion(this.x, this.y, this.z, this.w);
    }
    copy(q) {
      this.x = q.x;
      this.y = q.y;
      this.z = q.z;
      this.w = q.w;
      return this;
    }
    normalize() {
      return this;
    }
    setFromRotationMatrix() {
      return this;
    }
    setFromEuler() {
      return this;
    }
    multiplyQuaternions(a, b) {
      this.x = a.x + b.x;
      return this;
    }
    slerp() {
      return this;
    }
    invert() {
      return this;
    }
  }

  class Matrix4 {
    makeBasis() {
      return this;
    }
  }

  class Color {
    constructor(hex = 0xffffff) {
      this.hex = hex;
      this.r = 1;
      this.g = 1;
      this.b = 1;
    }
    setHex(hex) {
      this.hex = hex;
      return this;
    }
    setRGB(r, g, b) {
      this.r = r;
      this.g = g;
      this.b = b;
      return this;
    }
  }

  class MeshStandardMaterial {
    constructor(opts = {}) {
      Object.assign(this, opts);
      this.color = opts.color || new Color();
      this.emissive = opts.emissive || new Color();
      this.roughness = opts.roughness ?? 0.5;
      this.metalness = opts.metalness ?? 0.0;
      this.needsUpdate = false;
    }
    clone() {
      return new this.constructor(this);
    }
  }

  class MeshPhysicalMaterial extends MeshStandardMaterial {}

  class Object3D {
    constructor() {
      this.name = "";
      this.children = [];
      this.position = new Vector3();
      this.rotation = { set() {} };
      this.scale = new Vector3(1, 1, 1);
      this.quaternion = new Quaternion();
      this.visible = true;
      this.layers = { set() {} };
    }
    add(...items) {
      this.children.push(...items);
      return this;
    }
    clone() {
      const cloned = new this.constructor();
      cloned.name = this.name;
      return cloned;
    }
    traverse(fn) {
      fn(this);
      for (const ch of this.children) ch.traverse(fn);
    }
    getObjectByName(name) {
      if (this.name === name) return this;
      for (const ch of this.children) {
        const hit = ch.getObjectByName(name);
        if (hit) return hit;
      }
      return null;
    }
  }

  class Group extends Object3D {}

  return {
    Vector2,
    Vector3,
    Vector4,
    Quaternion,
    Euler,
    Matrix4,
    Color,
    MeshStandardMaterial,
    MeshPhysicalMaterial,
    Object3D,
    Group,
    sRGBEncoding: 3001,
    LinearEncoding: 3000,
    SRGBColorSpace: "srgb",
    LinearSRGBColorSpace: "srgb-linear",
    TextureLoader: textureLoaderFactory,
  };
}

function makeMockTexture(url) {
  return {
    url,
    flipY: true,
    colorSpace: null,
    anisotropy: 1,
    needsUpdate: false,
  };
}

function makeMockArmsGltf(THREE) {
  const root = new THREE.Group();
  root.name = "arms_root";

  const swatAlbedo = makeMockTexture("swat_albedo");
  const swatMr = makeMockTexture("swat_mr");
  const swatNormal = makeMockTexture("swat_normal");
  const swatOcc = makeMockTexture("swat_occ");
  const armMat = {
    uuid: "arms-mat-1",
    name: "arms_mat",
    map: swatAlbedo,
    roughnessMap: swatMr,
    metalnessMap: swatMr,
    normalMap: swatNormal,
    aoMap: swatOcc,
    color: new THREE.Color(),
    needsUpdate: false,
  };

  const armMesh = new THREE.Object3D();
  armMesh.name = "armmesh";
  armMesh.isMesh = true;
  armMesh.isSkinnedMesh = true;
  armMesh.material = armMat;
  armMesh.geometry = { attributes: { uv: {} }, setAttribute() {} };
  root.add(armMesh);

  for (const boneName of ["L_arm_01", "L_elbow_02", "L_wrist_03", "R_arm_023", "R_elbow_024", "R_wrist_025"]) {
    const bone = new THREE.Object3D();
    bone.name = boneName;
    root.add(bone);
  }
  return { gltf: { scene: root }, armMesh, swatMaps: { swatAlbedo, swatMr, swatNormal, swatOcc } };
}

test("applyFpsArmsCharacter swaps to cached Female bare-arm maps with flipY=false and guards async stale switches", async () => {
  const prevWin = globalThis.window;
  globalThis.window = {};
  try {
    const loadCalls = [];
    const pendingResolvers = [];

    class DeferredTextureLoader {
      load(url, onLoad) {
        loadCalls.push(url);
        const tex = makeMockTexture(url);
        if (pendingResolvers.defer) {
          pendingResolvers.push(() => onLoad && onLoad(tex));
        } else if (onLoad) {
          onLoad(tex);
        }
        return tex;
      }
    }

    const THREE = makeMockThree(DeferredTextureLoader);
    const loader = createAssetLoader({
      THREE,
      VIEW_LAYER: 1,
      TEAM_META,
      SLOT_TO_WEAPON_ID: { 1: "m416", 2: "pistol", 3: "awm" },
      vmCam: new THREE.Group(),
      gun: new THREE.Group(),
      muz: new THREE.Object3D(),
      laserOrigin: new THREE.Object3D(),
      flashL: new THREE.Object3D(),
      muzzleFlashRig: { position: new THREE.Vector3(), rotation: { set() {} } },
      yieldToUI: async () => {},
      getActiveEnvMap: () => null,
      getActiveSlot: () => 1,
      getInitialIffConfig: () => ({ enemyColor: "red", rimStrength: "strong", mapId: "military" }),
      getInitialAnisotropy: () => 8,
    });

    const { gltf, armMesh, swatMaps } = makeMockArmsGltf(THREE);
    loader.mountFpsArmsGltf(gltf);
    const armMat = armMesh.material;

    // 1. Switch to female -> updates all 4 PBR maps with flipY=false
    await loader.applyFpsArmsCharacter("female");
    assert.ok(armMat.map.url.includes("fps_arms_female_albedo.png"));
    assert.equal(armMat.map.flipY, false);
    assert.equal(armMat.map.encoding, 3001, "Three.js r128 albedo map must use THREE.sRGBEncoding");
    assert.equal(armMat.map.colorSpace, "srgb");
    assert.ok(armMat.roughnessMap.url.includes("fps_arms_female_mr.png"));
    assert.equal(armMat.roughnessMap.flipY, false);
    assert.equal(armMat.roughnessMap.encoding, 3000, "Data maps must use THREE.LinearEncoding");
    assert.equal(armMat.metalnessMap, armMat.roughnessMap);
    assert.ok(armMat.normalMap.url.includes("fps_arms_female_normal.png"));
    assert.equal(armMat.normalMap.flipY, false);
    assert.equal(armMat.normalMap.encoding, 3000);
    assert.ok(armMat.aoMap.url.includes("fps_arms_female_occ.png"));
    assert.equal(armMat.aoMap.flipY, false);
    assert.equal(armMat.aoMap.encoding, 3000);
    assert.equal(armMat.needsUpdate, true);
    const loadedCountFirst = loadCalls.length;
    assert.equal(loadedCountFirst, 4);

    // 2. Switch back to swat (or invalid XSS input -> normalized to swat) -> 0 network loads, original SWAT maps restored
    await loader.applyFpsArmsCharacter("<bad>");
    assert.equal(armMat.map, swatMaps.swatAlbedo);
    assert.equal(armMat.roughnessMap, swatMaps.swatMr);
    assert.equal(armMat.normalMap, swatMaps.swatNormal);
    assert.equal(armMat.aoMap, swatMaps.swatOcc);
    // Re-applying identical variant skips redundant needsUpdate = true
    armMat.needsUpdate = false;
    await loader.applyFpsArmsCharacter("swat");
    assert.equal(armMat.needsUpdate, false);

    // 3. Switch back to female -> cached immediately with ZERO extra TextureLoader.load calls
    await loader.applyFpsArmsCharacter("female");
    assert.equal(loadCalls.length, loadedCountFirst);
    assert.ok(armMat.map.url.includes("fps_arms_female_albedo.png"));

    // 3b. Verify both SWAT & Female arms maps get mipmaps + dynamic anisotropy scaling
    assert.equal(armMat.map.generateMipmaps, true);
    assert.equal(swatMaps.swatAlbedo.generateMipmaps, true);
    loader.applySoldierTextureAnisotropy({ capabilities: { getMaxAnisotropy: () => 16 } }, 16);
    assert.equal(armMat.map.anisotropy, 16);
    assert.equal(swatMaps.swatAlbedo.anisotropy, 16);

    // 4. Async race guard: slow female load MUST NOT overwrite a newer swat selection
    await loader.applyFpsArmsCharacter("swat");
    const loader2 = createAssetLoader({
      THREE,
      VIEW_LAYER: 1,
      TEAM_META,
      SLOT_TO_WEAPON_ID: { 1: "m416", 2: "pistol", 3: "awm" },
      vmCam: new THREE.Group(),
      gun: new THREE.Group(),
      muz: new THREE.Object3D(),
      laserOrigin: new THREE.Object3D(),
      flashL: new THREE.Object3D(),
      muzzleFlashRig: { position: new THREE.Vector3(), rotation: { set() {} } },
      yieldToUI: async () => {},
      getActiveEnvMap: () => null,
      getActiveSlot: () => 1,
      getInitialIffConfig: () => ({ enemyColor: "red", rimStrength: "strong", mapId: "military" }),
      getInitialAnisotropy: () => 8,
    });
    const mock2 = makeMockArmsGltf(THREE);
    loader2.mountFpsArmsGltf(mock2.gltf);
    pendingResolvers.defer = true;
    const staleFemalePromise = loader2.applyFpsArmsCharacter("female");
    await loader2.applyFpsArmsCharacter("swat");
    for (const resolve of pendingResolvers) resolve();
    await staleFemalePromise;
    assert.equal(mock2.armMesh.material.map, mock2.swatMaps.swatAlbedo, "Stale slow female load must NOT clobber newer swat selection");
  } finally {
    globalThis.window = prevWin;
  }
});

test("loadAllSharedModelsAsync yields between model mounts and defers female arms maps when swat is active", async () => {
  const prevWin = globalThis.window;
  const texLoads = [];
  class TrackingTexLoader {
    load(url, onLoad) {
      texLoads.push(url);
      const tex = makeMockTexture(url);
      if (onLoad) onLoad(tex);
      return tex;
    }
  }
  const THREE = makeMockThree(TrackingTexLoader);
  THREE.GLTFLoader = class {
    load(url, onLoad) {
      if (url.includes("fps_arms")) {
        onLoad(makeMockArmsGltf(THREE).gltf);
      } else {
        onLoad({ scene: new THREE.Group(), animations: [] });
      }
    }
  };
  globalThis.window = {};
  let yieldCalls = 0;
  try {
    const loader = createAssetLoader({
      THREE,
      VIEW_LAYER: 1,
      TEAM_META,
      SLOT_TO_WEAPON_ID: { 1: "m416", 2: "pistol", 3: "awm" },
      vmCam: new THREE.Group(),
      gun: new THREE.Group(),
      muz: new THREE.Object3D(),
      laserOrigin: new THREE.Object3D(),
      flashL: new THREE.Object3D(),
      muzzleFlashRig: { mesh: new THREE.Object3D(), position: new THREE.Vector3(), rotation: { set() {} } },
      yieldToUI: async () => {
        yieldCalls++;
      },
      getActiveEnvMap: () => null,
      getActiveSlot: () => 1,
      getInitialIffConfig: () => ({ enemyColor: "red", rimStrength: "strong", mapId: "military" }),
      getInitialAnisotropy: () => 8,
    });
    await loader.loadAllSharedModelsAsync();
    assert.ok(yieldCalls >= 5, `Expected yieldToUI between model mounts, got ${yieldCalls}`);
    assert.equal(texLoads.length, 0, "Should not eagerly load 4 female PNGs when swat is active");
  } finally {
    globalThis.window = prevWin;
  }
});
