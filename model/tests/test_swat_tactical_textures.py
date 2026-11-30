"""AAA unit tests (Happy & Unhappy paths) for SWAT tactical charcoal armor + urban digital camo textures."""

from __future__ import annotations

import importlib.util
from pathlib import Path
import tempfile
import unittest

import numpy as np
from PIL import Image


REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT_PATH = REPO_ROOT / "scripts" / "blender" / "recolor_swat_tactical.py"
PREP_GLB = REPO_ROOT / "model" / "assets" / "fsb_ready_for_rig.glb"
SRC_BASECOLOR = REPO_ROOT / "model" / "assets" / "fsb_textures" / "fsb_basecolor.png"
SRC_MR = REPO_ROOT / "model" / "assets" / "fsb_textures" / "fsb_mr.png"


def _load_recolor_module():
    spec = importlib.util.spec_from_file_location("recolor_swat_tactical", SCRIPT_PATH)
    if spec is None or spec.loader is None:
        raise ImportError(f"Missing module file: {SCRIPT_PATH}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestSwatTacticalTextures(unittest.TestCase):
    def test_rejects_missing_glb_and_invalid_texture_size(self) -> None:
        # Arrange
        mod = _load_recolor_module()

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            # Act & Assert (Unhappy paths)
            with self.assertRaises(FileNotFoundError):
                mod.recolor_swat_textures(
                    prep_glb=tmp / "missing.glb",
                    out_basecolor=tmp / "bc.png",
                    out_mr=tmp / "mr.png",
                    tex_size=256,
                )
            with self.assertRaises(ValueError):
                mod.recolor_swat_textures(
                    prep_glb=PREP_GLB,
                    out_basecolor=tmp / "bc.png",
                    out_mr=tmp / "mr.png",
                    tex_size=100,
                )

    def test_segments_charcoal_armor_urban_camo_cloth_and_preserves_insignia(self) -> None:
        # Arrange
        mod = _load_recolor_module()
        sz = 256

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            out_bc = tmp / "fsb_basecolor.png"
            out_mr = tmp / "fsb_mr.png"

            # Act
            summary = mod.recolor_swat_textures(
                prep_glb=PREP_GLB,
                out_basecolor=out_bc,
                out_mr=out_mr,
                tex_size=sz,
            )

            # Assert output files and metrics
            self.assertTrue(out_bc.is_file())
            self.assertTrue(out_mr.is_file())
            bc_img = Image.open(out_bc)
            mr_img = Image.open(out_mr)
            self.assertEqual(bc_img.size, (sz, sz))
            self.assertEqual(mr_img.size, (sz, sz))

            bc = np.asarray(bc_img.convert("RGB"), dtype=np.float32)
            mr = np.asarray(mr_img.convert("RGB"), dtype=np.float32)
            masks = mod.rasterize_swat_uv_masks(PREP_GLB, sz)
            armor_m = masks["armor"]
            camo_m = masks["camo"]
            preserve_m = masks["preserve"]

            self.assertGreater(int(armor_m.sum()), int(sz * sz * 0.12))
            self.assertGreater(int(camo_m.sum()), int(sz * sz * 0.12))
            self.assertGreater(int(preserve_m.sum()), 10, "Must preserve vivid yellow LOB/flag patches")

            # Armor: matte dark charcoal, neutral hue, glossier/harder roughness than cloth
            armor_rgb = bc[armor_m]
            self.assertLess(float(armor_rgb.mean()), 68.0)
            armor_spread = np.abs(armor_rgb.max(axis=1) - armor_rgb.min(axis=1)).mean()
            self.assertLess(float(armor_spread), 16.0)
            self.assertLess(float(mr[armor_m, 1].mean()), float(mr[camo_m, 1].mean()) - 15.0)

            # Camo cloth: neutral slate-grey multi-tone digital camo (not green/olive khaki)
            camo_rgb = bc[camo_m]
            self.assertGreater(float(camo_rgb.mean()), 45.0)
            self.assertLess(float(camo_rgb.mean()), 125.0)
            self.assertGreater(float(camo_rgb.std()), 11.0, "Urban digital camo must carry visible tonal contrast")
            self.assertLess(float(np.abs(camo_rgb[:, 0] - camo_rgb[:, 1]).mean()), 14.0)
            self.assertLess(float(np.abs(camo_rgb[:, 2] - camo_rgb[:, 0]).mean()), 18.0)

            # Insignia patches stay vivid yellow/red instead of getting painted over
            ins_rgb = bc[preserve_m]
            self.assertGreater(float(ins_rgb[:, 0].mean()), 120.0)
            self.assertGreater(summary["camo_pixels"], 1000)

    def test_dist_fsb_textures_reflect_redesigned_1024px_tactical_palette(self) -> None:
        # Arrange & Act
        mod = _load_recolor_module()
        with Image.open(SRC_BASECOLOR) as img, Image.open(SRC_MR) as mr_img:
            self.assertEqual(img.size, (1024, 1024))
            self.assertEqual(mr_img.size, (1024, 1024))
            arr = np.asarray(img.convert("RGB"), dtype=np.float32)
            mr = np.asarray(mr_img.convert("RGB"), dtype=np.float32)

        masks = mod.rasterize_swat_uv_masks(PREP_GLB, 1024)
        camo_rgb = arr[masks["camo"]]
        armor_rgb = arr[masks["armor"]]
        self.assertLess(float(armor_rgb.mean()), 65.0)
        self.assertLess(float(np.abs(camo_rgb[:, 0] - camo_rgb[:, 1]).mean()), 14.0)
        self.assertLess(float(mr[masks["armor"], 1].mean()), float(mr[masks["camo"], 1].mean()) - 15.0)


if __name__ == "__main__":
    unittest.main()
