/**
 * Waiting Room (Truy Kích 2-team / FFA roster), Host settings, Ready/Kick/Chat, and Ending Results UI.
 */

import { MSG, ROOM_STATE } from "/js/protocol.js";
import { TEAM_META } from "/js/weapons.js";
import { CHARACTER_IDS, CHARACTER_META, normalizeCharacterId } from "/js/character_catalog.js";
import {
  ROOM_MAP_ASSETS,
  buildRoomRosterSlots,
  formatCharacterTag,
  getRoomSizeOptions,
} from "/js/room_utils.js";

function makeEl(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createRoomController({
  net,
  onNotice,
  getCharacterIdFn = () => "swat",
  onSelectCharacter = null,
  onRotatePreview = null,
}) {
  const titleEl = document.getElementById("roomTitle");
  const metaEl = document.getElementById("roomMeta");
  const teamColsEl = document.getElementById("roomTeamCols");
  const ffaColEl = document.getElementById("roomFfaCol");
  const teamAHeaderEl = document.getElementById("roomTeamAHeader");
  const teamBHeaderEl = document.getElementById("roomTeamBHeader");
  const ffaHeaderEl = document.getElementById("roomFfaHeader");
  const listTeamA = document.getElementById("teamAList");
  const listTeamB = document.getElementById("teamBList");
  const listFfa = document.getElementById("ffaList");
  const countdownEl = document.getElementById("roomCountdown");

  const setMapEl = document.getElementById("roomSetMap");
  const setModeEl = document.getElementById("roomSetMode");
  const setKillEl = document.getElementById("roomSetKills");
  const setTimeEl = document.getElementById("roomSetTime");
  const setMaxEl = document.getElementById("roomSetMax");
  const setPwEl = document.getElementById("roomSetPassword");
  const setSoloEl = document.getElementById("roomSetSolo");
  const btnSaveSettings = document.getElementById("btnSaveRoomSettings");

  const btnSettingsToggle = document.getElementById("btnRoomSettingsToggle");
  const settingsPopover = document.getElementById("roomSettingsPopover");
  const quickModeBtns = Array.from(document.querySelectorAll("[data-room-quick-mode]"));
  const quickSizesEl = document.getElementById("roomQuickSizes");
  const mapThumbImgEl = document.getElementById("roomMapThumbImg");
  const mapNameLabelEl = document.getElementById("roomMapNameLabel");
  const mapModeNoteEl = document.getElementById("roomMapModeNote");

  const charStageEl = document.getElementById("roomCharStage");
  const charNameEl = document.getElementById("roomSelectedCharName");
  const charSubEl = document.getElementById("roomSelectedCharSub");
  const charBtns = Array.from(document.querySelectorAll("[data-room-char]"));
  const btnCharPrev = document.getElementById("roomCharPrev");
  const btnCharNext = document.getElementById("roomCharNext");

  const btnSwitchTeam = document.getElementById("btnRoomSwitchTeam");
  const btnReady = document.getElementById("btnRoomReady");
  const btnStart = document.getElementById("btnRoomStart");
  const btnLeave = document.getElementById("btnRoomLeave");
  const chatLog = document.getElementById("roomChatLog");
  const chatInput = document.getElementById("roomChatInput");
  const btnChatSend = document.getElementById("btnRoomChatSend");

  const endTitleEl = document.getElementById("endTitle");
  const endBodyEl = document.getElementById("endScoreBody");
  const endCountdownEl = document.getElementById("endAutoReturn");
  const btnReturnRoom = document.getElementById("btnReturnRoom");
  const btnEndReturnLobby = document.getElementById("btnEndReturnLobby");

  let currentRoom = null;
  let endTimerInterval = null;
  let customReplayHandler = null;
  let customLobbyHandler = null;

  function resolveLocalCharacterId() {
    if (currentRoom && Array.isArray(currentRoom.players)) {
      const me = currentRoom.players.find((p) => p.id === net.playerId);
      if (me && me.characterId) return normalizeCharacterId(me.characterId);
    }
    return normalizeCharacterId(typeof getCharacterIdFn === "function" ? getCharacterIdFn() : "swat");
  }

  function syncCharacterPanel(rawCharId = resolveLocalCharacterId()) {
    const cid = normalizeCharacterId(rawCharId);
    const meta = CHARACTER_META[cid] || CHARACTER_META.swat;
    if (charNameEl) charNameEl.textContent = meta.callsign;
    if (charSubEl) charSubEl.textContent = `${meta.label} • Kéo để xoay 360°`;
    for (const btn of charBtns) {
      const isSel = btn.dataset.roomChar === cid;
      btn.classList.toggle("active", isSel);
      btn.setAttribute("aria-pressed", isSel ? "true" : "false");
    }
  }

  function triggerCharacterChoice(nextCharRaw) {
    const safeChar = normalizeCharacterId(nextCharRaw);
    if (typeof onSelectCharacter === "function") {
      onSelectCharacter(safeChar);
    } else if (currentRoom && currentRoom.state === ROOM_STATE.WAITING) {
      net.send(MSG.ROOM_CHARACTER, { characterId: safeChar });
    }
    syncCharacterPanel(safeChar);
  }

  for (const btn of charBtns) {
    btn.onclick = () => triggerCharacterChoice(btn.dataset.roomChar);
  }
  const cycleCharacter = (step) => {
    const cur = resolveLocalCharacterId();
    const idx = Math.max(0, CHARACTER_IDS.indexOf(cur));
    const nextIdx = (idx + step + CHARACTER_IDS.length) % CHARACTER_IDS.length;
    triggerCharacterChoice(CHARACTER_IDS[nextIdx]);
  };
  if (btnCharPrev) btnCharPrev.onclick = () => cycleCharacter(-1);
  if (btnCharNext) btnCharNext.onclick = () => cycleCharacter(1);

  if (charStageEl) {
    let dragging = false;
    let lastX = 0;
    charStageEl.addEventListener("pointerdown", (e) => {
      if (e.target && typeof e.target.closest === "function" && e.target.closest("button, input, select, a, label")) {
        return;
      }
      dragging = true;
      lastX = e.clientX;
      try {
        if (charStageEl.setPointerCapture) charStageEl.setPointerCapture(e.pointerId);
      } catch {}
    });
    charStageEl.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      lastX = e.clientX;
      if (dx && typeof onRotatePreview === "function") {
        onRotatePreview(dx * 0.011);
      }
    });
    const endDrag = () => { dragging = false; };
    charStageEl.addEventListener("pointerup", endDrag);
    charStageEl.addEventListener("pointercancel", endDrag);
  }

  if (btnSettingsToggle && settingsPopover) {
    btnSettingsToggle.onclick = () => {
      const open = settingsPopover.classList.toggle("open");
      btnSettingsToggle.setAttribute("aria-expanded", open ? "true" : "false");
    };
  }

  function makePlayerRow(slot, isHostViewer, isTdm) {
    if (slot.empty) {
      const emptyRow = makeEl("div", "rosterRow isEmpty");
      emptyRow.append(makeEl("span", "rosterEmptyLabel", "+ TRỐNG"));
      return emptyRow;
    }

    const p = slot.player;
    const row = makeEl("div", "rosterRow");
    if (p.id === net.playerId) row.classList.add("isMe");

    const left = makeEl("div", "rosterNameCol");
    const hostBadge = p.id === currentRoom.hostId ? "★ " : "";
    const meTag = p.id === net.playerId ? " (Bạn)" : "";
    const discTag = p.connected ? "" : " [Mất kết nối]";
    const nameEl = makeEl("span", "rosterPlayerName", `${hostBadge}${p.name}${meTag}${discTag}`);
    if (!p.connected) nameEl.style.opacity = "0.55";

    const charTag = makeEl("span", `rosterCharTag char-${slot.characterId}`, formatCharacterTag(slot.characterId));
    left.append(nameEl, charTag);

    const right = makeEl("div", "rosterActions");
    if (p.id === currentRoom.hostId) {
      right.append(makeEl("span", "badgeHost", "Chủ phòng"));
    } else {
      const rBadge = makeEl("span", p.ready ? "badgeReady" : "badgeWait", p.ready ? "✓ Sẵn sàng" : "Chờ");
      right.append(rBadge);
    }

    if (isHostViewer && p.id !== net.playerId && currentRoom.state === ROOM_STATE.WAITING) {
      const kickBtn = makeEl("button", "btnKick", "Kick");
      kickBtn.type = "button";
      kickBtn.onclick = () => net.send(MSG.ROOM_KICK, { targetId: p.id });
      right.append(kickBtn);
    }

    if (isTdm && p.team === "A") row.classList.add("teamA");
    if (isTdm && p.team === "B") row.classList.add("teamB");

    row.append(left, right);
    return row;
  }

  function sendRoomSettingsPatch(patch = {}) {
    if (!currentRoom || currentRoom.hostId !== net.playerId || currentRoom.state !== ROOM_STATE.WAITING) {
      return;
    }
    const nextMap = patch.map !== undefined ? patch.map : (setMapEl ? setMapEl.value : currentRoom.map);
    const nextMode = patch.mode !== undefined ? patch.mode : (setModeEl ? setModeEl.value : currentRoom.mode);
    const nextKills = patch.killLimit !== undefined ? Number(patch.killLimit) : Number(setKillEl?.value ?? currentRoom.killLimit);
    const nextTime = patch.timeLimit !== undefined ? Number(patch.timeLimit) : Number(setTimeEl?.value ?? currentRoom.timeLimit);
    const nextMax = patch.maxPlayers !== undefined ? Number(patch.maxPlayers) : Number(setMaxEl?.value ?? currentRoom.maxPlayers);
    const nextPw = patch.password !== undefined ? patch.password : (setPwEl ? setPwEl.value : "");
    const nextSolo = patch.allowSoloTest !== undefined ? Boolean(patch.allowSoloTest) : Boolean(setSoloEl?.checked);
    net.send(MSG.ROOM_SETTINGS, {
      map: nextMap,
      mode: nextMode,
      killLimit: nextKills,
      timeLimit: nextTime,
      maxPlayers: nextMax,
      password: nextPw,
      allowSoloTest: nextSolo,
    });
  }

  for (const btn of quickModeBtns) {
    btn.onclick = () => {
      const nextMode = btn.dataset.roomQuickMode === "FFA" ? "FFA" : "TDM";
      sendRoomSettingsPatch({ mode: nextMode });
    };
  }

  function renderQuickBar(room, canEdit) {
    for (const btn of quickModeBtns) {
      const active = btn.dataset.roomQuickMode === room.mode;
      btn.classList.toggle("active", active);
      btn.disabled = !canEdit && !active;
    }
    if (!quickSizesEl) return;
    quickSizesEl.textContent = "";
    const sizeOpts = getRoomSizeOptions(room.mode);
    for (const opt of sizeOpts) {
      const btn = makeEl("button", "roomSizeBtn", opt.label);
      btn.type = "button";
      const active = Number(room.maxPlayers) === opt.maxPlayers;
      btn.classList.toggle("active", active);
      btn.disabled = !canEdit && !active;
      btn.onclick = () => sendRoomSettingsPatch({ maxPlayers: opt.maxPlayers });
      quickSizesEl.append(btn);
    }
  }

  function renderRoom(room) {
    if (!room) return;
    currentRoom = room;
    const isHost = room.hostId === net.playerId;
    const isTdm = room.mode === "TDM";
    const inWaiting = room.state === ROOM_STATE.WAITING;
    const canEdit = isHost && inWaiting;
    const me = room.players.find((p) => p.id === net.playerId);

    const safeMap = room.map === "harbor" ? "harbor" : "military";
    const mapAsset = ROOM_MAP_ASSETS[safeMap] || ROOM_MAP_ASSETS.military;
    const mapLabel = safeMap === "harbor" ? "Bến Cảng Mưa" : "Khu Quân Sự Cũ";
    titleEl.textContent = (room.hasPassword ? "🔐 " : "") + room.name;
    metaEl.textContent =
      `${isTdm ? "Đấu Đội (TDM)" : "Đấu Đơn (FFA)"} • ${mapLabel} • ` +
      `Mục tiêu ${room.killLimit} mạng • ${(room.timeLimit / 60) | 0} phút • ` +
      `${room.players.length}/${room.maxPlayers} người`;

    if (mapThumbImgEl && mapThumbImgEl.getAttribute("src") !== mapAsset.thumb) {
      mapThumbImgEl.setAttribute("src", mapAsset.thumb);
    }
    if (mapNameLabelEl) mapNameLabelEl.textContent = `BẢN ĐỒ: ${mapAsset.name}`;
    if (mapModeNoteEl) {
      mapModeNoteEl.textContent = `${isTdm ? "ĐẤU ĐỘI" : "ĐẤU ĐƠN"} • ${room.killLimit} MẠNG • ${(room.timeLimit / 60) | 0} PHÚT`;
    }

    // Sync settings form controls (enabled strictly for Host during WAITING)
    if (setMapEl) setMapEl.value = safeMap;
    setModeEl.value = room.mode;
    setKillEl.value = String(room.killLimit);
    setTimeEl.value = String(room.timeLimit);
    setMaxEl.value = String(room.maxPlayers);
    setSoloEl.checked = Boolean(room.allowSoloTest);
    for (const inp of [setMapEl, setModeEl, setKillEl, setTimeEl, setMaxEl, setPwEl, setSoloEl, btnSaveSettings]) {
      if (inp) inp.disabled = !canEdit;
    }

    renderQuickBar(room, canEdit);
    syncCharacterPanel(me && me.characterId ? me.characterId : resolveLocalCharacterId());

    const roster = buildRoomRosterSlots({
      players: room.players,
      maxPlayers: room.maxPlayers,
      isTdm,
    });

    if (teamAHeaderEl) teamAHeaderEl.textContent = `▲ PHE ĐẶC NHIỆM (${roster.teamACount}/${roster.perTeamCap})`;
    if (teamBHeaderEl) teamBHeaderEl.textContent = `● PHE NỔI LOẠN (${roster.teamBCount}/${roster.perTeamCap})`;
    if (ffaHeaderEl) ffaHeaderEl.textContent = `DANH SÁCH ĐẤU ĐƠN (${room.players.length}/${roster.maxPlayers})`;

    teamColsEl.style.display = isTdm ? "grid" : "none";
    ffaColEl.style.display = isTdm ? "none" : "block";
    listTeamA.textContent = "";
    listTeamB.textContent = "";
    listFfa.textContent = "";

    if (isTdm) {
      for (const s of roster.teamASlots) listTeamA.append(makePlayerRow(s, isHost, true));
      for (const s of roster.teamBSlots) listTeamB.append(makePlayerRow(s, isHost, true));
    } else {
      for (const s of roster.ffaSlots) listFfa.append(makePlayerRow(s, isHost, false));
    }

    btnSwitchTeam.style.display = isTdm && inWaiting ? "inline-flex" : "none";
    if (me) {
      btnSwitchTeam.onclick = () => {
        net.send(MSG.ROOM_TEAM, { team: me.team === "A" ? "B" : "A" });
      };
    }

    btnReady.style.display = !isHost && inWaiting ? "inline-flex" : "none";
    if (me) {
      btnReady.textContent = me.ready ? "Hủy sẵn sàng" : "Sẵn sàng";
      btnReady.className = me.ready ? "sec roomPrimaryBtn" : "roomPrimaryBtn";
    }

    btnStart.style.display = isHost && inWaiting ? "inline-flex" : "none";
    countdownEl.style.display = room.state === ROOM_STATE.STARTING ? "block" : "none";
    if (room.state === ROOM_STATE.STARTING) {
      countdownEl.textContent = `Trận đấu bắt đầu sau ${room.countdownSec}s...`;
    }
  }

  function appendChat(msg) {
    const line = makeEl("div", "chatLine");
    const who = makeEl("b", "", `${msg.from}: `);
    who.style.color =
      msg.team === "A" ? TEAM_META.A.hex : msg.team === "B" ? TEAM_META.B.hex : TEAM_META.FFA.hex;
    const body = makeEl("span", "", msg.text);
    line.append(who, body);
    chatLog.append(line);
    while (chatLog.children.length > 40) chatLog.firstChild.remove();
    chatLog.scrollTop = chatLog.scrollHeight;
  }

  function stopEndTimer() {
    if (endTimerInterval) {
      clearInterval(endTimerInterval);
      endTimerInterval = null;
    }
  }

  function renderEndScoreRows(rows, localId) {
    endBodyEl.textContent = "";
    (rows || []).forEach((p, idx) => {
      const tr = document.createElement("tr");
      if (p.id === localId) tr.style.background = "rgba(240, 180, 41, 0.14)";
      const meta = TEAM_META[p.team] || TEAM_META.FFA;
      const teamTd = makeEl("td", "", `${meta.symbol} ${meta.name}`);
      teamTd.style.color = meta.hex;
      tr.append(
        makeEl("td", "", String(idx + 1)),
        makeEl("td", "", p.name + (p.id === localId ? " (Bạn)" : "")),
        teamTd,
        makeEl("td", "", String(p.kills)),
        makeEl("td", "", String(p.deaths)),
        makeEl("td", "", String(p.headshots)),
      );
      endBodyEl.append(tr);
    });
  }

  function renderMatchEnd(ev) {
    stopEndTimer();
    customReplayHandler = null;
    customLobbyHandler = null;
    let sec = ev.returnInSec || 10;
    const isTdm = currentRoom && currentRoom.mode === "TDM";
    if (ev.winner === "DRAW") endTitleEl.textContent = "HÒA TRẬN!";
    else if (isTdm) {
      endTitleEl.textContent =
        ev.winner === "A"
          ? `${TEAM_META.A.symbol} ĐẶC NHIỆM (${TEAM_META.A.short.toUpperCase()}) CHIẾN THẮNG!`
          : `${TEAM_META.B.symbol} NỔI LOẠN (${TEAM_META.B.short.toUpperCase()}) CHIẾN THẮNG!`;
    } else {
      endTitleEl.textContent = `CHIẾN THẮNG: ${ev.winner}`;
    }

    renderEndScoreRows(ev.scoreboard || [], net.playerId);

    const isHost = currentRoom && currentRoom.hostId === net.playerId;
    btnReturnRoom.textContent = "Về phòng ngay";
    btnReturnRoom.style.display = isHost ? "inline-block" : "none";
    if (btnEndReturnLobby) btnEndReturnLobby.style.display = "none";
    endCountdownEl.textContent = `Tự động quay về phòng chờ sau ${sec}s...`;
    endTimerInterval = setInterval(() => {
      sec = Math.max(0, sec - 1);
      endCountdownEl.textContent = `Tự động quay về phòng chờ sau ${sec}s...`;
      if (sec <= 0) {
        clearInterval(endTimerInterval);
        endTimerInterval = null;
      }
    }, 1000);
  }

  function renderBotMatchEnd(ev, { onReplay, onReturnLobby } = {}) {
    stopEndTimer();
    customReplayHandler = typeof onReplay === "function" ? onReplay : null;
    customLobbyHandler = typeof onReturnLobby === "function" ? onReturnLobby : null;
    const isTdm = ev && ev.mode === "TDM";
    if (!ev || ev.winner === "DRAW") endTitleEl.textContent = "HÒA TRẬN ĐẤU MÁY!";
    else if (isTdm) {
      endTitleEl.textContent =
        ev.winner === "A"
          ? "▲ ĐỘI BẠN CHIẾN THẮNG!"
          : "● BOT ĐỊCH CHIẾN THẮNG!";
    } else {
      endTitleEl.textContent = `CHIẾN THẮNG: ${ev.winner}`;
    }
    renderEndScoreRows((ev && ev.scoreboard) || [], "human-local");
    btnReturnRoom.textContent = "Đấu lại trận mới";
    btnReturnRoom.style.display = "inline-block";
    if (btnEndReturnLobby) btnEndReturnLobby.style.display = "inline-block";
    endCountdownEl.textContent =
      isTdm && ev && ev.teamScores
        ? `Tỷ số cuối: Đội Bạn ${ev.teamScores.A} — ${ev.teamScores.B} Bot Địch`
        : "Tổng kết trận Đấu với Máy";
  }

  btnSaveSettings.onclick = () => {
    sendRoomSettingsPatch();
    if (settingsPopover) {
      settingsPopover.classList.remove("open");
      if (btnSettingsToggle) btnSettingsToggle.setAttribute("aria-expanded", "false");
    }
  };

  btnReady.onclick = () => {
    if (!currentRoom) return;
    const me = currentRoom.players.find((p) => p.id === net.playerId);
    net.send(MSG.ROOM_READY, { ready: !(me && me.ready) });
  };

  btnStart.onclick = () => net.send(MSG.ROOM_START);
  btnLeave.onclick = () => {
    chatLog.textContent = "";
    net.send(MSG.ROOM_LEAVE);
  };
  btnReturnRoom.onclick = () => {
    if (customReplayHandler) customReplayHandler();
    else net.send(MSG.ROOM_RETURN);
  };
  if (btnEndReturnLobby) {
    btnEndReturnLobby.onclick = () => {
      if (customLobbyHandler) customLobbyHandler();
    };
  }

  function submitChat() {
    const txt = chatInput.value.trim();
    if (!txt) return;
    if (net.send(MSG.CHAT, { text: txt })) chatInput.value = "";
  }
  btnChatSend.onclick = submitChat;
  chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submitChat();
    }
  });

  net.on(MSG.MATCH_COUNTDOWN, (msg) => {
    if (msg.cancelled) {
      countdownEl.style.display = "none";
      if (msg.reason) onNotice(msg.reason);
      return;
    }
    countdownEl.style.display = "block";
    countdownEl.textContent = `Trận đấu bắt đầu sau ${msg.secondsLeft}s...`;
  });

  return {
    renderRoom,
    appendChat,
    renderMatchEnd,
    renderBotMatchEnd,
    stopEndTimer,
    setSelectedCharacter: syncCharacterPanel,
    clearRoom() {
      currentRoom = null;
      countdownEl.style.display = "none";
      if (settingsPopover) {
        settingsPopover.classList.remove("open");
        if (btnSettingsToggle) btnSettingsToggle.setAttribute("aria-expanded", "false");
      }
      stopEndTimer();
    },
    getRoom: () => currentRoom,
  };
}
