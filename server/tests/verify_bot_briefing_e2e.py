#!/usr/bin/env python3
"""E2E test for Tactical Briefing ('Phòng Tác Chiến') Bot Setup UI & 2D Backdrop Cross-Fade."""

from __future__ import annotations

import os
import socket
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from playwright.sync_api import sync_playwright
from verify_e2e_suite import THREE_INIT_HOOK_JS, launch_browser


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

            page.goto(url, wait_until="domcontentloaded")
            page.wait_for_function("() => window.__fpsReady === true", timeout=40_000)

            page.locator("#btnModePractice").click(force=True)
            page.locator("#btnPracticeBots").click(force=True)
            page.wait_for_function("() => document.getElementById('screenLobby')?.dataset?.lobbyView === 'bot'", timeout=5_000)

            # 1. Verify 2-column Tactical Briefing layout & segmented controls
            checks = page.evaluate(
                """() => {
                    const left = document.querySelector('.botBriefLeft').getBoundingClientRect();
                    const right = document.querySelector('.botBriefRight').getBoundingClientRect();
                    const wActive = document.querySelectorAll('[data-bot-weapon-rule].active').length;
                    const vActive = document.querySelectorAll('[data-bot-view-rule].active').length;
                    const inactiveBg = getComputedStyle(document.querySelector('[data-bot-weapon-rule="SNIPER"]')).backgroundColor;
                    const activeBg = getComputedStyle(document.querySelector('[data-bot-weapon-rule="ALL"]')).backgroundImage;
                    const cards = Array.from(document.querySelectorAll('#botMapGrid .mapThumbCard'));
                    const rects = cards.map((c) => c.getBoundingClientRect());
                    const gap01 = rects[1].left - rects[0].right;
                    const clipped = cards.some((c) => c.scrollWidth > c.clientWidth + 2);
                    return {
                        sideBySide: right.left > left.right - 2,
                        wActive,
                        vActive,
                        inactiveBg,
                        activeBg,
                        gap01,
                        clipped,
                    };
                }"""
            )
            assert checks["sideBySide"], f"Expected 2-column side-by-side layout: {checks}"
            assert checks["wActive"] == 1, f"Expected exactly 1 active weapon rule: {checks}"
            assert checks["vActive"] == 1, f"Expected exactly 1 active view rule: {checks}"
            assert checks["gap01"] >= 10.0, f"Expected >= 10px gap between map cards: {checks}"
            assert not checks["clipped"], f"Expected zero horizontal clipping on map cards: {checks}"

            # 2. Click desert card -> instant Hero, Weather FX, and Backdrop update (no blocking)
            page.locator('[data-bot-map="desert"]').click(force=True)
            hero = page.evaluate(
                """() => ({
                    title: document.getElementById('botHeroTitle').textContent,
                    fx: document.getElementById('lobbyWeatherLayer').dataset.fx,
                    btnDisabled: document.getElementById('btnBotStart').disabled,
                    activeBackdrop: document.querySelector('.lobbyBackdropImg.active')?.getAttribute('src') || '',
                })"""
            )
            assert "SA MẠC" in hero["title"], f"Hero title did not update: {hero}"
            assert hero["fx"] == "sand", f"Weather FX should be sand: {hero}"
            assert not hero["btnDisabled"], f"Deploy button should stay enabled: {hero}"
            assert "map_desert_backdrop.webp" in hero["activeBackdrop"], f"Backdrop did not switch: {hero}"

            # 3. Deploy into match -> builds selected map & enters bots mode cleanly
            page.locator("#btnBotStart").click(force=True)
            page.wait_for_function(
                "() => window.__fpsApp && window.__fpsApp.game && window.__fpsApp.game.getState().engineMode === 'bots'",
                timeout=45_000,
            )
            assert not errors, f"Console/Page errors: {errors}"
            print("verify_bot_briefing_e2e PASSED:", launcher, flush=True)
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

