/**
 * Shared client Character Catalog & safe localStorage persistence.
 * Zero Three.js/DOM imports so Node ESM tests, LAN UI, Bot AI, and IFF shader share one truth.
 */

export const CHARACTER_IDS = Object.freeze(["swat", "female"]);
export const CHARACTER_STORAGE_KEY = "fpsCharacter";

export const CHARACTER_META = Object.freeze({
  swat: Object.freeze({
    id: "swat",
    code: 0,
    callsign: "VANGUARD",
    label: "SWAT Nam",
    shortTag: "SWAT",
    clothRecolor: true,
    glbReady: true,
    glbPath: "/model/dist/soldier.glb?v=20261130",
    avatarPath: "/assets/avatar_swat.webp?v=20261130",
  }),
  female: Object.freeze({
    id: "female",
    code: 1,
    callsign: "VALKYRIE",
    label: "Nữ Đặc Nhiệm",
    shortTag: "NỮ",
    clothRecolor: false,
    glbReady: true,
    glbPath: "/model/dist/soldier_female.glb?v=20261130",
    avatarPath: "/assets/avatar_female.webp?v=20261130",
  }),
});

export function normalizeCharacterId(raw) {
  return typeof raw === "string" && Object.prototype.hasOwnProperty.call(CHARACTER_META, raw)
    ? raw
    : "swat";
}

export function getCharacterMeta(raw) {
  return CHARACTER_META[normalizeCharacterId(raw)];
}

export function loadPersistedCharacterId() {
  try {
    if (typeof localStorage !== "undefined" && localStorage) {
      return normalizeCharacterId(localStorage.getItem(CHARACTER_STORAGE_KEY));
    }
  } catch {
    // Private browsing or disabled storage
  }
  return "swat";
}

export function persistCharacterId(raw) {
  const safe = normalizeCharacterId(raw);
  try {
    if (typeof localStorage !== "undefined" && localStorage) {
      localStorage.setItem(CHARACTER_STORAGE_KEY, safe);
    }
  } catch {
    // Ignore storage quota / security errors
  }
  return safe;
}
