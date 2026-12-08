import test from "node:test";
import assert from "node:assert/strict";
import {
  computeProneDiagonalYaw,
  computeJumpBlendProfile,
  computeTppStancePosture,
} from "../../public/js/tpp_camera.js";

test("Prone diagonal crawl computes bounded hip yaw for Z+W+A / Z+W+D and zero for pure Z+W / Z+S", () => {
  assert.equal(computeProneDiagonalYaw(1, 0), 0);
  assert.equal(computeProneDiagonalYaw(-1, 0), 0);
  const leftYaw = computeProneDiagonalYaw(1, -1);
  const rightYaw = computeProneDiagonalYaw(1, 1);
  assert.ok(leftYaw > 0.35 && leftYaw <= 0.60, `expected positive left crawl yaw, got ${leftYaw}`);
  assert.ok(rightYaw < -0.35 && rightYaw >= -0.60, `expected negative right crawl yaw, got ${rightYaw}`);
});

test("Jump blend splits standing jump (15/16) vs running jump (16/16)", () => {
  const standJump = computeJumpBlendProfile(0.2);
  const runJump = computeJumpBlendProfile(4.8);
  assert.equal(standJump.runWeight, 0);
  assert.equal(standJump.torsoLeanX, 0);
  assert.ok(runJump.runWeight >= 0.22 && runJump.runWeight <= 0.35);
  assert.ok(runJump.torsoLeanX < -0.10);
});

test("TPP stance posture separates Low-Ready carry (combatReady=0) vs High-Ready firing/aim stance (combatReady=1)", () => {
  const lowReady = computeTppStancePosture({ aimMode: "hip", shoulderSide: 1, combatReady: 0 });
  const firing = computeTppStancePosture({ aimMode: "hip", shoulderSide: 1, combatReady: 1 });
  const shoulderR = computeTppStancePosture({ aimMode: "shoulder", shoulderSide: 1, combatReady: 1 });
  const shoulderL = computeTppStancePosture({ aimMode: "shoulder", shoulderSide: -1, combatReady: 1 });
  const proneR = computeTppStancePosture({ aimMode: "shoulder", shoulderSide: 1, prone: true, combatReady: 1 });

  assert.ok(lowReady.weaponCarryDrop > 0.03, `expected Low-Ready carry drop, got ${lowReady.weaponCarryDrop}`);
  assert.ok(lowReady.weaponLowReadyPitch < -0.1, `expected Low-Ready downward pitch, got ${lowReady.weaponLowReadyPitch}`);
  assert.ok(lowReady.barrelConvergeWeight < 0.45);

  assert.ok(firing.weaponCarryDrop < 0.01);
  assert.ok(firing.barrelConvergeWeight >= 0.85);
  assert.ok(firing.torsoYaw < lowReady.torsoYaw, "firing blades torso tighter than Low-Ready carry");
  assert.ok(shoulderR.cheekWeld > lowReady.cheekWeld && shoulderR.cheekWeld >= 0.95);
  assert.ok(shoulderR.stockTuck > lowReady.stockTuck);
  assert.ok(shoulderL.headRoll * shoulderR.headRoll < 0, "shoulder swap flips head/cheek lean polarity");
  assert.ok(Math.abs(proneR.torsoYaw) < Math.abs(shoulderR.torsoYaw), "prone softens torso blading");
});
