"""Unified single-GLB map assembler and SHA-256 manifest generator."""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
from typing import Any, Iterator, Sequence

import numpy as np

from model.core import GLBNode, MeshData, bake_triangle_bvh, export_glb

MAX_UNIFIED_GLB_BYTES = 25 * 1024 * 1024


@dataclass(frozen=True)
class UnifiedInstancedBatch:
    """Metadata and transform/color buffers for a single THREE.InstancedMesh batch."""

    name: str
    proto_node_name: str
    matrices_flat: Sequence[float] | np.ndarray
    colors_flat: Sequence[float] | np.ndarray | None = None
    cast_shadow: bool = True
    receive_shadow: bool = True
    frustum_culled: bool = False
    render_order: int = 0
    quality_role: str = "default"


@dataclass(frozen=True)
class UnifiedBvhInstance:
    """World-space BVH collision instance referencing a baked prototype BVH."""

    id: str
    tag: str
    proto_name: str
    inv_matrix: Sequence[float]
    world_box: dict[str, float]


def _iter_nodes(nodes: Sequence[GLBNode]) -> Iterator[GLBNode]:
    for node in nodes:
        yield node
        if node.children:
            yield from _iter_nodes(node.children)


def _resolve_bvh_node_name(proto_name: str, mesh_data: MeshData, nodes: Sequence[GLBNode]) -> str:
    for node in _iter_nodes(nodes):
        if node.name != proto_name:
            continue
        if node.mesh is not None:
            return node.name
        for child in _iter_nodes(node.children):
            if child.mesh is mesh_data:
                return child.name
    raise ValueError(
        f"BVH prototype '{proto_name}' has no matching mesh GLBNode in static_nodes or prototype_nodes"
    )


def assemble_unified_map_glb(
    map_id: str,
    static_nodes: list[GLBNode],
    prototype_nodes: list[GLBNode],
    instanced_batches: list[UnifiedInstancedBatch],
    bvh_proto_meshes: dict[str, MeshData],
    bvh_instances: list[UnifiedBvhInstance],
    map_meta: dict[str, Any],
    texture_carrier_nodes: list[GLBNode] | None = None,
) -> bytes:
    """Assemble static meshes, prototypes, textures, instanced batches, and BVHs into one GLB."""
    if not map_id:
        raise ValueError("map_id must not be empty")

    proto_node_names = {node.name for node in _iter_nodes(prototype_nodes)}
    search_nodes = [*static_nodes, *prototype_nodes]

    extra_bin_blobs: list[bytes] = []

    def append_blob(data: bytes) -> int:
        slot = len(extra_bin_blobs)
        extra_bin_blobs.append(data)
        return slot

    instanced_specs: list[dict[str, Any]] = []
    for batch in instanced_batches:
        if batch.proto_node_name not in proto_node_names:
            raise ValueError(
                f"Instanced batch '{batch.name}' references unknown prototype node '{batch.proto_node_name}'"
            )
        matrices_arr = np.asarray(batch.matrices_flat, dtype="<f4").reshape(-1)
        if matrices_arr.size % 16 != 0:
            raise ValueError(f"Instanced batch '{batch.name}' matrices_flat length must be a multiple of 16")
        count = int(matrices_arr.size // 16)
        matrices_slot = append_blob(matrices_arr.tobytes()) if count > 0 else None

        colors_slot: int | None = None
        if batch.colors_flat is not None:
            colors_arr = np.asarray(batch.colors_flat, dtype="<f4").reshape(-1)
            if colors_arr.size != count * 3:
                raise ValueError(
                    f"Instanced batch '{batch.name}' colors_flat length ({colors_arr.size}) != count * 3 ({count * 3})"
                )
            if colors_arr.size > 0:
                colors_slot = append_blob(colors_arr.tobytes())

        instanced_specs.append(
            {
                "name": batch.name,
                "protoNodeName": batch.proto_node_name,
                "count": count,
                "matricesSlot": matrices_slot,
                "colorsSlot": colors_slot,
                "castShadow": bool(batch.cast_shadow),
                "receiveShadow": bool(batch.receive_shadow),
                "frustumCulled": bool(batch.frustum_culled),
                "renderOrder": int(batch.render_order),
                "qualityRole": str(batch.quality_role),
            }
        )

    bvh_proto_specs: dict[str, dict[str, Any]] = {}
    for proto_name, mesh_data in bvh_proto_meshes.items():
        node_name = _resolve_bvh_node_name(proto_name, mesh_data, search_nodes)
        baked = bake_triangle_bvh(mesh_data.positions, mesh_data.indices)
        if baked is None:
            continue
        tri_order_slot = append_blob(bytes(baked["tri_order_bytes"]))
        node_bounds_slot = append_blob(bytes(baked["node_bounds_bytes"]))
        node_meta_slot = append_blob(bytes(baked["node_meta_bytes"]))
        bvh_proto_specs[proto_name] = {
            "nodeName": node_name,
            "triOrderSlot": tri_order_slot,
            "nodeBoundsSlot": node_bounds_slot,
            "nodeMetaSlot": node_meta_slot,
            "triCount": int(baked["tri_count"]),
            "nodeCount": int(baked["node_count"]),
        }

    bvh_instance_dicts: list[dict[str, Any]] = []
    for inst in bvh_instances:
        if inst.proto_name not in bvh_proto_meshes or inst.proto_name not in bvh_proto_specs:
            raise ValueError(f"BVH instance '{inst.id}' references missing or empty prototype '{inst.proto_name}'")
        inv_mat = [float(v) for v in inst.inv_matrix]
        if len(inv_mat) != 16:
            raise ValueError(f"BVH instance '{inst.id}' inv_matrix must have 16 elements")
        bvh_instance_dicts.append(
            {
                "id": inst.id,
                "tag": inst.tag,
                "protoName": inst.proto_name,
                "invMatrix": inv_mat,
                "worldBox": {k: float(v) for k, v in inst.world_box.items()},
            }
        )

    def build_scene_extras(extra_bvs: list[int]) -> dict[str, Any]:
        instanced_groups = [
            {
                "name": spec["name"],
                "protoNodeName": spec["protoNodeName"],
                "count": spec["count"],
                "matricesBv": extra_bvs[spec["matricesSlot"]] if spec["matricesSlot"] is not None else None,
                "colorsBv": extra_bvs[spec["colorsSlot"]] if spec["colorsSlot"] is not None else None,
                "castShadow": spec["castShadow"],
                "receiveShadow": spec["receiveShadow"],
                "frustumCulled": spec["frustumCulled"],
                "renderOrder": spec["renderOrder"],
                "qualityRole": spec["qualityRole"],
            }
            for spec in instanced_specs
        ]
        bvh_prototypes = {
            proto_name: {
                "nodeName": spec["nodeName"],
                "triOrderBv": extra_bvs[spec["triOrderSlot"]],
                "nodeBoundsBv": extra_bvs[spec["nodeBoundsSlot"]],
                "nodeMetaBv": extra_bvs[spec["nodeMetaSlot"]],
                "triCount": spec["triCount"],
                "nodeCount": spec["nodeCount"],
            }
            for proto_name, spec in bvh_proto_specs.items()
        }
        fps_meta = {
            **map_meta,
            "mapId": map_id,
            "instancedGroups": instanced_groups,
            "bvhPrototypes": bvh_prototypes,
            "bvhInstances": bvh_instance_dicts,
        }
        return {"fpsMapMeta": fps_meta}

    root_nodes = [
        GLBNode("StaticRoot", children=list(static_nodes)),
        GLBNode("PrototypesRoot", children=list(prototype_nodes)),
        GLBNode("TexturesRoot", children=list(texture_carrier_nodes or ())),
    ]
    glb_bytes = export_glb(
        root_nodes,
        scene_name=f"Map_{map_id}",
        extra_bin_blobs=extra_bin_blobs or None,
        scene_extras_builder=build_scene_extras,
    )
    if len(glb_bytes) >= MAX_UNIFIED_GLB_BYTES:
        raise ValueError(
            f"Unified map GLB '{map_id}' exceeds 25 MB Cloudflare limit: {len(glb_bytes)} bytes"
        )
    return glb_bytes


def write_maps_manifest(
    dist_dir: Path,
    shared_maps_dir: Path,
    js_out_path: Path,
    map_ids: Sequence[str] = ("military", "biolab", "desert", "harbor", "subway"),
) -> dict[str, Any]:
    """Compute SHA-256 content hashes for map_<id>.glb files and write JSON + ES module manifests."""
    if not map_ids:
        raise ValueError("map_ids must not be empty")

    dist_path = Path(dist_dir)
    shared_path = Path(shared_maps_dir)
    js_path = Path(js_out_path)

    maps_entries: dict[str, dict[str, Any]] = {}
    for map_id in map_ids:
        glb_file = dist_path / f"map_{map_id}.glb"
        if not glb_file.is_file():
            raise FileNotFoundError(f"Missing unified map GLB: {glb_file}")
        raw = glb_file.read_bytes()
        maps_entries[map_id] = {
            "glb": f"/model/dist/map_{map_id}.glb",
            "colliders": f"/shared/maps/{map_id}_colliders.json",
            "hash": hashlib.sha256(raw).hexdigest()[:12],
            "bytes": len(raw),
        }

    manifest: dict[str, Any] = {"version": 1, "maps": maps_entries}
    shared_path.mkdir(parents=True, exist_ok=True)
    js_path.parent.mkdir(parents=True, exist_ok=True)

    (shared_path / "maps_manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    js_content = (
        "// Auto-generated by model/maps/unified_builder.py — do not edit manually\n"
        f"export const MAPS_MANIFEST = {json.dumps(manifest, indent=2)};\n"
    )
    js_path.write_text(js_content, encoding="utf-8")
    return manifest
