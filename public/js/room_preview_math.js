/**
 * Pure Three.js-free camera & podium placement math for the 3D Waiting Room character showcase.
 */

export const ROOM_PREVIEW_STAGE_PRESETS = Object.freeze({
  military: Object.freeze({
    mapId: "military",
    camPos: Object.freeze({ x: 0.4, y: 1.24, z: -31.8 }),
    lookAt: Object.freeze({ x: 0.65, y: 0.66, z: -20.0 }),
    forwardDist: 4.18,
    leftShift: -1.52,
    fovDeg: 38,
    heroYawBias: 0.16,
  }),
  harbor: Object.freeze({
    mapId: "harbor",
    camPos: Object.freeze({ x: 0.2, y: 1.24, z: 3.9 }),
    lookAt: Object.freeze({ x: 0.2, y: 0.66, z: -8.0 }),
    forwardDist: 4.16,
    leftShift: -1.50,
    fovDeg: 38,
    heroYawBias: 0.16,
  }),
  biolab: Object.freeze({
    mapId: "biolab",
    camPos: Object.freeze({ x: 0.45, y: 1.24, z: 14.2 }),
    lookAt: Object.freeze({ x: -0.35, y: 1.85, z: -2.0 }),
    forwardDist: 3.95,
    leftShift: -1.35,
    fovDeg: 38,
    heroYawBias: 0.16,
    podiumY: 0,
  }),
  desert: Object.freeze({
    mapId: "desert",
    // Positioned cleanly on sunlit South Ring Road (y = 4.2m) overlooking Central Pit, Catwalks & Watchtowers!
    camPos: Object.freeze({ x: -12.5, y: 5.44, z: 18.8 }),
    lookAt: Object.freeze({ x: 2.0, y: 4.85, z: -2.0 }),
    forwardDist: 4.10,
    leftShift: -1.42,
    fovDeg: 38,
    heroYawBias: 0.16,
    podiumY: 4.2,
  }),
});

export function computeRoomPreviewPlacement({ mapId = "military", fovDeg } = {}) {
  const safeMap =
    mapId === "harbor"
      ? "harbor"
      : mapId === "biolab"
        ? "biolab"
        : mapId === "desert"
          ? "desert"
          : "military";
  const preset = ROOM_PREVIEW_STAGE_PRESETS[safeMap];
  const safeFov = Number.isFinite(fovDeg) && fovDeg >= 30 && fovDeg <= 90 ? fovDeg : preset.fovDeg;

  const fx = preset.lookAt.x - preset.camPos.x;
  const fz = preset.lookAt.z - preset.camPos.z;
  const fLen = Math.hypot(fx, fz) || 1;
  const fwdX = fx / fLen;
  const fwdZ = fz / fLen;

  // Horizontal camera-right basis vector: cross(fwd, +Y) = (-fwdZ, 0, fwdX)
  const rightX = -fwdZ;
  const rightZ = fwdX;

  const podiumX = preset.camPos.x + fwdX * preset.forwardDist + rightX * preset.leftShift;
  const podiumZ = preset.camPos.z + fwdZ * preset.forwardDist + rightZ * preset.leftShift;
  const podiumY = Number.isFinite(preset.podiumY) ? preset.podiumY : 0;

  const toCamX = preset.camPos.x - podiumX;
  const toCamZ = preset.camPos.z - podiumZ;
  // Soldier local forward is -Z when rotation.y === 0 -> orient toward camera + bias toward center panel
  const baseYaw = Math.atan2(-toCamX, -toCamZ);

  return {
    mapId: safeMap,
    fovDeg: safeFov,
    camPos: { ...preset.camPos },
    lookAt: { ...preset.lookAt },
    podiumPos: { x: podiumX, y: podiumY, z: podiumZ },
    facingYaw: baseYaw + preset.heroYawBias,
    podiumScreenLeftBias: preset.leftShift,
  };
}
