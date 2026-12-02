#!/usr/bin/env python3
"""Headless Playwright WebGL verification & visual capture for Map 4 Khu Sa Mạc ("desert")."""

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
      if (typeof orig !== "function" || orig.__desWrapped) continue;
      const wrapped = function (...args) {
        stats[key]++;
        return orig.apply(this, args);
      };
      wrapped.__desWrapped = true;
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


def _hide_ui_and_gun(page, hide: bool) -> None:
    page.evaluate(
        """(hide) => {
          const h = document.getElementById('hud');
          if (h) h.style.visibility = hide ? 'hidden' : '';
          const l = document.getElementById('screenLobby');
          if (l) l.style.display = hide ? 'none' : 'grid';
          const v = document.getElementById('vignette');
          if (v) v.style.visibility = hide ? 'hidden' : '';
        }""",
        hide,
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--out-dir",
        default=os.path.join(tempfile.gettempdir(), "desert_e2e_out"),
    )
    parser.add_argument("--write-thumb", action="store_true", help="Write 960x600 hero WebP thumbnail to public/assets/")
    args = parser.parse_args()
    out_dir = os.path.abspath(args.out_dir)
    os.makedirs(out_dir, exist_ok=True)

    # Seed a temporary tiny valid webp if thumb doesn't exist yet so first page load gets 0 HTTP 404s
    thumb_out = os.path.join(REPO_ROOT, "public", "assets", "map_desert_thumb.webp")
    if args.write_thumb and not os.path.exists(thumb_out):
        Image.new("RGB", (16, 10), (200, 152, 102)).save(thumb_out, "WEBP", quality=80)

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
        base_url = f"http://127.0.0.1:{port}/FPS.html?map=desert"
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
                "() => window.__fpsReady === true && window.__desertMapLoaded === true",
                timeout=45000,
            )
            page.wait_for_timeout(450)

            # 1. Switch to High quality & assert 0 shader recompile / 0 program relink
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
            report["quality_switch"] = q_metrics
            assert q_metrics["q"]["effectiveTier"] == "high"
            assert q_metrics["gl"]["compileShader"] == 0, f"Unexpected shader recompile: {q_metrics}"
            assert q_metrics["gl"]["linkProgram"] == 0, f"Unexpected program relink: {q_metrics}"

            # 2. Clean elevated Overview Vista matching user's concept angle (SW looking NE over Pit, Catwalks, Bridge, Adobe, Bunker)
            _hide_ui_and_gun(page, True)
            page.evaluate(
                """() => {
                  const st = window.__fpsApp.game.getState();
                  // Position at SW cliff overlook (-26, 21.8, 30.5) looking NE toward (2, 2.8, -3)
                  // Three.js camera looks down -Z; yaw = atan2(-dx, -dz), pitch = atan2(dy, horiz)
                  const dx = 2 - (-26), dy = 2.8 - 23.6, dz = -3 - 30.5;
                  const yaw = Math.atan2(-dx, -dz);
                  const pitch = Math.atan2(dy, Math.hypot(dx, dz));
                  st.setPose(-26.0, 21.8, 30.5, yaw, pitch);
                }"""
            )
            page.wait_for_timeout(320)
            hero_path = os.path.join(out_dir, "01_overview_hero.png")
            page.screenshot(path=hero_path)

            if args.write_thumb:
                im = Image.open(hero_path).convert("RGB")
                w, h = im.size
                cw = int(h * 1.6)
                left = max(0, (w - cw) // 2)
                lanczos = getattr(Image, "Resampling", Image).LANCZOS
                thumb = im.crop((left, 0, left + cw, h)).resize((960, 600), lanczos)
                thumb.save(thumb_out, "WEBP", quality=88)
                report["thumb_written"] = thumb_out

            # 3. Inside Central Pit looking up at Catwalks, Suspension Bridge, Containers & Watchtowers
            page.evaluate(
                """() => {
                  const st = window.__fpsApp.game.getState();
                  const dx = 6.0 - (-7.5), dy = 4.6 - 1.84, dz = -4.0 - 5.2;
                  st.setPose(-7.5, 0.0, 5.2, Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz)));
                }"""
            )
            page.wait_for_timeout(240)
            pit_path = os.path.join(out_dir, "02_pit_catwalks.png")
            page.screenshot(path=pit_path)

            # 4. Concrete Bunker Upper Terrace (y=7.6m) looking West across Suspension Bridge & Adobe Village
            page.evaluate(
                """() => {
                  const st = window.__fpsApp.game.getState();
                  const dx = -24.0 - 25.0, dy = 5.0 - 9.44, dz = 0.0 - 2.0;
                  st.setPose(25.0, 7.6, 2.0, Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz)));
                }"""
            )
            page.wait_for_timeout(240)
            page.screenshot(path=os.path.join(out_dir, "03_bunker_terrace.png"))

            # 5. Inside South-West Carved Rock-Arch Tunnel (y=0.0m) looking East toward Wooden Bridge
            page.evaluate(
                """() => {
                  const st = window.__fpsApp.game.getState();
                  const dx = 10.0 - (-16.5), dy = 1.9 - 1.84, dz = 26.0 - 26.0;
                  st.setPose(-16.5, 0.0, 26.0, Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz)));
                }"""
            )
            page.wait_for_timeout(240)
            tunnel_path = os.path.join(out_dir, "04_south_tunnel.png")
            page.screenshot(path=tunnel_path)

            # 6. Canyon Cliff Triplanar Close-Up & North Pass Radar + Cliff Outposts
            page.evaluate(
                """() => {
                  const st = window.__fpsApp.game.getState();
                  const dx = -12.0 - (-18.0), dy = 11.5 - 6.04, dz = -34.0 - (-17.5);
                  st.setPose(-18.0, 4.2, -17.5, Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz)));
                }"""
            )
            page.wait_for_timeout(240)
            page.screenshot(path=os.path.join(out_dir, "05_cliff_triplanar.png"))

            # 7. 3D Waiting Room Showcase on Desert Ring Road (y = 4.2m)
            page.evaluate(
                """() => {
                  window.__fpsApp.game.getState().setRoomPreviewState({ active: true, mapId: 'desert', characterId: 'swat' });
                }"""
            )
            page.wait_for_timeout(300)
            page.screenshot(path=os.path.join(out_dir, "06_room_showcase.png"))
            page.evaluate("() => window.__fpsApp.game.getState().setRoomPreviewState({ active: false })")
            _hide_ui_and_gun(page, False)

            # 8. Verify 4-card Lobby Practice Map Selector (refresh thumbnail src cache-buster)
            page.evaluate(
                """() => {
                  document.querySelectorAll('img[src*="map_desert_thumb.webp"]').forEach((img) => {
                    img.src = '/assets/map_desert_thumb.webp?v=' + Date.now();
                  });
                }"""
            )
            page.click("#btnModePractice")
            page.wait_for_function("() => getComputedStyle(document.getElementById('lobbyPracticeView')).opacity === '1'")
            page.click("#btnPracticeSurvival")
            page.wait_for_function("() => getComputedStyle(document.getElementById('lobbySurvivalView')).opacity === '1'")
            card_count = page.evaluate("() => document.querySelectorAll('#practiceMapGrid .mapThumbCard').length")
            assert card_count == 4, f"Expected 4 practice map cards, got {card_count}"
            page.wait_for_timeout(260)
            page.screenshot(path=os.path.join(out_dir, "07_lobby_4cards.png"))

            # 9. Active TDM Bot Match on Khu Sa Mạc (hide lobby screen cleanly just like button flow)
            page.evaluate(
                """() => {
                  const l = document.getElementById('screenLobby');
                  if (l) l.style.display = 'none';
                  window.__fpsApp.game.startBotMatch({ mode: 'TDM', mapId: 'desert', difficulty: 'medium', botCount: 5 });
                }"""
            )
            page.wait_for_function(
                "() => window.__fpsApp.game.getState().engineMode === 'bots' && window.__fpsApp.game.getState().activeState === 'play'",
                timeout=12000,
            )
            page.wait_for_timeout(650)
            bot_state = page.evaluate(
                """() => {
                  const st = window.__fpsApp.game.getState();
                  const snap = st.getBotMatch().buildSnapshot(performance.now());
                  return { players: snap.players.length, map: st.getMapInfo().mapId, pos: { x: st.P.x, y: st.P.y, z: st.P.z } };
                }"""
            )
            assert bot_state["map"] == "desert" and bot_state["players"] == 6, f"Unexpected bot state: {bot_state}"
            report["bot_match"] = bot_state
            page.screenshot(path=os.path.join(out_dir, "08_bot_match_tdm.png"))

            report["luma"] = {
                "overview": round(_img_luma(hero_path), 2),
                "pit": round(_img_luma(pit_path), 2),
                "tunnel": round(_img_luma(tunnel_path), 2),
            }
            assert report["luma"]["overview"] > 30.0, f"Overview frame too dark: {report['luma']}"
            assert report["luma"]["pit"] > 20.0, f"Pit frame too dark: {report['luma']}"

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
