"""Tests (Happy & Unhappy paths) for Mixamo-ready female character asset optimization & FBX/GLB prep."""

from __future__ import annotations

import base64
import json
from pathlib import Path
import re
import struct
import unittest

from PIL import Image


REPO_ROOT = Path(__file__).resolve().parents[2]
PREP_FBX = REPO_ROOT / "model" / "assets" / "female_ready_for_rig.fbx"
PREP_GLB = REPO_ROOT / "model" / "assets" / "female_ready_for_rig.glb"
PREP_TEX = REPO_ROOT / "model" / "assets" / "female_textures" / "female_basecolor.png"
DIST_FEMALE_GLB = REPO_ROOT / "model" / "dist" / "soldier_female.glb"
DIST_FEMALE_BUNDLE = REPO_ROOT / "model" / "dist" / "soldier_female.bundle.js"
EXPECTED_FEMALE_CLIPS = {
    "idle",
    "showcase_idle",
    "run",
    "crouch",
    "crouch_forward",
    "crouch_backward",
    "crouch_left",
    "crouch_right",
    "jump",
    "prone",
    "prone_move",
}


def inspect_glb_summary(glb_path: Path) -> dict:
    if not glb_path.is_file():
        raise FileNotFoundError(f"GLB asset not found: {glb_path}")
    raw = glb_path.read_bytes()
    magic, _, _ = struct.unpack_from("<III", raw, 0)
    if magic != 0x46546C67:
        raise ValueError(f"Invalid GLB magic header in {glb_path}")
    json_len, _ = struct.unpack_from("<II", raw, 12)
    gltf = json.loads(raw[20 : 20 + json_len].decode("utf-8"))

    tris = 0
    vmin = [1e9, 1e9, 1e9]
    vmax = [-1e9, -1e9, -1e9]
    for mesh in gltf.get("meshes", []):
        mname = mesh.get("name") or ""
        is_aux_patch = mname.startswith(("team_armband", "head_team_iff"))
        for prim in mesh.get("primitives", []):
            pos_idx = prim.get("attributes", {}).get("POSITION")
            if pos_idx is not None and not is_aux_patch:
                acc = gltf["accessors"][pos_idx]
                if "min" in acc and "max" in acc:
                    for i in range(3):
                        vmin[i] = min(vmin[i], acc["min"][i])
                        vmax[i] = max(vmax[i], acc["max"][i])
            idx_acc = prim.get("indices")
            if idx_acc is not None:
                tris += gltf["accessors"][idx_acc]["count"] // 3
            elif pos_idx is not None:
                tris += gltf["accessors"][pos_idx]["count"] // 3

    skins = gltf.get("skins", [])
    return {
        "bytes": len(raw),
        "meshes": [m.get("name") for m in gltf.get("meshes", [])],
        "nodes": [n.get("name") for n in gltf.get("nodes", [])],
        "materials": [
            {"name": m.get("name"), "doubleSided": bool(m.get("doubleSided", False))}
            for m in gltf.get("materials", [])
        ],
        "skin_joints": len(skins[0]["joints"]) if skins else 0,
        "animations": [a.get("name") for a in gltf.get("animations", [])],
        "tris": tris,
        "height_m": vmax[1] - vmin[1],
        "min_y": vmin[1],
    }


class TestFemaleCharacterPrep(unittest.TestCase):
    def test_missing_glb_raises_file_not_found(self) -> None:
        with self.assertRaises(FileNotFoundError):
            inspect_glb_summary(REPO_ROOT / "model" / "assets" / "__missing_character__.glb")

    def test_female_ready_for_rig_fbx_glb_and_texture_meet_budget(self) -> None:
        self.assertTrue(PREP_FBX.is_file(), f"Missing FBX for Mixamo: {PREP_FBX}")
        self.assertLessEqual(PREP_FBX.stat().st_size, 12 * 1024 * 1024)

        summary = inspect_glb_summary(PREP_GLB)
        self.assertEqual(len(summary["meshes"]), 1)
        self.assertIn("Female_Soldier", summary["nodes"])
        self.assertGreaterEqual(summary["tris"], 15000)
        self.assertLessEqual(summary["tris"], 30000)
        self.assertGreaterEqual(summary["height_m"], 1.73)
        self.assertLessEqual(summary["height_m"], 1.79)
        self.assertAlmostEqual(summary["min_y"], 0.0, delta=0.03)
        self.assertEqual(summary["materials"][0]["name"], "Female_Operator_PBR")
        self.assertFalse(summary["materials"][0]["doubleSided"])

        self.assertTrue(PREP_TEX.is_file(), f"Missing 1024px basecolor PNG: {PREP_TEX}")
        with Image.open(PREP_TEX) as img:
            self.assertEqual(img.size, (1024, 1024))

    def test_built_soldier_female_glb_and_bundle_complete(self) -> None:
        summary = inspect_glb_summary(DIST_FEMALE_GLB)
        self.assertGreaterEqual(summary["skin_joints"], 60)
        self.assertTrue(EXPECTED_FEMALE_CLIPS.issubset(set(summary["animations"])), summary["animations"])
        self.assertIn("weapon_mount", summary["nodes"])
        self.assertIn("team_armband_L", summary["nodes"])
        self.assertIn("team_armband_R", summary["nodes"])
        self.assertNotIn("head_team_iff", summary["nodes"])

        mat_map = {m["name"]: m for m in summary["materials"]}
        self.assertIn("Female_Operator_PBR", mat_map)
        self.assertFalse(mat_map["Female_Operator_PBR"]["doubleSided"])
        self.assertIn("TeamColor", mat_map)

        self.assertGreaterEqual(summary["tris"], 15000)
        self.assertLessEqual(summary["tris"], 30000)
        self.assertGreaterEqual(summary["height_m"], 1.73)
        self.assertLessEqual(summary["height_m"], 1.79)
        self.assertAlmostEqual(summary["min_y"], 0.0, delta=0.04)

        self.assertTrue(DIST_FEMALE_BUNDLE.is_file(), f"Missing bundle: {DIST_FEMALE_BUNDLE}")
        bundle_txt = DIST_FEMALE_BUNDLE.read_text(encoding="utf-8")
        match = re.search(r'FPS_MODELS\["soldier_female"\]\s*=\s*"([^"]+)"', bundle_txt)
        self.assertIsNotNone(match)
        self.assertEqual(base64.b64decode(match.group(1)), DIST_FEMALE_GLB.read_bytes())


if __name__ == "__main__":
    unittest.main()

