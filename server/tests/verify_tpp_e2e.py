#!/usr/bin/env python3
"""E2E test: TPP (Third-Person Perspective) toggle (KeyV), shoulder swap (KeyB), and FPP restore."""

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
            ensure_combat_locked(page)
            wait_frames(page, 4)

            assert page.evaluate("() => window.__fpsApp.game.getState().getViewMode().viewMode") == "FPP"

            # Press V -> TPP
            page.keyboard.press("KeyV")
            wait_frames(page, 18)
            tpp = page.evaluate("() => window.__fpsApp.game.getState().getViewMode()")
            assert tpp["viewMode"] == "TPP"
            assert tpp["blendT"] > 0.5
            assert tpp["shoulderSide"] == 1

            # Press B -> Swap shoulder
            page.keyboard.press("KeyB")
            wait_frames(page, 4)
            assert page.evaluate("() => window.__fpsApp.game.getState().getViewMode().shoulderSide") == -1

            # Press V -> Back to FPP
            page.keyboard.press("KeyV")
            wait_frames(page, 18)
            assert page.evaluate("() => window.__fpsApp.game.getState().getViewMode().viewMode") == "FPP"

            assert not errors, f"Console/Page errors: {errors}"
            print("verify_tpp_e2e PASSED:", launcher)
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

