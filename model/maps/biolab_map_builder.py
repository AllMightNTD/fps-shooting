"""Unified single-GLB builder for Bio Lab 01 ("Phòng Thí Nghiệm")."""

from __future__ import annotations

import io
import math
from typing import Any, Sequence

import numpy as np
from PIL import Image

from model.core import (
    GLBMaterial,
    GLBNode,
    MeshData,
    create_box,
    create_cylinder,
    create_plane,
    create_torus,
    merge_meshes,
    transform_mesh,
)
from model.core.geometry import _rotation_matrix_xyz

from .biolab_assets import (
    build_bio_blast_door_nodes,
    build_bio_core_nodes,
    build_bio_desk_crt_nodes,
    build_bio_pelican_case_nodes,
    build_bio_server_rack_nodes,
    build_bio_stair_nodes,
    build_bio_stasis_pod_nodes,
)
from .biolab_spec import BIOLAB_BOUNDS, build_biolab_layout
from .biolab_textures import BiolabTextures, build_biolab_textures
from .textures import _encode_png
from .unified_builder import UnifiedBvhInstance, UnifiedInstancedBatch, assemble_unified_map_glb

_LAB_FOG_HEX = 0x070D12
_LAB_HALF_X = 28.0
_LAB_HALF_Z = 34.0
_CEILING_Y = 8.4


def _smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _hash2_lab_vec(ix: np.ndarray, iz: np.ndarray) -> np.ndarray:
    """Vectorized 2D integer lattice hash matching public/js/biolab_map.js hash2Lab."""
    with np.errstate(over="ignore"):
        mix = (ix.astype(np.int64) * 374761393 + iz.astype(np.int64) * 668265263 + 70713) & 0xFFFFFFFF
        signed = mix.astype(np.int32).astype(np.int64)
        n = ((signed * 1274126177) & 0xFFFFFFFF).astype(np.uint32)
        n2 = (n ^ (n >> np.uint32(13))).astype(np.int32).astype(np.int64)
        n3 = ((n2 * 1274126177) & 0xFFFFFFFF).astype(np.uint32)
        out = n3 ^ (n3 >> np.uint32(16))
    return out.astype(np.float64) / 4294967295.0


def _noise2_lab_vec(x: np.ndarray, z: np.ndarray) -> np.ndarray:
    ix = np.floor(x).astype(np.int64)
    iz = np.floor(z).astype(np.int64)
    fx = x - ix
    fz = z - iz
    ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0)
    uz = fz * fz * fz * (fz * (fz * 6.0 - 15.0) + 10.0)
    a = _hash2_lab_vec(ix, iz)
    b = _hash2_lab_vec(ix + 1, iz)
    c = _hash2_lab_vec(ix, iz + 1)
    d = _hash2_lab_vec(ix + 1, iz + 1)
    return (a * (1.0 - ux) + b * ux) * (1.0 - uz) + (c * (1.0 - ux) + d * ux) * uz


def _fbm2_lab_vec(x: np.ndarray, z: np.ndarray, octaves: int = 2) -> np.ndarray:
    px, pz = np.broadcast_arrays(x, z)
    px, pz = px.copy(), pz.copy()
    val = np.zeros(px.shape, dtype=np.float64)
    amp = 0.54
    for _ in range(octaves):
        val += amp * _noise2_lab_vec(px, pz)
        nx = 0.8 * px + 0.6 * pz
        nz = -0.6 * px + 0.8 * pz
        px = nx * 2.02 + 11.4
        pz = nz * 2.02 - 7.8
        amp *= 0.48
    return val


def _bake_biolab_mask_png(size: int = 256) -> bytes:
    """Bake 256x256 RGB floor mask (R=wetness, G=grime, B=cart scuffs) matching biolab_map.js."""
    coords = np.linspace(-1.0, 1.0, size, dtype=np.float64)
    wx = coords[None, :] * _LAB_HALF_X
    wz = coords[:, None] * _LAB_HALF_Z

    r_core = np.hypot(wx, wz)
    halo = np.where((r_core > 2.4) & (r_core < 6.4), _smoothstep(6.4, 3.6, r_core) * 0.16, 0.0)
    wet = _smoothstep(0.58, 0.74, _fbm2_lab_vec(wx * 0.14 + 4.2, wz * 0.14 - 3.1, 2) + halo)
    grime = _smoothstep(0.46, 0.78, _fbm2_lab_vec(wx * 0.17 - 8.3, wz * 0.17 + 5.7, 2))

    arc_r = np.hypot(wx + 4.5, wz - 6.0)
    arc_s = np.hypot(wx - 4.5, wz + 6.0)
    scuff = np.maximum(
        np.exp(-(((arc_r - 9.2) / 0.35) ** 2)),
        np.exp(-(((arc_s - 9.2) / 0.35) ** 2)),
    ) * 0.55

    rgb = np.zeros((size, size, 3), dtype=np.uint8)
    rgb[:, :, 0] = np.clip(np.round(wet * 255.0), 0, 255).astype(np.uint8)
    rgb[:, :, 1] = np.clip(np.round(grime * 255.0), 0, 255).astype(np.uint8)
    rgb[:, :, 2] = np.clip(np.round(scuff * 255.0), 0, 255).astype(np.uint8)
    return _encode_png(rgb)


def _trs_mat4(
    pos: Sequence[float],
    rot_xyz: Sequence[float] = (0.0, 0.0, 0.0),
    scale: Sequence[float] = (1.0, 1.0, 1.0),
) -> np.ndarray:
    """Build 4x4 row-major TRS matrix matching Three.js Euler XYZ order."""
    rot = _rotation_matrix_xyz(float(rot_xyz[0]), float(rot_xyz[1]), float(rot_xyz[2]))
    mat = np.eye(4, dtype=np.float64)
    mat[:3, :3] = rot @ np.diag([float(scale[0]), float(scale[1]), float(scale[2])])
    mat[:3, 3] = [float(pos[0]), float(pos[1]), float(pos[2])]
    return mat


def _pack_matrices(entries: Sequence[tuple[Sequence[float], Sequence[float], Sequence[float]]]) -> np.ndarray:
    mats = [_trs_mat4(p, r, s).T.reshape(-1) for p, r, s in entries]
    return np.concatenate(mats).astype(np.float32) if mats else np.zeros((0,), dtype=np.float32)


def _create_gltf_plane(width: float, height: float) -> MeshData:
    """Create XY plane with V flipped for glTF flipY=false upright PNG sampling."""
    p = create_plane(width, height)
    uvs = p.uvs.copy()
    uvs[:, 1] = 1.0 - uvs[:, 1]
    return MeshData(positions=p.positions, normals=p.normals, uvs=uvs, indices=p.indices)


def _create_world_uv_box(
    x0: float,
    x1: float,
    y0: float,
    y1: float,
    z0: float,
    z1: float,
    uv_scale: float = 0.28,
    flip_wall_v: bool = False,
) -> MeshData:
    """Create box spanning [x0..x1, y0..y1, z0..z1] with world-space planar UVs."""
    sx, sy, sz = x1 - x0, y1 - y0, z1 - z0
    box = transform_mesh(
        create_box(sx, sy, sz, uv_scale=uv_scale),
        translation=((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5),
    )
    pos = box.positions
    nrm = box.normals
    uv = np.empty((pos.shape[0], 2), dtype=np.float32)
    is_x = np.abs(nrm[:, 0]) > 0.5
    is_y = np.abs(nrm[:, 1]) > 0.5
    v_sign = -1.0 if flip_wall_v else 1.0
    uv[:, 0] = np.where(is_x, pos[:, 2], pos[:, 0]) * uv_scale
    uv[:, 1] = np.where(is_y, pos[:, 2], pos[:, 1] * v_sign) * uv_scale
    return MeshData(positions=pos, normals=nrm, uvs=uv, indices=box.indices)


def _encode_rgba_png(rgba: np.ndarray) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(rgba, mode="RGBA").save(buf, format="PNG", compress_level=3)
    return buf.getvalue()


def _make_radial_glow_png(size: int, stops: Sequence[tuple[float, tuple[int, int, int, float]]]) -> bytes:
    """Synthesize smooth radial gradient RGBA PNG matching Canvas2D radialGradient."""
    half = size * 0.5
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    r = np.clip((np.hypot(xx - half, yy - half) - 2.0) / max(1.0, half - 2.0), 0.0, 1.0)
    rgba = np.zeros((size, size, 4), dtype=np.float32)
    for idx in range(len(stops) - 1):
        t0, c0 = stops[idx]
        t1, c1 = stops[idx + 1]
        mask = (r >= t0) & (r <= t1 if idx == len(stops) - 2 else r < t1)
        frac = np.clip((r - t0) / max(1e-6, t1 - t0), 0.0, 1.0)
        for ch in range(3):
            val = c0[ch] + (c1[ch] - c0[ch]) * frac
            rgba[:, :, ch] = np.where(mask, val, rgba[:, :, ch])
        a_val = (c0[3] + (c1[3] - c0[3]) * frac) * 255.0
        rgba[:, :, 3] = np.where(mask, a_val, rgba[:, :, 3])
    return _encode_rgba_png(np.clip(np.round(rgba), 0, 255).astype(np.uint8))


def _make_vertical_gradient_png(
    width: int,
    height: int,
    stops: Sequence[tuple[float, tuple[int, int, int, float]]],
) -> bytes:
    ys = np.linspace(0.0, 1.0, height, dtype=np.float32)[:, None]
    rgba = np.zeros((height, width, 4), dtype=np.float32)
    for idx in range(len(stops) - 1):
        t0, c0 = stops[idx]
        t1, c1 = stops[idx + 1]
        mask = (ys >= t0) & (ys <= t1 if idx == len(stops) - 2 else ys < t1)
        frac = np.clip((ys - t0) / max(1e-6, t1 - t0), 0.0, 1.0)
        for ch in range(3):
            rgba[:, :, ch] = np.where(mask, c0[ch] + (c1[ch] - c0[ch]) * frac, rgba[:, :, ch])
        rgba[:, :, 3] = np.where(mask, (c0[3] + (c1[3] - c0[3]) * frac) * 255.0, rgba[:, :, 3])
    return _encode_rgba_png(np.clip(np.round(rgba), 0, 255).astype(np.uint8))


def _make_steam_plume_png() -> bytes:
    w, h = 64, 128
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    rgba = np.zeros((h, w, 4), dtype=np.float32)
    for cx, cy, rad, alpha in ((32.0, 92.0, 24.0, 0.26), (28.0, 66.0, 26.0, 0.22), (36.0, 46.0, 22.0, 0.16), (32.0, 26.0, 18.0, 0.09)):
        t = np.clip((np.hypot(xx - cx, yy - cy) - 2.0) / max(1.0, rad - 2.0), 0.0, 1.0)
        a_lobe = np.where(t < 0.6, alpha * (1.0 - 0.6 * (t / 0.6)), alpha * 0.4 * (1.0 - (t - 0.6) / 0.4))
        a_lobe = np.where(t >= 1.0, 0.0, a_lobe) * 255.0
        # Alpha-over compositing matching Canvas2D stacked radial gradients
        src_a = a_lobe / 255.0
        dst_a = rgba[:, :, 3] / 255.0
        out_a = src_a + dst_a * (1.0 - src_a)
        rgb_src = np.where(t[..., None] < 0.6, np.array([175.0, 232.0, 242.0]), np.array([155.0, 218.0, 230.0]))
        safe_a = np.where(out_a > 1e-6, out_a, 1.0)[..., None]
        rgba[:, :, :3] = np.where(
            out_a[..., None] > 1e-6,
            (rgb_src * src_a[..., None] + rgba[:, :, :3] * dst_a[..., None] * (1.0 - src_a[..., None])) / safe_a,
            0.0,
        )
        rgba[:, :, 3] = out_a * 255.0
    return _encode_rgba_png(np.clip(np.round(rgba), 0, 255).astype(np.uint8))


def _build_shaft_cylinder_mesh() -> MeshData:
    cyl = create_cylinder(0.45, 2.55, 6.4, radial_segments=16, open_ended=True, uv_scale=1.0)
    uv = cyl.uvs.copy()
    # Map top ring (y=+3.2) -> v=0, bottom ring (y=-3.2) -> v=1 for glTF flipY=false
    uv[:, 1] = np.clip((3.2 - cyl.positions[:, 1]) / 6.4, 0.0, 1.0)
    u_max = float(uv[:, 0].max()) or 1.0
    uv[:, 0] = uv[:, 0] / u_max
    return MeshData(positions=cyl.positions, normals=cyl.normals, uvs=uv, indices=cyl.indices)


def _build_static_architecture(layout: dict[str, Any], tex: BiolabTextures) -> tuple[list[GLBNode], GLBMaterial]:
    bx0, bx1 = layout["bounds"]["minX"], layout["bounds"]["maxX"]
    bz0, bz1 = layout["bounds"]["minZ"], layout["bounds"]["maxZ"]

    mat_floor = GLBMaterial(
        name="Bio_Floor",
        color=0xD8E0E6,
        metalness=1.0,
        roughness=1.0,
        base_color_png=tex.floor_albedo,
        metallic_roughness_png=tex.floor_mr,
        normal_png=tex.floor_normal,
        normal_scale=1.05,
    )
    mat_wall = GLBMaterial(
        name="Bio_Concrete",
        color=0xD0D9E0,
        metalness=1.0,
        roughness=1.0,
        base_color_png=tex.concrete_albedo,
        metallic_roughness_png=tex.concrete_mr,
        normal_png=tex.concrete_normal,
        normal_scale=1.25,
    )
    mat_steel = GLBMaterial(
        name="Bio_Steel",
        color=0xFFFFFF,
        metalness=0.82,
        roughness=0.44,
        base_color_png=tex.steel_albedo,
        metallic_roughness_png=tex.steel_mr,
        normal_png=tex.steel_normal,
    )
    mat_grate = GLBMaterial(
        name="Bio_Grate",
        color=0xFFFFFF,
        metalness=0.84,
        roughness=0.52,
        base_color_png=tex.grate_rgba,
        metallic_roughness_png=tex.grate_mr,
        normal_png=tex.grate_normal,
        alpha_mode="MASK",
        alpha_cutoff=0.44,
        double_sided=True,
    )

    ground_mesh = transform_mesh(_create_gltf_plane(54.0, 66.0), rotation=(-math.pi * 0.5, 0.0, 0.0))
    ground_uvs = ground_mesh.uvs.copy()
    ground_uvs[:, 0] *= 9.0
    ground_uvs[:, 1] *= 11.0
    ground_mesh = MeshData(ground_mesh.positions, ground_mesh.normals, ground_uvs, ground_mesh.indices)

    wall_boxes: list[tuple[float, float, float, float, float, float]] = [
        (bx0 - 0.6, bx0, 0.0, _CEILING_Y, bz0 - 0.6, bz1 + 0.6),
        (bx1, bx1 + 0.6, 0.0, _CEILING_Y, bz0 - 0.6, bz1 + 0.6),
        (bx0, bx1, 0.0, _CEILING_Y, bz0 - 0.6, bz0),
        (bx0, bx1, 0.0, _CEILING_Y, bz1, bz1 + 0.6),
        (bx0 - 0.6, bx1 + 0.6, _CEILING_Y, _CEILING_Y + 0.45, bz0 - 0.6, bz1 + 0.6),
        *((w["x0"], w["x1"], w["y0"], w["y1"], w["z0"], w["z1"]) for w in layout["walls"]),
    ]
    for wz in (-15.6, -7.8, -3.8, 3.8, 7.8, 15.6):
        wall_boxes.append((-11.95, -11.05, 0.0, _CEILING_Y, wz - 0.24, wz + 0.24))
        wall_boxes.append((11.05, 11.95, 0.0, _CEILING_Y, wz - 0.24, wz + 0.24))
    concrete_mesh = merge_meshes([_create_world_uv_box(*b, uv_scale=0.28, flip_wall_v=True) for b in wall_boxes])

    grate_parts: list[MeshData] = []
    steel_boxes: list[tuple[float, float, float, float, float, float]] = []
    for d in layout["catwalkDecks"]:
        dw = d["x1"] - d["x0"]
        dd = d["z1"] - d["z0"]
        deck = _create_gltf_plane(dw, dd)
        duv = deck.uvs.copy()
        duv[:, 0] *= dw * 2.2
        duv[:, 1] *= dd * 2.2
        deck = MeshData(deck.positions, deck.normals, duv, deck.indices)
        grate_parts.append(
            transform_mesh(
                deck,
                translation=((d["x0"] + d["x1"]) * 0.5, d["y1"] - 0.01, (d["z0"] + d["z1"]) * 0.5),
                rotation=(-math.pi * 0.5, 0.0, 0.0),
            )
        )
        if dw >= dd:
            steel_boxes.append((d["x0"], d["x1"], d["y0"], d["y1"] - 0.02, d["z0"], d["z0"] + 0.14))
            steel_boxes.append((d["x0"], d["x1"], d["y0"], d["y1"] - 0.02, d["z1"] - 0.14, d["z1"]))
        else:
            steel_boxes.append((d["x0"], d["x0"] + 0.14, d["y0"], d["y1"] - 0.02, d["z0"], d["z1"]))
            steel_boxes.append((d["x1"] - 0.14, d["x1"], d["y0"], d["y1"] - 0.02, d["z0"], d["z1"]))

    rz = -28.0
    while rz <= 28.0 + 1e-6:
        steel_boxes.append((bx0, bx1, _CEILING_Y - 0.42, _CEILING_Y, rz - 0.18, rz + 0.18))
        rz += 6.4
    for dx in (-15.5, -6.2, 6.2, 15.5):
        steel_boxes.append((dx - 0.38, dx + 0.38, _CEILING_Y - 0.72, _CEILING_Y - 0.28, bz0, bz1))
    for py in (2.62, 3.05, 6.15):
        steel_boxes.append((-11.24, -11.08, py, py + 0.12, -17.0, 17.0))
        steel_boxes.append((11.08, 11.24, py, py + 0.12, -17.0, 17.0))

    for cz in (-5.12, -2.78, 2.78, 5.12):
        steel_boxes.append((-9.0, 9.0, 4.30, 4.35, cz - 0.025, cz + 0.025))
        steel_boxes.append((-9.0, 9.0, 4.82, 4.87, cz - 0.03, cz + 0.03))
        rx = -8.6
        while rx <= 8.6 + 1e-6:
            steel_boxes.append((rx - 0.025, rx + 0.025, 3.80, 4.87, cz - 0.025, cz + 0.025))
            rx += 2.15
    for gx in (-9.03, 9.03):
        for gz0, gz1 in ((-9.2, -5.15), (-2.75, 2.75), (5.15, 9.2)):
            steel_boxes.append((gx - 0.025, gx + 0.025, 4.30, 4.35, gz0, gz1))
            steel_boxes.append((gx - 0.03, gx + 0.03, 4.82, 4.87, gz0, gz1))
            rz_p = gz0
            while rz_p <= gz1 + 0.05:
                steel_boxes.append((gx - 0.025, gx + 0.025, 3.80, 4.87, rz_p - 0.025, rz_p + 0.025))
                rz_p += 2.2

    steel_mesh = merge_meshes([_create_world_uv_box(*b, uv_scale=0.56, flip_wall_v=True) for b in steel_boxes])

    nodes: list[GLBNode] = [
        GLBNode("biolab_ground", mesh=ground_mesh, material=mat_floor, extras={"castShadow": False, "receiveShadow": True}),
        GLBNode("biolab_concrete_structure", mesh=concrete_mesh, material=mat_wall, extras={"castShadow": True, "receiveShadow": True}),
        GLBNode("biolab_catwalk_grates", mesh=merge_meshes(grate_parts), material=mat_grate, extras={"castShadow": True, "receiveShadow": True}),
        GLBNode("biolab_steel_trusses_and_rails", mesh=steel_mesh, material=mat_steel, extras={"castShadow": True, "receiveShadow": True}),
    ]

    sign_map = {
        "BIO LAB 01": ("biolab_signs_biolab", tex.sign_biolab_rgba),
        "SERVER ROOM": ("biolab_signs_server", tex.sign_server_rgba),
        "CATWALK": ("biolab_signs_catwalk", tex.sign_catwalk_rgba),
    }
    sign_buckets: dict[str, list[MeshData]] = {k: [] for k in sign_map}
    for s in layout["signage"]:
        if s["text"] in sign_buckets:
            sign_buckets[s["text"]].append(
                transform_mesh(
                    _create_gltf_plane(s["w"], s["h"]),
                    translation=tuple(s["pos"]),
                    rotation=(0.0, float(s["rotY"]), 0.0),
                )
            )
    for text, (node_name, sign_png) in sign_map.items():
        if sign_buckets[text]:
            nodes.append(
                GLBNode(
                    node_name,
                    mesh=merge_meshes(sign_buckets[text]),
                    material=GLBMaterial(node_name, 0xFFFFFF, base_color_png=sign_png, transparent=True, unlit=True),
                    extras={"depthWrite": False, "polygonOffset": -2, "castShadow": False, "receiveShadow": False},
                )
            )

    return nodes, mat_steel


def _collect_props_and_bvh(
    layout: dict[str, Any],
    tex: BiolabTextures,
) -> tuple[list[GLBNode], list[UnifiedInstancedBatch], dict[str, MeshData], list[UnifiedBvhInstance]]:
    prop_builders = {
        "bio_core": build_bio_core_nodes,
        "bio_stasis_pod": build_bio_stasis_pod_nodes,
        "bio_server_rack": build_bio_server_rack_nodes,
        "bio_desk_crt": build_bio_desk_crt_nodes,
        "bio_pelican_case": build_bio_pelican_case_nodes,
        "bio_stair": build_bio_stair_nodes,
        "bio_blast_door": build_bio_blast_door_nodes,
    }
    prototype_nodes: list[GLBNode] = []
    bvh_proto_meshes: dict[str, MeshData] = {}
    parts_by_asset: dict[str, list[GLBNode]] = {}

    for asset, builder in prop_builders.items():
        roots = builder(textures=tex)
        prototype_nodes.extend(roots)
        parts = list(roots[0].children)
        parts_by_asset[asset] = parts
        if asset in ("bio_core", "bio_stair", "bio_blast_door"):
            bvh_mesh = merge_meshes([p.mesh for p in parts if p.mesh is not None])
            bvh_proto_meshes[asset] = bvh_mesh
            prototype_nodes.append(GLBNode(name=asset, mesh=bvh_mesh, material=parts[0].material))

    by_asset: dict[str, list[dict[str, Any]]] = {a: [] for a in prop_builders}
    bvh_instances: list[UnifiedBvhInstance] = []
    for obj in layout["objects"]:
        asset = obj["asset"]
        by_asset[asset].append(obj)
        if obj.get("bvhCollision"):
            rot_y = float(obj.get("rotationY", 0.0))
            m_world = _trs_mat4(obj["position"], (0.0, rot_y, 0.0), (1.0, 1.0, 1.0))
            inv_mat = np.linalg.inv(m_world).T.reshape(-1)
            pts = bvh_proto_meshes[asset].positions.astype(np.float64)
            w_pts = (pts @ m_world[:3, :3].T) + m_world[:3, 3]
            bmin, bmax = w_pts.min(axis=0), w_pts.max(axis=0)
            bvh_instances.append(
                UnifiedBvhInstance(
                    id=obj["id"],
                    tag=asset,
                    proto_name=asset,
                    inv_matrix=inv_mat.tolist(),
                    world_box={
                        "x0": float(bmin[0]), "x1": float(bmax[0]),
                        "y0": float(bmin[1]), "y1": float(bmax[1]),
                        "z0": float(bmin[2]), "z1": float(bmax[2]),
                    },
                )
            )

    batches: list[UnifiedInstancedBatch] = []
    for asset, objs in by_asset.items():
        if not objs:
            continue
        mats = _pack_matrices([
            (o["position"], (0.0, float(o.get("rotationY", 0.0)), 0.0), (1.0, 1.0, 1.0))
            for o in objs
        ])
        any_shadow = any(bool(o.get("castShadow", True)) for o in objs)
        for part in parts_by_asset[asset]:
            assert part.material is not None
            is_trans = bool(part.material.transparent)
            batches.append(
                UnifiedInstancedBatch(
                    name=f"inst_{asset}_{part.name}",
                    proto_node_name=part.name,
                    matrices_flat=mats,
                    cast_shadow=any_shadow and not is_trans,
                    receive_shadow=not is_trans,
                    render_order=2 if is_trans else 0,
                )
            )

    return prototype_nodes, batches, bvh_proto_meshes, bvh_instances


def _build_atmosphere_and_details(
    layout: dict[str, Any],
    tex: BiolabTextures,
    mat_steel: GLBMaterial,
) -> tuple[list[GLBNode], list[GLBNode], list[UnifiedInstancedBatch], list[GLBNode]]:
    half_pi = math.pi * 0.5
    unit_plane = _create_gltf_plane(1.0, 1.0)
    unit_box = create_box(1.0, 1.0, 1.0)
    unit_cyl = create_cylinder(1.0, 1.0, 1.0, radial_segments=8)

    shaft_grad_png = _make_vertical_gradient_png(
        64,
        64,
        [
            (0.0, (185, 244, 255, 0.0)),
            (0.16, (195, 246, 255, 0.62)),
            (0.68, (165, 232, 245, 0.24)),
            (1.0, (165, 232, 245, 0.0)),
        ],
    )
    cool_glow_png = _make_radial_glow_png(
        128,
        [
            (0.0, (235, 252, 255, 0.96)),
            (0.24, (162, 238, 252, 0.56)),
            (0.60, (96, 204, 228, 0.22)),
            (1.0, (60, 150, 180, 0.0)),
        ],
    )
    amber_glow_png = _make_radial_glow_png(
        128,
        [
            (0.0, (255, 208, 128, 0.92)),
            (0.32, (255, 152, 54, 0.44)),
            (0.72, (220, 102, 24, 0.14)),
            (1.0, (180, 72, 12, 0.0)),
        ],
    )
    red_glow_png = _make_radial_glow_png(
        128,
        [
            (0.0, (255, 92, 76, 0.96)),
            (0.28, (248, 38, 36, 0.56)),
            (0.68, (204, 20, 24, 0.20)),
            (1.0, (140, 8, 12, 0.0)),
        ],
    )
    ao_grad_png = _make_vertical_gradient_png(
        16,
        64,
        [
            (0.0, (3, 6, 9, 0.72)),
            (0.32, (4, 8, 12, 0.36)),
            (0.75, (4, 8, 12, 0.08)),
            (1.0, (4, 8, 12, 0.0)),
        ],
    )
    cs_png = _make_radial_glow_png(
        96,
        [
            (0.0, (2, 5, 8, 0.88)),
            (0.55, (3, 6, 10, 0.42)),
            (1.0, (3, 6, 10, 0.0)),
        ],
    )
    steam_plume_png = _make_steam_plume_png()

    proto_nodes: list[GLBNode] = []
    batches: list[UnifiedInstancedBatch] = []

    def add_batch(
        batch_name: str,
        proto_name: str,
        mesh: MeshData,
        material: GLBMaterial,
        entries: Sequence[tuple[Sequence[float], Sequence[float], Sequence[float]]],
        *,
        quality_role: str = "default",
        render_order: int = 0,
    ) -> None:
        proto_nodes.append(GLBNode(proto_name, mesh=mesh, material=material))
        batches.append(
            UnifiedInstancedBatch(
                name=batch_name,
                proto_node_name=proto_name,
                matrices_flat=_pack_matrices(entries),
                cast_shadow=False,
                receive_shadow=False,
                render_order=render_order,
                quality_role=quality_role,
            )
        )

    # Light shafts (Low quality hides via qualityRole="shafts")
    add_batch(
        "biolab_light_shafts",
        "proto_biolab_shaft",
        _build_shaft_cylinder_mesh(),
        GLBMaterial("Bio_LightShaft", 0x9CE8F2, base_color_png=shaft_grad_png, transparent=True, opacity=0.095, double_sided=True, unlit=True),
        [((sx, sy, sz), (0.0, 0.0, 0.0), (1.0, 1.0, 1.0)) for sx, sy, sz in (
            (-6.5, 5.0, -12.0), (6.5, 5.0, -12.0), (-6.5, 5.0, 0.0), (6.5, 5.0, 0.0),
            (-6.5, 5.0, 12.0), (6.5, 5.0, 12.0), (-18.5, 4.9, 0.0), (18.5, 4.9, 0.0),
        )],
        quality_role="shafts",
    )

    sconce_spots = [
        (-11.20, 2.35, -3.1), (-11.20, 2.35, 3.1), (-11.20, 2.35, -8.8), (-11.20, 2.35, 8.8),
        (11.20, 2.35, -3.1), (11.20, 2.35, 3.1), (11.20, 2.35, -8.8), (11.20, 2.35, 8.8),
        (-5.6, 2.65, -17.16), (5.6, 2.65, -17.16), (-5.6, 2.65, 17.16), (5.6, 2.65, 17.16),
    ]
    add_batch(
        "biolab_amber_sconces",
        "proto_biolab_sconce",
        create_box(0.10, 0.14, 0.42),
        GLBMaterial("Bio_AmberSconce", 0xFFA63E, unlit=True),
        [((sx, sy, sz), (0.0, half_pi if abs(sz) > 15 else 0.0, 0.0), (1.0, 1.0, 1.0)) for sx, sy, sz in sconce_spots],
    )
    add_batch(
        "biolab_sconce_bloom",
        "proto_biolab_sconce_bloom",
        unit_plane,
        GLBMaterial("Bio_SconceBloom", 0xFFA846, base_color_png=amber_glow_png, transparent=True, opacity=0.34, double_sided=True, unlit=True),
        [
            (
                (
                    sx + (0.0 if abs(sz) > 15 else (0.06 if sx < 0 else -0.06)),
                    sy,
                    sz + ((0.06 if sz < 0 else -0.06) if abs(sz) > 15 else 0.0),
                ),
                (0.0, (0.0 if sz < 0 else math.pi) if abs(sz) > 15 else (half_pi if sx < 0 else -half_pi), 0.0),
                (2.35, 1.85, 1.0),
            )
            for sx, sy, sz in sconce_spots
        ],
    )

    fixture_spots = [
        (-6.5, -12.0, True), (6.5, -12.0, False), (-6.5, 0.0, False), (6.5, 0.0, False),
        (-6.5, 12.0, False), (6.5, 12.0, False), (0.0, -22.5, False), (0.0, 22.5, False),
        (-18.5, -6.5, False), (-18.5, 6.5, False), (18.5, -6.5, False), (18.5, 6.5, True),
        (-18.5, -24.5, False), (18.5, -24.5, False), (-18.5, 24.5, False), (18.5, 24.5, False),
    ]
    housing_entries = [((fx, _CEILING_Y - 0.11, fz), (0.0, half_pi if abs(fx) > 12 else 0.0, 0.0), (1.0, 1.0, 1.0)) for fx, fz, _ in fixture_spots]
    steady_lamps, steady_halos, steady_bounces = [], [], []
    static_detail_nodes: list[GLBNode] = []
    lamp_box = create_box(2.58, 0.065, 0.24)
    halo_plane = _create_gltf_plane(6.4, 3.4)
    bounce_plane = _create_gltf_plane(10.0, 6.2)

    flicker_idx = 0
    for fx, fz, is_flicker in fixture_spots:
        rot_y = half_pi if abs(fx) > 12 else 0.0
        if is_flicker:
            phase = 0.0 if fx < 0 else 2.35
            static_detail_nodes.extend([
                GLBNode(
                    f"biolab_flicker_lamp_{flicker_idx}",
                    mesh=lamp_box,
                    material=GLBMaterial(f"Bio_FlickerLamp_{flicker_idx}", 0xDFF5FF, unlit=True),
                    translation=(fx, _CEILING_Y - 0.18, fz),
                    rotation_xyz=(0.0, rot_y, 0.0),
                    extras={"flickerIndex": flicker_idx, "phase": phase, "castShadow": False, "receiveShadow": False},
                ),
                GLBNode(
                    f"biolab_flicker_halo_{flicker_idx}",
                    mesh=halo_plane,
                    material=GLBMaterial(f"Bio_FlickerHalo_{flicker_idx}", 0xCAF6FF, base_color_png=cool_glow_png, transparent=True, opacity=0.62, double_sided=True, unlit=True),
                    translation=(fx, _CEILING_Y - 0.24, fz),
                    rotation_xyz=(-half_pi, 0.0, rot_y),
                    extras={"flickerIndex": flicker_idx, "role": "halo", "blending": "additive", "depthWrite": False, "castShadow": False, "receiveShadow": False},
                ),
                GLBNode(
                    f"biolab_flicker_bounce_{flicker_idx}",
                    mesh=bounce_plane,
                    material=GLBMaterial(f"Bio_FlickerBounce_{flicker_idx}", 0xCAF6FF, base_color_png=cool_glow_png, transparent=True, opacity=0.42, double_sided=True, unlit=True),
                    translation=(fx, _CEILING_Y - 0.035, fz),
                    rotation_xyz=(half_pi, 0.0, rot_y),
                    extras={"flickerIndex": flicker_idx, "role": "bounce", "blending": "additive", "depthWrite": False, "castShadow": False, "receiveShadow": False},
                ),
            ])
            flicker_idx += 1
        else:
            steady_lamps.append(((fx, _CEILING_Y - 0.18, fz), (0.0, rot_y, 0.0), (1.0, 1.0, 1.0)))
            steady_halos.append(((fx, _CEILING_Y - 0.24, fz), (-half_pi, 0.0, rot_y), (6.4, 3.3, 1.0)))
            steady_bounces.append(((fx, _CEILING_Y - 0.035, fz), (half_pi, 0.0, rot_y), (10.0, 6.2, 1.0)))

    add_batch("biolab_ceiling_housings", "proto_biolab_housing", create_box(2.86, 0.13, 0.46), mat_steel, housing_entries)
    add_batch("biolab_ceiling_lights", "proto_biolab_ceiling_lamp", lamp_box, GLBMaterial("Bio_CeilingLamp", 0xEEFBFF, unlit=True), steady_lamps)
    add_batch("biolab_lamp_bloom", "proto_biolab_lamp_bloom", unit_plane, GLBMaterial("Bio_LampBloom", 0xCAF6FF, base_color_png=cool_glow_png, transparent=True, opacity=0.60, double_sided=True, unlit=True), steady_halos)
    add_batch("biolab_ceiling_bounce", "proto_biolab_ceiling_bounce", unit_plane, GLBMaterial("Bio_CeilingBounce", 0x9CE4F4, base_color_png=cool_glow_png, transparent=True, opacity=0.38, double_sided=True, unlit=True), steady_bounces)
    add_batch(
        "biolab_wall_bounce",
        "proto_biolab_wall_bounce",
        unit_plane,
        GLBMaterial("Bio_WallBounce", 0x88D8EA, base_color_png=cool_glow_png, transparent=True, opacity=0.24, double_sided=True, unlit=True),
        [
            ((-11.14, 6.45, -12.0), (0.0, half_pi, 0.0), (6.4, 3.6, 1.0)),
            ((-11.14, 6.45, 0.0), (0.0, half_pi, 0.0), (6.4, 3.6, 1.0)),
            ((-11.14, 6.45, 12.0), (0.0, half_pi, 0.0), (6.4, 3.6, 1.0)),
            ((11.14, 6.45, -12.0), (0.0, -half_pi, 0.0), (6.4, 3.6, 1.0)),
            ((11.14, 6.45, 0.0), (0.0, -half_pi, 0.0), (6.4, 3.6, 1.0)),
            ((11.14, 6.45, 12.0), (0.0, -half_pi, 0.0), (6.4, 3.6, 1.0)),
            ((-25.92, 6.25, -6.5), (0.0, half_pi, 0.0), (7.2, 4.0, 1.0)),
            ((-25.92, 6.25, 6.5), (0.0, half_pi, 0.0), (7.2, 4.0, 1.0)),
            ((25.92, 6.25, -6.5), (0.0, -half_pi, 0.0), (7.2, 4.0, 1.0)),
            ((25.92, 6.25, 6.5), (0.0, -half_pi, 0.0), (7.2, 4.0, 1.0)),
        ],
    )

    beacon_spots = [(-11.13, 3.55, -8.2, half_pi), (-11.13, 3.55, 8.2, half_pi), (11.13, 3.55, -8.2, -half_pi), (11.13, 3.55, 8.2, -half_pi)]
    add_batch("biolab_beacon_cages", "proto_biolab_beacon_cage", create_box(0.14, 0.26, 0.22), mat_steel, [((x + (-0.02 if x < 0 else 0.02), y, z), (0.0, 0.0, 0.0), (1.0, 1.0, 1.0)) for x, y, z, _ in beacon_spots])
    add_batch("biolab_red_beacons", "proto_biolab_red_beacon", create_cylinder(0.065, 0.075, 0.16, radial_segments=10), GLBMaterial("Bio_BeaconLens", 0xFF2C24, unlit=True), [((x + (0.06 if x < 0 else -0.06), y, z), (0.0, 0.0, 0.0), (1.0, 1.0, 1.0)) for x, y, z, _ in beacon_spots])
    beacon_splash_mat = GLBMaterial("Bio_BeaconSplash", 0xFF2E26, base_color_png=red_glow_png, transparent=True, opacity=0.52, double_sided=True, unlit=True)
    add_batch("biolab_red_beacon_bloom", "proto_biolab_beacon_bloom", unit_plane, beacon_splash_mat, [((x + (0.04 if x < 0 else -0.04), y, z), (0.0, ry, 0.0), (4.2, 3.4, 1.0)) for x, y, z, ry in beacon_spots])
    proto_nodes.append(GLBNode("proto_biolab_beacon_floor", mesh=unit_plane, material=beacon_splash_mat))
    batches.append(
        UnifiedInstancedBatch(
            name="biolab_red_beacon_floor_bounce",
            proto_node_name="proto_biolab_beacon_floor",
            matrices_flat=_pack_matrices([((x + (1.25 if x < 0 else -1.25), 0.022, z), (-half_pi, 0.0, 0.0), (4.8, 4.2, 1.0)) for x, _, z, _ in beacon_spots]),
            cast_shadow=False,
            receive_shadow=False,
        )
    )

    # Wall base AO strips
    add_batch(
        "biolab_wall_base_ao",
        "proto_biolab_wall_ao",
        unit_plane,
        GLBMaterial("Bio_WallAO", 0xFFFFFF, base_color_png=ao_grad_png, transparent=True, opacity=0.82, unlit=True),
        [
            ((-25.45, 0.012, 0.0), (-half_pi, 0.0, -half_pi), (64.0, 1.10, 1.0)),
            ((25.45, 0.012, 0.0), (-half_pi, 0.0, half_pi), (64.0, 1.10, 1.0)),
            ((0.0, 0.012, -31.45), (-half_pi, 0.0, 0.0), (52.0, 1.10, 1.0)),
            ((0.0, 0.012, 31.45), (-half_pi, 0.0, math.pi), (52.0, 1.10, 1.0)),
            ((-10.75, 0.012, -6.0), (-half_pi, 0.0, -half_pi), (7.2, 0.90, 1.0)),
            ((-10.75, 0.012, 6.0), (-half_pi, 0.0, -half_pi), (7.2, 0.90, 1.0)),
            ((10.75, 0.012, -6.0), (-half_pi, 0.0, half_pi), (7.2, 0.90, 1.0)),
            ((10.75, 0.012, 6.0), (-half_pi, 0.0, half_pi), (7.2, 0.90, 1.0)),
            ((-12.25, 0.012, -6.0), (-half_pi, 0.0, half_pi), (7.2, 0.90, 1.0)),
            ((-12.25, 0.012, 6.0), (-half_pi, 0.0, half_pi), (7.2, 0.90, 1.0)),
            ((12.25, 0.012, -6.0), (-half_pi, 0.0, -half_pi), (7.2, 0.90, 1.0)),
            ((12.25, 0.012, 6.0), (-half_pi, 0.0, -half_pi), (7.2, 0.90, 1.0)),
        ],
    )

    # Floor & wall decals
    add_batch(
        "biolab_decal_oil",
        "proto_biolab_decal_oil",
        unit_plane,
        GLBMaterial("Bio_DecalOil", 0xFFFFFF, base_color_png=tex.decal_oil_rgba, transparent=True, opacity=0.74, roughness=0.9, metalness=0.0),
        [
            ((-3.4, 0.018, 2.2), (-half_pi, 0.0, 0.4), (2.4, 2.1, 1.0)),
            ((3.6, 0.018, -2.6), (-half_pi, 0.0, 1.9), (2.2, 1.9, 1.0)),
            ((-2.8, 0.018, -5.8), (-half_pi, 0.0, 2.7), (1.8, 1.6, 1.0)),
            ((5.4, 0.018, 6.4), (-half_pi, 0.0, 0.9), (2.0, 1.7, 1.0)),
            ((-7.8, 0.018, 3.6), (-half_pi, 0.0, 1.3), (1.9, 1.5, 1.0)),
            ((-15.2, 0.018, -4.4), (-half_pi, 0.0, 0.5), (2.5, 2.1, 1.0)),
            ((-19.4, 0.018, 5.2), (-half_pi, 0.0, 2.1), (2.2, 2.0, 1.0)),
            ((15.4, 0.018, 4.8), (-half_pi, 0.0, 1.1), (2.1, 1.7, 1.0)),
            ((19.0, 0.018, -5.6), (-half_pi, 0.0, 2.8), (1.9, 1.6, 1.0)),
            ((-4.2, 0.018, 15.0), (-half_pi, 0.0, 0.2), (2.1, 1.8, 1.0)),
            ((4.6, 0.018, -14.8), (-half_pi, 0.0, 1.7), (2.2, 1.8, 1.0)),
            ((0.6, 0.018, 19.6), (-half_pi, 0.0, 2.4), (2.3, 1.9, 1.0)),
        ],
    )
    add_batch(
        "biolab_decal_crack",
        "proto_biolab_decal_crack",
        unit_plane,
        GLBMaterial("Bio_DecalCrack", 0xFFFFFF, base_color_png=tex.decal_crack_rgba, transparent=True, opacity=0.78, unlit=True),
        [
            ((-6.2, 0.019, -7.2), (-half_pi, 0.0, 0.35), (2.6, 2.2, 1.0)),
            ((6.8, 0.019, 7.6), (-half_pi, 0.0, 1.85), (2.4, 2.1, 1.0)),
            ((-1.8, 0.019, 8.8), (-half_pi, 0.0, 2.5), (2.5, 2.0, 1.0)),
            ((2.4, 0.019, -9.0), (-half_pi, 0.0, 0.9), (2.4, 2.0, 1.0)),
            ((-17.2, 0.019, 0.8), (-half_pi, 0.0, 1.2), (2.8, 2.3, 1.0)),
            ((17.4, 0.019, -1.2), (-half_pi, 0.0, 2.1), (2.7, 2.2, 1.0)),
            ((-11.15, 1.85, -5.8), (0.0, half_pi, 0.15), (2.4, 2.0, 1.0)),
            ((-11.15, 2.15, 6.2), (0.0, half_pi, -0.22), (2.6, 2.2, 1.0)),
            ((11.15, 1.95, -6.4), (0.0, -half_pi, 0.2), (2.3, 1.9, 1.0)),
            ((11.15, 2.05, 5.4), (0.0, -half_pi, -0.18), (2.5, 2.1, 1.0)),
            ((-25.92, 2.20, -4.0), (0.0, half_pi, 0.1), (3.0, 2.4, 1.0)),
            ((-25.92, 2.00, 8.5), (0.0, half_pi, -0.25), (2.8, 2.3, 1.0)),
            ((25.92, 2.10, 4.2), (0.0, -half_pi, 0.18), (2.9, 2.4, 1.0)),
            ((-5.8, 2.10, -17.14), (0.0, 0.0, 0.12), (2.4, 2.0, 1.0)),
            ((5.8, 2.10, 17.14), (0.0, math.pi, -0.14), (2.4, 2.0, 1.0)),
        ],
    )
    add_batch(
        "biolab_decal_hazard",
        "proto_biolab_decal_hazard",
        unit_plane,
        GLBMaterial("Bio_DecalHazard", 0xFFFFFF, base_color_png=tex.decal_hazard_rgba, transparent=True, opacity=0.88, unlit=True),
        [
            ((0.0, 0.020, 3.65), (-half_pi, 0.0, 0.0), (4.2, 0.72, 1.0)),
            ((0.0, 0.020, -3.65), (-half_pi, 0.0, 0.0), (4.2, 0.72, 1.0)),
            ((-3.65, 0.020, 0.0), (-half_pi, 0.0, half_pi), (4.2, 0.72, 1.0)),
            ((3.65, 0.020, 0.0), (-half_pi, 0.0, half_pi), (4.2, 0.72, 1.0)),
            ((-3.55, 0.020, -10.2), (-half_pi, 0.0, half_pi), (2.2, 0.62, 1.0)),
            ((3.55, 0.020, -10.2), (-half_pi, 0.0, half_pi), (2.2, 0.62, 1.0)),
            ((-3.55, 0.020, 10.2), (-half_pi, 0.0, half_pi), (2.2, 0.62, 1.0)),
            ((3.55, 0.020, 10.2), (-half_pi, 0.0, half_pi), (2.2, 0.62, 1.0)),
            ((-10.35, 0.020, 0.0), (-half_pi, 0.0, half_pi), (3.2, 0.64, 1.0)),
            ((10.35, 0.020, 0.0), (-half_pi, 0.0, half_pi), (3.2, 0.64, 1.0)),
            ((-10.35, 0.020, 12.0), (-half_pi, 0.0, half_pi), (3.2, 0.64, 1.0)),
            ((10.35, 0.020, 12.0), (-half_pi, 0.0, half_pi), (3.2, 0.64, 1.0)),
            ((-10.35, 0.020, -12.0), (-half_pi, 0.0, half_pi), (3.2, 0.64, 1.0)),
            ((10.35, 0.020, -12.0), (-half_pi, 0.0, half_pi), (3.2, 0.64, 1.0)),
        ],
    )

    # Pipes, valves, floor cables, cable ramps, cabinets & LEDs
    pipe_entries: list[tuple[Sequence[float], Sequence[float], Sequence[float]]] = []
    for wx in (-11.08, 11.08):
        for cz in (-6.0, 6.0):
            pipe_entries.extend([
                ((wx, 2.85, cz), (half_pi, 0.0, 0.0), (0.068, 6.8, 0.068)),
                ((wx, 2.62, cz), (half_pi, 0.0, 0.0), (0.048, 6.8, 0.048)),
                ((wx, 1.42, cz - 2.9), (0.0, 0.0, 0.0), (0.058, 2.84, 0.058)),
                ((wx, 1.42, cz + 2.9), (0.0, 0.0, 0.0), (0.058, 2.84, 0.058)),
            ])
    for ox in (-25.82, 25.82):
        for py in (1.25, 2.75, 3.05):
            pipe_entries.append(((ox, py, 0.0), (half_pi, 0.0, 0.0), (0.065, 26.0, 0.065)))
        for rz in (-12.0, -4.0, 4.0, 12.0):
            pipe_entries.append(((ox, 2.4, rz), (0.0, 0.0, 0.0), (0.055, 4.8, 0.055)))
    add_batch("biolab_wall_pipes", "proto_biolab_wall_pipe", unit_cyl, mat_steel, pipe_entries)

    add_batch(
        "biolab_pipe_valves",
        "proto_biolab_pipe_valve",
        create_torus(0.14, 0.026, radial_segments=8, tubular_segments=14),
        GLBMaterial("Bio_ValveRed", 0xB82E26, metalness=0.1, roughness=0.75),
        [
            ((vx, vy, vz), (0.0, 0.0, half_pi), (1.0, 1.0, 1.0))
            for vx, vy, vz in (
                (-10.96, 1.55, -8.9), (-10.96, 1.55, 3.1), (10.96, 1.55, -3.1), (10.96, 1.55, 8.9),
                (-25.68, 1.25, -4.0), (-25.68, 1.25, 4.0), (25.68, 1.25, -4.0), (25.68, 1.25, 4.0),
            )
        ],
    )
    add_batch(
        "biolab_floor_cables",
        "proto_biolab_floor_cable",
        unit_cyl,
        GLBMaterial("Bio_FloorCable", 0x151A1F, metalness=0.05, roughness=0.8),
        [
            ((-6.8, 0.024, -0.58), (0.0, 0.0, half_pi), (0.038, 8.6, 0.038)),
            ((-6.8, 0.020, -0.44), (0.0, 0.0, half_pi), (0.028, 8.6, 0.028)),
            ((6.8, 0.024, 0.58), (0.0, 0.0, half_pi), (0.038, 8.6, 0.038)),
            ((6.8, 0.020, 0.44), (0.0, 0.0, half_pi), (0.028, 8.6, 0.028)),
            ((-3.9, 0.022, 7.2), (half_pi, 0.0, 0.0), (0.034, 8.4, 0.034)),
            ((-3.78, 0.020, 7.2), (half_pi, 0.0, 0.0), (0.026, 8.4, 0.026)),
            ((3.9, 0.022, -7.2), (half_pi, 0.0, 0.0), (0.034, 8.4, 0.034)),
            ((3.78, 0.020, -7.2), (half_pi, 0.0, 0.0), (0.026, 8.4, 0.026)),
            ((-15.8, 0.022, 0.4), (0.0, 0.0, half_pi), (0.034, 7.2, 0.034)),
            ((15.8, 0.022, -0.4), (0.0, 0.0, half_pi), (0.034, 7.2, 0.034)),
        ],
    )
    add_batch(
        "biolab_cable_ramps",
        "proto_biolab_cable_ramp",
        unit_box,
        GLBMaterial("Bio_CableRamp", 0xB88A20, metalness=0.1, roughness=0.75),
        [
            ((-6.4, 0.024, -0.51), (0.0, 0.0, 0.0), (0.55, 0.048, 0.52)),
            ((6.4, 0.024, 0.51), (0.0, 0.0, 0.0), (0.55, 0.048, 0.52)),
            ((-3.84, 0.024, 6.4), (0.0, half_pi, 0.0), (0.52, 0.048, 0.46)),
            ((3.84, 0.024, -6.4), (0.0, half_pi, 0.0), (0.52, 0.048, 0.46)),
        ],
    )

    cab_specs = [
        ((-11.08, 1.55, -5.6), (0.0, 0.0, 0.0)),
        ((-11.08, 1.55, 5.6), (0.0, 0.0, 0.0)),
        ((11.08, 1.55, -5.6), (0.0, 0.0, 0.0)),
        ((11.08, 1.55, 5.6), (0.0, 0.0, 0.0)),
        ((-6.2, 1.55, -17.08), (0.0, half_pi, 0.0)),
        ((6.2, 1.55, 17.08), (0.0, half_pi, 0.0)),
    ]
    add_batch("biolab_wall_cabinets", "proto_biolab_wall_cabinet", unit_box, mat_steel, [(p, r, (0.22, 0.78, 0.56)) for p, r in cab_specs])
    add_batch(
        "biolab_cabinet_leds",
        "proto_biolab_cabinet_led",
        unit_box,
        GLBMaterial("Bio_CabinetLed", 0x42F0C8, unlit=True),
        [
            (
                (
                    p[0] + (0.0 if abs(p[2]) > 15 else (0.12 if p[0] < 0 else -0.12)),
                    p[1] + 0.24,
                    p[2] + ((0.12 if p[2] < 0 else -0.12) if abs(p[2]) > 15 else 0.0),
                ),
                r,
                (0.02, 0.05, 0.26),
            )
            for p, r in cab_specs
        ],
    )

    # Steam plumes (10 animated planes)
    steam_mat = GLBMaterial("Bio_SteamPlume", 0xBAF2F8, base_color_png=steam_plume_png, transparent=True, opacity=0.22, double_sided=True, unlit=True)
    steam_plane = _create_gltf_plane(1.15, 2.25)
    for i, (sx, sy, sz) in enumerate(((-2.55, 0.95, 1.35), (2.55, 0.95, -1.35), (-10.65, 1.55, -8.8), (-10.65, 1.55, 3.1), (10.65, 1.55, 8.8))):
        for k in range(2):
            static_detail_nodes.append(
                GLBNode(
                    f"biolab_steam_{i}_{k}",
                    mesh=steam_plane,
                    material=steam_mat,
                    translation=(sx, sy, sz),
                    rotation_xyz=(0.0, k * half_pi + i * 0.45, 0.0),
                    extras={"steamBaseY": sy, "steamPhase": round(i * 1.35 + k * 0.5, 4), "depthWrite": False, "qualityRole": "details", "castShadow": False, "receiveShadow": False},
                )
            )

    # Ground contact shadows under floor props
    cs_scales = {
        "bio_core": (6.2, 6.2),
        "bio_stasis_pod": (2.0, 2.0),
        "bio_server_rack": (1.6, 1.6),
        "bio_desk_crt": (2.3, 1.5),
        "bio_pelican_case": (1.8, 1.4),
    }
    cs_entries = [
        ((o["position"][0], 0.015, o["position"][2]), (0.0, float(o.get("rotationY", 0.0)), 0.0), (cs_scales[o["asset"]][0], 1.0, cs_scales[o["asset"]][1]))
        for o in layout["objects"]
        if o["position"][1] < 0.1 and o["asset"] in cs_scales
    ]
    cs_plane = transform_mesh(unit_plane, rotation=(-half_pi, 0.0, 0.0))
    add_batch(
        "biolab_contact_shadows",
        "proto_biolab_contact_shadow",
        cs_plane,
        GLBMaterial("Bio_ContactShadow", 0xFFFFFF, base_color_png=cs_png, transparent=True, opacity=0.90, unlit=True),
        cs_entries,
        render_order=1,
    )

    carrier_quad = _create_gltf_plane(0.05, 0.05)
    texture_carrier_nodes = [
        GLBNode(f"tex_{name}", mesh=carrier_quad, material=GLBMaterial(name, 0xFFFFFF, base_color_png=png))
        for name, png in (
            ("biolab_shaft_grad", shaft_grad_png),
            ("biolab_cool_glow", cool_glow_png),
            ("biolab_amber_glow", amber_glow_png),
            ("biolab_red_glow", red_glow_png),
            ("biolab_steam_plume", steam_plume_png),
        )
    ]

    return static_detail_nodes, proto_nodes, batches, texture_carrier_nodes


def build_unified_biolab_glb(
    tex_size: int = 256,
    surface_size: int = 512,
    seed: int = 707,
) -> bytes:
    """Build self-contained unified map_biolab.glb with baked masks, instanced props, and BVHs."""
    tex = build_biolab_textures(tex_size=tex_size, surface_size=surface_size, seed=seed)
    bio_mask_png = _bake_biolab_mask_png(size=256)
    layout = build_biolab_layout()

    arch_nodes, steel_mat = _build_static_architecture(layout, tex)
    prop_protos, prop_batches, bvh_proto_meshes, bvh_instances = _collect_props_and_bvh(layout, tex)
    detail_static, detail_protos, detail_batches, tex_carriers = _build_atmosphere_and_details(layout, tex, steel_mat)

    mask_carrier = GLBNode(
        "tex_uBioMask",
        mesh=_create_gltf_plane(0.05, 0.05),
        material=GLBMaterial("uBioMask", 0xFFFFFF, base_color_png=bio_mask_png),
    )

    map_meta: dict[str, Any] = {
        "fogColor": _LAB_FOG_HEX,
        "fogDensity": 0.0175,
        "bounds": BIOLAB_BOUNDS,
        "groundHalfExtents": [_LAB_HALF_X, _LAB_HALF_Z],
        "isRainy": False,
        "shadowLightCount": 1,
        "spawns": layout["spawns"],
        "batchStyles": {
            "additive": [
                "biolab_light_shafts",
                "biolab_lamp_bloom",
                "biolab_ceiling_bounce",
                "biolab_sconce_bloom",
                "biolab_wall_bounce",
                "biolab_red_beacon_bloom",
                "biolab_red_beacon_floor_bounce",
            ],
            "depthWriteFalse": [
                "biolab_light_shafts",
                "biolab_lamp_bloom",
                "biolab_ceiling_bounce",
                "biolab_sconce_bloom",
                "biolab_wall_bounce",
                "biolab_red_beacon_bloom",
                "biolab_red_beacon_floor_bounce",
                "biolab_wall_base_ao",
                "biolab_decal_oil",
                "biolab_decal_crack",
                "biolab_decal_hazard",
                "biolab_contact_shadows",
            ],
            "polygonOffset": [
                "biolab_wall_base_ao",
                "biolab_decal_oil",
                "biolab_decal_crack",
                "biolab_decal_hazard",
                "biolab_contact_shadows",
            ],
        },
        "lights": {
            "hemi": {"sky": 0x5E92AC, "ground": 0x1E2C36, "intensity": 0.78},
            "dir": {"color": 0xD8F0FF, "intensity": 0.92, "pos": [-6.0, 26.0, 6.0], "ext": 23.0, "near": 4.0, "far": 52.0, "bias": -0.0005, "normalBias": 0.022},
            "points": [
                {"id": "core_cyan", "color": 0x28F2E4, "intensity": 2.25, "distance": 17.0, "decay": 1.6, "pos": [0.0, 2.7, 0.0]},
                {"id": "core_amber", "color": 0xFF8630, "intensity": 1.9, "distance": 10.0, "decay": 1.75, "pos": [0.0, 1.15, 0.0]},
                {"id": "west_lab", "color": 0x2CF0EE, "intensity": 2.6, "distance": 20.0, "decay": 1.55, "pos": [-12.2, 2.65, 0.0]},
                {"id": "east_srv", "color": 0x66B8FF, "intensity": 2.3, "distance": 20.0, "decay": 1.55, "pos": [12.2, 2.65, 0.0]},
            ],
        },
    }

    return assemble_unified_map_glb(
        map_id="biolab",
        static_nodes=[*arch_nodes, *detail_static],
        prototype_nodes=[*prop_protos, *detail_protos],
        instanced_batches=[*prop_batches, *detail_batches],
        bvh_proto_meshes=bvh_proto_meshes,
        bvh_instances=bvh_instances,
        map_meta=map_meta,
        texture_carrier_nodes=[mask_carrier, *tex_carriers],
    )
