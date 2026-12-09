#!/usr/bin/env python3
"""Capture 4 crisp 1280x720 WebP backdrop images directly from the 4 in-game 3D maps."""

from __future__ import annotations

from io import BytesIO
import os
import socket
import subprocess
import sys
import time
from PIL import Image

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "server", "tests"))
from playwright.sync_api import sync_playwright
from verify_e2e_suite import THREE_INIT_HOOK_JS, launch_browser

POSES = {
    "military": (-19.0, 8.2, 23.0, -0.68, -0.22),
    "harbor": (-15.0, 6.4, 19.5, -0.64, -0.20),
    "biolab": (0.0, 4.2, 16.5, 0.0, -0.14),
    "desert": (-21.0, 10.5, 24.5, -0.70, -0.24),
}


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
    out_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "public", "assets"))
    try:
        with sync_playwright() as p:
            browser, _ = launch_browser(p)
            for map_id, (x, y, z, yaw, pitch) in POSES.items():
                ctx = browser.new_context(viewport={"width": 1280, "height": 720})
                ctx.add_init_script(THREE_INIT_HOOK_JS)
                page = ctx.new_page()
                page.goto(url, wait_until="domcontentloaded")
                page.wait_for_function("() => window.__fpsReady === true", timeout=40_000)
                page.evaluate("async () => { await window.__fpsApp.game.getState().setGraphicsQuality('high'); }")
                page.locator("#btnModePractice").click(force=True)
                page.locator("#btnPracticeBots").click(force=True)
                page.wait_for_function("() => document.getElementById('screenLobby')?.dataset?.lobbyView === 'bot'", timeout=5_000)
                page.locator(f'[data-bot-map="{map_id}"]').click(force=True)
                page.wait_for_function("() => !document.getElementById('btnBotStart').disabled", timeout=35_000)
                page.evaluate(
                    """([x, y, z, yaw, pitch]) => {
                        const st = window.__fpsApp.game.getState();
                        st.setPose(x, y, z, yaw, pitch);
                        for (const id of ['screenLobby', 'screenRoom', 'loadingOverlay']) {
                            const el = document.getElementById(id);
                            if (el) el.style.display = 'none';
                        }
                    }""",
                    [x, y, z, yaw, pitch],
                )
                time.sleep(0.5)
                raw = page.screenshot(type="png")
                img = Image.open(BytesIO(raw)).convert("RGB")
                out_path = os.path.join(out_dir, f"map_{map_id}_backdrop.webp")
                img.save(out_path, format="WEBP", quality=86, method=6)
                size_kb = os.path.getsize(out_path) / 1024.0
                print(f"Saved {out_path} ({img.size[0]}x{img.size[1]}, {size_kb:.1f} KB)", flush=True)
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

