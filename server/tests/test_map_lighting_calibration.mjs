import test from "node:test";
import assert from "node:assert/strict";
import { hydrateMapRuntimeHooks } from "../../public/js/map_runtime_hooks.js";

function makeMockThree() {
  class Vec3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
    clone() { return new Vec3(this.x, this.y, this.z); }
    normalize() { const l = Math.hypot(this.x, this.y, this.z) || 1; this.x /= l; this.y /= l; this.z /= l; return this; }
    multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  }
  class BaseObj {
    constructor() {
      this.children = [];
      this.position = new Vec3();
      this.scale = new Vec3(1, 1, 1);
      this.layers = { enableAll() {} };
      this.userData = {};
    }
    add(...objs) { this.children.push(...objs); }
    traverse(fn) { fn(this); for (const c of this.children) if (c && c.traverse) c.traverse(fn); }
    updateMatrix() {}
    updateMatrixWorld() {}
  }
  class Light extends BaseObj {
    constructor(color, intensity) { super(); this.isLight = true; this.color = color; this.intensity = intensity; }
  }
  class AmbientLight extends Light { constructor(c, i) { super(c, i); this.isAmbientLight = true; } }
  class HemisphereLight extends Light { constructor(s, g, i) { super(s, i); this.ground = g; this.isHemisphereLight = true; } }
  class DirectionalLight extends Light {
    constructor(c, i) {
      super(c, i);
      this.isDirectionalLight = true;
      this.target = new BaseObj();
      this.shadow = { mapSize: { width: 512, height: 512, set(w, h) { this.width = w; this.height = h; } }, camera: { near: 1, far: 50, left: -10, right: 10, top: 10, bottom: -10, updateProjectionMatrix() {} } };
    }
  }
  class PointLight extends Light { constructor(c, i, d, dec) { super(c, i); this.distance = d; this.decay = dec; this.isPointLight = true; } }
  class Mesh extends BaseObj { constructor(g, m) { super(); this.isMesh = true; this.geometry = g; this.material = m; } }
  class Points extends BaseObj { constructor(g, m) { super(); this.geometry = g; this.material = m; } }
  class Color { constructor(v) { this.v = v; } }
  class Vector4 { constructor(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; } }
  class BufferGeometry { setAttribute() {} }
  class BufferAttribute {}
  class DataTexture { constructor(d, w, h) { this.data = d; this.w = w; this.h = h; } }
  class ShaderMaterial { constructor(o) { Object.assign(this, o); } }
  class MeshBasicMaterial { constructor(o) { Object.assign(this, o); } }
  class PointsMaterial { constructor(o) { Object.assign(this, o); } }
  class SphereGeometry {}
  class PlaneGeometry {}
  return {
    Group: BaseObj,
    Vector3: Vec3,
    Vector4,
    Color,
    AmbientLight,
    HemisphereLight,
    DirectionalLight,
    PointLight,
    Mesh,
    Points,
    BufferGeometry,
    BufferAttribute,
    DataTexture,
    ShaderMaterial,
    MeshBasicMaterial,
    PointsMaterial,
    SphereGeometry,
    PlaneGeometry,
    BackSide: 1,
    RGBAFormat: 1023,
    RepeatWrapping: 1000,
    LinearMipmapLinearFilter: 1008,
    LinearFilter: 1006,
    NoColorSpace: "",
  };
}

test("Desert and Biolab hydrate with calibrated bright physical lighting", async () => {
  const THREE = makeMockThree();

  const desertGroup = new THREE.Group();
  await hydrateMapRuntimeHooks({
    THREE,
    renderer: {},
    group: desertGroup,
    mapId: "desert",
    meta: { lights: { hemi: { intensity: 0.78 }, dir: { intensity: 1.05 } } },
    texturesMap: {},
    instancedMap: {},
    staticMap: {},
    managedTextures: [],
    initialPreset: "medium",
    deferEnvMap: true,
  });
  const dAmb = desertGroup.children.find((c) => c.isAmbientLight);
  const dHemi = desertGroup.children.find((c) => c.isHemisphereLight);
  const dDir = desertGroup.children.find((c) => c.isDirectionalLight);
  assert.ok(dAmb && dAmb.intensity >= 0.8, "Desert needs warm AmbientLight >= 0.8");
  assert.ok(dHemi && dHemi.intensity >= 1.5, "Desert HemisphereLight must use physical scaling (>= 1.5)");
  assert.ok(dDir && dDir.intensity >= 3.0, "Desert DirectionalLight sun must be >= 3.0");

  const biolabGroup = new THREE.Group();
  await hydrateMapRuntimeHooks({
    THREE,
    renderer: {},
    group: biolabGroup,
    mapId: "biolab",
    meta: { lights: { hemi: { intensity: 0.85 }, dir: { intensity: 0.96 }, points: [{ id: "p1", color: 0x88e0ff, pos: [0, 3, 0], intensity: 2.0, distance: 18 }] } },
    texturesMap: {},
    instancedMap: {},
    staticMap: {},
    managedTextures: [],
    initialPreset: "medium",
    deferEnvMap: true,
  });
  const bAmb = biolabGroup.children.find((c) => c.isAmbientLight);
  const bHemi = biolabGroup.children.find((c) => c.isHemisphereLight);
  const bPt = biolabGroup.children.find((c) => c.isPointLight);
  assert.ok(bAmb && bAmb.intensity >= 0.95, "Biolab AmbientLight should be >= 0.95");
  assert.ok(bHemi && bHemi.intensity >= 2.0, "Biolab HemisphereLight should be >= 2.0");
  assert.ok(bPt && bPt.intensity >= 15.0, "Biolab corridor PointLight should be boosted (>= 15)");
});
