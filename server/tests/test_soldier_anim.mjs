/**
 * AAA unit & integration tests (Happy & Unhappy paths) for:
 * - public/js/skinned_clone.js (independent Skeleton cloning, Mixamo/AccuRIG bone resolution, 4-state selector)
 * - public/js/remote_players.js (SkinnedMesh AnimationMixer crossfade, bone-attached hitboxes, legacy fallback)
 * - model/assets/fsb_ready_for_rig.glb (preprocessed FSB operator geometry, scale, 1024px textures, no Draco)
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CROUCH_DIR_KEYS,
  SOLDIER_BONE_ALIASES,
  cloneSkinnedHierarchy,
  computeCrouchDirectionalWeights,
  decodeMoveIntentFromFlags,
  findSoldierClip,
  hasSkinnedMesh,
  resolveRigBone,
  selectSoldierAnimState,
  stepNormalizedActionWeights,
} from "../../public/js/skinned_clone.js";
import { createRemotePlayersManager } from "../../public/js/remote_players.js";
import { computeRecoilModifiers } from "../../public/js/recoil.js";
import { FLAG, TEAM_META, computeWeaponSpread, getMoveSpeedMultiplier } from "../weapons.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

// Lightweight Three.js mock sufficient to exercise cloneSkinnedHierarchy & createRemotePlayersManager
function createMockThree() {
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
    setScalar(s) {
      return this.set(s, s, s);
    }
    copy(v) {
      return this.set(v.x, v.y, v.z);
    }
    clone() {
      return new Vector3(this.x, this.y, this.z);
    }
  }

  class Matrix4 {
    constructor(tag = "I") {
      this.tag = tag;
    }
    clone() {
      return new Matrix4(this.tag);
    }
  }

  class Object3D {
    constructor(name = "") {
      this.name = name;
      this.children = [];
      this.parent = null;
      this.position = new Vector3();
      this.rotation = new Vector3();
      this.scale = new Vector3(1, 1, 1);
      this.visible = true;
      this.userData = {};
      this.layers = { set() {} };
    }
    add(...objs) {
      for (const o of objs) {
        o.parent = this;
        this.children.push(o);
      }
      return this;
    }
    remove(o) {
      const i = this.children.indexOf(o);
      if (i !== -1) this.children.splice(i, 1);
      o.parent = null;
    }
    traverse(fn) {
      fn(this);
      for (const c of this.children) c.traverse(fn);
    }
    getObjectByName(name) {
      if (this.name === name) return this;
      for (const c of this.children) {
        const hit = c.getObjectByName(name);
        if (hit) return hit;
      }
      return null;
    }
    getWorldPosition(target) {
      return target.copy(this.position);
    }
    worldToLocal(v) {
      return v;
    }
    clone(recursive = true) {
      const copy = new this.constructor();
      copy.name = this.name;
      copy.position.copy(this.position);
      copy.rotation.copy(this.rotation);
      copy.scale.copy(this.scale);
      copy.isMesh = this.isMesh;
      copy.isSkinnedMesh = this.isSkinnedMesh;
      copy.isBone = this.isBone;
      copy.material = this.material;
      copy.skeleton = this.skeleton;
      copy.bindMatrix = this.bindMatrix ? this.bindMatrix.clone() : undefined;
      if (recursive) {
        for (const c of this.children) copy.add(c.clone(true));
      }
      return copy;
    }
  }

  class Group extends Object3D {}
  class Bone extends Object3D {
    constructor(name = "") {
      super(name);
      this.isBone = true;
    }
  }
  class Mesh extends Object3D {
    constructor(geo, mat) {
      super("");
      this.isMesh = true;
      this.geometry = geo;
      this.material = mat;
    }
  }
  class SkinnedMesh extends Mesh {
    constructor(geo, mat) {
      super(geo, mat);
      this.isSkinnedMesh = true;
      this.bindMatrix = new Matrix4("bind");
      this.skeleton = null;
    }
    bind(skeleton, bindMatrix) {
      this.skeleton = skeleton;
      this.bindMatrix = bindMatrix;
    }
  }
  class Skeleton {
    constructor(bones, boneInverses) {
      this.bones = bones;
      this.boneInverses = boneInverses;
    }
  }
  class Action {
    constructor(clip) {
      this.clip = clip;
      this.loop = null;
      this.clampWhenFinished = false;
      this.playing = false;
      this.enabled = true;
      this.time = 0;
      this.timeScale = 1;
      this.weight = 1;
      this.crossFadedTo = [];
    }
    setLoop(mode) {
      this.loop = mode;
      return this;
    }
    reset() {
      this.time = 0;
      return this;
    }
    setEffectiveWeight(w) {
      this.weight = w;
      return this;
    }
    setEffectiveTimeScale(s) {
      this.timeScale = s;
      return this;
    }
    play() {
      this.playing = true;
      return this;
    }
    stop() {
      this.playing = false;
      return this;
    }
    isRunning() {
      return this.playing;
    }
    crossFadeTo(other, dur) {
      this.crossFadedTo.push({ to: other.clip.name, dur });
    }
  }
  class AnimationMixer {
    constructor(root) {
      this.root = root;
      this.updatedDt = 0;
      this.actions = new Map();
    }
    clipAction(clip) {
      if (!this.actions.has(clip.name)) this.actions.set(clip.name, new Action(clip));
      return this.actions.get(clip.name);
    }
    update(dt) {
      this.updatedDt += dt;
    }
  }
  class Material {
    constructor(opts = {}) {
      Object.assign(this, opts);
    }
  }
  class Geometry {
    constructor(...args) {
      this.args = args;
    }
  }
  class Sprite extends Object3D {
    constructor(mat) {
      super("sprite");
      this.material = mat;
    }
  }

  return {
    Vector3,
    Matrix4,
    Object3D,
    Group,
    Bone,
    Mesh,
    SkinnedMesh,
    Skeleton,
    AnimationMixer,
    MeshBasicMaterial: Material,
    MeshStandardMaterial: Material,
    SpriteMaterial: Material,
    CanvasTexture: Material,
    Geometry,
    BoxGeometry: Geometry,
    SphereGeometry: Geometry,
    Sprite,
    LoopOnce: 2200,
    LoopRepeat: 2201,
    MathUtils: {
      lerp: (a, b, t) => a + (b - a) * t,
    },
  };
}

function buildMockSkinnedSoldierProto(THREE) {
  const root = new THREE.Group("soldier_root");
  const hips = new THREE.Bone("mixamorig:Hips");
  const spine = new THREE.Bone("mixamorig:Spine2");
  const head = new THREE.Bone("mixamorig:Head");
  const rightHand = new THREE.Bone("mixamorig:RightHand");
  const weaponMount = new THREE.Object3D("weapon_mount");
  const leftUpLeg = new THREE.Bone("mixamorig:LeftUpLeg");
  const rightUpLeg = new THREE.Bone("mixamorig:RightUpLeg");

  rightHand.add(weaponMount);
  spine.add(head, rightHand);
  hips.add(spine, leftUpLeg, rightUpLeg);

  const skinMesh = new THREE.SkinnedMesh(new THREE.Geometry(), { name: "FSB_Operator_PBR" });
  skinMesh.name = "FSB_Soldier";
  const bones = [hips, spine, head, rightHand, leftUpLeg, rightUpLeg];
  const inverses = bones.map((_, idx) => new THREE.Matrix4(`inv_${idx}`));
  skinMesh.bind(new THREE.Skeleton(bones, inverses), new THREE.Matrix4("bind"));

  const teamPatch = new THREE.Mesh(new THREE.Geometry(), { name: "TeamColor" });
  teamPatch.name = "head_team_iff";
  head.add(teamPatch);

  root.add(hips, skinMesh);
  return root;
}

test("selectSoldierAnimState enforces FPS priority dead > jump > prone_move/prone > crouch_move/crouch > run > idle", () => {
  // Arrange & Act & Assert
  assert.equal(selectSoldierAnimState({ alive: false, mv: 1, flags: FLAG.AIR | FLAG.PRONE, FLAG }), "dead");
  assert.equal(selectSoldierAnimState({ alive: true, mv: 1.2, flags: FLAG.AIR | FLAG.PRONE | FLAG.CROUCH, FLAG }), "jump");
  assert.equal(selectSoldierAnimState({ alive: true, mv: 0.5, flags: FLAG.PRONE, FLAG }), "prone_move");
  assert.equal(selectSoldierAnimState({ alive: true, mv: 0.02, flags: FLAG.PRONE, FLAG }), "prone");
  assert.equal(selectSoldierAnimState({ alive: true, mv: 0.65, flags: FLAG.CROUCH, FLAG }), "crouch_move");
  assert.equal(selectSoldierAnimState({ alive: true, mv: 0.02, flags: FLAG.CROUCH, FLAG }), "crouch");
  assert.equal(selectSoldierAnimState({ alive: true, mv: 0.45, flags: 0, FLAG }), "run");
  assert.equal(selectSoldierAnimState({ alive: true, mv: 0.02, flags: 0, FLAG }), "idle");
  // Unhappy path: omitted parameters default cleanly to idle
  assert.equal(selectSoldierAnimState(), "idle");
});

test("FLAG.PRONE lowers move speed, weapon spread, and M416 recoil cleanly", () => {
  // Arrange & Act & Assert
  assert.equal(getMoveSpeedMultiplier(FLAG.PRONE), 0.3);
  assert.ok(computeWeaponSpread("m416", FLAG.PRONE) < computeWeaponSpread("m416", FLAG.CROUCH));
  const proneMod = computeRecoilModifiers({ prone: true, ads: false, grounded: true });
  const crouchMod = computeRecoilModifiers({ crouched: true, ads: false, grounded: true });
  assert.equal(proneMod.vertical, 0.65);
  assert.ok(proneMod.vertical < crouchMod.vertical);
});

test("findSoldierClip matches exact, case-insensitive, and Mixamo-style names without confusing prone vs prone_move", () => {
  // Arrange
  const clips = [
    { name: "Rifle_Idle" },
    { name: "run" },
    { name: "Crouch Idle" },
    { name: "Jump_Air" },
    { name: "prone_move" },
    { name: "prone" },
  ];

  // Act & Assert
  assert.equal(findSoldierClip(clips, "run").name, "run");
  assert.equal(findSoldierClip(clips, "idle").name, "Rifle_Idle");
  assert.equal(findSoldierClip(clips, "crouch").name, "Crouch Idle");
  assert.equal(findSoldierClip(clips, "jump").name, "Jump_Air");
  assert.equal(findSoldierClip(clips, "prone").name, "prone");
  assert.equal(findSoldierClip(clips, "prone_move").name, "prone_move");
  // Unhappy path: when only prone_move exists, searching 'prone' must NOT mismatch 'prone_move', and 'showcase_idle' must NOT match 'idle'
  assert.equal(findSoldierClip([{ name: "prone_move" }], "prone"), null);
  assert.equal(findSoldierClip([{ name: "showcase_idle" }], "idle"), null);
  assert.equal(findSoldierClip(null, "idle"), null);
});

test("cloneSkinnedHierarchy binds completely independent Skeleton & Bone arrays per clone", () => {
  // Arrange
  const THREE = createMockThree();
  const proto = buildMockSkinnedSoldierProto(THREE);

  // Act
  const cloneA = cloneSkinnedHierarchy(proto, THREE);
  const cloneB = cloneSkinnedHierarchy(proto, THREE);
  const meshA = cloneA.getObjectByName("FSB_Soldier");
  const meshB = cloneB.getObjectByName("FSB_Soldier");

  // Assert
  assert.equal(hasSkinnedMesh(proto), true);
  assert.notEqual(meshA.skeleton, meshB.skeleton);
  assert.notEqual(meshA.skeleton.bones[0], meshB.skeleton.bones[0]);
  assert.equal(meshA.skeleton.bones[2], resolveRigBone(cloneA, SOLDIER_BONE_ALIASES.head));
  assert.equal(meshB.skeleton.bones[2], resolveRigBone(cloneB, SOLDIER_BONE_ALIASES.head));

  // Mutating clone A head rotation must not leak to clone B or proto
  meshA.skeleton.bones[2].rotation.x = 0.77;
  assert.equal(meshB.skeleton.bones[2].rotation.x, 0);
  assert.equal(resolveRigBone(proto, SOLDIER_BONE_ALIASES.head).rotation.x, 0);

  // Unhappy path: null source returns null safely
  assert.equal(cloneSkinnedHierarchy(null, THREE), null);
  assert.equal(hasSkinnedMesh(null), false);
});

test("resolveRigBone handles Three.js r128 GLTFLoader sanitized bone names (colon stripped)", () => {
  const THREE = createMockThree();
  const root = new THREE.Group("soldier_root");
  const hips = new THREE.Bone("mixamorigHips");
  const spine = new THREE.Bone("mixamorigSpine2");
  const head = new THREE.Bone("mixamorigHead");
  const lThigh = new THREE.Bone("mixamorigLeftUpLeg");
  const rHand = new THREE.Bone("mixamorigRightHand");
  hips.add(spine, lThigh);
  spine.add(head, rHand);
  root.add(hips);

  assert.equal(resolveRigBone(root, SOLDIER_BONE_ALIASES.hips), hips);
  assert.equal(resolveRigBone(root, SOLDIER_BONE_ALIASES.spine), spine);
  assert.equal(resolveRigBone(root, SOLDIER_BONE_ALIASES.head), head);
  assert.equal(resolveRigBone(root, SOLDIER_BONE_ALIASES.leftUpLeg), lThigh);
  assert.equal(resolveRigBone(root, SOLDIER_BONE_ALIASES.rightHand), rHand);
});

test("remote_players manager drives AnimationMixer crossfades & bone hitboxes for SkinnedMesh soldiers", () => {
  // Arrange
  const THREE = createMockThree();
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement() {
      return {
        width: 256,
        height: 64,
        getContext() {
          return {
            clearRect() {},
            fillRect() {},
            strokeRect() {},
            fillText() {},
          };
        },
      };
    },
  };

  try {
    const scene = new THREE.Group("scene");
    const soldierProto = buildMockSkinnedSoldierProto(THREE);
    const soldierAnimations = [
      { name: "idle" },
      { name: "run" },
      { name: "crouch" },
      { name: "crouch_move" },
      { name: "jump" },
      { name: "prone" },
      { name: "prone_move" },
    ];
    const teamAccentMats = {
      A: { name: "TeamColor_A" },
      B: { name: "TeamColor_B" },
      FFA: { name: "TeamColor_FFA" },
    };

    const mgr = createRemotePlayersManager({
      THREE,
      scene,
      net: { clockOffsetMs: 0 },
      TEAM_META,
      FLAG,
      INTERP_DELAY_MS: 0,
      remoteMuzFlashGeo: new THREE.Geometry(),
      remoteMuzFlashMat: new THREE.MeshBasicMaterial(),
      getPrototypes: () => ({
        soldierProto,
        soldierAnimations,
        m416WorldProto: null,
        pistolWorldProto: null,
        awmWorldProto: null,
      }),
      getTeamAccentMats: () => teamAccentMats,
      getMatchMeta: () => ({ currentMode: "TDM", meTeam: "A" }),
    });

    const av = mgr.createRemoteAvatar({ id: "enemy-1", name: "FSB_Bot", team: "B", hp: 100, alive: true });

    // Assert scaled Heroic FPS proportion (~1.92m tall x ~0.83m broad) & bone hitboxes & weapon_mount
    assert.equal(av.rig.isSkinned, true);
    assert.ok(Math.abs(av.rig.root.scale.x - 1.15) < 1e-6);
    assert.ok(Math.abs(av.rig.root.scale.y - 1.09) < 1e-6);
    assert.ok(Math.abs(av.rig.root.scale.z - 1.15) < 1e-6);
    assert.ok(av.hitMeshes.some((m) => m.userData.hitTarget.part === "head"));
    assert.ok(av.hitMeshes.some((m) => m.userData.hitTarget.part === "body"));
    assert.ok(av.hitMeshes.some((m) => m.userData.hitTarget.part === "limb"));
    assert.equal(av.rig.weaponMount.name, "weapon_mount");
    assert.equal(av.rig.root.getObjectByName("head_team_iff").material, teamAccentMats.B);

    assert.equal(av.shieldDome, null);
    assert.equal(av.shieldBaseRing, null);

    // Act: transition idle -> run -> crouch -> crouch_move -> prone -> prone_move -> jump -> idle via snapshots
    const t0 = Date.now();
    av.snapshots = [{ t: t0 - 10, x: 0, y: 0, z: 0, yaw: 0, pitch: 0.2, mv: 1.0, flags: 0, hp: 100, alive: true }];
    mgr.updateRemotePlayers(0.016);
    assert.equal(av.rig.activeState, "run");

    av.snapshots = [{ t: t0 - 10, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, mv: 0, flags: FLAG.CROUCH, hp: 100, alive: true }];
    mgr.updateRemotePlayers(0.016);
    assert.equal(av.rig.activeState, "crouch");
    // Dedicated crouch clip owns hip height -> root stays grounded at y=0 (no double sinking)
    assert.equal(av.rig.root.position.y, 0);

    av.snapshots = [{ t: t0 - 10, x: 0, y: 0, z: -0.05, yaw: 0, pitch: 0, mv: 0.65, flags: FLAG.CROUCH, hp: 100, alive: true }];
    mgr.updateRemotePlayers(0.016);
    assert.equal(av.rig.activeState, "crouch_move");

    av.snapshots = [{ t: t0 - 10, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, mv: 0, flags: FLAG.PRONE, hp: 100, alive: true }];
    mgr.updateRemotePlayers(0.016);
    assert.equal(av.rig.activeState, "prone");
    assert.equal(av.rig.root.position.y, 0);

    av.snapshots = [{ t: t0 - 10, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, mv: 0.55, flags: FLAG.PRONE, hp: 100, alive: true }];
    mgr.updateRemotePlayers(0.016);
    assert.equal(av.rig.activeState, "prone_move");

    av.snapshots = [{ t: t0 - 10, x: 0, y: 1.2, z: 0, yaw: 0, pitch: 0, mv: 0.8, flags: FLAG.AIR, hp: 100, alive: true }];
    mgr.updateRemotePlayers(0.016);
    assert.equal(av.rig.activeState, "jump");
    assert.equal(av.rig.actions.jump.loop, THREE.LoopOnce);
    assert.equal(av.rig.actions.jump.clampWhenFinished, true);
    assert.equal(av.rig.lastBlendDur, 0.07);

    av.snapshots = [{ t: t0 - 10, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, mv: 0, flags: 0, hp: 100, alive: true }];
    mgr.updateRemotePlayers(0.016);
    assert.equal(av.rig.activeState, "idle");
    assert.equal(av.rig.lastBlendDur, 0.07);
    const wSumLegacy = av.rig.actionKeys.reduce((acc, k) => acc + (av.rig.actionWeights[k] || 0), 0);
    assert.ok(Math.abs(wSumLegacy - 1) < 1e-6, `Expected normalized full weight sum=1, got ${wSumLegacy}`);
    assert.ok(av.rig.mixer.updatedDt > 0.08);
  } finally {
    globalThis.document = prevDoc;
  }
});

test("computeCrouchDirectionalWeights & stepNormalizedActionWeights enforce full-weight normalization and smooth 8-way crouch", () => {
  // Happy Path: pure 4 directions + diagonals
  const fwd = computeCrouchDirectionalWeights(3.0, 0.0);
  assert.equal(fwd.dominant, "crouch_forward");
  assert.equal(fwd.crouch_forward, 1);

  const back = computeCrouchDirectionalWeights(-2.8, 0.1); // minor noise suppressed by deadzone
  assert.equal(back.dominant, "crouch_backward");
  assert.equal(back.crouch_backward, 1);
  assert.equal(back.crouch_right, 0);

  const left = computeCrouchDirectionalWeights(0.0, -2.5);
  assert.equal(left.dominant, "crouch_left");
  assert.equal(left.crouch_left, 1);

  const right = computeCrouchDirectionalWeights(0.0, 2.5);
  assert.equal(right.dominant, "crouch_right");
  assert.equal(right.crouch_right, 1);

  const diag = computeCrouchDirectionalWeights(2.0, 2.0);
  assert.ok(Math.abs(diag.crouch_forward - 0.5) < 1e-6);
  assert.ok(Math.abs(diag.crouch_right - 0.5) < 1e-6);
  assert.equal(diag.crouch_backward, 0);
  assert.equal(diag.crouch_left, 0);

  // Unhappy Path: zero / NaN defaults safely to crouch_forward = 1
  const nanRes = computeCrouchDirectionalWeights(Number.NaN, Number.NaN);
  assert.equal(nanRes.dominant, "crouch_forward");
  assert.equal(nanRes.crouch_forward, 1);

  // stepNormalizedActionWeights: invariant sum === 1.0 on every frame and mid-transition
  const keys = ["idle", "run", "crouch", ...CROUCH_DIR_KEYS, "jump"];
  const cur = Object.fromEntries(keys.map((k) => [k, k === "idle" ? 1 : 0]));
  const tgt = Object.fromEntries(keys.map((k) => [k, k === "crouch_forward" ? 0.5 : k === "crouch_right" ? 0.5 : 0]));
  for (let step = 0; step < 16; step++) {
    const s = stepNormalizedActionWeights(cur, tgt, keys, 0.016, 0.11);
    assert.ok(Math.abs(s - 1) < 1e-6, `Expected sum=1 on step ${step}, got ${s}`);
  }
  assert.ok(cur.crouch_forward > 0.45 && cur.crouch_right > 0.45);
  assert.equal(cur.idle, 0);

  // Unhappy Path: corrupted zero/NaN current weights recover cleanly to sum === 1.0
  const broken = Object.fromEntries(keys.map((k) => [k, Number.NaN]));
  const recSum = stepNormalizedActionWeights(broken, tgt, keys, 0.016, 0.11);
  assert.ok(Math.abs(recSum - 1) < 1e-6);
});

test("remote_players manager drives 4-way crouch blendspace with yaw alignment, teleport reset, and full weight invariant", () => {
  const THREE = createMockThree();
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement() {
      return {
        width: 256,
        height: 64,
        getContext() {
          return { clearRect() {}, fillRect() {}, strokeRect() {}, fillText() {} };
        },
      };
    },
  };

  try {
    const scene = new THREE.Group("scene");
    const soldierProto = buildMockSkinnedSoldierProto(THREE);
    const soldierAnimations = [
      { name: "idle", duration: 3.5 },
      { name: "run", duration: 0.77 },
      { name: "crouch", duration: 2.0 },
      { name: "crouch_forward", duration: 1.0 },
      { name: "crouch_backward", duration: 1.0 },
      { name: "crouch_left", duration: 1.0 },
      { name: "crouch_right", duration: 1.0 },
      { name: "jump", duration: 0.4 },
      { name: "prone", duration: 4.9 },
      { name: "prone_move", duration: 2.3 },
    ];
    const teamAccentMats = { A: { name: "TeamColor_A" }, B: { name: "TeamColor_B" }, FFA: { name: "TeamColor_FFA" } };

    const mgr = createRemotePlayersManager({
      THREE,
      scene,
      net: { clockOffsetMs: 0 },
      TEAM_META,
      FLAG,
      INTERP_DELAY_MS: 0,
      remoteMuzFlashGeo: new THREE.Geometry(),
      remoteMuzFlashMat: new THREE.MeshBasicMaterial(),
      getPrototypes: () => ({
        soldierProto,
        soldierAnimations,
        m416WorldProto: null,
        pistolWorldProto: null,
        awmWorldProto: null,
      }),
      getTeamAccentMats: () => teamAccentMats,
      getMatchMeta: () => ({ currentMode: "TDM", meTeam: "A" }),
    });

    const av = mgr.createRemoteAvatar({ id: "swat-4way", name: "SWAT", team: "B", hp: 100, alive: true, x: 0, y: 0, z: 0 });
    assert.equal(av.rig.hasDirectionalCrouch, true);

    const assertWeightUnity = (label) => {
      const sum = av.rig.actionKeys.reduce((acc, k) => acc + (av.rig.actionWeights[k] || 0), 0);
      assert.ok(Math.abs(sum - 1) < 1e-6, `${label}: expected sum(weights)=1, got ${sum}`);
    };

    const t0 = Date.now();
    // Forward crouch (-Z when yaw=0)
    let px = 0;
    let pz = 0;
    for (let i = 0; i < 12; i++) {
      pz -= 0.05;
      av.snapshots = [{ t: t0 - 10, x: px, y: 0, z: pz, yaw: 0, pitch: 0, mv: 0.55, flags: FLAG.CROUCH, hp: 100, alive: true }];
      mgr.updateRemotePlayers(0.016);
      assertWeightUnity(`crouch_forward_${i}`);
    }
    assert.equal(av.rig.activeState, "crouch_forward");
    assert.equal(av.gaitYawOffset, 0);

    // Backward crouch (+Z when yaw=0)
    for (let i = 0; i < 15; i++) {
      pz += 0.05;
      av.snapshots = [{ t: t0 - 10, x: px, y: 0, z: pz, yaw: 0, pitch: 0, mv: 0.55, flags: FLAG.CROUCH, hp: 100, alive: true }];
      mgr.updateRemotePlayers(0.016);
      assertWeightUnity(`crouch_backward_${i}`);
    }
    assert.equal(av.rig.activeState, "crouch_backward");

    // Left strafe crouch (-X when yaw=0)
    for (let i = 0; i < 15; i++) {
      px -= 0.05;
      av.snapshots = [{ t: t0 - 10, x: px, y: 0, z: pz, yaw: 0, pitch: 0, mv: 0.55, flags: FLAG.CROUCH, hp: 100, alive: true }];
      mgr.updateRemotePlayers(0.016);
      assertWeightUnity(`crouch_left_${i}`);
    }
    assert.equal(av.rig.activeState, "crouch_left");

    // Right strafe crouch (+X when yaw=0)
    for (let i = 0; i < 15; i++) {
      px += 0.05;
      av.snapshots = [{ t: t0 - 10, x: px, y: 0, z: pz, yaw: 0, pitch: 0, mv: 0.55, flags: FLAG.CROUCH, hp: 100, alive: true }];
      mgr.updateRemotePlayers(0.016);
      assertWeightUnity(`crouch_right_${i}`);
    }
    assert.equal(av.rig.activeState, "crouch_right");

    // Diagonal forward-right crouch (-Z and +X) blends both forward & right weights evenly
    for (let i = 0; i < 16; i++) {
      px += 0.04;
      pz -= 0.04;
      av.snapshots = [{ t: t0 - 10, x: px, y: 0, z: pz, yaw: 0, pitch: 0, mv: 0.55, flags: FLAG.CROUCH, hp: 100, alive: true }];
      mgr.updateRemotePlayers(0.016);
      assertWeightUnity(`crouch_diag_${i}`);
    }
    assert.ok(av.rig.actionWeights.crouch_forward > 0.35 && av.rig.actionWeights.crouch_right > 0.35);

    // Teleport (>1.5m) resets velocity cleanly without corrupting direction
    av.snapshots = [{ t: t0 - 10, x: 10, y: 0, z: 10, yaw: 0, pitch: 0, mv: 0, flags: FLAG.CROUCH, hp: 100, alive: true }];
    mgr.updateRemotePlayers(0.016);
    assert.equal(av.localVelFwd, 0);
    assert.equal(av.localVelRight, 0);
    assertWeightUnity("teleport_reset");

    // Explicit FLAG.MOVE_* intent flips crouch direction immediately even when blocked against a wall (dx=0, dz=0)
    const intentFwd = decodeMoveIntentFromFlags(FLAG.CROUCH | FLAG.MOVE_FWD, FLAG);
    assert.deepEqual(intentFwd, { hasIntent: true, fwd: 1, right: 0 });
    av.snapshots = [{ t: t0 - 10, x: 10, y: 0, z: 10, yaw: 0, pitch: 0, mv: 0.55, flags: FLAG.CROUCH | FLAG.MOVE_FWD, hp: 100, alive: true }];
    mgr.updateRemotePlayers(0.016);
    assert.equal(av.rig.activeState, "crouch_forward");

    av.snapshots = [{ t: t0 - 10, x: 10, y: 0, z: 10, yaw: 0, pitch: 0, mv: 0.55, flags: FLAG.CROUCH | FLAG.MOVE_BACK, hp: 100, alive: true }];
    mgr.updateRemotePlayers(0.016);
    assert.equal(av.rig.activeState, "crouch_backward");

    av.snapshots = [{ t: t0 - 10, x: 10, y: 0, z: 10, yaw: 0, pitch: 0, mv: 0.55, flags: FLAG.CROUCH | FLAG.MOVE_LEFT, hp: 100, alive: true }];
    mgr.updateRemotePlayers(0.016);
    assert.equal(av.rig.activeState, "crouch_left");

    av.snapshots = [{ t: t0 - 10, x: 10, y: 0, z: 10, yaw: 0, pitch: 0, mv: 0.55, flags: FLAG.CROUCH | FLAG.MOVE_RIGHT, hp: 100, alive: true }];
    mgr.updateRemotePlayers(0.016);
    assert.equal(av.rig.activeState, "crouch_right");
  } finally {
    globalThis.document = prevDoc;
  }
});

test("Exported model/dist/soldier.glb contains 11-clip 28k FSB/SWAT SkinnedMesh (incl. showcase_idle + 4-way crouch), weapon_mount, TeamColor, and no Draco", () => {
  // Arrange
  const glbPath = path.join(REPO_ROOT, "model", "dist", "soldier.glb");
  assert.ok(fs.existsSync(glbPath), "model/dist/soldier.glb must exist");

  // Act
  const buf = fs.readFileSync(glbPath);
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.toString("utf8", 20, 20 + jsonLen));
  const animNames = (gltf.animations || []).map((a) => a.name);
  const nodeNames = (gltf.nodes || []).map((n) => n.name);
  const matNames = (gltf.materials || []).map((m) => m.name);

  // Assert
  assert.equal((gltf.extensionsRequired || []).includes("KHR_draco_mesh_compression"), false);
  assert.equal((gltf.skins || []).length, 1);
  assert.ok(gltf.skins[0].joints.length >= 40, `Expected >=40 joints, got ${gltf.skins[0].joints.length}`);
  for (const clip of [
    "idle",
    "showcase_idle",
    "run",
    "crouch",
    "crouch_forward",
    "crouch_backward",
    "crouch_left",
    "crouch_right",
    "jump",
    "prone",
    "prone_move",
  ]) {
    assert.ok(animNames.includes(clip), `Missing animation clip '${clip}' in soldier.glb`);
  }
  for (const anim of gltf.animations) {
    assert.ok(anim.channels.length > 0, `Animation '${anim.name}' must have non-empty channels`);
  }
  assert.ok(nodeNames.includes("weapon_mount"), "soldier.glb must include weapon_mount socket");
  assert.ok(matNames.includes("TeamColor"), "soldier.glb must include TeamColor material");
  assert.ok(matNames.includes("FSB_Operator_PBR"), "soldier.glb must include FSB_Operator_PBR material");
});

test("Preprocessed fsb_ready_for_rig.glb meets WebGL budget (<=32k tris, 1.76m, 1024px textures, no Draco)", () => {
  // Arrange
  const glbPath = path.join(REPO_ROOT, "model", "assets", "fsb_ready_for_rig.glb");
  if (!fs.existsSync(glbPath)) return; // Skip cleanly if asset hasn't been preprocessed on CI

  // Act
  const buf = fs.readFileSync(glbPath);
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.toString("utf8", 20, 20 + jsonLen));
  const binStart = 20 + jsonLen + 8;

  let tris = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const mesh of gltf.meshes || []) {
    for (const prim of mesh.primitives || []) {
      const idxAcc = gltf.accessors[prim.indices];
      tris += Math.floor(idxAcc.count / 3);
      const posAcc = gltf.accessors[prim.attributes.POSITION];
      minY = Math.min(minY, posAcc.min[1]);
      maxY = Math.max(maxY, posAcc.max[1]);
      assert.ok(prim.attributes.TEXCOORD_0 !== undefined, "Primary UVMap must be preserved");
    }
  }

  // Assert geometry, scale, texture resolution and no Draco requirement
  assert.ok(tris >= 24000 && tris <= 32000, `Expected 24k..32k tris, got ${tris}`);
  assert.ok(Math.abs(minY) < 0.02, `Feet should sit at Y=0, got ${minY}`);
  assert.ok(Math.abs(maxY - minY - 1.76) < 0.03, `Height should be ~1.76m, got ${maxY - minY}`);
  assert.equal((gltf.extensionsRequired || []).includes("KHR_draco_mesh_compression"), false);
  assert.ok(buf.length < 8 * 1024 * 1024, `Preprocessed GLB should be <8MB, got ${(buf.length / 1048576).toFixed(2)}MB`);

  for (const im of gltf.images || []) {
    const bv = gltf.bufferViews[im.bufferView];
    const off = binStart + (bv.byteOffset || 0);
    const w = buf.readUInt32BE(off + 16);
    const h = buf.readUInt32BE(off + 20);
    assert.ok(w <= 1024 && h <= 1024, `Texture must be resized <=1024px, got ${w}x${h}`);
  }
});

test("remote_players falls back cleanly when female proto is missing and rebuilds rig when characterId changes", () => {
  const THREE = createMockThree();
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement() {
      return {
        width: 256,
        height: 64,
        getContext() {
          return { clearRect() {}, fillRect() {}, strokeRect() {}, fillText() {} };
        },
      };
    },
  };
  try {
    const scene = new THREE.Group("scene");
    const swatProto = buildMockSkinnedSoldierProto(THREE);
    const femaleProto = buildMockSkinnedSoldierProto(THREE);
    femaleProto.name = "female_root";
    const clips = [{ name: "idle", duration: 3.5 }];
    let hasFemaleProto = false;
    const requestedCharIds = [];

    const mgr = createRemotePlayersManager({
      THREE,
      scene,
      net: { clockOffsetMs: 0 },
      TEAM_META,
      FLAG,
      INTERP_DELAY_MS: 0,
      remoteMuzFlashGeo: new THREE.Geometry(),
      remoteMuzFlashMat: new THREE.MeshBasicMaterial(),
      getPrototypes: (charId = "swat") => {
        requestedCharIds.push(charId);
        if (charId === "female" && hasFemaleProto) {
          return { soldierProto: femaleProto, soldierAnimations: clips, resolvedCharacterId: "female" };
        }
        return { soldierProto: swatProto, soldierAnimations: clips, resolvedCharacterId: "swat" };
      },
      getTeamAccentMats: () => ({ A: { name: "TeamColor_A" }, B: { name: "TeamColor_B" }, FFA: { name: "TeamColor_FFA" } }),
      getMatchMeta: () => ({ currentMode: "TDM", meTeam: "A" }),
    });

    // Missing female GLB must fall back safely to swat without error
    const av = mgr.createRemoteAvatar({ id: "p-fem", name: "Val", team: "B", hp: 100, alive: true, characterId: "female" });
    assert.equal(av.rig.characterId, "swat");
    assert.ok(requestedCharIds.includes("female"));

    // Once female GLB exists and pose switches to female, avatar swaps rig cleanly
    hasFemaleProto = true;
    const t0 = Date.now();
    av.snapshots = [{ t: t0 - 10, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, mv: 0, flags: 0, hp: 100, alive: true, characterId: "female" }];
    mgr.updateRemotePlayers(0.016);
    assert.equal(av.characterId, "female");
    assert.equal(av.rig.characterId, "female");
  } finally {
    globalThis.document = prevDoc;
  }
});

test("remote_players applies 3P tactical M416 stance (shoulder tuck, cheek-weld tilt, bent left elbow, knee flex) safely", () => {
  // Minimal full-3D Vector3/Quaternion/Matrix4 mock to exercise world-axis bone rotations & 2-bone arm bend
  class V3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    setScalar(s) { return this.set(s, s, s); }
    copy(v) { return this.set(v.x, v.y, v.z); }
    clone() { return new V3(this.x, this.y, this.z); }
    add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
    subVectors(a, b) { return this.set(a.x - b.x, a.y - b.y, a.z - b.z); }
    addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
    multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
    dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
    crossVectors(a, b) {
      return this.set(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
    }
    lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
    distanceTo(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
    normalize() {
      const l = Math.sqrt(this.lengthSq());
      return l > 0 ? this.multiplyScalar(1 / l) : this.set(0, 0, 0);
    }
    applyQuaternion(q) {
      const { x, y, z } = this;
      const { x: qx, y: qy, z: qz, w: qw } = q;
      const ix = qw * x + qy * z - qz * y;
      const iy = qw * y + qz * x - qx * z;
      const iz = qw * z + qx * y - qy * x;
      const iw = -qx * x - qy * y - qz * z;
      return this.set(
        ix * qw + iw * -qx + iy * -qz - iz * -qy,
        iy * qw + iw * -qy + iz * -qx - ix * -qz,
        iz * qw + iw * -qz + ix * -qy - iy * -qx,
      );
    }
  }
  class Q4 {
    constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; }
    set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }
    copy(q) { return this.set(q.x, q.y, q.z, q.w); }
    clone() { return new Q4(this.x, this.y, this.z, this.w); }
    invert() { this.x = -this.x; this.y = -this.y; this.z = -this.z; return this.normalize(); }
    normalize() {
      const l = Math.hypot(this.x, this.y, this.z, this.w) || 1;
      this.x /= l; this.y /= l; this.z /= l; this.w /= l;
      return this;
    }
    multiply(q) { return this.multiplyQuaternions(this, q); }
    multiplyQuaternions(a, b) {
      const { x: ax, y: ay, z: az, w: aw } = a;
      const { x: bx, y: by, z: bz, w: bw } = b;
      return this.set(
        ax * bw + aw * bx + ay * bz - az * by,
        ay * bw + aw * by + az * bx - ax * bz,
        az * bw + aw * bz + ax * by - ay * bx,
        aw * bw - ax * bx - ay * by - az * bz,
      );
    }
    setFromAxisAngle(axis, angle) {
      const h = angle * 0.5;
      const s = Math.sin(h);
      return this.set(axis.x * s, axis.y * s, axis.z * s, Math.cos(h)).normalize();
    }
    setFromUnitVectors(a, b) {
      let r = a.dot(b) + 1;
      if (r < 1e-6) {
        if (Math.abs(a.x) > Math.abs(a.z)) return this.set(-a.y, a.x, 0, 0).normalize();
        return this.set(0, -a.z, a.y, 0).normalize();
      }
      return this.set(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x, r).normalize();
    }
    setFromRotationMatrix() { return this.set(0, 0, 0, 1); }
  }
  class M4 {
    clone() { return new M4(); }
    lookAt() { return this; }
  }
  class Node3D {
    constructor(name = "", pos = [0, 0, 0]) {
      this.name = name;
      this.children = [];
      this.parent = null;
      this.position = new V3(...pos);
      this.rotation = { x: 0, y: 0, z: 0 };
      this.quaternion = new Q4();
      this.scale = new V3(1, 1, 1);
      this.visible = true;
      this.userData = {};
      this.layers = { set() {} };
    }
    add(...items) {
      for (const it of items) { it.parent = this; this.children.push(it); }
      return this;
    }
    remove(it) {
      const idx = this.children.indexOf(it);
      if (idx !== -1) this.children.splice(idx, 1);
      it.parent = null;
    }
    traverse(fn) { fn(this); for (const c of this.children) c.traverse(fn); }
    getObjectByName(q) {
      if (this.name === q) return this;
      for (const c of this.children) { const h = c.getObjectByName(q); if (h) return h; }
      return null;
    }
    _evalWorld() {
      const chain = [];
      for (let c = this; c; c = c.parent) chain.push(c);
      chain.reverse();
      const p = new V3();
      const q = new Q4();
      const s = new V3(1, 1, 1);
      for (const n of chain) {
        const step = new V3(n.position.x * s.x, n.position.y * s.y, n.position.z * s.z).applyQuaternion(q);
        p.add(step);
        q.multiply(n.quaternion);
        s.set(s.x * n.scale.x, s.y * n.scale.y, s.z * n.scale.z);
      }
      return { p, q };
    }
    getWorldPosition(out) { return out.copy(this._evalWorld().p); }
    getWorldQuaternion(out) { return out.copy(this._evalWorld().q); }
    worldToLocal(v) { return v; }
    updateWorldMatrix() {}
    updateMatrixWorld() {}
    clone(recursive = true) {
      const copy = new this.constructor(this.name, [this.position.x, this.position.y, this.position.z]);
      copy.quaternion.copy(this.quaternion);
      copy.scale.copy(this.scale);
      copy.isMesh = this.isMesh;
      copy.isSkinnedMesh = this.isSkinnedMesh;
      copy.isBone = this.isBone;
      copy.material = this.material;
      copy.skeleton = this.skeleton;
      copy.bindMatrix = this.bindMatrix ? this.bindMatrix.clone() : undefined;
      if (recursive) for (const c of this.children) copy.add(c.clone(true));
      return copy;
    }
  }
  class Bone3D extends Node3D { constructor(name, pos) { super(name, pos); this.isBone = true; } }
  class Mesh3D extends Node3D { constructor(g, m) { super("mesh"); this.isMesh = true; this.geometry = g; this.material = m; } }
  class Skinned3D extends Mesh3D {
    constructor(g, m) { super(g, m); this.isSkinnedMesh = true; this.bindMatrix = new M4(); }
    bind(skel, bm) { this.skeleton = skel; this.bindMatrix = bm; }
  }
  const THREE3D = {
    Vector3: V3,
    Quaternion: Q4,
    Matrix4: M4,
    Object3D: Node3D,
    Group: Node3D,
    Bone: Bone3D,
    Mesh: Mesh3D,
    SkinnedMesh: Skinned3D,
    Skeleton: class { constructor(bones, inv) { this.bones = bones; this.boneInverses = inv; } },
    AnimationMixer: class {
      constructor() { this.map = new Map(); }
      clipAction(clip) {
        if (!this.map.has(clip.name)) {
          this.map.set(clip.name, {
            clip, enabled: true, playing: false,
            setLoop() { return this; }, reset() { return this; },
            setEffectiveWeight() { return this; }, setEffectiveTimeScale() { return this; },
            play() { this.playing = true; return this; }, stop() { this.playing = false; return this; },
            isRunning() { return this.playing; },
          });
        }
        return this.map.get(clip.name);
      }
      update() {}
    },
    MeshBasicMaterial: class { constructor(o = {}) { Object.assign(this, o); } },
    MeshStandardMaterial: class { constructor(o = {}) { Object.assign(this, o); } },
    Sprite: class extends Node3D { constructor(m) { super("sprite"); this.material = m; } },
    SpriteMaterial: class {},
    CanvasTexture: class {},
    BoxGeometry: class {},
    SphereGeometry: class {},
    LoopRepeat: 2201,
    LoopOnce: 2200,
    MathUtils: { lerp: (a, b, t) => a + (b - a) * t },
  };

  // Build hierarchical SWAT-like idle rig with overextended left arm & straight upright posture
  const proto = new Node3D("swat_proto");
  const hips = new Bone3D("mixamorig:Hips", [0, 0.94, 0]);
  const spine = new Bone3D("mixamorig:Spine", [0, 0.10, 0]);
  const spine2 = new Bone3D("mixamorig:Spine2", [0, 0.22, 0]);
  const head = new Bone3D("mixamorig:Head", [0, 0.18, 0]);
  const rArm = new Bone3D("mixamorig:RightArm", [0.16, 0.08, 0.08]);
  const rFore = new Bone3D("mixamorig:RightForeArm", [0.08, -0.10, -0.10]);
  const rHand = new Bone3D("mixamorig:RightHand", [-0.14, 0.12, -0.26]);
  const wMount = new Bone3D("weapon_mount", [0, 0, -0.06]);
  const lArm = new Bone3D("mixamorig:LeftArm", [-0.15, 0.08, -0.14]);
  const lFore = new Bone3D("mixamorig:LeftForeArm", [0.02, -0.06, -0.18]);
  const lHand = new Bone3D("mixamorig:LeftHand", [0.18, 0.14, -0.28]);
  const lUpLeg = new Bone3D("mixamorig:LeftUpLeg", [-0.08, -0.04, -0.05]);
  const lLeg = new Bone3D("mixamorig:LeftLeg", [0, -0.40, 0]);
  const lFoot = new Bone3D("mixamorig:LeftFoot", [0, -0.40, 0]);
  const rUpLeg = new Bone3D("mixamorig:RightUpLeg", [0.08, -0.04, 0.05]);
  const rLeg = new Bone3D("mixamorig:RightLeg", [0, -0.40, 0]);
  const rFoot = new Bone3D("mixamorig:RightFoot", [0, -0.40, 0]);
  rHand.add(wMount); rFore.add(rHand); rArm.add(rFore);
  lFore.add(lHand); lArm.add(lFore);
  spine2.add(head, rArm, lArm); spine.add(spine2);
  lLeg.add(lFoot); lUpLeg.add(lLeg);
  rLeg.add(rFoot); rUpLeg.add(rLeg);
  hips.add(spine, lUpLeg, rUpLeg);
  const skinned = new Skinned3D({}, { name: "FSB_Operator_PBR" });
  const allBones = [hips, spine, spine2, head, rArm, rFore, rHand, wMount, lArm, lFore, lHand, lUpLeg, lLeg, lFoot, rUpLeg, rLeg, rFoot];
  skinned.bind(new THREE3D.Skeleton(allBones, allBones.map(() => new M4())), new M4());
  proto.add(hips, skinned);

  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({ width: 64, height: 32, getContext: () => ({ clearRect() {}, fillRect() {}, strokeRect() {}, fillText() {} }) }),
  };
  try {
    const scene = new Node3D("scene");
    const mgr = createRemotePlayersManager({
      THREE: THREE3D,
      scene,
      net: { clockOffsetMs: 0 },
      TEAM_META,
      FLAG,
      INTERP_DELAY_MS: 0,
      remoteMuzFlashGeo: {},
      remoteMuzFlashMat: {},
      getPrototypes: () => ({
        soldierProto: proto,
        soldierAnimations: [{ name: "idle", duration: 2.0 }, { name: "prone", duration: 2.0 }],
        m416WorldProto: new Node3D("m416"),
        resolvedCharacterId: "swat",
      }),
      getTeamAccentMats: () => ({ A: {}, B: {}, FFA: {} }),
      getMatchMeta: () => ({ currentMode: "TDM", meTeam: "A" }),
    });

    const av = mgr.createRemoteAvatar({ id: "p-stance", name: "Alpha", team: "B", hp: 100, alive: true, weaponId: "m416" });
    const t0 = Date.now();
    av.snapshots = [{ t: t0 - 10, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, mv: 0, flags: 0, weaponId: "m416", hp: 100, alive: true }];
    mgr.updateRemotePlayers(0.016);

    // Assert Happy Path: forward spine lean, right cheek-weld head tilt, knee flex + root drop, bent dropped left elbow & tucked weaponPivot
    const spineUp = new V3(0, 1, 0).applyQuaternion(av.rig.lowerSpineBone.getWorldQuaternion(new Q4()));
    const headUp = new V3(0, 1, 0).applyQuaternion(av.rig.headBone.getWorldQuaternion(new Q4()));
    const leftElbowPos = av.rig.leftForeArmBone.getWorldPosition(new V3());
    const leftHandPos = av.rig.leftHandBone.getWorldPosition(new V3());
    const rightShoulderPos = av.rig.rightArmBone.getWorldPosition(new V3());
    const buttstockBackZ = av.weaponPivot.position.z + 0.309;
    assert.ok(spineUp.z < -0.08, `Expected forward torso lean (-Z), got spineUp.z=${spineUp.z.toFixed(4)}`);
    assert.ok(headUp.x > 0.10, `Expected right cheek-weld head tilt (+X), got headUp.x=${headUp.x.toFixed(4)}`);
    assert.ok(av.rig.root.position.y < -0.008, `Expected slight hip/root drop from knee flex, got y=${av.rig.root.position.y}`);
    assert.ok(leftElbowPos.y < leftHandPos.y - 0.08, `Expected bent left elbow dropped well below left hand, elbowY=${leftElbowPos.y.toFixed(3)} handY=${leftHandPos.y.toFixed(3)}`);
    assert.ok(
      rightShoulderPos.z - buttstockBackZ < 0.09,
      `Expected M416 buttstock seated tightly into right shoulder pocket (gap=${(rightShoulderPos.z - buttstockBackZ).toFixed(3)}m)`,
    );

    // Assert Unhappy / Boundary Path: switching to prone does not keep standing knee drop or emit NaN
    av.snapshots = [{ t: t0, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, mv: 0, flags: FLAG.PRONE, weaponId: "m416", hp: 100, alive: true }];
    mgr.updateRemotePlayers(0.016);
    assert.equal(Number.isFinite(av.weaponPivot.position.z), true);
  } finally {
    globalThis.document = prevDoc;
  }
});

test("removeRemotePlayer, clearRemotePlayers, and swapAvatarRig dispose per-avatar GPU textures, materials, and AnimationMixer caches", () => {
  const disposed = { tex: 0, mat: 0, geo: 0, stopAll: 0, uncachedRoots: [], sharedMatDisposed: 0 };
  class Node {
    constructor(name = "") {
      this.name = name;
      this.children = [];
      this.parent = null;
      this.position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
      this.rotation = { x: 0, y: 0, z: 0 };
      this.quaternion = { x: 0, y: 0, z: 0, w: 1, copy() { return this; }, setFromRotationMatrix() { return this; }, invert() { return this; }, multiply() { return this; } };
      this.scale = { x: 1, y: 1, z: 1, set(x, y, z) { this.x = x; this.y = y; this.z = z; }, setScalar(s) { this.x = this.y = this.z = s; } };
      this.visible = true;
      this.userData = {};
      this.layers = { set() {} };
    }
    add(...items) { for (const it of items) { it.parent = this; this.children.push(it); } return this; }
    remove(it) { const i = this.children.indexOf(it); if (i !== -1) this.children.splice(i, 1); it.parent = null; }
    traverse(fn) { fn(this); for (const c of this.children) c.traverse(fn); }
    getObjectByName(q) { if (this.name === q) return this; for (const c of this.children) { const h = c.getObjectByName(q); if (h) return h; } return null; }
    clone(rec = true) {
      const c = new this.constructor(this.name);
      c.isMesh = this.isMesh; c.isSkinnedMesh = this.isSkinnedMesh; c.isBone = this.isBone;
      c.geometry = this.geometry; c.material = this.material;
      if (rec) for (const ch of this.children) c.add(ch.clone(true));
      return c;
    }
  }
  const sharedAccent = { dispose() { disposed.sharedMatDisposed++; } };
  const THREE_MOCK = {
    Vector3: class { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } },
    Object3D: Node,
    Group: Node,
    Mesh: class extends Node { constructor(g, m) { super("mesh"); this.isMesh = true; this.geometry = g; this.material = m; } },
    Sprite: class extends Node { constructor(m) { super("sprite"); this.material = m; } },
    SpriteMaterial: class { dispose() { disposed.mat++; } },
    CanvasTexture: class { dispose() { disposed.tex++; } },
    MeshStandardMaterial: class { dispose() { disposed.mat++; } },
    MeshBasicMaterial: class { constructor(o = {}) { Object.assign(this, o); } dispose() { disposed.mat++; } },
    BoxGeometry: class { dispose() { disposed.geo++; } },
    SphereGeometry: class { dispose() { disposed.geo++; } },
    TorusGeometry: class { dispose() { disposed.geo++; } },
    AnimationMixer: class {
      constructor(root) { this.root = root; }
      clipAction() { return { setLoop() { return this; }, setEffectiveWeight() { return this; }, play() { return this; } }; }
      stopAllAction() { disposed.stopAll++; }
      uncacheRoot(r) { disposed.uncachedRoots.push(r); }
    },
    LoopRepeat: 2201,
    LoopOnce: 2200,
    MathUtils: { lerp: (a, b, t) => a + (b - a) * t },
  };

  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({ width: 64, height: 32, getContext: () => ({ clearRect() {}, fillRect() {}, strokeRect() {}, fillText() {} }) }),
  };
  try {
    const scene = new Node("scene");
    let useProto = false;
    const proto = new Node("proto");
    const skinnedMesh = new Node("body");
    skinnedMesh.isMesh = true;
    skinnedMesh.isSkinnedMesh = true;
    skinnedMesh.material = { name: "FSB_Operator_PBR" };
    skinnedMesh.bind = () => {};
    skinnedMesh.skeleton = { bones: [], boneInverses: [] };
    proto.add(skinnedMesh);

    const mgr = createRemotePlayersManager({
      THREE: THREE_MOCK,
      scene,
      net: { clockOffsetMs: 0 },
      TEAM_META,
      FLAG,
      INTERP_DELAY_MS: 0,
      remoteMuzFlashGeo: {},
      remoteMuzFlashMat: {},
      getPrototypes: () => (useProto ? { soldierProto: proto, soldierAnimations: [{ name: "idle", duration: 1 }] } : {}),
      getTeamAccentMats: () => ({ A: sharedAccent, B: sharedAccent, FFA: sharedAccent }),
      getMatchMeta: () => ({ currentMode: "TDM", meTeam: "A" }),
    });

    // 1. Fallback avatar -> swapAvatarRig disposes fallback geometry & material without touching sharedAccent
    const av1 = mgr.createRemoteAvatar({ id: "p1", name: "One", team: "B", hp: 100, alive: true });
    useProto = true;
    mgr.swapAvatarRig(av1, "B", "swat");
    assert.ok(disposed.geo >= 4, "Fallback rig geometries must be disposed on swap");
    assert.ok(disposed.mat >= 1, "Fallback rig material must be disposed on swap");
    assert.equal(disposed.sharedMatDisposed, 0, "Shared teamAccentMat must never be disposed");

    // 2. removeRemotePlayer disposes nameplate texture/material & uncaches AnimationMixer root
    const av2 = mgr.createRemoteAvatar({ id: "p2", name: "Two", team: "B", hp: 100, alive: true });
    const root2 = av2.rig.root;
    mgr.removeRemotePlayer("p2");
    assert.equal(disposed.tex, 1);
    assert.ok(disposed.uncachedRoots.includes(root2));
    assert.equal(disposed.stopAll, 1);

    // 3. clearRemotePlayers disposes remaining avatars cleanly
    const root1 = av1.rig.root;
    mgr.clearRemotePlayers();
    assert.equal(disposed.tex, 2);
    assert.ok(disposed.uncachedRoots.includes(root1));
    assert.equal(mgr.remotePlayers.size, 0);
  } finally {
    globalThis.document = prevDoc;
  }
});
