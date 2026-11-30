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

    const res = computeRoomPreviewPlacement({ mapId });
    const dx = res.podiumPos.x - res.camPos.x;
    const dz = res.podiumPos.z - res.camPos.z;
    const distHoriz = Math.hypot(dx, dz);

    assert.equal(preset.fovDeg, 38, `${mapId} portrait preset should use crisp 38 deg FOV`);
    assert.equal(res.fovDeg, 38);
    assert.ok(distHoriz >= 2.2 && distHoriz <= 4.5, `Expected crisp portrait framing distance 2.2..4.5m, got ${distHoriz}`);
    assert.equal(res.podiumPos.y, 0, "Podium base must rest flat on ground y=0");
    assert.ok(res.podiumScreenLeftBias < -0.5, "Stage should bias character left of camera center line");
    assert.ok(res.facingYaw !== undefined && Number.isFinite(res.facingYaw));
  }

  // Unhappy path: invalid/null input falls back cleanly to military
  const fb = computeRoomPreviewPlacement({ mapId: "<bad>", fovDeg: Number.NaN });
  assert.equal(fb.mapId, "military");
  assert.equal(fb.fovDeg, 38);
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

test("stepShowcaseAvatar prefers showcase_idle clip with full hand-to-hand rifle alignment and showcase material", () => {
  const makeVec = (x = 0, y = 0, z = 0) => ({
    x,
    y,
    z,
    set(nx, ny, nz) { this.x = nx; this.y = ny; this.z = nz; return this; },
    copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; },
    clone() { return makeVec(this.x, this.y, this.z); },
    setScalar(s) { return this.set(s, s, s); },
    multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; },
    addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; },
    subVectors(a, b) { this.x = a.x - b.x; this.y = a.y - b.y; this.z = a.z - b.z; return this; },
    lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; },
    normalize() {
      const l = Math.hypot(this.x, this.y, this.z) || 1;
      this.x /= l; this.y /= l; this.z /= l;
      return this;
    },
    applyQuaternion() { return this; },
  });
  const makeQuat = () => ({
    x: 0, y: 0, z: 0, w: 1,
    set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; },
    copy(q) { this.x = q.x; this.y = q.y; this.z = q.z; this.w = q.w; return this; },
    invert() { return this; },
    multiply() { return this; },
    setFromRotationMatrix() { return this; },
  });
  let capturedTarget = null;
  const makeNode = (name = "", worldPos = null) => {
    const n = {
      name,
      children: [],
      position: makeVec(),
      rotation: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
      scale: makeVec(1, 1, 1),
      quaternion: makeQuat(),
      userData: {},
      layers: { set() {} },
      add(...items) { for (const it of items) { it.parent = n; n.children.push(it); } },
      remove(it) { n.children = n.children.filter((c) => c !== it); },
      traverse(fn) { fn(n); for (const c of n.children) c.traverse(fn); },
      getObjectByName(q) {
        if (n.name === q) return n;
        for (const c of n.children) { const r = c.getObjectByName(q); if (r) return r; }
        return null;
      },
      getWorldPosition(out) {
        if (worldPos) out.copy(worldPos);
        else out.copy(n.position);
        return out;
      },
      getWorldQuaternion(out) { return out.set(0, 0, 0, 1); },
      updateWorldMatrix() {},
      updateMatrixWorld() {},
      clone(recursive = true) {
        const copy = makeNode(n.name, worldPos);
        copy.isMesh = n.isMesh;
        copy.isSkinnedMesh = n.isSkinnedMesh;
        copy.material = n.material;
        if (recursive) for (const c of n.children) copy.add(c.clone(true));
        return copy;
      },
    };
    return n;
  };
  const THREE = {
    Vector3: function () { return makeVec(); },
    Quaternion: function () { return makeQuat(); },
    Matrix4: function () {
      return {
        lookAt(eye, target) {
          capturedTarget = makeVec(target.x, target.y, target.z);
        },
      };
    },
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
    AnimationMixer: function () {
      return {
        clipAction(clip) {
          const act = { _weight: 0, setLoop() {}, setEffectiveWeight(w) { act._weight = w; }, play() {} };
          return act;
        },
        update() {},
      };
    },
    LoopRepeat: 2201,
    LoopOnce: 2200,
    MathUtils: { lerp: (a, b, t) => a + (b - a) * t },
  };
  const prevDoc = globalThis.document;
  globalThis.document = { createElement: () => ({ width: 64, height: 32, getContext: () => ({ clearRect() {}, fillRect() {}, strokeRect() {}, fillText() {} }) }) };
  try {
    const proto = makeNode("root");
    const skinned = makeNode("FSB_Soldier");
    skinned.isMesh = true;
    skinned.isSkinnedMesh = true;
    skinned.material = { name: "base" };
    const rh = makeNode("mixamorigRightHand", makeVec(0.10, 1.24, -0.25));
    const lh = makeNode("mixamorigLeftHand", makeVec(-0.14, 1.08, -0.35));
    const wm = makeNode("weapon_mount", makeVec(0.10, 1.24, -0.25));
    rh.add(wm);
    proto.add(skinned, rh, lh);
    const bodyMats = { ally: { name: "allyMat" }, enemy: { name: "enemyMat" }, showcase: { name: "showcaseMat" } };
    const mgr = createRemotePlayersManager({
      THREE,
      scene: new THREE.Group(),
      net: { clockOffsetMs: 0 },
      TEAM_META,
      FLAG,
      INTERP_DELAY_MS: 0,
      remoteMuzFlashGeo: {},
      remoteMuzFlashMat: {},
      getPrototypes: () => ({
        soldierProto: proto,
        soldierAnimations: [{ name: "idle", duration: 1 }, { name: "showcase_idle", duration: 3 }],
        m416WorldProto: makeNode("m416"),
        resolvedCharacterId: "swat",
      }),
      getSoldierBodyMats: () => bodyMats,
      getTeamAccentMats: () => ({ ally: {}, enemy: {} }),
      getMatchMeta: () => ({ currentMode: "TDM", meTeam: "A" }),
    });
    const hostGroup = new THREE.Group();
    const sc = mgr.createShowcaseAvatar(hostGroup, { characterId: "swat", weaponId: "m416" });

    assert.equal(sc.relation, "showcase");
    assert.equal(sc.rig.bodyMeshes[0].material, bodyMats.showcase, "Showcase avatar must use dedicated low-fog showcase material");
    assert.equal(sc.rig.actions.showcase_idle._weight, 1, "Must activate showcase_idle clip when available");
    assert.equal(sc.rig.actions.idle._weight, 0, "Combat idle weight must stay 0 while showcase_idle is active");

    // Verify 100% hand-to-hand aim vector (handWeight = 1.0 -> pure lh - rh diagonal low-ready direction, not blended with forward)
    const expectedDir = makeVec(-0.24, -0.16, -0.10).normalize();
    assert.ok(capturedTarget, "alignRigWeaponToHands must align lookAt target");
    assert.ok(
      Math.abs(capturedTarget.x - expectedDir.x) < 1e-4 &&
        Math.abs(capturedTarget.y - expectedDir.y) < 1e-4 &&
        Math.abs(capturedTarget.z - expectedDir.z) < 1e-4,
      `Expected pure diagonal hand dir, got ${JSON.stringify(capturedTarget)} vs ${JSON.stringify(expectedDir)}`,
    );

    // Fallback check: skinned rig without showcase_idle still plays idle cleanly
    const protoNoSc = makeNode("root2");
    const fbSkin = makeNode("FSB_Soldier");
    fbSkin.isMesh = true;
    fbSkin.isSkinnedMesh = true;
    fbSkin.material = { name: "base2" };
    protoNoSc.add(fbSkin, makeNode("weapon_mount"));
    const mgrFallback = createRemotePlayersManager({
      THREE,
      scene: new THREE.Group(),
      net: { clockOffsetMs: 0 },
      TEAM_META,
      FLAG,
      INTERP_DELAY_MS: 0,
      remoteMuzFlashGeo: {},
      remoteMuzFlashMat: {},
      getPrototypes: () => ({
        soldierProto: protoNoSc,
        soldierAnimations: [{ name: "idle", duration: 1 }],
        m416WorldProto: makeNode("m416"),
        resolvedCharacterId: "swat",
      }),
      getSoldierBodyMats: () => ({ ally: bodyMats.ally, enemy: bodyMats.enemy }),
      getTeamAccentMats: () => ({ ally: {}, enemy: {} }),
      getMatchMeta: () => ({ currentMode: "TDM", meTeam: "A" }),
    });
    const scFb = mgrFallback.createShowcaseAvatar(hostGroup, { characterId: "swat", weaponId: "m416" });
    assert.equal(scFb.rig.actions.idle._weight, 1);
  } finally {
    globalThis.document = prevDoc;
  }
});
