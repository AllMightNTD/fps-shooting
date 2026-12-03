#!/usr/bin/env python3
"""E2E regression test ensuring Main Lobby & 3D map backdrop never freeze after load game."""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from playwright.sync_api import sync_playwright
from verify_e2e_suite import launch_browser


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


SPOOF_HIGH_GPU_JS = """
(() => {
  Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 });
  Object.defineProperty(navigator, 'deviceMemory', { get: () => 8 });
  for (const P of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
    const origExt = P.getExtension;
    P.getExtension = function (name) {
      if (name === 'WEBGL_debug_renderer_info') {
        return { UNMASKED_RENDERER_WEBGL: 0x9246, UNMASKED_VENDOR_WEBGL: 0x9245 };
      }
      return origExt.call(this, name);
    };
    const origParam = P.getParameter;
    P.getParameter = function (param) {
      if (param === 0x9246) return 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0)';
      return origParam.call(this, param);
    };
  }
})();
"""

PROBE_JS = """
(() => {
  window.__postReadyFrames = [];
  window.__postReadyLongTasks = [];
  try {
    new PerformanceObserver((list) => {
      if (!window.__fpsReady) return;
      for (const e of list.getEntries()) {
        window.__postReadyLongTasks.push(Math.round(e.duration));
      }
    }).observe({ entryTypes: ["longtask"] });
  } catch {}
  let last = performance.now();
  function tick() {
    const now = performance.now();
    if (window.__fpsReady) {
      const st = window.__fpsApp?.game?.getState?.();
      window.__postReadyFrames.push({
        dt: Math.round(now - last),
        orbit: st?.getLobbyViewState?.()?.orbitAngle ?? null,
        bgStatus: st?.getLoadingStats?.()?.backgroundPreload?.status ?? null,
      });
    }
    last = now;
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})();
"""


def run_profile(browser, base_url: str, spoof_high: bool, reload_idb: bool) -> dict:
    ctx = browser.new_context(viewport={"width": 1280, "height": 720})
    page = ctx.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda err: errors.append(f"pageerror: {err}"))
    page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
    page.on("response", lambda r: errors.append(f"http {r.status}: {r.url}") if r.status >= 400 and "favicon" not in r.url else None)

    if spoof_high:
        page.add_init_script(SPOOF_HIGH_GPU_JS)
    page.add_init_script(PROBE_JS)

    passes = ["network", "idb"] if reload_idb else ["network"]
    results = {}
    for pass_name in passes:
        page.goto(base_url, wait_until="domcontentloaded", timeout=30000)
        page.wait_for_function("() => window.__fpsReady === true", timeout=45000)
        page.wait_for_function(
            "() => { const s = window.__fpsApp?.game?.getState?.()?.getLoadingStats?.()?.backgroundPreload?.status; return s === 'done' || s === 'error'; }",
            timeout=45000,
        )
        page.wait_for_timeout(400)
        data = page.evaluate("""() => {
          const frames = window.__postReadyFrames || [];
          const dts = frames.slice(1).map((f) => f.dt);
          const maxDt = dts.length ? Math.max(...dts) : 0;
          const longTasks = window.__postReadyLongTasks || [];
          const maxLongTaskMs = longTasks.length ? Math.max(...longTasks) : 0;
          const orbits = frames.map((f) => f.orbit).filter((v) => typeof v === "number");
          let frozenOrbitTicks = 0;
          for (let i = 1; i < orbits.length; i++) {
            if (orbits[i] === orbits[i - 1]) frozenOrbitTicks++;
          }
          const orbitDelta = orbits.length >= 2 ? orbits[orbits.length - 1] - orbits[0] : 0;
          const stats = window.__fpsApp.game.getState().getLoadingStats();
          return {
            frameCount: frames.length,
            maxDt,
            maxLongTaskMs,
            longTaskCount: longTasks.length,
            frozenOrbitTicks,
            orbitDelta: +orbitDelta.toFixed(4),
            overlayDisplay: getComputedStyle(document.getElementById("loadingOverlay")).display,
            stats,
          };
        }""")
        assert not errors, f"{pass_name} errors: {errors}"
        assert data["overlayDisplay"] == "none", f"Loading overlay stayed visible: {data}"
        assert data["stats"]["backgroundPreload"]["status"] == "done", f"Preload failed: {data['stats']}"
        assert data["stats"]["backgroundPreload"]["skippedGpuWarmup"] is True
        assert sorted(data["stats"]["cachedMaps"]) == ["biolab", "desert", "harbor", "military"]
        assert data["frameCount"] >= 5, f"Too few lobby frames rendered on {pass_name}: {data}"
        assert data["frozenOrbitTicks"] <= 1, f"Lobby backdrop froze across multiple rAF ticks on {pass_name}: {data}"
        assert data["maxLongTaskMs"] < 250, f"Main-thread JS blocked >= 250ms ({data['maxLongTaskMs']}ms) on {pass_name}"
        dt_limit = 2200 if spoof_high else 1200
        assert data["maxDt"] < dt_limit, f"Lobby rAF stalled >= {dt_limit}ms ({data['maxDt']}ms) on {pass_name}"
        assert data["orbitDelta"] > 0.05, f"Lobby backdrop camera froze: orbitDelta={data['orbitDelta']}"
        results[pass_name] = data

    # Verify switching to pre-cached Desert map in Practice works cleanly
    page.click("#btnModePractice")
    page.wait_for_function("() => getComputedStyle(document.getElementById('lobbyPracticeView')).opacity === '1'")
    page.click("#btnPracticeSurvival")
    page.wait_for_function("() => getComputedStyle(document.getElementById('lobbySurvivalView')).opacity === '1'")
    page.click("#practiceMapGrid .mapThumbCard[data-map='desert']")
    page.wait_for_function(
        "() => window.__fpsApp.game.getState().getMapInfo().mapId === 'desert' && window.__fpsApp.game.getState().getMapInfo().warmed === true",
        timeout=20000,
    )
    assert not errors, f"Errors after switching to desert: {errors}"
    ctx.close()
    return results


def main() -> int:
    port = _find_free_port()
    proc = subprocess.Popen(
        ["node", "server/index.js", "--host", "127.0.0.1", "--port", str(port)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    time.sleep(1.0)
    try:
        base_url = f"http://127.0.0.1:{port}/FPS.html"
        with sync_playwright() as p:
            browser, launcher = launch_browser(p)
            out = {
                "launcher": launcher,
                "low_tier": run_profile(browser, base_url, spoof_high=False, reload_idb=False),
                "high_tier": run_profile(browser, base_url, spoof_high=True, reload_idb=True),
            }
            print(json.dumps(out, indent=2))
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

