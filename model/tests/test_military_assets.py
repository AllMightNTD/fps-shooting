"""AAA unit tests for Khu Quân Sự Cũ 5v5 PBR map assets and shared layout/colliders."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import numpy as np

from model.build import build_unified_maps, inspect_glb_stats, main
from model.core import parse_glb
from model.maps.layout_spec import MILITARY_BOUNDS, export_military_shared_json


class TestMilitaryMapAssets(unittest.TestCase):
    def test_unified_military_build_cli_pruning_and_soldier_invariance(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            dist_dir = root / "dist"
            shared_dir = root / "shared"
            assets_dir = root / "assets"
            js_manifest = root / "js" / "maps_manifest.js"
            dist_dir.mkdir(parents=True)
            assets_dir.mkdir(parents=True)

            # Seed legacy split map artifacts + non-map files that must survive pruning
            (dist_dir / "map_container.glb").write_bytes(b"legacy")
            (dist_dir / "map_container.bundle.js").write_text("legacy", encoding="utf-8")
            (dist_dir / "soldier.glb").write_bytes(b"keep-soldier")
            (assets_dir / "biolab_floor_albedo.png").write_bytes(b"legacy-png")
            (assets_dir / "desert_sand_albedo.png").write_bytes(b"legacy-png")
            (assets_dir / "map_military_thumb.webp").write_bytes(b"keep-thumb")
            (assets_dir / "fps_arms_female_albedo.png").write_bytes(b"keep-arms")

            artifacts, manifest = build_unified_maps(
                output_dir=dist_dir,
                map_ids=("military",),
                texture_size=256,
                seed=42,
                shared_maps_dir=shared_dir,
                manifest_js_path=js_manifest,
                assets_dir=assets_dir,
                prune_legacy=True,
            )

            self.assertEqual([a.name for a in artifacts], ["map_military"])
            glb_path = dist_dir / "map_military.glb"
            self.assertTrue(glb_path.is_file())
            raw = glb_path.read_bytes()
            self.assertLess(len(raw), 25 * 1024 * 1024)
            stats = inspect_glb_stats(raw)
            self.assertGreater(stats["triangles"], 1000)

            gltf, _ = parse_glb(raw)
            meta = gltf["scenes"][0]["extras"]["fpsMapMeta"]
            self.assertEqual(meta["mapId"], "military")
            for inst in meta["bvhInstances"]:
                self.assertIn(inst["protoName"], meta["bvhPrototypes"])

            # Shared JSON + manifests
            self.assertTrue((shared_dir / "military_layout.json").is_file())
            self.assertTrue((shared_dir / "military_colliders.json").is_file())
            self.assertTrue((shared_dir / "maps_manifest.json").is_file())
            self.assertTrue(js_manifest.is_file())
            self.assertEqual(manifest["maps"]["military"]["bytes"], len(raw))
            self.assertEqual(manifest["maps"]["military"]["hash"], hashlib.sha256(raw).hexdigest()[:12])

            # Legacy split map artifacts pruned; non-map assets preserved
            self.assertFalse((dist_dir / "map_container.glb").exists())
            self.assertFalse((dist_dir / "map_container.bundle.js").exists())
            self.assertFalse((dist_dir / "map_military.bundle.js").exists())
            self.assertFalse((assets_dir / "biolab_floor_albedo.png").exists())
            self.assertFalse((assets_dir / "desert_sand_albedo.png").exists())
            self.assertTrue((dist_dir / "soldier.glb").is_file())
            self.assertTrue((assets_dir / "map_military_thumb.webp").is_file())
            self.assertTrue((assets_dir / "fps_arms_female_albedo.png").is_file())

        # CLI dispatch checks (mocked so unit test stays fast and side-effect-free)
        for argv, expected_ids, expect_build_all in (
            (["--maps"], ("military", "biolab", "desert", "harbor"), False),
            (["--map", "harbor"], ("harbor",), False),
            (["--military-only"], ("military",), False),
            (["--biolab-only"], ("biolab",), False),
            (["--desert-only"], ("desert",), False),
            (["--harbor-only"], ("harbor",), False),
            (["--all"], ("military", "biolab", "desert", "harbor"), True),
        ):
            with (
                mock.patch("model.build.build_unified_maps", return_value=([], {})) as m_maps,
                mock.patch("model.build.build_all", return_value=[]) as m_all,
                mock.patch("model.build.build_fps_arms_variant_assets", return_value=[]),
            ):
                rc = main(argv)
                self.assertEqual(rc, 0)
                m_maps.assert_called_once()
                self.assertEqual(tuple(m_maps.call_args.kwargs["map_ids"]), expected_ids)
                if expect_build_all:
                    m_all.assert_called_once()
                else:
                    m_all.assert_not_called()

    def test_unified_maps_cli_manifest_and_bvh_completeness(self) -> None:
        manifest_path = Path("shared/maps/maps_manifest.json")
        manifest_js_path = Path("public/js/maps_manifest.js")
        self.assertTrue(manifest_path.is_file())
        self.assertTrue(manifest_js_path.is_file())
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertEqual(set(manifest["maps"].keys()), {"military", "biolab", "desert", "harbor"})

        for map_id, entry in manifest["maps"].items():
            glb_path = Path("model/dist") / f"map_{map_id}.glb"
            self.assertTrue(glb_path.is_file(), f"Missing {glb_path}")
            self.assertLess(glb_path.stat().st_size, 25 * 1024 * 1024)
            raw = glb_path.read_bytes()
            self.assertEqual(entry["bytes"], len(raw))
            self.assertEqual(entry["hash"], hashlib.sha256(raw).hexdigest()[:12])
            self.assertTrue((Path("shared/maps") / f"{map_id}_layout.json").is_file())
            self.assertTrue((Path("shared/maps") / f"{map_id}_colliders.json").is_file())

            gltf, _ = parse_glb(raw)
            meta = gltf["scenes"][0]["extras"]["fpsMapMeta"]
            self.assertEqual(meta["mapId"], map_id)
            for inst in meta["bvhInstances"]:
                self.assertIn(inst["protoName"], meta["bvhPrototypes"])

        # Legacy split artifacts must be cleaned up; preserved assets must remain
        kept_glbs = {f"map_{m}.glb" for m in ("military", "biolab", "desert", "harbor")}
        extra_split_glbs = [p.name for p in Path("model/dist").glob("map_*.glb") if p.name not in kept_glbs]
        self.assertEqual(extra_split_glbs, [])
        self.assertEqual(list(Path("model/dist").glob("map_*.bundle.js")), [])
        self.assertEqual(list(Path("public/assets").glob("biolab_*.png")), [])
        self.assertEqual(list(Path("public/assets").glob("desert_*.png")), [])
        self.assertTrue(Path("model/dist/soldier.glb").is_file())
        self.assertTrue(Path("model/dist/soldier_female.glb").is_file())
        for map_id in ("military", "biolab", "desert", "harbor"):
            self.assertTrue((Path("public/assets") / f"map_{map_id}_thumb.webp").is_file())
        self.assertTrue(Path("public/assets/fps_arms_female_albedo.png").is_file())

    def test_military_layout_and_colliders_sightlines_and_openings(self) -> None:
        # Arrange
        with tempfile.TemporaryDirectory() as tmpdir:
            lp, cp = export_military_shared_json(Path(tmpdir), js_out_path=Path(tmpdir) / "military_map_data.js")
            layout = json.loads(lp.read_text(encoding="utf-8"))
            colliders = json.loads(cp.read_text(encoding="utf-8"))

        # Assert bounds, 5v5 spawns, walkable watchtower slab & ladder
        self.assertEqual(layout["bounds"], MILITARY_BOUNDS)
        self.assertGreaterEqual(len(colliders["spawns"]["A"]), 5)
        self.assertGreaterEqual(len(colliders["spawns"]["B"]), 5)
        self.assertGreaterEqual(len(colliders["spawns"]["FFA"]), 10)
        self.assertEqual(len(colliders["walkableSlabs"]), 1)
        self.assertAlmostEqual(colliders["walkableSlabs"][0]["y1"], 4.0, places=2)
        self.assertEqual(len(colliders["ladders"]), 1)
        self.assertAlmostEqual(colliders["ladders"][0]["maxY"], 4.02, places=2)

        # Ensure every Team A <-> Team B spawn sightline is blocked
        def ray_box(ox: float, oy: float, oz: float, dx: float, dy: float, dz: float, b: dict, max_d: float) -> float | None:
            tmin, tmax = 0.0, max_d
            for o, d, b0, b1 in (
                (ox, dx, b["x0"], b["x1"]),
                (oy, dy, b["y0"], b["y1"]),
                (oz, dz, b["z0"], b["z1"]),
            ):
                if abs(d) < 1e-8:
                    if o < b0 or o > b1:
                        return None
                else:
                    t1, t2 = (b0 - o) / d, (b1 - o) / d
                    if t1 > t2:
                        t1, t2 = t2, t1
                    tmin, tmax = max(tmin, t1), min(tmax, t2)
                    if tmin > tmax:
                        return None
            return tmin if 0.0 <= tmin <= tmax else None

        def has_los(a: tuple[float, float, float], b_pt: tuple[float, float, float]) -> bool:
            dx, dy, dz = b_pt[0] - a[0], b_pt[1] - a[1], b_pt[2] - a[2]
            dist = float(np.linalg.norm([dx, dy, dz]))
            nx, ny, nz = dx / dist, dy / dist, dz / dist
            for box in colliders["boxes"]:
                if box.get("moveOnly"):
                    continue
                t = ray_box(a[0], a[1], a[2], nx, ny, nz, box, dist)
                if t is not None and t < dist - 0.05:
                    return False
            return True

        for sa in colliders["spawns"]["A"]:
            for sb in colliders["spawns"]["B"]:
                self.assertFalse(has_los((sa["x"], 1.65, sa["z"]), (sb["x"], 1.65, sb["z"])))

        # Warehouse windows & truck cab windows allow bullets cleanly
        self.assertTrue(has_los((-19.0, 1.65, -18.1), (-14.0, 1.65, -18.1)))
        self.assertTrue(has_los((-22.0, 1.65, -14.0), (-22.0, 1.65, -4.0)))
        self.assertTrue(has_los((-19.0, 1.65, -10.9), (-14.0, 1.65, -10.9)))
        self.assertTrue(has_los((-8.5, 1.80, -11.5), (-3.5, 1.80, -13.5)))

        # 5v5 Watchtower balance: sniper at (4, 5.7, 0) cannot lock down spawn exits, Lane B entries, or outer flanks
        wt_eye = (4.0, 5.7, 0.0)
        for blocked_pt in (
            (-10.0, 1.5, -32.0),  # Team A exit West
            (10.0, 1.5, -32.0),   # Team A exit East
            (-10.0, 1.5, 32.0),   # Team B exit West
            (10.0, 1.5, 32.0),    # Team B exit East
            (20.0, 1.5, -26.0),   # Lane B North entry (Team A)
            (20.0, 1.5, 26.0),    # Lane B South entry (Team B - symmetric!)
            (-31.0, 1.5, 0.0),    # Lane A outer West flank
            (30.0, 1.5, 0.0),     # Lane B outer East flank
        ):
            self.assertFalse(has_los(wt_eye, blocked_pt), f"Watchtower should not dominate {blocked_pt}")

        # Watchtower high-risk counterplay: crouched sniper head (4, 5.10, 0) is vulnerable from Warehouse windows & Lane B
        crouched_head = (4.0, 5.10, 0.0)
        self.assertTrue(has_los((-17.0, 1.65, -18.0), crouched_head), "WH North window must counter crouched watchtower")
        self.assertTrue(has_los((-17.0, 1.65, 18.0), crouched_head), "WH South window must counter crouched watchtower")
        self.assertTrue(has_los((19.0, 1.65, 0.0), crouched_head), "Lane B containers must counter crouched watchtower")
        # Frontal North/South 1.1m parapets still protect crouched sniper from direct Mid frontal fire
        self.assertFalse(has_los((4.0, 1.65, -20.0), crouched_head))
        self.assertFalse(has_los((4.0, 1.65, 20.0), crouched_head))


if __name__ == "__main__":
    unittest.main()
