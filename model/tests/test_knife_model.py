from __future__ import annotations

import io
import unittest
from pathlib import Path
import numpy as np
from PIL import Image

from model.core.glb_exporter import parse_glb
from model.weapons.knife import (
    KNIFE_CLIP_NAMES,
    build_knife_viewmodel_glb,
    build_knife_world_glb,
)


def _read_f32_accessor(gltf: dict, bin_bytes: bytes, acc_idx: int, comps: int) -> np.ndarray:
    acc = gltf["accessors"][acc_idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    off = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    arr = np.frombuffer(bin_bytes, dtype=np.float32, count=acc["count"] * comps, offset=off)
    return arr if comps == 1 else arr.reshape(-1, comps)


class KnifeModelTests(unittest.TestCase):
    def test_source_glbs_available_in_assets_or_root(self) -> None:
        assets_dir = Path(__file__).resolve().parents[1] / "assets"
        repo_root = Path(__file__).resolve().parents[2]
        self.assertTrue((assets_dir / "m9_bayonet_knife.glb").is_file() or (repo_root / "m9_bayonet_knife.glb").is_file())
        self.assertTrue((assets_dir / "knife_animated.glb").is_file() or (repo_root / "knife_animated.glb").is_file())

    def test_build_knife_world_glb_is_metric_and_minus_z_forward(self) -> None:
        glb_bytes = build_knife_world_glb(texture_size=512)
        gltf, bin_bytes = parse_glb(glb_bytes)

        self.assertEqual(len(gltf["meshes"]), 1)
        pos_idx = gltf["meshes"][0]["primitives"][0]["attributes"]["POSITION"]
        pos = _read_f32_accessor(gltf, bin_bytes, pos_idx, 3)
        extents = pos.max(axis=0) - pos.min(axis=0)

        self.assertGreater(extents[2], 0.30)
        self.assertLess(extents[2], 0.42)
        self.assertLess(pos[:, 2].min(), -0.24)
        self.assertGreater(pos[:, 2].max(), 0.05)

        for img_meta in gltf.get("images", []):
            bv = gltf["bufferViews"][img_meta["bufferView"]]
            raw = bin_bytes[bv.get("byteOffset", 0) : bv.get("byteOffset", 0) + bv["byteLength"]]
            with Image.open(io.BytesIO(raw)) as im:
                self.assertLessEqual(max(im.size), 512)

    def test_build_knife_viewmodel_glb_exports_retargeted_sockets_blade_anchors_and_seven_clips(self) -> None:
        glb_bytes = build_knife_viewmodel_glb(texture_size=512)
        gltf, bin_bytes = parse_glb(glb_bytes)

        # Pure weapon viewmodel: M9 mesh attached cleanly under right socket so fps_arms.glb owns both player arms
        self.assertEqual(len(gltf["meshes"]), 1)
        self.assertEqual(gltf["meshes"][0]["name"], "M9_M9_0")

        node_by_name = {n.get("name"): i for i, n in enumerate(gltf["nodes"])}
        for req in ("knife_left_socket", "knife_right_socket", "knife_blade_mount", "knife_blade_mesh", "blade_base", "blade_tip"):
            self.assertIn(req, node_by_name)

        r_idx = node_by_name["knife_right_socket"]
        b_idx = node_by_name["knife_blade_mount"]
        self.assertIn(b_idx, gltf["nodes"][r_idx].get("children", []))

        anim_names = [a["name"] for a in gltf.get("animations", [])]
        self.assertEqual(anim_names, list(KNIFE_CLIP_NAMES))

        # Verify all animated wrist positions stay well inside fps_arms shoulder comfort reach (<= 0.488m)
        l_sh = np.array([-0.21, -0.26, -0.10], dtype=np.float32)
        r_sh = np.array([0.22, -0.26, -0.04], dtype=np.float32)
        l_idx = node_by_name["knife_left_socket"]

        for anim in gltf["animations"]:
            times = _read_f32_accessor(gltf, bin_bytes, anim["samplers"][0]["input"], 1)
            self.assertAlmostEqual(float(times[0]), 0.0, places=5)
            self.assertGreater(float(times[-1]), 0.35)
            self.assertTrue(np.all(np.diff(times) > 0))
            for ch in anim["channels"]:
                if ch["target"]["path"] != "translation":
                    continue
                vals = _read_f32_accessor(gltf, bin_bytes, anim["samplers"][ch["sampler"]]["output"], 3)
                if ch["target"]["node"] == l_idx:
                    reaches = np.linalg.norm(vals - l_sh[None, :], axis=1)
                    self.assertLessEqual(float(reaches.max()), 0.488, msg=f"{anim['name']} left reach exceeded")
                elif ch["target"]["node"] == r_idx:
                    reaches = np.linalg.norm(vals - r_sh[None, :], axis=1)
                    self.assertLessEqual(float(reaches.max()), 0.488, msg=f"{anim['name']} right reach exceeded")


if __name__ == "__main__":
    unittest.main()

