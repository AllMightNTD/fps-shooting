/**
 * Scene Lifecycle, Graphics Quality Tiering, Multi-Map Cache, GPU Warmup & Weather.
 */

import { buildColliderDebugGroup } from "./map_collision.js";
import { computeRoomPreviewPlacement } from "./room_preview_math.js";

const ALL_MAP_IDS = ["military", "biolab", "desert", "harbor", "subway"];

export function createSceneManager({
  THREE,
  $,
  R,
  S,
  cam,
  vmCam,
  vmKey,
  vmFill,
  vmRim,
  ballisticsVfx,
  muzzleFlashRig,
  glowTex,
  laserBeam,
  laserDot,
  gun,
  flashL,
  remoteMuzFlashGeo,
  remoteMuzFlashMat,
  assetLoader,
  remoteMgr,
  vmAnim,
  audioEngine,
  unifiedMapLoader,
  detectHardwareTier,
  resolveQualityPreset,
  computeEffectivePixelRatio,
  normalizeQualityChoice,
  hwInfo,
  detectedQualityTier,
  initialQuality,
  normalizeMapId,
  collectSceneTextures,
  compileScenePass,
  createLoadingTracker,
  createMapSwitchGuard,
  waitForLobbyFrames = null,
  warmupTexturesChunked,
  yieldAfterPaint = null,
  yieldToUI,
  TEAM_META,
  EYE_STAND,
  VIEW_LAYER,
  SLOT_TO_WEAPON_ID,
  settings,
  onLoadingUpdate,
  onQualityStatusChange,
  onBackgroundMapCached,
  getDroneProtos,
  getGameState,
  onHarborReady,
}) {
  const Vec = THREE.Vector3;
  const rnd = (a, b) => a + Math.random() * (b - a);

  const MAP_VIEW_CONFIG = {
    military: {
      label: "Khu Quân Sự Cũ",
      exposure: 0.86,
      envIntensity: 1.0,
      srgb: true,
      vignette: true,
      minFar: 0,
      warmupCamPos: [0, EYE_STAND, -40],
      warmupCamRotY: Math.PI,
      vfxSign: 1,
      loadedFlag: "__militaryMapLoaded",
    },
    biolab: {
      label: "Phòng Thí Nghiệm",
      exposure: 1.48,
      envIntensity: 1.55,
      srgb: true,
      vignette: false,
      minFar: 200,
      warmupCamPos: [0, EYE_STAND, 12.2],
      warmupCamRotY: 0,
      vfxSign: -1,
      loadedFlag: "__biolabMapLoaded",
    },
    desert: {
      label: "Khu Sa Mạc",
      exposure: 0.98,
      envIntensity: 1.0,
      srgb: true,
      vignette: true,
      minFar: 360,
      warmupCamPos: [-18, 4.2 + EYE_STAND, 16.5],
      warmupCamRotY: -0.7,
      vfxSign: -1,
      loadedFlag: "__desertMapLoaded",
    },
    harbor: {
      label: "Bến Cảng Mưa",
      exposure: 1.32,
      envIntensity: 1.35,
      srgb: true,
      vignette: false,
      minFar: 200,
      warmupCamPos: [0, EYE_STAND, 0],
      warmupCamRotY: 0,
      vfxSign: -1,
      loadedFlag: "__harborMapLoaded",
    },
    subway: {
      label: "Ga Tàu Điện Bỏ Hoang",
      exposure: 1.18,
      envIntensity: 1.25,
      srgb: true,
      vignette: false,
      minFar: 220,
      warmupCamPos: [-2.0, 1.1 + EYE_STAND, 14.0],
      warmupCamRotY: 0,
      vfxSign: -1,
      loadedFlag: "__subwayMapLoaded",
    },
  };

  let initialDefaultMap = "military";
  try {
    const reqMap = new URLSearchParams(location.search).get("map");
    if (reqMap === "harbor" || reqMap === "biolab" || reqMap === "desert" || reqMap === "subway") initialDefaultMap = reqMap;
  } catch {}

  let activeMapId = initialDefaultMap;
  let currentActiveMapId = null;
  const mapDataCache = Object.create(null);
  const mapBuildPromises = Object.create(null);
  const cacheSources = Object.create(null);
  let activeCollision = null;
  let activeEnvMap = null;
  const uploadedTextures = new Set();
  const warmedMaps = new Set();
  let sharedGpuWarmed = false;
  let suspendRenderLoop = true;
  let lastWarmupStats = null;
  let backgroundPreloadPromise = null;
  const bgPreloadState = {
    status: "idle",
    currentMapId: null,
    completed: [],
    skippedGpuWarmup: detectedQualityTier === "low",
    errors: Object.create(null),
  };

  let activeQuality = initialQuality;
  let gt = 0;
  let ltn = rnd(8, 16);
  let lt = 0;
  let nextBirdAt = rnd(7, 15);

  let shadowDirty = Boolean(activeQuality.preset.shadowsEnabled);
  let forceEmptyShadowClear = !activeQuality.preset.shadowsEnabled;
  let shadowFrameTick = 0;
  let lastCanvasFilter = "";
  let qualityApplySeq = 0;
  let desiredQualityChoice = activeQuality.choice;
  let pendingQualityApply = false;
  let suppressSettingsQualitySync = false;
  let activeQualityApplyPromise = Promise.resolve(activeQuality);

  let colliderDebugEnabled = false;
  let colliderDebugOverlay = null;
  let colliderDebugMapId = null;

  function disposeColliderDebugOverlay() {
    if (!colliderDebugOverlay) return;
    S.remove(colliderDebugOverlay);
    colliderDebugOverlay.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) obj.material.dispose();
    });
    colliderDebugOverlay = null;
    colliderDebugMapId = null;
  }

  function syncColliderDebugOverlay() {
    if (!colliderDebugEnabled || !activeCollision) {
      disposeColliderDebugOverlay();
      return false;
    }
    if (colliderDebugOverlay && colliderDebugMapId === currentActiveMapId) {
      colliderDebugOverlay.visible = true;
      return true;
    }
    disposeColliderDebugOverlay();
    colliderDebugOverlay = buildColliderDebugGroup(THREE, activeCollision);
    colliderDebugMapId = currentActiveMapId;
    S.add(colliderDebugOverlay);
    return true;
  }

  let lobbyViewMode = "home";
  let lobbyOrbitAngle = 0.45;
  let lobbyOrbitManualLock = false;
  const lobbyCamCurrentPos = new Vec(-18.5, 6.4, -31.5);
  const lobbyCamCurrentTarget = new Vec(0, 1.8, -2);
  let lobbyCamCurrentFov = 66;
  let lobbyShadowLastAngle = -999;

  const roomShowcaseState = {
    active: false,
    characterId: "swat",
    mapId: initialDefaultMap,
    yawOffset: 0,
    facingYaw: 0,
    group: null,
    outerRing: null,
    innerRing: null,
    avatar: null,
  };

  function ensureRoomShowcaseGroup() {
    if (roomShowcaseState.group) return roomShowcaseState.group;
    const grp = new THREE.Group();
    grp.name = "room_character_showcase";
    grp.visible = false;

    // Grounded contact shadow + rich golden-amber hologram rings flush on floor (no white-out additive clipping)
    const shadowGeo = new THREE.CircleGeometry(0.66, 40);
    shadowGeo.rotateX(-Math.PI * 0.5);
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x05080e,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    const shadowDisc = new THREE.Mesh(shadowGeo, shadowMat);
    shadowDisc.position.y = 0.004;

    const glowGeo = new THREE.CircleGeometry(0.71, 48);
    glowGeo.rotateX(-Math.PI * 0.5);
    const glowMat = new THREE.MeshBasicMaterial({
      color: 0xc27808,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
    });
    const glowDisc = new THREE.Mesh(glowGeo, glowMat);
    glowDisc.position.y = 0.006;

    const outerGeo = new THREE.RingGeometry(0.685, 0.728, 56);
    outerGeo.rotateX(-Math.PI * 0.5);
    const outerMat = new THREE.MeshBasicMaterial({
      color: 0xd9900e,
      transparent: true,
      opacity: 0.90,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const outerRing = new THREE.Mesh(outerGeo, outerMat);
    outerRing.position.y = 0.009;

    const innerGeo = new THREE.RingGeometry(0.495, 0.530, 48, 1, 0, Math.PI * 1.45);
    innerGeo.rotateX(-Math.PI * 0.5);
    const innerMat = new THREE.MeshBasicMaterial({
      color: 0xffb82e,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const innerRing = new THREE.Mesh(innerGeo, innerMat);
    innerRing.position.y = 0.012;

    grp.add(shadowDisc, glowDisc, outerRing, innerRing);
    S.add(grp);
    roomShowcaseState.group = grp;
    roomShowcaseState.outerRing = outerRing;
    roomShowcaseState.innerRing = innerRing;
    return grp;
  }

  function clearRoomShowcaseAvatar() {
    if (roomShowcaseState.avatar) {
      remoteMgr.disposeAvatarResources?.(roomShowcaseState.avatar);
      if (roomShowcaseState.group) {
        roomShowcaseState.group.remove(roomShowcaseState.avatar.container);
      }
    }
    roomShowcaseState.avatar = null;
  }

  function setRoomPreviewState({
    active,
    characterId = roomShowcaseState.characterId,
    mapId = activeMapId,
    yawOffset,
  } = {}) {
    const nextActive = Boolean(active);
    const nextChar = characterId === "female" ? "female" : "swat";
    const nextMap = normalizeMapId(mapId || activeMapId);
    if (typeof yawOffset === "number" && Number.isFinite(yawOffset)) {
      roomShowcaseState.yawOffset = yawOffset;
    }

    if (!nextActive) {
      const wasActive = roomShowcaseState.active;
      roomShowcaseState.active = false;
      if (roomShowcaseState.group) roomShowcaseState.group.visible = false;
      clearRoomShowcaseAvatar();
      if (wasActive && getGameState().engineMode === "idle") {
        lobbyOrbitManualLock = false;
        applyLobbyCameraImmediate(activeMapId);
      }
      return getRoomPreviewState();
    }

    const grp = ensureRoomShowcaseGroup();
    const placement = computeRoomPreviewPlacement({ mapId: nextMap });
    roomShowcaseState.active = true;
    roomShowcaseState.mapId = placement.mapId;
    roomShowcaseState.facingYaw = placement.facingYaw;

    lobbyOrbitManualLock = true;
    cam.position.set(placement.camPos.x, placement.camPos.y, placement.camPos.z);
    cam.lookAt(placement.lookAt.x, placement.lookAt.y, placement.lookAt.z);
    if (Math.abs(cam.fov - placement.fovDeg) > 0.05) {
      cam.fov = placement.fovDeg;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld(true);
    vmCam.position.copy(cam.position);
    vmCam.quaternion.copy(cam.quaternion);
    vmCam.updateMatrixWorld(true);

    grp.position.set(placement.podiumPos.x, placement.podiumPos.y, placement.podiumPos.z);
    grp.visible = true;

    const charChanged =
      !roomShowcaseState.avatar ||
      roomShowcaseState.characterId !== nextChar ||
      Boolean(roomShowcaseState.avatar.rig && roomShowcaseState.avatar.rig.isFallback);
    roomShowcaseState.characterId = nextChar;
    if (charChanged && typeof remoteMgr.createShowcaseAvatar === "function") {
      clearRoomShowcaseAvatar();
      roomShowcaseState.avatar = remoteMgr.createShowcaseAvatar(grp, {
        characterId: nextChar,
        weaponId: "m416",
      });
    }
    if (roomShowcaseState.avatar) {
      roomShowcaseState.avatar.container.position.set(0, 0.012, 0);
      roomShowcaseState.avatar.container.rotation.y =
        roomShowcaseState.facingYaw + roomShowcaseState.yawOffset;
      if (typeof remoteMgr.stepShowcaseAvatar === "function") {
        remoteMgr.stepShowcaseAvatar(roomShowcaseState.avatar, 0.016);
      }
    }
    shadowDirty = true;
    return getRoomPreviewState();
  }

  function rotateRoomPreview(deltaRad = 0) {
    if (!roomShowcaseState.active || !Number.isFinite(deltaRad)) return roomShowcaseState.yawOffset;
    roomShowcaseState.yawOffset = (roomShowcaseState.yawOffset + deltaRad) % (Math.PI * 2);
    if (roomShowcaseState.avatar) {
      roomShowcaseState.avatar.container.rotation.y =
        roomShowcaseState.facingYaw + roomShowcaseState.yawOffset;
    }
    return roomShowcaseState.yawOffset;
  }

  function updateRoomPreview(dt = 0.016) {
    if (!roomShowcaseState.active || !roomShowcaseState.group || !roomShowcaseState.group.visible) return;
    if (roomShowcaseState.innerRing) roomShowcaseState.innerRing.rotation.y += dt * 0.55;
    if (roomShowcaseState.outerRing) roomShowcaseState.outerRing.rotation.y -= dt * 0.22;
    if (roomShowcaseState.avatar && typeof remoteMgr.stepShowcaseAvatar === "function") {
      remoteMgr.stepShowcaseAvatar(roomShowcaseState.avatar, dt);
    }
  }

  function getRoomPreviewState() {
    return {
      active: roomShowcaseState.active,
      characterId: roomShowcaseState.characterId,
      mapId: roomShowcaseState.mapId,
      yawOffset: +roomShowcaseState.yawOffset.toFixed(3),
      hasMesh: Boolean(roomShowcaseState.avatar),
    };
  }

  function emitQualityStatus(pending, resolved) {
    if (typeof onQualityStatusChange !== "function") return;
    try {
      onQualityStatusChange({ pending: Boolean(pending), resolved });
    } catch (err) {
      console.warn("onQualityStatusChange callback error:", err);
    }
  }

  function updateCanvasPostGrade(nowSec = gt) {
    const { activeState, meAlive, hp } = getGameState();
    const inPlayLowHp = activeState === "play" && meAlive && hp < 35;
    const lowHpFactor = inPlayLowHp ? Math.max(0, Math.min(1, (35 - hp) / 25)) : 0;

    let nextFilter = "";
    if (lowHpFactor > 0.05 && activeQuality.preset.lowHpBlurEnabled) {
      const sat = (1.0 - 0.48 * lowHpFactor).toFixed(2);
      nextFilter = `saturate(${sat}) blur(${(lowHpFactor * 1.1).toFixed(2)}px)`;
    }

    if (nextFilter !== lastCanvasFilter) {
      lastCanvasFilter = nextFilter;
      R.domElement.style.filter = nextFilter;
    }

    const lowOv = $("lowHpOverlay");
    if (lowOv) {
      if (lowHpFactor > 0.01) {
        const pulse = 0.45 + 0.55 * Math.pow(0.5 + 0.5 * Math.sin(nowSec * (4.2 + lowHpFactor * 2.6)), 3);
        lowOv.style.opacity = (lowHpFactor * pulse).toFixed(3);
      } else if (lowOv.style.opacity !== "0") {
        lowOv.style.opacity = "0";
      }
    }
  }

  function applyGraphicsQualityNow(choiceOverride = null) {
    const reqChoice = choiceOverride !== null
      ? choiceOverride
      : (settings && settings.get ? settings.get().graphicsQuality : "auto");
    activeQuality = resolveQualityPreset(reqChoice, detectedQualityTier);
    desiredQualityChoice = activeQuality.choice;
    const p = activeQuality.preset;

    const effPr = computeEffectivePixelRatio(p, devicePixelRatio);
    if (Math.abs(R.getPixelRatio() - effPr) > 0.001) {
      R.setPixelRatio(effPr);
      R.setSize(innerWidth, innerHeight);
    }

    const targetFar = activeMapId === "military" ? p.cameraFar : Math.max(MAP_VIEW_CONFIG[activeMapId]?.minFar || 200, p.cameraFar);
    if (cam.far !== targetFar) {
      cam.far = targetFar;
      cam.updateProjectionMatrix();
    }

    ballisticsVfx.applyQualityPreset(p);
    if (assetLoader && typeof assetLoader.applySoldierTextureAnisotropy === "function") {
      assetLoader.applySoldierTextureAnisotropy(R, p.maxAnisotropy);
    }
    for (const id of ALL_MAP_IDS) {
      const data = mapDataCache[id];
      if (!data) continue;
      data.applyQualityPreset?.(p, cam.position);
      if (activeMapId === id && S.fog && Number.isFinite(data.fogDensity)) {
        S.fog.density = data.fogDensity;
      }
    }

    const vig = $("vignette");
    if (vig) vig.style.opacity = (activeMapId === "military" || activeMapId === "desert") && p.vignetteEnabled ? "1" : "0";
    updateCanvasPostGrade(gt);

    shadowDirty = Boolean(p.shadowsEnabled);
    forceEmptyShadowClear = !p.shadowsEnabled;
    shadowFrameTick = 0;
    return activeQuality;
  }

  function scheduleGraphicsQualityApply(choice) {
    const safeChoice = normalizeQualityChoice(choice);
    const seq = ++qualityApplySeq;
    desiredQualityChoice = safeChoice;
    pendingQualityApply = true;
    emitQualityStatus(true, resolveQualityPreset(safeChoice, detectedQualityTier));

    const prom = (async () => {
      await yieldToUI();
      if (seq !== qualityApplySeq) return activeQuality;
      const res = applyGraphicsQualityNow(safeChoice);
      if (seq === qualityApplySeq) {
        pendingQualityApply = false;
        emitQualityStatus(false, res);
      }
      return res;
    })();
    activeQualityApplyPromise = prom;
    return prom;
  }

  if (settings && typeof settings.onChange === "function") {
    settings.onChange((st) => {
      if (suppressSettingsQualitySync) return;
      if (st && st.graphicsQuality !== desiredQualityChoice) {
        scheduleGraphicsQualityApply(st.graphicsQuality);
      }
    });
  }

  function applySceneEnvMap(targetEnv, mapStyle = false) {
    const isMilitary = mapStyle === true || mapStyle === "military";
    const isBiolab = mapStyle === "biolab";
    const isDesert = mapStyle === "desert";
    activeEnvMap = targetEnv;
    S.environment = targetEnv || null;
    const { dMat } = getDroneProtos();
    if (dMat && dMat.envMap !== targetEnv) {
      dMat.envMap = targetEnv;
      dMat.needsUpdate = true;
    }
    const { armsRoot: curArmsEnv } = assetLoader.getArms();
    const { m416WorldProto, pistolWorldProto, awmWorldProto, soldierProto } = assetLoader.getPrototypes();
    for (const root of [gun, curArmsEnv, m416WorldProto, pistolWorldProto, awmWorldProto, soldierProto]) {
      if (!root) continue;
      root.traverse((o) => {
        if (o.isMesh && o.material && "envMap" in o.material && o.name !== "reticle_group") {
          const envChanged = o.material.envMap !== targetEnv;
          if (envChanged) {
            o.material.envMap = targetEnv;
            o.material.needsUpdate = true;
          }
          const mName = o.material.name || "";
          if (mName.includes("GunMetal") || mName.includes("Slide") || mName.includes("ScopePBR") || mName.includes("Steel")) {
            o.material.envMapIntensity = isMilitary || isDesert ? 1.38 : isBiolab ? 1.24 : 1.12;
          }
        }
      });
    }
    if (isMilitary || isDesert) {
      vmKey.color.setHex(isDesert ? 0xffecd0 : 0xffe9c4);
      vmKey.intensity = isDesert ? 0.88 : 0.82;
      vmFill.color.setHex(isDesert ? 0x9ec0de : 0x88aacb);
      vmFill.intensity = 0.22;
      vmRim.color.setHex(isDesert ? 0xffc476 : 0xffce84);
      vmRim.intensity = 0.44;
    } else if (isBiolab) {
      vmKey.color.setHex(0xd2ecff);
      vmKey.intensity = 0.62;
      vmFill.color.setHex(0xffab5e);
      vmFill.intensity = 0.20;
      vmRim.color.setHex(0x46f0e4);
      vmRim.intensity = 0.34;
    } else {
      vmKey.color.setHex(0xbcd0ea);
      vmKey.intensity = 0.42;
      vmFill.color.setHex(0xffb36a);
      vmFill.intensity = 0.14;
      vmRim.color.setHex(0xffc27a);
      vmRim.intensity = 0.26;
    }
    if (assetLoader && typeof assetLoader.applySoldierEnvMap === "function") {
      assetLoader.applySoldierEnvMap(targetEnv);
    }
    remoteMgr.applyEnvMap(targetEnv);
  }

  function isMapCached(mapId) {
    return Boolean(mapDataCache[normalizeMapId(mapId)]);
  }

  function getCachedMapData(mapId) {
    return mapDataCache[normalizeMapId(mapId)] || null;
  }

  function computeLobbyOrbitSpec(targetMapId, viewMode, angle) {
    if (targetMapId === "desert") {
      // Sweeping elevated canyon overlook framing Central Pit, Steel Catwalks, Suspension Bridge, Adobe & Bunker!
      if (viewMode === "practice") {
        return { radius: 29.0, height: 15.8, targetX: 0, targetY: 3.6, targetZ: -1.0, fov: 62, angle: angle + 0.3 };
      }
      if (viewMode === "survival") {
        return { radius: 27.5, height: 16.5, targetX: 0, targetY: 3.4, targetZ: -1.0, fov: 60, angle };
      }
      if (viewMode === "bot") {
        return { radius: 26.0, height: 14.2, targetX: 0, targetY: 3.8, targetZ: -1.5, fov: 62, angle: angle - 0.4 };
      }
      if (viewMode === "lan") {
        return { radius: 29.5, height: 14.0, targetX: 0, targetY: 4.0, targetZ: -1.0, fov: 65, angle: angle + 0.5 };
      }
      return { radius: 31.0, height: 16.2, targetX: 0, targetY: 3.6, targetZ: -1.0, fov: 63, angle };
    }
    if (targetMapId === "biolab") {
      // Orbit cleanly inside the underground Bio Atrium below the catwalk underside (y < 3.45, r ~ 7.5m)
      if (viewMode === "practice") {
        return { radius: 7.4, height: 2.35, targetX: 0, targetY: 2.05, targetZ: 0, fov: 66, angle: angle + 0.25 };
      }
      if (viewMode === "survival") {
        return { radius: 7.5, height: 2.65, targetX: 0, targetY: 2.1, targetZ: 0, fov: 64, angle };
      }
      if (viewMode === "bot") {
        return { radius: 7.4, height: 2.45, targetX: 0, targetY: 2.05, targetZ: 0, fov: 65, angle: angle - 0.45 };
      }
      if (viewMode === "lan") {
        return { radius: 7.6, height: 2.40, targetX: 0, targetY: 2.0, targetZ: 0, fov: 68, angle: angle + 0.55 };
      }
      return { radius: 7.6, height: 2.55, targetX: 0, targetY: 2.05, targetZ: 0, fov: 67, angle };
    }
    const isMil = targetMapId !== "harbor";
    if (viewMode === "practice") {
      return {
        radius: isMil ? 26.5 : 22.0,
        height: isMil ? 8.2 : 6.4,
        targetX: 0,
        targetY: isMil ? 1.5 : 1.5,
        targetZ: isMil ? -2.0 : 0,
        fov: 64,
        angle: angle + 0.25,
      };
    }
    if (viewMode === "survival") {
      return {
        radius: isMil ? 24.5 : 21.0,
        height: isMil ? 9.0 : 6.8,
        targetX: 0,
        targetY: isMil ? 1.4 : 1.5,
        targetZ: isMil ? -2.0 : 0,
        fov: 61,
        angle,
      };
    }
    if (viewMode === "bot") {
      return {
        radius: isMil ? 23.5 : 20.5,
        height: isMil ? 5.6 : 4.8,
        targetX: 0,
        targetY: isMil ? 1.9 : 1.7,
        targetZ: isMil ? -2.5 : 0,
        fov: 62,
        angle: angle - 0.45,
      };
    }
    if (viewMode === "lan") {
      return {
        radius: isMil ? 27.5 : 22.5,
        height: isMil ? 4.8 : 4.2,
        targetX: 0,
        targetY: isMil ? 2.1 : 1.9,
        targetZ: isMil ? -3.0 : 0,
        fov: 68,
        angle: angle + 0.55,
      };
    }
    return {
      radius: isMil ? 30.0 : 23.0,
      height: isMil ? 6.6 : 5.4,
      targetX: 0,
      targetY: isMil ? 2.0 : 1.8,
      targetZ: isMil ? -2.0 : 0,
      fov: 66,
      angle,
    };
  }

  function applyLobbyCameraImmediate(targetMapId) {
    const spec = computeLobbyOrbitSpec(targetMapId, lobbyViewMode, lobbyOrbitAngle);
    lobbyCamCurrentPos.set(
      Math.cos(spec.angle) * spec.radius,
      spec.height,
      Math.sin(spec.angle) * spec.radius + spec.targetZ,
    );
    lobbyCamCurrentTarget.set(spec.targetX, spec.targetY, spec.targetZ);
    lobbyCamCurrentFov = spec.fov;
    cam.position.copy(lobbyCamCurrentPos);
    cam.lookAt(lobbyCamCurrentTarget);
    if (Math.abs(cam.fov - lobbyCamCurrentFov) > 0.05) {
      cam.fov = lobbyCamCurrentFov;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld(true);
    vmCam.position.copy(cam.position);
    vmCam.quaternion.copy(cam.quaternion);
    vmCam.updateMatrixWorld(true);
  }

  function updateLobbyCamera(dt) {
    const { engineMode } = getGameState();
    if (engineMode !== "idle" || lobbyOrbitManualLock) return;
    lobbyOrbitAngle = (lobbyOrbitAngle + dt * 0.068) % (Math.PI * 2);
    const spec = computeLobbyOrbitSpec(activeMapId, lobbyViewMode, lobbyOrbitAngle);
    const k = dt > 0 ? 1 - Math.exp(-3.4 * dt) : 1;
    const goalX = Math.cos(spec.angle) * spec.radius;
    const goalY = spec.height + Math.sin(lobbyOrbitAngle * 2.0) * 0.45;
    const goalZ = Math.sin(spec.angle) * spec.radius + spec.targetZ;

    lobbyCamCurrentPos.x += (goalX - lobbyCamCurrentPos.x) * k;
    lobbyCamCurrentPos.y += (goalY - lobbyCamCurrentPos.y) * k;
    lobbyCamCurrentPos.z += (goalZ - lobbyCamCurrentPos.z) * k;
    lobbyCamCurrentTarget.x += (spec.targetX - lobbyCamCurrentTarget.x) * k;
    lobbyCamCurrentTarget.y += (spec.targetY - lobbyCamCurrentTarget.y) * k;
    lobbyCamCurrentTarget.z += (spec.targetZ - lobbyCamCurrentTarget.z) * k;
    lobbyCamCurrentFov += (spec.fov - lobbyCamCurrentFov) * k;

    cam.position.copy(lobbyCamCurrentPos);
    cam.lookAt(lobbyCamCurrentTarget);
    if (Math.abs(cam.fov - lobbyCamCurrentFov) > 0.05) {
      cam.fov = lobbyCamCurrentFov;
      cam.updateProjectionMatrix();
    }
    if (activeQuality.preset.shadowsEnabled && Math.abs(lobbyOrbitAngle - lobbyShadowLastAngle) > 0.14) {
      lobbyShadowLastAngle = lobbyOrbitAngle;
      shadowDirty = true;
    }
  }

  function setLobbyBackdropCamera(targetMapId) {
    if (getGameState().engineMode !== "idle") return;
    lobbyOrbitManualLock = false;
    lobbyShadowLastAngle = -999;
    applyLobbyCameraImmediate(targetMapId);
  }

  function activateCachedMap(mapId) {
    const ok = activateCachedMapInner(mapId);
    if (ok) syncColliderDebugOverlay();
    return ok;
  }

  function applyMapVisualEnv(target, mapData) {
    mapData.ensureEnvMap?.();
    const cfg = MAP_VIEW_CONFIG[target] || MAP_VIEW_CONFIG.military;
    if ("outputColorSpace" in R && THREE.SRGBColorSpace !== undefined) {
      R.outputColorSpace = cfg.srgb
        ? THREE.SRGBColorSpace
        : (THREE.LinearSRGBColorSpace || THREE.NoColorSpace);
    } else {
      R.outputEncoding = cfg.srgb ? (THREE.sRGBEncoding || THREE.LinearEncoding) : THREE.LinearEncoding;
    }
    R.toneMappingExposure = cfg.exposure;
    S.background = new THREE.Color(mapData.fogColor);
    S.fog = new THREE.FogExp2(mapData.fogColor, mapData.fogDensity);
    if ("environmentIntensity" in S) S.environmentIntensity = cfg.envIntensity ?? 1.0;
    applySceneEnvMap(mapData.envMap, target);
  }

  function activateCachedMapInner(mapId) {
    const target = normalizeMapId(mapId);
    const mapData = mapDataCache[target];
    if (!mapData) return false;

    const cfg = MAP_VIEW_CONFIG[target] || MAP_VIEW_CONFIG.military;
    ballisticsVfx.clear();
    activeMapId = target;
    currentActiveMapId = target;
    for (const id of ALL_MAP_IDS) {
      const d = mapDataCache[id];
      if (d?.group) d.group.visible = id === target;
    }
    activeCollision = mapData.collision || null;

    setLobbyBackdropCamera(target);
    mapData.applyQualityPreset?.(activeQuality.preset, cam.position);
    const vig = $("vignette");
    if (vig) vig.style.opacity = cfg.vignette && activeQuality.preset.vignetteEnabled ? "1" : "0";

    const targetFar = cfg.minFar > 0 ? Math.max(cfg.minFar, activeQuality.preset.cameraFar) : activeQuality.preset.cameraFar;
    if (cam.far !== targetFar) {
      cam.far = targetFar;
      cam.updateProjectionMatrix();
    }

    applyMapVisualEnv(target, mapData);
    if (typeof assetLoader?.applyIffSettings === "function") {
      assetLoader.applyIffSettings({ mapId: target });
    }
    mapData.updateAtmosphere?.(gt, cam.position, activeQuality.preset);
    updateCanvasPostGrade(gt);
    audioEngine.syncAmbientAudio();
    shadowDirty = Boolean(activeQuality.preset.shadowsEnabled);
    forceEmptyShadowClear = !activeQuality.preset.shadowsEnabled;
    if (typeof window !== "undefined" && cfg.loadedFlag) {
      window[cfg.loadedFlag] = true;
    }
    return true;
  }

  async function buildMapAssetsAsync(mapId, onProgress = null, { deferEnvMap = false, yieldFn: buildYield = yieldToUI } = {}) {
    const target = normalizeMapId(mapId);
    if (mapDataCache[target]) return mapDataCache[target];
    if (!mapBuildPromises[target]) {
      const cfg = MAP_VIEW_CONFIG[target] || MAP_VIEW_CONFIG.military;
      mapBuildPromises[target] = unifiedMapLoader
        .loadMapScene({
          mapId: target,
          scene: S,
          initialPreset: activeQuality.preset,
          onProgress: onProgress
            ? (ev) => {
                if (typeof ev === "number") onProgress(ev, "");
                else onProgress(ev?.pct ?? 0, ev?.msg ?? "");
              }
            : null,
          yieldFn: buildYield,
          deferActivate: true,
          deferEnvMap,
        })
        .then((res) => {
          if (res?.group && currentActiveMapId !== target) {
            res.group.visible = false;
          }
          mapDataCache[target] = res;
          cacheSources[target] = res?.source || "network";
          if (typeof window !== "undefined" && cfg.loadedFlag) {
            window[cfg.loadedFlag] = true;
          }
          if (target === "harbor" && onHarborReady) onHarborReady(res);
          return res;
        })
        .catch((err) => {
          console.error(`Failed to build ${target} map:`, err);
          mapBuildPromises[target] = null;
          throw err;
        });
    }
    return mapBuildPromises[target];
  }

  function createWarmupDroneGroup() {
    const g = new THREE.Group();
    const { dMat, droneBodyGeo, droneEyeGeo, droneEyeMat, droneRingGeo } = getDroneProtos();
    const mat = dMat.clone();
    const body = new THREE.Mesh(droneBodyGeo, mat);
    body.scale.y = 0.6;
    body.castShadow = true;
    const eye = new THREE.Mesh(droneEyeGeo, droneEyeMat);
    eye.position.z = 0.42;
    const ring = new THREE.Mesh(droneRingGeo, dMat);
    ring.rotation.x = Math.PI / 2;
    g.add(body, eye, ring);
    return {
      group: g,
      dispose() {
        S.remove(g);
        mat.dispose();
      },
    };
  }

  function createWarmupSoldierGroup() {
    const container = new THREE.Group();
    // Warmup enemy & protected variants so shared `soldier_iff_pbr_v1` shader program compiles upfront
    const rig = remoteMgr.buildSoldierVisual("B", "__warmup__", "enemy");
    container.add(rig.root);

    const muzFlash = new THREE.Mesh(remoteMuzFlashGeo, remoteMuzFlashMat);
    muzFlash.position.set(0.11, 1.3, -0.78);
    container.add(muzFlash);

    const avDummy = { rig, weaponId: "m416" };
    remoteMgr.attachWeaponToRig(avDummy);
    if (avDummy.m416Mesh) avDummy.m416Mesh.visible = true;
    if (avDummy.pistolMesh) avDummy.pistolMesh.visible = true;
    if (avDummy.awmMesh) avDummy.awmMesh.visible = true;

    return {
      group: container,
      dispose() {
        S.remove(container);
      },
    };
  }

  function buildOffscreenCompileTarget(target, mapData) {
    if (typeof THREE.Scene !== "function" || !mapData?.group) return S;
    const cfg = MAP_VIEW_CONFIG[target] || MAP_VIEW_CONFIG.military;
    const targetScene = new THREE.Scene();
    targetScene.fog = new THREE.FogExp2(mapData.fogColor, mapData.fogDensity);
    targetScene.environment = mapData.envMap || null;
    if ("environmentIntensity" in targetScene) targetScene.environmentIntensity = cfg.envIntensity ?? 1.0;
    mapData.group.traverse((o) => {
      if (!o?.isLight) return;
      let proxy = null;
      if (o.isDirectionalLight && THREE.DirectionalLight) {
        proxy = new THREE.DirectionalLight(o.color, o.intensity);
        proxy.castShadow = Boolean(o.castShadow);
        if (proxy.castShadow && proxy.shadow?.mapSize && o.shadow?.mapSize) {
          proxy.shadow.mapSize.copy(o.shadow.mapSize);
        }
      } else if (o.isHemisphereLight && THREE.HemisphereLight) {
        proxy = new THREE.HemisphereLight(o.color, o.groundColor, o.intensity);
      } else if (o.isPointLight && THREE.PointLight) {
        proxy = new THREE.PointLight(o.color, o.intensity, o.distance, o.decay);
      } else if (o.isAmbientLight && THREE.AmbientLight) {
        proxy = new THREE.AmbientLight(o.color, o.intensity);
      }
      if (proxy) {
        proxy.position?.copy?.(o.position);
        proxy.layers?.enableAll?.();
        targetScene.add(proxy);
      }
    });
    return targetScene;
  }

  async function warmupGpuForMap(mapId, { includeShared = false, onProgress = null, isStale = null, background = false } = {}) {
    const target = normalizeMapId(mapId);
    const mapData = getCachedMapData(target);
    if (!mapData) return null;
    const isAborted = () => Boolean(isStale?.() || (background && getGameState().engineMode !== "idle"));
    if (isAborted()) return null;

    const emit = (frac, detail = "") => {
      if (typeof onProgress === "function") onProgress(frac, detail);
    };

    const tStart = performance.now();
    const bgYield = yieldAfterPaint || yieldToUI;
    const prevSuspend = suspendRenderLoop;
    const restoreSuspendIfIdle = (engineModeNow) => {
      if (background) return;
      if (engineModeNow === "idle") suspendRenderLoop = prevSuspend;
      else if (!prevSuspend) suspendRenderLoop = false;
    };
    if (!background) suspendRenderLoop = true;

    mapData.ensureEnvMap?.();
    emit(0.04, "Tải texture lên bộ nhớ GPU (VRAM)...");
    const textureRoots = [mapData.group, mapData.extraTextures];
    if (includeShared || !sharedGpuWarmed) {
      const { armsRoot: curArmsTex } = assetLoader.getArms();
      const { m416WorldProto, pistolWorldProto, awmWorldProto, soldierProto } = assetLoader.getPrototypes();
      textureRoots.push(
        gun,
        curArmsTex,
        m416WorldProto,
        pistolWorldProto,
        awmWorldProto,
        soldierProto,
        glowTex,
        ballisticsVfx.extraTextures,
      );
    }
    const textures = collectSceneTextures(textureRoots);
    const texResult = await warmupTexturesChunked({
      renderer: R,
      textures,
      batchSize: background ? 4 : 10,
      yieldFn: background ? bgYield : yieldToUI,
      uploadedSet: uploadedTextures,
      onProgress: (f, info) => {
        emit(0.05 + f * 0.40, `Tải VRAM (${info.uploaded}/${info.total} texture)...`);
      },
    });
    await (background ? bgYield() : yieldToUI());
    if (isAborted()) {
      restoreSuspendIfIdle(getGameState?.()?.engineMode ?? "idle");
      return null;
    }

    // Off-screen non-blocking background compileAsync (Three.js r161+): compiles exact map shader variants
    // without disturbing active Lobby camera, visible scene, or render loop.
    if (background && typeof R.compileAsync === "function") {
      emit(0.60, "Biên dịch nền Shader bản đồ...");
      const compileTarget = buildOffscreenCompileTarget(target, mapData);
      const worldCompileMode = await compileScenePass({
        renderer: R,
        scene: mapData.group,
        targetScene: compileTarget,
        camera: cam,
      });
      let vmCompileMode = "noop";
      if ((includeShared || !sharedGpuWarmed) && !isAborted()) {
        if (typeof THREE.PointLight === "function" && compileTarget && typeof compileTarget.add === "function") {
          for (const vl of [vmKey, vmFill, vmRim, flashL]) {
            if (!vl) continue;
            const p = new THREE.PointLight(vl.color, vl.intensity, vl.distance, vl.decay);
            p.layers?.set?.(VIEW_LAYER);
            compileTarget.add(p);
          }
        }
        vmCam.layers.set(VIEW_LAYER);
        vmCompileMode = await compileScenePass({
          renderer: R,
          scene: gun,
          targetScene: compileTarget,
          camera: vmCam,
        });
        sharedGpuWarmed = true;
      }
      await bgYield();
      if (isAborted()) return null;
      warmedMaps.add(target);
      lastWarmupStats = {
        mapId: target,
        texturesUploaded: texResult.uploaded,
        texturesSkipped: texResult.skipped,
        texturesFailed: texResult.failed,
        worldCompileMode,
        vmCompileMode,
        elapsedMs: Math.round(performance.now() - tStart),
      };
      emit(1.0, "Hoàn tất làm nóng nền GPU");
      return lastWarmupStats;
    }

    const prevMapId = currentActiveMapId;
    const prevMapVis = Object.fromEntries(
      ALL_MAP_IDS.map((id) => [id, Boolean(mapDataCache[id]?.group?.visible)]),
    );
    const prevEncoding = R.outputEncoding;
    const prevColorSpace = R.outputColorSpace;
    const prevExposure = R.toneMappingExposure;
    const prevBg = S.background;
    const prevFog = S.fog;
    const prevEnv = activeEnvMap;

    const prevGunVis = gun.visible;
    const { armsRoot: curArmsPrev } = assetLoader.getArms();
    const prevArmsVis = curArmsPrev ? curArmsPrev.visible : false;
    const prevFlashInt = flashL.intensity;
    const prevLaserVis = laserBeam.visible;
    const prevDotVis = laserDot.visible;
    const prevCamPos = cam.position.clone();
    const prevCamRot = cam.rotation.clone();

    const cfg = MAP_VIEW_CONFIG[target] || MAP_VIEW_CONFIG.military;
    let warmupDrone = null;
    let warmupSoldier = null;
    let worldCompileMode = "noop";
    let vmCompileMode = "noop";
    let mapWarmupActive = false;
    let vfxWarmupActive = false;

    try {
      for (const id of ALL_MAP_IDS) {
        const d = mapDataCache[id];
        if (d?.group) d.group.visible = id === target;
      }
      applyMapVisualEnv(target, mapData);
      cam.position.set(cfg.warmupCamPos[0], cfg.warmupCamPos[1], cfg.warmupCamPos[2]);
      cam.rotation.set(0, cfg.warmupCamRotY, 0);
      mapData.updateAtmosphere?.(gt, cam.position, activeQuality.preset);
      if (mapData.setWarmupPassActive) {
        mapData.setWarmupPassActive(true, activeQuality.preset, cam.position);
        mapWarmupActive = true;
      }
      cam.updateMatrixWorld(true);
      vmCam.position.copy(cam.position);
      vmCam.quaternion.copy(cam.quaternion);
      vmCam.updateMatrixWorld(true);

      const fwdZ = target === "military" ? 7.5 : -7.5;
      warmupDrone = createWarmupDroneGroup();
      warmupDrone.group.position.set(0, 2.2, cam.position.z + fwdZ);
      S.add(warmupDrone.group);

      if (includeShared || !sharedGpuWarmed) {
        warmupSoldier = createWarmupSoldierGroup();
        warmupSoldier.group.position.set(2.2, 0, cam.position.z + fwdZ);
        S.add(warmupSoldier.group);
      }

      laserBeam.visible = true;
      laserDot.visible = true;
      laserDot.position.set(0, 1.7, cam.position.z + fwdZ);
      ballisticsVfx.setWarmupPassActive(true, cam.position, cfg.vfxSign);
      vfxWarmupActive = true;

      emit(0.52, "Biên dịch Shader bản đồ, VFX & Drone...");
      cam.layers.set(0);
      worldCompileMode = await compileScenePass({ renderer: R, scene: S, camera: cam });
      await yieldToUI();
      if (isAborted()) return null;

      if (includeShared || !sharedGpuWarmed) {
        gun.visible = true;
        const { armsRoot: curArmsWarm } = assetLoader.getArms();
        if (curArmsWarm) curArmsWarm.visible = true;
        muzzleFlashRig.setWarmupVisible(true);
        flashL.intensity = 6;
        vmAnim.gunAnim(0, 0);
        vmCam.layers.set(VIEW_LAYER);

        const { m416ViewGroup, pistolViewGroup, sniperViewGroup, knifeViewGroup } = assetLoader.viewGroups;
        emit(0.70, "Biên dịch đồng loạt Shader M416, Glock-17, AWM, M9 Knife & chớp lửa...");
        m416ViewGroup.visible = true;
        pistolViewGroup.visible = true;
        sniperViewGroup.visible = true;
        if (knifeViewGroup) knifeViewGroup.visible = true;
        vmCompileMode = await compileScenePass({ renderer: R, scene: S, camera: vmCam });
        await yieldToUI();
        assetLoader.applyViewmodelWeapon(SLOT_TO_WEAPON_ID[getGameState().activeSlot] || "m416");
        if (isAborted()) return null;
      }

      emit(0.92, "Render nháp 1 khung hình làm nóng GPU...");
      R.shadowMap.needsUpdate = true;
      cam.layers.set(0);
      R.clear();
      R.render(S, cam);

      const savedBgForVm = S.background;
      S.background = null;
      R.clearDepth();
      vmCam.layers.set(VIEW_LAYER);
      R.render(S, vmCam);
      S.background = savedBgForVm;

      if (mapWarmupActive && mapData.setWarmupPassActive) {
        mapData.setWarmupPassActive(false, activeQuality.preset, cam.position);
        mapWarmupActive = false;
      }
      if (!activeQuality.preset.shadowsEnabled) {
        R.shadowMap.needsUpdate = true;
        cam.layers.set(0);
        R.clear();
        R.render(S, cam);
      }

      await yieldToUI();
      warmedMaps.add(target);
      if (includeShared) sharedGpuWarmed = true;
    } finally {
      if (mapWarmupActive && mapData.setWarmupPassActive) {
        mapData.setWarmupPassActive(false, activeQuality.preset, cam.position);
      }
      if (warmupDrone) warmupDrone.dispose();
      if (warmupSoldier) warmupSoldier.dispose();
      if (vfxWarmupActive) ballisticsVfx.setWarmupPassActive(false);

      assetLoader.applyViewmodelWeapon(SLOT_TO_WEAPON_ID[getGameState().activeSlot] || "m416");
      gun.visible = prevGunVis;
      const { armsRoot: curArmsAfter } = assetLoader.getArms();
      if (curArmsAfter) curArmsAfter.visible = prevArmsVis;
      muzzleFlashRig.setWarmupVisible(false);
      flashL.intensity = prevFlashInt;
      laserBeam.visible = prevLaserVis;
      laserDot.visible = prevDotVis;

      const activeIdNow = currentActiveMapId;
      const engineModeNow = getGameState?.()?.engineMode ?? "idle";

      // Always restore active scene state when warming a non-active map (e.g., background preload or preempted switch)
      if ((prevMapId && prevMapId !== target) || isAborted()) {
        if (activeIdNow && activeIdNow !== prevMapId && mapDataCache[activeIdNow]) {
          for (const id of ALL_MAP_IDS) {
            const d = mapDataCache[id];
            if (d?.group) d.group.visible = id === activeIdNow;
          }
          applyMapVisualEnv(activeIdNow, mapDataCache[activeIdNow]);
          if (engineModeNow === "idle") {
            applyLobbyCameraImmediate(activeIdNow);
          }
          mapDataCache[activeIdNow].setWarmupPassActive?.(false, activeQuality.preset, cam.position);
        } else {
          for (const id of ALL_MAP_IDS) {
            const d = mapDataCache[id];
            if (d?.group) d.group.visible = prevMapVis[id];
          }
          if ("outputColorSpace" in R && prevColorSpace !== undefined) {
            R.outputColorSpace = prevColorSpace;
          } else {
            R.outputEncoding = prevEncoding;
          }
          R.toneMappingExposure = prevExposure;
          S.background = prevBg;
          S.fog = prevFog;
          if (prevEnv) applySceneEnvMap(prevEnv, prevMapId || activeMapId);
          if (engineModeNow === "idle") {
            cam.position.copy(prevCamPos);
            cam.rotation.copy(prevCamRot);
            cam.updateMatrixWorld(true);
            vmCam.position.copy(cam.position);
            vmCam.quaternion.copy(cam.quaternion);
            vmCam.updateMatrixWorld(true);
          }
          mapDataCache[prevMapId]?.setWarmupPassActive?.(false, activeQuality.preset, cam.position);
        }
      } else if (engineModeNow === "idle" && activeIdNow && !roomShowcaseState.active) {
        applyLobbyCameraImmediate(activeIdNow);
      }

      shadowDirty = false;
      forceEmptyShadowClear = false;
      restoreSuspendIfIdle(engineModeNow);
    }

    lastWarmupStats = {
      mapId: target,
      texturesUploaded: texResult.uploaded,
      texturesSkipped: texResult.skipped,
      texturesFailed: texResult.failed,
      worldCompileMode,
      vmCompileMode,
      elapsedMs: Math.round(performance.now() - tStart),
    };
    emit(1.0, "Hoàn tất làm nóng GPU");
    return lastWarmupStats;
  }

  const mapGuard = createMapSwitchGuard({
    isMapReady: (id) => isMapCached(id) && warmedMaps.has(normalizeMapId(id)),
    getActiveMapId: () => currentActiveMapId,
    activateCached: (id) => activateCachedMap(id),
    buildAndWarmup: async (id, opts) => {
      const report = typeof opts.onProgress === "function" ? opts.onProgress : null;
      const shouldWarmGpu = opts.warmupGpu !== false;
      const bgYieldFn = yieldAfterPaint || yieldToUI;
      await buildMapAssetsAsync(
        id,
        (f, detail) => {
          if (report) report(shouldWarmGpu ? f * 0.65 : f, detail);
        },
        {
          deferEnvMap: !shouldWarmGpu,
          yieldFn: opts.background ? bgYieldFn : yieldToUI,
        },
      );
      if (shouldWarmGpu && !opts.isStale?.()) {
        await warmupGpuForMap(id, {
          includeShared: !sharedGpuWarmed,
          isStale: opts.isStale,
          background: Boolean(opts.background),
          onProgress: (f, detail) => {
            if (report) report(0.65 + f * 0.35, detail);
          },
        });
      }
    },
  });

  function startBackgroundMapPreload(opts = {}) {
    if (backgroundPreloadPromise) return backgroundPreloadPromise;
    const hasDom = typeof globalThis.document !== "undefined";
    const settleFrames = Number.isFinite(opts.settleFrames) ? opts.settleFrames : (hasDom ? 2 : 0);
    const initialSettleMs = Number.isFinite(opts.initialSettleMs) ? opts.initialSettleMs : (hasDom ? 250 : 0);
    const interMapGapMs = Number.isFinite(opts.interMapGapMs) ? opts.interMapGapMs : (hasDom ? 80 : 0);
    const bgYield = typeof opts.yieldFn === "function" ? opts.yieldFn : (yieldAfterPaint || yieldToUI);
    const waitFrames = typeof opts.waitFramesFn === "function" ? opts.waitFramesFn : waitForLobbyFrames;

    // On Three.js r161+ with compileAsync(), warm textures & compile shaders
    // offscreen in the background so switching maps becomes 0ms instant without lobby stalls.
    const canAsyncWarmup = typeof R.compileAsync === "function";
    bgPreloadState.status = "running";
    bgPreloadState.skippedGpuWarmup = !canAsyncWarmup;
    bgPreloadState.currentMapId = null;

    const waitWhileBusyOrNonIdle = async () => {
      while (
        mapGuard.isBusy() ||
        pendingQualityApply ||
        getGameState().engineMode !== "idle" ||
        (typeof globalThis.document !== "undefined" && globalThis.document.hidden)
      ) {
        await bgYield();
        if (
          mapGuard.isBusy() ||
          pendingQualityApply ||
          getGameState().engineMode !== "idle" ||
          (typeof globalThis.document !== "undefined" && globalThis.document.hidden)
        ) {
          await new Promise((r) => setTimeout(r, 80));
        }
      }
    };

    const isAlreadyPreloaded = (id) => (canAsyncWarmup ? mapGuard.isCached(id) : isMapCached(id));

    backgroundPreloadPromise = (async () => {
      if (settleFrames > 0 && typeof waitFrames === "function") {
        await waitFrames(settleFrames);
      }
      if (initialSettleMs > 0) {
        await new Promise((r) => setTimeout(r, initialSettleMs));
      }
      for (const id of ALL_MAP_IDS) {
        if (id === currentActiveMapId) continue;
        if (isAlreadyPreloaded(id)) {
          if (!bgPreloadState.completed.includes(id)) bgPreloadState.completed.push(id);
          continue;
        }
        await waitWhileBusyOrNonIdle();
        if (isAlreadyPreloaded(id)) {
          if (!bgPreloadState.completed.includes(id)) bgPreloadState.completed.push(id);
          continue;
        }
        bgPreloadState.currentMapId = id;
        try {
          const bgRes = await mapGuard.ensureMapReady(id, {
            background: true,
            warmupGpu: false,
          });
          if (bgRes?.ok && isAlreadyPreloaded(id)) {
            if (!bgPreloadState.completed.includes(id)) bgPreloadState.completed.push(id);
            onBackgroundMapCached?.(id);
          }
        } catch (err) {
          bgPreloadState.errors[id] = String(err?.message || err);
          console.warn(`Background preload failed for ${id}:`, err);
        }
        if (interMapGapMs > 0) {
          await new Promise((r) => setTimeout(r, interMapGapMs));
        }
        await bgYield();
      }
      bgPreloadState.currentMapId = null;
      bgPreloadState.status = Object.keys(bgPreloadState.errors).length > 0 ? "error" : "done";
    })();
    return backgroundPreloadPromise;
  }

  function emitLoading(payload) {
    if (typeof onLoadingUpdate === "function") {
      try {
        onLoadingUpdate(payload);
      } catch (err) {
        console.warn("onLoadingUpdate callback error:", err);
      }
    }
  }

  async function prepareMap(mapId, { showOverlay = true } = {}) {
    const target = normalizeMapId(mapId);
    const t0 = performance.now();

    const syncRes = mapGuard.activateSyncIfCached(target);
    if (syncRes.ok) {
      return { ...syncRes, sync: true, elapsedMs: 0 };
    }

    const mapLabel = (MAP_VIEW_CONFIG[target] || MAP_VIEW_CONFIG.military).label;
    const tracker = createLoadingTracker((st) => {
      if (showOverlay) {
        emitLoading({
          visible: true,
          mode: "map-switch",
          title: `Đang tải bản đồ ${mapLabel}...`,
          percent: st.percent,
          label: st.label,
          detail: st.detail,
        });
      }
    });
    tracker.reset(`Đang chuyển sang ${mapLabel}...`, "Chuẩn bị tài nguyên bản đồ");
    await yieldToUI();

    try {
      const res = await mapGuard.ensureMapReady(target, {
        onProgress: tracker.subProgress(5, 98, `Đang nạp ${mapLabel}...`),
      });
      tracker.report(100, `Đã sẵn sàng: ${mapLabel}`, "");
      await yieldToUI();
      return { ...res, elapsedMs: Math.round(performance.now() - t0) };
    } finally {
      if (showOverlay && !mapGuard.isBusy()) {
        emitLoading({ visible: false, done: true, mode: "map-switch", percent: 100 });
      }
    }
  }

  function ensureMapActive(mapId = "military") {
    const target = normalizeMapId(mapId);
    const syncRes = mapGuard.activateSyncIfCached(target);
    if (syncRes.ok) return Promise.resolve(getCachedMapData(target));
    return prepareMap(target, { showOverlay: true }).then(() => getCachedMapData(target));
  }

  function updateWeatherAndRain(dt) {
    gt += dt;
    const { engineMode, activeState, P } = getGameState();
    const { snd, hasAudioContext, updateAmbientWind } = audioEngine;
    const activeData = mapDataCache[activeMapId];
    if (activeMapId !== "harbor") {
      const movedShadow = activeData?.updateAtmosphere?.(gt, cam.position, activeQuality.preset);
      if (movedShadow && engineMode !== "idle") {
        shadowDirty = true;
      }
      if (activeMapId === "military" || activeMapId === "desert") {
        updateAmbientWind(gt);
      }
      if (activeMapId === "military" && activeState === "play" && hasAudioContext()) {
        nextBirdAt -= dt;
        if (nextBirdAt <= 0) {
          nextBirdAt = rnd(10, 22);
          snd.distantBird();
        }
      }
      return;
    }

    if (activeData?.updateRain) {
      const rx = engineMode === "idle" ? cam.position.x : P.x;
      const rz = engineMode === "idle" ? cam.position.z : P.z;
      activeData.updateRain(dt, gt, rx, rz);
    }

    ltn -= dt;
    if (ltn <= 0) {
      ltn = rnd(12, 26);
      lt = 0.4;
      setTimeout(() => snd.thunder(), rnd(500, 2200));
    }
    lt = Math.max(0, lt - dt);
    const b = lt > 0.28 || (lt < 0.2 && lt > 0.1) ? 1 : lt > 0 ? 0.3 : 0;
    const harborLights = activeData?.lights;
    if (harborLights?.hemi) harborLights.hemi.intensity = (harborLights.baseHemiIntensity ?? 0.28) + b * 2.5;
    if (harborLights?.moon) harborLights.moon.intensity = (harborLights.baseMoonIntensity ?? 0.38) + b * 2.1;
    if (S.fog?.color) {
      S.fog.color.setRGB(0.020 + b * 0.24, 0.039 + b * 0.27, 0.067 + b * 0.33);
      S.background?.copy?.(S.fog.color);
    }
  }

  return {
    getInitialDefaultMap: () => initialDefaultMap,
    getActiveMapId: () => activeMapId,
    getCurrentActiveMapId: () => currentActiveMapId,
    getActiveCollision: () => activeCollision,
    getActiveEnvMap: () => activeEnvMap,
    getHarborData: () => mapDataCache.harbor || null,
    getMilitaryData: () => mapDataCache.military || null,
    getBiolabData: () => mapDataCache.biolab || null,
    getDesertData: () => mapDataCache.desert || null,
    getSubwayData: () => mapDataCache.subway || null,
    getActiveQuality: () => activeQuality,
    getGt: () => gt,
    isSuspended: () => suspendRenderLoop,
    setSuspended: (v) => { suspendRenderLoop = Boolean(v); },
    markShadowDirty: () => { shadowDirty = true; },
    consumeShadowUpdate(hasDynamicCasters) {
      if (activeQuality.preset.shadowsEnabled) {
        shadowFrameTick++;
        if (shadowDirty || (hasDynamicCasters && shadowFrameTick >= activeQuality.preset.shadowUpdateInterval)) {
          shadowDirty = false;
          shadowFrameTick = 0;
          return true;
        }
        return false;
      }
      if (forceEmptyShadowClear) {
        forceEmptyShadowClear = false;
        return true;
      }
      return false;
    },
    isMapCached,
    isMapReady: (mapId) => mapGuard.isCached(mapId),
    getCachedMapData,
    isMapActiveAndReady: (mapId) => mapGuard.isActiveAndReady(mapId),
    activateSyncIfCached: (mapId) => mapGuard.activateSyncIfCached(mapId),
    buildMapAssetsAsync,
    activateCachedMap,
    startBackgroundMapPreload,
    setColliderDebug: (enabled) => {
      colliderDebugEnabled = Boolean(enabled);
      syncColliderDebugOverlay();
      return colliderDebugEnabled;
    },
    toggleColliderDebug: () => {
      colliderDebugEnabled = !colliderDebugEnabled;
      syncColliderDebugOverlay();
      return colliderDebugEnabled;
    },
    isColliderDebugEnabled: () => colliderDebugEnabled,
    warmupGpuForMap,
    prepareMap,
    ensureMapActive,
    emitLoading,
    updateCanvasPostGrade,
    updateWeatherAndRain,
    applyLobbyCameraImmediate,
    updateLobbyCamera,
    setRoomPreviewState,
    rotateRoomPreview,
    updateRoomPreview,
    getRoomPreviewState,
    setLobbyOrbitLocked: (v) => { lobbyOrbitManualLock = Boolean(v); },
    isLobbyOrbitLocked: () => lobbyOrbitManualLock,
    setLobbyViewState: (viewName) => {
      if (
        viewName === "practice" ||
        viewName === "survival" ||
        viewName === "bot" ||
        viewName === "lan" ||
        viewName === "home"
      ) {
        lobbyViewMode = viewName;
      }
    },
    getLobbyViewState: () => ({
      viewMode: lobbyViewMode,
      orbitAngle: lobbyOrbitAngle,
      camPos: { x: +cam.position.x.toFixed(2), y: +cam.position.y.toFixed(2), z: +cam.position.z.toFixed(2) },
      camFov: +cam.fov.toFixed(2),
    }),
    getLoadingStats: (isBootstrapped) => ({
      isBootstrapped,
      currentActiveMapId,
      cachedMaps: ALL_MAP_IDS.filter((id) => Boolean(mapDataCache[id])),
      warmedMaps: Array.from(warmedMaps),
      uploadedTextureCount: uploadedTextures.size,
      sharedGpuWarmed,
      lastWarmupStats,
      backgroundPreload: {
        status: bgPreloadState.status,
        currentMapId: bgPreloadState.currentMapId,
        completed: [...bgPreloadState.completed],
        skippedGpuWarmup: bgPreloadState.skippedGpuWarmup,
        errors: { ...bgPreloadState.errors },
      },
      cacheSource: { ...cacheSources },
    }),
    getGraphicsQuality: () => ({
      choice: activeQuality.choice,
      desiredChoice: desiredQualityChoice,
      pendingApply: pendingQualityApply,
      detectedTier: activeQuality.detectedTier,
      effectiveTier: activeQuality.effectiveTier,
      preset: activeQuality.preset,
      hwInfo,
      pixelRatio: R.getPixelRatio(),
      cameraFar: cam.far,
      shadowMapEnabled: Boolean(activeQuality.preset.shadowsEnabled),
      rendererShadowMapEnabled: R.shadowMap.enabled,
      rendererShadowMapType: R.shadowMap.type,
      mapQualityStats: mapDataCache.military?.getQualityStats?.() || null,
    }),
    setGraphicsQuality: (choice, opts = {}) => {
      const safeChoice = normalizeQualityChoice(choice);
      if (opts && opts.sync) {
        qualityApplySeq++;
        desiredQualityChoice = safeChoice;
        pendingQualityApply = false;
        if (settings && typeof settings.update === "function" && settings.get().graphicsQuality !== safeChoice) {
          suppressSettingsQualitySync = true;
          try {
            settings.update({ graphicsQuality: safeChoice });
          } finally {
            suppressSettingsQualitySync = false;
          }
        }
        const res = applyGraphicsQualityNow(safeChoice);
        emitQualityStatus(false, res);
        activeQualityApplyPromise = Promise.resolve(res);
        return res;
      }
      if (settings && typeof settings.update === "function" && settings.get().graphicsQuality !== safeChoice) {
        suppressSettingsQualitySync = true;
        try {
          settings.update({ graphicsQuality: safeChoice });
        } finally {
          suppressSettingsQualitySync = false;
        }
      }
      return scheduleGraphicsQualityApply(safeChoice);
    },
    waitForQualityApply: () => activeQualityApplyPromise,
    getMapInfo: (onLadder) => ({
      mapId: activeMapId,
      currentActiveMapId,
      ready: isMapCached(activeMapId),
      warmed: warmedMaps.has(activeMapId),
      onLadder,
      bounds: activeCollision ? activeCollision.bounds : { minX: -48, maxX: 48, minZ: -48, maxZ: 48 },
      raycastShot: activeCollision ? activeCollision.raycastShot : null,
    }),
  };
}
