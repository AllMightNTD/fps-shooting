import { CHARACTER_META, normalizeCharacterId } from "./character_catalog.js";

export const ROOM_MAP_ASSETS = Object.freeze({
  military: {
    id: "military",
    name: "KHU QUÂN SỰ",
    thumb: "/assets/map_military_thumb.webp",
  },
  harbor: {
    id: "harbor",
    name: "BẾN CẢNG MƯA",
    thumb: "/assets/map_harbor_thumb.webp",
  },
  biolab: {
    id: "biolab",
    name: "PHÒNG THÍ NGHIỆM",
    thumb: "/assets/map_biolab_thumb.webp",
  },
  desert: {
    id: "desert",
    name: "KHU SA MẠC",
    thumb: "/assets/map_desert_thumb.webp",
  },
});

const ROOM_SIZE_PRESETS = Object.freeze({
  TDM: Object.freeze([
    Object.freeze({ maxPlayers: 6, label: "3v3" }),
    Object.freeze({ maxPlayers: 10, label: "5v5" }),
    Object.freeze({ maxPlayers: 16, label: "8v8" }),
    Object.freeze({ maxPlayers: 20, label: "10v10" }),
  ]),
  FFA: Object.freeze([
    Object.freeze({ maxPlayers: 6, label: "6" }),
    Object.freeze({ maxPlayers: 10, label: "10" }),
    Object.freeze({ maxPlayers: 16, label: "16" }),
    Object.freeze({ maxPlayers: 20, label: "20" }),
  ]),
});

/** Return selectable quick size pills for a waiting room mode. */
export function getRoomSizeOptions(mode = "TDM") {
  const m = mode === "FFA" ? "FFA" : "TDM";
  return ROOM_SIZE_PRESETS[m];
}

/** Return uppercase tactical codename for a sanitized characterId. */
export function formatCharacterTag(rawCharacterId) {
  const cid = normalizeCharacterId(rawCharacterId);
  return (CHARACTER_META[cid] && CHARACTER_META[cid].callsign) || "VANGUARD";
}

function buildColumnSlots(players, totalSlots) {
  const slots = [];
  for (let i = 0; i < totalSlots; i++) {
    const p = players[i];
    if (p) {
      const charId = normalizeCharacterId(p.characterId);
      slots.push({
        empty: false,
        slotIndex: i,
        player: p,
        characterId: charId,
        characterMeta: CHARACTER_META[charId] || CHARACTER_META.swat,
      });
    } else {
      slots.push({
        empty: true,
        slotIndex: i,
        player: null,
        characterId: null,
        characterMeta: null,
      });
    }
  }
  return slots;
}

/**
 * Compute padded waiting-room roster slots (+ TRONG) for TDM or FFA.
 * Sanitizes malformed arrays/numbers so UI rendering stays safe offline or on partial room state.
 */
export function buildRoomRosterSlots({ players = [], maxPlayers = 10, isTdm = true } = {}) {
  const safePlayers = Array.isArray(players) ? players.filter(Boolean) : [];
  const rawMax = Number(maxPlayers);
  const clampedMax = Number.isFinite(rawMax) ? Math.max(2, Math.min(24, Math.floor(rawMax))) : 10;

  if (isTdm) {
    const perTeamCap = Math.max(1, Math.ceil(clampedMax / 2));
    const teamAPlayers = safePlayers.filter((p) => p.team === "A");
    const teamBPlayers = safePlayers.filter((p) => p.team !== "A");
    const countA = Math.max(teamAPlayers.length, perTeamCap);
    const countB = Math.max(teamBPlayers.length, perTeamCap);
    return {
      isTdm: true,
      maxPlayers: clampedMax,
      perTeamCap,
      teamACount: teamAPlayers.length,
      teamBCount: teamBPlayers.length,
      teamASlots: buildColumnSlots(teamAPlayers, countA),
      teamBSlots: buildColumnSlots(teamBPlayers, countB),
      ffaSlots: [],
    };
  }
  const ffaCount = Math.max(safePlayers.length, clampedMax);
  return {
    isTdm: false,
    maxPlayers: clampedMax,
    perTeamCap: clampedMax,
    teamACount: 0,
    teamBCount: 0,
    teamASlots: [],
    teamBSlots: [],
    ffaSlots: buildColumnSlots(safePlayers, ffaCount),
  };
}

/** Build a single Waiting Room roster row DOM element safely without innerHTML. */
export function createRosterRowElement({
  slot,
  isHostViewer = false,
  isTdm = true,
  hostId = "",
  myId = "",
  roomState = "WAITING",
  onKick = null,
} = {}) {
  const makeNode = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  if (!slot || slot.empty) {
    const emptyRow = makeNode("div", "rosterRow isEmpty");
    emptyRow.append(makeNode("span", "rosterEmptyLabel", "+ TRỐNG"));
    return emptyRow;
  }

  const p = slot.player;
  const row = makeNode("div", "rosterRow");
  if (p.id === myId) row.classList.add("isMe");

  const left = makeNode("div", "rosterNameCol");
  const hostBadge = p.id === hostId ? "★ " : "";
  const meTag = p.id === myId ? " (Bạn)" : "";
  const discTag = p.connected ? "" : " [Mất kết nối]";
  const nameEl = makeNode("span", "rosterPlayerName", `${hostBadge}${p.name}${meTag}${discTag}`);
  if (!p.connected) nameEl.style.opacity = "0.55";

  const cid = normalizeCharacterId(slot.characterId);
  const charMeta = CHARACTER_META[cid] || CHARACTER_META.swat;
  const charTag = makeNode("span", `rosterCharTag char-${cid}`, formatCharacterTag(cid));
  left.append(nameEl, charTag);

  const right = makeNode("div", "rosterActions");
  if (charMeta && typeof charMeta.avatarPath === "string" && charMeta.avatarPath.startsWith("/assets/")) {
    const avatar = document.createElement("img");
    avatar.className = `rosterCharAvatar char-${cid}`;
    avatar.src = charMeta.avatarPath;
    avatar.alt = charMeta.callsign || formatCharacterTag(cid);
    avatar.width = 22;
    avatar.height = 22;
    avatar.loading = "lazy";
    avatar.decoding = "async";
    right.append(avatar);
  }
  if (p.id === hostId) {
    right.append(makeNode("span", "badgeHost", "Chủ phòng"));
  } else {
    const rBadge = makeNode("span", p.ready ? "badgeReady" : "badgeWait", p.ready ? "✓ Sẵn sàng" : "Chờ");
    right.append(rBadge);
  }

  if (isHostViewer && p.id !== myId && roomState === "WAITING" && typeof onKick === "function") {
    const kickBtn = makeNode("button", "btnKick", "Kick");
    kickBtn.type = "button";
    kickBtn.onclick = () => onKick(p.id);
    right.append(kickBtn);
  }

  if (isTdm && p.team === "A") row.classList.add("teamA");
  if (isTdm && p.team === "B") row.classList.add("teamB");

  row.append(left, right);
  return row;
}
