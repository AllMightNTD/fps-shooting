import test from "node:test";
import assert from "node:assert/strict";

import {
  ROOM_PREVIEW_STAGE_PRESETS,
  computeRoomPreviewPlacement,
} from "../../public/js/room_preview_math.js";

test("computeRoomPreviewPlacement positions podium cleanly in front-left of camera for military and harbor", () => {
  for (const mapId of ["military", "harbor"]) {
    const preset = ROOM_PREVIEW_STAGE_PRESETS[mapId];
    assert.ok(preset, `Missing room preview preset for ${mapId}`);

    const res = computeRoomPreviewPlacement({ mapId, fovDeg: 52 });
    const dx = res.podiumPos.x - res.camPos.x;
    const dz = res.podiumPos.z - res.camPos.z;
    const distHoriz = Math.hypot(dx, dz);

    assert.ok(distHoriz >= 2.2 && distHoriz <= 4.5, `Expected crisp portrait framing distance 2.2..4.5m, got ${distHoriz}`);
    assert.equal(res.podiumPos.y, 0, "Podium base must rest flat on ground y=0");
    assert.ok(res.podiumScreenLeftBias < -0.5, "Stage should bias character left of camera center line");
    assert.ok(res.facingYaw !== undefined && Number.isFinite(res.facingYaw));
  }

  // Unhappy path: invalid/null input falls back cleanly to military
  const fb = computeRoomPreviewPlacement({ mapId: "<bad>", fovDeg: Number.NaN });
  assert.equal(fb.mapId, "military");
  assert.equal(fb.fovDeg, 52);
});

import { createRemotePlayersManager } from "../../public/js/remote_players.js";
import { FLAG, TEAM_META } from "../weapons.js";

test("createShowcaseAvatar and stepShowcaseAvatar reuse idle pose without mutating remotePlayers roster", () => {
  const calls = { mixerUpdated: 0, built: 0 };
  const makeVec = () => ({
    x: 0, y: 0, z: 0,
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; },
    copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; },
    setScalar(s) { return this.set(s, s, s); },
    addScaledVector() { return this; },
    subVectors() { return this; },
    lengthSq() { return 1; },
    normalize() { return this; },
    applyQuaternion() { return this; },
  });
  const makeNode = (name = "") => {
    const n = {
      name,
      children: [],
      position: makeVec(),
      rotation: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
      scale: makeVec().set(1, 1, 1),
      quaternion: { x: 0, y: 0, z: 0, w: 1, copy() { return this; }, invert() { return this; }, multiply() { return this; }, setFromRotationMatrix() { return this; } },
      layers: { set() {} },
      add(...items) { for (const it of items) { it.parent = n; n.children.push(it); } },
      remove(it) { n.children = n.children.filter((c) => c !== it); },
      traverse(fn) { fn(n); for (const c of n.children) c.traverse(fn); },
      getObjectByName(q) {
        if (n.name === q) return n;
        for (const c of n.children) { const r = c.getObjectByName(q); if (r) return r; }
        return null;
      },
      clone(recursive = true) {
        const copy = makeNode(n.name);
        if (recursive) {
          for (const c of n.children) copy.add(c.clone(true));
        }
        return copy;
      },
      updateMatrixWorld() {},
    };
    return n;
  };
  const THREE = {
    Vector3: function () { return makeVec(); },
    Quaternion: function () { return makeNode().quaternion; },
    Matrix4: function () { return { lookAt() {} }; },
    Group: function () { return makeNode("group"); },
    Object3D: function () { return makeNode("obj"); },
    Mesh: function (g, m) { const n = makeNode("mesh"); n.isMesh = true; n.geometry = g; n.material = m; return n; },
    BoxGeometry: function () { return {}; },
    SphereGeometry: function () { return {}; },
    MeshBasicMaterial: function (o) { return o || {}; },
    MeshStandardMaterial: function (o) { return o || {}; },
    Sprite: function () { return makeNode("sprite"); },
    SpriteMaterial: function () { return {}; },
    CanvasTexture: function () { return {}; },
    AnimationMixer: function () { return { clipAction() { return { setLoop() {}, setEffectiveWeight() {}, play() {} }; }, update() { calls.mixerUpdated++; } }; },
    LoopRepeat: 2201,
    LoopOnce: 2200,
    MathUtils: { lerp: (a, b, t) => a + (b - a) * t },
  };
  const scene = new THREE.Group();
  const prevDoc = globalThis.document;
  globalThis.document = { createElement: () => ({ width: 64, height: 32, getContext: () => ({ clearRect() {}, fillRect() {}, strokeRect() {}, fillText() {} }) }) };
  try {
    const proto = makeNode("root");
    const wm = makeNode("weapon_mount");
    proto.add(wm);
    const mgr = createRemotePlayersManager({
      THREE,
      scene,
      net: { clockOffsetMs: 0 },
      TEAM_META,
      FLAG,
      INTERP_DELAY_MS: 0,
      remoteMuzFlashGeo: {},
      remoteMuzFlashMat: {},
      getPrototypes: () => {
        calls.built++;
        return { soldierProto: proto, soldierAnimations: [], m416WorldProto: makeNode("m416"), resolvedCharacterId: "swat" };
      },
      getTeamAccentMats: () => ({ ally: {}, enemy: {} }),
      getMatchMeta: () => ({ currentMode: "TDM", meTeam: "A" }),
    });
    const hostGroup = new THREE.Group();
    const sc = mgr.createShowcaseAvatar(hostGroup, { characterId: "female", weaponId: "m416" });
    assert.equal(mgr.remotePlayers.size, 0, "Showcase must NOT pollute remotePlayers match map");
    assert.ok(hostGroup.children.includes(sc.container));
    mgr.stepShowcaseAvatar(sc, 0.016);
    assert.equal(sc.m416Mesh.visible, true);
    assert.ok(calls.built >= 1);
  } finally {
    globalThis.document = prevDoc;
  }
});
