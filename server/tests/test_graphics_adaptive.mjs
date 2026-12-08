import test from "node:test";
import assert from "node:assert/strict";
import { createAdaptiveFpsGuard, QUALITY_PRESETS } from "../../public/js/graphics_quality.js";

test("AdaptiveFpsGuard steps down on sustained >18ms frames and recovers on <13.5ms", () => {
  const guard = createAdaptiveFpsGuard({ basePreset: QUALITY_PRESETS.medium });
  assert.equal(guard.getState().scaleLevel, 0);
  assert.equal(guard.getState().pixelRatioMultiplier, 1.0);

  for (let i = 0; i < 60; i++) guard.update(22.0);
  const down = guard.getState();
  assert.ok(down.scaleLevel >= 1);
  assert.ok(down.pixelRatioMultiplier < 1.0);
  assert.ok(down.shadowIntervalBoost >= 2);

  for (let i = 0; i < 160; i++) guard.update(10.0);
  const up = guard.getState();
  assert.equal(up.scaleLevel, 0);
  assert.equal(up.pixelRatioMultiplier, 1.0);
});

test("AdaptiveFpsGuard ignores invalid or extreme spike dtMs and resets cleanly", () => {
  const guard = createAdaptiveFpsGuard({ basePreset: QUALITY_PRESETS.high });
  guard.update(NaN);
  guard.update(-5);
  guard.update(500);
  assert.equal(guard.getState().scaleLevel, 0);

  for (let i = 0; i < 60; i++) guard.update(24.0);
  assert.ok(guard.getState().scaleLevel >= 1);
  guard.reset(QUALITY_PRESETS.low);
  assert.equal(guard.getState().scaleLevel, 0);
  assert.equal(guard.getState().pixelRatioMultiplier, 1.0);
});

