# Elimination Medals (Truy Kích Top-Center FX) & Python Esports Announcer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Integrate the 7 Elimination Medals (`ONE_KILL.png` .. `SIX_KILL.png`, `ACE_KILL.png`) as an instant-upgrading Truy Kích / CrossFire top-center HUD showcase with tier-matched shockwaves/particles/sheen, backed by an 8-second combo + Team-Wipe ACE tracker across LAN/Bots/Solo and a Python-synthesized & DSP-mastered deep baritone announcer voice pack (`sound/medals/*.mp3`).

**Architecture:** Convert the 7 `512×512 RGBA` PNGs into clean, edge-feathered transparent WebP assets under `public/assets/medal_*_kill.webp` (lowercase to satisfy `server/index.js` `PUBLIC_ASSET_RE`) and synthesize 8 mastered `.mp3` announcer clips into `sound/medals/*.mp3` via Python (`edge-tts` neural male baritone + `numpy`/`scipy`/`ffmpeg` trailer sub-bass, saturation, combat stingers, and arena reverb, with `libespeak-ng` offline fallback). Implement a dependency-free streak state machine and WebAudio instant-interrupt voice player in `public/js/kill_medals.js`, render the top-center `#killMedalStage` (Slam-In + `<canvas>` particles + sheen + victim/headshot ribbon + 8s combo bar) via `public/js/hud_ui.js`, and wire kill/death/reset hooks in `public/js/game.js` and `public/js/combat.js`.

**Tech Stack:** Python 3 (`Pillow`, `numpy`, `scipy`, `edge-tts`, `ffmpeg`), WebAudio API, HTML5 Canvas/CSS3 Keyframes, Three.js FPS HUD, Node.js v22 (`node:test`), `esbuild`, Playwright (`chrome`).

## Global Constraints

- **Server Static Route Compatibility:** Asset filenames in `public/assets/` MUST be lowercase `[a-z0-9_]+.webp` (`medal_1_kill.webp` .. `medal_6_kill.webp`, `medal_ace_kill.webp`) to match `PUBLIC_ASSET_RE` in `server/index.js:27`. Audio filenames in `sound/medals/` MUST be `[a-zA-Z0-9_]+.mp3` (`kill_first_blood.mp3`, `kill_1.mp3` .. `kill_6.mp3`, `kill_ace.mp3`) to match `SOUND_ASSET_RE` in `server/index.js:29`.
- **Unobstructed Crosshair:** `#killMedalStage` MUST sit centered at the top of the screen (`left: 50%; top: 62px` below `#pvpTop`, or `top: 24px` in Solo mode) with `pointer-events: none` and bottom edge well above `40%` viewport height so center aiming (`50%`) is never blocked.
- **Combo & ACE Rules:** `8000ms` rolling combo window per kill; player death or match reset clears the streak; `1..6` kills map to `ONE_KILL..SIX_KILL`; `7+` combo kills OR eliminating every unique member of the enemy team (`>= 3` enemies) in one active combo triggers `ACE_KILL`. First kill of a match uses `"FIRST BLOOD"` voice/title on `ONE_KILL`.
- **Instant Upgrade:** Rapid multi-kills immediately override the active medal animation and fade-cut (`35ms`) the previous announcer voice to the new higher-tier callout.
- **Bundle Rebuild:** Must run `node scripts/build_client.mjs --skip-glb` and `node scripts/build_static.mjs` so `public/dist/` and `dist-static/` serve the updated JS/CSS/assets/sounds.

---

### Task 1: Medal WebP Asset Pipeline & Python Esports Announcer Voice Generator

**Files:**
- Create: `scripts/prepare_kill_medals.py`
- Create: `scripts/gen_kill_voices.py`
- Create: `public/assets/medal_1_kill.webp` .. `public/assets/medal_6_kill.webp`, `public/assets/medal_ace_kill.webp`
- Create: `sound/medals/kill_first_blood.mp3`, `sound/medals/kill_1.mp3` .. `sound/medals/kill_6.mp3`, `sound/medals/kill_ace.mp3`
- Create: `model/tests/test_kill_medals_and_voices.py`

**Interfaces:**
- Consumes: `/home/dev_ntd/Documents/FPS/{ONE,TWO,THREE,FOUR,FIVE,SIX,ACE}_KILL.png`
- Produces:
  - `public/assets/medal_{1,2,3,4,5,6,ace}_kill.webp` (`512×512` RGBA lossless/high-quality WebP with clean transparent border)
  - `sound/medals/kill_{first_blood,1,2,3,4,5,6,ace}.mp3` (`44.1kHz` stereo MP3 mastered to `-1 dBFS`)

- [ ] **Step 1: Write failing asset & audio verification test `model/tests/test_kill_medals_and_voices.py`**

```python
import os
import subprocess
import unittest
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MEDAL_FILES = [
    "medal_1_kill.webp",
    "medal_2_kill.webp",
    "medal_3_kill.webp",
    "medal_4_kill.webp",
    "medal_5_kill.webp",
    "medal_6_kill.webp",
    "medal_ace_kill.webp",
]
VOICE_FILES = [
    "kill_first_blood.mp3",
    "kill_1.mp3",
    "kill_2.mp3",
    "kill_3.mp3",
    "kill_4.mp3",
    "kill_5.mp3",
    "kill_6.mp3",
    "kill_ace.mp3",
]


class TestKillMedalsAndVoices(unittest.TestCase):
    def test_medal_webp_assets_exist_with_alpha(self):
        assets_dir = os.path.join(ROOT, "public", "assets")
        for name in MEDAL_FILES:
            path = os.path.join(assets_dir, name)
            self.assertTrue(os.path.isfile(path), f"Missing medal WebP: {path}")
            with Image.open(path) as im:
                self.assertEqual(im.size, (512, 512))
                rgba = im.convert("RGBA")
                self.assertEqual(rgba.getpixel((0, 0))[3], 0, f"{name} corner must be transparent")
                alpha_min, alpha_max = rgba.getchannel("A").getextrema()
                self.assertEqual(alpha_min, 0)
                self.assertGreater(alpha_max, 240)

    def test_announcer_mp3_files_exist_and_decode_cleanly(self):
        medals_sound_dir = os.path.join(ROOT, "sound", "medals")
        for name in VOICE_FILES:
            path = os.path.join(medals_sound_dir, name)
            self.assertTrue(os.path.isfile(path), f"Missing voice MP3: {path}")
            self.assertGreater(os.path.getsize(path), 8_000, f"Voice MP3 suspiciously small: {name}")
            probe = subprocess.run(
                ["ffmpeg", "-v", "error", "-i", path, "-f", "null", "-"],
                capture_output=True,
                text=True,
            )
            self.assertEqual(probe.returncode, 0, f"ffmpeg failed decoding {name}: {probe.stderr}")


if __name__ == "__main__":
    unittest.main()
```

- [ ] **Step 2: Run test to verify it fails**

Run: `python3 -m unittest model/tests/test_kill_medals_and_voices.py`
Expected: FAIL (`Missing medal WebP`).

- [ ] **Step 3: Implement `scripts/prepare_kill_medals.py` and generate `public/assets/medal_*_kill.webp`**

Read each source PNG (`ONE_KILL.png` .. `ACE_KILL.png`), apply a smooth 10px radial/edge alpha feather near the `512×512` outer border (`x < 10` or `x > 501` or `y < 10` or `y > 501`) plus remove ultra-faint near-white/grey isolated border dust (`alpha < 18` → `0`) while preserving 100% of the emblem interior, and save WebP (`quality=92, method=6`) to `public/assets/medal_{1..6,ace}_kill.webp`.

- [ ] **Step 4: Implement `scripts/gen_kill_voices.py` and generate `sound/medals/*.mp3`**

Install `edge-tts` via `pip3 install --user edge-tts` if not yet installed (with automatic `ctypes` `libespeak-ng.so.1` fallback). Synthesize deep baritone commander lines (`en-US-ChristopherNeural`, rate `-6%`, pitch `-14Hz`..`-8Hz`):
- `kill_first_blood`: `"First Blood!"` (tier 1+)
- `kill_1`: `"Enemy Down!"` (tier 1)
- `kill_2`: `"Double Kill!"` (tier 2)
- `kill_3`: `"Triple Kill!"` (tier 3)
- `kill_4`: `"Multi Kill!"` (tier 4)
- `kill_5`: `"Ultra Kill!"` (tier 5)
- `kill_6`: `"Monster Kill!"` (tier 6)
- `kill_ace`: `"ACE! Team Wipe!"` (tier 7)

Apply `numpy` + `scipy.signal` DSP mastering per tier:
1. Sub-harmonic chest layer (low-passed octave-down reinforcement at `75–135Hz`) + presence shelf (`2.8–4.8kHz`) + warm soft-clip saturation (`np.tanh(x * drive)`).
2. Tier-escalating synthesized cinematic combat stinger mixed underneath (`t=0.00s` impact transient + sub-bass boom + metallic power chord / lightning crackle on `kill_6` / epic brass-fifth horn + war-drum slam on `kill_ace`).
3. Stereo slapback + multi-tap arena hall reverb (wider & longer decay from `0.22s` on `kill_1` up to `0.65s` on `kill_ace`) and brickwall peak normalization (`-1.0 dBFS`), encoded via `ffmpeg` (`-b:a 128k -ar 44100`) to `sound/medals/*.mp3`.

- [ ] **Step 5: Run Python verification test**

Run: `python3 -m unittest model/tests/test_kill_medals_and_voices.py`
Expected: PASS (`2/2` tests OK).

---

### Task 2: Kill-Streak & ACE State Machine + Instant-Interrupt Voice Bank (`public/js/kill_medals.js`)

**Files:**
- Create: `public/js/kill_medals.js`
- Create: `server/tests/test_kill_medals.mjs`

**Interfaces:**
- Produces from `public/js/kill_medals.js`:
  - `MEDAL_TIERS`: frozen lookup `{ 1..6, ace }` with `{ key, tier, title, assetUrl, voiceKey, accentHex, glowHex, badgeSizePx, fxType }`.
  - `createKillStreakTracker({ comboWindowMs = 8000 })`:
    - `registerKill({ nowMs, victimId = null, victimName = "", headshot = false, weaponId = "m416", enemyTeamIds = null, matchFirstBloodAvailable = false })` → returns `{ tierKey, tier, streakCount, isFirstBlood, isTeamWipe, title, subtitle, assetUrl, voiceKey, accentHex, glowHex, badgeSizePx, fxType, comboWindowMs, expiresAt }`.
    - `claimExternalFirstBlood()`: marks match First Blood as already taken if another player gets the first kill of the match.
    - `onDeath()`: resets `streakCount = 0` and clears `wipedVictimIds`.
    - `resetMatch()`: resets streak AND `firstBloodClaimed = false`.
    - `getActiveComboProgress(nowMs)`: returns `0..1` remaining combo bar ratio.
  - `createMedalVoicePlayer({ getAudioContext, fetchFn })`:
    - `preloadAll()`
    - `playMedalVoice(voiceKey, tier)` (fades out any active voice source over `35ms` before starting the new voice + subtle WebAudio sub/metallic transient punch)
    - `stopActiveVoice()`

- [ ] **Step 1: Write failing Node unit tests in `server/tests/test_kill_medals.mjs`**

Test:
1. First kill of match emits `ONE_KILL` with `isFirstBlood: true`, `voiceKey: "kill_first_blood"`, `title: "FIRST BLOOD"`; subsequent `1`-kill after combo expiry emits `isFirstBlood: false`, `voiceKey: "kill_1"`, `title: "ENEMY DOWN"`.
2. Kills within `8000ms` escalate `1 -> 2 (DOUBLE KILL) -> 3 (TRIPLE KILL) -> 4 (MULTI KILL) -> 5 (ULTRA KILL) -> 6 (MONSTER KILL) -> 7 (ACE • TEAM WIPE)` and refresh `expiresAt`.
3. Kill after `> 8000ms` resets back to `ONE_KILL`.
4. `onDeath()` immediately resets streak to `0`; `claimExternalFirstBlood()` prevents local player from getting `"FIRST BLOOD"` on a later kill.
5. Wiping all unique `enemyTeamIds` (`["b1", "b2", "b3", "b4"]`) within an active 4-kill combo immediately upgrades to `tierKey: "ace"` (`ACE_KILL`, `isTeamWipe: true`, `voiceKey: "kill_ace"`).
6. `createMedalVoicePlayer` stops the previous `AudioBufferSourceNode` immediately when a higher multi-kill voice plays right after.

- [ ] **Step 2: Run test to verify failure**

Run: `node --test server/tests/test_kill_medals.mjs`
Expected: FAIL (`Cannot find module '../../public/js/kill_medals.js'`).

- [ ] **Step 3: Implement `public/js/kill_medals.js`**

Write clean, zero-DOM-dependency ES module implementing `MEDAL_TIERS`, `createKillStreakTracker`, and `createMedalVoicePlayer`.

- [ ] **Step 4: Run test to verify pass**

Run: `node --test server/tests/test_kill_medals.mjs`
Expected: PASS.

---

### Task 3: Top-Center Truy Kích Medal HUD, Canvas FX & Game Mode Wiring

**Files:**
- Modify: `public/FPS.html` (add `#killMedalStage` inside `#hud` + inline CSS parity)
- Modify: `public/css/fps.css` (add `#killMedalStage`, Slam-In keyframes, shockwave rings, metallic sheen sweep, tier glow variables, Solo top offset)
- Modify: `public/js/audio_engine.js` (mount `medalVoicePlayer = createMedalVoicePlayer(...)` and expose `playMedalVoice`, `stopMedalVoice`)
- Modify: `public/js/hud_ui.js` (implement `showKillMedal(medalEv)` + `<canvas id="killMedalFxCanvas">` spark/ember/lightning/star burst loop + live 8s combo timer bar + `clearKillMedal()`)
- Modify: `public/js/combat.js` (invoke `onLocalKill` callback when a Solo drone is destroyed, passing headshot if drone eye hit)
- Modify: `public/js/game.js` (instantiate `killStreak = createKillStreakTracker({ comboWindowMs: 8000 })`, wire `handleUnifiedKillEvent` for LAN & Bots, wire `onLocalKill` for Solo, reset on death & match start/stop, and expose `getLastKillMedal` / `triggerTestKillMedal` on `game.getState()` for E2E testing)

**Interfaces:**
- Consumes: `createKillStreakTracker`, `createMedalVoicePlayer` from `/js/kill_medals.js`.
- Produces:
  - `#killMedalStage` DOM structure:
    ```html
    <div id="killMedalStage" aria-hidden="true">
      <div id="killMedalEdgeFlash"></div>
      <div class="kmCore">
        <canvas id="killMedalFxCanvas" width="320" height="220"></canvas>
        <div class="kmShockRing kmRingA"></div>
        <div class="kmShockRing kmRingB"></div>
        <div class="kmBadgeWrap" id="killMedalBadgeWrap">
          <img id="killMedalImg" alt="" decoding="async" />
        </div>
        <div class="kmTitle" id="killMedalTitle"></div>
        <div class="kmSub" id="killMedalSub"></div>
        <div class="kmComboBar"><div class="kmComboFill" id="killMedalComboFill"></div></div>
      </div>
    </div>
    ```
  - `hudUi.showKillMedal(medalEv)` restarts CSS slam animation cleanly (via class toggle + `void wrap.offsetWidth`), spawns tier-matched canvas particles (`sparks` / `embers` / `lightning` / `gold_stars`), updates title/subtitle (`⚡ HEADSHOT • <victim>` or `HẠ GỤC • <victim>`), and animates `#killMedalComboFill` smoothly across the active display & combo window.

- [ ] **Step 1: Add `#killMedalStage` HTML and Truy Kích CSS animations to `public/FPS.html` and `public/css/fps.css`**

- Top-center placement: `position: absolute; left: 50%; top: 62px; transform: translateX(-50%); pointer-events: none; z-index: 18;` (and `#killMedalStage.soloOffset { top: 22px; }` when `#pvpTop` is hidden in Solo).
- `@keyframes kmSlamIn`: `0% { opacity: 0; transform: scale(2.18) translateY(-14px); filter: brightness(2.1); } 58% { opacity: 1; transform: scale(0.92) translateY(2px); filter: brightness(1.3); } 80% { transform: scale(1.05); } 100% { opacity: 1; transform: scale(1); filter: brightness(1); }`.
- Diagonal metallic sheen sweep `@keyframes kmSheenSweep` across `.kmBadgeWrap::after` and dual shockwave expansion `@keyframes kmShockExpand` on `.kmRingA` / `.kmRingB`.

- [ ] **Step 2: Wire `medalVoice` in `public/js/audio_engine.js` and `showKillMedal` / `clearKillMedal` in `public/js/hud_ui.js`**

- Preload images (`/assets/medal_*_kill.webp`) once HUD initializes so the first kill renders with zero image pop-in.
- Preload MP3 buffers once WebAudio `initAudio()` runs.

- [ ] **Step 3: Wire Solo, Practice Bots, and LAN PvP kill/death/reset hooks in `public/js/combat.js` and `public/js/game.js`**

- In `combat.js` (`hurtDrone`): pass hit `part` (or boolean `isEye`) so destroying a drone invokes `onLocalKill({ victimId: `drone-${d.id || localShotSeq}`, victimName: "Drone Tuần Tra", headshot: Boolean(isHead), weaponId })`.
- In `game.js` (`handleUnifiedKillEvent`):
  - If `ev.killerId !== localId`: call `killStreak.claimExternalFirstBlood()`.
  - If `ev.killerId === localId`: collect `enemyTeamIds` from `lastPlayers` when `currentMode === "TDM"` (`p.team !== meTeam`), call `const medalEv = killStreak.registerKill(...)`, call `hudUi.showKillMedal(medalEv)` and `audioEngine.playMedalVoice(medalEv.voiceKey, medalEv.tier)`. (Do NOT call old `hudUi.showKillAlert("HẠ GỤC ...")` on local kills so center crosshair stays clean; keep `showKillAlert` for death & spawn-shield alerts!).
  - If `ev.victimId === localId`: call `killStreak.onDeath()` and `hudUi.clearKillMedal()`.
  - On `startSolo`, `startBotMatch`, `startLanMatch`, `stopEngine`: call `killStreak.resetMatch()`, `hudUi.clearKillMedal()`, and `audioEngine.stopMedalVoice()`.

- [ ] **Step 4: Run syntax check and all Node unit tests**

Run:
```bash
node --check public/js/kill_medals.js public/js/audio_engine.js public/js/hud_ui.js public/js/combat.js public/js/game.js
node --test server/tests/test_kill_medals.mjs server/tests/test_tpp_camera.mjs server/tests/test_server_hitreg_anticheat.mjs server/tests/test_weapon_rule_modes.mjs server/tests/test_knife_combat.mjs server/tests/test_lan_v2.js
```
Expected: ALL pass.

---

### Task 4: Rebuild Bundles (`public/dist/` + `dist-static/`) & Run Playwright Chrome E2E Verification

**Files:**
- Rebuild: `public/dist/*`, `dist-static/*`
- Create: `server/tests/verify_kill_medals_e2e.py`

- [ ] **Step 1: Rebuild client & static bundles**

Run:
```bash
node scripts/build_client.mjs --skip-glb
node scripts/build_static.mjs
```

- [ ] **Step 2: Create and run `server/tests/verify_kill_medals_e2e.py` on headless Chrome**

Verify against a live `server/index.js` instance:
1. HTTP `GET` returns `200` for all 7 `/assets/medal_*_kill.webp` and all 8 `/sound/medals/*.mp3`.
2. In-game kill chain `1 -> 2 -> 3 -> 4 -> 5 -> 6 -> 7 (ACE)` updates `#killMedalStage` immediately at top-center (`boundingBox.y < 140`, `centerX` within `±8px` of viewport center `640`, bottom well above crosshair `360`), loads each `512×512` WebP (`naturalWidth === 512`), displays `"FIRST BLOOD"` -> `"DOUBLE KILL"` -> ... -> `"ACE • TEAM WIPE"`, and resets cleanly on death.
3. Zero console/page/network errors.

- [ ] **Step 3: Verify running server on `127.0.0.1:3000` serves the new bundle & update `agents/context.md`**

