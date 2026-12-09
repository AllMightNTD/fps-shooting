#!/usr/bin/env python3
"""E2E Graphics & Performance Benchmark across all 4 maps (military, harbor, biolab, desert)."""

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
    maps = ["military", "harbor", "biolab", "desert"]
    results = []
    try:
        with sync_playwright() as p:
            browser, launcher = launch_browser(p)
            for map_id in maps:
                ctx = browser.new_context(viewport={"width": 1280, "height": 720})
                ctx.add_init_script(THREE_INIT_HOOK_JS)
                page = ctx.new_page()
                errors: list[str] = []
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

                t0 = time.perf_counter()
                page.goto(url, wait_until="domcontentloaded")
                page.wait_for_function("() => window.__fpsReady === true", timeout=40_000)
                lobby_ms = (time.perf_counter() - t0) * 1000.0
                page.evaluate("async () => { await window.__fpsApp.game.getState().setGraphicsQuality('medium'); }")

                page.locator("#btnModePractice").click(force=True)
                page.locator("#btnPracticeBots").click(force=True)
                page.wait_for_function("() => document.getElementById('screenLobby')?.dataset?.lobbyView === 'bot'", timeout=5_000)
                page.locator(f'[data-bot-map="{map_id}"]').click(force=True)
                page.wait_for_function("() => !document.getElementById('btnBotStart').disabled", timeout=35_000)
                t_map0 = time.perf_counter()
                page.locator("#btnBotStart").click(force=True)
                try:
                    page.wait_for_function(
                        "() => window.__fpsApp && window.__fpsApp.game && window.__fpsApp.game.getState().engineMode === 'bots' && window.__fpsPerfStats && window.__fpsPerfStats.drawCalls > 0",
                        timeout=45_000,
                    )
                except Exception as exc:
                    dbg = page.evaluate("() => ({ mode: window.__fpsApp?.game?.getState()?.engineMode, active: window.__fpsApp?.game?.getState()?.activeState, perf: window.__fpsPerfStats, lobbyView: document.getElementById('screenLobby')?.dataset?.lobbyView })")
                    print(f"[{map_id}] DEBUG:", dbg, "ERRORS:", errors, flush=True)
                    raise exc
                map_load_ms = (time.perf_counter() - t_map0) * 1000.0
                time.sleep(0.8)

                stats = page.evaluate("() => window.__fpsPerfStats")
                from io import BytesIO
                from PIL import Image
                shot = Image.open(BytesIO(page.screenshot(type="png"))).convert("RGB").resize((64, 36))
                px = list(shot.getdata())
                avg_luma = round(sum(0.2126 * r + 0.7152 * g + 0.0722 * b for r, g, b in px) / len(px), 1)
                contact_shadows = page.evaluate(
                    """() => {
                        const st = window.__fpsApp.game.getState();
                        const rp = st.getRemotePlayers ? st.getRemotePlayers() : null;
                        let n = 0;
                        let rpSize = rp ? rp.size : -1;
                        if (rp && rp.forEach) {
                            rp.forEach((av) => {
                                const root = av && (av.container || av.rig?.root || av.root || av);
                                if (root && root.traverse) root.traverse((o) => { if (o.name === 'CharacterContactShadow') n++; });
                            });
                        }
                        const tpp = st.getTppAvatar ? st.getTppAvatar() : null;
                        if (tpp && tpp.root && tpp.root.traverse) {
                            tpp.root.traverse((o) => { if (o.name === 'CharacterContactShadow') n++; });
                        }
                        return { n, rpSize };
                    }"""
                )
                assert not errors, f"[{map_id}] Console/Page errors: {errors}"
                assert contact_shadows["n"] >= 1, f"[{map_id}] Expected >= 1 CharacterContactShadow, got {contact_shadows}"
                if map_id in ("desert", "biolab"):
                    assert avg_luma >= 40.0, f"[{map_id}] Scene too dark! avg_luma={avg_luma}"
                results.append((map_id, lobby_ms, map_load_ms, stats, contact_shadows["n"], avg_luma))
                print(
                    f"[{map_id}] lobby={lobby_ms:.0f}ms mapLoad={map_load_ms:.0f}ms "
                    f"calls={stats['drawCalls']} tris={stats['triangles']} "
                    f"emaMs={stats['emaFrameMs']} preset={stats['presetId']} "
                    f"luma={avg_luma} contactShadows={contact_shadows['n']} (bots={contact_shadows['rpSize']})",
                    flush=True,
                )
                ctx.close()
            browser.close()
        print("verify_graphics_benchmark_e2e PASSED:", launcher, flush=True)
        return 0
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    raise SystemExit(main())

