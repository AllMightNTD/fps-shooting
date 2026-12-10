/**
 * Pure helper utilities for the 3D Tactical Lobby & Bot Match setup controller.
 * Kept dependency-free so both browser ESM and Node tests can import directly.
 */

const VALID_LOBBY_VIEWS = new Set(["home", "practice", "survival", "bot", "lan"]);

/**
 * Filter room summaries by game mode ("FFA", "TDM", or "ALL").
 * @param {Array<object>} rooms
 * @param {string} modeFilter
 * @returns {Array<object>}
 */
export function filterRoomsByMode(rooms, modeFilter = "ALL") {
  const list = Array.isArray(rooms) ? rooms : [];
  if (modeFilter !== "FFA" && modeFilter !== "TDM") return list;
  return list.filter((r) => r && r.mode === modeFilter);
}

/**
 * Normalize lobby sub-view name to a supported state.
 * @param {string} viewName
 * @returns {"home" | "practice" | "survival" | "bot" | "lan"}
 */
export function normalizeLobbyView(viewName) {
  return VALID_LOBBY_VIEWS.has(viewName) ? viewName : "home";
}

/**
 * Summarize offline Bot match roster sizes cleanly for TDM (balanced NvN) and FFA.
 * @param {{ mode?: string, botCount?: number }} opts
 */
export function computeBotTeamSummary({ mode = "TDM", botCount = 15 } = {}) {
  const safeMode = mode === "FFA" ? "FFA" : "TDM";
  const raw = Number(botCount);
  let count = Number.isFinite(raw) ? Math.max(1, Math.min(17, Math.round(raw))) : 15;
  if (safeMode === "TDM" && count % 2 === 0) {
    count = count < 17 ? count + 1 : 15;
  }
  if (safeMode === "TDM") {
    const perSide = (count + 1) / 2;
    const allies = Math.max(0, perSide - 1);
    const enemies = count - allies;
    return {
      mode: "TDM",
      botCount: count,
      allies,
      enemies,
      totalPlayers: count + 1,
      teamLabel: `${perSide}v${perSide}`,
      summaryText: `${perSide}v${perSide} • Bạn + ${allies} Đồng đội vs ${enemies} Bot địch`,
    };
  }
  return {
    mode: "FFA",
    botCount: count,
    allies: 0,
    enemies: count,
    totalPlayers: count + 1,
    teamLabel: `${count + 1} Chiến binh`,
    summaryText: `Tự do • Bạn vs ${count} Bot SWAT`,
  };
}

export const BOT_MAP_BRIEFING_META = Object.freeze({
  military: Object.freeze({
    id: "military",
    title: "KHU QUÂN SỰ CŨ",
    weatherTag: "BAN NGÀY • NÚI ALPINE",
    desc: "Căn cứ đối xứng 5v5 • Tháp canh 4m, nhà kho, bãi container & góc bắn trung-xa.",
    rangeTag: "Cự ly: Trung bình - Xa",
    sightTag: "Tầm nhìn: Rộng",
    weatherFx: "dust",
    backdropUrl: "/assets/map_military_backdrop.webp",
  }),
  harbor: Object.freeze({
    id: "harbor",
    title: "BEFORE THE BREACH",
    weatherTag: "ĐÊM MƯA • ĐÈN SODIUM",
    desc: "Bến cảng container ẩm ướt giữa màn mưa • Góc khuất nhiều tầng & giao tranh cự ly gần.",
    rangeTag: "Cự ly: Gần - Trung bình",
    sightTag: "Tầm nhìn: Hạn chế (Mưa đêm)",
    weatherFx: "rain",
    backdropUrl: "/assets/map_harbor_backdrop.webp",
  }),
  biolab: Object.freeze({
    id: "biolab",
    title: "PHÒNG THÍ NGHIỆM",
    weatherTag: "HẦM NGẦM • ĐA NGUỒN",
    desc: "Bio Lab 01 đối xứng Bắc-Nam • Lò phản ứng trung tâm, cầu thang thép, Catwalk & Server Room.",
    rangeTag: "Cự ly: Gần - Cận chiến",
    sightTag: "Tầm nhìn: Hành lang chia tầng",
    weatherFx: "scanline",
    backdropUrl: "/assets/map_biolab_backdrop.webp",
  }),
  desert: Object.freeze({
    id: "desert",
    title: "KHU SA MẠC",
    weatherTag: "CANYON • 3 TẦNG",
    desc: "Hẻm đá đỏ rực nắng • Hố trũng trung tâm, cầu treo, làng Adobe, Boong-ke & hầm đá.",
    rangeTag: "Cự ly: Trung bình - Bắn tỉa",
    sightTag: "Tầm nhìn: Cao độ 3 tầng",
    weatherFx: "sand",
    backdropUrl: "/assets/map_desert_backdrop.webp",
  }),
  subway: Object.freeze({
    id: "subway",
    title: "GA TÀU ĐIỆN BỎ HOANG",
    weatherTag: "HẦM GA • 3 LÀN",
    desc: "Nhà ga ngầm 2 tầng • Đi xuyên toa & leo nóc tàu, quầy vé vỡ kính, cầu sắt & cửa cuốn chui.",
    rangeTag: "Cự ly: Cận chiến - Trung bình",
    sightTag: "Tầm nhìn: 3 làn & Cầu sắt tầng 2",
    weatherFx: "dust",
    backdropUrl: "/assets/map_subway_backdrop.webp",
  }),
});

export function getBotMapBriefingMeta(mapId) {
  return BOT_MAP_BRIEFING_META[mapId] || BOT_MAP_BRIEFING_META.military;
}
