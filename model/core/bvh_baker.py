"""Offline median-split AABB Triangle-BVH baker matching runtime map_collision.js."""

from __future__ import annotations

import numpy as np


def bake_triangle_bvh(
    positions: np.ndarray,
    indices: np.ndarray | None,
    max_leaf_tris: int = 12,
) -> dict[str, bytes | int] | None:
    """Build a compact pre-order AABB BVH over triangle geometry and serialize to little-endian buffers."""
    if max_leaf_tris < 1:
        raise ValueError("max_leaf_tris must be >= 1")
    if positions is None:
        return None

    pos = np.asarray(positions, dtype=np.float32)
    if pos.size == 0:
        return None
    if pos.ndim == 1:
        if pos.size % 3 != 0:
            raise ValueError("1D positions length must be divisible by 3")
        pos = pos.reshape(-1, 3)
    elif pos.ndim != 2 or pos.shape[1] != 3:
        raise ValueError("positions must have shape (N, 3) or flat (N*3,)")

    if indices is not None:
        idx = np.asarray(indices)
        if idx.size == 0:
            return None
        if idx.ndim != 1:
            raise ValueError("indices must be a 1D array")
        if not np.issubdtype(idx.dtype, np.integer):
            raise ValueError("indices must have integer dtype")
        if idx.size % 3 != 0:
            raise ValueError("indices length must be divisible by 3")
        if np.any(idx < 0) or np.any(idx >= pos.shape[0]):
            raise ValueError("indices contain out-of-range vertex index")
        tri_count = idx.size // 3
        tris = pos[idx.reshape(tri_count, 3)]
    else:
        tri_count = pos.shape[0] // 3
        if tri_count <= 0:
            return None
        tris = pos[: tri_count * 3].reshape(tri_count, 3, 3)

    if not np.all(np.isfinite(tris)):
        raise ValueError("triangle positions must be finite")

    tri_min_l = tris.min(axis=1).tolist()
    tri_max_l = tris.max(axis=1).tolist()
    tri_cent_l = tris.mean(axis=1, dtype=np.float64).astype(np.float32).tolist()
    tri_order = list(range(tri_count))

    node_bounds: list[tuple[float, float, float, float, float, float]] = []
    node_meta: list[list[int]] = []

    stack: list[tuple[int, int, int, int]] = [(-1, -1, 0, tri_count)]
    while stack:
        parent_idx, child_slot, start, end = stack.pop()
        node_idx = len(node_bounds)
        if parent_idx >= 0:
            node_meta[parent_idx][child_slot] = node_idx

        min_x = min_y = min_z = float("inf")
        max_x = max_y = max_z = float("-inf")
        for k in range(start, end):
            t = tri_order[k]
            bmin = tri_min_l[t]
            bmax = tri_max_l[t]
            if bmin[0] < min_x:
                min_x = bmin[0]
            if bmin[1] < min_y:
                min_y = bmin[1]
            if bmin[2] < min_z:
                min_z = bmin[2]
            if bmax[0] > max_x:
                max_x = bmax[0]
            if bmax[1] > max_y:
                max_y = bmax[1]
            if bmax[2] > max_z:
                max_z = bmax[2]

        count = end - start
        node_bounds.append((min_x, min_y, min_z, max_x, max_y, max_z))
        if count <= max_leaf_tris:
            node_meta.append([-1, -1, start, count])
            continue

        node_meta.append([-1, -1, start, 0])
        ex = max_x - min_x
        ey = max_y - min_y
        ez = max_z - min_z
        axis = 0 if (ex >= ey and ex >= ez) else (1 if ey >= ez else 2)
        mid_val = 0.5 * ((min_x + max_x) if axis == 0 else ((min_y + max_y) if axis == 1 else (min_z + max_z)))

        i = start
        j = end - 1
        while i <= j:
            if tri_cent_l[tri_order[i]][axis] < mid_val:
                i += 1
            else:
                tri_order[i], tri_order[j] = tri_order[j], tri_order[i]
                j -= 1
        split = i
        if split == start or split == end:
            split = start + (count >> 1)

        # Push right before left so iterative pop visits in pre-order matching recursive buildNode.
        stack.append((node_idx, 1, split, end))
        stack.append((node_idx, 0, start, split))

    return {
        "tri_count": tri_count,
        "node_count": len(node_bounds),
        "tri_order_bytes": np.asarray(tri_order, dtype="<u4").tobytes(),
        "node_bounds_bytes": np.asarray(node_bounds, dtype="<f4").tobytes(),
        "node_meta_bytes": np.asarray(node_meta, dtype="<i4").tobytes(),
    }
