#!/usr/bin/env python3
"""Headless Playwright WebGL verification & visual capture for Bio Lab 01 ("Phòng Thí Nghiệm" - Map 3)."""

from __future__ import annotations

import argparse
import json
import os
import socket
import subprocess
import tempfile
import time
from typing import Any

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

from verify_e2e_suite import THREE_INIT_HOOK_JS, launch_browser

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))

GL_SWITCH_HOOK_JS = """
(() => {
  const stats = { compileShader: 0, linkProgram: 0, texImage2D: 0, generateMipmap: 0 };
  window.__glStats = stats;
  window.__resetGlStats = () => {
    stats.compileShader = 0;
    stats.linkProgram = 0;
    stats.texImage2D = 0;
    stats.generateMipmap = 0;
  };
  const wrapProto = (Proto) => {
    if (!Proto) return;
    for (const key of ["compileShader", "linkProgram", "generateMipmap", "texImage2D"]) {
      const orig = Proto[key];
      if (typeof orig !== "function" || orig.__bioWrapped) continue;
      const wrapped = function (...args) {
        stats[key]++;
        return orig.apply(this, args);
      };
      wrapped.__bioWrapped = true;
      Proto[key] = wrapped;
    }
  };
  wrapProto(window.WebGLRenderingContext && window.WebGLRenderingContext.prototype);
  wrapProto(window.WebGL2RenderingContext && window.WebGL2RenderingContext.prototype);
})();
"""


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _img_luma(path: str) -> float:
    arr = np.asarray(Image.open(path).convert("RGB"), dtype=np.float32)
    return float((0.2126 * arr[:, :, 0] + 0.7152 * arr[:, :, 1] + 0.0722 * arr[:, :, 2]).mean())


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out-dir", default=os.path.join(tempfile.gettempdir(), "biolab_e2e_out"))
    parser.add_argument("--write-thumb", action="store_true", help="Write 960x600 hero WebP thumbnail to public/assets/")
    args = parser.parse_args()
    out_dir = os.path.abspath(args.out_dir)
    os.makedirs(out_dir, exist_ok=True)

    port = _find_free_port()
    proc = subprocess.Popen(
        ["node", "server/index.js", "--host", "127.0.0.1", "--port", str(port)],
        cwd=REPO_ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    time.sleep(1.0)

    errors: list[str] = []
    report: dict[str, Any] = {"port": port, "out_dir": out_dir}
    try:
        base_url = f"http://127.0.0.1:{port}/FPS.html?map=biolab"
        with sync_playwright() as p:
            browser, launcher_used = launch_browser(p)
            report["launcher"] = launcher_used
            ctx = browser.new_context(viewport={"width": 1280, "height": 720})
            page = ctx.new_page()

            page.on("pageerror", lambda err: errors.append(f"pageerror: {err}"))
            page.on(
                "console",
                lambda msg: errors.append(f"console.{msg.type}: {msg.text}")
                if msg.type == "error"
                else None,
            )
            page.on(
                "response",
                lambda res: errors.append(f"http {res.status}: {res.url}")
                if res.status >= 400 and "favicon" not in res.url
                else None,
            )

            page.add_init_script(THREE_INIT_HOOK_JS)
            page.add_init_script(GL_SWITCH_HOOK_JS)
            page.goto(base_url, wait_until="domcontentloaded", timeout=30000)
            page.wait_for_function(
                "() => window.__fpsReady === true && window.__biolabMapLoaded === true",
                timeout=35000,
            )
            page.wait_for_timeout(400)

            # 1. Verify Lobby Interior Orbit + 3-map cards
            lobby_before = page.evaluate("() => window.__fpsApp.game.getState().getLobbyViewState()")
            page.wait_for_function(
                f"() => window.__fpsApp.game.getState().getLobbyViewState().orbitAngle !== {lobby_before['orbitAngle']}",
                timeout=8000,
            )
            page.screenshot(path=os.path.join(out_dir, "01_lobby_home.png"))

            # Verify 3 map cards visible on Practice Survival & Bot setup views (wait opacity===1 after transition)
            page.click("#btnModePractice")
            page.wait_for_function("() => getComputedStyle(document.getElementById('lobbyPracticeView')).opacity === '1'")
            page.click("#btnPracticeSurvival")
            page.wait_for_function("() => getComputedStyle(document.getElementById('lobbySurvivalView')).opacity === '1'")
            card_count = page.evaluate("() => document.querySelectorAll('#practiceMapGrid .mapThumbCard').length")
            assert card_count >= 3, f"Expected >= 3 practice map cards, got {card_count}"
            page.screenshot(path=os.path.join(out_dir, "02_lobby_3cards.png"))

            # 2. Enter Solo mode on Bio Lab 01 (hero South Atrium view matching reference image)
            page.click("#btnSoloMode")
            page.wait_for_function(
                "() => window.__fpsApp.game.getState().activeState === 'play' && window.__fpsApp.game.getState().getMapInfo().mapId === 'biolab'",
                timeout=10000,
            )
            page.wait_for_timeout(250)
            page.screenshot(path=os.path.join(out_dir, "03_solo_south_low.png"))

            # 3. Verify Low -> High quality switch preserves invariant shaders (0 compileShader / 0 linkProgram)
            q_metrics = page.evaluate(
                """async () => {
                  const sel = document.getElementById("setGraphicsQuality");
                  const st = window.__fpsApp.game.getState();
                  window.__resetGlStats();
                  sel.value = "high";
                  sel.dispatchEvent(new Event("change", { bubbles: true }));
                  await st.waitForQualityApply();
                  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))));
                  return { gl: { ...window.__glStats }, q: st.getGraphicsQuality() };
                }"""
            )
            report["low_to_high"] = q_metrics
            assert q_metrics["q"]["effectiveTier"] == "high"
            assert q_metrics["q"]["shadowMapEnabled"] is True
            assert q_metrics["gl"]["compileShader"] == 0, f"Unexpected shader recompile: {q_metrics}"
            assert q_metrics["gl"]["linkProgram"] == 0, f"Unexpected program relink: {q_metrics}"

            # 4. Capture multi-angle architectural renders in High (multi-source shadows active)
            # 4a) Hero South Atrium looking NW toward Reactor + BIO LAB 01 + SERVER ROOM + CATWALK
            page.evaluate(
                """() => {
                  const st = window.__fpsApp.game.getState();
                  st.setPose(-1.2, 0.0, 12.6, -0.06, 0.05);
                }"""
            )
            page.wait_for_timeout(220)
            hero_path = os.path.join(out_dir, "04_hero_atrium_high.png")
            page.screenshot(path=hero_path)

            if args.write_thumb:
                page.evaluate("() => { const h = document.getElementById('hud'); if (h) h.style.visibility = 'hidden'; }")
                page.wait_for_timeout(80)
                thumb_src = os.path.join(out_dir, "hero_thumb_clean.png")
                page.screenshot(path=thumb_src)
                page.evaluate("() => { const h = document.getElementById('hud'); if (h) h.style.visibility = ''; }")
                im = Image.open(thumb_src).convert("RGB")
                w, h = im.size
                cw = int(h * 1.6)
                left = max(0, (w - cw) // 2)
                lanczos = getattr(Image, "Resampling", Image).LANCZOS
                thumb = im.crop((left, 0, left + cw, h)).resize((960, 600), lanczos)
                thumb_out = os.path.join(REPO_ROOT, "public", "assets", "map_biolab_thumb.webp")
                thumb.save(thumb_out, "WEBP", quality=88)
                report["thumb_written"] = thumb_out

            # 4b) West BIO LAB 01 Wing (Cyan stasis pods + desks + doorway shadows)
            page.evaluate("() => window.__fpsApp.game.getState().setPose(-12.2, 0.0, 5.2, 1.18, 0.02)")
            page.wait_for_timeout(180)
            page.screenshot(path=os.path.join(out_dir, "05_biolab_wing.png"))

            # 4c) East SERVER ROOM Wing (Red/Cyan server rack LEDs + doorway cool spill)
            page.evaluate("() => window.__fpsApp.game.getState().setPose(12.2, 0.0, 5.2, -1.18, 0.02)")
            page.wait_for_timeout(180)
            page.screenshot(path=os.path.join(out_dir, "06_server_wing.png"))

            # 4d) Standing elevated ON 2nd-floor CATWALK South bridge (y=3.80m) looking across Reactor
            page.evaluate("() => window.__fpsApp.game.getState().setPose(-6.8, 3.80, 4.0, -1.02, -0.14)")
            page.wait_for_timeout(180)
            page.screenshot(path=os.path.join(out_dir, "07_catwalk_upper.png"))

            # 5. Start Bot Match on biolab and verify active TDM bots + footsteps + HUD
            page.evaluate("() => window.__fpsApp.game.startBotMatch({ mode: 'TDM', mapId: 'biolab', difficulty: 'medium', botCount: 5 })")
            page.wait_for_function(
                "() => window.__fpsApp.game.getState().engineMode === 'bots' && window.__fpsApp.game.getState().activeState === 'play'",
                timeout=10000,
            )
            page.wait_for_timeout(600)
            bot_state = page.evaluate(
                """() => {
                  const st = window.__fpsApp.game.getState();
                  const snap = st.getBotMatch().buildSnapshot(performance.now());
                  return { players: snap.players.length, map: st.getMapInfo().mapId, pos: st.P };
                }"""
            )
            assert bot_state["map"] == "biolab" and bot_state["players"] == 6, f"Unexpected bot match state: {bot_state}"
            report["bot_match"] = bot_state
            page.screenshot(path=os.path.join(out_dir, "08_bot_match.png"))

            luma_hero = _img_luma(hero_path)
            luma_catwalk = _img_luma(os.path.join(out_dir, "07_catwalk_upper.png"))
            report["luma"] = {"hero": round(luma_hero, 2), "catwalk": round(luma_catwalk, 2)}
            assert luma_hero > 12.0, f"Hero Atrium frame too dark (luma={luma_hero})"
            assert luma_catwalk > 12.0, f"Catwalk frame too dark (luma={luma_catwalk})"

            report["errors"] = errors
            report_path = os.path.join(out_dir, "report.json")
            with open(report_path, "w", encoding="utf-8") as f:
                json.dump(report, f, indent=2)
            print(json.dumps(report, indent=2))
            assert not errors, f"Runtime browser/HTTP errors detected: {errors}"
            browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
