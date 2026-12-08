import test from "node:test";
import assert from "node:assert/strict";
import {
  MEDAL_TIERS,
  createKillStreakTracker,
  createMedalVoicePlayer,
} from "../../public/js/kill_medals.js";

test("MEDAL_TIERS exposes all 7 tiers with valid lowercase /assets & /sound URLs", () => {
  const keys = ["1", "2", "3", "4", "5", "6", "ace"];
  for (const k of keys) {
    const t = MEDAL_TIERS[k];
    assert.ok(t, `missing tier ${k}`);
    assert.match(t.assetUrl, /^\/assets\/medal_[a-z0-9_]+\.webp$/);
    assert.match(t.voiceKey, /^kill_[a-z0-9_]+$/);
    assert.ok(t.badgeSizePx >= 115 && t.badgeSizePx <= 165);
  }
});

test("First kill emits FIRST BLOOD; subsequent combo resets after >8s to ENEMY DOWN", () => {
  const tracker = createKillStreakTracker({ comboWindowMs: 8000 });
  const first = tracker.registerKill({ nowMs: 1000, victimId: "b1", victimName: "Bot 1", headshot: true });
  assert.equal(first.tierKey, "1");
  assert.equal(first.streakCount, 1);
  assert.equal(first.isFirstBlood, true);
  assert.equal(first.voiceKey, "kill_first_blood");
  assert.equal(first.title, "FIRST BLOOD");
  assert.match(first.subtitle, /HEADSHOT/i);

  // 9s later (>8000ms) -> combo expired -> back to tier 1 ENEMY DOWN (not First Blood)
  const second = tracker.registerKill({ nowMs: 10100, victimId: "b2", victimName: "Bot 2", headshot: false });
  assert.equal(second.tierKey, "1");
  assert.equal(second.streakCount, 1);
  assert.equal(second.isFirstBlood, false);
  assert.equal(second.voiceKey, "kill_1");
  assert.equal(second.title, "ENEMY DOWN");
});

test("Kills within 8000ms escalate 1 -> 2 -> 3 -> 4 -> 5 -> 6 -> ACE", () => {
  const tracker = createKillStreakTracker({ comboWindowMs: 8000 });
  const expected = [
    ["1", "FIRST BLOOD"],
    ["2", "DOUBLE KILL"],
    ["3", "TRIPLE KILL"],
    ["4", "MULTI KILL"],
    ["5", "ULTRA KILL"],
    ["6", "MONSTER KILL"],
    ["ace", "ACE • TEAM WIPE"],
  ];
  let t = 5000;
  for (let i = 0; i < expected.length; i++) {
    t += 1200;
    const res = tracker.registerKill({ nowMs: t, victimId: `v${i}`, victimName: `Enemy ${i}` });
    assert.equal(res.tierKey, expected[i][0]);
    assert.equal(res.title, expected[i][1]);
    assert.equal(res.streakCount, i + 1);
  }
});

test("onDeath resets combo and claimExternalFirstBlood prevents duplicate FIRST BLOOD", () => {
  const tracker = createKillStreakTracker({ comboWindowMs: 8000 });
  tracker.claimExternalFirstBlood();
  const k1 = tracker.registerKill({ nowMs: 2000, victimId: "e1", victimName: "Alpha" });
  assert.equal(k1.isFirstBlood, false);
  assert.equal(k1.voiceKey, "kill_1");

  const k2 = tracker.registerKill({ nowMs: 3500, victimId: "e2", victimName: "Bravo" });
  assert.equal(k2.tierKey, "2");

  tracker.onDeath();
  assert.equal(tracker.getActiveComboProgress(3600), 0);
  const afterDeath = tracker.registerKill({ nowMs: 4200, victimId: "e3", victimName: "Charlie" });
  assert.equal(afterDeath.tierKey, "1");
  assert.equal(afterDeath.streakCount, 1);
});

test("Eliminating every unique member of enemy team (>=3) in one combo triggers ACE Team Wipe", () => {
  const tracker = createKillStreakTracker({ comboWindowMs: 8000 });
  const enemies = ["b1", "b2", "b3", "b4"];
  let last = null;
  for (let i = 0; i < enemies.length; i++) {
    last = tracker.registerKill({
      nowMs: 1000 + i * 900,
      victimId: enemies[i],
      victimName: `Bot ${i}`,
      enemyTeamIds: enemies,
    });
  }
  assert.equal(last.tierKey, "ace");
  assert.equal(last.isTeamWipe, true);
  assert.equal(last.voiceKey, "kill_ace");
  assert.equal(last.assetUrl, "/assets/medal_ace_kill.webp");
});

test("createMedalVoicePlayer stops previous voice cleanly on rapid upgrade", async () => {
  const stopped = [];
  const started = [];
  const fakeAc = {
    state: "running",
    currentTime: 10.0,
    destination: {},
    createGain: () => ({
      gain: {
        value: 1,
        setValueAtTime() {},
        linearRampToValueAtTime() {},
        exponentialRampToValueAtTime() {},
      },
      connect() {},
    }),
    createOscillator: () => ({
      type: "sine",
      frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
      connect() {},
      start() {},
      stop() {},
    }),
    createBufferSource: () => {
      const id = started.length + 1;
      return {
        buffer: null,
        connect() {},
        start() { started.push(id); },
        stop() { stopped.push(id); },
        onended: null,
      };
    },
    decodeAudioData: async () => ({ duration: 1.4 }),
  };

  const player = createMedalVoicePlayer({
    getAudioContext: () => fakeAc,
    fetchFn: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(16) }),
  });

  await player.preloadAll();
  await player.playMedalVoice("kill_1", 1);
  await player.playMedalVoice("kill_2", 2);
  assert.equal(started.length, 2);
  assert.deepEqual(stopped, [1]);
});

