#!/usr/bin/env python3
"""E2E test: TPP close framing, M416/Pistol RMB FPP ADS, Shoulder Aim hold, 16-state locomotion, & Bot TPP lock."""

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

            start_solo_session(page, url)
            wait_frames(page, 4)

            assert page.evaluate("() => window.__fpsApp.game.getState().getViewMode().viewMode") == "FPP"

            # 1. Press V -> TPP + close over-the-shoulder framing (~1.48m) + HUD tag
            page.keyboard.press("KeyV")
            page.wait_for_function(
                """() => {
                  const vm = window.__fpsApp.game.getState().getViewMode();
                  return vm.viewMode === "TPP" && vm.blendT > 0.9 && vm.currentDist > 1.3 && vm.currentDist < 1.65;
                }""",
                timeout=20_000,
            )
            tpp = page.evaluate("() => ({ vm: window.__fpsApp.game.getState().getViewMode(), badge: document.getElementById('postureBadge').textContent })")
            assert tpp["vm"]["camFov"] <= 66.0, f"expected 64 deg TPP FOV, got {tpp['vm']['camFov']}"
            assert "TPP" in tpp["badge"]

            # 1b. M416 quick RMB click in TPP -> FPP ADS (Holo sight visible, gunVisible=True, FOV ~50)
            page.mouse.click(640, 360, button="right")
            page.wait_for_function(
                """() => {
                  const g = window.__fpsApp.game.getState();
                  const vm = g.getViewMode();
                  const me = g.getMe();
                  return vm.tppAimMode === "ads" && vm.gunVisible === true && me.ads > 0.75 && vm.camFov <= 52.5;
                }""",
                timeout=20_000,
            )

            # Second RMB click -> exit back to TPP hipfire
            page.mouse.click(640, 360, button="right")
            page.wait_for_function(
                """() => {
                  const vm = window.__fpsApp.game.getState().getViewMode();
                  return vm.tppAimMode === "hip" && vm.gunVisible === false && vm.blendT > 0.85;
                }""",
                timeout=20_000,
            )

            # 1c. Switch to Pistol (Digit2) + quick RMB click -> FPP Iron Sight visible, then exit
            page.keyboard.press("Digit2")
            page.wait_for_function("() => window.__fpsApp.game.getState().getWeapons().activeWeaponId === 'pistol'", timeout=10_000)
            page.mouse.click(640, 360, button="right")
            page.wait_for_function(
                """() => {
                  const g = window.__fpsApp.game.getState();
                  const vm = g.getViewMode();
                  const me = g.getMe();
                  return vm.tppAimMode === "ads" && vm.gunVisible === true && me.ads > 0.75 && vm.camFov <= 58.0;
                }""",
                timeout=20_000,
            )
            page.mouse.click(640, 360, button="right")
            page.wait_for_function(
                "() => window.__fpsApp.game.getState().getViewMode().tppAimMode === 'hip'",
                timeout=15_000,
            )
            page.keyboard.press("Digit1")
            page.wait_for_function("() => window.__fpsApp.game.getState().getWeapons().activeWeaponId === 'm416'", timeout=10_000)

            # 1d. Hold RMB (>= 240ms) -> Over-the-Shoulder tight aim (<1.2m, FOV <= 58, gunVisible=False), release -> hip
            page.mouse.down(button="right")
            page.wait_for_timeout(240)
            page.wait_for_function(
                """() => {
                  const vm = window.__fpsApp.game.getState().getViewMode();
                  return vm.tppAimMode === "shoulder" && vm.currentDist < 1.2 && vm.camFov <= 58.5 && vm.gunVisible === false;
                }""",
                timeout=20_000,
            )
            page.mouse.up(button="right")
            page.wait_for_function(
                "() => window.__fpsApp.game.getState().getViewMode().tppAimMode === 'hip'",
                timeout=15_000,
            )

            page.keyboard.press("KeyB")
            wait_frames(page, 3)
            assert page.evaluate("() => window.__fpsApp.game.getState().getViewMode().shoulderSide") == -1

            # 2. Prone + Diagonal crawl (Z + W + A) + Running Jump (W + Space) + Female character swap
            page.keyboard.press("KeyZ")
            wait_frames(page, 2)
            page.keyboard.down("KeyW")
            page.keyboard.down("KeyA")
            wait_frames(page, 4)
            page.keyboard.up("KeyA")
            page.keyboard.up("KeyW")
            page.keyboard.press("KeyZ")
            wait_frames(page, 2)

            page.keyboard.down("KeyW")
            page.keyboard.press("Space")
            wait_frames(page, 4)
            page.keyboard.up("KeyW")

            page.evaluate("() => window.__fpsApp.game.setLocalCharacter('female')")
            page.wait_for_timeout(250)
            wait_frames(page, 2)

            # 3. Back to FPP
            page.keyboard.press("KeyV")
            page.wait_for_function(
                "() => window.__fpsApp.game.getState().getViewMode().viewMode === 'FPP'",
                timeout=15_000,
            )

            # 4. Launch Bot match with Chi TPP -> locked to TPP
            page.goto(url, wait_until="domcontentloaded")
            page.wait_for_function("() => window.__fpsReady === true", timeout=35_000)
            page.click("#btnModePractice")
            page.click("#btnPracticeBots")
            page.click('[data-bot-view-rule="TPP"]')
            page.click("#btnBotStart")
            page.wait_for_function("() => window.__fpsApp && window.__fpsApp.game.getState().activeState === 'play'", timeout=20_000)
            wait_frames(page, 4)
            ensure_combat_locked(page)
            page.keyboard.press("KeyV")
            wait_frames(page, 3)
            vm_locked = page.evaluate("() => window.__fpsApp.game.getState().getViewMode()")
            assert vm_locked["viewMode"] == "TPP"
            assert vm_locked["viewModeRule"] == "TPP"

            assert not errors, f"Console/Page errors: {errors}"
            print("verify_tpp_e2e PASSED:", launcher)
            ctx.close()
            browser.close()
        return 0
    except Exception as exc:
        print("ERRORS:", errors, "EXC:", repr(exc))
        raise
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    raise SystemExit(main())
