import "/js/three_vendor.js";
import { ERR, MSG, ROOM_STATE, sanitizeText } from "/js/protocol.js";
import { parseRoomInviteInput } from "/js/room_utils.js";
import {
  loadPersistedCharacterId,
  normalizeCharacterId,
  persistCharacterId,
} from "/js/character_catalog.js";
import { createNetClient } from "/js/net.js";
import { createLobbyController } from "/js/lobby.js";
import { createRoomController } from "/js/room.js";
import { createSettingsStore, mountSettingsUI } from "/js/settings.js";
import { InputController } from "/js/input.js";
import { createGameEngine } from "/js/game.js";
import { createDefeatScreenController } from "/js/defeat_screen.js";
import { createLobbyMusicController } from "/js/lobby_music.js";

const nickInput = document.getElementById("nickInput");
try {
  const saved = localStorage.getItem("fpsNick");
  nickInput.value = saved
    ? sanitizeText(saved, "ChienBinh", 16)
    : "Linh_" + ((100 + Math.random() * 899) | 0);
} catch {
  nickInput.value = "Linh_" + ((100 + Math.random() * 899) | 0);
}
function getNick() {
  const v = sanitizeText(nickInput.value, "ChienBinh", 16);
  nickInput.value = v;
  try {
    localStorage.setItem("fpsNick", v);
  } catch {}
  return v;
}

let selectedCharacterId = loadPersistedCharacterId();
function getCharacterId() {
  return selectedCharacterId;
}

const screenLobby = document.getElementById("screenLobby");
const screenRoom = document.getElementById("screenRoom");
const screenEnding = document.getElementById("screenEnding");
const statusBadge = document.getElementById("netStatusBadge");
const loadingOverlay = document.getElementById("loadingOverlay");
const loadingTitle = document.getElementById("loadingTitle");
const loadingStatus = document.getElementById("loadingStatus");
const loadingPercent = document.getElementById("loadingPercent");
const loadingBarFill = document.getElementById("loadingBarFill");
const loadingDetail = document.getElementById("loadingDetail");

function updateLoadingOverlay(st) {
  if (!loadingOverlay || !st) return;
  if (st.done || st.visible === false) {
    loadingOverlay.style.display = "none";
    lobbyMusic.setLoadingVisible(false);
    return;
  }
  loadingOverlay.style.display = "grid";
  lobbyMusic.setLoadingVisible(true);
  if (typeof st.title === "string" && st.title)
    loadingTitle.textContent = st.title;
  if (typeof st.label === "string" && st.label)
    loadingStatus.textContent = st.label;
  if (typeof st.detail === "string")
    loadingDetail.textContent = st.detail;
  const pct = Math.max(0, Math.min(100, Number(st.percent) || 0));
  loadingPercent.textContent = `${Math.round(pct)}%`;
  loadingBarFill.style.width = `${pct.toFixed(1)}%`;
}

function syncRoom3dPreview(overrideCharId = null) {
  if (!game || typeof game.setRoomPreviewState !== "function") return;
  if (screenRoom.style.display !== "grid") {
    game.setRoomPreviewState({ active: false });
    return;
  }
  const curRoom = roomCtrl.getRoom();
  const mapId = (curRoom && curRoom.map) || "military";
  if (
    (typeof game.areSharedModelsReady === "function" && !game.areSharedModelsReady()) ||
    (typeof game.isMapActiveAndReady === "function" && !game.isMapActiveAndReady(mapId))
  ) {
    return;
  }
  const me =
    curRoom && Array.isArray(curRoom.players)
      ? curRoom.players.find((p) => p.id === net.playerId)
      : null;
  const charId = normalizeCharacterId(
    overrideCharId || (me && me.characterId) || selectedCharacterId,
  );
  game.setRoomPreviewState({
    active: true,
    characterId: charId,
    mapId,
  });
}

function showScreen(name) {
  screenLobby.style.display = name === "lobby" ? "grid" : "none";
  screenRoom.style.display = name === "room" ? "grid" : "none";
  screenEnding.style.display = name === "ending" ? "grid" : "none";
  lobbyMusic.setScreen(name);
  if (name !== "none") lobbyMusic.setInMatch(false);
  syncRoom3dPreview();
}

function showErrorBanner(msgText) {
  if (
    screenRoom.style.display !== "grid" &&
    screenLobby.style.display !== "grid" &&
    game &&
    typeof game.showInMatchNotice === "function"
  ) {
    game.showInMatchNotice(msgText, "#ff6b4a");
    return;
  }
  const activeErr =
    screenRoom.style.display === "grid"
      ? document.getElementById("roomError")
      : document.getElementById("lobbyError");
  activeErr.textContent = msgText;
  activeErr.style.display = "block";
  setTimeout(() => (activeErr.style.display = "none"), 4000);
}

const net = createNetClient(getNick, getCharacterId);
net.onStatus((st, detail) => {
  statusBadge.textContent = detail;
  statusBadge.className =
    "statusPill" +
    (st === "connected" ? "" : st === "offline" ? " err" : " warn");
});

const settings = createSettingsStore();
const lobbyMusic = createLobbyMusicController({
  initialEnabled: settings.get().lobbyMusicEnabled,
  initialVolume: settings.get().lobbyMusicVolume,
});
const btnLobbyMusicToggle = document.getElementById(
  "btnLobbyMusicToggle",
);
const btnRoomMusicToggle = document.getElementById(
  "btnRoomMusicToggle",
);
function syncLobbyMusicBtn() {
  const on = Boolean(settings.get().lobbyMusicEnabled);
  const label = on ? "♪ Nhạc: Bật" : "♪ Nhạc: Tắt";
  if (btnLobbyMusicToggle) btnLobbyMusicToggle.textContent = label;
  if (btnRoomMusicToggle) btnRoomMusicToggle.textContent = label;
}
syncLobbyMusicBtn();
const toggleLobbyMusic = () => {
  settings.update({
    lobbyMusicEnabled: !settings.get().lobbyMusicEnabled,
  });
};
if (btnLobbyMusicToggle) btnLobbyMusicToggle.onclick = toggleLobbyMusic;
if (btnRoomMusicToggle) btnRoomMusicToggle.onclick = toggleLobbyMusic;
settings.onChange((st) => {
  lobbyMusic.applySettings({
    lobbyMusicEnabled: st.lobbyMusicEnabled,
    lobbyMusicVolume: st.lobbyMusicVolume,
  });
  syncLobbyMusicBtn();
});
let game = null;
const input = new InputController({
  settings,
  onLockChange: (isLocked) => {
    if (game && typeof game.onPointerLockChanged === "function") {
      game.onPointerLockChanged(isLocked);
    }
  },
  onPauseMenu: () => {
    if (game && typeof game.onPointerUnlocked === "function") {
      game.onPointerUnlocked();
    }
  },
  onLockError: () => {
    if (game && typeof game.onPointerLockFailed === "function") {
      game.onPointerLockFailed();
    }
  },
});
const settingsUI = mountSettingsUI(settings, input);

document.getElementById("btnOpenSettingsLobby").onclick = () =>
  settingsUI.open();
const btnOpenSettingsRoom = document.getElementById("btnOpenSettingsRoom");
if (btnOpenSettingsRoom) {
  btnOpenSettingsRoom.onclick = () => settingsUI.open();
}
document.getElementById("btnOpenSettingsPause").onclick = () =>
  settingsUI.open();

window.addEventListener("beforeunload", (e) => {
  if (
    game &&
    game.getState().engineMode === "lan" &&
    game.getState().activeState === "play"
  ) {
    e.preventDefault();
    e.returnValue = "";
  }
});

function launchBotSession(botCfg) {
  defeatScreen.hideImmediate();
  lobbyMusic.setInMatch(true);
  const safeMap = botCfg && botCfg.mapId ? botCfg.mapId : "military";
  const resolvedBotCfg = {
    ...(botCfg || {}),
    characterId:
      botCfg && botCfg.characterId ? botCfg.characterId : getCharacterId(),
  };
  if (game && typeof game.setLocalCharacter === "function") {
    game.setLocalCharacter(resolvedBotCfg.characterId);
  }
  const modelsReady = game.areSharedModelsReady ? game.areSharedModelsReady() : true;
  const mapReady = game.isMapReady ? game.isMapReady(safeMap) : game.isMapCached(safeMap);
  if (modelsReady && mapReady) {
    showScreen("none");
    game.startBotMatch(resolvedBotCfg);
    return;
  }
  const prep = game.ensureAssetsReady
    ? game.ensureAssetsReady(safeMap, { showOverlay: true })
    : game.prepareMap(safeMap, { showOverlay: true });
  prep
    .then(() => {
      showScreen("none");
      game.startBotMatch(resolvedBotCfg);
    })
    .catch((err) => {
      console.error("Failed to prepare bot map:", err);
      showErrorBanner("Không thể tải bản đồ đã chọn, vui lòng thử lại.");
    });
}

let lobby = null;
let roomCtrl = null;
function selectCharacter(nextId, { syncServer = true } = {}) {
  const safe = persistCharacterId(nextId);
  selectedCharacterId = safe;
  if (game && typeof game.setLocalCharacter === "function") {
    game.setLocalCharacter(safe);
  }
  if (lobby && lobby.syncCharacterUI) lobby.syncCharacterUI(safe);
  if (roomCtrl && roomCtrl.setSelectedCharacter) {
    roomCtrl.setSelectedCharacter(safe);
  }
  const activeRoom = roomCtrl ? roomCtrl.getRoom() : null;
  if (
    syncServer &&
    net.connected &&
    activeRoom &&
    activeRoom.state === ROOM_STATE.WAITING
  ) {
    net.send(MSG.ROOM_CHARACTER, { characterId: safe });
  }
  syncRoom3dPreview(safe);
  return safe;
}

lobby = createLobbyController({
  net,
  getNickFn: getNick,
  getCharacterIdFn: getCharacterId,
  onSelectCharacter: (cid) => selectCharacter(cid, { syncServer: false }),
  onViewChange: (viewName) => {
    if (game && game.getState && game.getState().setLobbyViewState) {
      game.getState().setLobbyViewState(viewName);
    }
  },
  isMapCachedFn: (mapId) =>
    game && game.isMapCached
      ? game.isMapCached(mapId)
      : mapId === "military",
  isMapReadyFn: (mapId) =>
    game && game.isMapReady
      ? game.isMapReady(mapId)
      : game && game.isMapCached
        ? game.isMapCached(mapId)
        : mapId === "military",
  onSelectSoloMap: (mapId) => {
    if (!game) return Promise.resolve();
    return game.prepareMap(mapId, { showOverlay: false });
  },
  onEnterBots: launchBotSession,
  onEnterSolo: (mapId) => {
    defeatScreen.hideImmediate();
    lobbyMusic.setInMatch(true);
    const modelsReady = game.areSharedModelsReady ? game.areSharedModelsReady() : true;
    const mapReady = game.isMapReady ? game.isMapReady(mapId) : game.isMapCached(mapId);
    if (modelsReady && mapReady) {
      showScreen("none");
      game.startSolo(mapId);
      return;
    }
    const prep = game.ensureAssetsReady
      ? game.ensureAssetsReady(mapId, { showOverlay: true })
      : game.prepareMap(mapId, { showOverlay: true });
    prep
      .then(() => {
        showScreen("none");
        game.startSolo(mapId);
      })
      .catch((err) => {
        console.error("Failed to prepare solo map:", err);
        showErrorBanner(
          "Không thể tải bản đồ đã chọn, vui lòng thử lại.",
        );
      });
  },
  onError: showErrorBanner,
});

roomCtrl = createRoomController({
  net,
  onNotice: showErrorBanner,
  getCharacterIdFn: getCharacterId,
  getShareableBaseOrigin: () => (lobby && lobby.getShareableBaseOrigin ? lobby.getShareableBaseOrigin() : location.origin),
  onSelectCharacter: (cid) => selectCharacter(cid, { syncServer: true }),
  onRotatePreview: (deltaRad) => {
    if (game && typeof game.rotateRoomPreview === "function") {
      game.rotateRoomPreview(deltaRad);
    }
  },
});

const defeatScreen = createDefeatScreenController({
  durationMs: 5000,
  onReturnToLobby: () => {
    if (game) game.stopEngine();
    showScreen("lobby");
  },
});

game = createGameEngine({
  net,
  settings,
  input,
  onLoadingUpdate: updateLoadingOverlay,
  onBackgroundMapCached: () => {
    if (lobby && lobby.refreshMapStatus) lobby.refreshMapStatus();
  },
  onQualityStatusChange: ({ pending, resolved }) => {
    settingsUI.setQualityApplying(pending, resolved);
  },
  onSoloDefeated: () => {
    defeatScreen.trigger();
  },
  onBotMatchEnd: (res, lastCfg) => {
    game.stopEngine();
    roomCtrl.renderBotMatchEnd(res, {
      onReplay: () => launchBotSession(lastCfg),
      onReturnLobby: () => {
        lobby.setLobbyView("bot");
        showScreen("lobby");
      },
    });
    showScreen("ending");
  },
  onRequestExitToRoom: () => {
    defeatScreen.hideImmediate();
    game.stopEngine();
    showScreen("room");
  },
  onRequestExitToLobby: () => {
    defeatScreen.hideImmediate();
    game.stopEngine();
    if (roomCtrl.getRoom()) net.send(MSG.ROOM_LEAVE);
    roomCtrl.clearRoom();
    showScreen("lobby");
  },
});
if (game && typeof game.setLocalCharacter === "function") {
  game.setLocalCharacter(selectedCharacterId);
}
if (game && game.readyPromise) {
  game.readyPromise.then(() => {
    if (screenRoom.style.display === "grid") syncRoom3dPreview();
  });
}
if (game && game.getState && game.getState().getGraphicsQuality) {
  settingsUI.setDetectedTier(
    game.getState().getGraphicsQuality().detectedTier,
  );
}

function handleRoomStateView(room, snapshot = null) {
  defeatScreen.hideImmediate();
  if (!room) {
    roomCtrl.stopEndTimer();
    game.stopEngine();
    showScreen("lobby");
    return;
  }
  roomCtrl.renderRoom(room);
  if (game.syncRoomRoster) game.syncRoomRoster(room);
  if (room.state === ROOM_STATE.PLAYING) {
    roomCtrl.stopEndTimer();
    lobbyMusic.setInMatch(true);
    showScreen("none");
    if (
      game.getState().engineMode !== "lan" ||
      game.getState().activeState !== "play"
    ) {
      game.startLanMatch(room, snapshot);
    } else if (snapshot) {
      game.applySnapshot(snapshot);
    }
  } else if (room.state === ROOM_STATE.ENDING) {
    game.stopEngine();
    showScreen("ending");
  } else {
    roomCtrl.stopEndTimer();
    game.stopEngine();
    showScreen("room");
    // Preload & cache room's selected map while in WAITING/STARTING so MATCH_START enters in 0ms
    if (room.map) {
      const preloadRoomMap = () => {
        const cur = roomCtrl.getRoom();
        if (!cur || !cur.map) return;
        const modelsReady = game.areSharedModelsReady ? game.areSharedModelsReady() : true;
        if (modelsReady && game.isMapActiveAndReady(cur.map)) {
          syncRoom3dPreview();
          return;
        }
        const prep = game.ensureAssetsReady
          ? game.ensureAssetsReady(cur.map, { showOverlay: true })
          : game.prepareMap(cur.map, { showOverlay: true });
        prep
          .then(() => {
            syncRoom3dPreview();
          })
          .catch((err) => {
            console.warn("Room map preload skipped:", err);
          });
      };
      preloadRoomMap();
    }
  }
}

net.on(MSG.ROOM_JOINED, (msg) =>
  handleRoomStateView(msg.room, msg.snapshot),
);
net.on(MSG.ROOM_UPDATE, (msg) => handleRoomStateView(msg.room, null));
net.on(MSG.MATCH_START, (msg) =>
  handleRoomStateView(msg.room, msg.snapshot),
);
net.on(MSG.MATCH_END, (msg) => {
  game.stopEngine();
  roomCtrl.renderMatchEnd(msg);
  showScreen("ending");
});
net.on(MSG.ROOM_HOST_CHANGED, (msg) =>
  showErrorBanner(`Chủ phòng mới: ${msg.hostName}`),
);
net.on(MSG.ROOM_KICKED, (msg) => {
  game.stopEngine();
  roomCtrl.clearRoom();
  showScreen("lobby");
  showErrorBanner(msg.reason || "Bạn đã bị mời khỏi phòng");
});
net.on(MSG.ROOM_LIST, () => {
  const mode = game && game.getState ? game.getState().engineMode : "idle";
  if (
    !roomCtrl.getRoom() &&
    mode !== "solo" &&
    mode !== "bots" &&
    screenEnding.style.display !== "grid"
  ) {
    showScreen("lobby");
  }
});
net.on(MSG.CHAT, (msg) => {
  if (
    roomCtrl.getRoom() &&
    roomCtrl.getRoom().state !== ROOM_STATE.PLAYING
  ) {
    roomCtrl.appendChat(msg);
  }
});
let pendingUrlInvite = parseRoomInviteInput(typeof location !== "undefined" ? location.search : "");
if (pendingUrlInvite && typeof history !== "undefined" && typeof history.replaceState === "function") {
  try {
    history.replaceState(null, "", location.pathname);
  } catch {}
}

net.on(MSG.WELCOME, (msg) => {
  if (pendingUrlInvite && !roomCtrl.getRoom()) {
    const inv = pendingUrlInvite;
    pendingUrlInvite = null;
    lobby.setLobbyView("lan");
    lobby.joinByInvite(inv);
  }
});

net.on(MSG.ERROR, (msg) => {
  if (msg.code === ERR.WRONG_PASSWORD && (msg.roomCode || msg.roomId)) {
    lobby.setLobbyView("lan");
    lobby.promptPasswordForRoom(msg.roomCode || msg.roomId);
  }
  showErrorBanner(`${msg.message || msg.code}`);
});

// Clicking Leave inside Room sets local room null immediately before ROOM_LIST confirmation
document.getElementById("btnRoomLeave").addEventListener("click", () => {
  roomCtrl.clearRoom();
  showScreen("lobby");
});

try {
  sessionStorage.removeItem("fpsBootRetried");
} catch {}

net.connect();
window.__fpsApp = {
  net,
  lobby,
  roomCtrl,
  game,
  settings,
  input,
  settingsUI,
  defeatScreen,
  lobbyMusic,
};
