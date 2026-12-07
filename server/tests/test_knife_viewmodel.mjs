import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const PUBLIC_JS_DIR = path.resolve("public/js");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("/js/")) {
      return { shortCircuit: true, url: pathToFileURL(path.join(PUBLIC_JS_DIR, specifier.slice(4))).href };
    }
    return nextResolve(specifier, context);
  },
});

const { createKnifeViewmodelController } = await import("../../public/js/knife_viewmodel.js");
const { DEFAULT_BIND, createSettingsStore } = await import("../../public/js/settings.js");
const { createSkinnedArmsController } = await import("../../public/js/arm_rig.js");

test("Knife settings bind slot4 (Digit4) and inspect (KeyF) cleanly", () => {
  assert.deepEqual(DEFAULT_BIND.slot4, ["Digit4"]);
  assert.deepEqual(DEFAULT_BIND.inspect, ["KeyF"]);
  const store = createSettingsStore();
  assert.deepEqual(store.getBindings().inspect, ["KeyF"]);
});

test("createKnifeViewmodelController plays draw, LMB/RMB combos, inspect cancel & returns socket poses", () => {
  const events = [];
  class Vec3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  }
  class Quat {
    constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; }
    set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }
    copy(q) { this.x = q.x; this.y = q.y; this.z = q.z; this.w = q.w; return this; }
  }
  const makeNode = (name, x = 0, y = 0, z = -0.3) => ({
    name,
    position: new Vec3(x, y, z),
    rotation: { x: 0, y: 0, z: 0 },
    quaternion: new Quat(),
    getWorldPosition(out) { return out.copy(this.position); },
    getWorldQuaternion(out) { return out.copy(this.quaternion); },
  });
  const nodes = {
    knife_left_socket: makeNode("knife_left_socket", -0.16, -0.12, -0.30),
    knife_right_socket: makeNode("knife_right_socket", 0.15, -0.11, -0.32),
    blade_base: makeNode("blade_base", 0.14, -0.05, -0.32),
    blade_tip: makeNode("blade_tip", 0.02, 0.02, -0.36),
  };
  const root = {
    position: new Vec3(0, 0, 0),
    rotation: { x: 0, y: 0, z: 0 },
    getObjectByName: (n) => nodes[n] || null,
    updateMatrixWorld() {},
    add() {},
  };

  class FakeAction {
    constructor(clip) { this._clip = clip; }
    getClip() { return this._clip; }
    reset() { return this; }
    setLoop(loop) { this.loop = loop; return this; }
    setEffectiveWeight(w) { this.weight = w; return this; }
    fadeIn() { return this; }
    fadeOut() { return this; }
    play() { events.push(`play:${this._clip.name}`); return this; }
  }
  const listeners = [];
  class FakeMixer {
    clipAction(clip) { return new FakeAction(clip); }
    addEventListener(type, fn) { listeners.push({ type, fn }); }
    update() {}
  }
  const FakeThree = {
    Vector3: Vec3,
    Quaternion: Quat,
    AnimationMixer: FakeMixer,
    BufferGeometry: class { setAttribute() {} computeBoundingSphere() {} },
    BufferAttribute: class {},
    MeshBasicMaterial: class {},
    Mesh: class { constructor() { this.layers = { set() {} }; this.visible = false; this.frustumCulled = false; } },
    AdditiveBlending: 2,
    DoubleSide: 2,
    LoopOnce: 2200,
    LoopRepeat: 2201,
  };
  const clips = ["idle", "slash1", "slash2", "stab1", "stab2", "draw", "inspect"].map((name) => ({ name, duration: 0.6 }));

  const ctrl = createKnifeViewmodelController(root, clips, FakeThree, { viewLayer: 1 });
  assert.equal(ctrl.ready, true);
  assert.deepEqual(ctrl.getClipNames(), ["idle", "slash1", "slash2", "stab1", "stab2", "draw", "inspect"]);

  ctrl.playDraw();
  assert.equal(ctrl.getActiveClipName(), "draw");
  ctrl.playInspect();
  assert.equal(ctrl.getActiveClipName(), "inspect");
  ctrl.playAttack("light", 0);
  assert.equal(ctrl.getActiveClipName(), "slash1");
  ctrl.playAttack("light", 1);
  assert.equal(ctrl.getActiveClipName(), "slash2");
  ctrl.playAttack("heavy", 0);
  assert.equal(ctrl.getActiveClipName(), "stab1");
  ctrl.playAttack("heavy", 1);
  assert.equal(ctrl.getActiveClipName(), "stab2");

  const lp = new Vec3(), lq = new Quat(), rp = new Vec3(), rq = new Quat();
  ctrl.update(0.016, { active: true, mvRatio: 0.8, isSprinting: false });
  assert.equal(ctrl.getSocketWorldTransforms(lp, lq, rp, rq), true);
  assert.ok(rp.x > 0.1 && lp.x < -0.1);

  listeners[0].fn({ action: { getClip: () => ({ name: "stab2" }) } });
  assert.equal(ctrl.getActiveClipName(), "idle");
});

test("arm_rig.js includes knife clenched finger grip profile cleanly", async () => {
  const src = await import("node:fs/promises").then((fs) => fs.readFile("public/js/arm_rig.js", "utf8"));
  assert.match(src, /\n\s*knife:\s*Object\.freeze\(/);
  assert.equal(typeof createSkinnedArmsController, "function");
});

