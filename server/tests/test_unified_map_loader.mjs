import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildTriangleBVH,
  raycastTriangleBVH,
  hydrateBakedTriangleBVH,
} from "../../public/js/map_collision.js";
import {
  parseGlbRaw,
  sliceBufferViewTypedArray,
  createUnifiedMapLoader,
} from "../../public/js/unified_map_loader.js";
import { QUALITY_PRESETS } from "../../public/js/graphics_quality.js";
import {
  sampleHarborPuddle,
  sampleMilitaryPuddle,
  sampleMilitaryDirt,
  sampleBiolabPuddle,
  sampleDesertSurface,
  createCanvasTexture,
  resolveQualityPreset,
  hydrateMapRuntimeHooks,
} from "../../public/js/map_runtime_hooks.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const MAP_IDS = ["military", "biolab", "desert", "harbor"];

function loadGlbBuffer(mapId) {
  const glbPath = path.join(ROOT, "model", "dist", `map_${mapId}.glb`);
  const nodeBuf = fs.readFileSync(glbPath);
  return nodeBuf.buffer.slice(nodeBuf.byteOffset, nodeBuf.byteOffset + nodeBuf.byteLength);
}

function readAccessorTypedArray(json, binBytes, accessorIdx) {
  const acc = json.accessors[accessorIdx];
  const bv = json.bufferViews[acc.bufferView];
  const byteOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const compCounts = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
  const nComp = compCounts[acc.type];
  const ctors = {
    5120: Int8Array,
    5121: Uint8Array,
    5122: Int16Array,
    5123: Uint16Array,
    5125: Uint32Array,
    5126: Float32Array,
  };
  const Ctor = ctors[acc.componentType];
  const len = acc.count * nComp;
  const byteLen = len * Ctor.BYTES_PER_ELEMENT;
  const sub = binBytes.slice(byteOffset, byteOffset + byteLen);
  return new Ctor(sub.buffer, sub.byteOffset, len);
}

function findNodeIndexByName(json, name) {
  return (json.nodes || []).findIndex((n) => n.name === name);
}

function createMockThree() {
  class Vector2 {
    constructor(x = 0, y = 0) {
      this.x = x;
      this.y = y;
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
    multiplyScalar(s) {
      this.x *= s;
      this.y *= s;
      this.z *= s;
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
    normalize() {
      const len = Math.hypot(this.x, this.y, this.z) || 1;
      this.x /= len;
      this.y /= len;
      this.z /= len;
      return this;
    }
    subVectors(a, b) {
      this.x = a.x - b.x;
      this.y = a.y - b.y;
      this.z = a.z - b.z;
      return this;
    }
    crossVectors(a, b) {
      const ax = a.x, ay = a.y, az = a.z;
      const bx = b.x, by = b.y, bz = b.z;
      this.x = ay * bz - az * by;
      this.y = az * bx - ax * bz;
      this.z = ax * by - ay * bx;
      return this;
    }
    dot(v) {
      return this.x * v.x + this.y * v.y + this.z * v.z;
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
  class Color {
    constructor(v = 0xffffff) {
      this.r = 1;
      this.g = 1;
      this.b = 1;
      this.set(v);
    }
    set(v) {
      if (typeof v === "number") {
        this.r = ((v >> 16) & 255) / 255;
        this.g = ((v >> 8) & 255) / 255;
        this.b = (v & 255) / 255;
      } else if (v && typeof v === "object") {
        this.r = v.r ?? 1;
        this.g = v.g ?? 1;
        this.b = v.b ?? 1;
      }
      return this;
    }
    setHex(v) {
      return this.set(v);
    }
    setRGB(r, g, b) {
      this.r = r;
      this.g = g;
      this.b = b;
      return this;
    }
    copy(c) {
      this.r = c.r;
      this.g = c.g;
      this.b = c.b;
      return this;
    }
    clone() {
      return new Color(this);
    }
    getHex() {
      return (
        (Math.round(this.r * 255) << 16) |
        (Math.round(this.g * 255) << 8) |
        Math.round(this.b * 255)
      );
    }
  }
  class Matrix4 {
    constructor() {
      this.elements = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    }
    identity() {
      this.elements.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
      return this;
    }
    compose(pos, quat, scale) {
      this.elements[12] = pos.x;
      this.elements[13] = pos.y;
      this.elements[14] = pos.z;
      this.elements[0] = scale.x;
      this.elements[5] = scale.y;
      this.elements[10] = scale.z;
      return this;
    }
    setPosition(x, y, z) {
      this.elements[12] = x;
      this.elements[13] = y;
      this.elements[14] = z;
      return this;
    }
    makeRotationZ() {
      return this;
    }
  }
  class Quaternion {
    setFromEuler() {
      return this;
    }
  }
  class Euler {
    constructor(x = 0, y = 0, z = 0) {
      this.x = x;
      this.y = y;
      this.z = z;
    }
  }
  class Box3 {
    constructor() {
      this.min = new Vector3(Infinity, Infinity, Infinity);
      this.max = new Vector3(-Infinity, -Infinity, -Infinity);
    }
    setFromObject() {
      this.min.set(-10, -2, -10);
      this.max.set(10, 10, 10);
      return this;
    }
  }
  class Sphere {
    constructor(center = new Vector3(), radius = 1) {
      this.center = center;
      this.radius = radius;
    }
  }
  class BufferAttribute {
    constructor(array, itemSize) {
      this.array = array;
      this.itemSize = itemSize;
      this.count = array ? Math.floor(array.length / itemSize) : 0;
      this.needsUpdate = false;
    }
  }
  class BufferGeometry {
    constructor() {
      this.attributes = {};
      this.index = null;
      this.boundingBox = null;
      this.boundingSphere = null;
      this.drawRange = { start: 0, count: Infinity };
      this.disposed = false;
    }
    setDrawRange(start, count) {
      this.drawRange.start = start;
      this.drawRange.count = count;
    }
    setAttribute(name, attr) {
      this.attributes[name] = attr;
      return this;
    }
    getAttribute(name) {
      return this.attributes[name];
    }
    setIndex(idx) {
      this.index = Array.isArray(idx) ? new BufferAttribute(new Uint16Array(idx), 1) : idx;
      return this;
    }
    computeBoundingSphere() {
      this.boundingSphere = new Sphere(new Vector3(), 100);
    }
    computeBoundingBox() {
      this.boundingBox = new Box3();
    }
    computeVertexNormals() {}
    clone() {
      const g = new BufferGeometry();
      for (const [k, v] of Object.entries(this.attributes)) {
        g.attributes[k] = new BufferAttribute(v.array.slice(), v.itemSize);
      }
      if (this.index) {
        g.index = new BufferAttribute(this.index.array.slice(), this.index.itemSize);
      }
      return g;
    }
    dispose() {
      this.disposed = true;
    }
  }
  class PlaneGeometry extends BufferGeometry {
    constructor() {
      super();
      this.setAttribute("position", new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
    }
    rotateX() {
      return this;
    }
  }
  class SphereGeometry extends BufferGeometry {
    constructor() {
      super();
      this.setAttribute("position", new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
    }
  }
  class CylinderGeometry extends BufferGeometry {
    constructor() {
      super();
      this.setAttribute("position", new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
    }
    translate() {
      return this;
    }
  }
  class BoxGeometry extends BufferGeometry {
    constructor() {
      super();
      this.setAttribute("position", new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
    }
  }
  class RingGeometry extends BufferGeometry {
    constructor() {
      super();
      this.setAttribute("position", new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
    }
    rotateX() {
      return this;
    }
  }
  class Texture {
    constructor(image = null) {
      this.image = image;
      this.wrapS = 1001;
      this.wrapT = 1001;
      this.encoding = 3000;
      this.anisotropy = 1;
      this.minFilter = 1008;
      this.magFilter = 1006;
      this.generateMipmaps = true;
      this.needsUpdate = false;
      this.disposed = false;
    }
    dispose() {
      this.disposed = true;
    }
  }
  class CanvasTexture extends Texture {}
  class DataTexture extends Texture {
    constructor(data, width, height) {
      super({ data, width, height });
    }
  }
  class Material {
    constructor(opts = {}) {
      this.name = opts.name ?? "";
      this.color = new Color(opts.color ?? 0xffffff);
      this.emissive = new Color(opts.emissive ?? 0x000000);
      this.emissiveMap = opts.emissiveMap ?? null;
      this.emissiveIntensity = opts.emissiveIntensity ?? 1;
      this.roughness = opts.roughness ?? 0.5;
      this.metalness = opts.metalness ?? 0.0;
      this.map = opts.map ?? null;
      this.aoMap = opts.aoMap ?? null;
      this.aoMapIntensity = opts.aoMapIntensity ?? 1;
      this.normalMap = opts.normalMap ?? null;
      this.normalScale = opts.normalScale ?? new Vector2(1, 1);
      this.roughnessMap = opts.roughnessMap ?? null;
      this.metalnessMap = opts.metalnessMap ?? null;
      this.envMap = opts.envMap ?? null;
      this.alphaTest = opts.alphaTest ?? 0;
      this.transparent = opts.transparent ?? false;
      this.opacity = opts.opacity ?? 1;
      this.depthWrite = opts.depthWrite ?? true;
      this.blending = opts.blending ?? 1;
      this.side = opts.side ?? 0;
      this.fog = opts.fog ?? true;
      this.toneMapped = opts.toneMapped ?? true;
      this.polygonOffset = opts.polygonOffset ?? false;
      this.polygonOffsetFactor = opts.polygonOffsetFactor ?? 0;
      this.polygonOffsetUnits = opts.polygonOffsetUnits ?? 0;
      this.vertexColors = opts.vertexColors ?? false;
      this.envMapIntensity = opts.envMapIntensity ?? 1;
      this.clearcoat = opts.clearcoat ?? 0;
      this.clearcoatRoughness = opts.clearcoatRoughness ?? 0;
      this.transmission = opts.transmission ?? 0;
      this.ior = opts.ior ?? 1.5;
      this.sheen = opts.sheen ?? null;
      this.uniforms = opts.uniforms ?? {};
      this.userData = opts.userData ? { ...opts.userData } : {};
      this.disposed = false;
    }
    clone() {
      const m = new this.constructor(this);
      m.userData = { ...this.userData };
      return m;
    }
    dispose() {
      this.disposed = true;
    }
  }
  class MeshStandardMaterial extends Material {}
  class MeshPhysicalMaterial extends MeshStandardMaterial {}
  class MeshBasicMaterial extends Material {}
  class MeshDepthMaterial extends Material {}
  class ShaderMaterial extends Material {
    constructor(opts = {}) {
      super(opts);
      this.isShaderMaterial = true;
    }
  }
  class SpriteMaterial extends Material {}
  class PointsMaterial extends Material {}
  class LineBasicMaterial extends Material {}
  class Object3D {
    constructor() {
      this.name = "";
      this.children = [];
      this.parent = null;
      this.position = new Vector3();
      this.rotation = new Euler();
      this.scale = new Vector3(1, 1, 1);
      this.quaternion = new Quaternion();
      this.matrix = new Matrix4();
      this.matrixWorld = new Matrix4();
      this.matrixAutoUpdate = true;
      this.userData = {};
      this.visible = true;
      this.castShadow = false;
      this.receiveShadow = false;
      this.frustumCulled = true;
      this.renderOrder = 0;
    }
    add(...objs) {
      for (const o of objs) {
        if (o.parent) o.parent.remove(o);
        o.parent = this;
        this.children.push(o);
      }
      return this;
    }
    remove(...objs) {
      for (const o of objs) {
        const idx = this.children.indexOf(o);
        if (idx >= 0) {
          this.children.splice(idx, 1);
          o.parent = null;
        }
      }
      return this;
    }
    traverse(fn) {
      fn(this);
      for (const c of [...this.children]) {
        c.traverse(fn);
      }
    }
    getObjectByName(name) {
      let found = null;
      this.traverse((o) => {
        if (!found && o.name === name) found = o;
      });
      return found;
    }
    updateMatrix() {}
    updateMatrixWorld() {}
    lookAt() {}
  }
  class Group extends Object3D {}
  class Scene extends Object3D {
    constructor() {
      super();
      this.background = null;
      this.fog = null;
      this.environment = null;
    }
  }
  class Mesh extends Object3D {
    constructor(geometry = new BufferGeometry(), material = new MeshStandardMaterial()) {
      super();
      this.isMesh = true;
      this.geometry = geometry;
      this.material = material;
      this.customDepthMaterial = null;
    }
  }
  class InstancedMesh extends Mesh {
    constructor(geometry, material, count) {
      super(geometry, material);
      this.isInstancedMesh = true;
      this.count = count;
      this.instanceMatrix = new BufferAttribute(new Float32Array(count * 16), 16);
      this.instanceColor = null;
    }
    setMatrixAt(i, mat) {
      this.instanceMatrix.array.set(mat.elements, i * 16);
    }
    setColorAt(i, color) {
      if (!this.instanceColor) {
        this.instanceColor = new BufferAttribute(new Float32Array(this.count * 3), 3);
      }
      this.instanceColor.array[i * 3] = color.r;
      this.instanceColor.array[i * 3 + 1] = color.g;
      this.instanceColor.array[i * 3 + 2] = color.b;
    }
  }
  class Points extends Object3D {
    constructor(geometry, material) {
      super();
      this.isPoints = true;
      this.geometry = geometry;
      this.material = material;
    }
  }
  class Sprite extends Object3D {
    constructor(material) {
      super();
      this.isSprite = true;
      this.material = material;
    }
  }
  class LineSegments extends Object3D {
    constructor(geometry, material) {
      super();
      this.isLineSegments = true;
      this.geometry = geometry;
      this.material = material;
    }
  }
  class Light extends Object3D {
    constructor(color = 0xffffff, intensity = 1) {
      super();
      this.isLight = true;
      this.color = new Color(color);
      this.intensity = intensity;
      this.target = new Object3D();
      this.layers = { enableAll() {} };
      this.shadow = {
        mapSize: new Vector2(512, 512),
        camera: {
          left: -10,
          right: 10,
          top: 10,
          bottom: -10,
          near: 0.5,
          far: 100,
          updateProjectionMatrix() {},
        },
        bias: 0,
        normalBias: 0,
        radius: 1,
        autoUpdate: true,
        needsUpdate: false,
      };
    }
  }
  class AmbientLight extends Light {}
  class HemisphereLight extends Light {
    constructor(skyColor, groundColor, intensity) {
      super(skyColor, intensity);
      this.groundColor = new Color(groundColor);
    }
  }
  class DirectionalLight extends Light {}
  class PointLight extends Light {
    constructor(color, intensity, distance = 0, decay = 1) {
      super(color, intensity);
      this.distance = distance;
      this.decay = decay;
    }
  }
  class FogExp2 {
    constructor(color, density) {
      this.color = new Color(color);
      this.density = density;
    }
  }
  class PMREMGenerator {
    constructor() {}
    compileEquirectangularShader() {}
    fromScene() {
      return { texture: new Texture() };
    }
    fromEquirectangular() {
      return { texture: new Texture() };
    }
    dispose() {}
  }

  return {
    Vector2,
    Vector3,
    Vector4,
    Color,
    Matrix4,
    Quaternion,
    Euler,
    Box3,
    Sphere,
    BufferAttribute,
    BufferGeometry,
    PlaneGeometry,
    SphereGeometry,
    CylinderGeometry,
    BoxGeometry,
    RingGeometry,
    Texture,
    CanvasTexture,
    DataTexture,
    Material,
    MeshStandardMaterial,
    MeshPhysicalMaterial,
    MeshBasicMaterial,
    MeshDepthMaterial,
    ShaderMaterial,
    SpriteMaterial,
    PointsMaterial,
    LineBasicMaterial,
    Object3D,
    Group,
    Scene,
    Mesh,
    InstancedMesh,
    Points,
    Sprite,
    LineSegments,
    Light,
    AmbientLight,
    HemisphereLight,
    DirectionalLight,
    PointLight,
    FogExp2,
    PMREMGenerator,
    LinearEncoding: 3000,
    sRGBEncoding: 3001,
    RepeatWrapping: 1000,
    ClampToEdgeWrapping: 1001,
    LinearFilter: 1006,
    LinearMipmapLinearFilter: 1008,
    NearestFilter: 1003,
    NormalBlending: 1,
    AdditiveBlending: 2,
    FrontSide: 0,
    BackSide: 1,
    DoubleSide: 2,
    RGBADepthPacking: 3201,
    RGBAFormat: 1023,
    UnsignedByteType: 1009,
    GLTFLoader: null,
  };
}

test("parseGlbRaw validates all 4 unified map GLBs, fpsMapMeta, BVH & instanced bufferViews", () => {
  for (const mapId of MAP_IDS) {
    const buf = loadGlbBuffer(mapId);
    const { json, binBytes } = parseGlbRaw(buf);
    const meta = json.scenes?.[0]?.extras?.fpsMapMeta;
    assert.ok(meta, `${mapId}: missing fpsMapMeta`);
    assert.equal(meta.mapId, mapId);

    const rootNames = new Set((json.nodes || []).map((n) => n.name));
    assert.ok(rootNames.has("StaticRoot"), `${mapId}: missing StaticRoot`);
    assert.ok(rootNames.has("PrototypesRoot"), `${mapId}: missing PrototypesRoot`);
    assert.ok(rootNames.has("TexturesRoot"), `${mapId}: missing TexturesRoot`);

    for (const [key, grp] of Object.entries(meta.instancedGroups || {})) {
      const mBv = json.bufferViews[grp.matricesBv];
      assert.ok(mBv, `${mapId}.${key}: missing matricesBv`);
      assert.equal(
        mBv.byteLength,
        grp.count * 16 * 4,
        `${mapId}.${key}: matricesBv byteLength mismatch`
      );
      const mats = sliceBufferViewTypedArray(binBytes, mBv, Float32Array);
      assert.equal(mats.length, grp.count * 16);

      if (grp.colorsBv !== null && grp.colorsBv !== undefined) {
        const cBv = json.bufferViews[grp.colorsBv];
        assert.ok(cBv, `${mapId}.${key}: missing colorsBv`);
        assert.equal(cBv.byteLength, grp.count * 3 * 4);
        const cols = sliceBufferViewTypedArray(binBytes, cBv, Float32Array);
        assert.equal(cols.length, grp.count * 3);
      }
    }

    const bvhProtos = meta.bvhPrototypes || {};
    for (const [protoKey, bp] of Object.entries(bvhProtos)) {
      const triBv = json.bufferViews[bp.triOrderBv];
      const nbBv = json.bufferViews[bp.nodeBoundsBv];
      const nmBv = json.bufferViews[bp.nodeMetaBv];
      assert.ok(triBv && nbBv && nmBv, `${mapId}.${protoKey}: missing BVH bufferViews`);
      assert.equal(triBv.byteLength, bp.triCount * 4);
      assert.equal(nbBv.byteLength, bp.nodeCount * 6 * 4);
      assert.equal(nmBv.byteLength, bp.nodeCount * 4 * 4);
      const protoNodeName = bp.nodeName || protoKey;
      assert.ok(
        findNodeIndexByName(json, protoNodeName) >= 0,
        `${mapId}.${protoKey}: missing node ${protoNodeName}`
      );
    }

    for (const inst of meta.bvhInstances || []) {
      assert.ok(
        inst.protoName in bvhProtos,
        `${mapId}: bvhInstance protoName ${inst.protoName} missing in bvhPrototypes`
      );
    }
  }
});

test("sliceBufferViewTypedArray handles misaligned bufferView byteOffset safely", () => {
  const raw = new ArrayBuffer(64);
  const view = new DataView(raw);
  const floats = [1.5, -2.25, 3.75, 42.0];
  // Write 4 float32s starting at unaligned byteOffset 3
  for (let i = 0; i < floats.length; i++) {
    view.setFloat32(3 + i * 4, floats[i], true);
  }
  const binBytes = new Uint8Array(raw, 1, 32); // binBytes.byteOffset = 1
  const out = sliceBufferViewTypedArray(
    binBytes,
    { byteOffset: 2, byteLength: 16 }, // total offset 3 (unaligned for Float32Array)
    Float32Array
  );
  assert.ok(out instanceof Float32Array);
  assert.equal(out.length, 4);
  assert.deepEqual(Array.from(out), floats);
});

test("hydrateBakedTriangleBVH matches JS buildTriangleBVH raycast results on real GLB prototypes", () => {
  for (const mapId of MAP_IDS) {
    const buf = loadGlbBuffer(mapId);
    const { json, binBytes } = parseGlbRaw(buf);
    const meta = json.scenes[0].extras.fpsMapMeta;
    const keys = Object.keys(meta.bvhPrototypes || {});
    const sampleKeys = mapId === "military" ? ["warehouse", ...keys.filter((k) => k !== "warehouse").slice(0, 2)] : keys.slice(0, 2);

    for (const protoKey of sampleKeys) {
      const bp = meta.bvhPrototypes[protoKey];
      assert.ok(bp, `Missing ${protoKey} in ${mapId}`);

      const nodeIdx = findNodeIndexByName(json, bp.nodeName || protoKey);
      const node = json.nodes[nodeIdx];
      const prim = json.meshes[node.mesh].primitives[0];
      const positions = readAccessorTypedArray(json, binBytes, prim.attributes.POSITION);
      const indices =
        prim.indices !== undefined ? readAccessorTypedArray(json, binBytes, prim.indices) : null;

      const triOrder = sliceBufferViewTypedArray(binBytes, json.bufferViews[bp.triOrderBv], Uint32Array);
      const nodeBounds = sliceBufferViewTypedArray(binBytes, json.bufferViews[bp.nodeBoundsBv], Float32Array);
      const nodeMeta = sliceBufferViewTypedArray(binBytes, json.bufferViews[bp.nodeMetaBv], Int32Array);

      const bakedBvh = hydrateBakedTriangleBVH(positions, indices, triOrder, nodeBounds, nodeMeta);
      const jsBvh = buildTriangleBVH(positions, indices);
      assert.ok(bakedBvh && jsBvh);

      // Compute prototype AABB for deterministic ray sweeps
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < positions.length; i += 3) {
        if (positions[i] < minX) minX = positions[i];
        if (positions[i] > maxX) maxX = positions[i];
        if (positions[i + 1] < minY) minY = positions[i + 1];
        if (positions[i + 1] > maxY) maxY = positions[i + 1];
        if (positions[i + 2] < minZ) minZ = positions[i + 2];
        if (positions[i + 2] > maxZ) maxZ = positions[i + 2];
      }

      const dirs = [
        [0, -1, 0],
        [1, 0, 0],
        [0, 0, 1],
        [-0.57735, -0.57735, -0.57735],
      ];
      let hitCount = 0;
      for (let gx = 0; gx < 5; gx++) {
        for (let gz = 0; gz < 5; gz++) {
          const fx = minX + ((gx + 0.5) / 5) * (maxX - minX);
          const fz = minZ + ((gz + 0.5) / 5) * (maxZ - minZ);
          const fy = maxY + 5;
          for (const [dx, dy, dz] of dirs) {
            const ox = dx === 1 ? minX - 5 : fx;
            const oy = dy === 0 ? (minY + maxY) * 0.5 : fy;
            const oz = dz === 1 ? minZ - 5 : fz;
            const hBaked = raycastTriangleBVH(bakedBvh, ox, oy, oz, dx, dy, dz, 100);
            const hJs = raycastTriangleBVH(jsBvh, ox, oy, oz, dx, dy, dz, 100);
            if (hBaked || hJs) {
              assert.ok(hBaked && hJs, `${mapId}.${protoKey}: hit presence mismatch`);
              hitCount++;
              assert.ok(
                Math.abs(hBaked.dist - hJs.dist) < 1e-4,
                `${mapId}.${protoKey}: dist mismatch ${hBaked.dist} vs ${hJs.dist}`
              );
              assert.ok(Math.abs(hBaked.nx - hJs.nx) < 1e-4);
              assert.ok(Math.abs(hBaked.ny - hJs.ny) < 1e-4);
              assert.ok(Math.abs(hBaked.nz - hJs.nz) < 1e-4);
            }
          }
        }
      }
      assert.ok(hitCount > 0, `${mapId}.${protoKey}: expected non-zero ray hits`);
    }
  }

  assert.equal(hydrateBakedTriangleBVH(null, null, null, null, null), null);
});

test("hydrateBakedTriangleBVH rejects malformed buffers cleanly without breaking valid BVHs", () => {
  const validPos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const validTriOrder = new Uint32Array([0]);
  const validBounds = new Float32Array([0, 0, 0, 1, 1, 0]);
  const validMeta = new Int32Array([-1, -1, 0, 1]);
  assert.ok(hydrateBakedTriangleBVH(validPos, null, validTriOrder, validBounds, validMeta));

  // positions < 9 or not divisible by 3
  assert.equal(hydrateBakedTriangleBVH(new Float32Array([0, 0, 0]), null, validTriOrder, validBounds, validMeta), null);
  assert.equal(hydrateBakedTriangleBVH(new Float32Array(10), null, validTriOrder, validBounds, validMeta), null);
  // nodeMeta length not multiple of 4
  assert.equal(hydrateBakedTriangleBVH(validPos, null, validTriOrder, validBounds, new Int32Array([-1, -1, 0])), null);
  // inverted or NaN bounds
  assert.equal(hydrateBakedTriangleBVH(validPos, null, validTriOrder, new Float32Array([2, 0, 0, 1, 1, 0]), validMeta), null);
  assert.equal(hydrateBakedTriangleBVH(validPos, null, validTriOrder, new Float32Array([NaN, 0, 0, 1, 1, 0]), validMeta), null);
  // negative or out-of-range leaf tri range
  assert.equal(hydrateBakedTriangleBVH(validPos, null, validTriOrder, validBounds, new Int32Array([-1, -1, -1, 1])), null);
  assert.equal(hydrateBakedTriangleBVH(validPos, null, validTriOrder, validBounds, new Int32Array([-1, -1, 0, 2])), null);
  assert.equal(hydrateBakedTriangleBVH(validPos, null, validTriOrder, validBounds, new Int32Array([-1, -1, 0, -1])), null);
  // out-of-range triOrder index
  assert.equal(hydrateBakedTriangleBVH(validPos, null, new Uint32Array([5]), validBounds, validMeta), null);
  // out-of-bounds child or self-loop on internal node
  assert.equal(hydrateBakedTriangleBVH(validPos, null, validTriOrder, validBounds, new Int32Array([0, -1, 0, 0])), null);
  assert.equal(hydrateBakedTriangleBVH(validPos, null, validTriOrder, validBounds, new Int32Array([99, -1, 0, 0])), null);
});

test("sample* surface functions and createCanvasTexture return valid values", () => {
  const hp = sampleHarborPuddle(0, 0);
  assert.ok(typeof hp === "number" && hp >= 0 && hp <= 1);
  const mp = sampleMilitaryPuddle(0, 0);
  assert.ok(typeof mp === "number" && mp >= 0 && mp <= 1);
  const md = sampleMilitaryDirt(0, 0);
  assert.ok(typeof md === "number" && md >= 0 && md <= 1);
  const bp = sampleBiolabPuddle(0, 0);
  assert.ok(typeof bp === "number" && bp >= 0 && bp <= 1);
  assert.equal(sampleDesertSurface(0, 0, 0), "dirt");
  assert.equal(sampleDesertSurface(0, 8.2, 0), "metal");
  assert.equal(sampleDesertSurface(25, 4.5, 0), "concrete");

  const THREE = createMockThree();
  const tex = createCanvasTexture(THREE, 16, 16, () => {}, 2, 4);
  assert.ok(tex === null || tex instanceof THREE.Texture);

  assert.equal(resolveQualityPreset("low"), QUALITY_PRESETS.low);
  assert.equal(resolveQualityPreset("medium"), QUALITY_PRESETS.medium);
  assert.equal(resolveQualityPreset("high"), QUALITY_PRESETS.high);
  assert.equal(resolveQualityPreset("unknown", QUALITY_PRESETS.medium), QUALITY_PRESETS.medium);
  assert.equal(resolveQualityPreset(QUALITY_PRESETS.low), QUALITY_PRESETS.low);
  assert.equal(resolveQualityPreset(null, QUALITY_PRESETS.high), QUALITY_PRESETS.high);
});

test("createUnifiedMapLoader & hydrateMapRuntimeHooks hydrate all 4 maps with shader-invariant quality switching", async () => {
  for (const mapId of MAP_IDS) {
    const THREE = createMockThree();
    const glbBuf = loadGlbBuffer(mapId);
    const { json } = parseGlbRaw(glbBuf);
    const meta = json.scenes[0].extras.fpsMapMeta;

    const colliderPath = path.join(ROOT, "shared", "maps", `${mapId}_colliders.json`);
    const collidersJson = JSON.parse(fs.readFileSync(colliderPath, "utf8"));

    // Build mock parsed GLTF scene directly from real GLB json.nodes / json.materials / binBytes
    THREE.GLTFLoader = class MockGLTFLoader {
      parse(buffer, _path, onLoad) {
        const parsed = parseGlbRaw(buffer);
        const parsedJson = parsed.json;
        const parsedBin = parsed.binBytes;

        const textures = (parsedJson.textures || []).map((texDef) => {
          const t = new THREE.Texture({ width: 4, height: 4 });
          t.name = texDef.name || "";
          return t;
        });

        const materials = (parsedJson.materials || []).map((matDef) => {
          const pbr = matDef.pbrMetallicRoughness || {};
          const f = pbr.baseColorFactor || [1, 1, 1, 1];
          const mat = new THREE.MeshStandardMaterial({
            name: matDef.name || "",
            metalness: pbr.metallicFactor ?? 1,
            roughness: pbr.roughnessFactor ?? 1,
            opacity: f[3] ?? 1,
            transparent: matDef.alphaMode === "BLEND",
            alphaTest: matDef.alphaMode === "MASK" ? (matDef.alphaCutoff ?? 0.5) : 0,
            side: matDef.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
          });
          mat.color.setRGB(f[0], f[1], f[2]);
          if (pbr.baseColorTexture) mat.map = textures[pbr.baseColorTexture.index] || null;
          if (pbr.metallicRoughnessTexture) {
            mat.roughnessMap = textures[pbr.metallicRoughnessTexture.index] || null;
            mat.metalnessMap = mat.roughnessMap;
          }
          if (matDef.normalTexture) mat.normalMap = textures[matDef.normalTexture.index] || null;
          if (matDef.emissiveFactor) {
            mat.emissive.setRGB(matDef.emissiveFactor[0], matDef.emissiveFactor[1], matDef.emissiveFactor[2]);
          }
          if (matDef.emissiveTexture) mat.emissiveMap = textures[matDef.emissiveTexture.index] || null;
          if (matDef.extras) mat.userData = JSON.parse(JSON.stringify(matDef.extras));
          return mat;
        });

        const buildNode = (nodeIdx) => {
          const nodeDef = parsedJson.nodes[nodeIdx];
          let obj;
          if (nodeDef.mesh !== undefined) {
            const prim = parsedJson.meshes[nodeDef.mesh].primitives[0];
            const geom = new THREE.BufferGeometry();
            if (prim.attributes.POSITION !== undefined) {
              geom.setAttribute("position", new THREE.BufferAttribute(readAccessorTypedArray(parsedJson, parsedBin, prim.attributes.POSITION), 3));
            }
            if (prim.attributes.COLOR_0 !== undefined) {
              geom.setAttribute("color", new THREE.BufferAttribute(readAccessorTypedArray(parsedJson, parsedBin, prim.attributes.COLOR_0), 3));
            }
            if (prim.indices !== undefined) {
              geom.setIndex(new THREE.BufferAttribute(readAccessorTypedArray(parsedJson, parsedBin, prim.indices), 1));
            }
            const mat = prim.material !== undefined ? materials[prim.material] : new THREE.MeshStandardMaterial();
            obj = new THREE.Mesh(geom, mat);
          } else {
            obj = new THREE.Group();
          }
          obj.name = nodeDef.name || "";
          if (nodeDef.translation) obj.position.set(nodeDef.translation[0], nodeDef.translation[1], nodeDef.translation[2]);
          if (nodeDef.scale) obj.scale.set(nodeDef.scale[0], nodeDef.scale[1], nodeDef.scale[2]);
          if (nodeDef.extras) obj.userData = JSON.parse(JSON.stringify(nodeDef.extras));
          for (const cIdx of nodeDef.children || []) {
            obj.add(buildNode(cIdx));
          }
          return obj;
        };

        const gltfRoot = new THREE.Group();
        for (const rootIdx of parsedJson.scenes?.[0]?.nodes || []) {
          gltfRoot.add(buildNode(rootIdx));
        }
        onLoad({ scene: gltfRoot, parser: { json: parsedJson } });
      }
    };

    const renderer = { capabilities: { getMaxAnisotropy: () => 8 } };
    const mapCache = {
      async loadMapGlbCached(id) {
        assert.equal(id, mapId);
        return { buffer: glbBuf, source: "network", hash: "deadbeef" };
      },
    };
    const fetchFn = async (url) => {
      assert.ok(url.includes(`${mapId}_colliders.json`));
      return { ok: true, status: 200, async json() { return collidersJson; } };
    };
    const manifest = {
      version: 1,
      maps: {
        [mapId]: {
          glb: `/maps/map_${mapId}.glb`,
          colliders: `/shared/maps/${mapId}_colliders.json`,
          hash: "deadbeef",
          bytes: glbBuf.byteLength,
        },
      },
    };

    const loader = createUnifiedMapLoader({ renderer, THREE, mapCache, manifest, fetchFn });
    const scene = new THREE.Scene();
    const progressEvents = [];
    let yieldCount = 0;
    const mapData = await loader.loadMapScene({
      mapId,
      scene,
      initialPreset: QUALITY_PRESETS.high,
      onProgress: (p) => progressEvents.push(p),
      yieldFn: async () => {
        yieldCount++;
      },
    });
    if (mapId === "desert") {
      assert.ok(yieldCount >= 5, `desert: expected chunked yielding (>= 5), got ${yieldCount}`);
    }

    assert.equal(mapData.mapId, mapId);
    assert.ok(mapData.group);
    assert.ok(!mapData.group.getObjectByName("TexturesRoot"), `${mapId}: TexturesRoot should be removed`);
    assert.ok(!mapData.group.getObjectByName("PrototypesRoot"), `${mapId}: PrototypesRoot should be removed`);
    assert.ok(mapData.collision, `${mapId}: collision missing`);
    assert.equal(typeof mapData.collision.raycastShot, "function");
    assert.ok(Array.isArray(mapData.spawns?.A) && mapData.spawns.A.length > 0);
    assert.ok(Array.isArray(mapData.spawns?.B) && mapData.spawns.B.length > 0);
    assert.equal(mapData.collision.bvhEntries.length, (meta.bvhInstances || []).length);
    assert.ok(progressEvents.length > 0);
    assert.ok(scene.children.includes(mapData.group));

    // Verify instanced meshes were created and match expected counts
    const instGroupsList = Array.isArray(meta.instancedGroups)
      ? meta.instancedGroups
      : Object.values(meta.instancedGroups || {});
    for (const grp of instGroupsList) {
      assert.ok(mapData.group.getObjectByName(grp.name)?.isInstancedMesh, `${mapId}: missing InstancedMesh ${grp.name}`);
    }
    const expectedInstanced = instGroupsList.length + (mapId === "harbor" ? 1 : 0);
    let foundInstanced = 0;
    mapData.group.traverse((o) => {
      if (o.isInstancedMesh) foundInstanced++;
    });
    assert.equal(foundInstanced, expectedInstanced, `${mapId}: InstancedMesh count mismatch`);

    // Verify alphaTest shadow casters received customDepthMaterial & batchStyles/pbrPhysical applied
    const depthWriteFalseSet = new Set(meta.batchStyles?.depthWriteFalse || []);
    const polyOffsetSet = new Set(meta.batchStyles?.polygonOffset || []);
    const additiveSet = new Set(meta.batchStyles?.additive || []);
    mapData.group.traverse((o) => {
      if ((o.isMesh || o.isInstancedMesh) && o.material?.alphaTest > 0 && o.castShadow) {
        assert.ok(o.customDepthMaterial, `${mapId}.${o.name}: missing customDepthMaterial`);
      }
      if (depthWriteFalseSet.has(o.name)) {
        assert.equal(o.material.depthWrite, false, `${mapId}.${o.name}: expected depthWrite=false`);
      }
      if (polyOffsetSet.has(o.name)) {
        assert.equal(o.material.polygonOffset, true, `${mapId}.${o.name}: expected polygonOffset=true`);
        assert.equal(o.material.polygonOffsetFactor, -2, `${mapId}.${o.name}: expected polygonOffsetFactor=-2`);
      }
      if (additiveSet.has(o.name)) {
        assert.equal(o.material.blending, THREE.AdditiveBlending, `${mapId}.${o.name}: expected AdditiveBlending`);
      }
      if ((o.isMesh || o.isInstancedMesh) && o.material?.userData?.pbrPhysical?.unlit) {
        assert.ok(o.material instanceof THREE.MeshBasicMaterial, `${mapId}.${o.name}: unlit must convert to MeshBasicMaterial`);
      }
    });

    // Verify raycastShot hits hydrated BVH instance when bvhInstances exist
    if ((meta.bvhInstances || []).length > 0) {
      const firstInst = meta.bvhInstances[0];
      const wb = firstInst.worldBox;
      const cx = 0.5 * (wb.x0 + wb.x1);
      const cz = 0.5 * (wb.z0 + wb.z1);
      const hit = mapData.collision.raycastShot(cx, wb.y1 + 5.0, cz, 0, -1, 0, 30);
      assert.ok(hit && hit.dist > 0, `${mapId}: expected raycastShot to hit hydrated BVH instance`);
    }

    // Verify shader invariance, shadow.mapSize, and string + object presets
    const shadowLights = [];
    mapData.group.traverse((o) => {
      if (o instanceof THREE.DirectionalLight && o.castShadow) {
        shadowLights.push(o);
      }
    });
    assert.equal(shadowLights.length, meta.shadowLightCount ?? 1, `${mapId}: expected shadowLightCount match`);
    for (const l of shadowLights) {
      assert.ok(l.shadow.mapSize.x >= 1024, `${mapId}: high preset shadow.mapSize.x >= 1024`);
    }

    mapData.applyQualityPreset("low", new THREE.Vector3(0, 2, 0));
    for (const l of shadowLights) {
      assert.equal(l.castShadow, true, `${mapId}: low string preset must keep castShadow=true`);
      assert.equal(l.shadow.mapSize.x, 16, `${mapId}: low string preset must set shadow.mapSize.x=16`);
    }
    mapData.applyQualityPreset(QUALITY_PRESETS.low, new THREE.Vector3(0, 2, 0));
    for (const l of shadowLights) {
      assert.equal(l.shadow.mapSize.x, 16, `${mapId}: low preset object must set shadow.mapSize.x=16`);
    }

    mapData.setWarmupPassActive(true, QUALITY_PRESETS.low, new THREE.Vector3(0, 2, 0));
    for (const l of shadowLights) {
      assert.equal(l.castShadow, true, `${mapId}: warmup must keep castShadow=true`);
    }
    mapData.setWarmupPassActive(false, "low", new THREE.Vector3(0, 2, 0));
    mapData.applyQualityPreset("high", new THREE.Vector3(0, 2, 0));
    for (const l of shadowLights) {
      assert.ok(l.shadow.mapSize.x >= 1024, `${mapId}: high string preset must restore shadow.mapSize.x >= 1024`);
    }

    // Verify atmosphere / rain / stats / map-specific fixes
    mapData.updateAtmosphere(1.5, new THREE.Vector3(0, 2, 0), "high");
    if (mapId === "harbor") {
      assert.equal(typeof mapData.updateRain, "function");
      mapData.updateRain(0.016, 1.5, 0, 0);
      assert.ok(mapData.lights?.hemi && mapData.lights?.moon && mapData.lights?.warmFill, "harbor: must expose lights");
      const cs = mapData.group.getObjectByName("harbor_contact_shadows");
      assert.equal(cs?.material?.polygonOffset, true, "harbor_contact_shadows: expected polygonOffset=true");
      assert.equal(cs?.material?.polygonOffsetFactor, -2);
    }
    if (mapId === "biolab") {
      const sign = mapData.group.getObjectByName("biolab_signs_biolab");
      assert.ok(sign?.material instanceof THREE.MeshBasicMaterial, "biolab_signs_biolab must be MeshBasicMaterial");
      assert.equal(sign?.material?.polygonOffset, true, "biolab_signs_biolab: expected polygonOffset=true");
      assert.equal(sign?.material?.polygonOffsetFactor, -2);
      const cyanGlass = mapData.group.getObjectByName("inst_bio_core_bio_core_glass");
      assert.equal(cyanGlass?.material?.clearcoat, 0.9);
      assert.equal(cyanGlass?.material?.emissiveIntensity, 0.45);
      const shafts = mapData.group.getObjectByName("biolab_light_shafts");
      const bloom = mapData.group.getObjectByName("biolab_red_beacon_bloom");
      const bounce = mapData.group.getObjectByName("biolab_red_beacon_floor_bounce");
      mapData.applyQualityPreset("low");
      assert.equal(shafts?.visible, false, "biolab_light_shafts must hide on low");
      assert.equal(bloom?.material?.opacity, 0.24);
      assert.equal(bounce?.material?.opacity, 0.24);
      mapData.applyQualityPreset("high");
      assert.equal(shafts?.visible, true, "biolab_light_shafts must show on high");
      assert.equal(bloom?.material?.opacity, 0.42);
      assert.equal(bounce?.material?.opacity, 0.42);
      mapData.applyQualityPreset("low");
      mapData.setWarmupPassActive(true, "low");
      assert.equal(shafts?.visible, true, "biolab_light_shafts must show during warmup");
      mapData.setWarmupPassActive(false, "low");
      const steam0 = mapData.group.getObjectByName("biolab_steam_0_0");
      const steam1 = mapData.group.getObjectByName("biolab_steam_1_0");
      assert.ok(Number.isFinite(steam1?.userData?.steamPhase) && steam1.userData.steamPhase !== steam0?.userData?.steamPhase);
      mapData.applyQualityPreset("high");
      mapData.updateAtmosphere(1.0);
      const disp0 = steam0.position.y - steam0.userData.steamBaseY;
      const disp1 = steam1.position.y - steam1.userData.steamBaseY;
      const expectedDisp1 = ((1.0 * 0.32 + steam1.userData.steamPhase) % 1.0) * 0.55;
      assert.notEqual(disp0, disp1, "biolab steam must use distinct steamPhase");
      assert.ok(Math.abs(disp1 - expectedDisp1) < 1e-6, "biolab steam must compute cycle from userData.steamPhase");
    }
    if (mapId === "desert") {
      assert.ok(mapData.group.getObjectByName("desert_pit_dust_points"), "expected desert_pit_dust_points");
      assert.ok(mapData.group.getObjectByName("desert_pit_haze_puffs"), "expected desert_pit_haze_puffs");
      mapData.applyQualityPreset("low");
      assert.equal(mapData.fogDensity, 0.0088, "desert dynamic fogDensity getter on low");
      assert.equal(mapData.updateShadowCenter(new THREE.Vector3(100, 0, 100)), false, "desert updateShadowCenter returns false when shadowsActive=false");
      mapData.applyQualityPreset("high");
      assert.equal(mapData.fogDensity, 0.0074, "desert dynamic fogDensity getter on high");
      assert.equal(mapData.updateShadowCenter(new THREE.Vector3(100, 0, -100)), true);
      assert.equal(shadowLights[0].target.position.x, 26, "desert shadow target x clamped to 26");
      assert.equal(shadowLights[0].target.position.z, -24, "desert shadow target z clamped to -24");
      const dustPts = mapData.group.getObjectByName("desert_pit_dust_points");
      mapData.applyQualityPreset("medium");
      assert.equal(dustPts.geometry.drawRange.count, 170);
      mapData.setWarmupPassActive(true, "medium");
      assert.equal(dustPts.geometry.drawRange.count, 240);
      mapData.setWarmupPassActive(false, "medium");
    }
    if (mapId === "military") {
      assert.equal(typeof mapData.getQualityStats, "function");
      mapData.applyQualityPreset("low");
      assert.equal(mapData.fogDensity, QUALITY_PRESETS.low.fogDensity, "military dynamic fogDensity getter on low");
      const lowStats = mapData.getQualityStats();
      assert.equal(lowStats.dynamicShadowsActive, false);
      assert.equal(lowStats.sunCastShadow, true);
      assert.ok(lowStats.maxGrassCount > 0);
      assert.equal(lowStats.farTreeLodCount, 0);
      assert.equal(lowStats.slopeForestCount, 0);
      assert.equal(lowStats.bushesVisible, false);
      mapData.setWarmupPassActive(true, "low");
      const warmStats = mapData.getQualityStats();
      assert.ok(warmStats.farTreeLodCount > 0, "military warmup sets full farTreeLodCount");
      assert.ok(warmStats.slopeForestCount > 0, "military warmup sets full slopeForestCount");
      assert.equal(warmStats.grassCount, warmStats.maxGrassCount, "military warmup sets full grassCount");
      mapData.setWarmupPassActive(false, "low");
      mapData.applyQualityPreset("high");
      assert.equal(mapData.fogDensity, QUALITY_PRESETS.high.fogDensity, "military dynamic fogDensity getter on high");
      const highStats = mapData.getQualityStats();
      assert.equal(highStats.dynamicShadowsActive, true);
      assert.equal(highStats.bushesVisible, true);

      // Verify GLSL hooks for grass (no vMilWorldPos before project_vertex) & foliage (normal_fragment_begin + lights_fragment_end)
      const compileMockShader = (mat) => {
        const shader = {
          uniforms: {},
          vertexShader: "#include <common>\n#include <begin_vertex>\n#include <project_vertex>",
          fragmentShader: "#include <common>\n#include <normal_fragment_begin>\n#include <map_fragment>\n#include <roughnessmap_fragment>\n#include <lights_fragment_end>\n#include <fog_fragment>",
        };
        mat.onBeforeCompile(shader, renderer);
        return shader;
      };
      const weeds = mapData.group.getObjectByName("military_weeds");
      const grassShader = compileMockShader(weeds.material);
      const beginSection = grassShader.vertexShader.split("#include <begin_vertex>")[1].split("#include <project_vertex>")[0];
      assert.ok(!beginSection.includes("vMilWorldPos"), "military grass begin_vertex must not read uninitialized vMilWorldPos");
      assert.ok(grassShader.vertexShader.includes("vMilWorldPos = milFogWp.xyz"), "military project_vertex must assign vMilWorldPos");

      for (const folName of ["military_bushes", "military_broadleaf_crowns"]) {
        const fol = mapData.group.getObjectByName(folName);
        const folShader = compileMockShader(fol.material);
        assert.ok(folShader.fragmentShader.includes("folWorldUp"), `${folName}: missing normal_fragment_begin upward blend`);
        assert.ok(folShader.fragmentShader.includes("reflectedLight.directSpecular *= 0.03;"), `${folName}: missing directSpecular suppression`);
        assert.ok(folShader.fragmentShader.includes("reflectedLight.indirectSpecular *= 0.08;"), `${folName}: missing indirectSpecular suppression`);
      }
    }
  }
});
