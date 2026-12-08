/**
 * HUD DOM Cache, Killfeed, Chat, Scoreboard, Directional Radar & Pause/Perf Overlays.
 */

import {
  ALLY_IFF_META,
  getEnemyHighlightPreset,
  resolvePlayerRelation,
  resolveTopScoreboardView,
} from "./iff_system.js";
import { computeProtectionBlinkState } from "./spawn_rules.js";
import { MEDAL_TIERS } from "./kill_medals.js";

export function createHudUi({
  $,
  el,
  formatClock,
  sanitizeText,
  TEAM_META,
  WEAPON_SLOTS,
  MSG,
  R,
  settings,
  input,
  net,
  ray,
  cam,
  getActiveQualityLabel,
  getHudState,
  onStartSolo,
  onStopEngine,
  onRequestExitToLobby,
  initAudio,
}) {
  const _hudCache = Object.create(null);
  const _radarEnemyMeshes = [];
  const _radarAllTargets = [];
  let _crossEnemyHover = false;
  let _lastRadarDrawMs = 0;

  let hm = 0;
  let dmgV = 0;
  let killAlertT = 0;
  let killMedalT = 0;
  let killMedalComboMax = 8000;
  let killMedalExpiresAt = 0;
  const killMedalParticles = [];
  let chatOpen = false;
  let testLocked = false;

  // Preload medal WebPs so first kill renders instantly without pop-in
  if (typeof Image === "function") {
    for (const tierMeta of Object.values(MEDAL_TIERS)) {
      const preImg = new Image();
      preImg.decoding = "async";
      preImg.src = tierMeta.assetUrl;
    }
  }

  let perfHudVisible = Boolean(settings && settings.get && settings.get().showPerfHud);
  let perfFrameCount = 0;
  let perfLastSampleMs = performance.now();
  let perfStats = { fps: 0, frameMs: 0, calls: 0, triangles: 0, programs: 0 };

  function syncPerfHudVisibility() {
    const elPerf = $("perfHud");
    if (!elPerf) return;
    elPerf.style.display = perfHudVisible ? "block" : "none";
    if (perfHudVisible && !elPerf.textContent) {
      elPerf.textContent = `FPS: -- | ${getActiveQualityLabel()}`;
    }
  }
  syncPerfHudVisibility();

  window.addEventListener("keydown", (e) => {
    if (e.code !== "F3" || e.repeat) return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    e.preventDefault();
    if (settings && typeof settings.update === "function") {
      settings.update({ showPerfHud: !settings.get().showPerfHud });
    } else {
      perfHudVisible = !perfHudVisible;
      syncPerfHudVisibility();
    }
  });

  if (settings && typeof settings.onChange === "function") {
    settings.onChange((st) => {
      if (st && typeof st.showPerfHud === "boolean" && st.showPerfHud !== perfHudVisible) {
        perfHudVisible = st.showPerfHud;
        syncPerfHudVisibility();
      }
    });
  }

  $("hudChatInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const txt = sanitizeText($("hudChatInput").value, "", 120);
      if (txt) net.send(MSG.CHAT, { text: txt });
      $("hudChatInput").value = "";
      chatOpen = false;
      $("hudChatInput").style.display = "none";
      input.setTextFocusBlocked(false);
      input.tryLock();
    } else if (e.key === "Escape") {
      e.preventDefault();
      chatOpen = false;
      $("hudChatInput").style.display = "none";
      input.setTextFocusBlocked(false);
      input.tryLock();
    }
  });

  R.domElement.addEventListener("click", () => {
    const { activeState } = getHudState();
    if (activeState === "play" && !input.active && !chatOpen) {
      initAudio();
      $("pauseOverlay").style.display = "none";
      input.tryLock();
    }
  });

  function showPauseOverlay(title, sub) {
    const { engineMode } = getHudState();
    $("pauseTitle").textContent = title;
    $("pauseSub").textContent = sub;
    $("btnPauseResume").textContent = "Tiếp tục";
    $("btnPauseLeave").textContent = engineMode === "lan" ? "Rời phòng" : "Về sảnh chính";
    $("pauseOverlay").style.display = "grid";
  }

  function onPointerLockChanged(isLocked) {
    if (isLocked) {
      $("pauseOverlay").style.display = "none";
      testLocked = true;
    } else {
      testLocked = false;
      $("scoreboard").style.display = "none";
    }
  }

  function onPointerUnlocked() {
    const { activeState, engineMode } = getHudState();
    if (activeState === "play" && !chatOpen) {
      if (engineMode === "lan") {
        showPauseOverlay(
          "Menu trận đấu (Trận đang chạy)",
          "Esc chỉ thả chuột — Trận PvP vẫn tiếp tục trực tiếp trên LAN.",
        );
      } else if (engineMode === "bots") {
        showPauseOverlay(
          "Tạm dừng — Đấu với Máy",
          "Bấm Tiếp tục hoặc click màn hình để tiếp tục chiến đấu với Bot SWAT.",
        );
      } else {
        showPauseOverlay("Tạm dừng (Offline)", "Bấm Tiếp tục để quay lại luyện tập Drone.");
      }
    }
  }

  function onPointerLockFailed() {
    const { activeState } = getHudState();
    if (activeState === "play" && !input.active && !chatOpen) {
      showPauseOverlay(
        "Trận đấu đã sẵn sàng",
        "Bấm Tiếp tục hoặc click màn hình để khóa chuột và chiến đấu.",
      );
    }
  }

  $("btnPauseResume").onclick = () => {
    const { activeState, engineMode } = getHudState();
    initAudio();
    if (activeState === "over" && engineMode === "solo") {
      onStartSolo();
      return;
    }
    $("pauseOverlay").style.display = "none";
    input.tryLock();
  };

  $("btnPauseLeave").onclick = () => {
    onStopEngine();
    onRequestExitToLobby();
  };

  function hud() {
    const nowMs = performance.now();
    const {
      activeWeapon,
      activeSlot,
      hp,
      meInvuln,
      meProtState,
      deathInfo,
      respawnTotalMs,
      activeState,
      meAlive,
      isSprinting,
      isMoving,
      crouched,
      prone,
      grounded,
      ads,
      engineMode,
      soloWave,
      soloScore,
      respawnMs,
      currentMode,
      meTeam,
      timeLeftSec,
      killLimit,
      teamScores,
      lastPlayers,
    } = getHudState();

    const isPvpOrBots = engineMode === "lan" || engineMode === "bots";
    const { cfg, st } = activeWeapon();
    const isReloading = st.reloadEndsAt > nowMs;
    const protActive = Boolean((meProtState && meProtState.active) || meInvuln);

    const hpW = Math.max(0, hp) + "%";
    const hpBg = protActive ? "#5ce1ff" : hp > 35 ? "#4ec3b0" : "#e85445";
    const hpText = `MÁU ${Math.max(0, Math.round(hp))} / 100`;
    if (_hudCache.hpW !== hpW) { _hudCache.hpW = hpW; $("hpb").style.width = hpW; }
    if (_hudCache.hpBg !== hpBg) { _hudCache.hpBg = hpBg; $("hpb").style.background = hpBg; }
    if (_hudCache.hpText !== hpText) {
      _hudCache.hpText = hpText;
      const hpLbl = $("hpLabel");
      if (hpLbl) hpLbl.textContent = hpText;
    }

    const protBar = $("spawnProtectBar");
    if (protBar) {
      const showProt = isPvpOrBots && meAlive && protActive && activeState === "play";
      const nextProtDisp = showProt ? "flex" : "none";
      if (_hudCache.protDisp !== nextProtDisp) {
        _hudCache.protDisp = nextProtDisp;
        protBar.style.display = nextProtDisp;
      }
      if (showProt && meProtState) {
        const remSec = (Math.max(0, meProtState.remainingMs || 0) / 1000).toFixed(1);
        const label = meProtState.iFrames
          ? `⚡ I-FRAMES BẢO VỆ • ${remSec}s`
          : `🛡 BẢO VỆ HỒI SINH • ${remSec}s`;
        const pTxt = $("spawnProtectText");
        const pFill = $("spawnProtectFill");
        if (pTxt && _hudCache.protTxt !== label) {
          _hudCache.protTxt = label;
          pTxt.textContent = label;
        }
        if (pFill) {
          const pct = `${Math.max(0, Math.min(100, (meProtState.progress || 0) * 100)).toFixed(1)}%`;
          if (_hudCache.protFill !== pct) {
            _hudCache.protFill = pct;
            pFill.style.width = pct;
          }
        }
        const expFlag = Boolean(meProtState.expiring);
        if (_hudCache.protExp !== expFlag) {
          _hudCache.protExp = expFlag;
          protBar.classList.toggle("expiring", expFlag);
        }
      }
    }

    const isMelee = Boolean(cfg.isMelee);
    const isLow = !isMelee && st.mag <= Math.ceil(cfg.magSize * 0.3);
    const amText = isMelee ? "Cận chiến" : (isReloading ? "Nạp đạn…" : `${st.mag} / ∞`);
    const amLow = isLow && !isReloading;
    const relHint = amLow && activeState === "play" && meAlive ? "block" : "none";
    if (_hudCache.amText !== amText) { _hudCache.amText = amText; $("am").textContent = amText; }
    if (_hudCache.amLow !== amLow) { _hudCache.amLow = amLow; $("am").classList.toggle("amLow", amLow); }
    if (_hudCache.relHint !== relHint) { _hudCache.relHint = relHint; $("reloadHint").style.display = relHint; }

    const hudAllowed = getHudState().allowedSlots;
    const allowedSlots = Array.isArray(hudAllowed) ? hudAllowed : WEAPON_SLOTS;
    const allowedKey = allowedSlots.join(",");
    if (_hudCache.activeSlot !== activeSlot || _hudCache.allowedKey !== allowedKey) {
      _hudCache.activeSlot = activeSlot;
      _hudCache.allowedKey = allowedKey;
      for (const s of WEAPON_SLOTS) {
        const pNode = $(`slotPill${s}`);
        if (!pNode) continue;
        const isAllowed = allowedSlots.includes(s);
        pNode.style.display = isAllowed ? "" : "none";
        pNode.classList.toggle("active", isAllowed && s === activeSlot);
      }
    }

    const postureLabel = isSprinting
      ? "Chạy nước rút"
      : prone
        ? (isMoving ? "Bò" : "Nằm")
        : crouched
          ? "Ngồi"
          : !grounded
            ? "Trên không"
            : ads > 0.3
              ? "Đang ngắm"
              : "Đứng";
    const viewTag = getHudState().viewMode === "TPP" ? "TPP" : "FPP";
    const postureText = `${cfg.name} • ${postureLabel} • ${viewTag}`;
    if (_hudCache.postureText !== postureText) {
      _hudCache.postureText = postureText;
      $("postureBadge").textContent = postureText;
    }

    if (_hudCache.engineMode !== engineMode) {
      _hudCache.engineMode = engineMode;
      $("top").style.display = engineMode === "solo" ? "block" : "none";
      $("pvpTop").style.display = isPvpOrBots ? "flex" : "none";
      $("radarCanvas").style.display = isPvpOrBots ? "block" : "none";
    }
    if (_hudCache.soloWave !== soloWave) { _hudCache.soloWave = soloWave; $("wv").textContent = soloWave; }
    if (_hudCache.soloScore !== soloScore) { _hudCache.soloScore = soloScore; $("sc").textContent = soloScore; }

    if (isPvpOrBots) {
      const showRespawn = !meAlive && activeState === "play";
      const respDisp = showRespawn ? "block" : "none";
      if (_hudCache.respDisp !== respDisp) { _hudCache.respDisp = respDisp; $("respawnBanner").style.display = respDisp; }
      if (showRespawn) {
        const killerLabel = deathInfo && deathInfo.killer ? deathInfo.killer : "Kẻ địch";
        const weaponLabel = deathInfo && deathInfo.weapon ? deathInfo.weapon : "Vũ khí";
        const headTag = deathInfo && deathInfo.head ? " • HEADSHOT" : "";
        const kHpVal = deathInfo && Number.isFinite(deathInfo.killerHp) ? Math.max(0, Math.min(100, deathInfo.killerHp)) : null;
        const totMs = Math.max(500, respawnTotalMs || (currentMode === "FFA" ? 2000 : 3500));
        const secLeft = Math.max(0, respawnMs / 1000).toFixed(1);
        const pct = Math.max(0, Math.min(100, (1 - Math.max(0, respawnMs) / totMs) * 100)).toFixed(1);
        const cardKey = `${killerLabel}|${weaponLabel}|${headTag}|${kHpVal}|${secLeft}`;
        if (_hudCache.respKey !== cardKey) {
          _hudCache.respKey = cardKey;
          const banner = $("respawnBanner");
          const kEl = $("respawnKillerMeta");
          const hpEl = $("respawnKillerHp");
          const tEl = $("respawnTimerText");
          const fEl = $("respawnProgressFill");
          if (kEl && hpEl && tEl && fEl) {
            kEl.textContent = `BỊ HẠ BỞI ${killerLabel} • ${weaponLabel}${headTag}`;
            hpEl.textContent = kHpVal !== null ? `Máu địch còn lại: ${kHpVal} / 100 HP` : "";
            tEl.textContent = `HỒI SINH SAU ${secLeft}s`;
            fEl.style.width = `${pct}%`;
          } else {
            banner.textContent = `Bị hạ bởi ${killerLabel} — Hồi sinh sau ${secLeft}s`;
          }
        }
      }
      const enemyColorId = settings && settings.get ? settings.get().enemyHighlightColor : "red";
      const topPlayer =
        currentMode === "TDM"
          ? null
          : lastPlayers.slice().sort((a, b) => b.kills - a.kills)[0] || null;
      const topView = resolveTopScoreboardView({
        currentMode,
        meTeam,
        teamScores,
        topKills: topPlayer ? topPlayer.kills : 0,
        topName: topPlayer ? topPlayer.name : "-",
        killLimit,
        clockText: formatClock(timeLeftSec),
        enemyColor: enemyColorId,
      });

      if (_hudCache.scA !== topView.leftScore) { _hudCache.scA = topView.leftScore; $("scA").textContent = topView.leftScore; }
      if (_hudCache.scB !== topView.rightScore) { _hudCache.scB = topView.rightScore; $("scB").textContent = topView.rightScore; }
      if (_hudCache.pvpMeta !== topView.metaText) { _hudCache.pvpMeta = topView.metaText; $("pvpMeta").textContent = topView.metaText; }
      if (_hudCache.pvpLeftLabel !== topView.leftLabel) {
        _hudCache.pvpLeftLabel = topView.leftLabel;
        const lblL = $("pvpLeftLabel");
        if (lblL) lblL.textContent = topView.leftLabel;
      }
      if (_hudCache.pvpRightLabel !== topView.rightLabel) {
        _hudCache.pvpRightLabel = topView.rightLabel;
        const lblR = $("pvpRightLabel");
        if (lblR) lblR.textContent = topView.rightLabel;
      }
      if (_hudCache.pvpLeftColor !== topView.leftColor) {
        _hudCache.pvpLeftColor = topView.leftColor;
        const wL = $("pvpLeftWrap");
        if (wL) wL.style.color = topView.leftColor;
        $("scA").style.color = topView.leftColor;
      }
      if (_hudCache.pvpRightColor !== topView.rightColor) {
        _hudCache.pvpRightColor = topView.rightColor;
        const wR = $("pvpRightWrap");
        if (wR) wR.style.color = topView.rightColor;
        $("scB").style.color = topView.rightColor;
      }
    } else if (_hudCache.respDisp !== "none") {
      _hudCache.respDisp = "none";
      $("respawnBanner").style.display = "none";
    }
  }

  function setHitmarker(modeOrHeadshot) {
    hm = 1;
    const node = $("hm");
    if (!node) return;
    if (modeOrHeadshot === "shield") {
      node.style.borderColor = "#5ce1ff";
      node.style.borderWidth = "3px";
      node.classList.add("hmShield");
      return;
    }
    node.classList.remove("hmShield");
    const headshot = modeOrHeadshot === true || modeOrHeadshot === "head";
    node.style.borderColor = headshot ? "#ff3b3b" : "var(--amber)";
    node.style.borderWidth = headshot ? "3px" : "2px";
  }

  function stepShieldVisuals(nowMs) {
    const { engineMode, activeState, meAlive, meProtState } = getHudState();
    const isPvpOrBots = engineMode === "lan" || engineMode === "bots";
    const vig = $("shieldVignette");
    const pBar = $("spawnProtectBar");
    const active = isPvpOrBots && activeState === "play" && meAlive && meProtState && meProtState.active;
    if (!active) {
      if (vig && vig.style.opacity !== "0") vig.style.opacity = "0";
      if (pBar) pBar.classList.remove("blinkPhaseOn");
      return;
    }
    const blink = computeProtectionBlinkState(nowMs / 1000, meProtState);
    if (vig) {
      const targetOp = blink.blinkOn ? (0.28 + 0.42 * blink.intensity).toFixed(3) : "0.06";
      if (vig.style.opacity !== targetOp) vig.style.opacity = targetOp;
    }
    if (pBar) {
      pBar.classList.toggle("blinkPhaseOn", blink.blinkOn);
    }
  }

  function showKillAlert(text, color = "#ff4747") {
    const node = $("killAlert");
    node.textContent = text;
    node.style.color = color;
    node.style.opacity = "1";
    killAlertT = 1.6;
  }

  function spawnKillMedalParticles(fxType, accentHex, count = 22) {
    killMedalParticles.length = 0;
    const cx = 160;
    const cy = 110;
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35;
      const spd = 75 + Math.random() * 145;
      killMedalParticles.push({
        x: cx + Math.cos(ang) * 18,
        y: cy + Math.sin(ang) * 18,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - (fxType === "embers" ? 32 : 0),
        life: 0,
        maxLife: 0.48 + Math.random() * 0.34,
        size: fxType === "gold_stars" ? 3.4 + Math.random() * 2.5 : 2.1 + Math.random() * 2.1,
        color: i % 3 === 0 ? "#ffffff" : accentHex,
        fxType,
      });
    }
  }

  function stepKillMedalCanvas(dt) {
    const canvas = $("killMedalFxCanvas");
    if (!canvas || typeof canvas.getContext !== "function") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (let i = killMedalParticles.length - 1; i >= 0; i--) {
      const p = killMedalParticles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        killMedalParticles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.94;
      p.vy = p.vy * 0.94 + (p.fxType === "embers" ? -42 : 48) * dt;
      const alpha = Math.max(0, 1 - p.life / p.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.strokeStyle = p.color;
      if (p.fxType === "lightning") {
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx * 0.055 + (Math.random() - 0.5) * 8, p.y - p.vy * 0.055 + (Math.random() - 0.5) * 8);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (0.5 + 0.5 * alpha), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  function clearKillMedal() {
    killMedalT = 0;
    killMedalExpiresAt = 0;
    killMedalParticles.length = 0;
    const stage = $("killMedalStage");
    if (stage) {
      stage.classList.remove("active", "kmAnim", "kmTierAce");
    }
    const canvas = $("killMedalFxCanvas");
    if (canvas && typeof canvas.getContext === "function") {
      const ctx = canvas.getContext("2d");
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  function showKillMedal(medalEv) {
    if (!medalEv) return;
    const stage = $("killMedalStage");
    if (!stage) return;
    const { engineMode } = getHudState();
    stage.classList.toggle("soloOffset", engineMode === "solo");
    stage.style.setProperty("--km-accent", medalEv.accentHex || "#f3c14b");
    stage.style.setProperty("--km-glow", medalEv.glowHex || "rgba(243, 193, 75, 0.72)");
    stage.style.setProperty("--km-size", `${medalEv.badgeSizePx || 126}px`);

    const img = $("killMedalImg");
    if (img && medalEv.assetUrl) img.src = medalEv.assetUrl;
    const titleEl = $("killMedalTitle");
    if (titleEl) titleEl.textContent = medalEv.title || "";
    const subEl = $("killMedalSub");
    if (subEl) subEl.textContent = medalEv.subtitle || "";

    stage.classList.add("active");
    stage.classList.toggle("kmTierAce", medalEv.tierKey === "ace");
    stage.classList.remove("kmAnim");
    void stage.offsetWidth;
    stage.classList.add("kmAnim");

    killMedalT = medalEv.tierKey === "ace" ? 3.2 : 2.55;
    killMedalComboMax = medalEv.comboWindowMs || 8000;
    killMedalExpiresAt = medalEv.expiresAt || performance.now() + killMedalComboMax;
    const fill = $("killMedalComboFill");
    if (fill) fill.style.transform = "scaleX(1)";
    spawnKillMedalParticles(medalEv.fxType || "sparks", medalEv.accentHex || "#f3c14b", 18 + (medalEv.tier || 1) * 4);
  }

  function stepTransientFeedback(dt) {
    if (hm > 0) {
      hm = Math.max(0, hm - dt * 5);
      $("hm").style.opacity = hm;
    }
    if (dmgV > 0) {
      dmgV = Math.max(0, dmgV - dt * 1.6);
      $("dmg").style.opacity = dmgV;
    }
    if (killAlertT > 0) {
      killAlertT -= dt;
      if (killAlertT <= 0) $("killAlert").style.opacity = "0";
    }
    if (killMedalParticles.length > 0) {
      stepKillMedalCanvas(dt);
    }
    if (killMedalT > 0) {
      killMedalT -= dt;
      const fill = $("killMedalComboFill");
      if (fill && killMedalExpiresAt > 0) {
        const ratio = Math.max(0, Math.min(1, (killMedalExpiresAt - performance.now()) / killMedalComboMax));
        fill.style.transform = `scaleX(${ratio.toFixed(3)})`;
      }
      if (killMedalT <= 0) {
        clearKillMedal();
      }
    }
  }

  function getActiveEnemyPreset() {
    const colorId = settings && settings.get ? settings.get().enemyHighlightColor : "red";
    return getEnemyHighlightPreset(colorId);
  }

  function getLocalPlayerId() {
    const st = getHudState();
    return st && st.localPlayerId ? st.localPlayerId : net.playerId;
  }

  function resolveRelativeHex(targetTeam, targetId = null) {
    if (targetId && targetId === getLocalPlayerId()) return "#f0b429";
    const { currentMode, meTeam } = getHudState();
    const rel = resolvePlayerRelation({ currentMode, meTeam, targetTeam });
    return rel === "ally" ? ALLY_IFF_META.markerHex : getActiveEnemyPreset().hex;
  }

  function pushKillfeed(ev) {
    const kf = $("killfeed");
    const row = el("div", "kfRow");
    const kMeta = TEAM_META[ev.killerTeam] || TEAM_META.FFA;
    const vMeta = TEAM_META[ev.victimTeam] || TEAM_META.FFA;
    const kSpan = el("span", "", `${kMeta.symbol} ${ev.killer}`);
    kSpan.style.color = resolveRelativeHex(ev.killerTeam, ev.killerId);
    const wTag = ev.weapon || "M416";
    const mid = el("span", "", ev.head ? ` [HEADSHOT • ${wTag}] ` : ` [${wTag}] `);
    mid.style.color = ev.head ? getActiveEnemyPreset().hex : "#cfd8df";
    mid.style.fontWeight = "700";
    const vSpan = el("span", "", `${vMeta.symbol} ${ev.victim}`);
    vSpan.style.color = resolveRelativeHex(ev.victimTeam, ev.victimId);
    row.append(kSpan, mid, vSpan);
    kf.prepend(row);
    while (kf.children.length > 5) kf.lastChild.remove();
    setTimeout(() => row.remove(), 5500);
  }

  function pushHudChat(ev) {
    const log = $("hudChatLog");
    const line = el("div", "hudChatRow");
    const meta = TEAM_META[ev.team] || TEAM_META.FFA;
    const who = el("b", "", `${meta.symbol} ${ev.from}: `);
    who.style.color = resolveRelativeHex(ev.team, ev.playerId || ev.fromId);
    line.append(who, el("span", "", ev.text));
    log.append(line);
    while (log.children.length > 6) log.firstChild.remove();
    setTimeout(() => line.remove(), 7000);
  }

  function renderScoreboardTable() {
    const { lastPlayers, currentMode, meTeam, killLimit, timeLeftSec } = getHudState();
    const tbody = $("sbBody");
    tbody.textContent = "";
    const rows = lastPlayers.slice().sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || b.headshots - a.headshots);
    const enemyHex = getActiveEnemyPreset().hex;
    const mePid = getLocalPlayerId();
    for (const p of rows) {
      const tr = document.createElement("tr");
      const isMe = p.id === mePid;
      if (isMe) tr.style.background = "rgba(240, 180, 41, 0.14)";
      const meta = TEAM_META[p.team] || TEAM_META.FFA;
      const rel = resolvePlayerRelation({ currentMode, meTeam, targetTeam: p.team });
      const teamLabel =
        currentMode === "TDM"
          ? `${meta.symbol} ${rel === "ally" ? "Đội bạn" : "Đội địch"}`
          : `${meta.symbol} ${isMe ? "Bạn" : "Địch"}`;
      const tdTeam = el("td", "", teamLabel);
      tdTeam.style.color = isMe ? "#f0b429" : rel === "ally" ? ALLY_IFF_META.markerHex : enemyHex;
      tr.append(
        el("td", "", p.name + (isMe ? " (Bạn)" : "")),
        tdTeam,
        el("td", "", String(p.kills)),
        el("td", "", String(p.deaths)),
        el("td", "", String(p.headshots)),
        el("td", "", p.alive ? "Sống" : "Hồi sinh"),
      );
      tbody.append(tr);
    }
    $("sbTitle").textContent = `${currentMode === "FFA" ? "Đấu Đơn (FFA)" : "Đấu Đội (TDM)"} — Mục tiêu ${killLimit} mạng (Còn ${formatClock(timeLeftSec)})`;
  }

  function updateRadarAndCrosshair(nowMs) {
    const {
      engineMode,
      remotePlayers,
      currentMode,
      meTeam,
      activeCollision,
      ground,
      solid,
      P,
      yaw,
    } = getHudState();

    if (engineMode !== "lan" && engineMode !== "bots") {
      if (_crossEnemyHover) {
        _crossEnemyHover = false;
        $("cross").classList.remove("targetEnemy");
      }
      return;
    }

    // Throttle both enemy hover raycast & 2D minimap redraw cleanly to 20Hz (zero per-frame raycast cost, skip while scoped)
    if (nowMs - _lastRadarDrawMs < 50) return;
    _lastRadarDrawMs = nowMs;

    const scopeEl = $("sniperScope");
    const isScopedView = Boolean(scopeEl && scopeEl.style.display === "block");
    if (isScopedView) {
      if (_crossEnemyHover) {
        _crossEnemyHover = false;
        $("cross").classList.remove("targetEnemy");
      }
    } else {
      _radarEnemyMeshes.length = 0;
      for (const av of remotePlayers.values()) {
        if (!av.alive) continue;
        if (currentMode === "TDM" && av.team === meTeam) continue;
        for (let i = 0; i < av.hitMeshes.length; i++) _radarEnemyMeshes.push(av.hitMeshes[i]);
      }
      ray.far = 160;
      ray.setFromCamera({ x: 0, y: 0 }, cam);
      let hover = null;
      if (activeCollision) {
        const targetHit = _radarEnemyMeshes.length ? ray.intersectObjects(_radarEnemyMeshes, false)[0] : null;
        const worldHit = activeCollision.raycastShot(
          ray.ray.origin.x,
          ray.ray.origin.y,
          ray.ray.origin.z,
          ray.ray.direction.x,
          ray.ray.direction.y,
          ray.ray.direction.z,
          ray.far,
        );
        if (targetHit && (!worldHit || targetHit.distance <= worldHit.dist)) {
          hover = targetHit;
        }
      } else {
        _radarAllTargets.length = 0;
        if (ground) _radarAllTargets.push(ground);
        for (let i = 0; i < solid.length; i++) _radarAllTargets.push(solid[i]);
        for (let i = 0; i < _radarEnemyMeshes.length; i++) _radarAllTargets.push(_radarEnemyMeshes[i]);
        hover = ray.intersectObjects(_radarAllTargets, false)[0];
      }
      const nextEnemyHover = Boolean(hover && hover.object.userData.hitTarget);
      if (nextEnemyHover !== _crossEnemyHover) {
        _crossEnemyHover = nextEnemyHover;
        $("cross").classList.toggle("targetEnemy", nextEnemyHover);
      }
    }

    const canvas = $("radarCanvas");
    if (!canvas) return;
    const g = canvas.getContext("2d");
    const cx = 62, cy = 62, range = 45, scale = 54 / range;
    g.clearRect(0, 0, 124, 124);
    g.strokeStyle = "rgba(180,210,230,0.16)";
    g.beginPath(); g.arc(cx, cy, 27, 0, Math.PI * 2); g.stroke();

    const sn = Math.sin(yaw), cs = Math.cos(yaw);
    const enemyHex = getActiveEnemyPreset().hex;
    for (const av of remotePlayers.values()) {
      if (!av.alive) continue;
      const isTeammate = resolvePlayerRelation({ currentMode, meTeam, targetTeam: av.team }) === "ally";
      if (!isTeammate && nowMs > av.radarBlipUntil) continue;
      const dx = av.container.position.x - P.x;
      const dz = av.container.position.z - P.z;
      const rx = dx * cs - dz * sn;
      const rz = dx * sn + dz * cs;
      let px = cx + rx * scale;
      let py = cy + rz * scale;
      const d = Math.hypot(px - cx, py - cy);
      if (d > 54) {
        px = cx + ((px - cx) / d) * 54;
        py = cy + ((py - cy) / d) * 54;
      }
      if (isTeammate) {
        // Directional blue arrow showing exact facing direction of teammate (PUBG/Valorant style)
        const relAngle = yaw - (Number.isFinite(av.yaw) ? av.yaw : av.container.rotation.y || 0);
        g.save();
        g.translate(px, py);
        g.rotate(relAngle);
        g.fillStyle = ALLY_IFF_META.markerHex;
        g.strokeStyle = "rgba(4, 10, 18, 0.9)";
        g.lineWidth = 1.2;
        g.beginPath();
        g.moveTo(0, -5.6);
        g.lineTo(-4.0, 4.2);
        g.lineTo(0, 2.2);
        g.lineTo(4.0, 4.2);
        g.closePath();
        g.fill();
        g.stroke();
        g.restore();
      } else {
        // Enemy gunshot radar blip synced to selected IFF color
        g.fillStyle = enemyHex;
        g.beginPath();
        g.arc(px, py, 3.8, 0, Math.PI * 2);
        g.fill();
      }
    }

    g.fillStyle = "#f0b429";
    g.beginPath();
    g.moveTo(cx, cy - 6);
    g.lineTo(cx - 4.5, cy + 4.5);
    g.lineTo(cx + 4.5, cy + 4.5);
    g.closePath();
    g.fill();
  }

  function samplePerfStats(totalCalls, totalTris) {
    perfFrameCount++;
    const nowPerf = performance.now();
    const dtPerf = nowPerf - perfLastSampleMs;
    if (dtPerf >= 500) {
      const fps = Math.round((perfFrameCount * 1000) / dtPerf);
      const frameMs = +(dtPerf / Math.max(1, perfFrameCount)).toFixed(1);
      const programs = R.info && R.info.programs ? R.info.programs.length : 0;
      perfStats = { fps, frameMs, calls: totalCalls, triangles: totalTris, programs };
      perfFrameCount = 0;
      perfLastSampleMs = nowPerf;
      if (perfHudVisible) {
        const elPerf = $("perfHud");
        if (elPerf) {
          elPerf.textContent =
            `FPS: ${fps} (${frameMs} ms) • ${getActiveQualityLabel()}\n` +
            `Calls: ${totalCalls} | Tris: ${totalTris.toLocaleString("en-US")} | Prog: ${programs}`;
        }
      }
    }
  }

  function openChat() {
    chatOpen = true;
    input.setTextFocusBlocked(true);
    if (document.pointerLockElement === R.domElement) document.exitPointerLock();
    $("hudChatInput").style.display = "block";
    $("hudChatInput").focus();
  }

  return {
    hud,
    setHitmarker,
    stepShieldVisuals,
    triggerDamageVignette: () => { dmgV = 1; },
    showKillAlert,
    showKillMedal,
    clearKillMedal,
    stepTransientFeedback,
    pushKillfeed,
    pushHudChat,
    renderScoreboardTable,
    updateRadarAndCrosshair,
    syncPerfHudVisibility,
    samplePerfStats,
    getPerfStats: () => ({ ...perfStats, visible: perfHudVisible }),
    showPauseOverlay,
    onPointerLockChanged,
    onPointerUnlocked,
    onPointerLockFailed,
    openChat,
    isChatOpen: () => chatOpen,
    setChatOpen: (v) => { chatOpen = Boolean(v); },
    isControlActive: () => input.active || testLocked,
    setTestLocked: (v) => { testLocked = Boolean(v); },
  };
}

