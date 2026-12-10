import test from "node:test";
import assert from "node:assert/strict";
import { BOT_MAP_BRIEFING_META, getBotMapBriefingMeta } from "../../public/js/lobby_utils.js";

test("getBotMapBriefingMeta returns complete Tactical Briefing metadata for all 4 maps", () => {
  for (const id of ["military", "harbor", "biolab", "desert", "subway"]) {
    const meta = getBotMapBriefingMeta(id);
    assert.equal(meta.id, id);
    assert.ok(meta.title.length > 0);
    assert.ok(meta.weatherTag.length > 0);
    assert.ok(meta.desc.length > 0);
    assert.ok(meta.rangeTag.length > 0);
    assert.ok(meta.sightTag.length > 0);
    assert.equal(meta.backdropUrl, `/assets/map_${id}_backdrop.webp`);
    assert.ok(["dust", "rain", "scanline", "sand"].includes(meta.weatherFx));
  }
  assert.equal(getBotMapBriefingMeta("unknown").id, "military");
  assert.equal(Object.keys(BOT_MAP_BRIEFING_META).length, 5);
});

