/**
 * Pure Three.js-free camera & podium placement math for the 3D Waiting Room character showcase.
 */

export const ROOM_PREVIEW_STAGE_PRESETS = Object.freeze({
  military: Object.freeze({
    mapId: "military",
    camPos: Object.freeze({ x: 0.4, y: 1.38, z: -31.8 }),
    lookAt: Object.freeze({ x: 0.65, y: 1.05, z: -20.0 }),
    forwardDist: 3.45,
    leftShift: -1.62,
    fovDeg: 52,
    heroYawBias: 0.16,
  }),
  harbor: Object.freeze({
    mapId: "harbor",
    camPos: Object.freeze({ x: 0.2, y: 1.36, z: 3.9 }),
    lookAt: Object.freeze({ x: 0.2, y: 1.05, z: -8.0 }),
    forwardDist: 3.42,
    leftShift: -1.6,
    fovDeg: 52,
    heroYawBias: 0.16,
  }),
});

export function computeRoomPreviewPlacement({ mapId = "military", fovDeg } = {}) {
  const safeMap = mapId === "harbor" ? "harbor" : "military";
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

  const toCamX = preset.camPos.x - podiumX;
  const toCamZ = preset.camPos.z - podiumZ;
  // Soldier local forward is -Z when rotation.y === 0 -> orient toward camera + bias toward center panel
  const baseYaw = Math.atan2(-toCamX, -toCamZ);

  return {
    mapId: safeMap,
    fovDeg: safeFov,
    camPos: { ...preset.camPos },
    lookAt: { ...preset.lookAt },
    podiumPos: { x: podiumX, y: 0, z: podiumZ },
    facingYaw: baseYaw + preset.heroYawBias,
    podiumScreenLeftBias: preset.leftShift,
  };
}
