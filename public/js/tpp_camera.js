/**
 * Third-Person Perspective (TPP) PUBG-style Spring-Arm Camera Controller.
 * Supports smooth FPP <-> TPP transition (KeyV), shoulder swap (KeyB),
 * Free Look (AltLeft), ADS pull-in, and asymmetric collision damping.
 */

export const TPP_CONFIG = Object.freeze({
  armLength: 2.9,
  armMin: 0.35,
  adsArmLength: 1.35,
  shoulderOffset: 0.52,
  pivotHeight: 1.6,
  pitchMin: -1.05,
  pitchMax: 1.05,
  dampOut: 8,
  dampIn: 25,
  collisionPadding: 0.22,
});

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
    eyeHeight = config.pivotHeight,
    isAds = false,
    isScoped = false,
    activeCollision = null,
    cam = null,
    groundY = 0,
  } = {}) {
    const safeDt = Math.min(Math.max(0, dt || 0), 0.05);
    const wantTpp = viewMode === "TPP" && !isScoped;
    blendT = damp(blendT, wantTpp ? 1 : 0, 14, safeDt);

    const effYaw = freeLookActive ? freeYaw : yaw;
    const effPitch = Math.max(config.pitchMin, Math.min(config.pitchMax, freeLookActive ? freePitch : pitch));

    const targetShoulder = shoulderSide * config.shoulderOffset * blendT;
    shoulderOffsetCur = damp(shoulderOffsetCur, targetShoulder, 12, safeDt);

    const targetArm = isAds ? config.adsArmLength : config.armLength;
    _euler.set(effPitch, effYaw, 0, "YXZ");
    _dir.set(0, 0, -1).applyEuler(_euler).normalize();
    _right.set(Math.cos(effYaw), 0, -Math.sin(effYaw)).normalize();

    _pivot.set(P.x, P.y + eyeHeight, P.z).addScaledVector(_right, shoulderOffsetCur);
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
    currentDist = damp(currentDist, safeDist, obstructed ? config.dampIn : config.dampOut, safeDt);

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
      freeLookActive,
      isTppVisible: blendT > 0.08,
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
      freeLookActive,
    }),
  };
}

