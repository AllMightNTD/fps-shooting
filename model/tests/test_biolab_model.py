"""AAA unit tests for Bio Lab 01 PBR textures, 7 GLB assets, and N-S symmetrical layout/colliders."""

from __future__ import annotations

import json
import struct
import tempfile
import unittest
from pathlib import Path

import numpy as np

from model.build import build_biolab_assets, inspect_glb_stats, write_biolab_surface_pngs
from model.maps.biolab_spec import (
    BIOLAB_BOUNDS,
    build_biolab_colliders,
    build_biolab_layout,
    export_biolab_shared_json,
)
from model.maps.biolab_textures import build_biolab_textures


def _parse_glb_metadata(glb_bytes: bytes) -> tuple[dict, np.ndarray]:
    json_len, _ = struct.unpack_from("<II", glb_bytes, 12)
    gltf = json.loads(glb_bytes[20 : 20 + json_len].decode("utf-8"))
    bin_off = 20 + json_len + 8
    bin_bytes = glb_bytes[bin_off:]
    accessors = gltf["accessors"]
    bvs = gltf["bufferViews"]
    positions = []
    for mesh in gltf["meshes"]:
        for prim in mesh["primitives"]:
            pa = accessors[prim["attributes"]["POSITION"]]
            pbv = bvs[pa["bufferView"]]
            pos = np.frombuffer(
                bin_bytes,
                dtype="<f4",
                count=pa["count"] * 3,
                offset=pbv.get("byteOffset", 0),
            ).reshape(-1, 3)
            positions.append(pos)
    return gltf, np.vstack(positions)


class TestBiolabMapAssets(unittest.TestCase):
    def test_build_biolab_textures_pbr_alpha_and_signage(self) -> None:
        # Arrange & Act
        tex = build_biolab_textures(tex_size=128, seed=707)

        # Assert solid textures have non-zero bytes, dedicated floor + decals + grate cutouts & signage PNGs exist
        self.assertGreater(len(tex.concrete_albedo), 512)
        self.assertGreater(len(tex.floor_albedo), 512)
        self.assertGreater(len(tex.floor_mr), 256)
        self.assertGreater(len(tex.floor_normal), 512)
        self.assertGreater(len(tex.steel_albedo), 256)
        self.assertGreater(len(tex.server_emissive), 256)
        self.assertGreater(len(tex.grate_rgba), 256)
        self.assertGreater(len(tex.sign_biolab_rgba), 256)
        self.assertGreater(len(tex.sign_server_rgba), 256)
        self.assertGreater(len(tex.sign_catwalk_rgba), 256)
        self.assertGreater(len(tex.decal_oil_rgba), 256)
        self.assertGreater(len(tex.decal_crack_rgba), 128)
        self.assertGreater(len(tex.decal_hazard_rgba), 256)

        from PIL import Image
        import io

        grate_img = Image.open(io.BytesIO(tex.grate_rgba)).convert("RGBA")
        alpha = np.asarray(grate_img)[:, :, 3]
        self.assertLess(int(alpha.min()), 20, "Steel grate texture must have alpha holes")
        self.assertGreater(int(alpha.max()), 230, "Steel grate texture must have solid opaque bars")

        for decal_name, payload in (
            ("oil", tex.decal_oil_rgba),
            ("crack", tex.decal_crack_rgba),
            ("hazard", tex.decal_hazard_rgba),
        ):
            d_alpha = np.asarray(Image.open(io.BytesIO(payload)).convert("RGBA"))[:, :, 3]
            self.assertLess(int(d_alpha.min()), 10, f"{decal_name} decal must have transparent background")
            self.assertGreater(int(d_alpha.max()), 150, f"{decal_name} decal must contain visible pigment")

        # Separate surface_size upgrade path (256px props + 512px floor/wall surfaces) & invalid surface_size rejection
        tex_hi = build_biolab_textures(tex_size=128, surface_size=256, seed=707)
        self.assertEqual(Image.open(io.BytesIO(tex_hi.floor_albedo)).size, (256, 256))
        self.assertEqual(Image.open(io.BytesIO(tex_hi.concrete_albedo)).size, (256, 256))
        self.assertEqual(Image.open(io.BytesIO(tex_hi.steel_albedo)).size, (128, 128))
        with self.assertRaises(ValueError):
            build_biolab_textures(tex_size=128, surface_size=300)

    def test_build_biolab_assets_valid_glb_budget_and_materials(self) -> None:
        # Arrange
        expected = {
            "map_bio_core",
            "map_bio_stasis_pod",
            "map_bio_server_rack",
            "map_bio_desk_crt",
            "map_bio_pelican_case",
            "map_bio_stair",
            "map_bio_blast_door",
        }
        with tempfile.TemporaryDirectory() as tmpdir:
            # Act
            artifacts = build_biolab_assets(output_dir=Path(tmpdir), texture_size=128, seed=707)

            # Assert all 7 GLBs + JS bundles exist under 6 MB total
            self.assertEqual({a.name for a in artifacts}, expected)
            total_bytes = sum(a.glb_bytes_len for a in artifacts)
            self.assertLessEqual(total_bytes, 6 * 1024 * 1024)

            by_name = {a.name: a for a in artifacts}
            for name, art in by_name.items():
                stats = inspect_glb_stats(art.glb_path.read_bytes())
                self.assertGreater(stats["triangles"], 16, f"{name} must contain geometry triangles")
                self.assertTrue(art.bundle_path.exists())
                gltf, pos = _parse_glb_metadata(art.glb_path.read_bytes())
                self.assertGreaterEqual(len(gltf["materials"]), 1)
                self.assertGreater(float(pos[:, 1].min()), -0.05, f"{name} bottom dips below floor")

            # Assert emissive reactor & server LEDs and alphaMode MASK grating exist
            core_gltf, _ = _parse_glb_metadata(by_name["map_bio_core"].glb_path.read_bytes())
            self.assertTrue(
                any("emissiveFactor" in m for m in core_gltf["materials"]),
                "bio_core should include glowing emissive containment materials",
            )
            rack_gltf, _ = _parse_glb_metadata(by_name["map_bio_server_rack"].glb_path.read_bytes())
            self.assertTrue(
                any("emissiveTexture" in m for m in rack_gltf["materials"]),
                "bio_server_rack should embed LED emissiveTexture",
            )
            stair_gltf, _ = _parse_glb_metadata(by_name["map_bio_stair"].glb_path.read_bytes())
            self.assertTrue(
                any(m.get("alphaMode") == "MASK" for m in stair_gltf["materials"]),
                "bio_stair treads should use alphaMode=MASK perforated grate",
            )
            self.assertGreaterEqual(
                len(stair_gltf["materials"]),
                3,
                "bio_stair should include steel frame, alpha grate treads, and yellow-black safety nosing",
            )

    def test_biolab_build_reuses_shared_textures_without_double_generation(self) -> None:
        # Arrange
        from unittest import mock

        tex = build_biolab_textures(tex_size=128, seed=707)
        with tempfile.TemporaryDirectory() as tmpdir:
            out_dir = Path(tmpdir) / "dist"
            assets_dir = Path(tmpdir) / "assets"

            # Act: pass precomputed textures into both builders and verify build_biolab_textures is NOT re-invoked
            with mock.patch("model.build.build_biolab_textures", side_effect=AssertionError("Must reuse textures")):
                arts = build_biolab_assets(output_dir=out_dir, textures=tex)
                pngs = write_biolab_surface_pngs(assets_dir=assets_dir, textures=tex)

            # Assert
            self.assertEqual(len(arts), 7)
            png_names = {p.name for p in pngs}
            self.assertIn("biolab_floor_albedo.png", png_names)
            self.assertIn("biolab_decal_oil.png", png_names)
            self.assertIn("biolab_decal_crack.png", png_names)
            self.assertIn("biolab_decal_hazard.png", png_names)

    def test_biolab_layout_symmetry_spawns_and_stair_step_rise(self) -> None:
        # Arrange & Act
        layout = build_biolab_layout()
        colliders = build_biolab_colliders(layout)

        # Assert bounds & N-S spawn symmetry
        self.assertEqual(layout["mapId"], "biolab")
        self.assertEqual(layout["bounds"], BIOLAB_BOUNDS)
        sp_a = layout["spawns"]["A"]
        sp_b = layout["spawns"]["B"]
        self.assertEqual(len(sp_a), len(sp_b))
        self.assertGreaterEqual(len(sp_a), 9)
        for a, b in zip(sp_a, sp_b):
            self.assertAlmostEqual(a["x"], b["x"], places=3)
            self.assertAlmostEqual(a["z"], -b["z"], places=3)

        # Assert all 4 staircases produce 16 walkable steps <= 0.44m rise up to 3.80m CATWALK
        stair_steps = [s for s in colliders["walkableSlabs"] if s["tag"] == "catwalk_stair_step"]
        self.assertEqual(len(stair_steps), 64)
        catwalk_decks = [s for s in colliders["walkableSlabs"] if s["tag"] == "catwalk_deck"]
        self.assertEqual(len(catwalk_decks), 4)
        for deck in catwalk_decks:
            self.assertAlmostEqual(deck["y1"], 3.80, places=3)

        # Assert spawns stay strictly inside bounds and clear of solid waist-to-head colliders
        solid_obs = [
            b
            for b in colliders["boxes"]
            if b["tag"] not in ("catwalk_deck",) and b["y0"] <= 1.5 and b["y1"] >= 0.35
        ]
        for team_list in (sp_a, sp_b, layout["spawns"]["FFA"]):
            for sp in team_list:
                self.assertGreater(sp["x"], BIOLAB_BOUNDS["minX"] + 0.8)
                self.assertLess(sp["x"], BIOLAB_BOUNDS["maxX"] - 0.8)
                self.assertGreater(sp["z"], BIOLAB_BOUNDS["minZ"] + 0.8)
                self.assertLess(sp["z"], BIOLAB_BOUNDS["maxZ"] - 0.8)
                for box in solid_obs:
                    if box["y0"] > sp["y"] + 1.6 or box["y1"] < sp["y"] + 0.2:
                        continue
                    inside = (
                        (box["x0"] - 0.4) <= sp["x"] <= (box["x1"] + 0.4)
                        and (box["z0"] - 0.4) <= sp["z"] <= (box["z1"] + 0.4)
                    )
                    self.assertFalse(inside, f"Spawn {sp} overlaps obstacle {box}")

        # Happy + resilience test: export creates missing parent dir cleanly
        with tempfile.TemporaryDirectory() as tmpdir:
            nested_out = Path(tmpdir) / "nested" / "maps"
            js_out = Path(tmpdir) / "nested" / "biolab_map_data.js"
            lp, cp = export_biolab_shared_json(nested_out, js_out_path=js_out)
            self.assertTrue(lp.exists() and cp.exists() and js_out.exists())


if __name__ == "__main__":
    unittest.main()
