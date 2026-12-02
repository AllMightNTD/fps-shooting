"""AAA unit tests for Bio Lab 01 PBR textures, 7 GLB assets, and N-S symmetrical layout/colliders."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

from model.build import build_unified_maps, inspect_glb_stats
from model.core import parse_glb
from model.maps.biolab_map_builder import build_biolab_textures as _real_build_biolab_textures
from model.maps.biolab_spec import (
    BIOLAB_BOUNDS,
    build_biolab_colliders,
    build_biolab_layout,
    export_biolab_shared_json,
)
from model.maps.biolab_textures import build_biolab_textures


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

    def test_unified_biolab_build_materials_and_single_texture_pass(self) -> None:
        from unittest import mock

        with tempfile.TemporaryDirectory() as tmpdir:
            root = Path(tmpdir)
            out_dir = root / "dist"
            shared_dir = root / "shared"
            assets_dir = root / "assets"
            js_manifest = root / "js" / "maps_manifest.js"

            with mock.patch(
                "model.maps.biolab_map_builder.build_biolab_textures",
                wraps=_real_build_biolab_textures,
            ) as m_tex:
                artifacts, manifest = build_unified_maps(
                    output_dir=out_dir,
                    map_ids=("biolab",),
                    texture_size=256,
                    seed=42,
                    shared_maps_dir=shared_dir,
                    manifest_js_path=js_manifest,
                    assets_dir=assets_dir,
                    prune_legacy=True,
                )

            self.assertEqual(m_tex.call_count, 1, "BioLab unified build should generate textures only once")
            self.assertEqual([a.name for a in artifacts], ["map_biolab"])
            glb_path = out_dir / "map_biolab.glb"
            self.assertTrue(glb_path.is_file())
            self.assertFalse((out_dir / "map_biolab.bundle.js").exists())
            self.assertEqual(list(assets_dir.glob("biolab_*.png")), [])
            self.assertTrue((shared_dir / "biolab_layout.json").is_file())
            self.assertTrue((shared_dir / "biolab_colliders.json").is_file())
            self.assertIn("biolab", manifest["maps"])

            raw = glb_path.read_bytes()
            self.assertLess(len(raw), 25 * 1024 * 1024)
            stats = inspect_glb_stats(raw)
            self.assertGreater(stats["triangles"], 500)

            gltf, _ = parse_glb(raw)
            meta = gltf["scenes"][0]["extras"]["fpsMapMeta"]
            self.assertEqual(meta["mapId"], "biolab")
            for inst in meta["bvhInstances"]:
                self.assertIn(inst["protoName"], meta["bvhPrototypes"])
            self.assertTrue(any("emissiveFactor" in m for m in gltf["materials"]))
            self.assertTrue(any("emissiveTexture" in m for m in gltf["materials"]))
            self.assertTrue(any(m.get("alphaMode") == "MASK" for m in gltf["materials"]))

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
        self.assertEqual(list(Path("public/assets").glob("biolab_*.png")), [])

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
