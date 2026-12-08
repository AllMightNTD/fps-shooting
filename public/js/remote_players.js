/**
 * Remote LAN Player Avatars, 100ms Snapshot Interpolation, Competitive IFF (Package A)
 * & Smart Friendly World-Space Markers (PUBG Crosshair Fade + Valorant Geometric Fresnel).
 * Supports both legacy procedural soldier rigs and Mixamo/AccuRIG SkinnedMesh AnimationMixer rigs.
 */

import {
  ALLY_IFF_META,
  computeFriendlyMarkerLayout,
  getEnemyHighlightPreset,
  resolvePlayerRelation,
} from "./iff_system.js";
import { SOLDIER_SCALE_XZ, SOLDIER_SCALE_Y, computeProtectionBlinkState } from "./spawn_rules.js";
import { normalizeCharacterId } from "./character_catalog.js";
import { computeJumpBlendProfile, computeProneDiagonalYaw, computeTppStancePosture } from "./tpp_camera.js";
import {
  CROUCH_DIR_KEYS,
  SOLDIER_BONE_ALIASES,
  SOLDIER_CLIP_KEYS,
  cloneSkinnedHierarchy,
  computeCrouchDirectionalWeights,
  decodeMoveIntentFromFlags,
  findSoldierClip,
  hasSkinnedMesh,
  resolveRigBone,
  selectSoldierAnimState,
  stepNormalizedActionWeights,
} from "./skinned_clone.js";

export function lerpAngle(a, b, t) {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

export function createRemotePlayersManager({
  THREE,
  scene,
  net,
  TEAM_META,
  FLAG,
  INTERP_DELAY_MS,
  remoteMuzFlashGeo,
  remoteMuzFlashMat,
  getPrototypes,
  getTeamAccentMats,
  getSoldierBodyMats = () => null,
  getIffState = () => ({ enemyColor: "red", rimStrength: "strong" }),
  getMatchMeta,
  getCamera = () => null,
  getActiveCollision = () => null,
  getSolidMeshes = () => [],
  getLocalAds = () => 0,
  resolveSurfaceAt = null,
  snd = null,
  canEmitFootsteps = () => true,
}) {
  const remotePlayers = new Map();
  const _muzWorldPos = new THREE.Vector3();
  const _markerWorldPos = new THREE.Vector3();
  const _markerNdc = new THREE.Vector3();
  const _losDir = new THREE.Vector3();
  const _losRay = typeof THREE.Raycaster === "function" ? new THREE.Raycaster() : null;
  const _zeroVec = new THREE.Vector3(0, 0, 0);
  const _rhWorld = new THREE.Vector3();
  const _lhWorld = new THREE.Vector3();
  const _handDir = new THREE.Vector3();
  const _charFwd = new THREE.Vector3();
  const _charUp = new THREE.Vector3();
  const _charRight = new THREE.Vector3();
  const _aimDir = new THREE.Vector3();
  const _armP = new THREE.Vector3();
  const _elbowP = new THREE.Vector3();
  const _handP = new THREE.Vector3();
  const _targetP = new THREE.Vector3();
  const _targetRightP = new THREE.Vector3();
  const _fromDir = new THREE.Vector3();
  const _toDir = new THREE.Vector3();
  const _bendDir = new THREE.Vector3();
  const _elbowTarget = new THREE.Vector3();
  const _poleWorld = new THREE.Vector3();
  const _pivotLocal = new THREE.Vector3();
  const _poseScratch = {
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    pitch: 0,
    mv: 0,
    flags: 0,
    weaponId: "m416",
    reloading: false,
    hp: 100,
    alive: true,
    invulnerable: false,
    iFrames: false,
    protectExpiring: false,
  };
  const _contQuat = typeof THREE.Quaternion === "function" ? new THREE.Quaternion() : null;
  const _parentQuat = typeof THREE.Quaternion === "function" ? new THREE.Quaternion() : null;
  const _desiredWorldQuat = typeof THREE.Quaternion === "function" ? new THREE.Quaternion() : null;
  const _deltaWorldQuat = typeof THREE.Quaternion === "function" ? new THREE.Quaternion() : null;
  const _boneParentQuat = typeof THREE.Quaternion === "function" ? new THREE.Quaternion() : null;
  const _boneLocalQuat = typeof THREE.Quaternion === "function" ? new THREE.Quaternion() : null;
  const _lookMat = typeof THREE.Matrix4 === "function" ? new THREE.Matrix4() : null;
  const _hitboxMat = new THREE.MeshBasicMaterial({ visible: false });
  const _headHitGeo = new THREE.SphereGeometry(0.155, 8, 6);
  const _torsoHitGeo = new THREE.BoxGeometry(0.36, 0.44, 0.24);
  const _hipsHitGeo = new THREE.BoxGeometry(0.34, 0.24, 0.22);
  const _thighHitGeo = new THREE.BoxGeometry(0.16, 0.42, 0.16);
  const _calfHitGeo = new THREE.BoxGeometry(0.14, 0.42, 0.16);

  function resolveRelationForTeam(team) {
    const meta = (typeof getMatchMeta === "function" && getMatchMeta()) || {};
    return resolvePlayerRelation({
      currentMode: meta.currentMode || "TDM",
      meTeam: meta.meTeam || "A",
      targetTeam: team,
    });
  }

  function resolveAccentMaterial(team, relation) {
    const mats = getTeamAccentMats() || {};
    if (mats[relation]) return mats[relation];
    const tKey = team === "A" || team === "B" ? team : "FFA";
    return mats[tKey] || mats.A || mats.FFA || null;
  }

  function resolveShieldColorHex(relation) {
    if (relation === "ally") return ALLY_IFF_META.shieldHex;
    const iff = (typeof getIffState === "function" && getIffState()) || {};
    return getEnemyHighlightPreset(iff.enemyColor).shieldHex;
  }

  function applyRigRelation(rig, team, relation) {
    if (!rig) return;
    const bodyMats =
      typeof getSoldierBodyMats === "function" ? getSoldierBodyMats(rig.characterId || "swat") : null;
    const accMat = resolveAccentMaterial(team, relation);
    // 3B: Blue LED patches on Allies only; completely hidden on real SWAT Enemies for an ultra-clean Valorant silhouette
    const showTeamPatches = rig.isFallback ? true : relation === "ally";

    const resolvedBodyMat =
      bodyMats && (bodyMats[relation] || (relation === "showcase" ? bodyMats.ally : null));
    if (Array.isArray(rig.bodyMeshes) && resolvedBodyMat) {
      for (let i = 0; i < rig.bodyMeshes.length; i++) {
        rig.bodyMeshes[i].material = resolvedBodyMat;
      }
    }
    if (Array.isArray(rig.teamPatchMeshes)) {
      for (let i = 0; i < rig.teamPatchMeshes.length; i++) {
        const pm = rig.teamPatchMeshes[i];
        if (accMat) pm.material = accMat;
        pm.visible = showTeamPatches;
      }
    }
  }

  function addBoneHitbox(parent, name, geo, pos, part, playerId, hitMeshes) {
    if (!parent) return;
    const mesh = new THREE.Mesh(geo, _hitboxMat);
    mesh.name = name;
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.userData.hitTarget = { id: playerId, part };
    parent.add(mesh);
    hitMeshes.push(mesh);
  }

  function buildSkinnedHitboxes(root, playerId) {
    const hitMeshes = [];
    const headBone = resolveRigBone(root, SOLDIER_BONE_ALIASES.head);
    const spineBone = resolveRigBone(root, SOLDIER_BONE_ALIASES.spine);
    const hipsBone = resolveRigBone(root, SOLDIER_BONE_ALIASES.hips);
    const lUpLeg = resolveRigBone(root, SOLDIER_BONE_ALIASES.leftUpLeg);
    const lLeg = resolveRigBone(root, SOLDIER_BONE_ALIASES.leftLeg);
    const rUpLeg = resolveRigBone(root, SOLDIER_BONE_ALIASES.rightUpLeg);
    const rLeg = resolveRigBone(root, SOLDIER_BONE_ALIASES.rightLeg);

    addBoneHitbox(headBone, "hitbox_head", _headHitGeo, [0, 0.14, 0], "head", playerId, hitMeshes);
    addBoneHitbox(spineBone, "hitbox_torso", _torsoHitGeo, [0, 0.08, 0], "body", playerId, hitMeshes);
    addBoneHitbox(hipsBone, "hitbox_hips", _hipsHitGeo, [0, 0, 0], "body", playerId, hitMeshes);
    addBoneHitbox(lUpLeg, "hitbox_thigh_l", _thighHitGeo, [0, 0.2, 0], "limb", playerId, hitMeshes);
    addBoneHitbox(lLeg, "hitbox_calf_l", _calfHitGeo, [0, 0.2, 0], "limb", playerId, hitMeshes);
    addBoneHitbox(rUpLeg, "hitbox_thigh_r", _thighHitGeo, [0, 0.2, 0], "limb", playerId, hitMeshes);
    addBoneHitbox(rLeg, "hitbox_calf_r", _calfHitGeo, [0, 0.2, 0], "limb", playerId, hitMeshes);

    if (hitMeshes.length === 0) {
      addBoneHitbox(root, "hitbox_fallback_body", _torsoHitGeo, [0, 1.0, 0], "body", playerId, hitMeshes);
      addBoneHitbox(root, "hitbox_fallback_head", _headHitGeo, [0, 1.63, 0], "head", playerId, hitMeshes);
    }
    return { hitMeshes, headBone, spineBone };
  }

  const CROUCH_DIR_SET = new Set(CROUCH_DIR_KEYS);

  function buildSoldierActions(mixer, animations) {
    const actions = {};
    if (!mixer || !Array.isArray(animations) || !animations.length) return actions;
    const seenClips = new Set();
    for (const key of SOLDIER_CLIP_KEYS) {
      const clip = findSoldierClip(animations, key);
      if (!clip || seenClips.has(clip)) continue;
      seenClips.add(clip);
      const act = mixer.clipAction(clip);
      if (key === "jump") {
        act.setLoop(THREE.LoopOnce, 1);
        act.clampWhenFinished = true;
      } else {
        act.setLoop(THREE.LoopRepeat, Infinity);
      }
      act.setEffectiveWeight(0);
      actions[key] = act;
    }
    return actions;
  }

  function tagHitMeshes(root, playerId) {
    const hitMeshes = [];
    const headNode = root.getObjectByName("head_group");
    const legL = root.getObjectByName("leg_left");
    const legR = root.getObjectByName("leg_right");
    const headSet = new Set();
    const legSet = new Set();
    if (headNode) headNode.traverse((o) => headSet.add(o));
    if (legL) legL.traverse((o) => legSet.add(o));
    if (legR) legR.traverse((o) => legSet.add(o));

    root.traverse((o) => {
      if (!o.isMesh) return;
      const part = headSet.has(o) ? "head" : legSet.has(o) ? "limb" : "body";
      o.userData.hitTarget = { id: playerId, part };
      hitMeshes.push(o);
    });
    return hitMeshes;
  }

  function buildSoldierVisual(team, playerId, relationOverride = null, characterId = "swat") {
    const relation = relationOverride || resolveRelationForTeam(team);
    const reqCharId = normalizeCharacterId(characterId);
    const protoBundle = getPrototypes(reqCharId) || {};
    const { soldierProto, soldierAnimations } = protoBundle;
    const resolvedCharId = protoBundle.resolvedCharacterId || reqCharId;

    if (!soldierProto) {
      const root = new THREE.Group();
      if (root.scale && typeof root.scale.set === "function") {
        root.scale.set(SOLDIER_SCALE_XZ, SOLDIER_SCALE_Y, SOLDIER_SCALE_XZ);
      }
      const uni = new THREE.MeshStandardMaterial({ color: 0x323b42, roughness: 0.75 });
      const acc = resolveAccentMaterial(team, relation);
      const upper = new THREE.Group();
      upper.position.set(0, 0.96, 0);
      const torso = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.5, 0.22), uni);
      torso.position.set(0, 0.25, 0);
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.08, 0.24), acc);
      strip.position.set(0, 0.36, 0);
      const headGroup = new THREE.Group();
      headGroup.name = "head_group";
      headGroup.position.set(0, 0.5, 0);
      const helm = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 10), acc);
      helm.position.set(0, 0.14, 0);
      headGroup.add(helm);
      const weaponMount = new THREE.Object3D();
      weaponMount.position.set(0.105, 0.31, -0.305);
      upper.add(torso, strip, headGroup, weaponMount);

      const legL = new THREE.Group();
      legL.name = "leg_left";
      legL.position.set(-0.105, 0.86, 0);
      const mL = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.84, 0.14), uni);
      mL.position.set(0, -0.43, 0);
      legL.add(mL);
      const legR = legL.clone();
      legR.name = "leg_right";
      legR.position.x = 0.105;
      root.add(upper, legL, legR);
      return {
        root,
        upper,
        headGroup,
        legL,
        legR,
        weaponMount,
        bodyMeshes: [],
        teamPatchMeshes: [strip, helm],
        hitMeshes: tagHitMeshes(root, playerId),
        characterId: "swat",
        isFallback: true,
      };
    }

    const isSkinned = hasSkinnedMesh(soldierProto);
    const root = isSkinned ? cloneSkinnedHierarchy(soldierProto, THREE) : soldierProto.clone();
    if (root.scale && typeof root.scale.set === "function") {
      root.scale.set(SOLDIER_SCALE_XZ, SOLDIER_SCALE_Y, SOLDIER_SCALE_XZ);
    }
    const bodyMeshes = [];
    const teamPatchMeshes = [];
    root.traverse((o) => {
      o.layers.set(0);
      if (o.isSkinnedMesh) o.frustumCulled = false;
      if (!o.isMesh) return;
      const isTeamPatch =
        o.name.includes("team") ||
        Boolean(o.material && (o.material.name === "TeamColor" || o.material.name === "Soldier_TeamAccent"));
      if (isTeamPatch) {
        teamPatchMeshes.push(o);
      } else if (o.isSkinnedMesh) {
        bodyMeshes.push(o);
      }
    });

    if (isSkinned) {
      const mixer = new THREE.AnimationMixer(root);
      const actions = buildSoldierActions(mixer, soldierAnimations);
      const actionKeys = Object.keys(actions);
      const initialKey =
        relation === "showcase" && actions.showcase_idle
          ? "showcase_idle"
          : actions.idle
            ? "idle"
            : actionKeys[0] || "";
      const initialAct = initialKey ? actions[initialKey] : null;
      const actionWeights = {};
      const targetWeights = {};
      if (initialAct) {
        initialAct.enabled = true;
        initialAct.play();
      }
      for (const k of actionKeys) {
        const w = k === initialKey ? 1 : 0;
        actionWeights[k] = w;
        targetWeights[k] = w;
        actions[k].setEffectiveWeight(w);
      }
      const { hitMeshes, headBone, spineBone } = buildSkinnedHitboxes(root, playerId);
      const hipsBone = resolveRigBone(root, SOLDIER_BONE_ALIASES.hips);
      const lowerSpineBone = resolveRigBone(root, ["mixamorig:Spine", "Spine", "mixamorig:Spine1", "Spine1"]);
      const weaponMount = resolveRigBone(root, SOLDIER_BONE_ALIASES.rightHand);
      const rightHandBone = resolveRigBone(root, ["mixamorig:RightHand", "RightHand", "hand_r", "Hand_R", "CC_Base_R_Hand"]);
      const leftHandBone = resolveRigBone(root, SOLDIER_BONE_ALIASES.leftHand);
      const leftArmBone = resolveRigBone(root, SOLDIER_BONE_ALIASES.leftArm);
      const leftForeArmBone = resolveRigBone(root, SOLDIER_BONE_ALIASES.leftForeArm);
      const rightArmBone = resolveRigBone(root, SOLDIER_BONE_ALIASES.rightArm);
      const rightForeArmBone = resolveRigBone(root, SOLDIER_BONE_ALIASES.rightForeArm);
      const leftUpLegBone = resolveRigBone(root, SOLDIER_BONE_ALIASES.leftUpLeg);
      const leftLegBone = resolveRigBone(root, SOLDIER_BONE_ALIASES.leftLeg);
      const rightUpLegBone = resolveRigBone(root, SOLDIER_BONE_ALIASES.rightUpLeg);
      const rightLegBone = resolveRigBone(root, SOLDIER_BONE_ALIASES.rightLeg);
      const leftFootBone = resolveRigBone(root, ["mixamorig:LeftFoot", "LeftFoot", "foot_l", "CC_Base_L_Foot"]);
      const rightFootBone = resolveRigBone(root, ["mixamorig:RightFoot", "RightFoot", "foot_r", "CC_Base_R_Foot"]);
      const rig = {
        root,
        characterId: resolvedCharId,
        isSkinned: true,
        isFallback: false,
        mixer,
        actions,
        actionKeys,
        actionWeights,
        targetWeights,
        hasDirectionalCrouch: CROUCH_DIR_KEYS.every((k) => Boolean(actions[k])),
        activeAction: initialAct,
        activeState: initialKey,
        lastBlendDur: 0.11,
        hipsBone,
        lowerSpineBone,
        headBone,
        spineBone,
        weaponMount,
        rightHandBone,
        leftHandBone,
        leftArmBone,
        leftForeArmBone,
        rightArmBone,
        rightForeArmBone,
        leftUpLegBone,
        leftLegBone,
        rightUpLegBone,
        rightLegBone,
        leftFootBone,
        rightFootBone,
        bodyMeshes,
        teamPatchMeshes,
        hitMeshes,
      };
      applyRigRelation(rig, team, relation);
      return rig;
    }

    const rig = {
      root,
      characterId: resolvedCharId,
      upper: root.getObjectByName("upper_body") || root,
      headGroup: root.getObjectByName("head_group"),
      armsGroup: root.getObjectByName("arms_group"),
      legL: root.getObjectByName("leg_left"),
      legR: root.getObjectByName("leg_right"),
      weaponMount: root.getObjectByName("weapon_mount"),
      bodyMeshes,
      teamPatchMeshes,
      hitMeshes: tagHitMeshes(root, playerId),
      isFallback: false,
    };
    applyRigRelation(rig, team, relation);
    return rig;
  }

  function updateNameplateSprite(sp, name, hpVal, { compact = false, distM = 0 } = {}) {
    const hpBucket = Math.max(0, Math.min(100, Math.round((hpVal || 0) / 2) * 2));
    const distTag = compact ? Math.max(1, Math.round(distM || 0)) : 0;
    const key = compact ? `C:${distTag}` : `F:${name}:${hpBucket}`;
    if (sp.userData.lastKey === key) return;
    sp.userData.lastKey = key;
    const c = sp.userData.canvas;
    const g = c.getContext("2d");
    g.clearRect(0, 0, c.width, c.height);

    const drawChevron = (cx, topY, halfW, h) => {
      if (typeof g.beginPath === "function") {
        g.beginPath();
        g.moveTo(cx - halfW, topY);
        g.lineTo(cx + halfW, topY);
        g.lineTo(cx, topY + h);
        g.closePath();
        g.fillStyle = ALLY_IFF_META.markerHex;
        g.fill();
        g.lineWidth = 2.5;
        g.strokeStyle = "rgba(4, 10, 18, 0.9)";
        g.stroke();
      } else {
        g.fillStyle = ALLY_IFF_META.markerHex;
        g.fillRect(cx - halfW, topY, halfW * 2, h);
      }
    };

    if (compact) {
      // Compact PUBG/Valorant wall-through ally indicator: crisp larger cyan chevron + meters
      drawChevron(128, 18, 22, 24);
      g.font = "bold 24px sans-serif";
      g.textAlign = "center";
      if (typeof g.strokeText === "function") {
        g.lineWidth = 5;
        g.strokeStyle = "rgba(4, 10, 18, 0.94)";
        g.strokeText(`${distTag}m`, 128, 70);
      }
      g.fillStyle = "#e6f7ff";
      g.fillText(`${distTag}m`, 128, 70);
    } else {
      // Clean full direct-LoS indicator: crisp name + slim HP bar + chevron (no bulky dark box)
      g.font = "bold 24px sans-serif";
      g.textAlign = "center";
      if (typeof g.strokeText === "function") {
        g.lineWidth = 5;
        g.strokeStyle = "rgba(4, 10, 18, 0.94)";
        g.strokeText(name, 128, 26);
      }
      g.fillStyle = "#eef8ff";
      g.fillText(name, 128, 26);

      g.fillStyle = "rgba(4, 10, 18, 0.80)";
      g.fillRect(58, 34, 140, 8);
      g.fillStyle = hpVal > 35 ? ALLY_IFF_META.markerHex : "#ff5245";
      g.fillRect(60, 36, Math.max(0, Math.min(1, (hpVal || 0) / 100)) * 136, 4);

      drawChevron(128, 50, 16, 15);
    }
    sp.userData.tex.needsUpdate = true;
  }

  function makeNameplateSprite(name, hpVal) {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 80;
    const t = new THREE.CanvasTexture(c);
    const sp = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: t,
        transparent: true,
        opacity: 0.94,
        depthTest: false,
        depthWrite: false,
        fog: false,
      }),
    );
    sp.renderOrder = 12;
    sp.scale.set(1.26, 0.39, 1);
    sp.position.set(0, 2.26, 0);
    sp.userData = { canvas: c, tex: t, lastKey: "" };
    updateNameplateSprite(sp, name, hpVal, { compact: false, distM: 10 });
    return sp;
  }

  function syncRemoteWeaponVisibility(av) {
    const wid = av.weaponId || "m416";
    if (av.m416Mesh) av.m416Mesh.visible = wid !== "pistol" && wid !== "sniper" && wid !== "knife";
    if (av.pistolMesh) av.pistolMesh.visible = wid === "pistol";
    if (av.awmMesh) av.awmMesh.visible = wid === "sniper";
    if (av.knifeMesh) av.knifeMesh.visible = wid === "knife";
    av.muzNode =
      wid === "knife"
        ? null
        : wid === "pistol"
          ? av.pistolMuzNode || av.m416MuzNode
          : wid === "sniper"
            ? av.awmMuzNode || av.m416MuzNode
            : av.m416MuzNode;
  }

  function attachWeaponToRig(av) {
    if (!av || !av.rig || !av.rig.weaponMount) return;
    // Parent actual 3D firearm meshes under un-scaled av.weaponPivot (child of av.container scale 1,1,1)
    // when full THREE world transforms exist so non-uniform SOLDIER_SCALE_XZ/Y never stretches or shears guns.
    const canUseUnscaledPivot = Boolean(
      _contQuat &&
      av.container &&
      typeof av.container.worldToLocal === "function" &&
      typeof av.container.add === "function" &&
      typeof av.rig.weaponMount.getWorldPosition === "function",
    );
    let attachParent = av.rig.weaponMount;
    if (canUseUnscaledPivot) {
      if (!av.weaponPivot) {
        av.weaponPivot = new THREE.Group();
        av.weaponPivot.name = "weapon_pivot";
        av.container.add(av.weaponPivot);
      }
      attachParent = av.weaponPivot;
    }

    const { m416WorldProto, pistolWorldProto, awmWorldProto, knifeWorldProto } = getPrototypes();
    if (!av.m416Mesh && m416WorldProto) {
      const w = m416WorldProto.clone();
      w.traverse((o) => {
        o.layers.set(0);
        if (o.name === "reticle_group") o.visible = false;
      });
      w.scale.setScalar(0.96);
      w.position.set(0.0, 0.016, -0.055);
      attachParent.add(w);
      av.m416Mesh = w;
      av.m416MuzNode = w.getObjectByName("muzzle_anchor") || null;
    }
    if (!av.pistolMesh && pistolWorldProto) {
      const pw = pistolWorldProto.clone();
      pw.traverse((o) => o.layers.set(0));
      pw.scale.setScalar(1.06);
      pw.position.set(0.0, 0.012, -0.062);
      attachParent.add(pw);
      av.pistolMesh = pw;
      av.pistolMuzNode = pw.getObjectByName("pistol_muzzle") || null;
    }
    if (!av.awmMesh && awmWorldProto) {
      const aw = awmWorldProto.clone();
      aw.traverse((o) => o.layers.set(0));
      aw.scale.setScalar(0.94);
      aw.position.set(0.0, 0.008, -0.055);
      attachParent.add(aw);
      av.awmMesh = aw;
      av.awmMuzNode = aw.getObjectByName("muzzle_anchor") || null;
    }
    if (!av.knifeMesh && knifeWorldProto) {
      const kw = knifeWorldProto.clone();
      kw.traverse((o) => o.layers.set(0));
      kw.scale.setScalar(1.0);
      kw.position.set(0.0, 0.014, -0.045);
      attachParent.add(kw);
      av.knifeMesh = kw;
    }
    av.weaponAttached = Boolean(av.m416Mesh || av.pistolMesh || av.awmMesh || av.knifeMesh);
    syncRemoteWeaponVisibility(av);
  }

  function swingBoneTowardWorldPoint(bone, tipObj, targetWorldPos) {
    if (
      !bone ||
      !bone.parent ||
      !tipObj ||
      !bone.quaternion ||
      !_deltaWorldQuat ||
      !_boneParentQuat ||
      !_boneLocalQuat ||
      typeof bone.getWorldPosition !== "function" ||
      typeof tipObj.getWorldPosition !== "function" ||
      typeof bone.parent.getWorldQuaternion !== "function"
    ) {
      return;
    }
    bone.getWorldPosition(_armP);
    tipObj.getWorldPosition(_handP);
    _fromDir.subVectors(_handP, _armP);
    _toDir.subVectors(targetWorldPos, _armP);
    if (_fromDir.lengthSq() < 1e-6 || _toDir.lengthSq() < 1e-6) return;
    _fromDir.normalize();
    _toDir.normalize();
    _deltaWorldQuat.setFromUnitVectors(_fromDir, _toDir);
    bone.parent.getWorldQuaternion(_boneParentQuat);
    _boneLocalQuat
      .copy(_boneParentQuat)
      .invert()
      .multiply(_deltaWorldQuat)
      .multiply(_boneParentQuat)
      .multiply(bone.quaternion)
      .normalize();
    bone.quaternion.copy(_boneLocalQuat);
    if (typeof bone.updateMatrixWorld === "function") bone.updateMatrixWorld(true);
  }

  function rotateBoneAroundWorldAxis(bone, worldAxis, angleRad) {
    if (
      !bone ||
      !bone.parent ||
      !bone.quaternion ||
      !_deltaWorldQuat ||
      !_boneParentQuat ||
      !_boneLocalQuat ||
      Math.abs(angleRad) < 1e-5 ||
      typeof _deltaWorldQuat.setFromAxisAngle !== "function" ||
      typeof bone.parent.getWorldQuaternion !== "function"
    ) {
      return;
    }
    _deltaWorldQuat.setFromAxisAngle(worldAxis, angleRad);
    bone.parent.getWorldQuaternion(_boneParentQuat);
    _boneLocalQuat
      .copy(_boneParentQuat)
      .invert()
      .multiply(_deltaWorldQuat)
      .multiply(_boneParentQuat)
      .multiply(bone.quaternion)
      .normalize();
    bone.quaternion.copy(_boneLocalQuat);
    if (typeof bone.updateMatrixWorld === "function") bone.updateMatrixWorld(true);
  }

  function solveRigTwoBoneArm(armBone, foreArmBone, handBone, targetWorldPos, elbowPoleWorldDir) {
    if (
      !armBone ||
      !foreArmBone ||
      !handBone ||
      typeof armBone.getWorldPosition !== "function" ||
      typeof foreArmBone.getWorldPosition !== "function" ||
      typeof handBone.getWorldPosition !== "function" ||
      typeof _armP.distanceTo !== "function" ||
      typeof _bendDir.dot !== "function"
    ) {
      return;
    }
    armBone.getWorldPosition(_armP);
    foreArmBone.getWorldPosition(_elbowP);
    handBone.getWorldPosition(_handP);
    const l1 = _armP.distanceTo(_elbowP);
    const l2 = _elbowP.distanceTo(_handP);
    if (l1 < 0.05 || l2 < 0.05) return;

    _toDir.subVectors(targetWorldPos, _armP);
    const rawDist = Math.sqrt(_toDir.lengthSq());
    if (rawDist < 1e-5) return;
    _toDir.multiplyScalar(1 / rawDist);

    const minDist = Math.abs(l1 - l2) + 0.025;
    const maxDist = (l1 + l2) * 0.982;
    const d = Math.max(minDist, Math.min(maxDist, rawDist));
    const cosA = Math.max(-1, Math.min(1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d)));
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

    _bendDir.copy(elbowPoleWorldDir).addScaledVector(_toDir, -elbowPoleWorldDir.dot(_toDir));
    if (_bendDir.lengthSq() < 1e-6) return;
    _bendDir.normalize();

    _elbowTarget.copy(_armP).addScaledVector(_toDir, l1 * cosA).addScaledVector(_bendDir, l1 * sinA);
    swingBoneTowardWorldPoint(armBone, foreArmBone, _elbowTarget);
    swingBoneTowardWorldPoint(foreArmBone, handBone, targetWorldPos);
  }

  function applyTacticalRifleStance(rig, contQuat, desiredState, aimPitch = 0, posture = null) {
    if (
      !rig ||
      !rig.root ||
      !rig.weaponMount ||
      !contQuat ||
      typeof rig.weaponMount.getWorldPosition !== "function"
    ) {
      return;
    }
    const isRun = desiredState === "run";
    const isCrouchState =
      desiredState === "crouch" || desiredState === "crouch_move" || CROUCH_DIR_SET.has(desiredState);
    const isJump = desiredState === "jump";
    const lowerK = isRun || isCrouchState || isJump ? 0.14 : 1.0;
    const upperK = isJump ? 0.65 : isRun ? 0.85 : isCrouchState ? 0.94 : 1.0;
    const p = posture || {};
    const torsoYaw = Number.isFinite(p.torsoYaw) ? p.torsoYaw : 0;
    const cheekWeld = Number.isFinite(p.cheekWeld) ? p.cheekWeld : 0.32;
    const stockTuck = Number.isFinite(p.stockTuck) ? p.stockTuck : 0.72;
    const headRoll = Number.isFinite(p.headRoll) ? p.headRoll : 0.155;
    const headPitch = Number.isFinite(p.headPitch) ? p.headPitch : 0.175;
    const elbowLift = Number.isFinite(p.elbowLift) ? p.elbowLift : 0;
    const carryDrop = Number.isFinite(p.weaponCarryDrop) ? p.weaponCarryDrop : 0;

    if (typeof rig.root.updateMatrixWorld === "function") {
      rig.root.updateMatrixWorld(true);
    }
    _charFwd.set(0, 0, -1).applyQuaternion(contQuat).normalize();
    _charUp.set(0, 1, 0).applyQuaternion(contQuat).normalize();
    _charRight.set(1, 0, 0).applyQuaternion(contQuat).normalize();

    // 1. Athletic center-of-gravity stance: natural knee flex + planted boots + combat torso blading
    if (lowerK > 0.01) {
      const kneeTheta = 0.135 * lowerK;
      rotateBoneAroundWorldAxis(rig.leftUpLegBone, _charRight, kneeTheta);
      rotateBoneAroundWorldAxis(rig.rightUpLegBone, _charRight, kneeTheta);
      rotateBoneAroundWorldAxis(rig.leftLegBone, _charRight, -2 * kneeTheta);
      rotateBoneAroundWorldAxis(rig.rightLegBone, _charRight, -2 * kneeTheta);
      rotateBoneAroundWorldAxis(rig.leftFootBone, _charRight, kneeTheta);
      rotateBoneAroundWorldAxis(rig.rightFootBone, _charRight, kneeTheta);
      rig.root.position.y -= 0.012 * lowerK;
    }
    const spineTargetBone = rig.lowerSpineBone || rig.spineBone;
    if (Math.abs(torsoYaw) > 0.002) {
      rotateBoneAroundWorldAxis(spineTargetBone, _charUp, torsoYaw * upperK);
    }
    rotateBoneAroundWorldAxis(spineTargetBone, _charRight, (-0.125 - 0.03 * cheekWeld) * upperK);
    // Keep eyes level into optic while tilting head toward stock for natural cheek-weld
    rotateBoneAroundWorldAxis(rig.headBone, _charRight, headPitch * upperK);
    rotateBoneAroundWorldAxis(rig.headBone, _charFwd, headRoll * upperK);
    if (typeof rig.root.updateMatrixWorld === "function") {
      rig.root.updateMatrixWorld(true);
    }

    // 2. Tuck shooting hand back toward right shoulder pocket (or lower into PUBG Low-Ready when carryDrop > 0)
    const rightTip = rig.rightHandBone || rig.weaponMount;
    if (rig.rightArmBone && rig.rightForeArmBone && rightTip) {
      rightTip.getWorldPosition(_rhWorld);
      _targetRightP
        .copy(_rhWorld)
        .addScaledVector(_charFwd, (-0.044 - 0.026 * stockTuck + carryDrop * 0.35) * upperK)
        .addScaledVector(_charUp, (-0.012 + 0.032 * cheekWeld + elbowLift - carryDrop * 0.72) * upperK)
        .addScaledVector(_charRight, (0.012 - 0.016 * cheekWeld) * upperK);
      _poleWorld
        .copy(_charUp)
        .multiplyScalar(-0.84 + 0.18 * cheekWeld - carryDrop * 1.2)
        .addScaledVector(_charRight, 0.48 + 0.10 * cheekWeld)
        .addScaledVector(_charFwd, -0.24);
      solveRigTwoBoneArm(rig.rightArmBone, rig.rightForeArmBone, rightTip, _targetRightP, _poleWorld);
      if (typeof rig.root.updateMatrixWorld === "function") {
        rig.root.updateMatrixWorld(true);
      }
    }

    // 3. Support arm cradles handguard cleanly and dips across chest in Low-Ready / lifts into High-Ready on fire
    if (rig.leftArmBone && rig.leftForeArmBone && rig.leftHandBone) {
      rig.weaponMount.getWorldPosition(_rhWorld);
      _aimDir
        .copy(_charFwd)
        .addScaledVector(_charUp, Math.sin(aimPitch) * 0.72 - carryDrop * 1.65)
        .normalize();
      _targetP
        .copy(_rhWorld)
        .addScaledVector(_aimDir, 0.215)
        .addScaledVector(_charUp, 0.004 + 0.014 * cheekWeld - carryDrop * 0.95)
        .addScaledVector(_charRight, -0.014 + carryDrop * 0.45);
      _poleWorld
        .copy(_charUp)
        .multiplyScalar(-0.94 + 0.12 * cheekWeld)
        .addScaledVector(_charRight, -0.28)
        .addScaledVector(_charFwd, 0.18);
      solveRigTwoBoneArm(rig.leftArmBone, rig.leftForeArmBone, rig.leftHandBone, _targetP, _poleWorld);
    }
  }

  function applyTwoHandedPistolPose(rig, contQuat, isProne, aimPitch = 0, posture = null) {
    if (
      !rig ||
      isProne ||
      !rig.weaponMount ||
      !rig.leftHandBone ||
      !rig.leftArmBone ||
      !_charFwd ||
      typeof rig.weaponMount.getWorldPosition !== "function"
    ) {
      return;
    }
    if (typeof rig.root.updateMatrixWorld === "function") {
      rig.root.updateMatrixWorld(true);
    }
    const carryDrop = posture && Number.isFinite(posture.weaponCarryDrop) ? posture.weaponCarryDrop : 0;
    const cheekWeld = posture && Number.isFinite(posture.cheekWeld) ? posture.cheekWeld : 0.4;
    _charFwd.set(0, Math.sin(aimPitch) * 0.65 - carryDrop * 1.4, -1).normalize().applyQuaternion(contQuat);
    _charUp.set(0, 1, 0).applyQuaternion(contQuat).normalize();
    _charRight.set(1, 0, 0).applyQuaternion(contQuat).normalize();

    if (rig.rightArmBone) {
      if (rig.spineBone && typeof rig.spineBone.getWorldPosition === "function") {
        rig.spineBone.getWorldPosition(_targetRightP);
        _targetRightP
          .addScaledVector(_charFwd, 0.42 - carryDrop * 0.4)
          .addScaledVector(_charUp, -0.085 + 0.045 * cheekWeld - carryDrop * 1.1)
          .addScaledVector(_charRight, 0.025);
      } else {
        rig.weaponMount.getWorldPosition(_targetRightP);
        _targetRightP
          .addScaledVector(_charFwd, 0.15)
          .addScaledVector(_charUp, -0.14 + 0.04 * cheekWeld - carryDrop)
          .addScaledVector(_charRight, -0.04);
      }
      swingBoneTowardWorldPoint(rig.rightArmBone, rig.weaponMount, _targetRightP);
      if (rig.rightForeArmBone) {
        rig.weaponMount.getWorldPosition(_handP);
        if (_handP.distanceTo(_targetRightP) > 0.03) {
          swingBoneTowardWorldPoint(rig.rightForeArmBone, rig.weaponMount, _targetRightP);
        }
      }
      if (typeof rig.root.updateMatrixWorld === "function") {
        rig.root.updateMatrixWorld(true);
      }
    }

    rig.weaponMount.getWorldPosition(_rhWorld);
    _targetP
      .copy(_rhWorld)
      .addScaledVector(_charFwd, -0.025)
      .addScaledVector(_charUp, -0.045)
      .addScaledVector(_charRight, -0.03);
    swingBoneTowardWorldPoint(rig.leftArmBone, rig.leftHandBone, _targetP);
    if (rig.leftForeArmBone) {
      rig.leftHandBone.getWorldPosition(_handP);
      if (_handP.distanceTo(_targetP) > 0.02) {
        swingBoneTowardWorldPoint(rig.leftForeArmBone, rig.leftHandBone, _targetP);
      }
    }
  }

  function applyKnifeStancePose(av, rig, contQuat, aimPitch = 0, nowMs = performance.now()) {
    if (!rig || !rig.rightArmBone || !rig.weaponMount || !_charFwd) return;
    if (typeof rig.root.updateMatrixWorld === "function") rig.root.updateMatrixWorld(true);
    _charFwd.set(0, Math.sin(aimPitch) * 0.65, -1).normalize().applyQuaternion(contQuat);
    _charUp.set(0, 1, 0).applyQuaternion(contQuat).normalize();
    _charRight.set(1, 0, 0).applyQuaternion(contQuat).normalize();

    const swingRem = av && av.meleeSwingUntil > nowMs ? (av.meleeSwingUntil - nowMs) / 260 : 0;
    const p = swingRem > 0 ? Math.sin((1 - swingRem) * Math.PI) : 0;
    const isHeavy = av && av.meleeMode === "heavy";
    const fwdOff = isHeavy ? 0.34 + 0.28 * p : 0.34 + 0.14 * p;
    const rightOff = isHeavy ? 0.16 - 0.10 * p : 0.20 - 0.36 * p;
    const upOff = isHeavy ? -0.10 + 0.06 * p : -0.11 + 0.08 * Math.sin(p * Math.PI);

    if (rig.spineBone && typeof rig.spineBone.getWorldPosition === "function") {
      rig.spineBone.getWorldPosition(_targetRightP);
    } else {
      rig.weaponMount.getWorldPosition(_targetRightP);
    }
    _targetRightP
      .addScaledVector(_charFwd, fwdOff)
      .addScaledVector(_charRight, rightOff)
      .addScaledVector(_charUp, upOff);

    if (rig.rightForeArmBone && rig.rightHandBone) {
      _poleWorld.copy(_charUp).multiplyScalar(-0.82).addScaledVector(_charRight, 0.48);
      solveRigTwoBoneArm(rig.rightArmBone, rig.rightForeArmBone, rig.rightHandBone, _targetRightP, _poleWorld);
    } else {
      swingBoneTowardWorldPoint(rig.rightArmBone, rig.weaponMount, _targetRightP);
    }

    if (rig.leftArmBone && rig.leftForeArmBone && rig.leftHandBone && rig.spineBone) {
      rig.spineBone.getWorldPosition(_targetP);
      _targetP.addScaledVector(_charFwd, 0.28).addScaledVector(_charRight, -0.18).addScaledVector(_charUp, -0.12);
      _poleWorld.copy(_charUp).multiplyScalar(-0.86).addScaledVector(_charRight, -0.42);
      solveRigTwoBoneArm(rig.leftArmBone, rig.leftForeArmBone, rig.leftHandBone, _targetP, _poleWorld);
    }
  }

  function createRemoteAvatar(p) {
    const container = new THREE.Group();
    const relation = resolveRelationForTeam(p.team);
    const charId = normalizeCharacterId(p.characterId);
    const rig = buildSoldierVisual(p.team, p.id, relation, charId);
    container.add(rig.root);

    const muzFlash = new THREE.Mesh(remoteMuzFlashGeo, remoteMuzFlashMat);
    muzFlash.visible = false;
    container.add(muzFlash);

    const nameplate = makeNameplateSprite(p.name, p.hp);
    nameplate.visible = relation === "ally";
    container.add(nameplate);
    scene.add(container);

    const av = {
      id: p.id,
      name: p.name,
      team: p.team,
      characterId: rig.characterId || charId,
      relation,
      container,
      rig,
      hitMeshes: rig.hitMeshes,
      shieldDome: null,
      shieldBaseRing: null,
      shieldHitFlash: 0,
      shieldBlinkActive: false,
      muzFlash,
      muzNode: null,
      weaponPivot: null,
      m416Mesh: null,
      pistolMesh: null,
      awmMesh: null,
      knifeMesh: null,
      m416MuzNode: null,
      pistolMuzNode: null,
      awmMuzNode: null,
      weaponAttached: false,
      nameplate,
      snapshots: [],
      yaw: p.yaw || 0,
      walkPhase: 0,
      flashTimer: 0,
      shotSeq: 0,
      alive: p.alive,
      deathTime: 0,
      weaponId: p.weaponId || "m416",
      reloadEndsAt: 0,
      reloadDurMs: 0,
      radarBlipUntil: 0,
      crouchK: 0,
      proneK: 0,
      gaitYawOffset: 0,
      localVelFwd: 0,
      localVelRight: 0,
      hasLocalVel: false,
      prevWorldX: p.x || 0,
      prevWorldY: p.y || 0,
      prevWorldZ: p.z || 0,
      footstepDist: 0,
      footstepStrideIdx: 0,
      footstepCooldownSec: 0,
      wasAir: Boolean(FLAG.AIR && ((p.flags || 0) & FLAG.AIR)),
      markerOccluded: false,
      nextLosCheckMs: 0,
    };
    attachWeaponToRig(av);
    remotePlayers.set(p.id, av);
    return av;
  }

  function applyAvatarRelation(av, relation) {
    if (!av) return;
    av.relation = relation;
    applyRigRelation(av.rig, av.team, relation);
    if (relation !== "ally") {
      av.nameplate.visible = false;
    }
  }

  function syncAllRelations() {
    for (const av of remotePlayers.values()) {
      const nextRel = resolveRelationForTeam(av.team);
      applyAvatarRelation(av, nextRel);
    }
  }

  function swapAvatarRig(av, team, characterId = av.characterId) {
    av.team = team;
    const reqChar = normalizeCharacterId(characterId);
    const relation = resolveRelationForTeam(team);
    av.relation = relation;
    disposeRigResources(av.rig);
    av.container.remove(av.rig.root);
    av.rig = buildSoldierVisual(team, av.id, relation, reqChar);
    av.characterId = av.rig.characterId || reqChar;
    av.hitMeshes = av.rig.hitMeshes;
    av.weaponAttached = false;
    if (av.weaponPivot) {
      av.container.remove(av.weaponPivot);
      av.weaponPivot = null;
    }
    av.muzNode = av.m416Mesh = av.pistolMesh = av.awmMesh = av.knifeMesh = av.m416MuzNode = av.pistolMuzNode = av.awmMuzNode = null;
    av.container.add(av.rig.root);
    attachWeaponToRig(av);
    applyAvatarRelation(av, relation);
  }

  function upgradeRemoteSoldiers() {
    for (const av of remotePlayers.values()) {
      const bundle = getPrototypes(av.characterId || "swat");
      const proto = bundle && bundle.soldierProto;
      if (!proto) continue;
      const protoIsSkinned = hasSkinnedMesh(proto);
      const expectedChar = bundle.resolvedCharacterId || av.characterId || "swat";
      if (av.rig.isFallback || Boolean(av.rig.isSkinned) !== protoIsSkinned || av.rig.characterId !== expectedChar) {
        swapAvatarRig(av, av.team, av.characterId);
      }
    }
  }

  function upgradeRemoteWeapons() {
    for (const av of remotePlayers.values()) attachWeaponToRig(av);
  }

  function disposeRigResources(rig) {
    if (!rig) return;
    if (rig.mixer) {
      rig.mixer.stopAllAction?.();
      rig.mixer.uncacheRoot?.(rig.root);
    }
    if (rig.isFallback && rig.root && typeof rig.root.traverse === "function") {
      const patchSet = new Set(rig.teamPatchMeshes || []);
      rig.root.traverse((o) => {
        if (!o.isMesh) return;
        o.geometry?.dispose?.();
        if (!patchSet.has(o) && o.material && typeof o.material.dispose === "function") {
          o.material.dispose();
        }
      });
    }
  }

  function disposeAvatarResources(av) {
    if (!av) return;
    disposeRigResources(av.rig);
    if (av.nameplate) {
      av.nameplate.userData?.tex?.dispose?.();
      av.nameplate.material?.dispose?.();
      if (av.nameplate.userData) av.nameplate.userData.canvas = null;
    }
  }

  function removeRemotePlayer(id) {
    const av = remotePlayers.get(id);
    if (!av) return;
    disposeAvatarResources(av);
    scene.remove(av.container);
    remotePlayers.delete(id);
  }

  function clearRemotePlayers() {
    for (const av of remotePlayers.values()) {
      disposeAvatarResources(av);
      scene.remove(av.container);
    }
    remotePlayers.clear();
  }

  function applyEnvMap(targetEnv) {
    for (const av of remotePlayers.values()) {
      av.container.traverse((o) => {
        if (o.isMesh && o.material && "envMap" in o.material && o.material.envMap !== targetEnv) {
          o.material.envMap = targetEnv;
          o.material.needsUpdate = true;
        }
      });
    }
  }

  function gatherEnemyHitMeshes(outArr = []) {
    outArr.length = 0;
    const { currentMode, meTeam } = getMatchMeta();
    for (const av of remotePlayers.values()) {
      if (!av.alive) continue;
      if (currentMode === "TDM" && av.team === meTeam) continue;
      for (let i = 0; i < av.hitMeshes.length; i++) outArr.push(av.hitMeshes[i]);
    }
    return outArr;
  }

  function alignRigWeaponToHands(av, rig, aimPitch = 0, isProne = false, desiredState = "idle", aimTargetWorld = null, recoilKick = 0, posture = null) {
    if (
      !av ||
      !rig ||
      !rig.weaponMount ||
      !rig.weaponMount.parent ||
      !_contQuat ||
      !_parentQuat ||
      !_desiredWorldQuat ||
      !_lookMat ||
      typeof rig.weaponMount.getWorldPosition !== "function" ||
      typeof rig.weaponMount.parent.getWorldQuaternion !== "function"
    ) {
      return;
    }
    if (typeof rig.weaponMount.parent.updateWorldMatrix === "function") {
      rig.weaponMount.parent.updateWorldMatrix(true, false);
    } else {
      av.container.updateMatrixWorld(true);
    }
    const lowReadyPitch = posture && Number.isFinite(posture.weaponLowReadyPitch) ? posture.weaponLowReadyPitch : 0;
    const convergePref = posture && Number.isFinite(posture.barrelConvergeWeight) ? posture.barrelConvergeWeight : 0.9;
    _contQuat.copy(av.container.quaternion);
    _charFwd.set(0, Math.sin(aimPitch) * (isProne ? 0.24 : 0.78) + lowReadyPitch, -1).normalize().applyQuaternion(_contQuat);
    _charUp.set(0, 1, 0).applyQuaternion(_contQuat);

    rig.weaponMount.getWorldPosition(_rhWorld);
    let hasConvergedTarget = false;
    if (aimTargetWorld && Number.isFinite(aimTargetWorld.x) && Number.isFinite(aimTargetWorld.y) && Number.isFinite(aimTargetWorld.z)) {
      _handDir.set(aimTargetWorld.x - _rhWorld.x, aimTargetWorld.y - _rhWorld.y, aimTargetWorld.z - _rhWorld.z);
      if (_handDir.lengthSq() > 0.0625) {
        _handDir.normalize();
        hasConvergedTarget = true;
      }
    }

    let hasHandAim = false;
    if (
      !hasConvergedTarget &&
      av.weaponId !== "pistol" &&
      av.weaponId !== "knife" &&
      rig.leftHandBone &&
      typeof rig.leftHandBone.getWorldPosition === "function"
    ) {
      if (typeof rig.leftHandBone.updateWorldMatrix === "function") {
        rig.leftHandBone.updateWorldMatrix(true, false);
      }
      rig.leftHandBone.getWorldPosition(_lhWorld);
      _handDir.subVectors(_lhWorld, _rhWorld);
      if (_handDir.lengthSq() > 1e-4) {
        _handDir.normalize();
        hasHandAim = true;
      }
    }

    if (hasConvergedTarget) {
      const baseWeight = isProne ? 0.65 : desiredState === "jump" ? 0.72 : 0.92;
      const convWeight = Math.min(baseWeight, convergePref);
      _aimDir.copy(_charFwd).multiplyScalar(1 - convWeight).addScaledVector(_handDir, convWeight);
    } else if (hasHandAim) {
      const isCrouchState =
        desiredState === "crouch" || desiredState === "crouch_move" || CROUCH_DIR_SET.has(desiredState);
      const handWeight =
        desiredState === "showcase_idle"
          ? 1.0
          : desiredState === "prone"
            ? 0.25
            : desiredState === "prone_move"
              ? 0.1
              : isCrouchState
                ? 0.85
                : desiredState === "run"
                  ? 0.82
                  : 0.88;
      _aimDir.copy(_charFwd).multiplyScalar(1 - handWeight).addScaledVector(_handDir, handWeight);
    } else {
      _aimDir.copy(_charFwd);
    }

    if (desiredState === "jump") {
      _aimDir.y = Math.max(-0.42, Math.min(0.28, _aimDir.y));
    } else if (isProne) {
      _aimDir.y = Math.max(-0.22, Math.min(0.18, _aimDir.y));
    } else {
      _aimDir.y = Math.max(-0.58, Math.min(0.58, _aimDir.y));
    }
    const kickVal = Number.isFinite(recoilKick) && recoilKick > 0 ? Math.min(0.14, recoilKick) : 0;
    if (kickVal > 0 && av.weaponId !== "knife") {
      _aimDir.addScaledVector(_charUp, kickVal * 0.35);
    }
    if (_aimDir.lengthSq() > 1e-5) {
      _aimDir.normalize();
      _lookMat.lookAt(_zeroVec, _aimDir, _charUp);
      _desiredWorldQuat.setFromRotationMatrix(_lookMat);
      rig.weaponMount.parent.getWorldQuaternion(_parentQuat);
      rig.weaponMount.quaternion.copy(_parentQuat).invert().multiply(_desiredWorldQuat);
      rig.weaponMount.updateMatrixWorld(true);

      if (av.weaponPivot && typeof av.container.worldToLocal === "function") {
        const isShowcase = desiredState === "showcase_idle";
        const isPistol = av.weaponId === "pistol";
        const kickBack = kickVal > 0 && av.weaponId !== "knife" ? Math.min(0.055, kickVal * 0.42) : 0;
        const fwdOff = (isShowcase ? 0.068 : isPistol ? 0.024 : isProne ? -0.018 : -0.036) - kickBack;
        const upOff = isShowcase ? -0.024 : isPistol ? -0.012 : -0.004;
        _pivotLocal
          .copy(_rhWorld)
          .addScaledVector(_aimDir, fwdOff)
          .addScaledVector(_charUp, upOff);
        av.container.worldToLocal(_pivotLocal);
        av.weaponPivot.position.copy(_pivotLocal);
        av.weaponPivot.quaternion.copy(_contQuat).invert().multiply(_desiredWorldQuat);
        av.weaponPivot.updateMatrixWorld(true);
      }
    }
  }

  function createShowcaseAvatar(parentGroup, { characterId = "swat", weaponId = "m416" } = {}) {
    if (!parentGroup) return null;
    const container = new THREE.Group();
    const reqChar = normalizeCharacterId(characterId);
    const rig = buildSoldierVisual("A", "__room_preview__", "showcase", reqChar);
    container.add(rig.root);
    parentGroup.add(container);

    const showcase = {
      id: "__room_preview__",
      team: "A",
      characterId: rig.characterId || reqChar,
      relation: "showcase",
      container,
      rig,
      weaponPivot: null,
      m416Mesh: null,
      pistolMesh: null,
      awmMesh: null,
      knifeMesh: null,
      m416MuzNode: null,
      pistolMuzNode: null,
      awmMuzNode: null,
      muzNode: null,
      weaponAttached: false,
      weaponId: weaponId || "m416",
    };
    attachWeaponToRig(showcase);
    stepShowcaseAvatar(showcase, 0.016);
    return showcase;
  }

  function stepShowcaseAvatar(showcase, dt = 0.016) {
    if (!showcase || !showcase.rig) return;
    const rig = showcase.rig;
    let targetKey = "idle";
    if (rig.isSkinned && rig.mixer) {
      targetKey =
        rig.actions && rig.actions.showcase_idle
          ? "showcase_idle"
          : rig.actions && rig.actions.idle
            ? "idle"
            : (rig.actionKeys && rig.actionKeys[0]) || "idle";
      if (targetKey && rig.targetWeights) {
        for (let i = 0; i < rig.actionKeys.length; i++) {
          const k = rig.actionKeys[i];
          const w = k === targetKey ? 1 : 0;
          rig.targetWeights[k] = w;
          rig.actionWeights[k] = w;
          if (rig.actions[k]) {
            if (w > 0) {
              rig.actions[k].enabled = true;
              if (typeof rig.actions[k].play === "function") rig.actions[k].play();
            }
            rig.actions[k].setEffectiveWeight(w);
          }
        }
      }
      rig.mixer.update(dt);
    }
    if (typeof showcase.container.updateMatrixWorld === "function") {
      showcase.container.updateMatrixWorld(true);
    }
    alignRigWeaponToHands(showcase, rig, 0, false, targetKey === "showcase_idle" ? "showcase_idle" : "idle");
  }

  function stepAvatarFootsteps(av, pose, { dt, horizStep, isTeleportStep, isMovingPose, estVy, isProne, targetCrouch }) {
    if (!snd || typeof canEmitFootsteps !== "function" || !canEmitFootsteps()) return;
    av.footstepCooldownSec = Math.max(0, (av.footstepCooldownSec || 0) - dt);
    const isAirPose = Boolean(FLAG.AIR && (pose.flags & FLAG.AIR));
    const flagsSprinting = Boolean(FLAG.SPRINT && (pose.flags & FLAG.SPRINT));
    const stance = isProne ? "prone" : targetCrouch > 0.5 ? "crouch" : "stand";
    const pos3 = { x: pose.x, y: pose.y, z: pose.z };

    if (av.wasAir && !isAirPose && estVy < -2.2 && !isTeleportStep && typeof snd.remoteLand === "function") {
      const surf = typeof resolveSurfaceAt === "function" ? resolveSurfaceAt(pos3, false) : { baseSurface: "concrete", hasPuddle: false };
      snd.remoteLand(pos3, { ...surf, impactVy: estVy, actorId: av.id });
    }
    av.wasAir = isAirPose;

    if (!isAirPose && !isTeleportStep && horizStep > 1e-4 && isMovingPose && typeof snd.remoteFootstep === "function") {
      const stepStride = isProne ? 0.95 : targetCrouch > 0.5 ? 1.24 : 1.54;
      av.footstepDist = (av.footstepDist || 0) + horizStep;
      const nextIdx = Math.floor(av.footstepDist / stepStride);
      if (nextIdx !== av.footstepStrideIdx) {
        av.footstepStrideIdx = nextIdx;
        if (av.footstepCooldownSec <= 0) {
          av.footstepCooldownSec = 0.145;
          const surf = typeof resolveSurfaceAt === "function" ? resolveSurfaceAt(pos3, false) : { baseSurface: "concrete", hasPuddle: false };
          snd.remoteFootstep(pos3, {
            ...surf,
            stance,
            isSprinting: flagsSprinting || pose.mv >= 1.18,
            speedRatio: pose.mv || 1.0,
            actorId: av.id,
          });
        }
      }
    }
  }

  function updateRemotePlayers(dt) {
    const nowMs = performance.now();
    const renderTime = Date.now() + net.clockOffsetMs - INTERP_DELAY_MS;
    const { currentMode, meTeam } = getMatchMeta();
    const camObjForDist = typeof getCamera === "function" ? getCamera() : null;

    for (const av of remotePlayers.values()) {
      const snaps = av.snapshots;
      if (!snaps.length) continue;
      while (snaps.length >= 2 && snaps[1].t <= renderTime) snaps.shift();
      let pose = snaps[0];
      if (snaps.length >= 2 && snaps[1].t > snaps[0].t) {
        const alpha = Math.max(0, Math.min(1, (renderTime - snaps[0].t) / (snaps[1].t - snaps[0].t)));
        _poseScratch.x = THREE.MathUtils.lerp(snaps[0].x, snaps[1].x, alpha);
        _poseScratch.y = THREE.MathUtils.lerp(snaps[0].y, snaps[1].y, alpha);
        _poseScratch.z = THREE.MathUtils.lerp(snaps[0].z, snaps[1].z, alpha);
        _poseScratch.yaw = lerpAngle(snaps[0].yaw, snaps[1].yaw, alpha);
        _poseScratch.pitch = THREE.MathUtils.lerp(snaps[0].pitch, snaps[1].pitch, alpha);
        _poseScratch.mv = THREE.MathUtils.lerp(snaps[0].mv, snaps[1].mv, alpha);
        _poseScratch.flags = snaps[1].flags || 0;
        _poseScratch.weaponId = snaps[1].weaponId || av.weaponId;
        _poseScratch.characterId = snaps[1].characterId || av.characterId;
        _poseScratch.reloading = Boolean(snaps[1].reloading);
        _poseScratch.hp = snaps[1].hp;
        _poseScratch.alive = snaps[1].alive;
        _poseScratch.invulnerable = snaps[1].invulnerable;
        _poseScratch.iFrames = snaps[1].iFrames;
        _poseScratch.protectExpiring = snaps[1].protectExpiring;
        pose = _poseScratch;
      }

      if (av.alive !== pose.alive) {
        if (av.alive && !pose.alive) {
          av.deathTime = 0;
          av.reloadEndsAt = 0;
        }
        av.localVelFwd = 0;
        av.localVelRight = 0;
        av.hasLocalVel = false;
        av.gaitYawOffset = 0;
        av.footstepDist = 0;
        av.footstepStrideIdx = 0;
        av.footstepCooldownSec = 0;
        av.wasAir = Boolean(FLAG.AIR && ((pose.flags || 0) & FLAG.AIR));
      }
      if (pose.characterId) {
        const nextChar = normalizeCharacterId(pose.characterId);
        const targetBundle = getPrototypes(nextChar);
        const resolvedNext = (targetBundle && targetBundle.resolvedCharacterId) || nextChar;
        if (av.characterId !== resolvedNext || (av.rig && av.rig.characterId !== resolvedNext)) {
          swapAvatarRig(av, av.team, nextChar);
        }
      }
      if (pose.weaponId && pose.weaponId !== av.weaponId && nowMs >= (av.weaponLockUntil || 0)) {
        av.weaponId = pose.weaponId;
        av.reloadEndsAt = 0;
        syncRemoteWeaponVisibility(av);
      }
      if (!pose.reloading && av.reloadEndsAt > nowMs + 250) {
        av.reloadEndsAt = 0;
      }
      const stepWorldDx = pose.x - (av.prevWorldX !== undefined ? av.prevWorldX : pose.x);
      const prevWorldY = av.prevWorldY !== undefined ? av.prevWorldY : pose.y;
      const stepWorldDz = pose.z - (av.prevWorldZ !== undefined ? av.prevWorldZ : pose.z);
      const estVy = dt > 1e-4 ? (pose.y - prevWorldY) / dt : 0;
      av.prevWorldX = pose.x;
      av.prevWorldY = pose.y;
      av.prevWorldZ = pose.z;

      const rawHorizStep = Math.hypot(stepWorldDx, stepWorldDz);
      const isTeleportStep = rawHorizStep > 1.5;
      const horizStep = isTeleportStep ? 0 : rawHorizStep;
      const intent = decodeMoveIntentFromFlags(pose.flags, FLAG);
      const isMovingPose = pose.mv > 0.08 || (intent.hasIntent && (intent.fwd !== 0 || intent.right !== 0));

      av.alive = pose.alive;
      av.flags = pose.flags || 0;
      av.yaw = pose.yaw;
      av.container.position.set(pose.x, pose.y, pose.z);
      av.container.rotation.y = pose.yaw;

      const expectedRelation = resolvePlayerRelation({ currentMode, meTeam, targetTeam: av.team });
      if (av.relation !== expectedRelation) {
        applyAvatarRelation(av, expectedRelation);
      }

      if (!pose.alive) {
        av.deathTime += dt;
        av.container.visible = av.deathTime < 2.2;
        const drop = Math.min(1, av.deathTime * 4.5);
        av.rig.root.rotation.x = -drop * Math.PI * 0.48;
        av.rig.root.position.y = drop * 0.16;
        if (av.weaponPivot) av.weaponPivot.visible = false;
        av.shieldHitFlash = 0;
        av.shieldBlinkActive = false;
        av.nameplate.visible = false;
        continue;
      }

      av.container.visible = true;
      if (av.weaponPivot) av.weaponPivot.visible = true;
      av.rig.root.rotation.x = 0;
      const isProne = Boolean(FLAG.PRONE && (pose.flags & FLAG.PRONE));
      const targetCrouch = !isProne && (pose.flags & FLAG.CROUCH) ? 1 : 0;
      av.crouchK += (targetCrouch - av.crouchK) * Math.min(1, 14 * dt);
      av.proneK = (av.proneK || 0) + ((isProne ? 1 : 0) - (av.proneK || 0)) * Math.min(1, 12 * dt);

      if (av.shieldHitFlash > 0) av.shieldHitFlash = Math.max(0, av.shieldHitFlash - dt);
      const isProt = Boolean(pose.invulnerable || pose.iFrames);
      const blink = computeProtectionBlinkState(nowMs / 1000, {
        active: isProt,
        iFrames: Boolean(pose.iFrames),
        expiring: Boolean(pose.protectExpiring),
        hitFlash: av.shieldHitFlash,
      });

      // CS2-style Spawn Protection: blink the operator body directly while keeping their Ally/Enemy uniform tint!
      const isProtectedBlink = (isProt || av.shieldHitFlash > 0) && blink.blinkOn;
      av.shieldBlinkActive = Boolean(isProt || av.shieldHitFlash > 0);
      const bodyMats =
        typeof getSoldierBodyMats === "function"
          ? getSoldierBodyMats((av.rig && av.rig.characterId) || av.characterId || "swat")
          : null;
      if (av.rig && Array.isArray(av.rig.bodyMeshes) && av.rig.bodyMeshes.length && bodyMats) {
        const protMat =
          av.relation === "ally"
            ? bodyMats.protectedAlly || bodyMats.protected
            : bodyMats.protectedEnemy || bodyMats.protected;
        const targetMat = isProtectedBlink && protMat ? protMat : bodyMats[av.relation] || null;
        if (targetMat && av.rig.bodyMeshes[0].material !== targetMat) {
          for (let i = 0; i < av.rig.bodyMeshes.length; i++) {
            av.rig.bodyMeshes[i].material = targetMat;
          }
        }
        if (camObjForDist && camObjForDist.position) {
          const cdx = pose.x - camObjForDist.position.x;
          const cdz = pose.z - camObjForDist.position.z;
          const nearShadow = cdx * cdx + cdz * cdz <= 784;
          for (let i = 0; i < av.rig.bodyMeshes.length; i++) {
            if (av.rig.bodyMeshes[i].castShadow !== nearShadow) {
              av.rig.bodyMeshes[i].castShadow = nearShadow;
            }
          }
        }
      }

      const targetPlateY = isProne ? 0.96 : targetCrouch ? 1.70 : 2.24;
      av.nameplate.position.y += (targetPlateY - av.nameplate.position.y) * Math.min(1, 12 * dt);

      // Show smart wall-through markers ONLY on teammates in TDM (hide on all enemies & FFA)
      if (av.relation === "ally") {
        const camObj = typeof getCamera === "function" ? getCamera() : null;
        if (camObj && camObj.position && typeof _markerNdc.project === "function") {
          const anchorY = isProne ? 0.46 : targetCrouch ? 1.14 : 1.66;
          _markerWorldPos.set(pose.x, pose.y + av.nameplate.position.y, pose.z);
          const dx = pose.x - camObj.position.x;
          const dy = pose.y + anchorY - camObj.position.y;
          const dz = pose.z - camObj.position.z;
          const dist = Math.hypot(dx, dy, dz);

          // 10 Hz throttled LoS check per ally (zero-GC) to switch full vs compact wall-through chevron
          if (nowMs >= (av.nextLosCheckMs || 0)) {
            av.nextLosCheckMs = nowMs + 100;
            let occluded = false;
            if (dist > 0.6) {
              const invD = 1 / dist;
              const col = typeof getActiveCollision === "function" ? getActiveCollision() : null;
              if (col && typeof col.raycastShot === "function") {
                const hit = col.raycastShot(
                  camObj.position.x,
                  camObj.position.y,
                  camObj.position.z,
                  dx * invD,
                  dy * invD,
                  dz * invD,
                  dist - 0.35,
                );
                occluded = Boolean(hit);
              } else if (_losRay) {
                const solids = typeof getSolidMeshes === "function" ? getSolidMeshes() : [];
                if (solids && solids.length) {
                  _losDir.set(dx * invD, dy * invD, dz * invD);
                  _losRay.set(camObj.position, _losDir);
                  _losRay.far = Math.max(0.1, dist - 0.35);
                  occluded = _losRay.intersectObjects(solids, false).length > 0;
                }
              }
            }
            av.markerOccluded = occluded;
          }

          _markerNdc.copy(_markerWorldPos).project(camObj);
          const behindCamera = _markerNdc.z > 1.0;
          const ndcDist = Math.hypot(_markerNdc.x, _markerNdc.y);
          const adsVal = typeof getLocalAds === "function" ? getLocalAds() : 0;
          const layout = computeFriendlyMarkerLayout({
            dist,
            occluded: Boolean(av.markerOccluded),
            ndcDist,
            ads: adsVal,
            behindCamera,
          });
          av.nameplate.visible = layout.visible;
          if (layout.visible) {
            if (av.nameplate.material) av.nameplate.material.opacity = layout.opacity;
            av.nameplate.scale.set(1.26 * layout.scale, 0.39 * layout.scale, 1);
            updateNameplateSprite(av.nameplate, av.name, pose.hp, {
              compact: layout.compact,
              distM: dist,
            });
          }
        } else {
          av.nameplate.visible = true;
          updateNameplateSprite(av.nameplate, av.name, pose.hp, { compact: false, distM: 10 });
        }
      } else {
        av.nameplate.visible = false;
      }

      if (av.rig.isSkinned) {
        const rig = av.rig;

        // Shared movement step vectors & intent decoded before rig branch
        const snY = Math.sin(pose.yaw);
        const csY = Math.cos(pose.yaw);
        const fwdStep = isTeleportStep ? 0 : -snY * stepWorldDx - csY * stepWorldDz;
        const rightStep = isTeleportStep ? 0 : csY * stepWorldDx - snY * stepWorldDz;

        if (isTeleportStep) {
          av.localVelFwd = 0;
          av.localVelRight = 0;
          av.hasLocalVel = false;
          av.gaitYawOffset = 0;
        } else if (intent.hasIntent && (intent.fwd !== 0 || intent.right !== 0)) {
          const normI = Math.hypot(intent.fwd, intent.right) || 1;
          const speedEst = Math.max(1.8, (pose.mv || 0.55) * 5.8);
          const targetFwd = (intent.fwd / normI) * speedEst;
          const targetRight = (intent.right / normI) * speedEst;
          if (!av.hasLocalVel) {
            av.localVelFwd = targetFwd;
            av.localVelRight = targetRight;
            av.hasLocalVel = true;
          } else {
            const kFast = 1 - Math.exp(-dt * 28);
            // Snap axis immediately on direct W<->S or A<->D reversal so crouch direction never lags behind
            av.localVelFwd = targetFwd * av.localVelFwd < -0.05 ? targetFwd : av.localVelFwd + (targetFwd - av.localVelFwd) * kFast;
            av.localVelRight =
              targetRight * av.localVelRight < -0.05 ? targetRight : av.localVelRight + (targetRight - av.localVelRight) * kFast;
          }
        } else if (dt > 1e-4 && horizStep > 1e-4 && isMovingPose) {
          const instFwd = fwdStep / dt;
          const instRight = rightStep / dt;
          if (!av.hasLocalVel) {
            av.localVelFwd = instFwd;
            av.localVelRight = instRight;
            av.hasLocalVel = true;
          } else {
            const kVel = 1 - Math.exp(-dt * 18);
            av.localVelFwd += (instFwd - av.localVelFwd) * kVel;
            av.localVelRight += (instRight - av.localVelRight) * kVel;
          }
        } else if (!isMovingPose) {
          const kDecay = Math.exp(-dt * 20);
          av.localVelFwd *= kDecay;
          av.localVelRight *= kDecay;
          if (Math.hypot(av.localVelFwd, av.localVelRight) < 0.05) {
            av.localVelFwd = 0;
            av.localVelRight = 0;
            av.hasLocalVel = false;
          }
        }

        const desiredState = selectSoldierAnimState({
          alive: pose.alive,
          mv: pose.mv,
          flags: pose.flags,
          FLAG,
          fwdVel: av.localVelFwd,
          rightVel: av.localVelRight,
          hasDirectionalCrouch: rig.hasDirectionalCrouch,
        });
        const isDirectionalCrouchMove = Boolean(rig.hasDirectionalCrouch && CROUCH_DIR_SET.has(desiredState));
        const hasDedicatedCrouch = Boolean(rig.actions.crouch || rig.hasDirectionalCrouch);
        const hasDedicatedProne = Boolean(rig.actions.prone || rig.actions.prone_move);
        if (isProne && !hasDedicatedProne) {
          rig.root.rotation.x = -av.proneK * Math.PI * 0.44;
          rig.root.position.y = av.proneK * 0.22;
        } else {
          rig.root.position.y = hasDedicatedCrouch || isProne ? 0 : -0.44 * av.crouchK;
        }

        let jumpLeanX = 0;
        if (rig.mixer && rig.actionKeys && rig.actionKeys.length) {
          const prevState = rig.activeState;
          const targetWeights = rig.targetWeights;
          for (let i = 0; i < rig.actionKeys.length; i++) {
            targetWeights[rig.actionKeys[i]] = 0;
          }

          if (isDirectionalCrouchMove) {
            const cw = computeCrouchDirectionalWeights(av.localVelFwd, av.localVelRight);
            targetWeights.crouch_forward = cw.crouch_forward;
            targetWeights.crouch_backward = cw.crouch_backward;
            targetWeights.crouch_left = cw.crouch_left;
            targetWeights.crouch_right = cw.crouch_right;
          } else {
            const singleKey = rig.actions[desiredState]
              ? desiredState
              : desiredState === "crouch_move" && rig.actions.crouch
                ? "crouch"
                : desiredState === "prone_move" && rig.actions.prone
                  ? "prone"
                  : rig.actions.idle
                    ? "idle"
                    : rig.actionKeys[0];
            if (singleKey) targetWeights[singleKey] = 1;
          }

          const isJumpTransition = prevState === "jump" || desiredState === "jump";
          const isCrouchDirPivot = CROUCH_DIR_SET.has(prevState) && isDirectionalCrouchMove;
          const blendDur = isJumpTransition ? 0.07 : isCrouchDirPivot ? 0.085 : 0.11;

          // Capture normalized cycle phase from lead running crouch clip so newly blended crouch clips lock stride phase
          let leadCrouchPhase = null;
          if (isDirectionalCrouchMove) {
            let bestW = 0;
            for (let i = 0; i < CROUCH_DIR_KEYS.length; i++) {
              const ck = CROUCH_DIR_KEYS[i];
              const act = rig.actions[ck];
              const curW = rig.actionWeights[ck] || 0;
              const running = act && (typeof act.isRunning === "function" ? act.isRunning() : Boolean(act.playing));
              if (running && curW > bestW && act.clip && act.clip.duration > 0) {
                bestW = curW;
                leadCrouchPhase = (((act.time || 0) / act.clip.duration) % 1 + 1) % 1;
              }
            }
          }

          stepNormalizedActionWeights(rig.actionWeights, targetWeights, rig.actionKeys, dt, blendDur);

          const rawSpeedMps = dt > 1e-4 && horizStep > 1e-4 ? horizStep / dt : 0;
          const smoothedSpeedMps = Math.hypot(av.localVelFwd, av.localVelRight);
          const effSpeedMps = rawSpeedMps > 0.25 ? rawSpeedMps : smoothedSpeedMps;
          const mvNorm = effSpeedMps > 0.25 ? Math.max(0.25, Math.min(1.5, effSpeedMps / 5.5)) : pose.mv;
          const isBackpedal = !isDirectionalCrouchMove && effSpeedMps > 0.25 && av.localVelFwd < -0.25 * effSpeedMps;

          if (desiredState === "jump" && rig.actions.jump && rig.actions.run) {
            const jb = computeJumpBlendProfile(effSpeedMps);
            targetWeights.jump = jb.jumpWeight;
            targetWeights.run = jb.runWeight;
            jumpLeanX = jb.torsoLeanX;
            stepNormalizedActionWeights(rig.actionWeights, targetWeights, rig.actionKeys, dt, blendDur);
          }

          // Standing run uses 1 forward clip -> keep gentle pelvis alignment; Prone diagonal uses hip yaw + spine counter-rotation
          let targetGaitYaw = 0;
          if (desiredState === "prone_move") {
            targetGaitYaw = computeProneDiagonalYaw(av.localVelFwd, av.localVelRight);
          } else if (desiredState === "run" || (desiredState === "crouch_move" && !rig.hasDirectionalCrouch)) {
            if (effSpeedMps > 0.25) {
              const localStrafeRatio = Math.atan2(av.localVelRight, Math.abs(av.localVelFwd) + 1e-4);
              targetGaitYaw = Math.max(-0.34, Math.min(0.34, (isBackpedal ? -localStrafeRatio : localStrafeRatio) * 0.65));
            }
          }
          av.gaitYawOffset = (av.gaitYawOffset || 0) + (targetGaitYaw - (av.gaitYawOffset || 0)) * Math.min(1, 12 * dt);

          const dirSign = isBackpedal ? -0.88 : 1.0;
          const runScale = Math.max(0.95, Math.min(2.35, mvNorm * 2.05)) * dirSign;
          const crouchSpeedRef = effSpeedMps > 0.25 ? effSpeedMps : pose.mv * 3.19;
          const dirCrouchScale = Math.max(0.72, Math.min(1.48, crouchSpeedRef / 2.75));
          const legacyCrouchScale = Math.max(0.85, Math.min(1.9, mvNorm * 1.9)) * dirSign;
          const proneMoveScale = Math.max(0.85, Math.min(1.55, (mvNorm || 0.55) / 0.45)) * dirSign;

          for (let i = 0; i < rig.actionKeys.length; i++) {
            const key = rig.actionKeys[i];
            const act = rig.actions[key];
            if (!act) continue;
            const w = rig.actionWeights[key] || 0;
            const isRunning = typeof act.isRunning === "function" ? act.isRunning() : Boolean(act.playing);
            if (w > 0) {
              act.enabled = true;
              if (!isRunning || (key === "jump" && prevState !== "jump" && desiredState === "jump")) {
                if (key === "jump") {
                  act.reset();
                } else if (CROUCH_DIR_SET.has(key) && leadCrouchPhase !== null && act.clip && act.clip.duration > 0) {
                  act.time = leadCrouchPhase * act.clip.duration;
                }
                act.play();
              }
              act.setEffectiveWeight(w);
              if (key === "run") act.setEffectiveTimeScale(runScale);
              else if (CROUCH_DIR_SET.has(key)) act.setEffectiveTimeScale(dirCrouchScale);
              else if (key === "crouch_move") act.setEffectiveTimeScale(legacyCrouchScale);
              else if (key === "prone_move") act.setEffectiveTimeScale(proneMoveScale);
              else act.setEffectiveTimeScale(1.0);
            } else {
              act.setEffectiveWeight(0);
              if (isRunning && typeof act.stop === "function") act.stop();
            }
          }

          rig.activeState = desiredState;
          rig.activeAction = rig.actions[desiredState] || rig.activeAction;
          rig.lastBlendDur = blendDur;
          rig.mixer.update(dt);
        }

        // Apply subtle pelvis directional alignment & counter-rotate spine so chest/rifle stays aimed at opponent
        if (Math.abs(av.gaitYawOffset || 0) > 0.002) {
          rig.root.rotation.y = av.gaitYawOffset;
          if (rig.spineBone) rig.spineBone.rotation.y -= av.gaitYawOffset * 0.85;
        } else {
          rig.root.rotation.y = 0;
        }

        const pitchScale = isProne ? 0.3 : 1.0;
        if (rig.spineBone) rig.spineBone.rotation.x += pose.pitch * 0.28 * pitchScale + jumpLeanX;
        if (rig.headBone) rig.headBone.rotation.x += pose.pitch * 0.52 * pitchScale;

        // Pull both arms into chest-forward two-handed pistol hold when Glock-17 is active,
        // or seat M416/AWM stock into right shoulder with athletic combat stance & bent support arm
        if (_contQuat && !isProne) {
          _contQuat.copy(av.container.quaternion);
          if (av.weaponId === "knife") {
            applyKnifeStancePose(av, rig, _contQuat, pose.pitch, nowMs);
          } else if (av.weaponId === "pistol") {
            applyTwoHandedPistolPose(rig, _contQuat, isProne, pose.pitch);
          } else if (desiredState === "idle" || desiredState === "run") {
            applyTacticalRifleStance(rig, _contQuat, desiredState, pose.pitch);
          }
        }

        // Align un-sheared weaponPivot (plus weaponMount telemetry bone) squarely into palm-to-palm sightline
        alignRigWeaponToHands(av, rig, pose.pitch, isProne, desiredState);
      } else {
        if (av.proneK > 0.02) {
          av.rig.root.rotation.x = -av.proneK * Math.PI * 0.44;
          av.rig.root.position.y = av.proneK * 0.22;
        } else {
          av.rig.root.position.y = -0.44 * av.crouchK;
        }
        if (av.rig.upper && !av.rig.isFallback) {
          av.rig.upper.rotation.x = pose.pitch * 0.45 + 0.18 * av.crouchK;
        }
        if (av.rig.headGroup) av.rig.headGroup.rotation.x = pose.pitch * 0.55;

        if (av.rig.armsGroup) {
          if (av.reloadEndsAt > nowMs && av.reloadDurMs > 0) {
            const pRel = Math.max(0, Math.min(1, 1 - (av.reloadEndsAt - nowMs) / av.reloadDurMs));
            av.rig.armsGroup.rotation.x = Math.sin(pRel * Math.PI) * 0.38;
            av.rig.armsGroup.rotation.z = -Math.sin(pRel * Math.PI) * 0.28;
          } else {
            av.rig.armsGroup.rotation.x *= 0.8;
            av.rig.armsGroup.rotation.z *= 0.8;
          }
        }

        if (pose.mv > 0.05) {
          av.walkPhase += dt * (6 + pose.mv * 4.5);
          const swing = Math.sin(av.walkPhase) * 0.55 * Math.min(1.2, pose.mv);
          if (av.rig.legL) av.rig.legL.rotation.x = swing;
          if (av.rig.legR) av.rig.legR.rotation.x = -swing;
        } else {
          if (av.rig.legL) av.rig.legL.rotation.x *= 0.85;
          if (av.rig.legR) av.rig.legR.rotation.x *= 0.85;
        }
        if (av.rig.legL) av.rig.legL.position.y = 0.86 - 0.14 * av.crouchK;
        if (av.rig.legR) av.rig.legR.position.y = 0.86 - 0.14 * av.crouchK;
      }

      stepAvatarFootsteps(av, pose, { dt, horizStep, isTeleportStep, isMovingPose, estVy, isProne, targetCrouch });

      if (av.weaponId === "knife") {
        av.flashTimer = 0;
        av.muzFlash.visible = false;
      } else if (av.flashTimer > 0) {
        av.flashTimer -= dt;
        if (av.muzNode) {
          av.muzNode.getWorldPosition(_muzWorldPos);
          av.container.worldToLocal(_muzWorldPos);
          av.muzFlash.position.copy(_muzWorldPos);
        } else {
          av.muzFlash.position.set(0.11, 1.3, -0.78);
        }
        av.muzFlash.visible = av.flashTimer > 0;
        if (av.muzFlash.visible) {
          const k = Math.max(0.25, av.flashTimer / 0.055);
          av.muzFlash.scale.setScalar(
            (av.weaponId === "sniper" ? 1.35 : av.weaponId === "pistol" ? 0.65 : 1.0) * (0.7 + 0.45 * k),
          );
        }
      } else {
        av.muzFlash.visible = false;
      }
    }
  }

  function stepLocalTppAvatar(av, state, dt, nowMs = performance.now()) {
    if (!av || !av.rig || !state) return;
    if (state.characterId && av.characterId !== state.characterId) {
      swapAvatarRig(av, av.team, state.characterId);
    }
    av.container.visible = Boolean(state.visible);
    if (!av.container.visible) return;
    av.container.position.set(state.x, state.y, state.z);
    av.container.rotation.set(0, state.yaw || 0, 0);
    if (state.weaponId && av.weaponId !== state.weaponId) {
      av.weaponId = state.weaponId;
      syncRemoteWeaponVisibility(av);
    }

    const rig = av.rig;
    const isProne = Boolean(FLAG.PRONE && (state.flags & FLAG.PRONE));
    const targetCrouch = !isProne && (state.flags & FLAG.CROUCH) ? 1 : 0;
    av.crouchK += (targetCrouch - av.crouchK) * Math.min(1, 14 * dt);
    av.proneK = (av.proneK || 0) + ((isProne ? 1 : 0) - (av.proneK || 0)) * Math.min(1, 12 * dt);
    av.localVelFwd = Number.isFinite(state.velFwd) ? state.velFwd : 0;
    av.localVelRight = Number.isFinite(state.velRight) ? state.velRight : 0;

    if (rig.isSkinned) {
      const desiredState = selectSoldierAnimState({
        alive: state.alive !== false,
        mv: state.mv || 0,
        flags: state.flags || 0,
        FLAG,
        fwdVel: av.localVelFwd,
        rightVel: av.localVelRight,
        hasDirectionalCrouch: rig.hasDirectionalCrouch,
      });
      const isDirCrouch = Boolean(rig.hasDirectionalCrouch && CROUCH_DIR_SET.has(desiredState));
      const hasProneClip = Boolean(rig.actions.prone || rig.actions.prone_move);
      const hasCrouchClip = Boolean(rig.actions.crouch || rig.hasDirectionalCrouch);
      rig.root.rotation.x = isProne && !hasProneClip ? -av.proneK * Math.PI * 0.44 : 0;
      rig.root.position.y = isProne && !hasProneClip ? av.proneK * 0.22 : hasCrouchClip || isProne ? 0 : -0.44 * av.crouchK;

      const effSpd = Math.hypot(av.localVelFwd, av.localVelRight);
      const isBack = !isDirCrouch && effSpd > 0.25 && av.localVelFwd < -0.25 * effSpd;
      let jumpLeanX = 0;

      if (rig.mixer && rig.actionKeys && rig.actionKeys.length) {
        const prevState = rig.activeState;
        const targetWeights = rig.targetWeights;
        for (let i = 0; i < rig.actionKeys.length; i++) targetWeights[rig.actionKeys[i]] = 0;
        if (isDirCrouch) {
          const cw = computeCrouchDirectionalWeights(av.localVelFwd, av.localVelRight);
          targetWeights.crouch_forward = cw.crouch_forward;
          targetWeights.crouch_backward = cw.crouch_backward;
          targetWeights.crouch_left = cw.crouch_left;
          targetWeights.crouch_right = cw.crouch_right;
        } else if (desiredState === "jump" && rig.actions.jump && rig.actions.run) {
          const jb = computeJumpBlendProfile(effSpd);
          targetWeights.jump = jb.jumpWeight;
          targetWeights.run = jb.runWeight;
          jumpLeanX = jb.torsoLeanX;
        } else {
          const singleKey = rig.actions[desiredState] ? desiredState : rig.actions.idle ? "idle" : rig.actionKeys[0];
          if (singleKey) targetWeights[singleKey] = 1;
        }
        const blendDur = desiredState === "jump" || prevState === "jump" ? 0.07 : isDirCrouch ? 0.085 : 0.11;
        stepNormalizedActionWeights(rig.actionWeights, targetWeights, rig.actionKeys, dt, blendDur);

        const dirSign = isBack ? -0.88 : 1.0;
        const mvNorm = effSpd > 0.25 ? Math.max(0.25, Math.min(1.5, effSpd / 5.5)) : state.mv || 0;
        const runScale = Math.max(0.95, Math.min(2.35, mvNorm * 2.05)) * dirSign;
        const dirCrouchScale = Math.max(0.72, Math.min(1.48, effSpd / 2.75 || 1.0));
        const proneScale = Math.max(0.85, Math.min(1.55, (mvNorm || 0.55) / 0.45)) * dirSign;

        for (let i = 0; i < rig.actionKeys.length; i++) {
          const k = rig.actionKeys[i];
          const act = rig.actions[k];
          if (!act) continue;
          const w = rig.actionWeights[k] || 0;
          const running = typeof act.isRunning === "function" ? act.isRunning() : Boolean(act.playing);
          if (w > 0) {
            act.enabled = true;
            if (!running || (k === "jump" && prevState !== "jump" && desiredState === "jump")) {
              if (k === "jump") act.reset();
              act.play();
            }
            act.setEffectiveWeight(w);
            act.setEffectiveTimeScale(
              k === "run" ? runScale : CROUCH_DIR_SET.has(k) ? dirCrouchScale : k === "prone_move" ? proneScale : 1.0,
            );
          } else {
            act.setEffectiveWeight(0);
            if (running && typeof act.stop === "function") act.stop();
          }
        }
        rig.activeState = desiredState;
        rig.mixer.update(dt);
      }

      let targetGaitYaw = 0;
      if (desiredState === "prone_move") {
        targetGaitYaw = computeProneDiagonalYaw(av.localVelFwd, av.localVelRight);
      } else if (desiredState === "run" && effSpd > 0.25) {
        const sr = Math.atan2(av.localVelRight, Math.abs(av.localVelFwd) + 1e-4);
        targetGaitYaw = Math.max(-0.34, Math.min(0.34, (isBack ? -sr : sr) * 0.65));
      }
      av.gaitYawOffset = (av.gaitYawOffset || 0) + (targetGaitYaw - (av.gaitYawOffset || 0)) * Math.min(1, 12 * dt);
      if (Math.abs(av.gaitYawOffset) > 0.002) {
        rig.root.rotation.y = av.gaitYawOffset;
        if (rig.spineBone) rig.spineBone.rotation.y -= av.gaitYawOffset * 0.85;
      } else {
        rig.root.rotation.y = 0;
      }

      const posture = computeTppStancePosture({
        aimMode: state.aimMode || "hip",
        shoulderSide: state.shoulderSide || 1,
        crouched: targetCrouch > 0.5,
        prone: isProne,
        combatReady: state.combatReady ?? 0,
        isSprinting: Boolean(state.isSprinting || (FLAG.SPRINT && (state.flags & FLAG.SPRINT))),
      });
      const pitchScale = isProne ? 0.35 : 1.0;
      if (rig.spineBone) rig.spineBone.rotation.x += (state.pitch || 0) * 0.28 * pitchScale + jumpLeanX;
      if (rig.headBone) rig.headBone.rotation.x += (state.pitch || 0) * 0.52 * pitchScale;
      if (_contQuat && !isProne) {
        _contQuat.copy(av.container.quaternion);
        if (av.weaponId === "knife") applyKnifeStancePose(av, rig, _contQuat, state.pitch || 0, nowMs);
        else if (av.weaponId === "pistol") applyTwoHandedPistolPose(rig, _contQuat, isProne, state.pitch || 0, posture);
        else applyTacticalRifleStance(rig, _contQuat, desiredState, state.pitch || 0, posture);
      } else if (_contQuat && isProne) {
        _contQuat.copy(av.container.quaternion);
        _charUp.set(0, 1, 0).applyQuaternion(_contQuat).normalize();
        if (rig.spineBone && Math.abs(posture.torsoYaw) > 0.002) {
          rotateBoneAroundWorldAxis(rig.spineBone, _charUp, posture.torsoYaw);
        }
      }
      alignRigWeaponToHands(av, rig, state.pitch || 0, isProne, desiredState, state.aimPoint || null, state.recoilKick || 0, posture);
    }

    if (av.weaponId === "knife") {
      av.flashTimer = 0;
      av.muzFlash.visible = false;
    } else if (av.flashTimer > 0) {
      av.flashTimer -= dt;
      if (av.muzNode) {
        av.muzNode.getWorldPosition(_muzWorldPos);
        av.container.worldToLocal(_muzWorldPos);
        av.muzFlash.position.copy(_muzWorldPos);
      }
      av.muzFlash.visible = av.flashTimer > 0;
    } else {
      av.muzFlash.visible = false;
    }
  }

  return {
    remotePlayers,
    buildSoldierVisual,
    attachWeaponToRig,
    syncRemoteWeaponVisibility,
    createRemoteAvatar,
    stepLocalTppAvatar,
    applyAvatarRelation,
    syncAllRelations,
    swapAvatarRig,
    upgradeRemoteSoldiers,
    upgradeRemoteWeapons,
    removeRemotePlayer,
    clearRemotePlayers,
    disposeAvatarResources,
    applyEnvMap,
    gatherEnemyHitMeshes,
    triggerShieldHitFlash: (id) => {
      const av = remotePlayers.get(id);
      if (av) av.shieldHitFlash = 0.24;
    },
    createShowcaseAvatar,
    stepShowcaseAvatar,
    updateRemotePlayers,
  };
}

