#!/usr/bin/env python3
"""E2E test: Optional Sniper (AWM + Knife) and Knife-Only weapon rules in Bot mode."""

from __future__ import annotations

import os
import socket
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from playwright.sync_api import sync_playwright
from verify_e2e_suite import (
    THREE_INIT_HOOK_JS,
    ensure_combat_locked,
    launch_browser,
    wait_frames,
)


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _launch_bot_with_rule(page, url: str, rule: str) -> None:
    page.goto(url, wait_until="domcontentloaded")
    page.wait_for_function("() => window.__fpsReady === true", timeout=20_000)
    page.click("#btnModePractice")
    page.click("#btnPracticeBots")
    page.click(f'[data-bot-weapon-rule="{rule}"]')
    page.click("#btnBotStart")
    page.wait_for_function("() => window.__fpsApp && window.__fpsApp.game.getState().activeState === 'play'", timeout=20_000)
    wait_frames(page, 6)
    ensure_combat_locked(page)


def main() -> int:
    port = _find_free_port()
    proc = subprocess.Popen(
        ["node", "server/index.js", "--host", "127.0.0.1", "--port", str(port)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    time.sleep(1.0)
    url = f"http://127.0.0.1:{port}/FPS.html"
    try:
        with sync_playwright() as p:
            browser, launcher = launch_browser(p)
            ctx = browser.new_context(viewport={"width": 1280, "height": 720})
            ctx.add_init_script(THREE_INIT_HOOK_JS)
            page = ctx.new_page()
            errors: list[str] = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

            # 1. SNIPER rule (AWM + Knife only)
            _launch_bot_with_rule(page, url, "SNIPER")
            st1 = page.evaluate("""() => ({
              w: window.__fpsApp.game.getState().getWeapons(),
              p1: document.getElementById('slotPill1').style.display,
              p2: document.getElementById('slotPill2').style.display,
              p3: document.getElementById('slotPill3').style.display,
              p4: document.getElementById('slotPill4').style.display,
            })""")
            assert st1["w"]["weaponRule"] == "SNIPER", f"st1={st1}"
            assert st1["w"]["activeWeaponId"] == "sniper", f"st1={st1}"
            assert st1["p1"] == "none" and st1["p2"] == "none", f"st1={st1}"
            assert st1["p3"] != "none" and st1["p4"] != "none"

            page.keyboard.press("Digit1")
            wait_frames(page, 2)
            assert page.evaluate("() => window.__fpsApp.game.getState().getWeapons().activeWeaponId") == "sniper"
            page.keyboard.press("Digit4")
            wait_frames(page, 2)
            assert page.evaluate("() => window.__fpsApp.game.getState().getWeapons().activeWeaponId") == "knife"
            page.keyboard.press("Digit3")
            wait_frames(page, 2)
            assert page.evaluate("() => window.__fpsApp.game.getState().getWeapons().activeWeaponId") == "sniper"

            # 2. KNIFE rule (Knife only)
            _launch_bot_with_rule(page, url, "KNIFE")
            st2 = page.evaluate("""() => ({
              w: window.__fpsApp.game.getState().getWeapons(),
              p1: document.getElementById('slotPill1').style.display,
              p2: document.getElementById('slotPill2').style.display,
              p3: document.getElementById('slotPill3').style.display,
              p4: document.getElementById('slotPill4').style.display,
            })""")
            assert st2["w"]["weaponRule"] == "KNIFE"
            assert st2["w"]["activeWeaponId"] == "knife"
            assert st2["p1"] == "none" and st2["p2"] == "none" and st2["p3"] == "none"
            assert st2["p4"] != "none"

            for key in ("Digit1", "Digit2", "Digit3"):
                page.keyboard.press(key)
                wait_frames(page, 2)
                assert page.evaluate("() => window.__fpsApp.game.getState().getWeapons().activeWeaponId") == "knife"

            assert not errors, f"Console/Page errors: {errors}"
            print("verify_weapon_rules_e2e PASSED:", launcher)
            ctx.close()
            browser.close()
        return 0
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    raise SystemExit(main())

