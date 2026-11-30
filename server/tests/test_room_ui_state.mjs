import test from "node:test";
import assert from "node:assert/strict";

import {
  buildRoomRosterSlots,
  createRosterRowElement,
  formatCharacterTag,
  getRoomSizeOptions,
} from "../../public/js/room_utils.js";

test("buildRoomRosterSlots fills TDM teams and + TRONG placeholder slots cleanly", () => {
  const res = buildRoomRosterSlots({
    isTdm: true,
    maxPlayers: 10,
    players: [
      { id: "p1", nick: "PLAYER_1", team: "A", characterId: "swat", ready: true },
      { id: "p2", nick: "SHADOW_X", team: "B", characterId: "female", ready: false },
    ],
  });

  assert.equal(res.isTdm, true);
  assert.equal(res.perTeamCap, 5);
  assert.equal(res.teamACount, 1);
  assert.equal(res.teamBCount, 1);
  assert.equal(res.teamASlots.length, 5);
  assert.equal(res.teamBSlots.length, 5);
  assert.equal(res.teamASlots[0].empty, false);
  assert.equal(res.teamASlots[0].characterMeta.callsign, "VANGUARD");
  assert.equal(res.teamASlots[1].empty, true);
  assert.equal(res.teamBSlots[0].empty, false);
  assert.equal(res.teamBSlots[0].characterMeta.callsign, "VALKYRIE");
  assert.equal(res.teamBSlots[4].empty, true);
});

test("buildRoomRosterSlots handles FFA mode and invalid/overflow inputs safely", () => {
  const ffa = buildRoomRosterSlots({
    isTdm: false,
    maxPlayers: 6,
    players: [
      { id: "p1", nick: "A", characterId: "female" },
      { id: "p2", nick: "B", characterId: "unknown" },
    ],
  });
  assert.equal(ffa.isTdm, false);
  assert.equal(ffa.ffaSlots.length, 6);
  assert.equal(ffa.ffaSlots[0].characterMeta.callsign, "VALKYRIE");
  assert.equal(ffa.ffaSlots[1].characterMeta.callsign, "VANGUARD");
  assert.equal(ffa.ffaSlots[2].empty, true);

  // Unhappy path: null/garbage params degrade without NaN or throwing
  const safe = buildRoomRosterSlots({
    isTdm: true,
    maxPlayers: Number.NaN,
    players: null,
  });
  assert.equal(safe.perTeamCap, 5);
  assert.equal(safe.teamASlots.length, 5);
  assert.equal(safe.teamBSlots.length, 5);
  assert.equal(formatCharacterTag("female"), "VALKYRIE");
  assert.equal(formatCharacterTag("<script>"), "VANGUARD");
  assert.ok(getRoomSizeOptions("TDM").some((o) => o.maxPlayers === 10 && o.label === "5v5"));
  assert.ok(getRoomSizeOptions("FFA").some((o) => o.maxPlayers === 10 && o.label === "10"));
});

test("Waiting room roster renders safe mini-avatar <img> on occupied rows and keeps + TRONG clean", () => {
  const res = buildRoomRosterSlots({
    isTdm: true,
    maxPlayers: 6,
    players: [
      { id: "p1", name: "Linh 322", team: "A", characterId: "swat", ready: true, connected: true },
      { id: "p2", name: "Valk", team: "B", characterId: "female", ready: false, connected: true },
    ],
  });
  assert.ok(res.teamASlots[0].characterMeta.avatarPath.includes("/assets/avatar_swat.webp"));
  assert.ok(res.teamBSlots[0].characterMeta.avatarPath.includes("/assets/avatar_female.webp"));

  const makeMockNode = (tag) => ({
    tagName: tag.toUpperCase(),
    className: "",
    textContent: "",
    style: {},
    children: [],
    classList: {
      add(...cls) {
        for (const c of cls) this._parent.className = `${this._parent.className} ${c}`.trim();
      },
      _parent: null,
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
  });
  const fakeDoc = {
    createElement(tag) {
      const el = makeMockNode(tag);
      el.classList._parent = el;
      return el;
    },
  };
  const findByClass = (root, cls) => {
    const out = [];
    const walk = (n) => {
      if (!n || typeof n !== "object") return;
      if (typeof n.className === "string" && n.className.split(/\s+/).includes(cls)) out.push(n);
      if (Array.isArray(n.children)) for (const c of n.children) walk(c);
    };
    walk(root);
    return out;
  };

  const prevDoc = globalThis.document;
  globalThis.document = fakeDoc;
  try {
    const swatRow = createRosterRowElement({
      slot: res.teamASlots[0],
      isHostViewer: true,
      isTdm: true,
      hostId: "p1",
      myId: "p1",
      roomState: "WAITING",
      onKick: () => {},
    });
    const imgs = findByClass(swatRow, "rosterCharAvatar");
    assert.equal(imgs.length, 1);
    assert.equal(imgs[0].tagName, "IMG");
    assert.ok(imgs[0].src.includes("/assets/avatar_swat.webp"));
    assert.equal(imgs[0].width, 22);
    assert.equal(imgs[0].height, 22);

    const emptyRow = createRosterRowElement({
      slot: res.teamASlots[1],
      isHostViewer: true,
      isTdm: true,
      hostId: "p1",
      myId: "p1",
      roomState: "WAITING",
    });
    assert.equal(findByClass(emptyRow, "rosterCharAvatar").length, 0);
  } finally {
    globalThis.document = prevDoc;
  }
});
