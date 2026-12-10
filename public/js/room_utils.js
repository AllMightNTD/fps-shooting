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
  subway: {
    id: "subway",
    name: "GA TÀU ĐIỆN BỎ HOANG",
    thumb: "/assets/map_subway_thumb.webp",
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

export function pickShareableOrigin(currentOrigin = "", lanUrls = []) {
  const safeCur = String(currentOrigin || "").replace(/\/+$/, "");
  const isLoopback = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(safeCur);
  if (isLoopback && Array.isArray(lanUrls)) {
    for (const rawUrl of lanUrls) {
      try {
        const u = new URL(String(rawUrl));
        if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost") {
          return u.origin;
        }
      } catch {
        // Skip invalid URL
      }
    }
  }
  return safeCur || "http://localhost:3001";
}

export function buildRoomInviteUrl({
  baseOrigin = "",
  pathname = "/FPS.html",
  roomCode = "",
  inviteToken = "",
} = {}) {
  const cleanOrigin = String(baseOrigin || "").replace(/\/+$/, "");
  const cleanPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const cleanCode = String(roomCode || "").trim().toUpperCase();
  const cleanTok = String(inviteToken || "").trim();
  const params = new URLSearchParams();
  if (cleanCode) params.set("room", cleanCode);
  if (cleanTok) params.set("invite", cleanTok);
  const qs = params.toString();
  return `${cleanOrigin}${cleanPath}${qs ? `?${qs}` : ""}`;
}

export function parseRoomInviteInput(rawInput) {
  const text = String(rawInput || "").trim();
  if (!text) return null;

  if (text.includes("?") || text.includes("://") || text.includes("room=")) {
    try {
      const urlStr = text.includes("://")
        ? text
        : text.startsWith("?")
          ? `http://local.host/FPS.html${text}`
          : `http://local.host/${text.replace(/^\/+/, "")}`;
      const u = new URL(urlStr);
      const roomRaw = (u.searchParams.get("room") || "").trim().toUpperCase();
      const invRaw = (u.searchParams.get("invite") || "").trim() || null;
      if (/^[A-Z0-9]{4,10}$/.test(roomRaw)) {
        return { roomCode: roomRaw, inviteToken: invRaw };
      }
    } catch {
      // Fall through to bare code check
    }
  }

  const bare = text.toUpperCase();
  if (/^[A-Z0-9]{4,10}$/.test(bare)) {
    return { roomCode: bare, inviteToken: null };
  }
  return null;
}

export function resolveClientInviteExpiresAt(room, clientNowMs = Date.now()) {
  if (!room || typeof room !== "object") return 0;
  if (room.inviteRemainingMs !== undefined && room.inviteRemainingMs !== null) {
    const remMs = Number(room.inviteRemainingMs);
    if (Number.isFinite(remMs)) {
      return clientNowMs + Math.max(0, remMs);
    }
  }
  if (room.inviteExpiresAt !== undefined && room.inviteExpiresAt !== null) {
    const exp = Number(room.inviteExpiresAt);
    if (Number.isFinite(exp)) return exp;
  }
  if (room.code || room.id) {
    const ttlMs = Number(room.inviteTtlMs) > 0 ? Number(room.inviteTtlMs) : 30 * 60 * 1000;
    return clientNowMs + ttlMs;
  }
  return 0;
}

export function formatInviteRemaining(expiresAtMs, nowMs = Date.now()) {
  const exp = Number(expiresAtMs);
  if (!Number.isFinite(exp)) {
    return { expired: true, remainingMs: 0, label: "Hết hạn", urgent: true };
  }
  const rem = Math.max(0, exp - nowMs);
  if (rem <= 0) {
    return { expired: true, remainingMs: 0, label: "Hết hạn", urgent: true };
  }
  const totalSec = Math.ceil(rem / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const label = `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  return {
    expired: false,
    remainingMs: rem,
    label,
    urgent: rem <= 120_000,
  };
}
