/**
 * Waiting Room (Truy Kích 2-team / FFA roster), Host settings, Ready/Kick/Chat, and Ending Results UI.
 */

import { MSG, ROOM_STATE } from "/js/protocol.js";
import { TEAM_META } from "/js/weapons.js";
import { CHARACTER_IDS, CHARACTER_META, normalizeCharacterId } from "/js/character_catalog.js";
import {
  ROOM_MAP_ASSETS,
  buildRoomInviteUrl,
  buildRoomRosterSlots,
  createRosterRowElement,
  formatCharacterTag,
  formatInviteRemaining,
  getRoomSizeOptions,
  resolveClientInviteExpiresAt,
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
  getShareableBaseOrigin = () => (typeof location !== "undefined" ? location.origin : ""),
  onSelectCharacter = null,
  onRotatePreview = null,
}) {
  const titleEl = document.getElementById("roomTitle");
  const metaEl = document.getElementById("roomMeta");
  const codeBadgeEl = document.getElementById("roomCodeBadge");
  const visibilityBadgeEl = document.getElementById("roomVisibilityBadge");
  const inviteTimerEl = document.getElementById("roomInviteTimer");
  const inviteTtlEl = document.getElementById("roomInviteTtl");
  const btnCopyInvite = document.getElementById("btnCopyInvite");
  const btnRefreshInvite = document.getElementById("btnRefreshInvite");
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
  const setRuleEl = document.getElementById("roomSetWeaponRule");
  const setViewRuleEl = document.getElementById("roomSetViewModeRule");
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
  let clientInviteExpiresAt = null;
  let endTimerInterval = null;
  let inviteTimerInterval = null;
  let customReplayHandler = null;
  let customLobbyHandler = null;

  function syncInviteCountdownUI() {
    if (!inviteTimerEl || !currentRoom) return;
    const targetExp = clientInviteExpiresAt ?? currentRoom.inviteExpiresAt;
    const st = formatInviteRemaining(targetExp, Date.now());
    inviteTimerEl.textContent = st.expired ? "Hạn: Hết hạn" : `Hạn: ${st.label}`;
    inviteTimerEl.classList.toggle("urgent", st.urgent);
    if (btnCopyInvite) btnCopyInvite.disabled = st.expired;
  }

  function startInviteTimer() {
    if (inviteTimerInterval) clearInterval(inviteTimerInterval);
    syncInviteCountdownUI();
    inviteTimerInterval = setInterval(syncInviteCountdownUI, 1000);
  }

  function stopInviteTimer() {
    if (inviteTimerInterval) {
      clearInterval(inviteTimerInterval);
      inviteTimerInterval = null;
    }
  }

  function getCurrentInviteUrl() {
    if (!currentRoom) return "";
    const roomCode = currentRoom.code || currentRoom.id;
    if (!roomCode) return "";
    const baseOrigin = getShareableBaseOrigin();
    const pathname = typeof location !== "undefined" && location.pathname ? location.pathname : "/FPS.html";
    return buildRoomInviteUrl({
      baseOrigin,
      pathname,
      roomCode,
      inviteToken: currentRoom.inviteToken || "",
    });
  }

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fallback below for non-HTTPS LAN origins (e.g., http://10.10.x.x:3001)
      }
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      ta.style.top = "0";
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand("copy");
      ta.remove();
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  if (btnCopyInvite) {
    btnCopyInvite.onclick = async () => {
      const url = getCurrentInviteUrl();
      if (!url) {
        if (typeof onError === "function") onError("Chưa có mã phòng để sao chép link mời.");
        return;
      }
      const copied = await copyTextToClipboard(url);
      if (!copied && typeof window !== "undefined" && typeof window.prompt === "function") {
        window.prompt("Sao chép link mời phòng:", url);
      }
      btnCopyInvite.textContent = "Đã sao chép!";
      setTimeout(() => {
        if (btnCopyInvite.textContent === "Đã sao chép!") {
          btnCopyInvite.textContent = "Sao chép link mời";
        }
      }, 1600);
      if (typeof onNotice === "function") {
        const ttlMins = currentRoom && currentRoom.inviteTtlMs ? Math.round(currentRoom.inviteTtlMs / 60000) : 30;
        const codeLabel = currentRoom.code || currentRoom.id;
        onNotice(`Đã sao chép link mời phòng ${codeLabel} (hiệu lực ${ttlMins} phút)`);
      }
    };
  }

  if (btnRefreshInvite) {
    btnRefreshInvite.onclick = () => {
      if (!currentRoom || currentRoom.hostId !== net.playerId) return;
      const ttlMinutes = inviteTtlEl ? Number(inviteTtlEl.value) || 30 : 30;
      net.send(MSG.ROOM_INVITE_REFRESH, { ttlMinutes });
    };
  }
  if (inviteTtlEl) {
    inviteTtlEl.onchange = () => {
      if (!currentRoom || currentRoom.hostId !== net.playerId) return;
      const ttlMinutes = Number(inviteTtlEl.value) || 30;
      net.send(MSG.ROOM_INVITE_REFRESH, { ttlMinutes });
    };
  }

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
    return createRosterRowElement({
      slot,
      isHostViewer,
      isTdm,
      hostId: currentRoom ? currentRoom.hostId : "",
      myId: net.playerId,
      roomState: currentRoom ? currentRoom.state : ROOM_STATE.WAITING,
      onKick: (targetId) => net.send(MSG.ROOM_KICK, { targetId }),
    });
  }

  function sendRoomSettingsPatch(patch = {}) {
    if (!currentRoom || currentRoom.hostId !== net.playerId || currentRoom.state !== ROOM_STATE.WAITING) {
      return;
    }
    const nextMap = patch.map !== undefined ? patch.map : (setMapEl ? setMapEl.value : currentRoom.map);
    const nextMode = patch.mode !== undefined ? patch.mode : (setModeEl ? setModeEl.value : currentRoom.mode);
    const nextRule = patch.weaponRule !== undefined ? patch.weaponRule : (setRuleEl ? setRuleEl.value : currentRoom.weaponRule || "ALL");
    const nextViewRule = patch.viewModeRule !== undefined ? patch.viewModeRule : (setViewRuleEl ? setViewRuleEl.value : currentRoom.viewModeRule || "BOTH");
    const nextKills = patch.killLimit !== undefined ? Number(patch.killLimit) : Number(setKillEl?.value ?? currentRoom.killLimit);
    const nextTime = patch.timeLimit !== undefined ? Number(patch.timeLimit) : Number(setTimeEl?.value ?? currentRoom.timeLimit);
    const nextMax = patch.maxPlayers !== undefined ? Number(patch.maxPlayers) : Number(setMaxEl?.value ?? currentRoom.maxPlayers);
    const nextPw = patch.password !== undefined ? patch.password : (setPwEl ? setPwEl.value : "");
    const nextSolo = patch.allowSoloTest !== undefined ? Boolean(patch.allowSoloTest) : Boolean(setSoloEl?.checked);
    net.send(MSG.ROOM_SETTINGS, {
      map: nextMap,
      mode: nextMode,
      weaponRule: nextRule,
      viewModeRule: nextViewRule,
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
    clientInviteExpiresAt = resolveClientInviteExpiresAt(room, Date.now());
    const isHost = room.hostId === net.playerId;
    const isTdm = room.mode === "TDM";
    const inWaiting = room.state === ROOM_STATE.WAITING;
    const canEdit = isHost && inWaiting;
    const me = room.players.find((p) => p.id === net.playerId);

    const safeMap =
      room.map === "harbor"
        ? "harbor"
        : room.map === "biolab"
          ? "biolab"
          : room.map === "desert"
            ? "desert"
            : room.map === "subway"
              ? "subway"
              : "military";
    const mapAsset = ROOM_MAP_ASSETS[safeMap] || ROOM_MAP_ASSETS.military;
    const mapLabel =
      safeMap === "harbor"
        ? "Bến Cảng Mưa"
        : safeMap === "biolab"
          ? "Phòng Thí Nghiệm"
          : safeMap === "desert"
            ? "Khu Sa Mạc"
            : safeMap === "subway"
              ? "Ga Tàu Điện Bỏ Hoang"
              : "Khu Quân Sự Cũ";
    const ruleLabel = room.weaponRule === "SNIPER" ? " • Súng ngắm" : room.weaponRule === "KNIFE" ? " • Đấu dao" : "";
    titleEl.textContent = (room.hasPassword ? "🔐 " : "") + room.name;
    metaEl.textContent =
      `${isTdm ? "Đấu Đội (TDM)" : "Đấu Đơn (FFA)"}${ruleLabel} • ${mapLabel} • ` +
      `Mục tiêu ${room.killLimit} mạng • ${(room.timeLimit / 60) | 0} phút • ` +
      `${room.players.length}/${room.maxPlayers} người`;

    if (codeBadgeEl) codeBadgeEl.textContent = `MÃ: ${room.code || room.id}`;
    if (visibilityBadgeEl) {
      visibilityBadgeEl.textContent = room.hasPassword ? "🔒 Riêng tư" : "🌐 Công khai";
      visibilityBadgeEl.className = `roomVisBadge ${room.hasPassword ? "private" : "public"}`;
    }
    if (inviteTtlEl) {
      inviteTtlEl.disabled = !isHost;
      if (room.inviteTtlMs) inviteTtlEl.value = String(Math.round(room.inviteTtlMs / 60000));
    }
    if (btnRefreshInvite) btnRefreshInvite.style.display = isHost ? "inline-flex" : "none";
    startInviteTimer();

    if (mapThumbImgEl && mapThumbImgEl.getAttribute("src") !== mapAsset.thumb) {
      mapThumbImgEl.setAttribute("src", mapAsset.thumb);
    }
    if (mapNameLabelEl) mapNameLabelEl.textContent = `BẢN ĐỒ: ${mapAsset.name}`;
    if (mapModeNoteEl) {
      mapModeNoteEl.textContent = `${isTdm ? "ĐẤU ĐỘI" : "ĐẤU ĐƠN"}${ruleLabel.toUpperCase()} • ${room.killLimit} MẠNG • ${(room.timeLimit / 60) | 0} PHÚT`;
    }

    // Sync settings form controls (enabled strictly for Host during WAITING)
    if (setMapEl) setMapEl.value = safeMap;
    setModeEl.value = room.mode;
    if (setRuleEl) setRuleEl.value = room.weaponRule || "ALL";
    if (setViewRuleEl) setViewRuleEl.value = room.viewModeRule || "BOTH";
    setKillEl.value = String(room.killLimit);
    setTimeEl.value = String(room.timeLimit);
    setMaxEl.value = String(room.maxPlayers);
    setSoloEl.checked = Boolean(room.allowSoloTest);
    for (const inp of [setMapEl, setModeEl, setRuleEl, setViewRuleEl, setKillEl, setTimeEl, setMaxEl, setPwEl, setSoloEl, btnSaveSettings]) {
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
      clientInviteExpiresAt = null;
      countdownEl.style.display = "none";
      if (settingsPopover) {
        settingsPopover.classList.remove("open");
        if (btnSettingsToggle) btnSettingsToggle.setAttribute("aria-expanded", "false");
      }
      stopEndTimer();
      stopInviteTimer();
    },
    getCurrentInviteUrl,
    getRoom: () => currentRoom,
  };
}
