"""Unified single-GLB builder for Khu Sa Mạc ("Desert Canyon Compound")."""

from __future__ import annotations

import math
from typing import Any, Sequence

import numpy as np
from PIL import Image, ImageDraw

from model.core import (
    GLBMaterial,
    GLBNode,
    MeshData,
    create_box,
    merge_meshes,
    transform_mesh,
)
from model.core.geometry import _rotation_matrix_xyz

from .container import build_container_nodes
from .desert_assets import (
    build_desert_ammo_crate_nodes,
    build_desert_catwalk_stair_nodes,
    build_desert_cliff_buttress_nodes,
    build_desert_jeep_nodes,
    build_desert_jersey_barrier_nodes,
    build_desert_radar_nodes,
    build_desert_rock_cluster_nodes,
    build_desert_sandbag_nodes,
    build_desert_suspension_bridge_nodes,
    build_desert_watchtower_nodes,
)
from .desert_spec import build_desert_colliders, build_desert_layout
from .desert_textures import DesertTextures, build_desert_textures
from .props import build_barbed_wire_nodes, build_oil_barrel_nodes, build_wood_crate_nodes
from .textures import _encode_png, build_military_textures
from .unified_builder import UnifiedBvhInstance, UnifiedInstancedBatch, assemble_unified_map_glb

_DESERT_FOG_HEX = 0xD9A878
_DESERT_SUN_POS = (-58.0, 36.0, -26.0)
_CONTAINER_PALETTE = (0x465C6E, 0x824C32, 0x525D42)
_BARREL_PALETTE = (0x505A42, 0x7C3E2A, 0x4C5054)
_ROCK_TINT_PALETTE = (0xF7E8DC, 0xEDD3C0, 0xF2DECB, 0xE4C2AE, 0xF5E2D2)
_STONE_PALETTE = (0xC28A62, 0xA86F4C, 0xD4A478, 0x8F5B3E, 0xB8825B)
_SCRUB_PALETTE = (0xD4C892, 0xC4B882, 0xDFD4A0, 0xB8AD76)


def _validate_pow2(name: str, value: int) -> None:
    if value < 64 or value > 1024 or (value & (value - 1)) != 0:
        raise ValueError(f"{name} must be a power of 2 in [64, 1024], got {value}")


def _smoothstep_arr(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / max(1e-6, edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _pack_colors(hex_list: Sequence[int]) -> np.ndarray:
    if not hex_list:
        return np.zeros((0,), dtype=np.float32)
    arr = np.empty((len(hex_list), 3), dtype=np.float32)
    for i, hx in enumerate(hex_list):
        arr[i] = (((hx >> 16) & 0xFF) / 255.0, ((hx >> 8) & 0xFF) / 255.0, (hx & 0xFF) / 255.0)
    return arr.reshape(-1)


def _trs_mat4(
    pos: Sequence[float],
    rot_xyz: Sequence[float] = (0.0, 0.0, 0.0),
    scale: Sequence[float] = (1.0, 1.0, 1.0),
) -> np.ndarray:
    rot = _rotation_matrix_xyz(float(rot_xyz[0]), float(rot_xyz[1]), float(rot_xyz[2]))
    mat = np.eye(4, dtype=np.float64)
    mat[:3, :3] = rot @ np.diag([float(scale[0]), float(scale[1]), float(scale[2])])
    mat[:3, 3] = [float(pos[0]), float(pos[1]), float(pos[2])]
    return mat


def _pack_matrices(entries: Sequence[tuple[Sequence[float], Sequence[float], Sequence[float]]]) -> np.ndarray:
    mats = [_trs_mat4(p, r, s).T.reshape(-1) for p, r, s in entries]
    return np.concatenate(mats).astype(np.float32) if mats else np.zeros((0,), dtype=np.float32)


def _create_gltf_plane(width: float, height: float, seg_x: int = 1, seg_y: int = 1) -> MeshData:
    xs = np.linspace(-width * 0.5, width * 0.5, seg_x + 1, dtype=np.float32)
    ys = np.linspace(-height * 0.5, height * 0.5, seg_y + 1, dtype=np.float32)
    us = np.linspace(0.0, 1.0, seg_x + 1, dtype=np.float32)
    vs = np.linspace(1.0, 0.0, seg_y + 1, dtype=np.float32)
    gx, gy = np.meshgrid(xs, ys)
    gu, gv = np.meshgrid(us, vs)
    pos = np.column_stack((gx.ravel(), gy.ravel(), np.zeros(gx.size, dtype=np.float32)))
    nrm = np.tile(np.array([[0.0, 0.0, 1.0]], dtype=np.float32), (pos.shape[0], 1))
    uv = np.column_stack((gu.ravel(), gv.ravel()))
    idx: list[int] = []
    cols = seg_x + 1
    for j in range(seg_y):
        for i in range(seg_x):
            a = j * cols + i
            b = a + 1
            c = a + cols
            d = c + 1
            idx.extend([a, b, d, a, d, c])
    return MeshData(positions=pos, normals=nrm, uvs=uv, indices=np.asarray(idx, dtype=np.uint32))


def _compute_smooth_normals(positions: np.ndarray, indices: np.ndarray) -> np.ndarray:
    tris = indices.reshape(-1, 3)
    fn = np.cross(positions[tris[:, 1]] - positions[tris[:, 0]], positions[tris[:, 2]] - positions[tris[:, 0]])
    nrm = np.zeros_like(positions, dtype=np.float64)
    np.add.at(nrm, tris[:, 0], fn)
    np.add.at(nrm, tris[:, 1], fn)
    np.add.at(nrm, tris[:, 2], fn)
    nlen = np.linalg.norm(nrm, axis=1, keepdims=True)
    return (nrm / np.maximum(1e-6, nlen)).astype(np.float32)


def _hash_det_scalar(i: int, seed: int = 909) -> float:
    n = ((i * 374761393 + seed * 668265263) & 0xFFFFFFFF)
    if n >= 0x80000000:
        n -= 0x100000000
    n = (n * 1274126177) & 0xFFFFFFFF
    n2 = n ^ (n >> 13)
    if n2 >= 0x80000000:
        n2 -= 0x100000000
    n3 = (n2 * 1274126177) & 0xFFFFFFFF
    return (n3 ^ (n3 >> 16)) / 4294967295.0


def _hash2_des_vec(ix: np.ndarray, iz: np.ndarray) -> np.ndarray:
    with np.errstate(over="ignore"):
        base = (ix.astype(np.int64) * 374761393 + iz.astype(np.int64) * 668265263 + 90917) & 0xFFFFFFFF
        n = ((base.astype(np.int32).astype(np.int64) * 1274126177) & 0xFFFFFFFF).astype(np.uint32)
        n2 = (n ^ (n >> np.uint32(13))).astype(np.int32).astype(np.int64)
        n3 = ((n2 * 1274126177) & 0xFFFFFFFF).astype(np.uint32)
        out = n3 ^ (n3 >> np.uint32(16))
    return out.astype(np.float64) / 4294967295.0


def _noise2_des_vec(x: np.ndarray, z: np.ndarray) -> np.ndarray:
    ix = np.floor(x).astype(np.int64)
    iz = np.floor(z).astype(np.int64)
    fx = x - ix
    fz = z - iz
    ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0)
    uz = fz * fz * fz * (fz * (fz * 6.0 - 15.0) + 10.0)
    a = _hash2_des_vec(ix, iz)
    b = _hash2_des_vec(ix + 1, iz)
    c = _hash2_des_vec(ix, iz + 1)
    d = _hash2_des_vec(ix + 1, iz + 1)
    return (a * (1.0 - ux) + b * ux) * (1.0 - uz) + (c * (1.0 - ux) + d * ux) * uz


def _fbm2_des_vec(x: np.ndarray, z: np.ndarray, octaves: int = 3) -> np.ndarray:
    px, pz = np.broadcast_arrays(x, z)
    px, pz = px.copy(), pz.copy()
    val = np.zeros(px.shape, dtype=np.float64)
    amp = 0.54
    for _ in range(octaves):
        val += amp * _noise2_des_vec(px, pz)
        nx = 0.8 * px + 0.6 * pz
        nz = -0.6 * px + 0.8 * pz
        px = nx * 2.02 + 13.1
        pz = nz * 2.02 - 8.7
        amp *= 0.48
    return val


def _ridged2_des_vec(x: np.ndarray, z: np.ndarray, octaves: int = 3) -> np.ndarray:
    px, pz = np.broadcast_arrays(x, z)
    px, pz = px.copy(), pz.copy()
    val = np.zeros(px.shape, dtype=np.float64)
    amp = 0.55
    norm = 0.0
    for _ in range(octaves):
        r = 1.0 - np.abs(2.0 * _noise2_des_vec(px, pz) - 1.0)
        val += amp * r * r
        norm += amp
        nx = 0.8 * px + 0.6 * pz
        nz = -0.6 * px + 0.8 * pz
        px = nx * 2.05 + 7.4
        pz = nz * 2.05 - 9.2
        amp *= 0.46
    return val / max(1e-5, norm)


def _sample_heightfield_vec(hf: dict[str, Any], x: np.ndarray, z: np.ndarray) -> np.ndarray:
    grid_w = int(hf["gridW"])
    grid_d = int(hf["gridD"])
    min_x, max_x = float(hf["minX"]), float(hf["maxX"])
    min_z, max_z = float(hf["minZ"]), float(hf["maxZ"])
    heights = np.asarray(hf["heights"], dtype=np.float64).reshape(grid_d, grid_w)

    x, z = np.broadcast_arrays(np.asarray(x, dtype=np.float64), np.asarray(z, dtype=np.float64))
    u = np.clip((x - min_x) / max(1e-6, max_x - min_x), 0.0, 1.0) * (grid_w - 1)
    v = np.clip((z - min_z) / max(1e-6, max_z - min_z), 0.0, 1.0) * (grid_d - 1)
    ix0 = np.minimum(grid_w - 1, np.floor(u).astype(np.int64))
    iz0 = np.minimum(grid_d - 1, np.floor(v).astype(np.int64))
    ix1 = np.minimum(grid_w - 1, ix0 + 1)
    iz1 = np.minimum(grid_d - 1, iz0 + 1)
    fx = u - ix0
    fz = v - iz0
    h00 = heights[iz0, ix0]
    h10 = heights[iz0, ix1]
    h01 = heights[iz1, ix0]
    h11 = heights[iz1, ix1]
    return (h00 * (1.0 - fx) + h10 * fx) * (1.0 - fz) + (h01 * (1.0 - fx) + h11 * fx) * fz


def _bake_desert_mask_pngs(hf: dict[str, Any], size: int = 256) -> tuple[bytes, bytes]:
    """Bake 256x256 desertMask (R=dirtRoad, G=gravel, B=blotch) + strataWarp PNGs (zero alpha loss)."""
    wx = np.linspace(float(hf["minX"]), float(hf["maxX"]), size, dtype=np.float64)[None, :]
    wz = np.linspace(float(hf["minZ"]), float(hf["maxZ"]), size, dtype=np.float64)[:, None]
    h = _sample_heightfield_vec(hf, wx, wz)

    warp_road = (_fbm2_des_vec(wx * 0.08 + 1.3, wz * 0.08 - 2.7, 2) - 0.5) * 1.65
    rx = np.abs(wx) + warp_road * 0.55
    rz = np.abs(wz + 1.0) + warp_road * 0.45
    ring_dist = np.maximum(rx / 18.2, rz / 17.2)

    on_ring = np.where((h > 3.65) & (h < 4.7), np.exp(-(((ring_dist - 1.0) / 0.21) ** 2)), 0.0)
    on_north = np.where((h > 3.7) & (h < 5.1) & (wz < -14.5), np.exp(-(((wx + warp_road * 0.7) / 5.4) ** 2)) * 0.92, 0.0)
    on_se = np.where((wx > 20.0) & (wx < 32.5) & (wz > 9.5) & (wz < 29.0), np.exp(-(((wx - 27.6 + warp_road * 0.5) / 3.8) ** 2)) * 0.88, 0.0)
    on_adobe = np.where((h > 3.8) & (h < 4.6) & (wx > -35.0) & (wx < -24.0) & (wz > -6.5) & (wz < 17.5), 0.62, 0.0)

    rut_ring = np.exp(-((np.abs(ring_dist - 0.94) / 0.032) ** 2)) + np.exp(-((np.abs(ring_dist - 1.06) / 0.032) ** 2))
    rut_north = np.where(wz < -15.0, np.exp(-((np.abs(np.abs(wx + warp_road * 0.4) - 1.05) / 0.42) ** 2)), 0.0)
    rut_factor = 0.74 + 0.26 * np.clip(np.maximum(rut_ring * on_ring, rut_north * on_north), 0.0, 1.0)
    dirt_road = np.clip(np.maximum.reduce([on_ring, on_north, on_se, on_adobe]) * rut_factor, 0.0, 1.0)

    n_macro = _fbm2_des_vec(wx * 0.078 + 4.1, wz * 0.078 - 2.9, 3)
    n_detail = _fbm2_des_vec(wx * 0.21 - 5.2, wz * 0.21 + 3.4, 2)
    in_pit = (h < 0.85) & (wz < 14.0)
    in_ravine = (h < 1.15) & (wz > 18.0)
    pit_toe = np.where(in_pit, _smoothstep_arr(6.2, 12.2, np.maximum(np.abs(wx), np.abs(wz + 1.0) * 1.08)), 0.0)
    pit_patch = np.where(in_pit, _smoothstep_arr(0.36, 0.72, n_macro) * 0.68, 0.0)
    cliff_toe = _smoothstep_arr(4.35, 5.8, h) * (1.0 - _smoothstep_arr(6.2, 10.5, h))
    open_scree = _smoothstep_arr(0.56, 0.80, n_macro * 0.7 + n_detail * 0.3) * (1.0 - dirt_road * 0.65) * 0.58
    gravel = np.clip(
        np.maximum.reduce([
            pit_toe * 0.92,
            pit_patch,
            np.where(in_ravine, 0.68 + n_detail * 0.3, 0.0),
            cliff_toe * 0.88,
            open_scree,
        ]),
        0.0,
        1.0,
    )

    blotch = np.clip(_fbm2_des_vec(wx * 0.055 - 3.3, wz * 0.055 + 8.1, 3), 0.0, 1.0)
    strata_warp = np.clip(_fbm2_des_vec(wx * 0.042 - 7.2, wz * 0.042 + 6.4, 2), 0.0, 1.0)

    rgb = np.stack([
        np.round(dirt_road * 255.0),
        np.round(gravel * 255.0),
        np.round(blotch * 255.0),
    ], axis=-1).astype(np.uint8)
    strata_u8 = np.round(strata_warp * 255.0).astype(np.uint8)
    strata_rgb = np.repeat(strata_u8[:, :, None], 3, axis=2)
    return _encode_png(rgb), _encode_png(strata_rgb)


def _build_terrain_and_mesa_meshes(hf: dict[str, Any]) -> tuple[MeshData, MeshData]:
    grid_w, grid_d = int(hf["gridW"]), int(hf["gridD"])
    min_x, max_x = float(hf["minX"]), float(hf["maxX"])
    min_z, max_z = float(hf["minZ"]), float(hf["maxZ"])
    h_arr = np.asarray(hf["heights"], dtype=np.float64).reshape(grid_d, grid_w)

    wx = np.linspace(min_x, max_x, grid_w, dtype=np.float64)[None, :]
    wz = np.linspace(min_z, max_z, grid_d, dtype=np.float64)[:, None]
    wx_g, wz_g = np.broadcast_arrays(wx, wz)

    # 8-direction Horizon Cavity AO
    dirs = ((1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0), (0.707, 0.707), (-0.707, 0.707), (0.707, -0.707), (-0.707, -0.707))
    occ_sum = np.zeros_like(h_arr)
    for dx, dz in dirs:
        max_sin = np.zeros_like(h_arr)
        for dist in (1.4, 3.2, 6.5):
            sh = _sample_heightfield_vec(hf, wx_g + dx * dist, wz_g + dz * dist)
            dh = sh - h_arr
            sin_ang = np.where(dh > 0.04, dh / np.hypot(dist, dh), 0.0)
            max_sin = np.maximum(max_sin, sin_ang)
        occ_sum += max_sin
    ao = np.clip(1.0 - (occ_sum / len(dirs)) * 0.88, 0.34, 1.0)
    elev_tint = _smoothstep_arr(5.0, 20.0, h_arr)
    t_colors = np.stack([
        np.clip(ao * (0.98 + elev_tint * 0.04), 0.28, 1.0),
        np.clip((ao ** 1.09) * (0.96 + elev_tint * 0.02), 0.24, 1.0),
        np.clip((ao ** 1.18) * (0.93 - elev_tint * 0.03), 0.20, 1.0),
    ], axis=-1).reshape(-1, 3).astype(np.float32)

    t_pos = np.column_stack((wx_g.ravel(), h_arr.ravel(), wz_g.ravel())).astype(np.float32)
    t_uv = np.column_stack((wx_g.ravel() * 0.24, wz_g.ravel() * 0.24)).astype(np.float32)
    t_idx = []
    for iz in range(grid_d - 1):
        for ix in range(grid_w - 1):
            a = iz * grid_w + ix
            b = a + 1
            c = a + grid_w
            d = c + 1
            t_idx.extend([a, c, b, b, c, d])
    t_idx_arr = np.asarray(t_idx, dtype=np.uint32)
    terrain_mesh = MeshData(t_pos, _compute_smooth_normals(t_pos, t_idx_arr), t_uv, t_idx_arr, t_colors)

    # Outer Mesa Skirt (14 rings x 104 segs)
    rings, segs = 14, 104
    hx, hz = max_x - 1.0, max_z - 1.0
    t_r = (np.arange(rings + 1, dtype=np.float64) / rings)[:, None]
    scale = 1.0 + (t_r ** 1.6) * 4.2
    ang = ((np.arange(segs + 1, dtype=np.float64) / segs) * math.tau)[None, :]
    ca, sa = np.cos(ang), np.sin(ang)
    exp_p = 0.22 + 0.78 * t_r
    rx = np.sign(ca) * (np.abs(ca) ** exp_p) * hx * scale
    rz = np.sign(sa) * (np.abs(sa) ** exp_p) * hz * scale

    edge_h = _sample_heightfield_vec(hf, np.clip(rx, min_x, max_x), np.clip(rz, min_z, max_z))
    pass_dip = np.where((rz < -36.0) & (np.abs(rx) < 17.0), (1.0 - _smoothstep_arr(5.5, 16.5, np.abs(rx))) * 0.86, 0.0)
    ridge = _ridged2_des_vec(rx * 0.022 + 2.4, rz * 0.022 - 3.7, 3)
    flat_cut = _fbm2_des_vec(rx * 0.015 - 4.1, rz * 0.015 + 5.2, 2)
    plateau = 19.8 + (ridge - 0.45) * 6.5 + (flat_cut - 0.5) * 3.8
    step_h = 3.2
    frac = ((plateau % step_h) + step_h) % step_h / step_h
    tiered = np.floor(plateau / step_h) * step_h + _smoothstep_arr(0.12, 0.44, frac) * step_h
    pass_floor = 5.4 + _smoothstep_arr(0.0, 0.7, t_r) * 4.5 + ridge * 2.2
    target_h = tiered * (1.0 - pass_dip) + pass_floor * pass_dip
    blend = _smoothstep_arr(0.0, 0.22, t_r)
    wy = np.where(np.arange(rings + 1)[:, None] == 0, edge_h - 0.14, edge_h * (1.0 - blend) + target_h * blend - _smoothstep_arr(0.76, 1.0, t_r) * 5.5)
    m_ao = np.where(np.arange(rings + 1)[:, None] == 0, 0.94, np.clip(0.76 + 0.24 * ridge - pass_dip * 0.18, 0.58, 1.0))

    m_pos = np.column_stack((rx.ravel(), wy.ravel(), rz.ravel())).astype(np.float32)
    m_uv = np.column_stack((rx.ravel() * 0.14, rz.ravel() * 0.14)).astype(np.float32)
    m_col = np.stack([m_ao, m_ao * 0.96, m_ao * 0.91], axis=-1).reshape(-1, 3).astype(np.float32)
    m_idx = []
    cols_m = segs + 1
    for r in range(rings):
        for s in range(segs):
            a = r * cols_m + s
            b = a + 1
            c = a + cols_m
            d = c + 1
            m_idx.extend([a, b, c, b, d, c])
    m_idx_arr = np.asarray(m_idx, dtype=np.uint32)
    mesa_mesh = MeshData(m_pos, _compute_smooth_normals(m_pos, m_idx_arr), m_uv, m_idx_arr, m_col)
    return terrain_mesh, mesa_mesh


def _merge_boxes_world_uv(specs: Sequence[dict[str, Any]], uv_scale: float) -> MeshData | None:
    if not specs:
        return None
    unit = create_box(1.0, 1.0, 1.0, uv_scale=1.0)
    parts: list[MeshData] = []
    for b in specs:
        if "x0" in b:
            sx, sy, sz = b["x1"] - b["x0"], b["y1"] - b["y0"], b["z1"] - b["z0"]
            cx, cy, cz = 0.5 * (b["x0"] + b["x1"]), 0.5 * (b["y0"] + b["y1"]), 0.5 * (b["z0"] + b["z1"])
            rot_mat = np.eye(3, dtype=np.float64)
        else:
            sx, sy, sz = float(b["sx"]), float(b["sy"]), float(b["sz"])
            cx, cy, cz = float(b["pos"][0]), float(b["pos"][1]), float(b["pos"][2])
            rot_mat = _rotation_matrix_xyz(0.0, float(b.get("parentRotY", b.get("rotY", 0.0))), 0.0)
            if "rot" in b and b["rot"] is not None:
                rx, ry, rz = b["rot"]
                rot_mat = rot_mat @ _rotation_matrix_xyz(float(rx), float(ry), float(rz))

        lin = rot_mat @ np.diag([sx, sy, sz])
        pos = (unit.positions.astype(np.float64) @ lin.T) + np.array([cx, cy, cz])
        nrm = unit.normals.astype(np.float64) @ rot_mat.T
        is_y = np.abs(nrm[:, 1]) > 0.5
        is_x = np.abs(nrm[:, 0]) > 0.5
        uv = np.empty((pos.shape[0], 2), dtype=np.float32)
        uv[:, 0] = np.where(is_y, pos[:, 0], np.where(is_x, pos[:, 2], pos[:, 0])) * uv_scale
        uv[:, 1] = np.where(is_y, pos[:, 2], -pos[:, 1]) * uv_scale
        parts.append(MeshData(pos.astype(np.float32), nrm.astype(np.float32), uv, unit.indices))
    return merge_meshes(parts)


def _build_static_architecture(
    layout: dict[str, Any],
    colliders: dict[str, Any],
    tex: DesertTextures,
) -> tuple[list[GLBNode], dict[str, GLBMaterial]]:
    def push_local(arr: list[dict[str, Any]], origin: Sequence[float], yaw: float, lx: float, ly: float, lz: float, sx: float, sy: float, sz: float, rot: Sequence[float] | None = None) -> None:
        c, s = math.cos(yaw), math.sin(yaw)
        item: dict[str, Any] = {
            "sx": sx, "sy": sy, "sz": sz,
            "pos": [origin[0] + lx * c + lz * s, origin[1] + ly, origin[2] - lx * s + lz * c],
            "parentRotY": yaw,
        }
        if rot is not None:
            item["rot"] = rot
        arr.append(item)

    # 1. Stair masonry/wood/steel boxes
    stone_boxes, concrete_boxes, wood_boxes, steel_boxes = [], [], [], []
    for st in layout["stairs"]:
        if st["kind"] == "steel_glb":
            continue
        target = concrete_boxes if st["kind"] == "concrete" else wood_boxes if st["kind"] == "wood" else stone_boxes
        n = int(st["steps"])
        base_y, top_y = float(st["baseY"]), float(st["topY"])
        step_h = (top_y - base_y) / n
        if st["axis"] in ("+z", "-z"):
            dz = (float(st["endZ"]) - float(st["startZ"])) / n
            for i in range(n):
                za, zb = float(st["startZ"]) + i * dz, float(st["startZ"]) + (i + 1) * dz
                y_top = base_y + (i + 1) * step_h
                y_bot = max(base_y, y_top - 0.16) if st["kind"] == "wood" else base_y
                z_lo, z_hi = min(za, zb), max(za, zb)
                target.append({"x0": st["x0"], "x1": st["x1"], "y0": y_bot, "y1": y_top, "z0": z_lo, "z1": z_hi})
                if st["kind"] == "concrete":
                    concrete_boxes.extend([
                        {"x0": st["x0"] - 0.22, "x1": st["x0"], "y0": base_y, "y1": y_top + 0.56, "z0": z_lo, "z1": z_hi},
                        {"x0": st["x1"], "x1": st["x1"] + 0.22, "y0": base_y, "y1": y_top + 0.56, "z0": z_lo, "z1": z_hi},
                    ])
                elif st["kind"] == "stone":
                    stone_boxes.append({"x0": st["x0"] - 0.16, "x1": st["x0"], "y0": base_y, "y1": y_top + 0.42, "z0": z_lo, "z1": z_hi})
            if st["kind"] == "concrete":
                for sx in (st["x0"] - 0.11, st["x1"] + 0.11):
                    for k in range(6):
                        frac = k / 5.0
                        pz = float(st["startZ"]) + frac * (float(st["endZ"]) - float(st["startZ"]))
                        py = base_y + frac * (top_y - base_y)
                        steel_boxes.append({"x0": sx - 0.035, "x1": sx + 0.035, "y0": py + 0.52, "y1": py + 1.06, "z0": pz - 0.035, "z1": pz + 0.035})
        else:
            dx = (float(st["endX"]) - float(st["startX"])) / n
            for i in range(n):
                xa, xb = float(st["startX"]) + i * dx, float(st["startX"]) + (i + 1) * dx
                y_top = base_y + (i + 1) * step_h
                x_lo, x_hi = min(xa, xb), max(xa, xb)
                target.append({"x0": x_lo, "x1": x_hi, "y0": base_y, "y1": y_top, "z0": st["z0"], "z1": st["z1"]})
                if st["kind"] == "stone":
                    stone_boxes.extend([
                        {"x0": x_lo, "x1": x_hi, "y0": base_y, "y1": y_top + 0.34, "z0": st["z0"] - 0.22, "z1": st["z0"]},
                        {"x0": x_lo, "x1": x_hi, "y0": base_y, "y1": y_top + 0.34, "z0": st["z1"], "z1": st["z1"] + 0.22},
                    ])

    adobe_boxes = [*layout["adobeWalls"], *layout["adobeRoofs"], *stone_boxes]
    bunker_boxes = [*layout["bunkerWalls"], *layout["bunkerFloors"], *concrete_boxes]
    grate_boxes: list[dict[str, Any]] = []
    dark_recess_boxes: list[dict[str, Any]] = []

    # 2. Adobe architectural details (courtyard arch corbels, lintels, windows, vigas)
    adobe_boxes.extend([
        {"x0": -29.45, "x1": -28.95, "y0": 4.2, "y1": 7.75, "z0": 15.10, "z1": 16.10},
        {"x0": -25.45, "x1": -24.95, "y0": 4.2, "y1": 7.75, "z0": 15.10, "z1": 16.10},
        {"x0": -29.20, "x1": -28.45, "y0": 6.35, "y1": 6.75, "z0": 15.22, "z1": 15.98},
        {"x0": -25.95, "x1": -25.20, "y0": 6.35, "y1": 6.75, "z0": 15.22, "z1": 15.98},
        {"x0": -29.40, "x1": -25.00, "y0": 7.65, "y1": 7.95, "z0": 15.12, "z1": 16.08},
        {"x0": -34.72, "x1": -34.22, "y0": 4.2, "y1": 7.5, "z0": -15.0, "z1": -14.5},
        {"x0": -24.78, "x1": -24.28, "y0": 4.2, "y1": 7.5, "z0": -15.0, "z1": -14.5},
        {"x0": -20.05, "x1": -19.55, "y0": 4.2, "y1": 7.5, "z0": -2.8, "z1": -2.3},
        {"x0": -20.05, "x1": -19.55, "y0": 4.2, "y1": 7.5, "z0": 5.9, "z1": 6.4},
        {"x0": -34.0, "x1": -32.6, "y0": 7.4, "y1": 8.65, "z0": -14.4, "z1": -13.1},
        {"x0": -35.6, "x1": -34.2, "y0": 7.4, "y1": 8.55, "z0": 12.6, "z1": 13.8},
        {"x0": -34.62, "x1": -24.42, "y0": 4.2, "y1": 4.62, "z0": -14.94, "z1": -14.70},
        {"x0": -36.34, "x1": -27.86, "y0": 4.2, "y1": 4.62, "z0": 14.08, "z1": 14.32},
        {"x0": -20.14, "x1": -19.86, "y0": 4.2, "y1": 4.62, "z0": -2.6, "z1": 6.2},
    ])
    wood_boxes.extend([
        {"x0": -31.35, "x1": -27.65, "y0": 6.48, "y1": 6.72, "z0": -6.96, "z1": -6.28},
        {"x0": -25.08, "x1": -24.38, "y0": 6.48, "y1": 6.72, "z0": -12.3, "z1": -9.2},
        {"x0": -24.75, "x1": -21.25, "y0": 6.48, "y1": 6.72, "z0": -2.72, "z1": -2.06},
        {"x0": -24.75, "x1": -21.25, "y0": 6.48, "y1": 6.72, "z0": 5.66, "z1": 6.32},
        {"x0": -26.32, "x1": -25.66, "y0": 6.48, "y1": 6.72, "z0": 0.1, "z1": 3.3},
        {"x0": -28.54, "x1": -27.88, "y0": 6.48, "y1": 6.72, "z0": 8.3, "z1": 11.5},
        {"x0": -33.55, "x1": -30.25, "y0": 6.48, "y1": 6.72, "z0": 5.48, "z1": 6.14},
        {"x0": -29.55, "x1": -24.85, "y0": 6.68, "y1": 6.96, "z0": 15.16, "z1": 16.04},
    ])
    for wx, wz0, wz1 in ((-24.72, -8.5, -7.2), (-20.01, -0.8, 1.0), (-20.01, 2.6, 4.4)):
        wood_boxes.extend([
            {"x0": wx - 0.30, "x1": wx + 0.30, "y0": 5.24, "y1": 5.36, "z0": wz0 - 0.14, "z1": wz1 + 0.14},
            {"x0": wx - 0.32, "x1": wx + 0.32, "y0": 6.44, "y1": 6.62, "z0": wz0 - 0.24, "z1": wz1 + 0.24},
            {"x0": wx - 0.24, "x1": wx + 0.24, "y0": 5.32, "y1": 6.48, "z0": wz0 - 0.04, "z1": wz0 + 0.08},
            {"x0": wx - 0.24, "x1": wx + 0.24, "y0": 5.32, "y1": 6.48, "z0": wz1 - 0.08, "z1": wz1 + 0.04},
        ])
    for x0, x1, y0, y1, z0, z1, face in (
        (-34.2, -32.8, 5.35, 6.45, 14.12, 14.26, "z"), (-31.2, -29.8, 5.35, 6.45, 14.12, 14.26, "z"),
        (-32.4, -30.9, 5.35, 6.45, -14.88, -14.74, "z"), (-28.0, -26.5, 5.35, 6.45, -14.88, -14.74, "z"),
        (-24.54, -24.42, 5.45, 6.35, -13.7, -12.7, "x"), (-34.12, -33.98, 5.40, 6.40, -13.6, -12.6, "x"),
        (-35.84, -35.70, 5.40, 6.40, 7.4, 8.6, "x"), (-35.84, -35.70, 5.40, 6.40, 10.4, 11.6, "x"),
    ):
        dark_recess_boxes.append({"x0": x0, "x1": x1, "y0": y0, "y1": y1, "z0": z0, "z1": z1})
        xm, zm = 0.5 * (x0 + x1), 0.5 * (z0 + z1)
        if face == "z":
            wood_boxes.extend([
                {"x0": x0 - 0.18, "x1": x1 + 0.18, "y0": y1, "y1": y1 + 0.16, "z0": zm - 0.12, "z1": zm + 0.12},
                {"x0": x0 - 0.10, "x1": x1 + 0.10, "y0": y0 - 0.10, "y1": y0, "z0": zm - 0.10, "z1": zm + 0.10},
                {"x0": xm - 0.04, "x1": xm + 0.04, "y0": y0, "y1": y1, "z0": zm - 0.06, "z1": zm + 0.06},
            ])
        else:
            wood_boxes.extend([
                {"x0": xm - 0.12, "x1": xm + 0.12, "y0": y1, "y1": y1 + 0.16, "z0": z0 - 0.18, "z1": z1 + 0.18},
                {"x0": xm - 0.10, "x1": xm + 0.10, "y0": y0 - 0.10, "y1": y0, "z0": z0 - 0.10, "z1": z1 + 0.10},
                {"x0": xm - 0.06, "x1": xm + 0.06, "y0": y0, "y1": y1, "z0": zm - 0.04, "z1": zm + 0.04},
            ])
    for roof in layout["adobeRoofs"]:
        vy = roof["y0"] - 0.16
        z = roof["z0"] + 0.9
        while z < roof["z1"] - 0.7:
            wood_boxes.append({"x0": roof["x0"] - 0.44, "x1": roof["x1"] + 0.44, "y0": vy, "y1": vy + 0.16, "z0": z - 0.08, "z1": z + 0.08})
            z += 1.32
        x = roof["x0"] + 1.1
        while x < roof["x1"] - 0.8:
            wood_boxes.append({"x0": x - 0.08, "x1": x + 0.08, "y0": vy, "y1": vy + 0.16, "z0": roof["z0"] - 0.40, "z1": roof["z1"] + 0.40})
            x += 1.55

    # 3. Bunker details
    bunker_boxes.extend([
        {"x0": 21.65, "x1": 22.25, "y0": 7.22, "y1": 7.64, "z0": -10.95, "z1": 9.15},
        {"x0": 21.85, "x1": 34.55, "y0": 7.26, "y1": 7.64, "z0": -11.05, "z1": -10.75},
        {"x0": 21.85, "x1": 34.55, "y0": 7.26, "y1": 7.64, "z0": 8.95, "z1": 9.25},
        {"x0": 31.4, "x1": 33.4, "y0": 10.76, "y1": 11.95, "z0": -4.4, "z1": -2.4},
        {"x0": 29.4, "x1": 30.8, "y0": 10.76, "y1": 11.45, "z0": 0.8, "z1": 2.2},
    ])
    steel_boxes.extend([
        {"x0": 22.02, "x1": 23.02, "y0": 6.56, "y1": 6.76, "z0": -2.05, "z1": 2.05},
        {"x0": 22.05, "x1": 22.98, "y0": 4.20, "y1": 6.62, "z0": -2.05, "z1": -1.85},
        {"x0": 22.05, "x1": 22.98, "y0": 4.20, "y1": 6.62, "z0": 1.85, "z1": 2.05},
        {"x0": 21.95, "x1": 22.96, "y0": 6.46, "y1": 6.66, "z0": -8.50, "z1": -4.10},
        {"x0": 22.02, "x1": 22.96, "y0": 5.26, "y1": 5.38, "z0": -8.45, "z1": -4.15},
        {"x0": 21.95, "x1": 22.96, "y0": 6.46, "y1": 6.66, "z0": 3.90, "z1": 7.70},
        {"x0": 22.02, "x1": 22.96, "y0": 5.26, "y1": 5.38, "z0": 3.95, "z1": 7.65},
        {"x0": 28.48, "x1": 29.45, "y0": 9.65, "y1": 9.86, "z0": -3.72, "z1": -0.28},
        {"x0": 28.48, "x1": 29.45, "y0": 9.65, "y1": 9.86, "z0": 0.88, "z1": 2.92},
        {"x0": 31.34, "x1": 31.46, "y0": 11.05, "y1": 11.75, "z0": -4.15, "z1": -2.65},
        {"x0": 32.32, "x1": 32.48, "y0": 11.95, "y1": 16.40, "z0": -3.48, "z1": -3.32},
        {"x0": 31.80, "x1": 33.00, "y0": 14.80, "y1": 14.88, "z0": -3.44, "z1": -3.36},
        {"x0": 32.36, "x1": 32.44, "y0": 15.65, "y1": 15.73, "z0": -4.00, "z1": -2.80},
        {"x0": 22.24, "x1": 22.36, "y0": 8.70, "y1": 9.02, "z0": -9.80, "z1": -5.90},
        {"x0": 22.24, "x1": 22.36, "y0": 8.70, "y1": 9.02, "z0": -1.90, "z1": 2.40},
        {"x0": 22.24, "x1": 22.36, "y0": 8.70, "y1": 9.02, "z0": 3.40, "z1": 8.00},
    ])
    dark_recess_boxes.append({"x0": 31.36, "x1": 31.44, "y0": 11.10, "y1": 11.70, "z0": -4.10, "z1": -2.70})

    # 4. Rock arches, road cap, adobe ladder, wood structures, catwalk decks & handrails
    rock_arch_boxes, sand_road_cap_boxes = [], []
    for arch in layout["rockArches"]:
        rock_arch_boxes.extend([
            {"x0": arch["x0"], "x1": arch["x1"], "y0": 0.0, "y1": arch["deckY0"], "z0": arch["z0"], "z1": arch["tunnelZ0"]},
            {"x0": arch["x0"], "x1": arch["x1"], "y0": 0.0, "y1": arch["deckY0"], "z0": arch["tunnelZ1"], "z1": arch["z1"]},
            {"x0": arch["x0"] - 0.35, "x1": arch["x1"] + 0.35, "y0": arch["deckY0"], "y1": arch["deckY1"] - 0.14, "z0": arch["z0"], "z1": arch["z1"]},
            {"x0": arch["x0"] - 0.45, "x1": arch["x1"] + 0.45, "y0": arch["deckY0"] - 0.48, "y1": arch["deckY0"], "z0": arch["tunnelZ0"], "z1": arch["tunnelZ0"] + 0.72},
            {"x0": arch["x0"] - 0.45, "x1": arch["x1"] + 0.45, "y0": arch["deckY0"] - 0.48, "y1": arch["deckY0"], "z0": arch["tunnelZ1"] - 0.72, "z1": arch["tunnelZ1"]},
            {"x0": arch["x0"] - 0.28, "x1": arch["x1"] + 0.28, "y0": arch["deckY0"] - 0.96, "y1": arch["deckY0"] - 0.46, "z0": arch["tunnelZ0"], "z1": arch["tunnelZ0"] + 0.36},
            {"x0": arch["x0"] - 0.28, "x1": arch["x1"] + 0.28, "y0": arch["deckY0"] - 0.96, "y1": arch["deckY0"] - 0.46, "z0": arch["tunnelZ1"] - 0.36, "z1": arch["tunnelZ1"]},
        ])
        sand_road_cap_boxes.append({"x0": arch["x0"], "x1": arch["x1"], "y0": arch["deckY1"] - 0.14, "y1": arch["deckY1"], "z0": arch["z0"], "z1": arch["z1"]})

    wood_boxes.extend([
        {"x0": -26.46, "x1": -26.36, "y0": 4.2, "y1": 7.65, "z0": -1.16, "z1": -1.08},
        {"x0": -26.46, "x1": -26.36, "y0": 4.2, "y1": 7.65, "z0": -0.62, "z1": -0.54},
    ])
    ry = 4.48
    while ry <= 7.35:
        wood_boxes.append({"x0": -26.44, "x1": -26.36, "y0": ry, "y1": ry + 0.05, "z0": -1.10, "z1": -0.60})
        ry += 0.34

    for ws in layout["woodStructures"]:
        kind = ws["kind"]
        if kind == "bridge":
            z = ws["z0"]
            while z < ws["z1"] - 0.1:
                wood_boxes.append({"x0": ws["x0"], "x1": ws["x1"], "y0": ws["y1"] - 0.11, "y1": ws["y1"], "z0": z, "z1": z + 0.34})
                z += 0.42
            for bx in (ws["x0"] + 0.45, 0.5 * (ws["x0"] + ws["x1"]), ws["x1"] - 0.45):
                wood_boxes.append({"x0": bx - 0.14, "x1": bx + 0.14, "y0": ws["y0"], "y1": ws["y1"] - 0.11, "z0": ws["z0"], "z1": ws["z1"]})
            for bx in (ws["x0"] + 0.35, ws["x1"] - 0.35):
                for bz in (ws["z0"] + 1.1, ws["z1"] - 1.1):
                    wood_boxes.append({"x0": bx - 0.17, "x1": bx + 0.17, "y0": 0.0, "y1": ws["y0"], "z0": bz - 0.17, "z1": bz + 0.17})
            wood_boxes.extend([
                {"x0": ws["x0"] - 0.08, "x1": ws["x0"] + 0.12, "y0": ws["y1"], "y1": ws["y1"] + 0.24, "z0": ws["z0"], "z1": ws["z1"]},
                {"x0": ws["x1"] - 0.12, "x1": ws["x1"] + 0.08, "y0": ws["y1"], "y1": ws["y1"] + 0.24, "z0": ws["z0"], "z1": ws["z1"]},
            ])
        elif kind == "shack":
            wood_boxes.extend([
                {"x0": ws["x0"], "x1": ws["x1"], "y0": ws["y0"], "y1": ws["y1"] - 0.18, "z0": ws["z0"], "z1": ws["z0"] + 0.22},
                {"x0": ws["x1"] - 0.22, "x1": ws["x1"], "y0": ws["y0"], "y1": ws["y1"] - 0.18, "z0": ws["z0"], "z1": ws["z1"]},
                {"x0": ws["x0"], "x1": ws["x0"] + 0.18, "y0": ws["y0"], "y1": ws["y1"] - 0.18, "z0": ws["z1"] - 0.18, "z1": ws["z1"]},
            ])
            steel_boxes.append({"x0": ws["x0"] - 0.25, "x1": ws["x1"] + 0.25, "y0": ws["y1"] - 0.18, "y1": ws["y1"], "z0": ws["z0"] - 0.25, "z1": ws["z1"] + 0.25})
        elif kind == "platform":
            wood_boxes.append({"x0": ws["x0"], "x1": ws["x1"], "y0": ws["y1"] - 0.16, "y1": ws["y1"], "z0": ws["z0"], "z1": ws["z1"]})
            for px in (ws["x0"] + 0.22, ws["x1"] - 0.22):
                for pz in (ws["z0"] + 0.22, ws["z1"] - 0.22):
                    wood_boxes.append({"x0": px - 0.14, "x1": px + 0.14, "y0": ws["y0"], "y1": ws["y1"] - 0.16, "z0": pz - 0.14, "z1": pz + 0.14})

    for cw in layout["catwalkDecks"]:
        grate_boxes.append({"x0": cw["x0"] + 0.10, "x1": cw["x1"] - 0.10, "y0": cw["y1"] - 0.05, "y1": cw["y1"], "z0": cw["z0"] + 0.10, "z1": cw["z1"] - 0.10})
        if (cw["z1"] - cw["z0"]) >= (cw["x1"] - cw["x0"]):
            steel_boxes.extend([
                {"x0": cw["x0"], "x1": cw["x0"] + 0.14, "y0": cw["y0"], "y1": cw["y1"] + 0.04, "z0": cw["z0"], "z1": cw["z1"]},
                {"x0": cw["x1"] - 0.14, "x1": cw["x1"], "y0": cw["y0"], "y1": cw["y1"] + 0.04, "z0": cw["z0"], "z1": cw["z1"]},
            ])
            cz = cw["z0"] + 3.2
            while cz < cw["z1"] - 2.0:
                steel_boxes.extend([
                    {"x0": cw["x0"] + 0.06, "x1": cw["x0"] + 0.26, "y0": 0.0, "y1": cw["y0"], "z0": cz - 0.10, "z1": cz + 0.10},
                    {"x0": cw["x1"] - 0.26, "x1": cw["x1"] - 0.06, "y0": 0.0, "y1": cw["y0"], "z0": cz - 0.10, "z1": cz + 0.10},
                    {"x0": cw["x0"] + 0.10, "x1": cw["x1"] - 0.10, "y0": cw["y0"] - 0.22, "y1": cw["y0"], "z0": cz - 0.08, "z1": cz + 0.08},
                    {"x0": cw["x0"] + 0.10, "x1": cw["x1"] - 0.10, "y0": 1.9, "y1": 2.06, "z0": cz - 0.07, "z1": cz + 0.07},
                ])
                cz += 6.4
        else:
            steel_boxes.extend([
                {"x0": cw["x0"], "x1": cw["x1"], "y0": cw["y0"], "y1": cw["y1"] + 0.04, "z0": cw["z0"], "z1": cw["z0"] + 0.14},
                {"x0": cw["x0"], "x1": cw["x1"], "y0": cw["y0"], "y1": cw["y1"] + 0.04, "z0": cw["z1"] - 0.14, "z1": cw["z1"]},
            ])
            cx = cw["x0"] + 3.0
            while cx < cw["x1"] - 2.0:
                steel_boxes.extend([
                    {"x0": cx - 0.10, "x1": cx + 0.10, "y0": 0.0, "y1": cw["y0"], "z0": cw["z0"] + 0.06, "z1": cw["z0"] + 0.26},
                    {"x0": cx - 0.10, "x1": cx + 0.10, "y0": 0.0, "y1": cw["y0"], "z0": cw["z1"] - 0.26, "z1": cw["z1"] - 0.06},
                    {"x0": cx - 0.08, "x1": cx + 0.08, "y0": cw["y0"] - 0.22, "y1": cw["y0"], "z0": cw["z0"] + 0.10, "z1": cw["z1"] - 0.10},
                ])
                cx += 5.4

    for b in colliders["boxes"]:
        if b.get("tag") != "catwalk_curb":
            continue
        sx, sz = b["x1"] - b["x0"], b["z1"] - b["z0"]
        cx, cz = 0.5 * (b["x0"] + b["x1"]), 0.5 * (b["z0"] + b["z1"])
        steel_boxes.extend([
            {"x0": b["x0"] + 0.06, "x1": b["x1"] - 0.06, "y0": b["y0"] + 0.90, "y1": b["y0"] + 0.97, "z0": b["z0"] + 0.06, "z1": b["z1"] - 0.06},
            {"x0": b["x0"] + 0.07, "x1": b["x1"] - 0.07, "y0": b["y0"] + 0.48, "y1": b["y0"] + 0.53, "z0": b["z0"] + 0.07, "z1": b["z1"] - 0.07},
        ])
        if sz >= sx:
            z = b["z0"] + 0.12
            while z <= b["z1"] - 0.08:
                steel_boxes.append({"x0": cx - 0.03, "x1": cx + 0.03, "y0": b["y0"], "y1": b["y0"] + 0.95, "z0": z - 0.03, "z1": z + 0.03})
                z += 2.2
        else:
            x = b["x0"] + 0.12
            while x <= b["x1"] - 0.08:
                steel_boxes.append({"x0": x - 0.03, "x1": x + 0.03, "y0": b["y0"], "y1": b["y0"] + 0.95, "z0": cz - 0.03, "z1": cz + 0.03})
                x += 2.2

    for alc in layout.get("pitAlcoves", []):
        yaw = float(alc.get("rotY", 0.0))
        w, h, d = float(alc.get("width", 3.4)), float(alc.get("height", 3.1)), float(alc.get("depth", 1.6))
        push_local(dark_recess_boxes, alc["pos"], yaw, 0.0, (h - 0.45) * 0.5, -d * 0.42, w - 0.5, h - 0.45, d)
        push_local(rock_arch_boxes, alc["pos"], yaw, 0.0, h + 0.32, -0.15, w + 1.5, 1.15, d + 0.55)
        push_local(rock_arch_boxes, alc["pos"], yaw, -w * 0.5 - 0.2, h * 0.5, -0.12, 0.95, h + 0.2, d + 0.4)
        push_local(rock_arch_boxes, alc["pos"], yaw, w * 0.5 + 0.2, h * 0.5, -0.12, 0.95, h + 0.2, d + 0.4)
        push_local(wood_boxes, alc["pos"], yaw, -w * 0.5 + 0.28, (h - 0.2) * 0.5, 0.14, 0.24, h - 0.2, 0.24)
        push_local(wood_boxes, alc["pos"], yaw, w * 0.5 - 0.28, (h - 0.2) * 0.5, 0.14, 0.24, h - 0.2, 0.24)
        push_local(wood_boxes, alc["pos"], yaw, 0.0, h - 0.26, 0.16, w + 0.2, 0.26, 0.28)

    for op in layout.get("cliffOutposts", []):
        yaw = float(op.get("rotY", 0.0))
        ln = float(op.get("walkwayLen", 12.0))
        push_local(wood_boxes, op["pos"], yaw, 0.0, 0.0, 0.0, ln, 0.24, 2.6)
        col_steps = max(3, round(ln / 3.2))
        for ci in range(col_steps):
            lx = -ln * 0.44 + ((ci / (col_steps - 1)) * (ln * 0.88) if col_steps > 1 else 0.0)
            push_local(wood_boxes, op["pos"], yaw, lx, -2.85, 0.96, 0.34, 5.7, 0.34)
            push_local(wood_boxes, op["pos"], yaw, lx, -2.85, -0.96, 0.34, 5.7, 0.34)
            push_local(wood_boxes, op["pos"], yaw, lx, -1.35, -0.35, 0.24, 2.9, 0.24, (-0.52, 0.0, 0.0))
        push_local(steel_boxes, op["pos"], yaw, 0.0, 0.96, 1.18, ln, 0.08, 0.08)
        push_local(steel_boxes, op["pos"], yaw, 0.0, 0.50, 1.18, ln, 0.06, 0.06)
        post_steps = max(4, round(ln / 2.2))
        for pi in range(post_steps + 1):
            px = -ln * 0.48 + (pi / post_steps) * (ln * 0.96)
            push_local(steel_boxes, op["pos"], yaw, px, 0.49, 1.18, 0.07, 0.98, 0.07)
        push_local(dark_recess_boxes, op["pos"], yaw, 0.0, 1.30, -0.32, 3.2, 2.35, 2.1)
        push_local(adobe_boxes, op["pos"], yaw, 0.0, 1.52, -1.46, 4.2, 2.8, 0.36)
        push_local(adobe_boxes, op["pos"], yaw, -1.92, 1.52, -0.32, 0.36, 2.8, 2.6)
        push_local(adobe_boxes, op["pos"], yaw, 1.92, 1.52, -0.32, 0.36, 2.8, 2.6)
        push_local(adobe_boxes, op["pos"], yaw, -1.55, 1.52, 0.86, 1.10, 2.8, 0.34)
        push_local(adobe_boxes, op["pos"], yaw, 1.55, 1.52, 0.86, 1.10, 2.8, 0.34)
        push_local(adobe_boxes, op["pos"], yaw, 0.0, 2.48, 0.86, 2.2, 0.88, 0.34)
        push_local(adobe_boxes, op["pos"], yaw, 0.42, 0.62, 0.86, 1.25, 1.0, 0.34)
        push_local(adobe_boxes, op["pos"], yaw, 0.0, 3.04, -0.28, 4.55, 0.34, 3.05)
        for vx in (-1.5, -0.5, 0.5, 1.5):
            push_local(wood_boxes, op["pos"], yaw, vx, 2.94, -0.18, 0.16, 0.16, 3.65)

    camo_specs = (
        (-31.2, 8.95, -10.8, 4.2, 3.2, 0.10, 0.08),
        (-23.0, 8.90, 1.4, 3.6, 2.9, -0.09, -0.05),
        (5.7, 2.86, -2.7, 4.8, 4.0, 0.06, 0.04),
        (25.6, 10.15, -7.8, 4.8, 3.6, 0.08, -0.06),
    )
    camo_parts = []
    for ax, ay, az, aw, ad, tilt_x, tilt_z in camo_specs:
        pole_h = 2.55 if ay > 9.5 else 2.86 if ay < 4.0 else 1.55
        for sx in (-aw * 0.45, aw * 0.45):
            for sz in (-ad * 0.45, ad * 0.45):
                wood_boxes.append({"x0": ax + sx - 0.045, "x1": ax + sx + 0.045, "y0": ay - pole_h, "y1": ay, "z0": az + sz - 0.045, "z1": az + sz + 0.045})
        pl = _create_gltf_plane(aw, ad, seg_x=4, seg_y=4)
        pos = pl.positions.copy()
        vx_n = pos[:, 0] / (aw * 0.5)
        vy_n = pos[:, 1] / (ad * 0.5)
        pos[:, 2] = -0.26 * (1.0 - vx_n * vx_n) * (1.0 - vy_n * vy_n)
        nrm = _compute_smooth_normals(pos, pl.indices)
        camo_parts.append(transform_mesh(MeshData(pos, nrm, pl.uvs, pl.indices), translation=(ax, ay, az), rotation=(-math.pi * 0.5 + tilt_x, 0.0, tilt_z)))

    # Shared PBR materials
    mats = {
        "adobe": GLBMaterial("Desert_Adobe", 0xFFFFFF, metalness=0.0, roughness=1.0, base_color_png=tex.adobe_albedo, metallic_roughness_png=tex.adobe_mr, normal_png=tex.adobe_normal, normal_scale=1.25),
        "bunker": GLBMaterial("Desert_Bunker", 0xF4E4CF, metalness=0.03, roughness=1.0, base_color_png=tex.bunker_albedo, metallic_roughness_png=tex.bunker_mr, normal_png=tex.bunker_normal, normal_scale=1.28),
        "dirt": GLBMaterial("Desert_Dirt", 0xF4E4CE, metalness=0.0, roughness=1.0, base_color_png=tex.dirt_albedo, metallic_roughness_png=tex.dirt_mr, normal_png=tex.dirt_normal, normal_scale=1.25),
        "wood": GLBMaterial("Desert_Wood", 0xEAD8C0, metalness=0.0, roughness=1.0, base_color_png=tex.wood_albedo, metallic_roughness_png=tex.wood_mr, normal_png=tex.wood_normal, normal_scale=1.30),
        "steel": GLBMaterial("Desert_Steel", 0xFFFFFF, metalness=0.72, roughness=1.0, base_color_png=tex.steel_albedo, metallic_roughness_png=tex.steel_mr, normal_png=tex.steel_normal, normal_scale=1.15),
        "rock": GLBMaterial("Desert_Rock", 0xFFFFFF, metalness=0.0, roughness=1.0, base_color_png=tex.rock_albedo, metallic_roughness_png=tex.rock_mr, normal_png=tex.rock_normal, normal_scale=1.55),
        "grate": GLBMaterial("Desert_Grate", 0xFFFFFF, metalness=0.68, roughness=1.0, base_color_png=tex.grate_rgba, metallic_roughness_png=tex.grate_mr, normal_png=tex.grate_normal, alpha_mode="MASK", alpha_cutoff=0.42, double_sided=True),
        "camo": GLBMaterial("Desert_CamoNet", 0xFFFFFF, metalness=0.0, roughness=0.94, base_color_png=tex.camo_net_rgba, alpha_mode="MASK", alpha_cutoff=0.36, double_sided=True),
        "recess": GLBMaterial("Desert_DarkRecess", 0x160F0B, metalness=0.0, roughness=0.98),
        "concrete_prop": GLBMaterial("Desert_ConcreteProp", 0xF4F0E8, metalness=0.03, roughness=1.0, base_color_png=tex.bunker_albedo, metallic_roughness_png=tex.bunker_mr, normal_png=tex.bunker_normal, normal_scale=1.28),
        "concrete_dish": GLBMaterial("Desert_ConcreteDish", 0xDCD7CD, metalness=0.06, roughness=1.0, base_color_png=tex.bunker_albedo, metallic_roughness_png=tex.bunker_mr, normal_png=tex.bunker_normal, normal_scale=1.10, double_sided=True),
        "tower_roof": GLBMaterial("Desert_TowerRoof", 0x6B5C4D, metalness=0.35, roughness=1.0, base_color_png=tex.steel_albedo, metallic_roughness_png=tex.steel_mr, normal_png=tex.steel_normal, normal_scale=1.05),
    }

    static_nodes: list[GLBNode] = []
    for node_name, boxes_arr, mat, uv_scale, cast_s, recv_s, wall_w in (
        ("desert_adobe_village", adobe_boxes, mats["adobe"], 0.28, True, True, True),
        ("desert_concrete_bunker", bunker_boxes, mats["bunker"], 0.16, True, True, True),
        ("desert_south_rock_arches", rock_arch_boxes, mats["rock"], 0.16, True, True, False),
        ("desert_overpass_road_cap", sand_road_cap_boxes, mats["dirt"], 0.24, True, True, False),
        ("desert_wood_structures", wood_boxes, mats["wood"], 0.40, True, True, False),
        ("desert_steel_catwalk_frame", steel_boxes, mats["steel"], 0.45, True, True, False),
        ("desert_steel_catwalk_grates", grate_boxes, mats["grate"], 2.25, True, True, False),
        ("desert_arch_dark_recesses", dark_recess_boxes, mats["recess"], 0.50, False, False, False),
    ):
        m = _merge_boxes_world_uv(boxes_arr, uv_scale)
        if m is not None:
            ex: dict[str, Any] = {"castShadow": cast_s, "receiveShadow": recv_s}
            if wall_w:
                ex["wallWeathering"] = True
            static_nodes.append(GLBNode(node_name, mesh=m, material=mat, extras=ex))

    if camo_parts:
        static_nodes.append(
            GLBNode(
                "desert_camo_canopies",
                mesh=merge_meshes(camo_parts),
                material=mats["camo"],
                extras={"castShadow": True, "receiveShadow": True},
            )
        )

    return static_nodes, mats


def _collect_props_and_bvh(
    layout: dict[str, Any],
    des_tex: DesertTextures,
    mil_tex: Any,
    mats: dict[str, GLBMaterial],
) -> tuple[list[GLBNode], list[UnifiedInstancedBatch], dict[str, MeshData], list[UnifiedBvhInstance]]:
    shared_mat_table = {
        "DesertTower_Wood": mats["wood"], "DesertBridge_Wood": mats["wood"], "Desert_Wood": mats["wood"],
        "DesertJeep_Steel": mats["steel"], "DesertTower_Steel": mats["steel"], "DesertStair_Steel": mats["steel"],
        "DesertStair_Tread": mats["steel"], "DesertBridge_Cable": mats["steel"], "DesertRadar_Steel": mats["steel"],
        "DesertBarrier_Steel": mats["steel"], "DesertAmmo_Steel": mats["steel"], "Desert_Steel": mats["steel"],
        "DesertTower_Roof": mats["tower_roof"],
        "DesertRadar_Base": mats["concrete_prop"], "DesertBarrier_Concrete": mats["concrete_prop"], "Desert_Concrete": mats["concrete_prop"],
        "DesertRadar_Dish": mats["concrete_dish"],
        "DesertCliffButtress_Rock": mats["rock"], "DesertRockCluster_Rock": mats["rock"], "Desert_Sandstone": mats["rock"],
    }

    des_builders = {
        "desert_jeep": build_desert_jeep_nodes,
        "desert_watchtower": build_desert_watchtower_nodes,
        "desert_catwalk_stair": build_desert_catwalk_stair_nodes,
        "desert_suspension_bridge": build_desert_suspension_bridge_nodes,
        "desert_radar": build_desert_radar_nodes,
        "desert_cliff_buttress": build_desert_cliff_buttress_nodes,
        "desert_rock_cluster": build_desert_rock_cluster_nodes,
        "desert_jersey_barrier": build_desert_jersey_barrier_nodes,
        "desert_ammo_crate": build_desert_ammo_crate_nodes,
        "sandbag": build_desert_sandbag_nodes,
    }
    mil_builders = {
        "container": build_container_nodes,
        "wood_crate": build_wood_crate_nodes,
        "oil_barrel": build_oil_barrel_nodes,
        "barbed_wire": build_barbed_wire_nodes,
    }

    prototype_nodes: list[GLBNode] = []
    parts_by_asset: dict[str, list[GLBNode]] = {}
    bvh_proto_meshes: dict[str, MeshData] = {}
    bvh_assets = ("desert_jeep", "desert_watchtower", "desert_catwalk_stair", "desert_suspension_bridge")

    for asset, fn in des_builders.items():
        parts = list(fn(textures=des_tex))
        for p in parts:
            if p.material and p.material.name in shared_mat_table:
                p.material = shared_mat_table[p.material.name]
        prototype_nodes.extend(parts)
        parts_by_asset[asset] = parts
        if asset in bvh_assets:
            bvh_mesh = merge_meshes([p.mesh for p in parts if p.mesh is not None])
            bvh_proto_meshes[asset] = bvh_mesh
            prototype_nodes.append(GLBNode(name=asset, mesh=bvh_mesh, material=parts[0].material))

    for asset, fn in mil_builders.items():
        roots = fn(textures=mil_tex)
        prototype_nodes.extend(roots)
        parts_by_asset[asset] = list(roots[0].children) if roots[0].children else list(roots)

    by_asset: dict[str, list[dict[str, Any]]] = {a: [] for a in (*des_builders, *mil_builders)}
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
        mats_flat = _pack_matrices([(o["position"], (0.0, float(o.get("rotationY", 0.0)), 0.0), (1.0, 1.0, 1.0)) for o in objs])
        any_shadow = any(bool(o.get("castShadow", True)) for o in objs)
        for part in parts_by_asset[asset]:
            colors_flat = None
            if asset == "container" and part.name == "container_body":
                colors_flat = _pack_colors([_CONTAINER_PALETTE[int(o.get("colorVariant", 0)) % len(_CONTAINER_PALETTE)] for o in objs])
            elif asset == "oil_barrel":
                colors_flat = _pack_colors([_BARREL_PALETTE[int(o.get("colorVariant", 0)) % len(_BARREL_PALETTE)] for o in objs])
            batches.append(
                UnifiedInstancedBatch(
                    name=f"desert_inst_{asset}_{part.name}",
                    proto_node_name=part.name,
                    matrices_flat=mats_flat,
                    colors_flat=colors_flat,
                    cast_shadow=any_shadow and not bool(part.material and part.material.transparent),
                    receive_shadow=True,
                )
            )

    # Cliff buttresses & rock clusters (exact single-mesh batch names)
    cb_list = layout.get("cliffButtresses", [])
    if cb_list:
        batches.append(
            UnifiedInstancedBatch(
                name="desert_inst_cliff_buttresses",
                proto_node_name=parts_by_asset["desert_cliff_buttress"][0].name,
                matrices_flat=_pack_matrices([(cb["pos"], (0.0, float(cb.get("rotY", 0.0)), 0.0), cb.get("scale", (1.0, 1.0, 1.0))) for cb in cb_list]),
                colors_flat=_pack_colors([_ROCK_TINT_PALETTE[i % len(_ROCK_TINT_PALETTE)] for i in range(len(cb_list))]),
                cast_shadow=True,
                receive_shadow=True,
            )
        )

    rc_list = layout.get("rockClusters", [])
    if rc_list:
        hf = layout["heightfield"]
        rc_xs = np.array([float(rc["pos"][0]) for rc in rc_list], dtype=np.float64)
        rc_zs = np.array([float(rc["pos"][2]) for rc in rc_list], dtype=np.float64)
        rc_hs = _sample_heightfield_vec(hf, rc_xs, rc_zs)
        rc_entries = [
            ((float(rc["pos"][0]), min(float(rc["pos"][1]), float(rc_hs[i])) - 0.06, float(rc["pos"][2])), (0.0, float(rc.get("rotY", 0.0)), 0.0), rc.get("scale", (1.0, 1.0, 1.0)))
            for i, rc in enumerate(rc_list)
        ]
        batches.append(
            UnifiedInstancedBatch(
                name="desert_inst_rock_clusters",
                proto_node_name=parts_by_asset["desert_rock_cluster"][0].name,
                matrices_flat=_pack_matrices(rc_entries),
                colors_flat=_pack_colors([_ROCK_TINT_PALETTE[(i + 2) % len(_ROCK_TINT_PALETTE)] for i in range(len(rc_list))]),
                cast_shadow=False,
                receive_shadow=True,
            )
        )

    return prototype_nodes, batches, bvh_proto_meshes, bvh_instances


def _make_dodecahedron_pebble_mesh() -> MeshData:
    phi = (1.0 + math.sqrt(5.0)) * 0.5
    inv_p = 1.0 / phi
    raw_v = np.array(
        [
            [-1, -1, -1], [-1, -1, 1], [-1, 1, -1], [-1, 1, 1],
            [1, -1, -1], [1, -1, 1], [1, 1, -1], [1, 1, 1],
            [0, -inv_p, -phi], [0, -inv_p, phi], [0, inv_p, -phi], [0, inv_p, phi],
            [-inv_p, -phi, 0], [-inv_p, phi, 0], [inv_p, -phi, 0], [inv_p, phi, 0],
            [-phi, 0, -inv_p], [phi, 0, -inv_p], [-phi, 0, inv_p], [phi, 0, inv_p],
        ],
        dtype=np.float64,
    )
    raw_v = raw_v / np.linalg.norm(raw_v, axis=1, keepdims=True) * 0.26
    pent_faces = (
        (3, 11, 9, 1, 18), (3, 18, 16, 2, 13), (3, 13, 15, 7, 11),
        (7, 15, 6, 17, 19), (7, 19, 5, 9, 11), (1, 9, 5, 14, 12),
        (1, 12, 0, 16, 18), (0, 8, 10, 2, 16), (2, 10, 6, 15, 13),
        (6, 10, 8, 4, 17), (4, 14, 5, 19, 17), (0, 12, 14, 4, 8),
    )

    deformed = np.empty_like(raw_v)
    colors_v = np.empty_like(raw_v)
    for idx in range(len(raw_v)):
        vx, vy, vz = float(raw_v[idx, 0]), float(raw_v[idx, 1]), float(raw_v[idx, 2])
        key = (round(vx * 128) * 73856093) ^ (round(vy * 128) * 19349663) ^ (round(vz * 128) * 83492791)
        jx = 0.84 + 0.38 * _hash_det_scalar(key, 617)
        jy = 0.55 if vy < 0.0 else (0.78 + 0.34 * _hash_det_scalar(key, 619))
        jz = 0.84 + 0.38 * _hash_det_scalar(key, 623)
        deformed[idx] = (vx * jx, vy * jy, vz * jz)
        fs = 0.50 if vy < -0.05 else 0.80 if vy < 0.08 else 1.0
        colors_v[idx] = (fs, fs * 0.97, fs * 0.94)

    tris_idx: list[tuple[int, int, int]] = []
    for p0, p1, p2, p3, p4 in pent_faces:
        tris_idx.extend([(p0, p1, p2), (p0, p2, p3), (p0, p3, p4)])
    tri_arr = np.asarray(tris_idx, dtype=np.uint32)
    v_tris = deformed[tri_arr]
    fn = np.cross(v_tris[:, 1] - v_tris[:, 0], v_tris[:, 2] - v_tris[:, 0])
    flip = np.sum(fn * v_tris.mean(axis=1), axis=1) < 0.0
    if np.any(flip):
        tri_arr[flip, 1], tri_arr[flip, 2] = tri_arr[flip, 2].copy(), tri_arr[flip, 1].copy()
        v_tris = deformed[tri_arr]
        fn = np.cross(v_tris[:, 1] - v_tris[:, 0], v_tris[:, 2] - v_tris[:, 0])
    fn /= np.maximum(1e-8, np.linalg.norm(fn, axis=1, keepdims=True))

    pos = v_tris.reshape(-1, 3).astype(np.float32)
    col = colors_v[tri_arr].reshape(-1, 3).astype(np.float32)
    nrm = np.repeat(fn, 3, axis=0).astype(np.float32)
    return MeshData(pos, nrm, np.zeros((pos.shape[0], 2), dtype=np.float32), np.arange(pos.shape[0], dtype=np.uint32), col)


def _make_detail_textures() -> tuple[bytes, bytes, bytes, bytes]:
    """Synthesize dry scrub RGBA, AO strip gradient, radial contact AO, and soft dust sprite PNGs."""
    # 1. Dry desert scrub tuft (128x128 RGBA)
    scrub_img = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    sd = ImageDraw.Draw(scrub_img)
    for i in range(24):
        t = i / 23.0
        spread = (t - 0.5) * 2.1
        sx = 64.0 + (_hash_det_scalar(i, 301) - 0.5) * 18.0
        tx = 64.0 + spread * 48.0 + (_hash_det_scalar(i, 302) - 0.5) * 14.0
        ty = 20.0 + abs(spread) * 30.0 + _hash_det_scalar(i, 303) * 24.0
        cx = (sx + tx) * 0.5 + spread * 12.0
        cy = 74.0 + _hash_det_scalar(i, 304) * 18.0
        sh = _hash_det_scalar(i, 305)
        r, g, b = int(round(146 + sh * 42)), int(round(132 + sh * 38)), int(round(80 + sh * 26))
        pts = [
            ((1 - u) ** 2 * sx + 2 * (1 - u) * u * cx + u ** 2 * tx, (1 - u) ** 2 * 124.0 + 2 * (1 - u) * u * cy + u ** 2 * ty)
            for u in (0.0, 0.25, 0.5, 0.75, 1.0)
        ]
        sd.line(pts, fill=(r, g, b, 255), width=max(2, int(round(3.2 + _hash_det_scalar(i, 306) * 2.6))))
        for k in range(3):
            f = 0.45 + k * 0.22
            lx = (1 - f) ** 2 * sx + 2 * (1 - f) * f * cx + f ** 2 * tx + (4.0 if k % 2 else -4.0)
            ly = (1 - f) ** 2 * 124.0 + 2 * (1 - f) * f * cy + f ** 2 * ty
            sd.ellipse([lx - 4.5, ly - 2.2, lx + 4.5, ly + 2.2], fill=(min(255, r + 14), min(255, g + 12), min(255, b + 8), 255))

    # 2. Wall AO gradient (16x64)
    ys = np.linspace(0.0, 1.0, 64, dtype=np.float32)[:, None]
    ao_rgba = np.zeros((64, 16, 4), dtype=np.float32)
    ao_stops = ((0.0, (28, 15, 7, 0.72)), (0.32, (36, 20, 10, 0.36)), (0.70, (44, 24, 12, 0.10)), (1.0, (48, 28, 16, 0.0)))
    for idx in range(len(ao_stops) - 1):
        t0, c0 = ao_stops[idx]
        t1, c1 = ao_stops[idx + 1]
        mask = (ys >= t0) & (ys <= t1 if idx == len(ao_stops) - 2 else ys < t1)
        frac = np.clip((ys - t0) / max(1e-6, t1 - t0), 0.0, 1.0)
        for ch in range(3):
            ao_rgba[:, :, ch] = np.where(mask, c0[ch] + (c1[ch] - c0[ch]) * frac, ao_rgba[:, :, ch])
        ao_rgba[:, :, 3] = np.where(mask, (c0[3] + (c1[3] - c0[3]) * frac) * 255.0, ao_rgba[:, :, 3])

    def radial_png(size: int, r_div: float, r_off: float, stops: Sequence[tuple[float, tuple[int, int, int, float]]]) -> bytes:
        yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
        half = size * 0.5
        r = np.clip((np.hypot(xx - half, yy - half) - r_off) / r_div, 0.0, 1.0)
        rgba = np.zeros((size, size, 4), dtype=np.float32)
        for idx in range(len(stops) - 1):
            t0, c0 = stops[idx]
            t1, c1 = stops[idx + 1]
            mask = (r >= t0) & (r <= t1 if idx == len(stops) - 2 else r < t1)
            frac = np.clip((r - t0) / max(1e-6, t1 - t0), 0.0, 1.0)
            for ch in range(3):
                rgba[:, :, ch] = np.where(mask, c0[ch] + (c1[ch] - c0[ch]) * frac, rgba[:, :, ch])
            rgba[:, :, 3] = np.where(mask, (c0[3] + (c1[3] - c0[3]) * frac) * 255.0, rgba[:, :, 3])
        return _encode_png(np.clip(np.round(rgba), 0, 255).astype(np.uint8))

    radial_ao_png = radial_png(64, 27.0, 4.0, ((0.0, (22, 11, 5, 0.78)), (0.50, (26, 14, 6, 0.44)), (0.82, (36, 20, 10, 0.12)), (1.0, (44, 24, 12, 0.0))))
    dust_png = radial_png(64, 28.0, 2.0, ((0.0, (255, 224, 172, 0.85)), (0.40, (232, 180, 118, 0.42)), (0.76, (206, 144, 84, 0.12)), (1.0, (190, 128, 72, 0.0))))
    return (
        _encode_png(np.asarray(scrub_img, dtype=np.uint8)),
        _encode_png(np.clip(np.round(ao_rgba), 0, 255).astype(np.uint8)),
        radial_ao_png,
        dust_png,
    )


def _build_desert_details(
    layout: dict[str, Any],
    mats: dict[str, GLBMaterial],
) -> tuple[list[GLBNode], list[UnifiedInstancedBatch], list[GLBNode]]:
    hf = layout["heightfield"]
    half_pi = math.pi * 0.5
    scrub_png, ao_grad_png, radial_ao_png, dust_png = _make_detail_textures()

    proto_nodes: list[GLBNode] = []
    batches: list[UnifiedInstancedBatch] = []

    def add_batch(
        name: str,
        proto_name: str,
        mesh: MeshData,
        mat: GLBMaterial,
        entries: Sequence[tuple[Sequence[float], Sequence[float], Sequence[float]]],
        *,
        colors_hex: Sequence[int] | None = None,
        cast_shadow: bool = False,
        receive_shadow: bool = False,
        quality_role: str = "default",
        proto_extras: dict[str, Any] | None = None,
    ) -> None:
        if not entries:
            return
        proto_nodes.append(GLBNode(proto_name, mesh=mesh, material=mat, extras=proto_extras or {}))
        batches.append(
            UnifiedInstancedBatch(
                name=name,
                proto_node_name=proto_name,
                matrices_flat=_pack_matrices(entries),
                colors_flat=_pack_colors(colors_hex) if colors_hex is not None else None,
                cast_shadow=cast_shadow,
                receive_shadow=receive_shadow,
                quality_role=quality_role,
            )
        )

    # 1. Rim timber fences
    post_entries, rail_entries = [], []
    for rf in layout.get("rimFences", []):
        x0, z0 = float(rf["p0"][0]), float(rf["p0"][1])
        x1, z1 = float(rf["p1"][0]), float(rf["p1"][1])
        dx, dz = x1 - x0, z1 - z0
        ln = math.hypot(dx, dz)
        if ln < 0.8:
            continue
        yaw = math.atan2(dx, dz)
        segs = max(1, round(ln / 2.1))
        xs = np.linspace(x0, x1, segs + 1, dtype=np.float64)
        zs = np.linspace(z0, z1, segs + 1, dtype=np.float64)
        ys = _sample_heightfield_vec(hf, xs, zs)
        for i in range(segs + 1):
            tilt = (_hash_det_scalar(round(xs[i] * 7.0 + zs[i] * 13.0), 401) - 0.5) * 0.09
            post_entries.append(((float(xs[i]), float(ys[i]) + 0.52, float(zs[i])), (tilt, yaw, tilt * 0.6), (1.0, 1.0, 1.0)))
        for i in range(segs):
            mx, mz, my = 0.5 * (xs[i] + xs[i + 1]), 0.5 * (zs[i] + zs[i + 1]), 0.5 * (ys[i] + ys[i + 1])
            seg_len = math.hypot(xs[i + 1] - xs[i], zs[i + 1] - zs[i])
            pitch = -math.atan2(ys[i + 1] - ys[i], seg_len)
            rail_entries.append(((float(mx), float(my) + 0.84, float(mz)), (pitch, yaw, 0.0), (1.0, 1.0, seg_len + 0.08)))
            rail_entries.append(((float(mx), float(my) + 0.44, float(mz)), (pitch, yaw, 0.0), (1.0, 1.0, seg_len + 0.08)))

    add_batch("desert_fence_posts", "proto_desert_fence_post", create_box(0.11, 1.12, 0.11, uv_scale=0.5), mats["wood"], post_entries, cast_shadow=True, receive_shadow=True)
    add_batch("desert_fence_rails", "proto_desert_fence_rail", create_box(0.06, 0.11, 1.0, uv_scale=0.5), mats["wood"], rail_entries, cast_shadow=True, receive_shadow=True)

    # 2. Angular rubble pebbles (~260)
    pebble_entries, pebble_cols = [], []
    for i in range(340):
        if len(pebble_entries) >= 260:
            break
        band = i % 4
        if band == 0:
            ang = _hash_det_scalar(i, 711) * math.tau
            rad = 7.5 + _hash_det_scalar(i, 712) * 5.2
            rx, rz = math.cos(ang) * rad, math.sin(ang) * (rad * 0.88) - 1.0
        elif band == 1:
            rx, rz = -20.5 + _hash_det_scalar(i, 713) * 44.0, 21.2 + _hash_det_scalar(i, 714) * 9.8
        elif band == 2:
            side = i % 8
            if side < 2:
                rx, rz = -36.8 + _hash_det_scalar(i, 715) * 4.5, -28.0 + _hash_det_scalar(i, 716) * 56.0
            elif side < 4:
                rx, rz = 32.5 + _hash_det_scalar(i, 715) * 4.5, -28.0 + _hash_det_scalar(i, 716) * 56.0
            elif side < 6:
                rx, rz = -34.0 + _hash_det_scalar(i, 715) * 68.0, -30.5 + _hash_det_scalar(i, 716) * 8.5
            else:
                rx, rz = -28.0 + _hash_det_scalar(i, 715) * 56.0, 13.0 + _hash_det_scalar(i, 716) * 8.2
        else:
            rx, rz = -24.0 + _hash_det_scalar(i, 717) * 48.0, -26.5 + _hash_det_scalar(i, 718) * 46.0

        if (-36.5 < rx < -19.5 and -15.2 < rz < 14.8) or (21.2 < rx < 34.8 and -11.4 < rz < 9.6):
            continue
        ry = float(_sample_heightfield_vec(hf, np.array([rx]), np.array([rz]))[0])
        if ry > 9.5:
            continue
        sx, sy, sz = 0.62 + _hash_det_scalar(i, 721) * 1.12, 0.68 + _hash_det_scalar(i, 722) * 0.72, 0.62 + _hash_det_scalar(i, 723) * 1.12
        pebble_entries.append(((rx, ry + 0.08 * sy, rz), (_hash_det_scalar(i, 724) * 0.55, _hash_det_scalar(i, 725) * math.tau, _hash_det_scalar(i, 726) * 0.55), (sx, sy, sz)))
        pebble_cols.append(_STONE_PALETTE[i % len(_STONE_PALETTE)])

    add_batch("desert_rubble_pebbles", "proto_desert_pebble", _make_dodecahedron_pebble_mesh(), mats["rock"], pebble_entries, colors_hex=pebble_cols, receive_shadow=True, quality_role="pebbles")

    # 3. Dry desert scrub tufts
    p1 = transform_mesh(_create_gltf_plane(0.82, 0.62), translation=(0.0, 0.28, 0.0))
    tuft_mesh = merge_meshes([p1, transform_mesh(p1, rotation=(0.0, math.pi / 3.0, 0.0)), transform_mesh(p1, rotation=(0.0, 2.0 * math.pi / 3.0, 0.0))])
    spots: list[tuple[float, float]] = [
        (-19.5, 20.9), (-14.2, 20.8), (-3.8, 20.8), (4.4, 20.8), (13.2, 20.9), (19.5, 20.8),
        (-16.8, -14.6), (-8.8, -14.9), (8.8, -14.8), (16.5, -14.6),
        (-21.5, -24.0), (-10.5, -27.2), (10.8, -26.5), (20.5, -24.5),
        (-12.2, 10.6), (12.0, -9.8), (-11.8, -10.8), (11.8, 9.6),
        (-25.2, 21.8), (-22.4, 18.2), (23.0, 18.6), (31.2, 24.5), (32.2, 18.8),
        (-36.2, -14.2), (-36.2, 14.8), (36.2, -12.0), (36.2, 11.2),
    ]
    for i in range(42):
        if i % 2 == 0:
            sx = -35.0 + _hash_det_scalar(i, 831) * 70.0
            sz = (-30.5 + _hash_det_scalar(i, 832) * 3.8) if i % 4 == 0 else (28.8 + _hash_det_scalar(i, 832) * 3.8)
        else:
            sx = (-38.0 + _hash_det_scalar(i, 833) * 3.0) if i % 4 == 1 else (35.0 + _hash_det_scalar(i, 833) * 3.0)
            sz = -26.0 + _hash_det_scalar(i, 834) * 52.0
        spots.append((sx, sz))

    s_xs = np.array([p[0] for p in spots], dtype=np.float64)
    s_zs = np.array([p[1] for p in spots], dtype=np.float64)
    s_ys = _sample_heightfield_vec(hf, s_xs, s_zs)
    scrub_entries = []
    for i, (sx, sz) in enumerate(spots):
        sc = 0.68 + _hash_det_scalar(i, 811) * 0.72
        scrub_entries.append(((sx, float(s_ys[i]) - 0.03, sz), ((_hash_det_scalar(i, 813) - 0.5) * 0.14, _hash_det_scalar(i, 812) * math.tau, (_hash_det_scalar(i, 814) - 0.5) * 0.14), (sc, sc * (0.85 + _hash_det_scalar(i, 815) * 0.35), sc)))
    add_batch(
        "desert_scrub_tufts",
        "proto_desert_scrub",
        tuft_mesh,
        GLBMaterial("Desert_Scrub", 0xD8CCA0, roughness=0.96, metalness=0.0, alpha_mode="MASK", alpha_cutoff=0.34, double_sided=True, base_color_png=scrub_png),
        scrub_entries,
        colors_hex=[_SCRUB_PALETTE[i % len(_SCRUB_PALETTE)] for i in range(len(spots))],
        receive_shadow=True,
        quality_role="scrub",
    )

    # 4. Wall & prop contact AO strips/ovals
    strip_entries = []

    def push_wall_foot(w: dict[str, Any], floor_y: float) -> None:
        if abs(float(w.get("y0", 0.0)) - floor_y) > 0.35:
            return
        sx, sz = w["x1"] - w["x0"], w["z1"] - w["z0"]
        cx, cz = 0.5 * (w["x0"] + w["x1"]), 0.5 * (w["z0"] + w["z1"])
        if sx >= sz:
            strip_entries.append(((cx, floor_y + 0.026, w["z0"] - 0.42), (-half_pi, 0.0, math.pi), (sx + 0.35, 0.96, 1.0)))
            strip_entries.append(((cx, floor_y + 0.026, w["z1"] + 0.42), (-half_pi, 0.0, 0.0), (sx + 0.35, 0.96, 1.0)))
        else:
            strip_entries.append(((w["x0"] - 0.42, floor_y + 0.026, cz), (-half_pi, 0.0, -half_pi), (sz + 0.35, 0.96, 1.0)))
            strip_entries.append(((w["x1"] + 0.42, floor_y + 0.026, cz), (-half_pi, 0.0, half_pi), (sz + 0.35, 0.96, 1.0)))

    for w in layout.get("adobeWalls", []):
        push_wall_foot(w, 4.2)
    for w in layout.get("bunkerWalls", []):
        push_wall_foot(w, 4.2)
        push_wall_foot(w, 7.6)
    for arch in layout.get("rockArches", []):
        cx, ln = 0.5 * (arch["x0"] + arch["x1"]), arch["x1"] - arch["x0"]
        strip_entries.append(((cx, 0.03, arch["tunnelZ0"] + 0.65), (-half_pi, 0.0, 0.0), (ln + 0.6, 1.55, 1.0)))
        strip_entries.append(((cx, 0.03, arch["tunnelZ1"] - 0.65), (-half_pi, 0.0, math.pi), (ln + 0.6, 1.55, 1.0)))
    for rf in layout.get("rimFences", []):
        x0, z0 = float(rf["p0"][0]), float(rf["p0"][1])
        x1, z1 = float(rf["p1"][0]), float(rf["p1"][1])
        ln = math.hypot(x1 - x0, z1 - z0)
        if ln < 0.6:
            continue
        fy = min(float(_sample_heightfield_vec(hf, np.array([x0, x1]), np.array([z0, z1])).min()), 4.2)
        strip_entries.append(((0.5 * (x0 + x1), fy + 0.025, 0.5 * (z0 + z1)), (-half_pi, 0.0, -math.atan2(x1 - x0, z1 - z0)), (0.58, ln + 0.25, 1.0)))

    unit_plane = _create_gltf_plane(1.0, 1.0)
    add_batch(
        "desert_wall_contact_ao",
        "proto_desert_wall_ao",
        unit_plane,
        GLBMaterial("Desert_WallAO", 0xFFFFFF, base_color_png=ao_grad_png, transparent=True, opacity=0.86, double_sided=True, unlit=True),
        strip_entries,
        quality_role="details",
        proto_extras={"depthWrite": False, "polygonOffset": -2},
    )

    oval_scales = {
        "container": (8.0, 4.0, 0.026), "desert_jeep": (3.0, 5.1, 0.026),
        "desert_jersey_barrier": (3.4, 1.55, 0.024), "desert_ammo_crate": (1.95, 1.45, 0.024),
        "sandbag": (3.10, 1.65, 0.024), "wood_crate": (1.85, 1.85, 0.024), "oil_barrel": (1.15, 1.15, 0.024),
    }
    oval_entries = []
    for obj in layout["objects"]:
        sc = oval_scales.get(obj["asset"])
        if sc is None:
            continue
        px, py, pz = obj["position"]
        yaw = 0.0 if obj["asset"] == "oil_barrel" else float(obj.get("rotationY", 0.0))
        oval_entries.append(((px, py + sc[2], pz), (-half_pi, 0.0, -yaw), (sc[0], sc[1], 1.0)))
    for rc in layout.get("rockClusters", []):
        rx, raw_y, rz = float(rc["pos"][0]), float(rc["pos"][1]), float(rc["pos"][2])
        ry = min(raw_y, float(_sample_heightfield_vec(hf, np.array([rx]), np.array([rz]))[0]))
        sc_r = rc.get("scale", (1.0, 1.0, 1.0))
        oval_entries.append(((rx, ry + 0.025, rz), (-half_pi, 0.0, -float(rc.get("rotY", 0.0))), (3.4 * float(sc_r[0]), 2.8 * float(sc_r[2]), 1.0)))

    add_batch(
        "desert_prop_contact_ao",
        "proto_desert_prop_ao",
        unit_plane,
        GLBMaterial("Desert_PropAO", 0xFFFFFF, base_color_png=radial_ao_png, transparent=True, opacity=0.92, unlit=True),
        oval_entries,
        quality_role="details",
        proto_extras={"depthWrite": False, "polygonOffset": -2},
    )

    carrier_quad = _create_gltf_plane(0.05, 0.05)
    dust_carriers = [
        GLBNode("tex_desert_dust_sprite", mesh=carrier_quad, material=GLBMaterial("desert_dust_sprite", 0xFFFFFF, base_color_png=dust_png)),
    ]
    return proto_nodes, batches, dust_carriers


def build_unified_desert_glb(
    tex_size: int = 256,
    surface_size: int = 512,
    seed: int = 909,
) -> bytes:
    """Build self-contained unified map_desert.glb with Horizon AO terrain, masks, 8 PBR sets, props, and BVHs."""
    _validate_pow2("tex_size", tex_size)
    _validate_pow2("surface_size", surface_size)

    layout = build_desert_layout()
    colliders = build_desert_colliders(layout)
    hf = layout["heightfield"]
    des_tex = build_desert_textures(tex_size=tex_size, seed=seed, surface_size=surface_size)
    mil_tex = build_military_textures(tex_size=tex_size, seed=101)
    dmask_rgb, dmask_strata = _bake_desert_mask_pngs(hf, size=256)

    terrain_mesh, mesa_mesh = _build_terrain_and_mesa_meshes(hf)
    terrain_mat = GLBMaterial(
        "Desert_Terrain",
        0xFFFFFF,
        metalness=0.0,
        roughness=1.0,
        base_color_png=des_tex.sand_albedo,
        metallic_roughness_png=des_tex.sand_mr,
        normal_png=des_tex.sand_normal,
        normal_scale=1.32,
    )
    terrain_nodes = [
        GLBNode("desert_canyon_terrain", mesh=terrain_mesh, material=terrain_mat, extras={"castShadow": True, "receiveShadow": True, "isDesertTerrain": True}),
        GLBNode("desert_outer_mesa_skirt", mesh=mesa_mesh, material=terrain_mat, extras={"castShadow": False, "receiveShadow": True, "isDesertTerrain": True}),
    ]

    arch_nodes, mats = _build_static_architecture(layout, colliders, des_tex)
    prop_protos, prop_batches, bvh_proto_meshes, bvh_instances = _collect_props_and_bvh(layout, des_tex, mil_tex, mats)
    det_protos, det_batches, det_carriers = _build_desert_details(layout, mats)

    carrier_quad = _create_gltf_plane(0.05, 0.05)
    pbr_surface_sets = (
        ("desert_sand", des_tex.sand_albedo, des_tex.sand_mr, des_tex.sand_normal),
        ("desert_dirt", des_tex.dirt_albedo, des_tex.dirt_mr, des_tex.dirt_normal),
        ("desert_gravel", des_tex.gravel_albedo, des_tex.gravel_mr, des_tex.gravel_normal),
        ("desert_rock", des_tex.rock_albedo, des_tex.rock_mr, des_tex.rock_normal),
        ("desert_adobe", des_tex.adobe_albedo, des_tex.adobe_mr, des_tex.adobe_normal),
        ("desert_bunker", des_tex.bunker_albedo, des_tex.bunker_mr, des_tex.bunker_normal),
        ("desert_wood", des_tex.wood_albedo, des_tex.wood_mr, des_tex.wood_normal),
        ("desert_steel", des_tex.steel_albedo, des_tex.steel_mr, des_tex.steel_normal),
    )
    texture_carrier_nodes = [
        GLBNode(
            f"tex_{name}",
            mesh=carrier_quad,
            material=GLBMaterial(name, 0xFFFFFF, base_color_png=alb, metallic_roughness_png=mr, normal_png=nrm),
        )
        for name, alb, mr, nrm in pbr_surface_sets
    ] + [
        GLBNode("tex_desertMask", mesh=carrier_quad, material=GLBMaterial("desertMask", 0xFFFFFF, base_color_png=dmask_rgb)),
        GLBNode("tex_desertMaskStrata", mesh=carrier_quad, material=GLBMaterial("desertMaskStrata", 0xFFFFFF, base_color_png=dmask_strata)),
        *det_carriers,
    ]

    map_meta: dict[str, Any] = {
        "fogColor": _DESERT_FOG_HEX,
        "fogDensity": 0.0080,
        "fogDensityByQuality": {"low": 0.0088, "medium": 0.0080, "high": 0.0074},
        "bounds": layout["bounds"],
        "maskBounds": [float(hf["minX"]), float(hf["minZ"]), float(hf["maxX"] - hf["minX"]), float(hf["maxZ"] - hf["minZ"])],
        "isRainy": False,
        "shadowLightCount": 1,
        "spawns": layout["spawns"],
        "sunPos": {"x": _DESERT_SUN_POS[0], "y": _DESERT_SUN_POS[1], "z": _DESERT_SUN_POS[2]},
        "batchStyles": {
            "depthWriteFalse": ["desert_wall_contact_ao", "desert_prop_contact_ao"],
            "polygonOffset": ["desert_wall_contact_ao", "desert_prop_contact_ao"],
        },
        "pitDust": {
            "motes": {"count": 240, "medCount": 170, "color": 0xE6B478, "size": 0.19, "opacity": 0.28, "seed": 921},
            "puffs": {"count": 12, "color": 0xDFB27C, "size": 9.2, "opacity": 0.085, "seed": 951},
        },
        "lights": {
            "hemi": {"sky": 0x88B6E2, "ground": 0xB06A34, "intensity": 0.66},
            "dir": {"color": 0xFFE8BE, "intensity": 3.15, "pos": list(_DESERT_SUN_POS), "near": 8.0, "far": 210.0, "bias": -0.00035, "normalBias": 0.016},
        },
    }

    return assemble_unified_map_glb(
        map_id="desert",
        static_nodes=[*terrain_nodes, *arch_nodes],
        prototype_nodes=[*prop_protos, *det_protos],
        instanced_batches=[*prop_batches, *det_batches],
        bvh_proto_meshes=bvh_proto_meshes,
        bvh_instances=bvh_instances,
        map_meta=map_meta,
        texture_carrier_nodes=texture_carrier_nodes,
    )
