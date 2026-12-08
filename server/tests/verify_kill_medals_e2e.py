#!/usr/bin/env python3
"""E2E test: Top-center Truy Kich Elimination Medals (1->6->ACE), WebP/MP3 HTTP serving, & death reset."""

from __future__ import annotations

import os
import socket
import subprocess
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(__file__))
from playwright.sync_api import sync_playwright
from verify_e2e_suite import (
    THREE_INIT_HOOK_JS,
    launch_browser,
    start_solo_session,
    wait_frames,
)


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def main() -> int:
    port = _find_free_port()
    proc = subprocess.Popen(
        ["node", "server/index.js", "--host", "127.0.0.1", "--port", str(port)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    time.sleep(1.0)
    base = f"http://127.0.0.1:{port}"
    url = f"{base}/FPS.html"
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        # 1. Verify all 7 WebP medals & 8 announcer MP3s return HTTP 200
        for name in [
            "medal_1_kill.webp",
            "medal_2_kill.webp",
            "medal_3_kill.webp",
            "medal_4_kill.webp",
            "medal_5_kill.webp",
            "medal_6_kill.webp",
            "medal_ace_kill.webp",
        ]:
            with opener.open(f"{base}/assets/{name}", timeout=5) as r:
                assert r.status == 200 and len(r.read()) > 10_000, f"Bad asset {name}"
        for v in [
            "kill_first_blood.mp3",
            "kill_1.mp3",
            "kill_2.mp3",
            "kill_3.mp3",
            "kill_4.mp3",
            "kill_5.mp3",
            "kill_6.mp3",
            "kill_ace.mp3",
        ]:
            with opener.open(f"{base}/sound/medals/{v}", timeout=5) as r:
                assert r.status == 200 and len(r.read()) > 8_000, f"Bad voice {v}"

        with sync_playwright() as p:
            browser, launcher = launch_browser(p)
            ctx = browser.new_context(viewport={"width": 1280, "height": 720})
            ctx.add_init_script(THREE_INIT_HOOK_JS)
            page = ctx.new_page()
            errors: list[str] = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

            start_solo_session(page, url)
            wait_frames(page, 3)

            expected_titles = [
                ("1", "FIRST BLOOD"),
                ("2", "DOUBLE KILL"),
                ("3", "TRIPLE KILL"),
                ("4", "MULTI KILL"),
                ("5", "ULTRA KILL"),
                ("6", "MONSTER KILL"),
                ("ace", "ACE • TEAM WIPE"),
            ]

            for idx, (exp_key, exp_title) in enumerate(expected_titles, start=1):
                res = page.evaluate(
                    "([i]) => window.__fpsApp.game.getState().triggerTestKillMedal({ victimId: 'e' + i, victimName: 'Target ' + i, headshot: i % 2 === 1, weaponId: 'm416' })",
                    [idx],
                )
                assert res["tierKey"] == exp_key, f"step {idx}: expected {exp_key}, got {res}"
                assert res["title"] == exp_title
                page.wait_for_function(
                    "([title]) => { const st = document.getElementById('killMedalStage'); const img = document.getElementById('killMedalImg'); return st && st.classList.contains('active') && document.getElementById('killMedalTitle').textContent === title && img && img.complete && img.naturalWidth === 512; }",
                    arg=[exp_title],
                    timeout=10_000,
                )
                box = page.locator("#killMedalStage").bounding_box()
                assert box is not None
                center_x = box["x"] + box["width"] * 0.5
                assert abs(center_x - 640.0) <= 10.0, f"Medal not horizontally centered: {center_x}"
                assert box["y"] < 100 and (box["y"] + box["height"]) < 310, f"Medal encroaches center crosshair (360): {box}"
                wait_frames(page, 2)

            # Death clears medal & resets streak
            page.evaluate("() => window.__fpsApp.game.getState().onLocalPlayerDeathForTest()")
            assert not page.locator("#killMedalStage").evaluate("el => el.classList.contains('active')")

            assert not errors, f"Console/Page errors: {errors}"
            print("verify_kill_medals_e2e PASSED:", launcher)
            ctx.close()
            browser.close()
        return 0
    except Exception as exc:
        print("ERRORS:", errors if "errors" in locals() else [], "EXC:", repr(exc))
        raise
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    raise SystemExit(main())
