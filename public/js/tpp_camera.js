/**
 * Third-Person Perspective (TPP) PUBG-style Spring-Arm Camera & 2-Tier Aim Controller.
 * Supports close over-the-shoulder framing, FPP <-> TPP transition (KeyV), shoulder swap (KeyB),
 * Free Look (AltLeft), Hold-RMB Shoulder Aim, Click-RMB FPP ADS swoop, and asymmetric wall collision damping.
 */

export const TPP_CONFIG = Object.freeze({
  armLength: 1.48,
  crouchArmLength: 1.32,
  proneArmLength: 1.22,
  shoulderAimArmLength: 1.05,
  adsArmLength: 1.05,
  armMin: 0.35,
  hideBodyDist: 0.52,
  shoulderOffset: 0.38,
  crouchShoulderOffset: 0.36,
  proneShoulderOffset: 0.32,
  shoulderAimOffset: 0.34,
  pivotHeight: 1.5,
  tppFov: 64,
  shoulderAimFov: 56,
  combatHoldMs: 850,
  pitchMin: -1.05,
  pitchMax: 1.05,
  dampOut: 8,
  dampIn: 25,
  collisionPadding: 0.22,
});

export function computeProneDiagonalYaw(localFwd = 0, localRight = 0) {
  const spd = Math.hypot(localFwd, localRight);
  if (spd < 0.15 || Math.abs(localRight) < 0.1) return 0;
  const isBack = localFwd < -0.25 * spd;
  const rawAngle = Math.atan2(-localRight, Math.abs(localFwd) + 0.15);
  return Math.max(-0.58, Math.min(0.58, (isBack ? -rawAngle : rawAngle) * 0.78));
}

export function computeJumpBlendProfile(horizSpeed = 0) {
  const moving = Number.isFinite(horizSpeed) && horizSpeed > 1.5;
  if (!moving) return { jumpWeight: 1.0, runWeight: 0, torsoLeanX: 0 };
  const k = Math.min(1, (horizSpeed - 1.5) / 4.0);
  return {
    jumpWeight: 1.0 - 0.28 * k,
    runWeight: 0.28 * k,
    torsoLeanX: -0.16 * k,
  };
}

/**
 * Compute 3P combat blading, cheek-weld head tilt, and stock tuck by aim mode & posture.
 * Right-shoulder camera (+1) rotates upper torso slightly clockwise (-Y) so rifle profile is clearly framed.
 */
export function computeTppStancePosture({
  aimMode = "hip",
  shoulderSide = 1,
  crouched = false,
  prone = false,
  combatReady = 0,
  isSprinting = false,
} = {}) {
  const side = shoulderSide === -1 ? -1 : 1;
  const isAimed = aimMode === "shoulder" || aimMode === "ads";
  const ready = isAimed ? 1.0 : Math.max(0, Math.min(1, Number(combatReady) || 0));
  const calm = 1 - ready;
  const proneScale = prone ? 0.35 : crouched ? 0.92 : 1.0;

  // PUBG 2-state carry vs combat firing/aim stance:
  // - Low-Ready (ready=0): relaxed torso (0.12 rad), barrel dipped slightly across chest, lighter cheek weld.
  // - High-Ready (ready=1): tight 20 deg blading (0.35 rad), cheek-weld + stock tucked in shoulder, full aim convergence.
  const bladeMag = (0.12 + 0.23 * ready) * proneScale;
  const torsoYaw = side >= 0 ? -bladeMag : bladeMag * 0.45;
  const cheekWeld = isAimed ? 1.0 : 0.18 + 0.67 * ready;
  const stockTuck = isAimed ? 1.0 : 0.45 + 0.50 * ready;
  const headRoll = (0.06 + (isAimed ? 0.14 : 0.11 * ready)) * side * (prone ? 0.45 : 1.0);
  const headPitch = 0.09 + 0.09 * ready;
  const elbowLift = (isAimed ? 0.032 : 0.018 * ready) * (prone ? 0.35 : 1.0);
  const weaponCarryDrop = prone ? 0 : calm * (isSprinting ? 0.075 : 0.05);
  const weaponLowReadyPitch = prone ? 0 : -calm * (isSprinting ? 0.24 : 0.16);
  const barrelConvergeWeight = isAimed ? 0.94 : 0.25 + 0.67 * ready;

  return {
    torsoYaw,
    cheekWeld,
    stockTuck,
    headRoll,
    headPitch,
    elbowLift,
    weaponCarryDrop,
    weaponLowReadyPitch,
    barrelConvergeWeight,
  };
}

/**
 * PUBG-style 2-tier RMB aiming state machine for TPP:
 * - In adsMode === "toggle" (default):
 *   - Quick click (< holdThresholdMs): toggles FPP ADS ("ads"); sniper invokes onSniperClick() for 2.5x -> 5.0x -> exit.
 *   - Hold (>= holdThresholdMs): engages Over-the-Shoulder TPP aim ("shoulder") until RMB released.
 * - In adsMode === "hold": holds FPP ADS directly while RMB is pressed.
 */
export function createTppAimController({ holdThresholdMs = 180 } = {}) {
  let mode = "hip"; // "hip" | "shoulder" | "ads"
  let pressing = false;
  let pressStartedAt = 0;
  let holdActivated = false;
  let holdStartedFromAds = false;

  function reset() {
    mode = "hip";
    pressing = false;
    pressStartedAt = 0;
    holdActivated = false;
    holdStartedFromAds = false;
    return mode;
  }

  function exitAds() {
    if (mode === "ads") mode = "hip";
    pressing = false;
    holdActivated = false;
    holdStartedFromAds = false;
    return mode;
  }

  function update(nowMs, {
    active = true,
    weaponId = "m416",
    rmbJustPressed = false,
    rmbHeld = false,
    adsMode = "toggle",
    onSniperClick = null,
  } = {}) {
    if (!active || weaponId === "knife") {
      const prev = mode;
      reset();
      return {
        mode,
        changed: prev !== mode,
        adsToggledJustOn: false,
        adsToggledJustOff: prev === "ads",
      };
    }

    const prevMode = mode;
    let adsToggledJustOn = false;
    let adsToggledJustOff = false;

    if (adsMode === "hold") {
      pressing = false;
      holdActivated = false;
      holdStartedFromAds = false;
      if (rmbHeld) {
        if (mode !== "ads") {
          if (weaponId === "sniper" && typeof onSniperClick === "function") {
            const keepAds = onSniperClick(true);
            mode = keepAds === false ? "hip" : "ads";
          } else {
            mode = "ads";
          }
          if (mode === "ads") adsToggledJustOn = true;
        }
      } else if (mode !== "hip") {
        if (mode === "ads") adsToggledJustOff = true;
        mode = "hip";
      }
      return {
        mode,
        changed: prevMode !== mode,
        adsToggledJustOn,
        adsToggledJustOff,
      };
    }

    const triggerQuickClick = () => {
      if (weaponId === "sniper" && typeof onSniperClick === "function") {
        const stayScoped = onSniperClick(false);
        if (stayScoped) {
          if (mode !== "ads") adsToggledJustOn = true;
          mode = "ads";
        } else {
          if (mode === "ads") adsToggledJustOff = true;
          mode = "hip";
        }
      } else if (mode === "ads") {
        mode = "hip";
        adsToggledJustOff = true;
      } else {
        mode = "ads";
        adsToggledJustOn = true;
      }
    };

    // Default PUBG 2-tier toggle/hold hybrid
    if (rmbJustPressed && !rmbHeld) {
      // Ultra-fast same-frame click+release (< 16ms): trigger ADS toggle immediately instead of dropping input
      triggerQuickClick();
      pressing = false;
      holdActivated = false;
      holdStartedFromAds = false;
    } else if (rmbJustPressed && rmbHeld) {
      pressing = true;
      pressStartedAt = nowMs;
      holdActivated = false;
      holdStartedFromAds = mode === "ads";
    } else if (pressing && rmbHeld) {
      if (!holdActivated && nowMs - pressStartedAt >= holdThresholdMs) {
        holdActivated = true;
        if (mode === "ads") adsToggledJustOff = true;
        mode = "shoulder";
      }
    } else if (pressing && !rmbHeld) {
      if (holdActivated || (holdStartedFromAds && mode === "shoulder")) {
        mode = "hip";
      } else if (!holdActivated) {
        triggerQuickClick();
      }
      pressing = false;
      holdActivated = false;
      holdStartedFromAds = false;
    } else if (!rmbHeld && mode === "shoulder") {
      mode = "hip";
    }

    return {
      mode,
      changed: prevMode !== mode,
      adsToggledJustOn,
      adsToggledJustOff,
    };
  }

  return {
    update,
    reset,
    exitAds,
    getMode: () => mode,
    isPressing: () => pressing,
    isShoulderAim: () => mode === "shoulder",
    isFppAds: () => mode === "ads",
  };
}

export function resolveTppAimDirection({
  camOrigin,
  camDir,
  eyeOrigin,
  maxRange = 140,
  minCamDist = 0.8,
  raycastWorld = null,
}) {
  const worldHit = typeof raycastWorld === "function" ? raycastWorld(camOrigin, camDir, maxRange) : null;
  const hitDist = worldHit && Number.isFinite(worldHit.dist) && worldHit.dist >= minCamDist ? worldHit.dist : maxRange;
  const aimPoint = {
    x: camOrigin.x + camDir.x * hitDist,
    y: camOrigin.y + camDir.y * hitDist,
    z: camOrigin.z + camDir.z * hitDist,
  };
  const dx = aimPoint.x - eyeOrigin.x;
  const dy = aimPoint.y - eyeOrigin.y;
  const dz = aimPoint.z - eyeOrigin.z;
  const len = Math.hypot(dx, dy, dz) || 1;
  return {
    dir: { x: dx / len, y: dy / len, z: dz / len },
    aimPoint,
    camHitDist: hitDist,
  };
}

export function createTppCameraController({ THREE, config = TPP_CONFIG } = {}) {
  const Vec = THREE.Vector3;
  const Euler = THREE.Euler;
  const lerp = THREE.MathUtils ? THREE.MathUtils.lerp : (a, b, t) => a + (b - a) * t;
  const damp = THREE.MathUtils && THREE.MathUtils.damp
    ? THREE.MathUtils.damp
    : (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));

  let viewMode = "FPP"; // "FPP" | "TPP"
  let shoulderSide = 1; // 1 = right, -1 = left
  let blendT = 0; // 0 = FPP, 1 = TPP
  let currentDist = config.armLength;
  let shoulderOffsetCur = config.shoulderOffset;
  let targetFovCur = config.tppFov;
  let freeLookActive = false;
  let freeYaw = 0;
  let freePitch = 0;

  const _dir = new Vec();
  const _right = new Vec();
  const _pivot = new Vec();
  const _ideal = new Vec();
  const _rayDir = new Vec();
  const _lookTarget = new Vec();
  const _euler = new Euler(0, 0, 0, "YXZ");

  function toggleViewMode() {
    viewMode = viewMode === "FPP" ? "TPP" : "FPP";
    if (viewMode === "FPP") freeLookActive = false;
    return viewMode;
  }

  function setViewMode(mode) {
    viewMode = mode === "TPP" ? "TPP" : "FPP";
    if (viewMode === "FPP") freeLookActive = false;
    return viewMode;
  }

  function toggleShoulder() {
    shoulderSide = shoulderSide === 1 ? -1 : 1;
    return shoulderSide;
  }

  function setFreeLook(active, baseYaw = 0, basePitch = 0) {
    const next = Boolean(active) && viewMode === "TPP";
    if (next && !freeLookActive) {
      freeYaw = baseYaw;
      freePitch = basePitch;
    }
    freeLookActive = next;
    return freeLookActive;
  }

  function addFreeLookDelta(dyaw, dpitch) {
    if (!freeLookActive) return;
    freeYaw += dyaw;
    freePitch = Math.max(config.pitchMin, Math.min(config.pitchMax, freePitch + dpitch));
  }

  function update(dt, {
    P,
    yaw,
    pitch,
    eyeHeight = 1.6,
    isAds = false,
    isShoulderAim = false,
    isTppAds = false,
    isScoped = false,
    crouched = false,
    prone = false,
    activeCollision = null,
    cam = null,
    groundY = 0,
  } = {}) {
    const safeDt = Math.min(Math.max(0, dt || 0), 0.05);
    const shoulderActive = Boolean(isShoulderAim || (isAds && !isTppAds && !isScoped));
    const wantTpp = viewMode === "TPP" && !isScoped && !isTppAds;
    blendT = damp(blendT, wantTpp ? 1 : 0, wantTpp ? 14 : 18, safeDt);

    const effYaw = freeLookActive ? freeYaw : yaw;
    const effPitch = Math.max(config.pitchMin, Math.min(config.pitchMax, freeLookActive ? freePitch : pitch));

    const stanceShoulder = shoulderActive
      ? config.shoulderAimOffset
      : prone
        ? config.proneShoulderOffset
        : crouched
          ? config.crouchShoulderOffset
          : config.shoulderOffset;
    const targetShoulder = shoulderSide * stanceShoulder * blendT;
    shoulderOffsetCur = damp(shoulderOffsetCur, targetShoulder, 12, safeDt);

    const targetArm = shoulderActive
      ? Math.min(
          prone ? config.proneArmLength : crouched ? config.crouchArmLength : config.shoulderAimArmLength,
          config.shoulderAimArmLength + (prone ? 0.05 : 0),
        )
      : prone
        ? config.proneArmLength
        : crouched
          ? config.crouchArmLength
          : config.armLength;

    const goalFov = shoulderActive ? config.shoulderAimFov : config.tppFov;
    targetFovCur = damp(targetFovCur, goalFov, 13, safeDt);

    const effPivotY = prone
      ? Math.max(0.52, eyeHeight + 0.12)
      : crouched
        ? eyeHeight
        : shoulderActive
          ? eyeHeight - 0.06
          : eyeHeight - 0.1;

    _euler.set(effPitch, effYaw, 0, "YXZ");
    _dir.set(0, 0, -1).applyEuler(_euler).normalize();
    _right.set(Math.cos(effYaw), 0, -Math.sin(effYaw)).normalize();

    _pivot.set(P.x, P.y + effPivotY, P.z).addScaledVector(_right, shoulderOffsetCur);
    _ideal.copy(_pivot).addScaledVector(_dir, -targetArm * blendT);

    let safeDist = targetArm * blendT;
    if (blendT > 0.02 && activeCollision && typeof activeCollision.raycastShot === "function") {
      _rayDir.copy(_ideal).sub(_pivot);
      const rayLen = _rayDir.length();
      if (rayLen > 1e-4) {
        _rayDir.multiplyScalar(1 / rayLen);
        const hit = activeCollision.raycastShot(_pivot.x, _pivot.y, _pivot.z, _rayDir.x, _rayDir.y, _rayDir.z, rayLen);
        if (hit && Number.isFinite(hit.dist)) {
          safeDist = Math.max(config.armMin * blendT, hit.dist - config.collisionPadding);
        }
      }
    }

    const obstructed = safeDist < targetArm * blendT - 0.05;
    currentDist = damp(currentDist, safeDist, obstructed ? config.dampIn : wantTpp ? config.dampOut : 20, safeDt);

    if (cam) {
      cam.position.copy(_pivot).addScaledVector(_dir, -currentDist);
      if (cam.position.y < groundY + 0.25) cam.position.y = groundY + 0.25;
      _lookTarget.copy(_pivot).addScaledVector(_dir, 50);
      cam.lookAt(_lookTarget);
    }

    return {
      viewMode,
      blendT,
      shoulderSide,
      currentDist,
      targetFov: targetFovCur,
      shoulderAimActive: shoulderActive && blendT > 0.08,
      freeLookActive,
      isTppVisible: blendT > 0.08,
      isBodyHidden: blendT > 0.08 && currentDist < config.hideBodyDist,
    };
  }

  return {
    toggleViewMode,
    setViewMode,
    toggleShoulder,
    setFreeLook,
    addFreeLookDelta,
    update,
    isTppActive: () => viewMode === "TPP" && blendT > 0.08,
    getState: () => ({
      viewMode,
      blendT,
      shoulderSide,
      currentDist,
      targetFov: targetFovCur,
      freeLookActive,
    }),
  };
}
