"""Unit tests for unified Military and Desert single-GLB map builders."""

from __future__ import annotations

import io
import unittest

import numpy as np
from PIL import Image

from model.core import parse_glb
from model.maps import (
    build_desert_layout,
    build_military_layout,
    build_unified_desert_glb,
    build_unified_military_glb,
)


class TestMilitaryDesertUnified(unittest.TestCase):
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

    def _assert_bvh_contract(
        self,
        meta: dict,
        layout: dict,
        gltf: dict,
        bin_chunk: bytes,
    ) -> None:
        node_names = {n["name"] for n in gltf["nodes"]}
        for proto_key, proto_info in meta["bvhPrototypes"].items():
            self.assertEqual(proto_info["nodeName"], proto_key)
            self.assertIn(proto_info["nodeName"], node_names)
            self.assertGreater(proto_info["triCount"], 0)
            self.assertGreater(proto_info["nodeCount"], 0)
            self.assertEqual(gltf["bufferViews"][proto_info["triOrderBv"]]["byteLength"], proto_info["triCount"] * 4)
            self.assertEqual(gltf["bufferViews"][proto_info["nodeBoundsBv"]]["byteLength"], proto_info["nodeCount"] * 24)
            self.assertEqual(gltf["bufferViews"][proto_info["nodeMetaBv"]]["byteLength"], proto_info["nodeCount"] * 16)

        expected_bvh_ids = {o["id"] for o in layout["objects"] if o.get("bvhCollision")}
        actual_bvh_ids = {inst["id"] for inst in meta["bvhInstances"]}
        self.assertEqual(actual_bvh_ids, expected_bvh_ids)
        for inst in meta["bvhInstances"]:
            self.assertIn(inst["protoName"], meta["bvhPrototypes"])
            self.assertEqual(len(inst["invMatrix"]), 16)
            self.assertTrue(np.all(np.isfinite(inst["invMatrix"])))
            wb = inst["worldBox"]
            self.assertLess(wb["x0"], wb["x1"])
            self.assertLess(wb["y0"], wb["y1"])
            self.assertLess(wb["z0"], wb["z1"])

        for grp in meta["instancedGroups"]:
            self.assertIn(grp["protoNodeName"], node_names)
            self.assertGreater(grp["count"], 0)
            mat_bv = gltf["bufferViews"][grp["matricesBv"]]
            self.assertEqual(mat_bv["byteLength"], grp["count"] * 16 * 4)
            if grp.get("colorsBv") is not None:
                col_bv = gltf["bufferViews"][grp["colorsBv"]]
                self.assertEqual(col_bv["byteLength"], grp["count"] * 3 * 4)

    def _decode_image(self, gltf: dict, bin_chunk: bytes, image_name: str) -> Image.Image:
        img_info = next(img for img in gltf["images"] if img["name"] == image_name)
        bv = gltf["bufferViews"][img_info["bufferView"]]
        return Image.open(io.BytesIO(bin_chunk[bv["byteOffset"] : bv["byteOffset"] + bv["byteLength"]]))

    def test_unified_military_and_desert_glbs(self) -> None:
        # ---- Military ----
        mil_bytes = build_unified_military_glb(tex_size=128, surface_size=256)
        self.assertLess(len(mil_bytes), 15 * 1024 * 1024)
        mil_gltf, mil_bin = parse_glb(mil_bytes)
        self._assert_glb_integrity(mil_gltf, mil_bin)

        mil_meta = mil_gltf["scenes"][0]["extras"]["fpsMapMeta"]
        self.assertEqual(mil_meta["mapId"], "military")
        mil_layout = build_military_layout()
        self.assertEqual(mil_meta["spawns"], mil_layout["spawns"])

        mil_nodes_by_name = {n["name"]: n for n in mil_gltf["nodes"]}
        self.assertTrue({"StaticRoot", "PrototypesRoot", "TexturesRoot"}.issubset(mil_nodes_by_name))
        self.assertTrue(
            {
                "military_ground",
                "military_sculpted_mountains",
                "military_far_alpine_peaks",
                "military_valley_mist",
                "military_god_ray_shafts",
                "military_perimeter_power_cables",
                "military_watchtower_flag",
            }.issubset(mil_nodes_by_name)
        )

        # Shadow, blending, and qualityRole metadata on static Military nodes
        for node_name, exp_cast, exp_recv in (
            ("military_ground", False, True),
            ("military_sculpted_mountains", False, False),
            ("military_far_alpine_peaks", False, False),
            ("military_valley_mist", False, False),
            ("military_god_ray_shafts", False, False),
            ("military_perimeter_power_cables", False, False),
            ("military_watchtower_flag", False, False),
        ):
            ex = mil_nodes_by_name[node_name].get("extras", {})
            self.assertIs(ex.get("castShadow"), exp_cast, f"{node_name} castShadow")
            self.assertIs(ex.get("receiveShadow"), exp_recv, f"{node_name} receiveShadow")

        self.assertEqual(mil_nodes_by_name["military_far_alpine_peaks"]["extras"].get("qualityRole"), "farRidge")
        self.assertEqual(mil_nodes_by_name["military_valley_mist"]["extras"].get("qualityRole"), "valleyMist")
        self.assertIs(mil_nodes_by_name["military_valley_mist"]["extras"].get("depthWrite"), False)
        self.assertEqual(mil_nodes_by_name["military_god_ray_shafts"]["extras"].get("blending"), "additive")
        self.assertIs(mil_nodes_by_name["military_god_ray_shafts"]["extras"].get("depthWrite"), False)

        # Verify Military instanced roles, LOD distance arrays, and BVH completeness
        roles = {g["qualityRole"] for g in mil_meta["instancedGroups"]}
        self.assertTrue(
            {
                "grass",
                "rubble",
                "broadleaf",
                "pine",
                "slopeConifer",
                "deadTrees",
                "bushes",
                "boulder",
                "outerFence",
            }.issubset(roles)
        )
        self.assertTrue({"warehouse", "wrecked_truck", "watchtower"}.issubset(mil_meta["bvhPrototypes"].keys()))
        self._assert_bvh_contract(mil_meta, mil_layout, mil_gltf, mil_bin)

        mil_groups = {g["name"]: g for g in mil_meta["instancedGroups"]}
        for dist_key, grp_name in (
            ("blDists", "military_broadleaf_crowns"),
            ("blFarDists", "military_broadleaf_far"),
            ("pineDists", "military_pine_crowns"),
            ("slopeConiferDists", "military_slope_conifers"),
        ):
            dists = mil_meta.get(dist_key)
            self.assertIsInstance(dists, list, f"Missing {dist_key}")
            self.assertEqual(len(dists), mil_groups[grp_name]["count"])
            self.assertEqual(dists, sorted(dists))

        # Verify column-major translation [12..14] for Military prop instances and BVH invMatrix
        wh_bvh = next(i for i in mil_meta["bvhInstances"] if i["id"] == "warehouse_north")
        np.testing.assert_allclose(wh_bvh["invMatrix"][12:15], [22.0, 0.0, 14.0], atol=1e-4)
        self.assertIsNotNone(mil_groups["inst_container_container_body"]["colorsBv"])
        self.assertIsNotNone(mil_groups["inst_oil_barrel_oil_barrel_root"]["colorsBv"])

        # Verify uWorldMask RGB PNG without zero-alpha RGB data loss
        mil_tex_names = {t["name"] for t in mil_gltf.get("textures", [])}
        for req_tex in ("uWorldMask", "uWorldMaskTire", "military_terrain_detail", "military_cloud_noise", "military_sun_flare"):
            self.assertTrue(any(req_tex in name for name in mil_tex_names), f"Missing {req_tex} in {mil_tex_names}")
        wmask_img = self._decode_image(mil_gltf, mil_bin, "uWorldMask_basecolor")
        self.assertEqual(wmask_img.mode, "RGB")
        self.assertEqual(wmask_img.size, (256, 256))

        # ---- Desert ----
        des_bytes = build_unified_desert_glb(tex_size=128, surface_size=256)
        self.assertLess(len(des_bytes), 15 * 1024 * 1024)
        des_gltf, des_bin = parse_glb(des_bytes)
        self._assert_glb_integrity(des_gltf, des_bin)

        des_meta = des_gltf["scenes"][0]["extras"]["fpsMapMeta"]
        self.assertEqual(des_meta["mapId"], "desert")
        des_layout = build_desert_layout()
        self.assertEqual(des_meta["spawns"], des_layout["spawns"])

        des_nodes_by_name = {n["name"]: n for n in des_gltf["nodes"]}
        self.assertTrue({"StaticRoot", "PrototypesRoot", "TexturesRoot"}.issubset(des_nodes_by_name))
        self.assertTrue(
            {
                "desert_canyon_terrain",
                "desert_outer_mesa_skirt",
                "desert_adobe_village",
                "desert_concrete_bunker",
                "desert_south_rock_arches",
                "desert_overpass_road_cap",
                "desert_wood_structures",
                "desert_steel_catwalk_frame",
                "desert_steel_catwalk_grates",
                "desert_arch_dark_recesses",
                "desert_camo_canopies",
            }.issubset(des_nodes_by_name)
        )

        # Static shadow metadata & Horizon Cavity AO vertex color presence on terrain
        for node_name, exp_cast, exp_recv in (
            ("desert_canyon_terrain", True, True),
            ("desert_outer_mesa_skirt", False, True),
            ("desert_adobe_village", True, True),
            ("desert_concrete_bunker", True, True),
            ("desert_arch_dark_recesses", False, False),
        ):
            ex = des_nodes_by_name[node_name].get("extras", {})
            self.assertIs(ex.get("castShadow"), exp_cast, f"{node_name} castShadow")
            self.assertIs(ex.get("receiveShadow"), exp_recv, f"{node_name} receiveShadow")

        terrain_mesh_idx = des_nodes_by_name["desert_canyon_terrain"]["mesh"]
        terrain_attrs = des_gltf["meshes"][terrain_mesh_idx]["primitives"][0]["attributes"]
        self.assertIn("COLOR_0", terrain_attrs)

        # Verify Desert instanced batches, qualityRoles, and BVHs
        des_groups = {g["name"]: g for g in des_meta["instancedGroups"]}
        self.assertIn("desert_inst_cliff_buttresses", des_groups)
        self.assertIn("desert_inst_rock_clusters", des_groups)
        des_roles = {g["qualityRole"] for g in des_meta["instancedGroups"]}
        self.assertTrue({"pebbles", "scrub", "details"}.issubset(des_roles))
        self.assertIn("desert_wall_contact_ao", des_meta.get("batchStyles", {}).get("depthWriteFalse", []))

        self.assertTrue(
            {"desert_jeep", "desert_watchtower", "desert_catwalk_stair", "desert_suspension_bridge"}.issubset(
                des_meta["bvhPrototypes"].keys()
            )
        )
        self._assert_bvh_contract(des_meta, des_layout, des_gltf, des_bin)

        # Verify Desert TexturesRoot 8 PBR surface sets + desertMask/Strata/dust sprite (deduped in gltf.textures)
        tex_root_idx = des_nodes_by_name["TexturesRoot"]
        tex_children = {des_gltf["nodes"][ci]["name"]: des_gltf["nodes"][ci] for ci in tex_root_idx["children"]}
        for surface in ("sand", "dirt", "gravel", "rock", "adobe", "bunker", "wood", "steel"):
            carrier = tex_children[f"tex_desert_{surface}"]
            mat = des_gltf["materials"][des_gltf["meshes"][carrier["mesh"]]["primitives"][0]["material"]]
            pbr = mat["pbrMetallicRoughness"]
            for tex_slot in (
                pbr["baseColorTexture"],
                pbr["metallicRoughnessTexture"],
                mat["normalTexture"],
            ):
                img_idx = des_gltf["textures"][tex_slot["index"]]["source"]
                img_meta = des_gltf["images"][img_idx]
                self.assertEqual(img_meta["mimeType"], "image/png")
                bv = des_gltf["bufferViews"][img_meta["bufferView"]]
                decoded = Image.open(io.BytesIO(des_bin[bv["byteOffset"] : bv["byteOffset"] + bv["byteLength"]]))
                self.assertEqual(decoded.format, "PNG")
        for req_carrier in ("tex_desertMask", "tex_desertMaskStrata", "tex_desert_dust_sprite"):
            self.assertIn(req_carrier, tex_children)
        dmask_img = self._decode_image(des_gltf, des_bin, "desertMask_basecolor")
        self.assertEqual(dmask_img.mode, "RGB")
        self.assertEqual(dmask_img.size, (256, 256))

        # Verify column-major translation [12..14] on Desert instanced & BVH entries
        stair_se_bvh = next(i for i in des_meta["bvhInstances"] if i["id"] == "glb_stair_pit_se")
        np.testing.assert_allclose(stair_se_bvh["invMatrix"][12:15], [-9.6, 0.0, -2.8], atol=1e-4)

    def test_invalid_texture_sizes_raise_value_error(self) -> None:
        with self.assertRaises(ValueError):
            build_unified_military_glb(tex_size=100, surface_size=256)
        with self.assertRaises(ValueError):
            build_unified_military_glb(tex_size=128, surface_size=300)
        with self.assertRaises(ValueError):
            build_unified_desert_glb(tex_size=100, surface_size=256)
        with self.assertRaises(ValueError):
            build_unified_desert_glb(tex_size=128, surface_size=300)


if __name__ == "__main__":
    unittest.main()
