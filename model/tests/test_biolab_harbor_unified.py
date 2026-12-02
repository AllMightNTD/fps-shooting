"""Unit tests for unified BioLab and Harbor single-GLB map builders."""

from __future__ import annotations

import io
import unittest

import numpy as np
from PIL import Image

from model.core import parse_glb
from model.maps import (
    build_biolab_layout,
    build_harbor_layout,
    build_unified_biolab_glb,
    build_unified_harbor_glb,
)


class TestBiolabHarborUnified(unittest.TestCase):
    def _assert_glb_integrity(self, gltf: dict, bin_chunk: bytes) -> None:
        node_names = [n["name"] for n in gltf["nodes"]]
        self.assertEqual(len(node_names), len(set(node_names)), "Duplicate GLB node names detected")
        for bv in gltf["bufferViews"]:
            self.assertGreater(bv["byteLength"], 0)
            self.assertLessEqual(bv["byteOffset"] + bv["byteLength"], len(bin_chunk))
        for acc in gltf["accessors"]:
            if "min" in acc:
                self.assertTrue(np.all(np.isfinite(acc["min"])))
            if "max" in acc:
                self.assertTrue(np.all(np.isfinite(acc["max"])))

    def test_unified_biolab_and_harbor_glbs(self) -> None:
        # Arrange & Act: BioLab unified GLB
        bio_bytes = build_unified_biolab_glb(tex_size=128, surface_size=256)

        # Assert BioLab size, hierarchy, BVH prototypes, instanced batches, and textures
        self.assertLess(len(bio_bytes), 10 * 1024 * 1024)
        bio_gltf, bio_bin = parse_glb(bio_bytes)
        self._assert_glb_integrity(bio_gltf, bio_bin)

        bio_nodes = {n["name"] for n in bio_gltf["nodes"]}
        self.assertTrue({"StaticRoot", "PrototypesRoot", "TexturesRoot"}.issubset(bio_nodes))
        self.assertTrue({"biolab_ground", "biolab_concrete_structure", "biolab_steel_trusses_and_rails"}.issubset(bio_nodes))

        bio_tex_names = {t["name"] for t in bio_gltf.get("textures", [])}
        self.assertTrue(any("uBioMask" in name for name in bio_tex_names), f"Missing uBioMask in {bio_tex_names}")

        bio_meta = bio_gltf["scenes"][0]["extras"]["fpsMapMeta"]
        self.assertEqual(bio_meta["mapId"], "biolab")
        self.assertTrue({"bio_core", "bio_stair", "bio_blast_door"}.issubset(bio_meta["bvhPrototypes"].keys()))

        for proto_key, proto_info in bio_meta["bvhPrototypes"].items():
            self.assertIn(proto_info["nodeName"], bio_nodes)
            self.assertGreater(proto_info["triCount"], 0)
            self.assertGreater(proto_info["nodeCount"], 0)

        bio_layout = build_biolab_layout()
        expected_bvh_ids = {o["id"] for o in bio_layout["objects"] if o.get("bvhCollision")}
        actual_bvh_ids = {inst["id"] for inst in bio_meta["bvhInstances"]}
        self.assertEqual(actual_bvh_ids, expected_bvh_ids)
        for inst in bio_meta["bvhInstances"]:
            self.assertIn(inst["protoName"], bio_meta["bvhPrototypes"])
            self.assertEqual(len(inst["invMatrix"]), 16)
            self.assertTrue(np.all(np.isfinite(inst["invMatrix"])))
            wb = inst["worldBox"]
            self.assertLess(wb["x0"], wb["x1"])
            self.assertLess(wb["y0"], wb["y1"])
            self.assertLess(wb["z0"], wb["z1"])

        groups_by_name = {g["name"]: g for g in bio_meta["instancedGroups"]}
        self.assertIn("biolab_light_shafts", groups_by_name)
        self.assertEqual(groups_by_name["biolab_light_shafts"]["qualityRole"], "shafts")
        for grp in bio_meta["instancedGroups"]:
            self.assertIn(grp["protoNodeName"], bio_nodes)
            self.assertGreater(grp["count"], 0)
            mat_bv = bio_gltf["bufferViews"][grp["matricesBv"]]
            self.assertEqual(mat_bv["byteLength"], grp["count"] * 16 * 4)

        # Verify column-major translation convention at indices [12, 13, 14] for stairs BVH & pelican cases
        stair_inst = next(i for i in bio_meta["bvhInstances"] if i["id"] == "stair_nw")
        self.assertAlmostEqual(stair_inst["invMatrix"][12], 10.2, places=3)
        self.assertAlmostEqual(stair_inst["invMatrix"][14], -4.6, places=3)

        case_grp = groups_by_name["inst_bio_pelican_case_bio_case_body"]
        case_bv = bio_gltf["bufferViews"][case_grp["matricesBv"]]
        case_mats = np.frombuffer(
            bio_bin[case_bv["byteOffset"] : case_bv["byteOffset"] + case_bv["byteLength"]],
            dtype="<f4",
        ).reshape(case_grp["count"], 16)
        first_case = next(o for o in bio_layout["objects"] if o["asset"] == "bio_pelican_case")
        np.testing.assert_allclose(case_mats[0, 12:15], first_case["position"], atol=1e-4)

        # Verify BioLab static shadow metadata, flicker additive/depthWrite extras, and steam qualityRole="details"
        bio_nodes_by_name = {n["name"]: n for n in bio_gltf["nodes"]}
        for node_name, exp_cast, exp_recv in (
            ("biolab_ground", False, True),
            ("biolab_concrete_structure", True, True),
            ("biolab_catwalk_grates", True, True),
            ("biolab_steel_trusses_and_rails", True, True),
            ("biolab_signs_biolab", False, False),
            ("biolab_flicker_lamp_0", False, False),
        ):
            ex = bio_nodes_by_name[node_name].get("extras", {})
            self.assertIs(ex.get("castShadow"), exp_cast, f"{node_name} castShadow")
            self.assertIs(ex.get("receiveShadow"), exp_recv, f"{node_name} receiveShadow")

        for idx in (0, 1):
            for role in ("halo", "bounce"):
                ex = bio_nodes_by_name[f"biolab_flicker_{role}_{idx}"].get("extras", {})
                self.assertEqual(ex.get("blending"), "additive")
                self.assertIs(ex.get("depthWrite"), False)
                self.assertIs(ex.get("castShadow"), False)
                self.assertIs(ex.get("receiveShadow"), False)

        steam_nodes = [n for n in bio_gltf["nodes"] if n["name"].startswith("biolab_steam_")]
        self.assertEqual(len(steam_nodes), 10)
        for sn in steam_nodes:
            ex = sn.get("extras", {})
            self.assertEqual(ex.get("qualityRole"), "details")
            self.assertIs(ex.get("castShadow"), False)
            self.assertIs(ex.get("receiveShadow"), False)

        # Arrange & Act: Harbor unified GLB
        harbor_bytes = build_unified_harbor_glb(tex_size=256)

        # Assert Harbor size, hierarchy, textures, merged containers, and puddle reflections
        self.assertLess(len(harbor_bytes), 10 * 1024 * 1024)
        harbor_gltf, harbor_bin = parse_glb(harbor_bytes)
        self._assert_glb_integrity(harbor_gltf, harbor_bin)

        harbor_meta = harbor_gltf["scenes"][0]["extras"]["fpsMapMeta"]
        self.assertEqual(harbor_meta["mapId"], "harbor")
        node_names = {n["name"] for n in harbor_gltf["nodes"]}
        self.assertTrue({"StaticRoot", "PrototypesRoot", "TexturesRoot"}.issubset(node_names))
        self.assertTrue(
            {"harbor_ground", "harbor_perimeter_walls", "harbor_lamp_poles", "harbor_lamp_bulbs", "harbor_contact_shadows"}.issubset(node_names)
        )

        harbor_tex_names = {t["name"] for t in harbor_gltf.get("textures", [])}
        for required_tex in ("harbor_asphalt_detail", "harbor_lamp_halo", "harbor_mist"):
            self.assertTrue(
                any(required_tex in name for name in harbor_tex_names),
                f"Missing {required_tex} in {harbor_tex_names}",
            )

        harbor_layout = build_harbor_layout()
        self.assertEqual(harbor_meta["spawns"], harbor_layout["spawns"])
        harbor_groups = {g["name"]: g for g in harbor_meta["instancedGroups"]}
        self.assertIn("harbor_puddle_reflections", harbor_groups)
        refl_grp = harbor_groups["harbor_puddle_reflections"]
        self.assertEqual(refl_grp["count"], len(harbor_layout["containers"]))
        self.assertIsNotNone(refl_grp["colorsBv"])
        self.assertEqual(harbor_gltf["bufferViews"][refl_grp["colorsBv"]]["byteLength"], refl_grp["count"] * 3 * 4)

        # Verify container side texture 2:1 aspect ratio (512x256 when tex_size=256)
        side_imgs = [img for img in harbor_gltf.get("images", []) if "_Side_basecolor" in img["name"]]
        self.assertGreater(len(side_imgs), 0)
        for simg in side_imgs:
            bv = harbor_gltf["bufferViews"][simg["bufferView"]]
            w, h = Image.open(io.BytesIO(harbor_bin[bv["byteOffset"] : bv["byteOffset"] + bv["byteLength"]])).size
            self.assertEqual(w, 2 * h, f"{simg['name']} expected 2:1 aspect, got {w}x{h}")

        # Verify Harbor puddle reflection depthWriteFalse + static node shadow metadata
        self.assertIn("harbor_puddle_reflections", harbor_meta.get("batchStyles", {}).get("depthWriteFalse", []))
        harbor_nodes_by_name = {n["name"]: n for n in harbor_gltf["nodes"]}
        self.assertIs(harbor_nodes_by_name["proto_harbor_puddle_refl"].get("extras", {}).get("depthWrite"), False)
        for node_name, exp_cast, exp_recv in (
            ("harbor_ground", False, True),
            ("harbor_containers_bottom", True, True),
            ("harbor_perimeter_walls", False, False),
            ("harbor_lamp_poles", False, False),
            ("harbor_lamp_bulbs", False, False),
            ("harbor_contact_shadows", False, False),
        ):
            ex = harbor_nodes_by_name[node_name].get("extras", {})
            self.assertIs(ex.get("castShadow"), exp_cast, f"{node_name} castShadow")
            self.assertIs(ex.get("receiveShadow"), exp_recv, f"{node_name} receiveShadow")
        for n in harbor_gltf["nodes"]:
            if n["name"].startswith("harbor_containers_p") and "_" in n["name"][len("harbor_containers_p") :]:
                ex = n.get("extras", {})
                self.assertIs(ex.get("castShadow"), True, f"{n['name']} castShadow")
                self.assertIs(ex.get("receiveShadow"), True, f"{n['name']} receiveShadow")

    def test_invalid_texture_sizes_raise_value_error(self) -> None:
        with self.assertRaises(ValueError):
            build_unified_biolab_glb(tex_size=100, surface_size=256)
        with self.assertRaises(ValueError):
            build_unified_harbor_glb(tex_size=100)


if __name__ == "__main__":
    unittest.main()
