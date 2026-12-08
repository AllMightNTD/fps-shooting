#!/usr/bin/env python3
"""E2E test: Room Invite Link (?room=&invite=), 30-min countdown, Private room bypass, Refresh revocation & manual code join."""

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
        ["node", "server/index.js", "--host", "0.0.0.0", "--port", str(port)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    time.sleep(1.0)
    url = f"http://127.0.0.1:{port}/FPS.html"
    try:
        with sync_playwright() as p:
            browser, launcher = launch_browser(p)
            host_ctx = browser.new_context(viewport={"width": 1280, "height": 720})
            host_ctx.add_init_script(THREE_INIT_HOOK_JS)
            host = host_ctx.new_page()
            errors: list[str] = []
            host.on("pageerror", lambda e: errors.append(str(e)))
            host.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

            # 1. Host creates Private (password) room in LAN Lobby
            host.goto(url, wait_until="domcontentloaded")
            host.wait_for_function("() => window.__fpsReady === true && window.__fpsApp && window.__fpsApp.net.connected", timeout=35_000)
            host.click("#btnModeTDM")
            host.click("#btnOpenCreate")
            host.fill("#createPassword", "vip123")
            assert "Riêng tư" in host.locator("#createPwVisibilityHint").inner_text()
            host.click("#btnCreateSubmit")

            host.wait_for_function(
                "() => document.getElementById('screenRoom').style.display === 'grid' && window.__fpsApp.roomCtrl.getRoom()",
                timeout=10_000,
            )
            code_txt = host.locator("#roomCodeBadge").inner_text()
            vis_txt = host.locator("#roomVisibilityBadge").inner_text()
            timer_txt = host.locator("#roomInviteTimer").inner_text()
            assert "MÃ:" in code_txt and "------" not in code_txt
            assert "Riêng tư" in vis_txt
            assert "Hạn:" in timer_txt and "Hết hạn" not in timer_txt

            invite_url = host.evaluate("() => window.__fpsApp.roomCtrl.getCurrentInviteUrl()")
            assert "?room=" in invite_url and "&invite=" in invite_url
            room_code = host.evaluate("() => window.__fpsApp.roomCtrl.getRoom().code")

            # 2. Guest 1 opens invite URL directly -> auto-joins Private room WITHOUT password prompt
            g1_ctx = browser.new_context(viewport={"width": 1280, "height": 720})
            g1_ctx.add_init_script(THREE_INIT_HOOK_JS)
            g1 = g1_ctx.new_page()
            g1.on("pageerror", lambda e: errors.append(str(e)))
            g1.goto(invite_url, wait_until="domcontentloaded")
            g1.wait_for_function(
                "() => document.getElementById('screenRoom').style.display === 'grid' && window.__fpsApp.roomCtrl.getRoom() && window.__fpsApp.roomCtrl.getRoom().players.length === 2",
                timeout=35_000,
            )

            # 3. Host refreshes invite link -> old invite URL is invalidated
            assert host.locator("#btnRefreshInvite").is_visible()
            host.locator("#btnRefreshInvite").click(force=True)
            host.wait_for_function(
                "([oldUrl]) => window.__fpsApp.roomCtrl.getCurrentInviteUrl() !== oldUrl",
                arg=[invite_url],
                timeout=10_000,
            )

            g2_ctx = browser.new_context(viewport={"width": 1280, "height": 720})
            g2_ctx.add_init_script(THREE_INIT_HOOK_JS)
            g2 = g2_ctx.new_page()
            g2.on("pageerror", lambda e: errors.append(str(e)))
            g2.goto(invite_url, wait_until="domcontentloaded")
            g2.wait_for_function("() => window.__fpsReady === true && window.__fpsApp && window.__fpsApp.net.connected", timeout=45_000)
            g2.wait_for_function(
                "() => document.getElementById('lobbyError').textContent.length > 0",
                timeout=15_000,
            )
            assert "không hợp lệ" in g2.locator("#lobbyError").inner_text().lower()
            assert g2.evaluate("() => !window.__fpsApp.roomCtrl.getRoom()")

            # 4. Guest 2 enters 6-char code manually -> prompts password modal -> enters vip123 -> joins!
            assert g2.locator("#btnJoinByCode").is_visible()
            g2.fill("#lobbyCodeInput", room_code)
            g2.locator("#btnJoinByCode").click(force=True)
            g2.wait_for_function("() => getComputedStyle(document.getElementById('pwModal')).display !== 'none'", timeout=10_000)
            g2.fill("#pwJoinInput", "vip123")
            g2.locator("#btnPwConfirm").click(force=True)
            g2.wait_for_function(
                "() => document.getElementById('screenRoom').style.display === 'grid' && window.__fpsApp.roomCtrl.getRoom().players.length === 3",
                timeout=15_000,
            )

            assert not errors, f"Console/Page errors: {errors}"
            print("verify_room_invite_e2e PASSED:", launcher)
            g2_ctx.close()
            g1_ctx.close()
            host_ctx.close()
            browser.close()
        return 0
    except Exception as exc:
        try:
            if "g2" in locals():
                print("G2 STATE:", g2.evaluate("() => ({ ready: window.__fpsReady, connected: window.__fpsApp?.net?.connected, lobbyErr: document.getElementById('lobbyError')?.textContent, roomErr: document.getElementById('roomError')?.textContent, status: document.getElementById('statusBadge')?.textContent, room: !!window.__fpsApp?.roomCtrl?.getRoom() })"), flush=True)
        except Exception as e2:
            print("G2 EVAL ERR:", repr(e2), flush=True)
        print("ERRORS:", errors if "errors" in locals() else [], "EXC:", repr(exc), flush=True)
        raise
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    raise SystemExit(main())
