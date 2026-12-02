"""Unit tests for the unified map GLB assembler and hashed maps manifest writer."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import numpy as np

from model.core import GLBMaterial, GLBNode, create_box, parse_glb
from model.maps.unified_builder import (
    UnifiedBvhInstance,
    UnifiedInstancedBatch,
    assemble_unified_map_glb,
    write_maps_manifest,
)


class TestUnifiedBuilder(unittest.TestCase):
    def test_assemble_unified_map_glb_and_manifest(self) -> None:
        box = create_box(1.0, 1.0, 1.0)
        mat = GLBMaterial("UnitMat", 0x808080)
        identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
        world_box = {"x0": -0.5, "x1": 0.5, "y0": -0.5, "y1": 0.5, "z0": -0.5, "z1": 0.5}

        glb_bytes = assemble_unified_map_glb(
            map_id="unit",
            static_nodes=[GLBNode("ground", mesh=box, material=mat)],
            prototype_nodes=[GLBNode("proto_box", mesh=box, material=mat)],
            instanced_batches=[
                UnifiedInstancedBatch(
                    "inst_box",
                    "proto_box",
                    identity,
                    None,
                    True,
                    True,
                    False,
                    0,
                    "default",
                )
            ],
            bvh_proto_meshes={"proto_box": box},
            bvh_instances=[UnifiedBvhInstance("b0", "box", "proto_box", identity, world_box)],
            map_meta={"fogColor": 0x112233, "fogDensity": 0.01},
        )

        gltf, bin_chunk = parse_glb(glb_bytes)
        node_names = {n["name"] for n in gltf["nodes"]}
        self.assertTrue({"StaticRoot", "PrototypesRoot", "TexturesRoot", "ground", "proto_box"}.issubset(node_names))

        meta = gltf["scenes"][0]["extras"]["fpsMapMeta"]
        self.assertEqual(meta["mapId"], "unit")
        self.assertEqual(meta["fogColor"], 0x112233)
        self.assertEqual(meta["fogDensity"], 0.01)

        self.assertIn("proto_box", meta["bvhPrototypes"])
        bvh_info = meta["bvhPrototypes"]["proto_box"]
        self.assertEqual(bvh_info["nodeName"], "proto_box")
        self.assertEqual(bvh_info["triCount"], 12)
        self.assertGreater(bvh_info["nodeCount"], 0)
        self.assertEqual(gltf["bufferViews"][bvh_info["triOrderBv"]]["byteLength"], 12 * 4)
        self.assertEqual(gltf["bufferViews"][bvh_info["nodeBoundsBv"]]["byteLength"], bvh_info["nodeCount"] * 24)
        self.assertEqual(gltf["bufferViews"][bvh_info["nodeMetaBv"]]["byteLength"], bvh_info["nodeCount"] * 16)

        self.assertEqual(len(meta["instancedGroups"]), 1)
        grp = meta["instancedGroups"][0]
        self.assertEqual(grp["name"], "inst_box")
        self.assertEqual(grp["protoNodeName"], "proto_box")
        self.assertEqual(grp["count"], 1)
        self.assertIsNone(grp["colorsBv"])
        self.assertEqual(grp["qualityRole"], "default")
        mat_bv = gltf["bufferViews"][grp["matricesBv"]]
        self.assertEqual(mat_bv["byteLength"], 16 * 4)
        mat_floats = np.frombuffer(
            bin_chunk[mat_bv["byteOffset"] : mat_bv["byteOffset"] + mat_bv["byteLength"]],
            dtype="<f4",
        )
        np.testing.assert_allclose(mat_floats, identity)

        self.assertEqual(len(meta["bvhInstances"]), 1)
        self.assertEqual(meta["bvhInstances"][0]["protoName"], "proto_box")

        with tempfile.TemporaryDirectory() as td:
            p = Path(td)
            (p / "dist").mkdir()
            (p / "dist" / "map_unit.glb").write_bytes(glb_bytes)
            manifest = write_maps_manifest(p / "dist", p / "shared", p / "maps_manifest.js", map_ids=("unit",))

            expected_hash = hashlib.sha256(glb_bytes).hexdigest()[:12]
            self.assertEqual(manifest["version"], 1)
            self.assertEqual(manifest["maps"]["unit"]["hash"], expected_hash)
            self.assertEqual(manifest["maps"]["unit"]["bytes"], len(glb_bytes))
            self.assertEqual(manifest["maps"]["unit"]["glb"], "/model/dist/map_unit.glb")
            self.assertEqual(manifest["maps"]["unit"]["colliders"], "/shared/maps/unit_colliders.json")

            json_manifest = json.loads((p / "shared" / "maps_manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(json_manifest, manifest)

            js_text = (p / "maps_manifest.js").read_text(encoding="utf-8")
            self.assertTrue(js_text.startswith("// Auto-generated"))
            self.assertIn("export const MAPS_MANIFEST =", js_text)
            self.assertIn(expected_hash, js_text)

    def test_colors_texture_carrier_nested_bvh_and_no_empty_buffer_views(self) -> None:
        box = create_box(1.0, 1.0, 1.0)
        empty_box = create_box(0.5, 0.5, 0.5)
        empty_box = type(empty_box)(
            positions=np.zeros((0, 3), dtype=np.float32),
            normals=np.zeros((0, 3), dtype=np.float32),
            uvs=np.zeros((0, 2), dtype=np.float32),
            indices=np.zeros((0,), dtype=np.uint32),
        )
        mat = GLBMaterial("UnitMat", 0x808080)
        carrier_mat = GLBMaterial("MaskMat", 0xFFFFFF)

        # Nested child mesh inside StaticRoot holding BVH geometry
        nested_static = GLBNode("static_group", children=[GLBNode("nested_wall_mesh", mesh=box, material=mat)])
        proto_node = GLBNode("proto_box", mesh=box, material=mat)
        tex_carrier = GLBNode("world_mask_carrier", mesh=create_box(0.1, 0.1, 0.1), material=carrier_mat)

        matrices = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 3, 1]
        colors = [0.25, 0.5, 0.75]

        glb_bytes = assemble_unified_map_glb(
            map_id="nested",
            static_nodes=[nested_static, GLBNode("empty_mesh_node", mesh=box, material=mat)],
            prototype_nodes=[proto_node],
            instanced_batches=[
                UnifiedInstancedBatch("colored", "proto_box", matrices, colors, True, True, False, 1, "grass"),
                UnifiedInstancedBatch("empty_batch", "proto_box", [], None, False, False, True, 0, "rubble"),
            ],
            bvh_proto_meshes={"nested_wall_mesh": box, "empty_mesh_node": empty_box},
            bvh_instances=[],
            map_meta={},
            texture_carrier_nodes=[tex_carrier],
        )

        gltf, bin_chunk = parse_glb(glb_bytes)
        for bv in gltf["bufferViews"]:
            self.assertGreater(bv["byteLength"], 0)

        meta = gltf["scenes"][0]["extras"]["fpsMapMeta"]
        self.assertIn("nested_wall_mesh", meta["bvhPrototypes"])
        self.assertEqual(meta["bvhPrototypes"]["nested_wall_mesh"]["nodeName"], "nested_wall_mesh")
        self.assertNotIn("empty_mesh_node", meta["bvhPrototypes"])

        colored_grp = meta["instancedGroups"][0]
        self.assertIsNotNone(colored_grp["colorsBv"])
        col_bv = gltf["bufferViews"][colored_grp["colorsBv"]]
        col_floats = np.frombuffer(
            bin_chunk[col_bv["byteOffset"] : col_bv["byteOffset"] + col_bv["byteLength"]],
            dtype="<f4",
        )
        np.testing.assert_allclose(col_floats, colors)

        empty_grp = meta["instancedGroups"][1]
        self.assertEqual(empty_grp["count"], 0)
        self.assertIsNone(empty_grp["matricesBv"])
        self.assertIsNone(empty_grp["colorsBv"])

        node_names = {n["name"] for n in gltf["nodes"]}
        self.assertIn("world_mask_carrier", node_names)

    def test_validation_guards_and_25mb_limit(self) -> None:
        box = create_box(1.0, 1.0, 1.0)
        mat = GLBMaterial("UnitMat", 0x808080)
        identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
        world_box = {"x0": -0.5, "x1": 0.5, "y0": -0.5, "y1": 0.5, "z0": -0.5, "z1": 0.5}

        # Missing BVH prototype referenced by instance
        with self.assertRaises(ValueError):
            assemble_unified_map_glb(
                map_id="bad_inst",
                static_nodes=[GLBNode("ground", mesh=box, material=mat)],
                prototype_nodes=[GLBNode("proto_box", mesh=box, material=mat)],
                instanced_batches=[],
                bvh_proto_meshes={"proto_box": box},
                bvh_instances=[UnifiedBvhInstance("b0", "box", "missing_proto", identity, world_box)],
                map_meta={},
            )

        # BVH prototype missing target GLBNode in static_nodes / prototype_nodes
        with self.assertRaises(ValueError):
            assemble_unified_map_glb(
                map_id="bad_node",
                static_nodes=[GLBNode("ground", mesh=box, material=mat)],
                prototype_nodes=[],
                instanced_batches=[],
                bvh_proto_meshes={"unattached_proto": box},
                bvh_instances=[],
                map_meta={},
            )

        # Instanced batch referencing unknown prototype node
        with self.assertRaises(ValueError):
            assemble_unified_map_glb(
                map_id="bad_batch_proto",
                static_nodes=[GLBNode("ground", mesh=box, material=mat)],
                prototype_nodes=[],
                instanced_batches=[
                    UnifiedInstancedBatch("b", "missing_proto", identity, None, True, True, False, 0, "default")
                ],
                bvh_proto_meshes={},
                bvh_instances=[],
                map_meta={},
            )

        # Invalid matrices_flat length
        with self.assertRaises(ValueError):
            assemble_unified_map_glb(
                map_id="bad_mat",
                static_nodes=[GLBNode("ground", mesh=box, material=mat)],
                prototype_nodes=[GLBNode("proto_box", mesh=box, material=mat)],
                instanced_batches=[
                    UnifiedInstancedBatch("b", "proto_box", [1.0, 2.0], None, True, True, False, 0, "default")
                ],
                bvh_proto_meshes={},
                bvh_instances=[],
                map_meta={},
            )

        # Invalid colors_flat length
        with self.assertRaises(ValueError):
            assemble_unified_map_glb(
                map_id="bad_col",
                static_nodes=[GLBNode("ground", mesh=box, material=mat)],
                prototype_nodes=[GLBNode("proto_box", mesh=box, material=mat)],
                instanced_batches=[
                    UnifiedInstancedBatch("b", "proto_box", identity, [1.0, 2.0], True, True, False, 0, "default")
                ],
                bvh_proto_meshes={},
                bvh_instances=[],
                map_meta={},
            )

        # GLB size >= 25 MB limit guard
        with mock.patch("model.maps.unified_builder.MAX_UNIFIED_GLB_BYTES", 64):
            with self.assertRaises(ValueError):
                assemble_unified_map_glb(
                    map_id="too_big",
                    static_nodes=[GLBNode("ground", mesh=box, material=mat)],
                    prototype_nodes=[],
                    instanced_batches=[],
                    bvh_proto_meshes={},
                    bvh_instances=[],
                    map_meta={},
                )

    def test_write_maps_manifest_missing_glb_raises(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            p = Path(td)
            (p / "dist").mkdir()
            with self.assertRaises(FileNotFoundError):
                write_maps_manifest(p / "dist", p / "shared", p / "maps_manifest.js", map_ids=("missing",))


if __name__ == "__main__":
    unittest.main()
