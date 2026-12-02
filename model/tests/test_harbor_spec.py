"""Parity and export tests for Harbor spec against server/spawn.js."""

from __future__ import annotations

import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from model.maps import (
    HARBOR_BOUNDS,
    build_harbor_colliders,
    build_harbor_layout,
    export_harbor_shared_json,
)


class TestHarborSpec(unittest.TestCase):
    def test_harbor_colliders_match_server_spawn_js(self) -> None:
        raw = subprocess.check_output(
            [
                "node",
                "-e",
                (
                    "import('./server/spawn.js').then(m => {"
                    "  const h = m.buildHarborMap();"
                    "  const spawns = m.generateSpawnPoints(h.boxes);"
                    "  console.log(JSON.stringify({ ...h, spawns }));"
                    "})"
                ),
            ],
            text=True,
        )
        js_harbor = json.loads(raw)
        py_layout = build_harbor_layout(11042026)
        py_cols = build_harbor_colliders(11042026)

        self.assertEqual(py_cols["mapId"], "harbor")
        self.assertEqual(
            py_cols["bounds"],
            {"minX": -51.5, "maxX": 51.5, "minZ": -51.5, "maxZ": 51.5, "wallHeight": 10.0},
        )
        self.assertEqual(py_cols["bounds"], HARBOR_BOUNDS)

        self.assertEqual(len(py_layout["containers"]), len(js_harbor["containers"]))
        for py_c, js_c in zip(py_layout["containers"], js_harbor["containers"]):
            self.assertAlmostEqual(py_c["x"], js_c["x"], places=5)
            self.assertAlmostEqual(py_c["z"], js_c["z"], places=5)
            self.assertEqual(py_c["rot"], js_c["rot"])
            self.assertEqual(py_c["matIdx"], js_c["matIdx"])
            self.assertEqual(py_c["stacked"], js_c["stacked"])
            self.assertAlmostEqual(py_c["hx"], js_c["hx"], places=5)
            self.assertAlmostEqual(py_c["hz"], js_c["hz"], places=5)

        self.assertEqual(len(py_cols["boxes"]), len(js_harbor["boxes"]))
        for py_b, js_b in zip(py_cols["boxes"], js_harbor["boxes"]):
            for k in ("x0", "x1", "y0", "y1", "z0", "z1"):
                self.assertAlmostEqual(py_b[k], js_b[k], places=5)

        for team in ("A", "B", "FFA"):
            self.assertEqual(len(py_cols["spawns"][team]), len(js_harbor["spawns"][team]))
            for py_s, js_s in zip(py_cols["spawns"][team], js_harbor["spawns"][team]):
                for k in ("x", "y", "z", "yaw"):
                    self.assertAlmostEqual(py_s[k], js_s[k], places=5)

    def test_harbor_determinism_and_center_clearing(self) -> None:
        a = build_harbor_layout(11042026)
        b = build_harbor_layout(11042026)
        c = build_harbor_layout(12345)
        self.assertEqual(a, b)
        self.assertNotEqual(a["containers"], c["containers"])
        for cont in a["containers"]:
            # Center grid cell (gx=0, gz=0) is skipped, so no container sits within [-1.5, 1.5]
            self.assertFalse(abs(cont["x"]) < 3.0 and abs(cont["z"]) < 3.0)

    def test_export_harbor_shared_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "maps"
            layout_path, colliders_path = export_harbor_shared_json(out_dir)
            self.assertEqual(layout_path, out_dir / "harbor_layout.json")
            self.assertEqual(colliders_path, out_dir / "harbor_colliders.json")
            self.assertTrue(layout_path.is_file())
            self.assertTrue(colliders_path.is_file())

            layout_data = json.loads(layout_path.read_text(encoding="utf-8"))
            colliders_data = json.loads(colliders_path.read_text(encoding="utf-8"))
            self.assertEqual(layout_data["mapId"], "harbor")
            self.assertEqual(colliders_data["mapId"], "harbor")
            self.assertEqual(len(colliders_data["boxes"]), len(layout_data["containers"]) + 4)


if __name__ == "__main__":
    unittest.main()
