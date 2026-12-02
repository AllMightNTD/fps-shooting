"""Unit tests for offline triangle BVH baker and GLB extra BIN blob / scene extras export."""

from __future__ import annotations

import unittest

import numpy as np

from model.core import GLBMaterial, GLBNode, bake_triangle_bvh, create_box, export_glb, parse_glb


class TestBvhAndGlb(unittest.TestCase):
    def test_bake_triangle_bvh_and_degenerate_inputs(self) -> None:
        empty = bake_triangle_bvh(np.zeros((0, 3), dtype=np.float32), np.zeros((0,), dtype=np.uint32))
        self.assertIsNone(empty)

        too_few = bake_triangle_bvh(np.zeros((2, 3), dtype=np.float32), None)
        self.assertIsNone(too_few)

        box = create_box(2.0, 2.0, 2.0)
        baked = bake_triangle_bvh(box.positions, box.indices, max_leaf_tris=4)
        self.assertIsNotNone(baked)
        assert baked is not None
        self.assertEqual(baked["tri_count"], 12)
        self.assertEqual(len(baked["tri_order_bytes"]), 12 * 4)
        self.assertEqual(len(baked["node_bounds_bytes"]), baked["node_count"] * 24)
        self.assertEqual(len(baked["node_meta_bytes"]), baked["node_count"] * 16)

        tri_order = np.frombuffer(baked["tri_order_bytes"], dtype="<u4")
        self.assertEqual(sorted(tri_order.tolist()), list(range(12)))

        bounds = np.frombuffer(baked["node_bounds_bytes"], dtype="<f4").reshape(baked["node_count"], 6)
        meta = np.frombuffer(baked["node_meta_bytes"], dtype="<i4").reshape(baked["node_count"], 4)
        # Root node AABB must cover the centered 2x2x2 box [-1, 1]^3.
        np.testing.assert_allclose(bounds[0], [-1.0, -1.0, -1.0, 1.0, 1.0, 1.0], atol=1e-6)
        # Internal root node has valid children and leaf counts sum to tri_count.
        self.assertEqual(meta[0, 3], 0)
        self.assertGreater(meta[0, 0], 0)
        self.assertGreater(meta[0, 1], 0)
        leaf_mask = meta[:, 3] > 0
        self.assertTrue(np.all(meta[leaf_mask, 0] == -1))
        self.assertTrue(np.all(meta[leaf_mask, 1] == -1))
        self.assertTrue(np.all(meta[leaf_mask, 3] <= 4))
        self.assertEqual(int(meta[leaf_mask, 3].sum()), 12)

    def test_bake_triangle_bvh_unindexed_and_coincident_degenerate_tris(self) -> None:
        # Unindexed 2 triangles
        tris = np.array(
            [
                [0.0, 0.0, 0.0],
                [1.0, 0.0, 0.0],
                [0.0, 1.0, 0.0],
                [2.0, 0.0, 0.0],
                [3.0, 0.0, 0.0],
                [2.0, 1.0, 0.0],
            ],
            dtype=np.float32,
        )
        baked_unindexed = bake_triangle_bvh(tris, None, max_leaf_tris=1)
        self.assertIsNotNone(baked_unindexed)
        assert baked_unindexed is not None
        self.assertEqual(baked_unindexed["tri_count"], 2)
        self.assertEqual(baked_unindexed["node_count"], 3)

        # Coincident zero-area triangles (> max_leaf_tris) must split cleanly without looping.
        collapsed = np.zeros((10, 3, 3), dtype=np.float32).reshape(-1, 3)
        baked_collapsed = bake_triangle_bvh(collapsed, None, max_leaf_tris=2)
        self.assertIsNotNone(baked_collapsed)
        assert baked_collapsed is not None
        self.assertEqual(baked_collapsed["tri_count"], 10)
        meta = np.frombuffer(baked_collapsed["node_meta_bytes"], dtype="<i4").reshape(-1, 4)
        self.assertEqual(int(meta[meta[:, 3] > 0, 3].sum()), 10)

    def test_bake_triangle_bvh_rejects_invalid_and_non_finite_inputs(self) -> None:
        nan_pos = np.array([[0.0, 0.0, 0.0], [1.0, np.nan, 0.0], [0.0, 1.0, 0.0]], dtype=np.float32)
        with self.assertRaises(ValueError):
            bake_triangle_bvh(nan_pos, None)

        inf_pos = np.array([[0.0, 0.0, 0.0], [np.inf, 0.0, 0.0], [0.0, 1.0, 0.0]], dtype=np.float32)
        with self.assertRaises(ValueError):
            bake_triangle_bvh(inf_pos, None)

        valid_pos = np.zeros((3, 3), dtype=np.float32)
        with self.assertRaises(ValueError):
            bake_triangle_bvh(valid_pos, np.array([0, 1, 9], dtype=np.uint32))

        with self.assertRaises(ValueError):
            bake_triangle_bvh(valid_pos, np.array([0, 1], dtype=np.uint32))

        with self.assertRaises(ValueError):
            bake_triangle_bvh(valid_pos, None, max_leaf_tris=0)

    def test_export_glb_packs_extra_bin_blobs_and_scene_extras(self) -> None:
        node = GLBNode(name="cube", mesh=create_box(1.0, 1.0, 1.0), material=GLBMaterial("M", 0xFFFFFF))
        raw = export_glb(
            [node],
            scene_name="MapTest",
            extra_bin_blobs=[b"BVH_TEST_123", b"\x01\x02\x03"],
            scene_extras_builder=lambda bvs: {"fpsMapMeta": {"mapId": "test", "bvs": bvs}},
        )
        gltf, bin_chunk = parse_glb(raw)
        meta = gltf["scenes"][0]["extras"]["fpsMapMeta"]
        self.assertEqual(meta["mapId"], "test")
        self.assertEqual(len(meta["bvs"]), 2)

        bv0 = gltf["bufferViews"][meta["bvs"][0]]
        bv1 = gltf["bufferViews"][meta["bvs"][1]]
        self.assertEqual(bv0["byteOffset"] % 4, 0)
        self.assertEqual(bv1["byteOffset"] % 4, 0)
        self.assertEqual(bin_chunk[bv0["byteOffset"] : bv0["byteOffset"] + bv0["byteLength"]], b"BVH_TEST_123")
        self.assertEqual(bin_chunk[bv1["byteOffset"] : bv1["byteOffset"] + bv1["byteLength"]], b"\x01\x02\x03")


if __name__ == "__main__":
    unittest.main()
