#!/usr/bin/env python3
"""E2E regression test: Valorant M9 Knife slot [4], SWAT & Female uniform arms, LMB/RMB, Inspect & Sprint-break."""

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
    switch_weapon_and_wait,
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
            knife_urls: set[str] = set()
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on(
                "response",
                lambda r: (
                    knife_urls.add(r.url.split("/")[-1].split("?")[0])
                    if r.status == 200 and ("knife.glb" in r.url or "knife_vm.glb" in r.url)
                    else errors.append(f"HTTP {r.status}: {r.url}") if r.status >= 400 and "favicon" not in r.url else None
                ),
            )

            start_solo_session(page, url)
            ensure_combat_locked(page)
            switch_weapon_and_wait(page, "Digit4", 4, "knife")
            wait_frames(page, 8)

            st = page.evaluate("""() => ({
              weapons: window.__fpsApp.game.getState().getWeapons(),
              vm: window.__fpsApp.game.getState().getViewmodelState(),
              knife: window.__fpsApp.game.getState().getKnifeState(),
              ammo: document.getElementById('am').textContent,
              slot4: document.getElementById('slotPill4').classList.contains('active'),
            })""")
            assert st["weapons"]["activeSlot"] == 4
            assert st["ammo"] == "Cận chiến"
            assert st["slot4"] is True
            assert st["vm"]["armsVisible"] is True
            assert st["knife"]["ready"] is True and st["knife"]["visible"] is True

            # Verify Female character swap keeps armsVisible synced while holding knife
            page.evaluate("() => window.__fpsApp.game.setLocalCharacter('female')")
            page.wait_for_timeout(350)
            wait_frames(page, 2)
            assert page.evaluate("() => window.__fpsApp.game.getState().getViewmodelState().armsVisible") is True

            # Test Inspect (KeyF), then LMB slash breaks sprint & cancels inspect cleanly
            page.keyboard.press("KeyF")
            wait_frames(page, 2)
            assert page.evaluate("() => window.__fpsApp.game.getState().getKnifeState().activeClip") == "inspect"

            page.wait_for_timeout(200)
            page.keyboard.down("KeyW")
            page.keyboard.down("ShiftLeft")
            page.wait_for_timeout(120)
            page.mouse.click(640, 360, button="left")
            wait_frames(page, 3)
            sl = page.evaluate("() => ({ me: window.__fpsApp.game.getState().getMe(), k: window.__fpsApp.game.getState().getKnifeState() })")
            assert sl["me"]["isSprinting"] is False
            assert sl["k"]["activeClip"] == "slash1"

            page.keyboard.up("ShiftLeft")
            page.keyboard.up("KeyW")
            page.wait_for_timeout(500)
            page.mouse.click(640, 360, button="left")
            wait_frames(page, 2)
            assert page.evaluate("() => window.__fpsApp.game.getState().getKnifeState().activeClip") == "slash2"

            page.wait_for_timeout(500)
            page.mouse.click(640, 360, button="right")
            wait_frames(page, 3)
            assert page.evaluate("() => window.__fpsApp.game.getState().getKnifeState().activeClip") == "stab1"

            assert "knife.glb" in knife_urls and "knife_vm.glb" in knife_urls
            assert not errors, f"Console/Page errors: {errors}"
            print("verify_knife_e2e PASSED:", launcher, sorted(knife_urls))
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

