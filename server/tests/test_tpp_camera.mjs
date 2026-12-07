import test from "node:test";
import assert from "node:assert/strict";
import { createTppCameraController, TPP_CONFIG } from "../../public/js/tpp_camera.js";

class Vec3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
  length() { return Math.hypot(this.x, this.y, this.z); }
  multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  normalize() { const l = this.length() || 1; return this.multiplyScalar(1 / l); }
  addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
  applyEuler(e) {
    const cy = Math.cos(e.y), sy = Math.sin(e.y);
    const cp = Math.cos(e.x), sp = Math.sin(e.x);
    this.x = -cp * sy;
    this.y = sp;
    this.z = -cp * cy;
    return this;
  }
}
class Euler { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
const FakeThree = { Vector3: Vec3, Euler, MathUtils: { lerp: (a, b, t) => a + (b - a) * t, damp: (a, b, l, dt) => a + (b - a) * (1 - Math.exp(-l * dt)) } };

test("TPP camera toggles FPP/TPP, swaps shoulder, and clamps spring-arm on wall hit", () => {
  const ctrl = createTppCameraController({ THREE: FakeThree });
  assert.equal(ctrl.getState().viewMode, "FPP");
  assert.equal(ctrl.toggleViewMode(), "TPP");
  assert.equal(ctrl.toggleShoulder(), -1);
  assert.equal(ctrl.toggleShoulder(), 1);

  const cam = { position: new Vec3(), lookAt() {} };
  const wallCollision = { raycastShot: () => ({ dist: 1.1 }) };
  for (let i = 0; i < 40; i++) {
    ctrl.update(0.016, { P: new Vec3(0, 0, 0), yaw: 0, pitch: 0, eyeHeight: 1.6, activeCollision: wallCollision, cam });
  }
  const st = ctrl.getState();
  assert.ok(st.blendT > 0.95);
  assert.ok(st.currentDist <= 1.1 - TPP_CONFIG.collisionPadding + 0.15);
  assert.equal(ctrl.toggleViewMode(), "FPP");
});

