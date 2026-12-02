"""Unit tests for Map 4 Khu Sa Mạc (desert) heightmap, colliders, stairs, tunnels, and GLB assets."""

from __future__ import annotations

import json
import math
from pathlib import Path
import tempfile
import unittest

from model.build import build_unified_maps, inspect_glb_stats
from model.core import parse_glb
from model.maps.desert_spec import (
    DESERT_BOUNDS,
    build_desert_colliders,
    build_desert_heightfield,
    build_desert_layout,
    sample_desert_height,
)


def _dist_xz_obb(x: float, z: float, obb: dict) -> float:
    return math.hypot(x - float(obb["cx"]), z - float(obb["cz"]))


def _point_in_solid_box(x: float, y: float, z: float, box: dict, margin: float = 0.65) -> bool:
    if box.get("bulletOnly"):
        return False
    by0 = float(box.get("y0", 0.0))
    by1 = float(box.get("y1", 0.0))
    if by0 >= y + 2.05 or by1 <= y + 0.36:
        return False
    return (
        (x >= box["x0"] - margin)
        and (x <= box["x1"] + margin)
        and (z >= box["z0"] - margin)
        and (z <= box["z1"] + margin)
    )


def _point_in_solid_obb(x: float, y: float, z: float, obb: dict, margin: float = 0.65) -> bool:
    if obb.get("bulletOnly"):
        return False
    if obb["cy"] - obb["hy"] >= y + 2.05 or obb["cy"] + obb["hy"] <= y + 0.36:
        return False
    c = math.cos(obb["yaw"])
    s = math.sin(obb["yaw"])
    rx = x - obb["cx"]
    rz = z - obb["cz"]
    lx = rx * c - rz * s
    lz = rx * s + rz * c
    return abs(lx) <= obb["hx"] + margin and abs(lz) <= obb["hz"] + margin


class TestDesertModel(unittest.TestCase):
    def test_heightfield_grid_and_key_elevations(self) -> None:
        hf = build_desert_heightfield()
        self.assertEqual(hf["gridW"], 97)
        self.assertEqual(hf["gridD"], 89)
        self.assertEqual(len(hf["heights"]), 97 * 89)
        self.assertGreaterEqual(min(hf["heights"]), 0.0)

        # Central pit floor is flat at y = 0.0m
        self.assertAlmostEqual(sample_desert_height(0.0, 0.0), 0.0, places=2)
        self.assertAlmostEqual(sample_desert_height(-6.0, -4.0), 0.0, places=2)
        self.assertAlmostEqual(sample_desert_height(6.0, 4.0), 0.0, places=2)

        # Perimeter ring road, Adobe village & Concrete Bunker pads sit at y = 4.20m
        self.assertAlmostEqual(sample_desert_height(-30.0, 0.0), 4.2, places=1)
        self.assertAlmostEqual(sample_desert_height(30.0, 0.0), 4.2, places=1)
        self.assertAlmostEqual(sample_desert_height(0.0, -18.0), 4.2, places=1)
        self.assertAlmostEqual(sample_desert_height(0.0, 16.5), 4.2, places=1)

        # South ravine floor under tunnels & wood bridge is carved to y = 0.0m
        self.assertAlmostEqual(sample_desert_height(-8.0, 26.0), 0.0, places=2)
        self.assertAlmostEqual(sample_desert_height(0.0, 26.0), 0.0, places=2)
        self.assertAlmostEqual(sample_desert_height(8.0, 26.0), 0.0, places=2)

        # Outer sandstone canyon walls rise dramatically >= 13m
        self.assertGreaterEqual(sample_desert_height(-46.0, 0.0), 13.0)
        self.assertGreaterEqual(sample_desert_height(46.0, 0.0), 13.0)
        self.assertGreaterEqual(sample_desert_height(0.0, 42.0), 13.0)

    def test_southeast_sand_ramp_is_smoothly_walkable(self) -> None:
        # Walk centerline from East mouth of South Ravine (y=0) up to SE bunker road (y=4.2)
        ramp_pts = [
            (20.0 + i * 0.5, 26.0) for i in range(17)
        ] + [
            (28.0, 26.0 - j * 0.5) for j in range(1, 27)
        ]
        heights = [sample_desert_height(x, z) for x, z in ramp_pts]
        self.assertAlmostEqual(heights[0], 0.0, places=1)
        self.assertAlmostEqual(heights[-1], 4.2, places=1)
        max_step = max(abs(heights[i + 1] - heights[i]) for i in range(len(heights) - 1))
        self.assertLessEqual(max_step, 0.36, f"SE sand ramp step too steep: {max_step:.3f}m")

    def test_tunnels_stairs_and_spawns_integrity(self) -> None:
        layout = build_desert_layout()
        colliders = build_desert_colliders(layout)
        self.assertEqual(colliders["mapId"], "desert")
        self.assertGreaterEqual(colliders["bounds"]["maxY"], 12.0)

        # Verify South West rock-arch tunnel & East wooden bridge have >= 3.0m clear headroom under y=4.2 deck
        west_arch_decks = [s for s in colliders["walkableSlabs"] if s["tag"] == "south_arch_deck"]
        wood_bridge_decks = [s for s in colliders["walkableSlabs"] if s["tag"] == "south_wood_bridge"]
        self.assertGreaterEqual(len(west_arch_decks), 1)
        self.assertGreaterEqual(len(wood_bridge_decks), 1)
        for deck in west_arch_decks + wood_bridge_decks:
            self.assertAlmostEqual(deck["y1"], 4.2, places=2)
            self.assertGreaterEqual(deck["y0"], 3.1, f"Tunnel ceiling too low on {deck['tag']}: y0={deck['y0']}")

        # Verify every stair step has riser <= 0.44m (auto step-up compatible)
        stair_slabs = [s for s in colliders["walkableSlabs"] if "stair" in s["tag"]]
        self.assertGreaterEqual(len(stair_slabs), 60)
        for st in layout["stairs"]:
            riser = abs(st["topY"] - st["baseY"]) / st["steps"]
            self.assertLessEqual(riser, 0.44, f"Stair {st['id']} riser {riser:.3f}m > 0.44m")

        # Verify spawns (9 Team A, 9 Team B, >=10 FFA) are inside bounds & clear of all solid colliders
        spawns = colliders["spawns"]
        self.assertEqual(len(spawns["A"]), 9)
        self.assertEqual(len(spawns["B"]), 9)
        self.assertGreaterEqual(len(spawns["FFA"]), 10)
        b = colliders["bounds"]
        for group_name, pts in spawns.items():
            for idx, sp in enumerate(pts):
                x, y, z = sp["x"], sp["y"], sp["z"]
                self.assertGreater(x, b["minX"] + 1.0)
                self.assertLess(x, b["maxX"] - 1.0)
                self.assertGreater(z, b["minZ"] + 1.0)
                self.assertLess(z, b["maxZ"] - 1.0)
                for box in colliders["boxes"]:
                    self.assertFalse(
                        _point_in_solid_box(x, y, z, box, margin=0.55),
                        f"Spawn {group_name}[{idx}] ({x},{y},{z}) overlaps box {box}",
                    )
                for obb in colliders["obbs"]:
                    self.assertFalse(
                        _point_in_solid_obb(x, y, z, obb, margin=0.55),
                        f"Spawn {group_name}[{idx}] ({x},{y},{z}) overlaps obb {obb}",
                    )

    def test_unified_desert_glb_and_shared_json_export(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            dist_dir = tmp_path / "dist"
            shared_dir = tmp_path / "shared"
            assets_dir = tmp_path / "assets"
            js_manifest = tmp_path / "js" / "maps_manifest.js"

            artifacts, manifest = build_unified_maps(
                output_dir=dist_dir,
                map_ids=("desert",),
                texture_size=256,
                seed=42,
                shared_maps_dir=shared_dir,
                manifest_js_path=js_manifest,
                assets_dir=assets_dir,
                prune_legacy=True,
            )
            self.assertEqual([a.name for a in artifacts], ["map_desert"])
            glb_path = dist_dir / "map_desert.glb"
            self.assertTrue(glb_path.is_file())
            self.assertFalse((dist_dir / "map_desert.bundle.js").exists())
            self.assertEqual(list(assets_dir.glob("desert_*.png")), [])

            raw = glb_path.read_bytes()
            self.assertLess(len(raw), 25 * 1024 * 1024)
            stats = inspect_glb_stats(raw)
            self.assertGreater(stats["triangles"], 1000)

            # Ensure zero Draco extension so Three.js r128 GLTFLoader loads offline directly
            gltf, _ = parse_glb(raw)
            self.assertNotIn("KHR_draco_mesh_compression", gltf.get("extensionsRequired", []))
            meta = gltf["scenes"][0]["extras"]["fpsMapMeta"]
            self.assertEqual(meta["mapId"], "desert")
            for inst in meta["bvhInstances"]:
                self.assertIn(inst["protoName"], meta["bvhPrototypes"])

            layout_path = shared_dir / "desert_layout.json"
            colliders_path = shared_dir / "desert_colliders.json"
            self.assertTrue(layout_path.is_file())
            self.assertTrue(colliders_path.is_file())
            col = json.loads(colliders_path.read_text(encoding="utf-8"))
            self.assertEqual(col["mapId"], "desert")
            self.assertEqual(col["heightfield"]["gridW"], 97)
            self.assertEqual(manifest["maps"]["desert"]["bytes"], len(raw))

    def test_unified_maps_cli_manifest_and_bvh_completeness(self) -> None:
        manifest = json.loads(Path("shared/maps/maps_manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(set(manifest["maps"].keys()), {"military", "biolab", "desert", "harbor"})
        for map_id, entry in manifest["maps"].items():
            glb_path = Path("model/dist") / f"map_{map_id}.glb"
            self.assertTrue(glb_path.is_file())
            self.assertLess(glb_path.stat().st_size, 25 * 1024 * 1024)
            self.assertEqual(entry["bytes"], glb_path.stat().st_size)
            gltf, _ = parse_glb(glb_path.read_bytes())
            meta = gltf["scenes"][0]["extras"]["fpsMapMeta"]
            for inst in meta["bvhInstances"]:
                self.assertIn(inst["protoName"], meta["bvhPrototypes"])
        self.assertEqual(list(Path("public/assets").glob("desert_*.png")), [])

    def test_every_layout_visual_has_matching_collider_and_clean_heights(self) -> None:
        layout = build_desert_layout()
        col = build_desert_colliders(layout)
        boxes = col["boxes"]
        obbs = col["obbs"]
        slabs = col["walkableSlabs"]

        # 1. Every placed GLB object must map to >= 1 collider or walkable slab
        for obj in layout["objects"]:
            px, py, pz = obj["position"]
            asset = obj["asset"]
            if asset == "desert_watchtower":
                self.assertTrue(any(s["tag"] == "watchtower_deck" and math.hypot((s["x0"] + s["x1"]) * 0.5 - px, (s["z0"] + s["z1"]) * 0.5 - pz) < 0.2 for s in slabs), f"Missing watchtower collider for {obj['id']}")
            elif asset == "desert_catwalk_stair":
                self.assertTrue(any("stair_stair_pit" in s["tag"] and abs((s["x0"] + s["x1"]) * 0.5 - px) < 0.25 for s in slabs), f"Missing stair slab for {obj['id']}")
            elif asset == "desert_suspension_bridge":
                self.assertTrue(any(s["tag"] == "suspension_bridge" for s in slabs), f"Missing bridge collider for {obj['id']}")
            elif asset == "desert_radar":
                self.assertTrue(any(b["tag"] == "desert_radar" and math.hypot((b["x0"] + b["x1"]) * 0.5 - px, (b["z0"] + b["z1"]) * 0.5 - pz) < 0.2 for b in boxes), f"Missing radar collider for {obj['id']}")
            elif asset == "oil_barrel":
                self.assertTrue(any(b["tag"] == "oil_barrel" and math.hypot((b["x0"] + b["x1"]) * 0.5 - px, (b["z0"] + b["z1"]) * 0.5 - pz) < 0.2 for b in boxes), f"Missing oil_barrel collider for {obj['id']}")
            else:
                expected_tag = "desert_jeep_hood" if asset == "desert_jeep" else asset
                self.assertTrue(any(o["tag"] == expected_tag and _dist_xz_obb(px, pz, o) < 0.25 for o in obbs), f"Missing OBB collider for {obj['id']} ({asset})")

        # 2. Cliff buttresses, rock clusters, rim fences, pit alcoves & cliff outposts must all have colliders
        for idx, cb in enumerate(layout["cliffButtresses"]):
            px, _, pz = cb["pos"]
            hits = [o for o in obbs if o["tag"] == "cliff_buttress" and _dist_xz_obb(px, pz, o) < 4.5]
            self.assertGreaterEqual(len(hits), 3, f"cliffButtresses[{idx}] missing multi-tier OBB colliders")

        for idx, rc in enumerate(layout["rockClusters"]):
            px, _, pz = rc["pos"]
            hits = [o for o in obbs if o["tag"] in ("desert_rock_walkable", "desert_rock_wall") and _dist_xz_obb(px, pz, o) < 2.2]
            self.assertGreaterEqual(len(hits), 2, f"rockClusters[{idx}] missing OBB colliders")
            for o in hits:
                h_full = float(o["hy"]) * 2.0
                self.assertFalse(1.20 < h_full < 1.65, f"rockClusters[{idx}] collider fell in 1.21-1.60m deadzone: {h_full:.2f}m")

        for rf in layout["rimFences"]:
            mx = 0.5 * (rf["p0"][0] + rf["p1"][0])
            mz = 0.5 * (rf["p0"][1] + rf["p1"][1])
            self.assertTrue(any(o["tag"] == "rim_fence" and _dist_xz_obb(mx, mz, o) < 0.1 for o in obbs), f"Missing collider for {rf['id']}")

        for alc in layout["pitAlcoves"]:
            px, _, pz = alc["pos"]
            backs = [o for o in obbs if o["tag"] == "pit_alcove_back" and _dist_xz_obb(px, pz, o) < 1.5]
            piers = [o for o in obbs if o["tag"] == "pit_alcove_pier" and _dist_xz_obb(px, pz, o) < 3.5]
            brows = [o for o in obbs if o["tag"] == "pit_alcove_brow" and _dist_xz_obb(px, pz, o) < 1.5]
            self.assertEqual(len(backs), 1, f"Alcove {alc['id']} missing back collider")
            self.assertEqual(len(piers), 2, f"Alcove {alc['id']} missing pier colliders")
            self.assertEqual(len(brows), 1, f"Alcove {alc['id']} missing brow collider")

        for op in layout["cliffOutposts"]:
            px, _, pz = op["pos"]
            hits = [o for o in obbs if o["tag"] == "cliff_outpost" and _dist_xz_obb(px, pz, o) < op.get("walkwayLen", 12.0)]
            self.assertGreaterEqual(len(hits), 4, f"Outpost {op['id']} missing support pier/deck colliders")


if __name__ == "__main__":
    unittest.main()

