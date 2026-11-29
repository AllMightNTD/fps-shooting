import test from "node:test";
import assert from "node:assert/strict";

import {
  buildRoomRosterSlots,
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
