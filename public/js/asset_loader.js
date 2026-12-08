/**
 * PBR GLTF/GLB Asset Loader, Material Hydration, Socket Hierarchy & Team Materials.
 */

import { ASSETS_MANIFEST } from "/js/assets_manifest.js";
import { buildSocketPose, createSkinnedArmsController } from "/js/arm_rig.js";
import { CHARACTER_IDS, CHARACTER_META, normalizeCharacterId } from "/js/character_catalog.js";
import { updateTexturesAnisotropyInPlace } from "/js/graphics_quality.js";
import { applyCharacterPbrPolish, createContactShadowMesh } from "/js/character_visuals.js";
import { createKnifeViewmodelController } from "/js/knife_viewmodel.js";
import {
  ALLY_IFF_META,
  DEFAULT_ENEMY_HIGHLIGHT_COLOR,
  DEFAULT_ENEMY_RIM_STRENGTH,
  applySoldierIffShader,
  createSoldierIffUniforms,
  getEnemyHighlightPreset,
  syncSoldierIffUniforms,
} from "/js/iff_system.js";

export function createAssetLoader({
  THREE,
  VIEW_LAYER,
  TEAM_META,
  SLOT_TO_WEAPON_ID,
  vmCam,
  gun,
  muz,
  laserOrigin,
  flashL,
  muzzleFlashRig,
  yieldToUI,
  getActiveEnvMap,
  getActiveSlot,
  getInitialIffConfig,
  getInitialAnisotropy,
  assetCache = null,
  onWeaponsUpgraded,
  onSoldiersUpgraded,
  onGunAnimZero,
}) {
  const Vec = THREE.Vector3;

  const m416MuzAnchorPos = new Vec(0, 0.02, -0.615);
  const pistolMuzAnchorPos = new Vec(0, 0.0482, -0.156);
  const awmMuzAnchorPos = new Vec(0, 0.02, -0.802);
  let awmOpticY = 0.0947;

  let boltVis = new THREE.Object3D();
  let trig = new THREE.Group();
  let ch = new THREE.Group();
  let reticle = new THREE.Object3D();
  let laserLens = new THREE.Object3D();
  let mag = new THREE.Group();
  let pistolSlideNode = new THREE.Object3D();
  let pistolTriggerNode = new THREE.Object3D();
  let pistolMagNode = new THREE.Object3D();
  let awmBoltPivot = new THREE.Object3D();
  let awmMagGroup = new THREE.Object3D();
  let awmTriggerNode = new THREE.Object3D();

  let m416WorldProto = null;
  let pistolWorldProto = null;
  let awmWorldProto = null;
  let knifeWorldProto = null;
  let knifeCtrl = null;
  let soldierProto = null;
  let soldierAnimations = [];
  let armsCtrl = null;
  let armsRoot = null;
  let armsMaterial = null;
  let swatArmsMaps = null;
  let femaleArmsMaps = null;
  let femaleArmsMapsPromise = null;
  let activeArmsCharacterId = "swat";
  let armsSwapGeneration = 0;
  let sharedModelsLoaded = false;
  let sharedModelsPromise = null;

  const m416ViewGroup = new THREE.Group();
  const pistolViewGroup = new THREE.Group();
  const pistolPivot = new THREE.Group();
  pistolViewGroup.add(pistolPivot);
  pistolViewGroup.traverse((o) => o.layers.set(VIEW_LAYER));
  pistolViewGroup.visible = false;

  const sniperViewGroup = new THREE.Group();
  const knifeViewGroup = new THREE.Group();
  knifeViewGroup.traverse((o) => o.layers.set(VIEW_LAYER));
  knifeViewGroup.visible = false;
  if (vmCam && typeof vmCam.add === "function") vmCam.add(knifeViewGroup);
  function makeSocketNode(name, pos, distal, palmNormal, isRightHand) {
    const pose = buildSocketPose(pos, distal, palmNormal, isRightHand, THREE);
    const node = new THREE.Object3D();
    node.name = name;
    node.position.copy(pose.p);
    node.quaternion.copy(pose.q);
    return node;
  }

  const sniperSockHandguard = makeSocketNode(
    "socket_handguard",
    [-0.018, -0.058, -0.256],
    [0.05, -0.09, -0.995],
    [0.34, 0.94, -0.06],
    false,
  );
  const sniperSockGrip = makeSocketNode(
    "socket_grip",
    [0.036, -0.062, 0.065],
    [0.14, -0.06, -0.988],
    [-0.95, 0.14, 0.28],
    true,
  );
  const sniperSockMag = makeSocketNode(
    "socket_mag",
    [-0.038, -0.080, -0.090],
    [0.36, -0.16, -0.919],
    [0.88, 0.28, 0.38],
    false,
  );
  const sniperSockBolt = makeSocketNode(
    "socket_charging",
    [0.0604, -0.019, 0.018],
    [0.12, 0.16, -0.98],
    [-0.88, -0.42, 0.22],
    true,
  );
  sniperViewGroup.add(sniperSockHandguard, sniperSockGrip, sniperSockMag, sniperSockBolt);
  sniperViewGroup.traverse((o) => o.layers.set(VIEW_LAYER));
  sniperViewGroup.visible = false;

  // Fallback attachment sockets before async GLB models finish parsing
  const weaponSockets = {
    m416: {
      handguard: makeSocketNode("socket_handguard", [-0.031, -0.033, -0.252], [-0.22, -0.20, -0.954], [0.64, 0.77, -0.04], false),
      grip: makeSocketNode("socket_grip", [0.024, -0.058, 0.082], [0.18, -0.04, -0.983], [-0.96, 0.08, 0.26], true),
      mag: makeSocketNode("socket_mag", [-0.036, -0.130, -0.070], [0.36, -0.16, -0.919], [0.90, 0.28, 0.33], false),
      bolt: makeSocketNode("socket_charging", [-0.026, 0.035, 0.130], [0.68, 0.08, -0.73], [0.24, -0.94, 0.23], false),
    },
    pistol: {
      handguard: makeSocketNode("socket_handguard", [-0.021, -0.031, 0.024], [-0.12, 0.02, -0.992], [0.92, 0.28, 0.26], false),
      grip: makeSocketNode("socket_grip", [0.018, -0.025, 0.041], [0.08, -0.02, -0.996], [-0.96, 0.08, 0.25], true),
      mag: makeSocketNode("socket_mag", [-0.014, -0.072, 0.04], [0.54, -0.18, -0.82], [0.78, 0.32, 0.54], false),
      bolt: makeSocketNode("socket_slide", [-0.016, 0.048, 0.015], [0.66, 0.06, -0.75], [0.35, -0.9, 0.26], false),
    },
    sniper: {
      handguard: sniperSockHandguard,
      grip: sniperSockGrip,
      mag: sniperSockMag,
      bolt: sniperSockBolt,
    },
  };
  m416ViewGroup.add(weaponSockets.m416.handguard, weaponSockets.m416.grip, weaponSockets.m416.mag, weaponSockets.m416.bolt);
  pistolPivot.add(weaponSockets.pistol.handguard, weaponSockets.pistol.grip, weaponSockets.pistol.mag, weaponSockets.pistol.bolt);
  gun.add(m416ViewGroup, pistolViewGroup, sniperViewGroup);

  const initialIff =
    typeof getInitialIffConfig === "function" && getInitialIffConfig()
      ? getInitialIffConfig()
      : {
          enemyColor: DEFAULT_ENEMY_HIGHLIGHT_COLOR,
          rimStrength: DEFAULT_ENEMY_RIM_STRENGTH,
          mapId: "military",
        };
  let currentIffConfig = {
    enemyColor: initialIff.enemyColor || DEFAULT_ENEMY_HIGHLIGHT_COLOR,
    rimStrength: initialIff.rimStrength || DEFAULT_ENEMY_RIM_STRENGTH,
    mapId: initialIff.mapId || "military",
  };

  function applyProtectedBlinkRim(uniforms) {
    if (uniforms.uIffColor && uniforms.uIffColor.value) {
      uniforms.uIffColor.value.setRGB(0.28, 0.86, 1.0);
    }
    if (uniforms.uIffIntensity) uniforms.uIffIntensity.value = 0.68;
    if (uniforms.uIffHdrBoost) uniforms.uIffHdrBoost.value = 0.92;
    if (uniforms.uIffEdgeParams && uniforms.uIffEdgeParams.value) {
      uniforms.uIffEdgeParams.value.set(0.72, 0.58, 0.94, 0.86);
    }
  }

  function makeCharacterUniformBank(characterId) {
    const uAlly = createSoldierIffUniforms(THREE, {
      relation: "ally",
      enemyColor: currentIffConfig.enemyColor,
      rimStrength: "off",
      mapId: currentIffConfig.mapId,
      characterId,
    });
    const uEnemy = createSoldierIffUniforms(THREE, {
      relation: "enemy",
      ...currentIffConfig,
      characterId,
    });
    const uProtAlly = createSoldierIffUniforms(THREE, {
      relation: "ally",
      enemyColor: currentIffConfig.enemyColor,
      rimStrength: "off",
      mapId: currentIffConfig.mapId,
      characterId,
    });
    const uProtEnemy = createSoldierIffUniforms(THREE, {
      relation: "enemy",
      enemyColor: currentIffConfig.enemyColor,
      rimStrength: "strong",
      mapId: currentIffConfig.mapId,
      characterId,
    });
    const uShowcase = createSoldierIffUniforms(THREE, {
      relation: "showcase",
      enemyColor: currentIffConfig.enemyColor,
      rimStrength: "off",
      mapId: currentIffConfig.mapId,
      characterId,
    });
    applyProtectedBlinkRim(uProtAlly);
    applyProtectedBlinkRim(uProtEnemy);
    return {
      uniforms: { ally: uAlly, enemy: uEnemy, protectedAlly: uProtAlly, protectedEnemy: uProtEnemy, showcase: uShowcase },
      proto: null,
      animations: [],
      bodyMats: { ally: null, enemy: null, protectedAlly: null, protectedEnemy: null, protected: null, showcase: null },
    };
  }

  // Ally, Enemy, and Protected variants across all characters share ONE shader cache key (1 WebGL program total)
  const characterBanks = {};
  for (const cid of CHARACTER_IDS) {
    characterBanks[cid] = makeCharacterUniformBank(cid);
  }
  const allyIffUniforms = characterBanks.swat.uniforms.ally;
  const enemyIffUniforms = characterBanks.swat.uniforms.enemy;
  const soldierBodyMats = characterBanks.swat.bodyMats;
  const soldierTextures = new Set();

  const teamAccentMats = {};
  function initTeamMaterials(templateMat) {
    const enemyPreset = getEnemyHighlightPreset(currentIffConfig.enemyColor);
    const makeAccent = (name, colorNum, emissiveIntensity) => {
      const m = templateMat
        ? templateMat.clone()
        : new THREE.MeshStandardMaterial({ roughness: 0.56, metalness: 0.08 });
      m.name = name;
      m.roughness = 0.56;
      m.metalness = 0.08;
      m.color.setHex(colorNum);
      m.emissive.setHex(colorNum);
      m.emissiveIntensity = emissiveIntensity;
      return m;
    };

    const emissiveLevels = { A: 0.08, B: 0.08, FFA: 0.04 };
    for (const key of ["A", "B", "FFA"]) {
      teamAccentMats[key] = makeAccent(`TeamColor_${key}`, TEAM_META[key].colorNum, emissiveLevels[key]);
    }
    teamAccentMats.ally = makeAccent("TeamColor_ally", ALLY_IFF_META.colorNum, 0.12);
    teamAccentMats.enemy = makeAccent("TeamColor_enemy", enemyPreset.colorNum, 0.10);
  }
  initTeamMaterials(null);

  function applyIffSettings(patch = {}) {
    if (patch.enemyColor !== undefined) currentIffConfig.enemyColor = patch.enemyColor;
    if (patch.rimStrength !== undefined) currentIffConfig.rimStrength = patch.rimStrength;
    if (patch.mapId !== undefined) currentIffConfig.mapId = patch.mapId;

    let swatVals = null;
    for (const cid of CHARACTER_IDS) {
      const bank = characterBanks[cid];
      if (!bank) continue;
      syncSoldierIffUniforms(bank.uniforms.ally, {
        relation: "ally",
        enemyColor: currentIffConfig.enemyColor,
        rimStrength: "off",
        mapId: currentIffConfig.mapId,
        characterId: cid,
      });
      const vals = syncSoldierIffUniforms(bank.uniforms.enemy, {
        relation: "enemy",
        ...currentIffConfig,
        characterId: cid,
      });
      if (cid === "swat") swatVals = vals;
      syncSoldierIffUniforms(bank.uniforms.protectedAlly, {
        relation: "ally",
        enemyColor: currentIffConfig.enemyColor,
        rimStrength: "off",
        mapId: currentIffConfig.mapId,
        characterId: cid,
      });
      applyProtectedBlinkRim(bank.uniforms.protectedAlly);
      syncSoldierIffUniforms(bank.uniforms.protectedEnemy, {
        relation: "enemy",
        enemyColor: currentIffConfig.enemyColor,
        rimStrength: "strong",
        mapId: currentIffConfig.mapId,
        characterId: cid,
      });
      applyProtectedBlinkRim(bank.uniforms.protectedEnemy);
      syncSoldierIffUniforms(bank.uniforms.showcase, {
        relation: "showcase",
        enemyColor: currentIffConfig.enemyColor,
        rimStrength: "off",
        mapId: currentIffConfig.mapId,
        characterId: cid,
      });
    }
    if (swatVals && teamAccentMats.enemy) {
      teamAccentMats.enemy.color.setHex(swatVals.colorPreset.colorNum);
      teamAccentMats.enemy.emissive.setHex(swatVals.colorPreset.colorNum);
    }
    if (swatVals && typeof document !== "undefined" && document.documentElement) {
      document.documentElement.style.setProperty("--enemy-color", swatVals.colorPreset.hex);
      document.documentElement.style.setProperty("--ally-color", ALLY_IFF_META.hex);
    }
    return swatVals;
  }

  function getTargetAnisotropy() {
    return Math.max(
      1,
      Math.min(16, typeof getInitialAnisotropy === "function" ? Number(getInitialAnisotropy()) || 8 : 8),
    );
  }

  function configureTrackedPbrTexture(tex, targetAniso, needsUpdate = false) {
    if (!tex) return;
    tex.anisotropy = targetAniso;
    tex.generateMipmaps = true;
    if (THREE.LinearMipmapLinearFilter !== undefined) tex.minFilter = THREE.LinearMipmapLinearFilter;
    if (THREE.LinearFilter !== undefined) tex.magFilter = THREE.LinearFilter;
    soldierTextures.add(tex);
    if (needsUpdate) tex.needsUpdate = true;
  }

  function applyMaterialTextureFiltering(mat, targetAniso) {
    if (!mat) return;
    for (const texKey of ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap"]) {
      const t = mat[texKey];
      if (t) configureTrackedPbrTexture(t, targetAniso, false);
    }
  }

  function applySoldierTextureAnisotropy(renderer, targetAniso) {
    const capped = Math.max(1, Math.min(16, Number(targetAniso) || 8));
    return updateTexturesAnisotropyInPlace(renderer, soldierTextures, capped);
  }

  function applySoldierEnvMap(targetEnv) {
    const seen = new Set();
    for (const cid of CHARACTER_IDS) {
      const bank = characterBanks[cid];
      if (!bank) continue;
      for (const key of ["ally", "enemy", "protectedAlly", "protectedEnemy", "protected", "showcase"]) {
        const mat = bank.bodyMats[key];
        if (mat && !seen.has(mat) && "envMap" in mat) {
          seen.add(mat);
          if (mat.envMap !== targetEnv) {
            mat.envMap = targetEnv;
            mat.needsUpdate = true;
          }
        }
      }
    }
  }

  function hydratePbrMaterial(src, objName = "", envScale = 1.45, isSkinned = false) {
    const phys = (src.userData && src.userData.pbrPhysical) || {};
    const activeEnvMap = getActiveEnvMap();
    const useLegacySkinning = !THREE.REVISION || Number(THREE.REVISION) < 130;
    if (phys.unlit) {
      const isOverlayReticle = objName === "reticle_group";
      const col = isOverlayReticle
        ? new THREE.Color(0xff2424)
        : (src.emissive && src.emissive.getHex() ? src.emissive : src.color);
      const basicOpts = {
        name: src.name || objName || "",
        color: col,
        side: isOverlayReticle ? THREE.DoubleSide : src.side,
        fog: false,
        toneMapped: false,
        transparent: isOverlayReticle || Boolean(src.transparent),
        opacity: isOverlayReticle ? 0.98 : (src.opacity ?? 1),
        depthWrite: !isOverlayReticle,
      };
      if (useLegacySkinning) basicOpts.skinning = Boolean(src.skinning || isSkinned);
      return new THREE.MeshBasicMaterial(basicOpts);
    }
    const isGlass = phys.transmission > 0 || src.transparent;
    const isHoloLens = objName === "holo_lens";
    const isSkin = src.name === "Arms_WetSkin" || src.name === "Soldier_Skin";
    const isGlove =
      src.name === "Arms_TacticalGlove" ||
      src.name === "Arms_SkinnedGlove" ||
      src.name === "material" ||
      src.name === "Soldier_Glove" ||
      objName.toLowerCase().includes("armmesh");
    const physOpts = {
      name: src.name || objName || "",
      color: src.color,
      map: src.map || null,
      aoMap: src.aoMap || null,
      aoMapIntensity: src.aoMap ? (isSkinned ? 0.95 : 0.85) : (src.aoMapIntensity ?? 0.42),
      metalness: src.metalness,
      roughness: src.roughness,
      roughnessMap: src.roughnessMap || null,
      metalnessMap: src.metalnessMap || null,
      normalMap: src.normalMap || null,
      normalScale: src.normalScale ? src.normalScale.clone() : new THREE.Vector2(1, 1),
      envMap: activeEnvMap,
      envMapIntensity: isHoloLens ? 0.5 : isGlass ? 1.8 : isSkin ? 0.42 : isGlove ? 0.36 : envScale,
      clearcoat: src.name === "AWM_RiflePBR" ? 0.04 : (phys.clearcoat || 0),
      clearcoatRoughness: phys.clearcoatRoughness || 0,
      transparent: isGlass,
      opacity: isHoloLens ? 0.1 : isGlass ? 0.26 : 1,
      depthWrite: !isGlass,
      side: src.side,
    };
    if (useLegacySkinning) physOpts.skinning = Boolean(src.skinning || isSkinned);
    const mat = new THREE.MeshPhysicalMaterial(physOpts);
    const isCharacterMat =
      isSkinned ||
      isSkin ||
      isGlove ||
      (typeof src.name === "string" && (src.name.startsWith("Soldier_") || src.name.startsWith("Arms_") || src.name.includes("Operator")));
    if (isCharacterMat) {
      applyCharacterPbrPolish(mat, { matName: src.name || "", objName, isSkinned });
    }
    if (phys.sheenColor !== undefined) {
      if ("sheenColor" in mat) {
        mat.sheen = typeof phys.sheen === "number" ? phys.sheen : 0.65;
        mat.sheenColor = new THREE.Color(phys.sheenColor);
      } else {
        mat.sheen = new THREE.Color(phys.sheenColor);
      }
    }
    if (objName === "watch_dial" && src.map) {
      mat.emissiveMap = src.map;
      mat.emissive = new THREE.Color(0x88ffcc);
      mat.emissiveIntensity = 0.45;
    }
    applyMaterialTextureFiltering(mat, getTargetAnisotropy());
    return mat;
  }

  function applyViewmodelWeapon(weaponId) {
    m416ViewGroup.visible = weaponId === "m416";
    pistolViewGroup.visible = weaponId === "pistol";
    sniperViewGroup.visible = weaponId === "sniper";
    knifeViewGroup.visible = weaponId === "knife";
    if (weaponId === "knife") return;
    if (weaponId === "pistol") {
      muz.position.copy(pistolMuzAnchorPos);
      muzzleFlashRig.mesh.position.copy(pistolMuzAnchorPos);
      flashL.position.set(pistolMuzAnchorPos.x + 0.12, pistolMuzAnchorPos.y - 0.12, pistolMuzAnchorPos.z - 0.36);
    } else if (weaponId === "sniper") {
      muz.position.copy(awmMuzAnchorPos);
      muzzleFlashRig.mesh.position.copy(awmMuzAnchorPos);
      flashL.position.set(awmMuzAnchorPos.x + 0.15, awmMuzAnchorPos.y - 0.14, awmMuzAnchorPos.z - 0.54);
    } else {
      muz.position.copy(m416MuzAnchorPos);
      muzzleFlashRig.mesh.position.copy(m416MuzAnchorPos);
      flashL.position.set(m416MuzAnchorPos.x + 0.15, m416MuzAnchorPos.y - 0.14, m416MuzAnchorPos.z - 0.50);
    }
  }

  function loadModelAssetAsync(key, glbPath) {
    return new Promise((resolve, reject) => {
      if (typeof THREE.GLTFLoader !== "function") {
        reject(new Error(`THREE.GLTFLoader unavailable for ${key}`));
        return;
      }
      const loader = new THREE.GLTFLoader();
      const entry = ASSETS_MANIFEST?.models?.[key];
      if (entry?.hash && assetCache && typeof assetCache.loadMapGlbCached === "function") {
        assetCache
          .loadMapGlbCached(`model:${key}`, { glb: entry.glb || glbPath, hash: entry.hash })
          .then(({ buffer }) => loader.parse(buffer, "", resolve, reject))
          .catch(() => loader.load(glbPath, resolve, undefined, reject));
        return;
      }
      loader.load(glbPath, resolve, undefined, reject);
    });
  }

  function mountM416Gltf(gltf) {
    const root = gltf.scene;
    const matCache = new Map();
    root.traverse((obj) => {
      obj.layers.set(VIEW_LAYER);
      if (!obj.isMesh) return;
      obj.castShadow = obj.receiveShadow = true;
      if (!matCache.has(obj.material)) matCache.set(obj.material, hydratePbrMaterial(obj.material, obj.name, 1.05));
      obj.material = matCache.get(obj.material);
      if (obj.name === "holo_lens") obj.renderOrder = 5;
      if (obj.name === "reticle_group") obj.renderOrder = 12;
    });
    m416WorldProto = root.clone();
    boltVis = root.getObjectByName("bolt_vis") || boltVis;
    trig = root.getObjectByName("trigger_group") || trig;
    ch = root.getObjectByName("charging_handle") || ch;
    reticle = root.getObjectByName("reticle_group") || reticle;
    laserLens = root.getObjectByName("laser_lens") || laserLens;
    mag = root.getObjectByName("mag_group") || mag;
    weaponSockets.m416.handguard = root.getObjectByName("socket_handguard") || weaponSockets.m416.handguard;
    weaponSockets.m416.grip = root.getObjectByName("socket_grip") || weaponSockets.m416.grip;
    weaponSockets.m416.mag = root.getObjectByName("socket_mag") || weaponSockets.m416.mag;
    weaponSockets.m416.bolt = root.getObjectByName("socket_charging") || weaponSockets.m416.bolt;
    const muzNode = root.getObjectByName("muzzle_anchor");
    const lasNode = root.getObjectByName("laser_origin");
    if (muzNode) m416MuzAnchorPos.copy(muzNode.position);
    if (lasNode) laserOrigin.position.copy(lasNode.position);
    m416ViewGroup.add(root);
    applyViewmodelWeapon(SLOT_TO_WEAPON_ID[getActiveSlot()] || "m416");
    if (onWeaponsUpgraded) onWeaponsUpgraded();
    if (onGunAnimZero) onGunAnimZero();
    window.__m416Loaded = true;
  }

  function mountPistolGltf(gltf) {
    const root = gltf.scene;
    const matCache = new Map();
    root.traverse((obj) => {
      obj.layers.set(VIEW_LAYER);
      if (!obj.isMesh) return;
      obj.castShadow = obj.receiveShadow = true;
      const ck = `${obj.material.uuid}:${obj.name}`;
      if (!matCache.has(ck)) matCache.set(ck, hydratePbrMaterial(obj.material, obj.name, 0.88));
      obj.material = matCache.get(ck);
    });
    pistolWorldProto = root.clone();
    pistolSlideNode = root.getObjectByName("pistol_slide") || pistolSlideNode;
    pistolTriggerNode = root.getObjectByName("pistol_trigger") || pistolTriggerNode;
    pistolMagNode = root.getObjectByName("pistol_mag") || pistolMagNode;
    weaponSockets.pistol.handguard = root.getObjectByName("socket_handguard") || weaponSockets.pistol.handguard;
    weaponSockets.pistol.grip = root.getObjectByName("socket_grip") || weaponSockets.pistol.grip;
    weaponSockets.pistol.mag = root.getObjectByName("socket_mag") || weaponSockets.pistol.mag;
    weaponSockets.pistol.bolt = root.getObjectByName("socket_slide") || weaponSockets.pistol.bolt;
    const pMuz = root.getObjectByName("pistol_muzzle");
    if (pMuz) pistolMuzAnchorPos.copy(pMuz.position);
    pistolPivot.add(root);
    applyViewmodelWeapon(SLOT_TO_WEAPON_ID[getActiveSlot()] || "m416");
    if (onWeaponsUpgraded) onWeaponsUpgraded();
    if (onGunAnimZero) onGunAnimZero();
    window.__pistolLoaded = true;
  }

  function mountKnifeWorldGltf(gltf) {
    const root = gltf.scene;
    const matCache = new Map();
    root.traverse((obj) => {
      obj.layers.set(VIEW_LAYER);
      if (!obj.isMesh) return;
      obj.castShadow = obj.receiveShadow = true;
      const ck = `${obj.material.uuid}:${obj.name}`;
      if (!matCache.has(ck)) matCache.set(ck, hydratePbrMaterial(obj.material, obj.name, 1.0));
      obj.material = matCache.get(ck);
    });
    knifeWorldProto = root.clone();
    if (onWeaponsUpgraded) onWeaponsUpgraded();
    window.__knifeWorldLoaded = true;
  }

  function mountKnifeViewmodelGltf(gltf) {
    const root = gltf.scene;
    const matCache = new Map();
    root.traverse((obj) => {
      obj.layers.set(VIEW_LAYER);
      if (!obj.isMesh) return;
      obj.castShadow = obj.receiveShadow = true;
      const ck = `${obj.material.uuid}:${obj.name}`;
      if (!matCache.has(ck)) matCache.set(ck, hydratePbrMaterial(obj.material, obj.name, 1.0));
      obj.material = matCache.get(ck);
    });
    if (typeof knifeViewGroup.clear === "function") {
      knifeViewGroup.clear();
    } else if (Array.isArray(knifeViewGroup.children) && typeof knifeViewGroup.remove === "function") {
      while (knifeViewGroup.children.length) knifeViewGroup.remove(knifeViewGroup.children[0]);
    }
    knifeViewGroup.add(root);
    knifeCtrl = createKnifeViewmodelController(root, gltf.animations || [], THREE, { viewLayer: VIEW_LAYER });
    knifeCtrl.playDraw();
    applyViewmodelWeapon(SLOT_TO_WEAPON_ID[getActiveSlot()] || "m416");
    if (onGunAnimZero) onGunAnimZero();
    window.__knifeVmLoaded = true;
  }

  function mountAwmGltf(gltf) {
    const root = gltf.scene;
    const matCache = new Map();
    root.traverse((obj) => {
      obj.layers.set(VIEW_LAYER);
      if (!obj.isMesh) return;
      obj.castShadow = obj.receiveShadow = true;
      const ck = `${obj.material.uuid}:${obj.name}`;
      if (!matCache.has(ck)) matCache.set(ck, hydratePbrMaterial(obj.material, obj.name, 0.96));
      obj.material = matCache.get(ck);
    });
    awmWorldProto = root.clone();
    awmBoltPivot = root.getObjectByName("awm_bolt_pivot") || awmBoltPivot;
    awmMagGroup = root.getObjectByName("awm_mag_group") || awmMagGroup;
    awmTriggerNode = root.getObjectByName("trigger") || awmTriggerNode;
    weaponSockets.sniper.handguard = root.getObjectByName("socket_handguard") || weaponSockets.sniper.handguard;
    weaponSockets.sniper.grip = root.getObjectByName("socket_grip") || weaponSockets.sniper.grip;
    weaponSockets.sniper.mag = root.getObjectByName("socket_mag") || weaponSockets.sniper.mag;
    weaponSockets.sniper.bolt =
      root.getObjectByName("socket_bolt_right") ||
      root.getObjectByName("socket_charging") ||
      weaponSockets.sniper.bolt;
    const aMuz = root.getObjectByName("muzzle_anchor");
    if (aMuz) awmMuzAnchorPos.copy(aMuz.position);
    const aEye = root.getObjectByName("scope_eye");
    if (aEye) awmOpticY = aEye.position.y;
    sniperViewGroup.add(root);
    applyViewmodelWeapon(SLOT_TO_WEAPON_ID[getActiveSlot()] || "m416");
    if (onWeaponsUpgraded) onWeaponsUpgraded();
    if (onGunAnimZero) onGunAnimZero();
    window.__awmLoaded = true;
  }

  const FEMALE_ARMS_MAP_URLS = Object.freeze({
    albedo: "/assets/fps_arms_female_albedo.png?v=20261202",
    mr: "/assets/fps_arms_female_mr.png?v=20261202",
    normal: "/assets/fps_arms_female_normal.png?v=20261202",
    occ: "/assets/fps_arms_female_occ.png?v=20261202",
  });

  function applyArmsMaterialMaps(maps) {
    if (!armsMaterial || !maps) return;
    let changed = false;
    for (const key of ["map", "roughnessMap", "metalnessMap", "normalMap", "aoMap"]) {
      if (maps[key] && armsMaterial[key] !== maps[key]) {
        armsMaterial[key] = maps[key];
        changed = true;
      }
    }
    if (changed) armsMaterial.needsUpdate = true;
  }

  function configureLoadedArmsTexture(tex, isColor, targetAniso, isLoaded = true) {
    if (!tex) return;
    tex.flipY = false;
    if (THREE.sRGBEncoding !== undefined && THREE.LinearEncoding !== undefined) {
      tex.encoding = isColor ? THREE.sRGBEncoding : THREE.LinearEncoding;
    }
    if (THREE.SRGBColorSpace !== undefined) {
      const linearSpace = THREE.NoColorSpace !== undefined ? THREE.NoColorSpace : THREE.LinearSRGBColorSpace;
      tex.colorSpace = isColor ? THREE.SRGBColorSpace : linearSpace;
    }
    configureTrackedPbrTexture(tex, targetAniso, isLoaded);
  }

  function loadSingleArmsTexture(texLoader, url, isColor, targetAniso) {
    return new Promise((resolve, reject) => {
      if (!texLoader || typeof texLoader.load !== "function") {
        resolve(null);
        return;
      }
      const tex = texLoader.load(
        url,
        (loaded) => {
          const target = loaded || tex;
          configureLoadedArmsTexture(target, isColor, targetAniso, true);
          resolve(target);
        },
        undefined,
        (err) => reject(err || new Error(`Failed to load ${url}`)),
      );
      configureLoadedArmsTexture(tex, isColor, targetAniso, false);
    });
  }

  function loadFemaleArmsMaps() {
    if (femaleArmsMaps) return Promise.resolve(femaleArmsMaps);
    if (femaleArmsMapsPromise) return femaleArmsMapsPromise;
    if (typeof THREE.TextureLoader !== "function") return Promise.resolve(null);
    const texLoader = new THREE.TextureLoader();
    const targetAniso = Math.max(
      1,
      Math.min(16, typeof getInitialAnisotropy === "function" ? Number(getInitialAnisotropy()) || 8 : 8),
    );
    femaleArmsMapsPromise = Promise.all([
      loadSingleArmsTexture(texLoader, FEMALE_ARMS_MAP_URLS.albedo, true, targetAniso),
      loadSingleArmsTexture(texLoader, FEMALE_ARMS_MAP_URLS.mr, false, targetAniso),
      loadSingleArmsTexture(texLoader, FEMALE_ARMS_MAP_URLS.normal, false, targetAniso),
      loadSingleArmsTexture(texLoader, FEMALE_ARMS_MAP_URLS.occ, false, targetAniso),
    ])
      .then(([albedo, mr, normal, occ]) => {
        femaleArmsMaps = {
          map: albedo,
          roughnessMap: mr,
          metalnessMap: mr,
          normalMap: normal,
          aoMap: occ,
        };
        return femaleArmsMaps;
      })
      .catch((err) => {
        femaleArmsMapsPromise = null;
        console.warn("Failed to load female FPP arms textures:", err);
        return null;
      });
    return femaleArmsMapsPromise;
  }

  async function applyFpsArmsCharacter(characterId = "swat") {
    const cid = normalizeCharacterId(characterId);
    activeArmsCharacterId = cid;
    armsSwapGeneration += 1;
    const gen = armsSwapGeneration;

    if (!armsMaterial || !swatArmsMaps) {
      if (cid === "female") void loadFemaleArmsMaps();
      return { ok: true, pending: true, characterId: cid };
    }
    if (cid === "swat") {
      applyArmsMaterialMaps(swatArmsMaps);
      return { ok: true, characterId: "swat" };
    }
    const maps = femaleArmsMaps || (await loadFemaleArmsMaps());
    if (gen !== armsSwapGeneration || activeArmsCharacterId !== cid || !armsMaterial) {
      return { ok: false, stale: true, characterId: cid };
    }
    if (maps) {
      applyArmsMaterialMaps(maps);
      return { ok: true, characterId: cid };
    }
    return { ok: false, characterId: cid };
  }

  function mountFpsArmsGltf(gltf) {
    const root = gltf.scene;
    const matCache = new Map();
    let mountedArmsMat = null;
    root.traverse((obj) => {
      obj.layers.set(VIEW_LAYER);
      if (!obj.isMesh) return;
      obj.castShadow = obj.receiveShadow = true;
      if (obj.isSkinnedMesh) obj.frustumCulled = false;
      if (obj.geometry && !obj.geometry.attributes.uv2 && obj.geometry.attributes.uv) {
        obj.geometry.setAttribute("uv2", obj.geometry.attributes.uv);
      }
      const ck = `${obj.material.uuid}:${obj.isSkinnedMesh ? 1 : 0}`;
      if (!matCache.has(ck)) {
        const hydrated = hydratePbrMaterial(obj.material, obj.name, 0.85, Boolean(obj.isSkinnedMesh));
        if (obj.isSkinnedMesh && !mountedArmsMat) {
          mountedArmsMat = hydrated;
        }
        matCache.set(ck, hydrated);
      }
      obj.material = matCache.get(ck);
    });
    const ctrl = createSkinnedArmsController(root, THREE);
    if (!ctrl || !ctrl.ready) {
      armsCtrl = null;
      armsRoot = null;
      armsMaterial = null;
      swatArmsMaps = null;
      window.__armsLoaded = false;
      console.warn("fps_arms asset missing required skinned rig bones; rebuild with python -m model.build");
      return;
    }
    armsRoot = root;
    armsCtrl = ctrl;
    armsMaterial = mountedArmsMat;
    if (armsMaterial) {
      swatArmsMaps = {
        map: armsMaterial.map || null,
        roughnessMap: armsMaterial.roughnessMap || null,
        metalnessMap: armsMaterial.metalnessMap || null,
        normalMap: armsMaterial.normalMap || null,
        aoMap: armsMaterial.aoMap || null,
      };
    }
    vmCam.add(root);
    if (activeArmsCharacterId !== "swat") {
      void applyFpsArmsCharacter(activeArmsCharacterId);
    }
    if (onGunAnimZero) onGunAnimZero();
    window.__armsLoaded = true;
  }

  function mountCharacterGltf(characterId, gltf) {
    const cid = normalizeCharacterId(characterId);
    const bank = characterBanks[cid];
    if (!bank || !gltf || !gltf.scene) return;
    const root = gltf.scene;
    const matCache = new Map();
    let teamTemplate = null;
    let primarySkinnedMat = null;
    if (cid === "swat" && !bank.proto) soldierTextures.clear();
    const initialAniso = Math.max(
      1,
      Math.min(16, typeof getInitialAnisotropy === "function" ? Number(getInitialAnisotropy()) || 8 : 8),
    );

    root.traverse((obj) => {
      obj.layers.set(0);
      if (!obj.isMesh) return;
      obj.castShadow = obj.receiveShadow = true;
      if (obj.isSkinnedMesh) obj.frustumCulled = false;
      if (obj.geometry && !obj.geometry.attributes.uv2 && obj.geometry.attributes.uv) {
        obj.geometry.setAttribute("uv2", obj.geometry.attributes.uv);
      }
      if (obj.material && (obj.material.name === "TeamColor" || obj.material.name === "Soldier_TeamAccent")) {
        teamTemplate = obj.material;
      }
      const ck = `${obj.material.uuid}:${obj.isSkinnedMesh ? 1 : 0}`;
      if (!matCache.has(ck)) {
        const hydrated = hydratePbrMaterial(obj.material, obj.name, 0.92, Boolean(obj.isSkinnedMesh));
        if (obj.isSkinnedMesh) {
          if (hydrated.normalScale && typeof hydrated.normalScale.set === "function") {
            hydrated.normalScale.set(1.28, 1.28);
          }
          for (const texKey of ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap"]) {
            const t = hydrated[texKey];
            if (t) {
              t.anisotropy = initialAniso;
              soldierTextures.add(t);
            }
          }
          if (!primarySkinnedMat) primarySkinnedMat = hydrated;
        }
        matCache.set(ck, hydrated);
      }
      obj.material = matCache.get(ck);
    });

    if (primarySkinnedMat) {
      const makeProtectedClone = (name, uniforms) => {
        const pMat = primarySkinnedMat.clone();
        pMat.name = name;
        pMat.transparent = true;
        pMat.opacity = 0.56;
        pMat.depthWrite = true;
        applySoldierIffShader(pMat, uniforms);
        return pMat;
      };
      const baseName = primarySkinnedMat.name || (cid === "female" ? "Female_Operator_PBR" : "FSB_Operator_PBR");
      const enemyMat = primarySkinnedMat.clone();
      enemyMat.name = `${baseName}_Enemy`;
      const protectedAllyMat = makeProtectedClone(`${baseName}_ProtectedAlly`, bank.uniforms.protectedAlly);
      const protectedEnemyMat = makeProtectedClone(`${baseName}_ProtectedEnemy`, bank.uniforms.protectedEnemy);
      const showcaseMat = primarySkinnedMat.clone();
      showcaseMat.name = `${baseName}_Showcase`;
      applySoldierIffShader(primarySkinnedMat, bank.uniforms.ally);
      applySoldierIffShader(enemyMat, bank.uniforms.enemy);
      applySoldierIffShader(showcaseMat, bank.uniforms.showcase);
      bank.bodyMats.ally = primarySkinnedMat;
      bank.bodyMats.enemy = enemyMat;
      bank.bodyMats.protectedAlly = protectedAllyMat;
      bank.bodyMats.protectedEnemy = protectedEnemyMat;
      bank.bodyMats.protected = protectedEnemyMat;
      bank.bodyMats.showcase = showcaseMat;
    }

    if (cid === "swat" && teamTemplate) {
      initTeamMaterials(hydratePbrMaterial(teamTemplate, "TeamColor", 1.1));
    }
    if (!root.getObjectByName("CharacterContactShadow")) {
      root.add(createContactShadowMesh(THREE, { radius: 0.52, opacity: 0.52 }));
    }
    bank.proto = root;
    bank.animations = Array.isArray(gltf.animations) ? gltf.animations : [];
    if (cid === "swat") {
      soldierProto = root;
      soldierAnimations = bank.animations;
    }
    applyIffSettings(currentIffConfig);
    if (onSoldiersUpgraded) onSoldiersUpgraded();
    if (cid === "swat") window.__soldierLoaded = true;
    else if (cid === "female") window.__femaleSoldierLoaded = true;
  }

  function mountSoldierGltf(gltf) {
    mountCharacterGltf("swat", gltf);
  }

  function resolveCharacterBank(characterId) {
    const cid = normalizeCharacterId(characterId);
    const req = characterBanks[cid];
    if (req && req.proto) return { cid, bank: req };
    return { cid: "swat", bank: characterBanks.swat };
  }

  async function loadAllSharedModelsAsync(onProgress = null) {
    if (sharedModelsLoaded) {
      if (typeof onProgress === "function") onProgress(1, "Đã nạp toàn bộ mô hình 3D");
      return;
    }
    if (sharedModelsPromise) return sharedModelsPromise;
    const specs = [
      { key: "m416", path: "/model/dist/m416.glb", label: "M416 Tactical", mount: mountM416Gltf },
      { key: "pistol", path: "/model/dist/pistol.glb", label: "Glock-17", mount: mountPistolGltf },
      { key: "awm", path: "/model/dist/awm.glb", label: "AWM Sniper", mount: mountAwmGltf },
      { key: "knife", path: "/model/dist/knife.glb", label: "Dao găm M9 (3P)", mount: mountKnifeWorldGltf },
      { key: "knife_vm", path: "/model/dist/knife_vm.glb", label: "Dao găm M9 (FPP)", mount: mountKnifeViewmodelGltf },
      { key: "fps_arms", path: "/model/dist/fps_arms.glb?v=20261202", label: "Tay nhân vật FPP", mount: mountFpsArmsGltf },
      { key: "soldier", path: CHARACTER_META.swat.glbPath, label: "Chiến binh Vanguard", mount: (g) => mountCharacterGltf("swat", g) },
    ];
    if (CHARACTER_META.female.glbReady) {
      specs.push({
        key: "soldier_female",
        path: CHARACTER_META.female.glbPath,
        label: "Chiến binh Valkyrie",
        mount: (g) => mountCharacterGltf("female", g),
      });
    }
    sharedModelsPromise = (async () => {
      let doneCount = 0;
      const loadedPayloads = await Promise.all(
        specs.map(async (sp) => {
          try {
            const gltf = await loadModelAssetAsync(sp.key, sp.path);
            doneCount += 1;
            if (typeof onProgress === "function") {
              onProgress((doneCount / specs.length) * 0.85, `Nạp mô hình (${doneCount}/${specs.length}): ${sp.label}...`);
            }
            return { sp, gltf, err: null };
          } catch (err) {
            console.error(`Failed to load model ${sp.key}:`, err);
            return { sp, gltf: null, err };
          }
        }),
      );
      for (let i = 0; i < loadedPayloads.length; i++) {
        const { sp, gltf } = loadedPayloads[i];
        if (gltf) {
          sp.mount(gltf);
          if (typeof yieldToUI === "function") await yieldToUI();
        }
      }
      sharedModelsLoaded = true;
      if (activeArmsCharacterId === "female") {
        void loadFemaleArmsMaps();
      }
      if (typeof onProgress === "function") onProgress(1, "Đã nạp toàn bộ mô hình 3D");
    })().catch((err) => {
      sharedModelsPromise = null;
      throw err;
    });
    return sharedModelsPromise;
  }

  return {
    teamAccentMats,
    soldierBodyMats,
    allyIffUniforms,
    enemyIffUniforms,
    applyIffSettings,
    applySoldierTextureAnisotropy,
    applySoldierEnvMap,
    weaponSockets,
    viewGroups: { m416ViewGroup, pistolViewGroup, pistolPivot, sniperViewGroup, knifeViewGroup },
    applyViewmodelWeapon,
    applyFpsArmsCharacter,
    loadAllSharedModelsAsync,
    isSharedModelsReady: () => sharedModelsLoaded,
    mountFpsArmsGltf,
    mountKnifeWorldGltf,
    mountKnifeViewmodelGltf,
    getKnife: () => ({ knifeViewGroup, knifeCtrl }),
    getSoldierBodyMats: (characterId = "swat") => {
      const { bank } = resolveCharacterBank(characterId);
      return bank ? bank.bodyMats : soldierBodyMats;
    },
    getPrototypes: (characterId = "swat") => {
      const { cid, bank } = resolveCharacterBank(characterId);
      const proto = bank && bank.proto ? bank.proto : soldierProto;
      const anims = bank && bank.proto ? bank.animations : soldierAnimations;
      return {
        m416WorldProto,
        pistolWorldProto,
        awmWorldProto,
        knifeWorldProto,
        soldierProto: proto,
        soldierAnimations: anims,
        resolvedCharacterId: cid,
      };
    },
    mountCharacterGltf,
    getArms: () => ({ armsCtrl, armsRoot }),
    getNodes: () => ({
      boltVis,
      trig,
      ch,
      reticle,
      laserLens,
      mag,
      pistolSlideNode,
      pistolTriggerNode,
      pistolMagNode,
      awmBoltPivot,
      awmMagGroup,
      awmTriggerNode,
    }),
    getMuzzleAnchors: () => ({
      m416MuzAnchorPos,
      pistolMuzAnchorPos,
      awmMuzAnchorPos,
      awmOpticY,
    }),
  };
}

