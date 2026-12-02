"""Unified single-GLB builder for Khu Quân Sự Cũ ("Military Base")."""

from __future__ import annotations

import math
from typing import Any, Sequence

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from model.core import (
    GLBMaterial,
    GLBNode,
    MeshData,
    create_box,
    create_cylinder,
    create_plane,
    create_tube_along_curve,
    merge_meshes,
    transform_mesh,
)
from model.core.geometry import _rotation_matrix_xyz

from .container import build_container_nodes
from .layout_spec import MILITARY_BOUNDS, build_military_layout
from .props import (
    build_barbed_wire_nodes,
    build_concrete_wall_nodes,
    build_fence_nodes,
    build_oil_barrel_nodes,
    build_sandbag_nodes,
    build_tire_stack_nodes,
    build_wood_crate_nodes,
    build_wood_pallet_nodes,
)
from .textures import MilitaryMapTextures, _encode_png, _make_mr_png, build_military_textures
from .unified_builder import UnifiedBvhInstance, UnifiedInstancedBatch, assemble_unified_map_glb
from .warehouse import build_warehouse_nodes
from .watchtower import build_watchtower_nodes
from .wrecked_truck import build_wrecked_truck_nodes

_MILITARY_FOG_HEX = 0xB8CAD9
_MILITARY_SUN_FOG_HEX = 0xEFE3CB
_SUN_POS = (-56.0, 38.0, 0.0)
_WORLD_MASK_HALF_X = 72.0
_WORLD_MASK_HALF_Z = 82.0
_CONTAINER_PALETTE = (0x86382B, 0x47573D, 0x384E5E)
_BARREL_PALETTE = (0x445438, 0x823426, 0x4B555D)
_GRASS_TINTS = (0x9EA37A, 0x8A9268, 0xB0A476, 0x7C845D)
_RUBBLE_PALETTE = (0x454038, 0x524B41, 0x39352F, 0x5A5246)
_PLANK_PALETTE = (0x6E5D4C, 0x5C5247, 0x645648, 0x524A42)
_BROADLEAF_PALETTE = (0x96A178, 0x88946D, 0xA39C70, 0x7E8B66, 0x978D65)
_PINE_PALETTE = (0x829975, 0x728A68, 0x8CA07D, 0x657D5D, 0x79916D)
_BUSH_PALETTE = (0x828C64, 0x748058, 0x928962, 0x677552, 0x857F59)
_BOULDER_PALETTE = (0x656864, 0x585C57, 0x73736A, 0x4F554F)


def _validate_pow2(name: str, value: int) -> None:
    if value < 64 or value > 1024 or (value & (value - 1)) != 0:
        raise ValueError(f"{name} must be a power of 2 in [64, 1024], got {value}")


def _smoothstep_arr(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / max(1e-6, edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _smoothstep_scalar(edge0: float, edge1: float, x: float) -> float:
    t = max(0.0, min(1.0, (x - edge0) / max(1e-6, edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def _hex_to_rgb_f32(hex_col: int) -> tuple[float, float, float]:
    return (
        ((hex_col >> 16) & 0xFF) / 255.0,
        ((hex_col >> 8) & 0xFF) / 255.0,
        (hex_col & 0xFF) / 255.0,
    )


def _pack_colors(hex_list: Sequence[int]) -> np.ndarray:
    if not hex_list:
        return np.zeros((0,), dtype=np.float32)
    arr = np.empty((len(hex_list), 3), dtype=np.float32)
    for i, hx in enumerate(hex_list):
        arr[i] = _hex_to_rgb_f32(hx)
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
    """Create XY plane with V flipped for glTF flipY=false upright PNG sampling."""
    if seg_x == 1 and seg_y == 1:
        p = create_plane(width, height)
        uv = p.uvs.copy()
        uv[:, 1] = 1.0 - uv[:, 1]
        return MeshData(positions=p.positions, normals=p.normals, uvs=uv, indices=p.indices)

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


def _make_unit_uv_box(width: float, height: float, depth: float) -> MeshData:
    """Centered box with upright [0,1] per-face UVs matching Three.js BoxGeometry & glTF flipY=false."""
    half = np.array([width * 0.5, height * 0.5, depth * 0.5], dtype=np.float32)
    faces = (
        ((1, 0, 0), (0, 0, -1), (0, 1, 0)),
        ((-1, 0, 0), (0, 0, 1), (0, 1, 0)),
        ((0, 1, 0), (1, 0, 0), (0, 0, -1)),
        ((0, -1, 0), (1, 0, 0), (0, 0, 1)),
        ((0, 0, 1), (1, 0, 0), (0, 1, 0)),
        ((0, 0, -1), (-1, 0, 0), (0, 1, 0)),
    )
    pos_l, nrm_l, uv_l, idx_l = [], [], [], []
    uv_quad = np.array([[0.0, 1.0], [1.0, 1.0], [1.0, 0.0], [0.0, 0.0]], dtype=np.float32)
    for fi, (n_t, u_t, v_t) in enumerate(faces):
        n = np.asarray(n_t, dtype=np.float32)
        u = np.asarray(u_t, dtype=np.float32)
        v = np.asarray(v_t, dtype=np.float32)
        corners = np.array([n - u - v, n + u - v, n + u + v, n - u + v], dtype=np.float32) * half
        pos_l.append(corners)
        nrm_l.append(np.tile(n, (4, 1)))
        uv_l.append(uv_quad)
        b = fi * 4
        idx_l.extend([b, b + 1, b + 2, b, b + 2, b + 3])
    return MeshData(
        positions=np.vstack(pos_l),
        normals=np.vstack(nrm_l),
        uvs=np.vstack(uv_l),
        indices=np.asarray(idx_l, dtype=np.uint32),
    )


def _make_octahedron(radius: float) -> MeshData:
    verts = np.array(
        [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]],
        dtype=np.float32,
    ) * float(radius)
    faces = np.array(
        [
            [0, 2, 4], [4, 2, 1], [1, 2, 5], [5, 2, 0],
            [4, 3, 0], [1, 3, 4], [5, 3, 1], [0, 3, 5],
        ],
        dtype=np.uint32,
    )
    pos = verts[faces.reshape(-1)]
    tris = pos.reshape(-1, 3, 3)
    fn = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    fn /= np.maximum(1e-8, np.linalg.norm(fn, axis=1, keepdims=True))
    nrm = np.repeat(fn, 3, axis=0).astype(np.float32)
    uv = np.zeros((pos.shape[0], 2), dtype=np.float32)
    idx = np.arange(pos.shape[0], dtype=np.uint32)
    return MeshData(positions=pos, normals=nrm, uvs=uv, indices=idx)


def _make_boulder_icosahedron() -> MeshData:
    t = (1.0 + math.sqrt(5.0)) * 0.5
    raw_v = np.array(
        [
            [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
            [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
            [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
        ],
        dtype=np.float64,
    )
    raw_v /= np.linalg.norm(raw_v, axis=1, keepdims=True)
    # Displace vertices matching military_environment.js:2114-2116
    k = 0.82 + 0.34 * np.abs(np.sin(raw_v[:, 0] * 3.1 + raw_v[:, 1] * 2.7 + raw_v[:, 2] * 4.3))
    disp_v = np.column_stack((raw_v[:, 0] * k, raw_v[:, 1] * k * 0.85, raw_v[:, 2] * k)).astype(np.float32)
    faces = np.array(
        [
            [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
            [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
            [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
            [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
        ],
        dtype=np.uint32,
    )
    pos = disp_v[faces.reshape(-1)]
    tris = pos.reshape(-1, 3, 3)
    fn = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    flip = np.sum(fn * tris.mean(axis=1), axis=1) < 0.0
    if np.any(flip):
        tris[flip, 1], tris[flip, 2] = tris[flip, 2].copy(), tris[flip, 1].copy()
        pos = tris.reshape(-1, 3)
        fn = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    fn /= np.maximum(1e-8, np.linalg.norm(fn, axis=1, keepdims=True))
    nrm = np.repeat(fn, 3, axis=0).astype(np.float32)
    return MeshData(positions=pos, normals=nrm, uvs=np.zeros((pos.shape[0], 2), dtype=np.float32), indices=np.arange(pos.shape[0], dtype=np.uint32))


def _hash2_scalar(ix: int, iz: int, seed: int = 0) -> float:
    n = (ix * 374761393 + iz * 668265263 + seed * 1442695041) & 0xFFFFFFFF
    n = (n * 1274126177) & 0xFFFFFFFF
    n ^= n >> 13
    n = (n * 1274126177) & 0xFFFFFFFF
    return ((n ^ (n >> 16)) & 0xFFFFFFFF) / 4294967295.0


def _value_noise2_scalar(x: float, z: float, seed: int = 0) -> float:
    ix = math.floor(x)
    iz = math.floor(z)
    fx = x - ix
    fz = z - iz
    ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0)
    uz = fz * fz * fz * (fz * (fz * 6.0 - 15.0) + 10.0)
    a = _hash2_scalar(ix, iz, seed)
    b = _hash2_scalar(ix + 1, iz, seed)
    c = _hash2_scalar(ix, iz + 1, seed)
    d = _hash2_scalar(ix + 1, iz + 1, seed)
    return (a * (1.0 - ux) + b * ux) * (1.0 - uz) + (c * (1.0 - ux) + d * ux) * uz


def _fbm2_norm_scalar(x: float, z: float, octaves: int = 4, seed: int = 0) -> float:
    px, pz = x, z
    acc = 0.0
    amp = 0.52
    norm = 0.0
    for i in range(octaves):
        acc += amp * _value_noise2_scalar(px, pz, seed + i * 17)
        norm += amp
        nx = 0.8 * px + 0.6 * pz
        nz = -0.6 * px + 0.8 * pz
        px = nx * 2.03 + 13.7
        pz = nz * 2.03 - 9.4
        amp *= 0.49
    return acc / max(1e-6, norm)


def _ridged_multifractal_scalar(x: float, z: float, octaves: int = 4, seed: int = 71) -> float:
    px, pz = x, z
    acc = 0.0
    amp = 0.56
    weight = 1.0
    norm = 0.0
    for i in range(octaves):
        n = _value_noise2_scalar(px, pz, seed + i * 29)
        sig = 1.0 - abs(n * 2.0 - 1.0)
        sig = sig * sig * weight
        weight = max(0.22, min(1.0, sig * 1.85))
        acc += sig * amp
        norm += amp
        nx = 0.78 * px - 0.62 * pz
        nz = 0.62 * px + 0.78 * pz
        px = nx * 2.11 + 19.1
        pz = nz * 2.11 + 7.3
        amp *= 0.48
    return acc / max(1e-6, norm)


def _hash2_vec(ix: np.ndarray, iz: np.ndarray, seed: int = 0) -> np.ndarray:
    with np.errstate(over="ignore"):
        base = (ix.astype(np.int64) * 374761393 + iz.astype(np.int64) * 668265263 + seed * 1442695041) & 0xFFFFFFFF
        n = ((base.astype(np.int32).astype(np.int64) * 1274126177) & 0xFFFFFFFF).astype(np.uint32)
        n2 = (n ^ (n >> np.uint32(13))).astype(np.int32).astype(np.int64)
        n3 = ((n2 * 1274126177) & 0xFFFFFFFF).astype(np.uint32)
        out = n3 ^ (n3 >> np.uint32(16))
    return out.astype(np.float64) / 4294967295.0


def _value_noise2_vec(x: np.ndarray, z: np.ndarray, seed: int = 0) -> np.ndarray:
    ix = np.floor(x).astype(np.int64)
    iz = np.floor(z).astype(np.int64)
    fx = x - ix
    fz = z - iz
    ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0)
    uz = fz * fz * fz * (fz * (fz * 6.0 - 15.0) + 10.0)
    a = _hash2_vec(ix, iz, seed)
    b = _hash2_vec(ix + 1, iz, seed)
    c = _hash2_vec(ix, iz + 1, seed)
    d = _hash2_vec(ix + 1, iz + 1, seed)
    return (a * (1.0 - ux) + b * ux) * (1.0 - uz) + (c * (1.0 - ux) + d * ux) * uz


def _fbm2_raw_vec(x: np.ndarray, z: np.ndarray, octaves: int = 4) -> np.ndarray:
    px, pz = np.broadcast_arrays(x, z)
    px, pz = px.copy(), pz.copy()
    val = np.zeros(px.shape, dtype=np.float64)
    amp = 0.52
    for _ in range(octaves):
        val += amp * _value_noise2_vec(px, pz, 0)
        nx = 0.8 * px + 0.6 * pz
        nz = -0.6 * px + 0.8 * pz
        px = nx * 2.04 + 17.3
        pz = nz * 2.04 + 9.2
        amp *= 0.48
    return val


def _fbm2_norm_vec(x: np.ndarray, z: np.ndarray, octaves: int = 4, seed: int = 0) -> np.ndarray:
    px, pz = np.broadcast_arrays(x, z)
    px, pz = px.copy(), pz.copy()
    acc = np.zeros(px.shape, dtype=np.float64)
    amp = 0.52
    norm = 0.0
    for i in range(octaves):
        acc += amp * _value_noise2_vec(px, pz, seed + i * 17)
        norm += amp
        nx = 0.8 * px + 0.6 * pz
        nz = -0.6 * px + 0.8 * pz
        px = nx * 2.03 + 13.7
        pz = nz * 2.03 - 9.4
        amp *= 0.49
    return acc / max(1e-6, norm)


def _ridged_multifractal_vec(x: np.ndarray, z: np.ndarray, octaves: int = 4, seed: int = 71) -> np.ndarray:
    px, pz = np.broadcast_arrays(x, z)
    px, pz = px.copy(), pz.copy()
    acc = np.zeros(px.shape, dtype=np.float64)
    amp = 0.56
    weight = np.ones(px.shape, dtype=np.float64)
    norm = 0.0
    for i in range(octaves):
        n = _value_noise2_vec(px, pz, seed + i * 29)
        sig = 1.0 - np.abs(n * 2.0 - 1.0)
        sig = sig * sig * weight
        weight = np.clip(sig * 1.85, 0.22, 1.0)
        acc += sig * amp
        norm += amp
        nx = 0.78 * px - 0.62 * pz
        nz = 0.62 * px + 0.78 * pz
        px = nx * 2.11 + 19.1
        pz = nz * 2.11 + 7.3
        amp *= 0.48
    return acc / max(1e-6, norm)


def _periodic_noise_grid(size: int, scale: float, period: int, seed_off: int, *, use_seed_mul: bool = False) -> np.ndarray:
    ix = np.arange(period, dtype=np.int64)[None, :]
    iy = np.arange(period, dtype=np.int64)[:, None]
    with np.errstate(over="ignore"):
        mul_seed = seed_off * 1442695041 if use_seed_mul else seed_off
        mix = (ix * 374761393 + iy * 668265263 + mul_seed) & 0xFFFFFFFF
        n = ((mix.astype(np.int32).astype(np.int64) * 1274126177) & 0xFFFFFFFF).astype(np.uint32)
        n2 = (n ^ (n >> np.uint32(13))).astype(np.int32).astype(np.int64)
        n3 = ((n2 * 1274126177) & 0xFFFFFFFF).astype(np.uint32)
        table = ((n3 ^ (n3 >> np.uint32(16))).astype(np.float64) / 4294967295.0).astype(np.float32)

    nx = (np.arange(size, dtype=np.float32) / size) * scale
    ny = (np.arange(size, dtype=np.float32) / size) * scale
    x0 = np.floor(nx).astype(np.int64) % period
    y0 = np.floor(ny).astype(np.int64) % period
    x1 = (x0 + 1) % period
    y1 = (y0 + 1) % period
    fx = (nx - np.floor(nx))[None, :]
    fy = (ny - np.floor(ny))[:, None]
    ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0)
    uy = fy * fy * fy * (fy * (fy * 6.0 - 15.0) + 10.0)
    a = table[np.ix_(y0, x0)]
    b = table[np.ix_(y0, x1)]
    c = table[np.ix_(y1, x0)]
    d = table[np.ix_(y1, x1)]
    return (a * (1.0 - ux) + b * ux) * (1.0 - uy) + (c * (1.0 - ux) + d * ux) * uy


def _periodic_worley_grid(size: int, cells: int, seed_off: int) -> np.ndarray:
    cx = np.arange(cells, dtype=np.int64)[None, :]
    cy = np.arange(cells, dtype=np.int64)[:, None]
    jx = _hash2_vec(cx, cy, seed_off) * 0.86 + 0.07
    jy = _hash2_vec(cx, cy, seed_off + 97) * 0.86 + 0.07

    u = (np.arange(size, dtype=np.float64) / size) * cells
    v = (np.arange(size, dtype=np.float64) / size) * cells
    gx = u[None, :]
    gy = v[:, None]
    ix = np.floor(gx).astype(np.int64)
    iy = np.floor(gy).astype(np.int64)
    min_d2 = np.full((size, size), 1e9, dtype=np.float64)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            wx = (ix + dx) % cells
            wy = (iy + dy) % cells
            px = (ix + dx) + jx[wy, wx] - gx
            py = (iy + dy) + jy[wy, wx] - gy
            d2 = px * px + py * py
            min_d2 = np.minimum(min_d2, d2)
    return np.clip(1.0 - np.sqrt(min_d2) * 1.08, 0.0, 1.0).astype(np.float32)


def _synthesize_concrete_and_masks(surface_size: int) -> tuple[bytes, bytes, bytes, bytes, bytes]:
    """Vectorized concrete PBR maps + split RGB worldMask / tireTrack PNGs (zero alpha loss)."""
    s = surface_size
    u = (np.arange(s, dtype=np.float32) / s)[None, :]
    v = (np.arange(s, dtype=np.float32) / s)[:, None]

    n1 = _periodic_noise_grid(s, 4.0, 4, 101)
    n2 = _periodic_noise_grid(s, 12.0, 12, 211)
    n3 = _periodic_noise_grid(s, 40.0, 40, 307)
    n4 = _periodic_noise_grid(s, 128.0, 128, 353)
    n2v = _periodic_noise_grid(s, 12.0, 12, 263)

    warp_u = (n2 - 0.5) * 0.012 + (n3 - 0.5) * 0.004
    warp_v = (n2v - 0.5) * 0.012
    du_joint = np.minimum(np.abs(((u + warp_u + 1.0) % 0.5) - 0.25), 0.25)
    dv_joint = np.minimum(np.abs(((v + warp_v + 1.0) % 0.5) - 0.25), 0.25)
    j_seam = np.maximum(
        1.0 - _smoothstep_arr(0.002, 0.009, np.abs(du_joint - 0.25)),
        1.0 - _smoothstep_arr(0.002, 0.009, np.abs(dv_joint - 0.25)),
    ) * (0.45 + 0.55 * n2)
    pebble = _smoothstep_arr(0.60, 0.84, n3 * 0.45 + n4 * 0.55)
    gravel_tint = n2 * 0.6 + n3 * 0.4
    heights = 0.24 * n1 + 0.26 * n2 + 0.28 * n3 + 0.22 * n4 + pebble * 0.12 - j_seam * 0.22

    base = 0.37 + (heights - 0.48) * 0.20 + (pebble - 0.2) * 0.06 - j_seam * 0.13
    albedo = np.stack([
        np.clip(np.round(base * (1.03 + gravel_tint * 0.04) * 255.0), 24, 182),
        np.clip(np.round(base * (0.99 + gravel_tint * 0.02) * 255.0), 24, 176),
        np.clip(np.round(base * (0.91 - gravel_tint * 0.03) * 255.0), 22, 165),
    ], axis=-1).astype(np.uint8)

    dx = (np.roll(heights, -1, axis=1) - np.roll(heights, 1, axis=1)) * 2.55
    dy = (np.roll(heights, -1, axis=0) - np.roll(heights, 1, axis=0)) * 2.55
    normal = np.stack([
        np.clip(np.round(128.0 - dx * 64.0), 0, 255),
        np.clip(np.round(128.0 - dy * 64.0), 0, 255),
        np.full((s, s), 255.0, dtype=np.float32),
    ], axis=-1).astype(np.uint8)

    rough_val = np.clip(np.round((0.90 - 0.08 * heights - 0.05 * pebble) * 255.0), 185, 246).astype(np.uint8)
    mr = np.full((s, s, 3), 255, dtype=np.uint8)
    mr[:, :, 1] = rough_val

    # World mask: R=dirtPatch, G=asphaltPatch, B=pField in RGB PNG; tireTrack in RGB PNG
    coords = np.linspace(-1.0, 1.0, s, dtype=np.float64)
    wx = coords[None, :] * _WORLD_MASK_HALF_X
    wz = coords[:, None] * _WORLD_MASK_HALF_Z
    macro_a = _fbm2_raw_vec(wx * 0.042, wz * 0.042, 3)
    macro_b = _fbm2_raw_vec(wx * 0.115 + 31.4, wz * 0.115 - 19.2, 3)
    dirt_patch = _smoothstep_arr(0.46, 0.72, macro_a)
    asphalt_patch = _smoothstep_arr(0.56, 0.76, macro_b) * (1.0 - dirt_patch * 0.7)
    in_wh = (wx > -27.2) & (wx < -16.8) & (np.abs(np.abs(wz) - 14.0) < 7.2)
    p_field = np.where(in_wh, 0.0, _fbm2_raw_vec(wx * 0.072, wz * 0.072, 4))

    road_center = -1.5 + np.sin(wz * 0.055) * 4.2
    dt1 = np.abs(wx - (road_center - 0.92))
    dt2 = np.abs(wx - (road_center + 0.92))
    tire_track = (
        np.maximum(1.0 - _smoothstep_arr(0.16, 0.42, dt1), 1.0 - _smoothstep_arr(0.16, 0.42, dt2))
        * _smoothstep_arr(-40.0, -32.0, wz)
        * (1.0 - _smoothstep_arr(32.0, 40.0, wz))
    )

    wmask_rgb = np.stack([
        np.clip(np.round(dirt_patch * 255.0), 0, 255),
        np.clip(np.round(asphalt_patch * 255.0), 0, 255),
        np.clip(np.round(p_field * 255.0), 0, 255),
    ], axis=-1).astype(np.uint8)
    tire_u8 = np.clip(np.round(tire_track * 255.0), 0, 255).astype(np.uint8)
    tire_rgb = np.repeat(tire_u8[:, :, None], 3, axis=2)

    return _encode_png(albedo), _encode_png(normal), _encode_png(mr), _encode_png(wmask_rgb), _encode_png(tire_rgb)


class _ScalarTerrainOps:
    hypot = staticmethod(math.hypot)
    atan2 = staticmethod(math.atan2)
    sin = staticmethod(math.sin)
    exp = staticmethod(math.exp)
    abs = staticmethod(abs)
    max_fn = staticmethod(max)
    min_fn = staticmethod(min)
    smoothstep = staticmethod(_smoothstep_scalar)
    fbm2_norm = staticmethod(_fbm2_norm_scalar)
    ridged = staticmethod(_ridged_multifractal_scalar)

    @staticmethod
    def clip(val: float, lo: float, hi: float) -> float:
        return lo if val < lo else (hi if val > hi else val)

    @staticmethod
    def where(cond: bool, a: float, b: float) -> float:
        return a if cond else b


class _VecTerrainOps:
    hypot = staticmethod(np.hypot)
    atan2 = staticmethod(np.arctan2)
    sin = staticmethod(np.sin)
    exp = staticmethod(np.exp)
    abs = staticmethod(np.abs)
    max_fn = staticmethod(np.maximum)
    min_fn = staticmethod(np.minimum)
    clip = staticmethod(np.clip)
    where = staticmethod(np.where)
    smoothstep = staticmethod(_smoothstep_arr)
    fbm2_norm = staticmethod(_fbm2_norm_vec)
    ridged = staticmethod(_ridged_multifractal_vec)


def _sample_military_terrain_height(x: Any, z: Any, max_x: float, max_z: float, *, scalar: bool = False) -> Any:
    ops = _ScalarTerrainOps if scalar else _VecTerrainOps
    if not scalar:
        x, z = np.broadcast_arrays(np.asarray(x, dtype=np.float64), np.asarray(z, dtype=np.float64))
    d_out = ops.hypot(ops.max_fn(0.0, ops.abs(x) - max_x), ops.max_fn(0.0, ops.abs(z) - max_z))
    inside = d_out <= 1.2

    def gauss_ang(ang: Any, center: float, width: float) -> Any:
        d = (ang - center + math.pi) % (2.0 * math.pi) - math.pi
        return ops.exp(-(d * d) / max(1e-4, width * width))

    r = ops.hypot(x, z)
    ang = ops.atan2(z, x)
    wx = x + (ops.fbm2_norm(x * 0.011 + 5.2, z * 0.011 - 3.8, 2, 13) - 0.5) * 32.0
    wz = z + (ops.fbm2_norm(x * 0.011 - 8.4, z * 0.011 + 6.1, 2, 31) - 0.5) * 32.0

    valley_carve = ops.clip(
        gauss_ang(ang, math.pi, 0.34) * 0.62
        + gauss_ang(ang, -0.35, 0.32) * 0.44
        + gauss_ang(ang, 1.48, 0.28) * 0.34,
        0.0,
        0.72,
    )

    nw_knoll = gauss_ang(ang, -2.18, 0.48) * ops.smoothstep(4.0, 26.0, d_out) * (1.0 - ops.smoothstep(52.0, 95.0, d_out))
    sw_hill = gauss_ang(ang, 2.26, 0.44) * ops.smoothstep(3.5, 24.0, d_out) * (1.0 - ops.smoothstep(50.0, 92.0, d_out))
    ne_hill = gauss_ang(ang, -0.95, 0.46) * ops.smoothstep(4.5, 28.0, d_out) * (1.0 - ops.smoothstep(56.0, 102.0, d_out))
    se_hill = gauss_ang(ang, 0.78, 0.46) * ops.smoothstep(4.5, 28.0, d_out) * (1.0 - ops.smoothstep(56.0, 102.0, d_out))

    foothill_blend = ops.smoothstep(1.2, 16.0, d_out)
    rolling = ops.fbm2_norm(wx * 0.022, wz * 0.022, 3, 41)
    gentle_berms = (rolling * 8.2 + nw_knoll * 11.5 + sw_hill * 10.2 + ne_hill * 9.6 + se_hill * 9.0) * foothill_blend
    foothill_h = gentle_berms * (1.0 - valley_carve * 0.58) - valley_carve * 1.4 * ops.smoothstep(10.0, 48.0, d_out)

    mid_ramp = ops.smoothstep(80.0, 185.0, r)
    mid_spine = ops.ridged(wx * 0.0095, wz * 0.0095, 4, 83)
    mid_sec = ops.ridged(wx * 0.020 + 14.0, wz * 0.020 - 11.0, 3, 127)
    massif_boost = (
        1.0
        + gauss_ang(ang, -2.42, 0.40) * 0.56
        + gauss_ang(ang, 2.46, 0.40) * 0.52
        + gauss_ang(ang, -1.55, 0.36) * 0.30
        + gauss_ang(ang, 0.55, 0.42) * 0.40
        + gauss_ang(ang, -0.82, 0.36) * 0.30
    )
    gully_phase = ang * 26.0 + ops.fbm2_norm(x * 0.018, z * 0.018, 2, 191) * 5.8
    gully_carve = ((0.5 + 0.5 * ops.sin(gully_phase)) ** 1.55) * (0.45 + 0.55 * mid_sec)
    gully_depth = gully_carve * 8.2 * ops.smoothstep(104.0, 168.0, r) * (1.0 - ops.smoothstep(232.0, 285.0, r))
    mid_base = (13.0 + mid_spine * 36.0 + mid_sec * 12.5) * massif_boost * (1.0 - valley_carve * 0.62)
    mid_h = ops.max_fn(0.0, mid_base - gully_depth) * mid_ramp

    far_ramp = ops.smoothstep(220.0, 318.0, r)
    far_spine = ops.ridged(wx * 0.0068 + 41.0, wz * 0.0068 - 27.0, 4, 223)
    far_peaks = (34.0 + far_spine * 48.0) * (
        0.84
        + gauss_ang(ang, math.pi, 0.40) * 0.24
        + gauss_ang(ang, -2.20, 0.34) * 0.36
        + gauss_ang(ang, 2.28, 0.34) * 0.34
        + gauss_ang(ang, -0.30, 0.38) * 0.26
    )
    far_h = far_peaks * far_ramp

    combined = -0.04 + (foothill_h + mid_h + far_h) * ops.smoothstep(1.2, 5.2, d_out)
    return ops.where(inside, -0.04, combined)


def _sample_military_terrain_height_vec(x: np.ndarray, z: np.ndarray, max_x: float, max_z: float) -> np.ndarray:
    return _sample_military_terrain_height(x, z, max_x, max_z, scalar=False)


def _sample_military_terrain_height_scalar(x: float, z: float, max_x: float, max_z: float) -> float:
    return float(_sample_military_terrain_height(x, z, max_x, max_z, scalar=True))


def _sample_terrain_slope_scalar(x: float, z: float, eps: float, max_x: float, max_z: float) -> float:
    hl = _sample_military_terrain_height_scalar(x - eps, z, max_x, max_z)
    hr = _sample_military_terrain_height_scalar(x + eps, z, max_x, max_z)
    hd = _sample_military_terrain_height_scalar(x, z - eps, max_x, max_z)
    hu = _sample_military_terrain_height_scalar(x, z + eps, max_x, max_z)
    dx = (hr - hl) / (2.0 * eps)
    dz = (hu - hd) / (2.0 * eps)
    ny = 1.0 / max(1e-6, math.sqrt(dx * dx + 1.0 + dz * dz))
    return max(0.0, min(1.0, 1.0 - ny))


def _sample_terrain_normal_and_slope_vec(
    x: np.ndarray,
    z: np.ndarray,
    eps: np.ndarray | float,
    max_x: float,
    max_z: float,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    hl = _sample_military_terrain_height_vec(x - eps, z, max_x, max_z)
    hr = _sample_military_terrain_height_vec(x + eps, z, max_x, max_z)
    hd = _sample_military_terrain_height_vec(x, z - eps, max_x, max_z)
    hu = _sample_military_terrain_height_vec(x, z + eps, max_x, max_z)
    dx = (hr - hl) / (2.0 * eps)
    dz = (hu - hd) / (2.0 * eps)
    inv_len = 1.0 / np.maximum(1e-6, np.sqrt(dx * dx + 1.0 + dz * dz))
    nx = -dx * inv_len
    ny = inv_len
    nz = -dz * inv_len
    return nx, ny, nz, np.clip(1.0 - ny, 0.0, 1.0)


def _build_polar_terrain_mesh(
    radial_stops: Sequence[float],
    ang_segs: int,
    max_x: float,
    max_z: float,
    sun_dir: tuple[float, float, float],
    *,
    inner_square_blend: bool = False,
    skirt_first_ring_drop: float = 0.0,
) -> MeshData:
    ring_count = len(radial_stops)
    cols = ang_segs + 1
    half_x = max_x - 0.8
    half_z = max_z - 0.8

    ri_idx = np.arange(ring_count, dtype=np.float64)[:, None]
    r_target = np.asarray(radial_stops, dtype=np.float64)[:, None]
    rect_factor = (1.0 - _smoothstep_arr(0.0, 4.0, ri_idx)) if inner_square_blend else np.zeros_like(ri_idx)
    skirt_drop = np.where(ri_idx == 0, skirt_first_ring_drop, 0.0)

    ang = (np.arange(cols, dtype=np.float64)[None, :] / ang_segs) * (2.0 * math.pi)
    cs = np.cos(ang)
    sn = np.sin(ang)
    scale_x = np.where(np.abs(cs) > 1e-5, half_x / np.maximum(1e-5, np.abs(cs)), 1e6)
    scale_z = np.where(np.abs(sn) > 1e-5, half_z / np.maximum(1e-5, np.abs(sn)), 1e6)
    r_rect = np.minimum(scale_x, scale_z)
    r = r_rect * rect_factor + np.maximum(r_rect, r_target) * (1.0 - rect_factor)

    x = cs * r
    z = sn * r
    y = _sample_military_terrain_height_vec(x, z, max_x, max_z) + skirt_drop
    eps = np.where(r > 130.0, 3.2, 1.8)
    nx, ny, nz, slope = _sample_terrain_normal_and_slope_vec(x, z, eps, max_x, max_z)

    e = np.where(r > 140.0, 6.5, 3.5)
    avg_n = 0.25 * (
        _sample_military_terrain_height_vec(x + e, z, max_x, max_z)
        + _sample_military_terrain_height_vec(x - e, z, max_x, max_z)
        + _sample_military_terrain_height_vec(x, z + e, max_x, max_z)
        + _sample_military_terrain_height_vec(x, z - e, max_x, max_z)
    )
    gully_ao = np.clip(0.88 + (y - avg_n) * 0.045, 0.46, 1.12)

    max_sample_r = np.where(np.hypot(x, z) <= 252.0, 255.0, 388.0)
    max_block = np.zeros_like(x)
    for d in (10.0, 22.0, 38.0, 56.0):
        sx = x + sun_dir[0] * d
        sz = z + sun_dir[2] * d
        in_range = np.hypot(sx, sz) <= max_sample_r
        ray_y = y + sun_dir[1] * d
        ter_y = _sample_military_terrain_height_vec(sx, sz, max_x, max_z)
        excess = ter_y - ray_y
        block = np.where(in_range & (excess > 0.0), np.clip(excess / (7.5 + d * 0.10), 0.0, 1.0), 0.0)
        max_block = np.maximum(max_block, block)
    sun_vis = np.where(y > 0.3, np.clip(1.0 - max_block * 0.68, 0.32, 1.0), 1.0)

    pos = np.column_stack((x.ravel(), y.ravel(), z.ravel())).astype(np.float32)
    nrm = np.column_stack((nx.ravel(), ny.ravel(), nz.ravel())).astype(np.float32)
    uv = np.column_stack((x.ravel() * 0.04, z.ravel() * 0.04)).astype(np.float32)
    terrain_data = np.column_stack((sun_vis.ravel(), gully_ao.ravel(), slope.ravel())).astype(np.float32)

    idx_list: list[int] = []
    for ri in range(ring_count - 1):
        for ai in range(ang_segs):
            a = ri * cols + ai
            b = a + 1
            c = (ri + 1) * cols + ai
            d = c + 1
            idx_list.extend([a, b, c, b, d, c])

    return MeshData(positions=pos, normals=nrm, uvs=uv, indices=np.asarray(idx_list, dtype=np.uint32), colors=terrain_data)


def _synthesize_environment_textures() -> tuple[bytes, bytes, bytes, bytes]:
    """Bake cloud noise (RGB+cirrus) and terrain detail (normal+strata+mottle) without alpha loss."""
    sz = 256
    w1 = _periodic_worley_grid(sz, 5, 19)
    w2 = _periodic_worley_grid(sz, 10, 43)
    p1 = _periodic_noise_grid(sz, 4.0, 4, 71, use_seed_mul=True)
    billow = np.clip(w1 * 0.56 + w2 * 0.28 + p1 * 0.24, 0.0, 1.0)

    e1 = _periodic_worley_grid(sz, 12, 107)
    e2 = _periodic_worley_grid(sz, 24, 151)
    erode = np.clip(e1 * 0.62 + e2 * 0.38, 0.0, 1.0)

    cov1 = _periodic_noise_grid(sz, 3.0, 3, 211, use_seed_mul=True)
    cov2 = _periodic_noise_grid(sz, 6.0, 6, 263, use_seed_mul=True)
    cov = np.clip(cov1 * 0.66 + cov2 * 0.34, 0.0, 1.0)

    # Anisotropic wispy cirrus (6x16, 14x32): sample periodic noise along non-square scales
    cir1 = _periodic_noise_grid(sz, 16.0, 16, 317, use_seed_mul=True)
    cir2 = _periodic_noise_grid(sz, 32.0, 32, 389, use_seed_mul=True)
    cirrus = np.clip(cir1 * 0.58 + cir2 * 0.42, 0.0, 1.0)

    cloud_rgb = np.stack([
        np.round(billow * 255.0),
        np.round(erode * 255.0),
        np.round(cov * 255.0),
    ], axis=-1).astype(np.uint8)
    cirrus_u8 = np.round(cirrus * 255.0).astype(np.uint8)
    cirrus_rgb = np.repeat(cirrus_u8[:, :, None], 3, axis=2)

    u = (np.arange(sz, dtype=np.float32) / sz)[None, :]
    v = (np.arange(sz, dtype=np.float32) / sz)[:, None]
    dn1 = _periodic_noise_grid(sz, 6.0, 6, 401, use_seed_mul=True)
    dn2 = _periodic_noise_grid(sz, 16.0, 16, 463, use_seed_mul=True)
    dn3 = _periodic_noise_grid(sz, 40.0, 40, 521, use_seed_mul=True)
    rock_ridge = 1.0 - np.abs(dn2 * 2.0 - 1.0)
    strata_w = 0.5 + 0.5 * np.sin((u * 3.0 + v * 7.0 + dn1 * 1.45) * (2.0 * math.pi))
    h_arr = np.clip(dn1 * 0.30 + rock_ridge * 0.38 + dn3 * 0.22 + strata_w * 0.16, 0.0, 1.0)
    strata_arr = np.clip(strata_w * 0.65 + rock_ridge * 0.35, 0.0, 1.0)
    canopy_arr = np.clip(
        _periodic_worley_grid(sz, 14, 607) * 0.55 + _periodic_noise_grid(sz, 28.0, 28, 661, use_seed_mul=True) * 0.45,
        0.0,
        1.0,
    )
    ddx = (np.roll(h_arr, -1, axis=1) - np.roll(h_arr, 1, axis=1)) * 2.6
    ddy = (np.roll(h_arr, -1, axis=0) - np.roll(h_arr, 1, axis=0)) * 2.6
    detail_rgb = np.stack([
        np.clip(np.round((0.5 - ddx * 0.42) * 255.0), 0, 255),
        np.clip(np.round((0.5 - ddy * 0.42) * 255.0), 0, 255),
        np.clip(np.round(strata_arr * 255.0), 0, 255),
    ], axis=-1).astype(np.uint8)
    mottle_u8 = np.clip(np.round(canopy_arr * 255.0), 0, 255).astype(np.uint8)
    mottle_rgb = np.repeat(mottle_u8[:, :, None], 3, axis=2)

    return _encode_png(cloud_rgb), _encode_png(cirrus_rgb), _encode_png(detail_rgb), _encode_png(mottle_rgb)


def _fix_alpha_bleed(img: Image.Image, fill_rgb: tuple[int, int, int]) -> bytes:
    arr = np.asarray(img, dtype=np.uint8).copy()
    mask = arr[:, :, 3] < 22
    arr[mask, 0] = fill_rgb[0]
    arr[mask, 1] = fill_rgb[1]
    arr[mask, 2] = fill_rgb[2]
    return _encode_png(arr)


def _make_broadleaf_card_png() -> bytes:
    img = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    s = 882211

    def rnd() -> float:
        nonlocal s
        s = (s * 16807) % 2147483647
        return s / 2147483647.0

    for t in range(7):
        ang = (t / 7.0) * (2.0 * math.pi) + (rnd() - 0.5) * 0.4
        ln = 54.0 + rnd() * 38.0
        draw.line([(128, 134), (128 + math.cos(ang) * ln, 128 + math.sin(ang) * ln)], fill=(60, 51, 38, 255), width=3)

    shades = [(45, 57, 34, 255), (55, 70, 41, 255), (66, 81, 48, 255), (79, 92, 53, 255), (95, 99, 57, 255), (108, 103, 61, 255), (36, 48, 28, 255)]
    for _ in range(250):
        r_dist = (rnd() ** 0.62) * 96.0
        theta = rnd() * (2.0 * math.pi)
        lx = 128.0 + math.cos(theta) * r_dist
        ly = 128.0 + math.sin(theta) * r_dist
        w_leaf = 7.5 + rnd() * 8.5
        h_leaf = 3.4 + rnd() * 3.8
        rot = theta + (rnd() - 0.5) * 1.4
        idx = min(5, int(2 + rnd() * 4)) if (ly < 118.0 and r_dist > 34.0) else int(rnd() * 5)
        cs, sn = math.cos(rot), math.sin(rot)
        pts = [
            (lx - w_leaf * cs, ly - w_leaf * sn),
            (lx + h_leaf * 0.9 * sn, ly - h_leaf * 0.9 * cs),
            (lx + w_leaf * cs, ly + w_leaf * sn),
            (lx - h_leaf * 0.9 * sn, ly + h_leaf * 0.9 * cs),
        ]
        draw.polygon(pts, fill=shades[idx])
    return _fix_alpha_bleed(img, (56, 70, 42))


def _make_pine_bough_card_png() -> bytes:
    img = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    s = 553319

    def rnd() -> float:
        nonlocal s
        s = (s * 16807) % 2147483647
        return s / 2147483647.0

    cols = [(27, 43, 26, 255), (35, 54, 33, 255), (44, 65, 40, 255), (54, 77, 47, 255), (22, 36, 21, 255), (67, 88, 53, 255)]
    for b in range(11):
        b_ang = (b / 11.0) * (2.0 * math.pi) + (rnd() - 0.5) * 0.25
        b_len = 84.0 + rnd() * 32.0
        draw.line([(128, 128), (128 + math.cos(b_ang) * b_len, 128 + math.sin(b_ang) * b_len)], fill=(51, 41, 30, 255), width=3)
        for n in range(44):
            frac = 0.10 + (n / 44.0) * 0.90
            bx = 128.0 + math.cos(b_ang) * b_len * frac
            by = 128.0 + math.sin(b_ang) * b_len * frac
            side = 1.0 if n % 2 == 0 else -1.0
            n_ang = b_ang + side * (0.45 + rnd() * 0.62)
            n_len = (16.0 + rnd() * 16.0) * (1.2 - frac * 0.42)
            draw.line(
                [(bx, by), (bx + math.cos(n_ang) * n_len, by + math.sin(n_ang) * n_len)],
                fill=cols[int(rnd() * len(cols))],
                width=max(2, int(round(2.8 + rnd() * 1.8))),
            )
    return _fix_alpha_bleed(img, (36, 52, 32))


def _make_full_conifer_billboard_png() -> bytes:
    img = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    s = 771129

    def rnd() -> float:
        nonlocal s
        s = (s * 16807) % 2147483647
        return s / 2147483647.0

    dark_shades = [(18, 31, 19, 255), (24, 40, 24, 255), (31, 50, 30, 255)]
    mid_shades = [(37, 58, 35, 255), (45, 69, 42, 255), (53, 78, 47, 255)]
    lit_shades = [(63, 89, 53, 255), (74, 100, 60, 255)]

    def draw_spruce(cx_c: float, base_y: float, top_y: float, max_span: float) -> None:
        draw.polygon([(cx_c - 5, base_y), (cx_c + 5, base_y), (cx_c + 2, top_y + 26), (cx_c - 2, top_y + 26)], fill=(43, 34, 26, 255))
        height = base_y - top_y
        tiers = 13
        for tier in range(tiers):
            t = tier / (tiers - 1)
            y_base = base_y - 12.0 - t * (height - 18.0)
            half_span = (1.0 - (t ** 1.15)) * max_span + 6.0
            tufts = max(4, int(round((1.0 - t * 0.58) * 14)))
            for k in range(tufts):
                u = 0.0 if tufts == 1 else (k / (tufts - 1)) * 2.0 - 1.0
                droop = abs(u) * (12.0 * (1.0 - t * 0.6))
                cx = cx_c + u * half_span + (rnd() - 0.5) * 9.0
                cy = y_base + droop + (rnd() - 0.5) * 6.0
                rx = (10.0 + rnd() * 10.0) * (1.0 - t * 0.40)
                ry = (7.0 + rnd() * 7.0) * (1.0 - t * 0.36)
                if t > 0.45 and rnd() > 0.55:
                    col = lit_shades[int(rnd() * len(lit_shades))]
                elif t > 0.18 and rnd() > 0.35:
                    col = mid_shades[int(rnd() * len(mid_shades))]
                else:
                    col = dark_shades[int(rnd() * len(dark_shades))]
                draw.polygon([(cx - rx, cy + ry * 0.55), (cx, cy - ry), (cx + rx, cy + ry * 0.55), (cx, cy + ry * 0.85)], fill=col)
        draw.polygon([(cx_c, top_y), (cx_c + 8, top_y + 24), (cx_c - 8, top_y + 24)], fill=(45, 68, 41, 255))

    draw_spruce(72, 252, 62, 54)
    draw_spruce(184, 252, 74, 52)
    draw_spruce(128, 254, 14, 66)
    return _fix_alpha_bleed(img, (28, 44, 26))


def _make_full_broadleaf_billboard_png() -> bytes:
    img = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    s = 612397

    def rnd() -> float:
        nonlocal s
        s = (s * 16807) % 2147483647
        return s / 2147483647.0

    draw.polygon([(118, 254), (138, 254), (133, 140), (123, 140)], fill=(60, 48, 36, 255))
    cols = [(43, 56, 34, 255), (53, 68, 40, 255), (67, 82, 49, 255), (81, 94, 55, 255), (96, 104, 60, 255), (35, 46, 27, 255)]
    for lx, ly, rx, ry in ((128, 92, 68, 56), (82, 118, 48, 42), (172, 114, 48, 44), (128, 58, 50, 38)):
        for _ in range(44):
            ang = rnd() * (2.0 * math.pi)
            rad = rnd() ** 0.55
            px = lx + math.cos(ang) * rx * rad
            py = ly + math.sin(ang) * ry * rad
            sz = 9.0 + rnd() * 14.0
            top_bias = min(4, int(2 + rnd() * 3)) if py < 105 else int(rnd() * 4)
            draw.ellipse([px - sz, py - sz, px + sz, py + sz], fill=cols[top_bias])
    return _fix_alpha_bleed(img, (54, 68, 42))


def _make_clutter_textures() -> tuple[bytes, bytes, bytes, bytes]:
    """Synthesize ammo crate, hazard sign, contact shadow, and sun flare PNGs."""
    # 1. Ammo crate (128x64)
    s = 447799

    def rnd() -> float:
        nonlocal s
        s = (s * 16807) % 2147483647
        return s / 2147483647.0

    ammo_img = Image.new("RGB", (128, 64), (54, 64, 43))
    ad = ImageDraw.Draw(ammo_img)
    for i in range(160):
        col = (26, 31, 21) if i % 2 else (72, 74, 52)
        x0, y0 = rnd() * 128, rnd() * 64
        ad.rectangle([x0, y0, x0 + 4 + rnd() * 12, y0 + 2 + rnd() * 5], fill=col)
    ad.rectangle([10, 22, 118, 28], fill=(200, 163, 58))
    ad.text((24, 36), "5.56MM NATO", fill=(34, 38, 28), font=ImageFont.load_default())

    # 2. Hazard sign (128x128)
    sign_img = Image.new("RGB", (128, 128), (181, 141, 38))
    sd = ImageDraw.Draw(sign_img)
    sd.rectangle([2, 2, 125, 125], outline=(27, 28, 24), width=8)
    for sx in range(-32, 140, 24):
        sd.polygon([(sx, 96), (sx + 12, 96), (sx + 2, 122), (sx - 10, 122)], fill=(27, 28, 24))
    sd.polygon([(64, 20), (96, 78), (32, 78)], outline=(27, 28, 24), width=5)
    sd.rectangle([61, 38, 67, 60], fill=(27, 28, 24))
    sd.rectangle([61, 65, 67, 71], fill=(27, 28, 24))
    for i in range(90):
        col = (146, 110, 32) if i % 2 else (138, 110, 36)
        x0, y0 = rnd() * 128, rnd() * 128
        sd.rectangle([x0, y0, x0 + 3 + rnd() * 10, y0 + 3 + rnd() * 10], fill=col)

    # 3. Contact shadow (128x128)
    cs_img = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    cd = ImageDraw.Draw(cs_img)
    cd.rectangle([14, 14, 114, 114], fill=(8, 10, 12, 112))
    cs_img = cs_img.filter(ImageFilter.GaussianBlur(radius=9))
    cd2 = ImageDraw.Draw(cs_img)
    cd2.rectangle([24, 24, 104, 104], fill=(4, 6, 8, 219))
    cs_img = cs_img.filter(ImageFilter.GaussianBlur(radius=3))

    # 4. Sun flare (128x128 radial gradient)
    yy, xx = np.mgrid[0:128, 0:128].astype(np.float32)
    r = np.clip((np.hypot(xx - 64.0, yy - 64.0) - 1.0) / 61.0, 0.0, 1.0)
    stops = (
        (0.0, (255, 250, 234, 0.80)),
        (0.16, (255, 232, 186, 0.34)),
        (0.48, (255, 210, 152, 0.09)),
        (1.0, (255, 195, 130, 0.0)),
    )
    flare = np.zeros((128, 128, 4), dtype=np.float32)
    for idx in range(len(stops) - 1):
        t0, c0 = stops[idx]
        t1, c1 = stops[idx + 1]
        mask = (r >= t0) & (r <= t1 if idx == len(stops) - 2 else r < t1)
        frac = np.clip((r - t0) / max(1e-6, t1 - t0), 0.0, 1.0)
        for ch in range(3):
            flare[:, :, ch] = np.where(mask, c0[ch] + (c1[ch] - c0[ch]) * frac, flare[:, :, ch])
        flare[:, :, 3] = np.where(mask, (c0[3] + (c1[3] - c0[3]) * frac) * 255.0, flare[:, :, 3])

    return (
        _encode_png(np.asarray(ammo_img, dtype=np.uint8)),
        _encode_png(np.asarray(sign_img, dtype=np.uint8)),
        _encode_png(np.asarray(cs_img, dtype=np.uint8)),
        _encode_png(np.clip(np.round(flare), 0, 255).astype(np.uint8)),
    )


def _generate_env_placements(bounds: dict[str, float]) -> dict[str, Any]:
    """Port generateMilitaryEnvironmentPlacements from public/js/military_environment.js."""
    s = 3344559

    def rnd() -> float:
        nonlocal s
        s = (s * 16807) % 2147483647
        return s / 2147483647.0

    max_x = float(bounds["maxX"])
    max_z = float(bounds["maxZ"])

    def sample_h(px: float, pz: float) -> float:
        return _sample_military_terrain_height_scalar(px, pz, max_x, max_z)

    def sample_slope(px: float, pz: float, eps: float) -> float:
        return _sample_terrain_slope_scalar(px, pz, eps, max_x, max_z)

    def push_outside_wall(px: float, pz: float, pad: float) -> tuple[float, float]:
        ox, oz = px, pz
        if abs(ox) < max_x + pad and abs(oz) < max_z + pad:
            if abs(ox) / max_x > abs(oz) / max_z:
                ox = (1.0 if ox >= 0.0 else -1.0) * (max_x + pad + rnd() * 3.5)
            else:
                oz = (1.0 if oz >= 0.0 else -1.0) * (max_z + pad + rnd() * 3.5)
        return ox, oz

    broadleaf_list: list[dict[str, float | int]] = []
    pine_near_list: list[dict[str, float | int]] = []
    dead_list: list[dict[str, float]] = []
    bush_list: list[dict[str, float | int]] = []
    slope_conifer_list: list[dict[str, float | int]] = []
    boulder_list: list[dict[str, float | int]] = []

    groves = (
        (-44, -44, 10, 10, 10), (-46, -16, 10, 14, 9), (-46, 18, 10, 14, 9), (-44, 46, 10, 10, 10),
        (-18, -54, 14, 8, 9), (18, -54, 14, 8, 9), (-18, 54, 14, 8, 9), (18, 54, 14, 8, 9),
        (45, -36, 10, 13, 10), (46, 0, 10, 15, 9), (45, 36, 10, 13, 10),
    )
    for gx, gz, rx, rz, cnt in groves:
        for _ in range(cnt):
            x, z = push_outside_wall(gx + (rnd() - 0.5) * rx * 2.0, gz + (rnd() - 0.5) * rz * 2.0, 3.0)
            y = sample_h(x, z)
            if sample_slope(x, z, 1.5) > 0.52:
                continue
            dist = math.hypot(x, z)
            pick = rnd()
            if pick < 0.34:
                broadleaf_list.append({"x": x, "y": y - 0.25, "z": z, "dist": dist, "trunkH": 2.8 + rnd() * 2.5, "r": 2.3 + rnd() * 1.7, "ry": rnd() * math.tau, "tint": int(rnd() * 5)})
            elif pick < 0.90:
                pine_near_list.append({"x": x, "y": y - 0.35, "z": z, "dist": dist, "h": 9.5 + rnd() * 7.5, "r": 2.35 + rnd() * 1.45, "ry": rnd() * math.tau, "tint": int(rnd() * 4)})
            else:
                dead_list.append({"x": x, "y": y - 0.25, "z": z, "dist": dist, "h": 6.2 + rnd() * 4.2, "r": 1.5 + rnd() * 0.9, "ry": rnd() * math.tau})
        for _ in range(3):
            bx, bz = push_outside_wall(gx * 0.92 + (rnd() - 0.5) * rx * 1.8, gz * 0.92 + (rnd() - 0.5) * rz * 1.8, 2.2)
            by = sample_h(bx, bz)
            bush_list.append({"x": bx, "y": by - 0.12, "z": bz, "dist": math.hypot(bx, bz), "s": 1.35 + rnd() * 1.35, "ry": rnd() * math.tau, "tint": int(rnd() * 5)})

    attempts = 0
    while len(slope_conifer_list) < 680 and attempts < 3600:
        attempts += 1
        rad = 48.0 + (rnd() ** 0.85) * 154.0
        ang = rnd() * math.tau
        x, z = math.cos(ang) * rad, math.sin(ang) * rad
        if math.hypot(max(0.0, abs(x) - max_x), max(0.0, abs(z) - max_z)) < 5.5:
            continue
        clump = _fbm2_norm_scalar(x * 0.028 + 7.1, z * 0.028 - 4.3, 2, 307)
        if clump < 0.28 and rad < 105.0:
            continue
        y = sample_h(x, z)
        if y > 36.5 or sample_slope(x, z, 2.0) > 0.46:
            continue
        tl_scale = 1.0 - _smoothstep_scalar(22.0, 36.5, y) * 0.32
        slope_conifer_list.append({
            "x": x, "y": y - 0.75, "z": z, "dist": math.hypot(x, z),
            "h": (9.0 + rnd() * 6.5) * tl_scale, "w": (7.2 + rnd() * 4.2) * tl_scale,
            "ry": rnd() * math.tau, "tint": int(rnd() * 5),
        })

    for i in range(46):
        rad = 43.0 + rnd() * 62.0
        ang = (i / 46.0) * math.tau + (rnd() - 0.5) * 0.25
        x, z = push_outside_wall(math.cos(ang) * rad, math.sin(ang) * rad, 4.5)
        y = sample_h(x, z)
        boulder_list.append({
            "x": x, "y": y - 0.35, "z": z, "dist": math.hypot(x, z),
            "sx": 1.2 + rnd() * 2.6, "sy": 0.7 + rnd() * 1.4, "sz": 1.1 + rnd() * 2.4,
            "rx": (rnd() - 0.5) * 0.4, "ry": rnd() * math.tau, "rz": (rnd() - 0.5) * 0.4, "tint": int(rnd() * 4),
        })

    pole_coords = (
        (-41, -48), (-18, -51), (6, -51), (30, -50), (42, -32), (43, -8), (43, 16),
        (42, 40), (24, 51), (0, 51), (-24, 51), (-42, 34), (-43, 10), (-42, -16),
    )
    power_poles = []
    for idx, (px, pz) in enumerate(pole_coords):
        nx, nz = pole_coords[(idx + 1) % len(pole_coords)]
        power_poles.append({"x": float(px), "y": sample_h(px, pz) - 0.25, "z": float(pz), "h": 7.4 + (idx % 3) * 0.45, "ry": math.atan2(nx - px, nz - pz)})

    outer_fence_posts = []
    for (x0, z0), (x1, z1), steps in (
        ((-39.5, -49.5), (-12.0, -49.5), 6), ((12.0, -49.5), (39.5, -49.5), 6),
        ((-39.5, 49.5), (-12.0, 49.5), 6), ((12.0, 49.5), (39.5, 49.5), 6),
        ((39.5, -36.0), (39.5, 36.0), 9), ((-39.5, -36.0), (-39.5, 36.0), 9),
    ):
        ry = math.atan2(x1 - x0, z1 - z0)
        for k in range(steps):
            t = (k + 0.5) / steps
            x, z = x0 + (x1 - x0) * t, z0 + (z1 - z0) * t
            outer_fence_posts.append({"x": x, "y": sample_h(x, z) - 0.1, "z": z, "ry": ry})

    broadleaf_list.sort(key=lambda t: float(t["dist"]))
    pine_near_list.sort(key=lambda t: float(t["dist"]))
    slope_conifer_list.sort(key=lambda t: float(t["dist"]))
    boulder_list.sort(key=lambda t: float(t["dist"]))

    return {
        "broadleafList": broadleaf_list,
        "pineNearList": pine_near_list,
        "deadList": dead_list,
        "bushList": bush_list,
        "slopeConiferList": slope_conifer_list,
        "boulderList": boulder_list,
        "powerPoles": power_poles,
        "outerFencePosts": outer_fence_posts,
    }


def _make_crossed_tree_mesh(base_ao: float) -> MeshData:
    parts: list[MeshData] = []
    for k in range(2):
        p = transform_mesh(_create_gltf_plane(1.0, 1.0), translation=(0.0, 0.5, 0.0), rotation=(0.0, k * math.pi * 0.5, 0.0))
        vx, vy, vz = p.positions[:, 0], p.positions[:, 1], p.positions[:, 2]
        nlen = np.maximum(1.0, np.sqrt((vx * 0.28) ** 2 + 1.0 + (vz * 0.28) ** 2))
        nrm = np.column_stack((vx * 0.28 / nlen, 1.0 / nlen, vz * 0.28 / nlen)).astype(np.float32)
        ao = base_ao + (0.94 - base_ao) * np.clip(vy, 0.0, 1.0)
        col = np.column_stack((ao * 0.94, ao, ao * 0.90)).astype(np.float32)
        parts.append(MeshData(p.positions, nrm, p.uvs, p.indices, col))
    return merge_meshes(parts)


def _make_grass_clump_mesh() -> MeshData:
    positions: list[list[float]] = []
    normals: list[list[float]] = []
    colors: list[list[float]] = []
    indices: list[int] = []
    rings = ((0.0, 0.032, 0.14, 0.12, 0.08), (0.48, 0.020, 0.28, 0.32, 0.16), (1.0, 0.004, 0.48, 0.49, 0.25))
    for b in range(5):
        ang = (b / 5.0) * math.tau + (b % 2) * 0.34
        cs, sn = math.cos(ang), math.sin(ang)
        px, pz = -sn, cs
        h = 0.24 + (b % 3) * 0.11
        reach = 0.16 + (b % 2) * 0.09
        r_off = 0.04 + (b % 3) * 0.028
        v_base = len(positions)
        for t, half_w, cr, cg, cb in rings:
            arch = t * t * reach + r_off
            py = math.sin(t * 1.15) * h
            cx, cz = cs * arch, sn * arch
            positions.extend([[cx - px * half_w, py, cz - pz * half_w], [cx + px * half_w, py, cz + pz * half_w]])
            normals.extend([[cs * 0.42, 0.90, sn * 0.42], [cs * 0.42, 0.90, sn * 0.42]])
            colors.extend([[cr, cg, cb], [cr, cg, cb]])
        indices.extend([v_base, v_base + 1, v_base + 2, v_base + 1, v_base + 3, v_base + 2, v_base + 2, v_base + 3, v_base + 4, v_base + 3, v_base + 5, v_base + 4])
    n = len(positions)
    return MeshData(
        positions=np.asarray(positions, dtype=np.float32),
        normals=np.asarray(normals, dtype=np.float32),
        uvs=np.zeros((n, 2), dtype=np.float32),
        indices=np.asarray(indices, dtype=np.uint32),
        colors=np.asarray(colors, dtype=np.float32),
    )


def _collect_props_and_bvh(
    layout: dict[str, Any],
    tex: MilitaryMapTextures,
) -> tuple[list[GLBNode], list[UnifiedInstancedBatch], dict[str, MeshData], list[UnifiedBvhInstance]]:
    builders = {
        "container": build_container_nodes,
        "warehouse": build_warehouse_nodes,
        "wrecked_truck": build_wrecked_truck_nodes,
        "watchtower": build_watchtower_nodes,
        "sandbag": build_sandbag_nodes,
        "concrete_wall": build_concrete_wall_nodes,
        "fence": build_fence_nodes,
        "wood_crate": build_wood_crate_nodes,
        "oil_barrel": build_oil_barrel_nodes,
        "wood_pallet": build_wood_pallet_nodes,
        "tire_stack": build_tire_stack_nodes,
        "barbed_wire": build_barbed_wire_nodes,
    }
    proto_nodes: list[GLBNode] = []
    parts_by_asset: dict[str, list[GLBNode]] = {}
    bvh_proto_meshes: dict[str, MeshData] = {}

    for asset, fn in builders.items():
        roots = fn(textures=tex)
        if asset == "watchtower":
            for child in roots[0].children:
                if child.material and child.material.name == "Watchtower_CamoNet":
                    child.material = GLBMaterial(
                        name="Watchtower_CamoNet",
                        color=0xFFFFFF,
                        metalness=0.0,
                        roughness=0.92,
                        alpha_mode="MASK",
                        alpha_cutoff=0.45,
                        double_sided=True,
                        base_color_png=tex.camo_net_albedo,
                    )
        proto_nodes.extend(roots)
        parts = list(roots[0].children) if roots[0].children else list(roots)
        parts_by_asset[asset] = parts
        if asset in ("warehouse", "wrecked_truck", "watchtower"):
            bvh_mesh = merge_meshes([p.mesh for p in parts if p.mesh is not None])
            bvh_proto_meshes[asset] = bvh_mesh
            proto_nodes.append(GLBNode(name=asset, mesh=bvh_mesh, material=parts[0].material))

    by_asset: dict[str, list[dict[str, Any]]] = {a: [] for a in builders}
    bvh_instances: list[UnifiedBvhInstance] = []
    for obj in layout["objects"]:
        asset = obj["asset"]
        by_asset[asset].append(obj)
        if obj.get("bvhCollision"):
            rot_y = float(obj.get("rotationY", 0.0))
            sc = obj.get("scale", (1.0, 1.0, 1.0))
            m_world = _trs_mat4(obj["position"], (0.0, rot_y, 0.0), sc)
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
            (o["position"], (0.0, float(o.get("rotationY", 0.0)), 0.0), o.get("scale", (1.0, 1.0, 1.0)))
            for o in objs
        ])
        any_shadow = any(bool(o.get("castShadow", True)) for o in objs)
        for part in parts_by_asset[asset]:
            colors_flat = None
            if asset == "container" and part.name == "container_body":
                colors_flat = _pack_colors([_CONTAINER_PALETTE[int(o.get("variant", 0)) % len(_CONTAINER_PALETTE)] for o in objs])
            elif asset == "oil_barrel":
                colors_flat = _pack_colors([_BARREL_PALETTE[int(o.get("variant", 0)) % len(_BARREL_PALETTE)] for o in objs])
            batches.append(
                UnifiedInstancedBatch(
                    name=f"inst_{asset}_{part.name}",
                    proto_node_name=part.name,
                    matrices_flat=mats,
                    colors_flat=colors_flat,
                    cast_shadow=any_shadow,
                    receive_shadow=True,
                )
            )

    return proto_nodes, batches, bvh_proto_meshes, bvh_instances


def _build_environment_and_clutter(
    layout: dict[str, Any],
    sun_dir: tuple[float, float, float],
) -> tuple[list[GLBNode], list[GLBNode], list[UnifiedInstancedBatch], list[GLBNode], dict[str, list[float]]]:
    bounds = layout["bounds"]
    max_x, max_z = float(bounds["maxX"]), float(bounds["maxZ"])
    min_x, min_z = float(bounds["minX"]), float(bounds["minZ"])
    half_pi = math.pi * 0.5

    # 1. Mountain & far alpine terrain static meshes
    mid_stops = (34.0, 38.5, 44.5, 52.0, 61.0, 71.5, 83.5, 97.0, 111.5, 126.5, 141.5, 156.5, 171.5, 186.0, 200.0, 213.0, 225.0, 236.0, 245.0, 251.0, 256.0)
    far_stops = (245.0, 266.0, 290.0, 316.0, 342.0, 366.0, 388.0)
    terrain_mat = GLBMaterial("Military_Terrain", 0xFFFFFF, roughness=0.95, metalness=0.0)
    mid_mesh = _build_polar_terrain_mesh(mid_stops, 104, max_x, max_z, sun_dir, inner_square_blend=True, skirt_first_ring_drop=0.0)
    far_mesh = _build_polar_terrain_mesh(far_stops, 76, max_x, max_z, sun_dir, inner_square_blend=False, skirt_first_ring_drop=-8.0)

    # Valley mist ribbons (12 merged planes)
    mist_specs = (
        (-92, 6, -24, 96, 30, 0.25), (-108, 9, 4, 118, 36, 0.05), (-94, 7, 30, 96, 30, -0.22),
        (-68, 4, -52, 74, 22, 0.65), (-68, 4, 52, 74, 22, -0.65), (-15, 5, -92, 88, 26, 1.45),
        (32, 6, -98, 92, 26, 1.72), (-18, 5, 92, 88, 26, -1.48), (34, 6, 98, 92, 26, -1.72),
        (96, 7, -36, 96, 28, -2.85), (104, 8, 12, 106, 30, 3.05), (88, 6, 48, 86, 26, 2.65),
    )
    mist_parts = []
    for mx, y_off, mz, mw, mh, yaw in mist_specs:
        base_h = float(_sample_military_terrain_height_vec(np.array([mx]), np.array([mz]), max_x, max_z)[0])
        mist_parts.append(
            transform_mesh(_create_gltf_plane(mw, mh), translation=(mx, base_h + y_off + mh * 0.25, mz), rotation=(0.0, yaw + half_pi, 0.0))
        )

    # God ray diagonal beams (5 merged planes with beam intensity encoded in COLOR_0.r)
    beam_specs = (
        (-82, 26, -32, 24, 86, 0.14, 0.72), (-92, 29, -8, 28, 94, 0.04, 0.95),
        (-96, 30, 16, 26, 92, -0.08, 0.85), (-80, 24, 38, 22, 82, -0.18, 0.65),
        (-64, 24, 0, 20, 74, 0.25, 0.45),
    )
    up_v = np.array([0.0, 1.0, 0.0], dtype=np.float64)
    sd_v = np.asarray(sun_dir, dtype=np.float64)
    q_axis = np.cross(up_v, sd_v)
    q_axis_n = np.linalg.norm(q_axis)
    align_rot = np.eye(3, dtype=np.float64)
    if q_axis_n > 1e-6:
        k_vec = q_axis / q_axis_n
        c_ang = float(np.dot(up_v, sd_v))
        s_ang = float(q_axis_n)
        kx = np.array([[0.0, -k_vec[2], k_vec[1]], [k_vec[2], 0.0, -k_vec[0]], [-k_vec[1], k_vec[0], 0.0]])
        align_rot = np.eye(3) + s_ang * kx + (1.0 - c_ang) * (kx @ kx)

    beam_parts: list[MeshData] = []
    for bx, by, bz, bw, bl, yaw_off, inten in beam_specs:
        pl = _create_gltf_plane(bw, bl)
        rot_m = align_rot @ _rotation_matrix_xyz(0.0, yaw_off, 0.0)
        b_pos = (pl.positions.astype(np.float64) @ rot_m.T) + np.array([bx, by, bz])
        b_nrm = pl.normals.astype(np.float64) @ rot_m.T
        b_col = np.full((b_pos.shape[0], 3), float(inten), dtype=np.float32)
        beam_parts.append(MeshData(b_pos.astype(np.float32), b_nrm.astype(np.float32), pl.uvs, pl.indices, b_col))

    static_nodes: list[GLBNode] = [
        GLBNode("military_sculpted_mountains", mesh=mid_mesh, material=terrain_mat, extras={"castShadow": False, "receiveShadow": False, "hasTerrainDataColor": True}),
        GLBNode("military_far_alpine_peaks", mesh=far_mesh, material=terrain_mat, extras={"castShadow": False, "receiveShadow": False, "hasTerrainDataColor": True, "qualityRole": "farRidge"}),
        GLBNode("military_valley_mist", mesh=merge_meshes(mist_parts), material=GLBMaterial("Mil_ValleyMist", 0xC8D8E6, transparent=True, opacity=0.26, double_sided=True, unlit=True), extras={"qualityRole": "valleyMist", "depthWrite": False, "renderOrder": 3, "castShadow": False, "receiveShadow": False}),
        GLBNode("military_god_ray_shafts", mesh=merge_meshes(beam_parts), material=GLBMaterial("Mil_GodRays", 0xFFF2D6, transparent=True, opacity=0.15, double_sided=True, unlit=True), extras={"qualityRole": "godRays", "blending": "additive", "depthWrite": False, "renderOrder": 5, "castShadow": False, "receiveShadow": False}),
    ]

    # 2. Instanced foliage, boulders, poles, fence
    placements = _generate_env_placements(bounds)
    tree_lod = 60.0
    bl_near = [t for t in placements["broadleafList"] if float(t["dist"]) < tree_lod]
    bl_far = [t for t in placements["broadleafList"] if float(t["dist"]) >= tree_lod]
    pine_near = [t for t in placements["pineNearList"] if float(t["dist"]) < tree_lod]
    pine_far = [t for t in placements["pineNearList"] if float(t["dist"]) >= tree_lod]
    all_slope_conifers = sorted(
        [
            *[{"x": p["x"], "y": p["y"], "z": p["z"], "dist": p["dist"], "h": p["h"], "w": float(p["r"]) * 2.1, "ry": p["ry"], "tint": p["tint"]} for p in pine_far],
            *placements["slopeConiferList"],
        ],
        key=lambda t: float(t["dist"]),
    )

    bl_card_png = _make_broadleaf_card_png()
    pine_card_png = _make_pine_bough_card_png()
    slope_conifer_png = _make_full_conifer_billboard_png()
    bl_far_png = _make_full_broadleaf_billboard_png()

    trunk_mat = GLBMaterial("Mil_TreeTrunk", 0x3A2E22, roughness=0.94, metalness=0.0)
    bl_crown_mat = GLBMaterial("Mil_BroadleafCrown", 0xFFFFFF, roughness=0.96, metalness=0.0, alpha_mode="MASK", alpha_cutoff=0.44, double_sided=True, base_color_png=bl_card_png)
    pine_crown_mat = GLBMaterial("Mil_PineCrown", 0xFFFFFF, roughness=0.96, metalness=0.0, alpha_mode="MASK", alpha_cutoff=0.42, double_sided=True, base_color_png=pine_card_png)
    slope_mat = GLBMaterial("Mil_SlopeConifer", 0xFFFFFF, roughness=0.96, metalness=0.0, alpha_mode="MASK", alpha_cutoff=0.40, double_sided=True, base_color_png=slope_conifer_png)
    bl_far_mat = GLBMaterial("Mil_BroadleafFar", 0xFFFFFF, roughness=0.96, metalness=0.0, alpha_mode="MASK", alpha_cutoff=0.42, double_sided=True, base_color_png=bl_far_png)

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
        quality_role: str = "default",
        cast_shadow: bool = False,
        receive_shadow: bool = False,
        render_order: int = 0,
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
                render_order=render_order,
                quality_role=quality_role,
            )
        )

    # Broadleaf near
    bl_trunk_mesh = merge_meshes([
        transform_mesh(create_cylinder(0.14, 0.30, 1.0, radial_segments=5), translation=(0.0, 0.50, 0.0)),
        transform_mesh(create_cylinder(0.06, 0.12, 0.55, radial_segments=4), translation=(-0.18, 0.92, 0.06), rotation=(0.0, 0.0, 0.62)),
        transform_mesh(create_cylinder(0.06, 0.12, 0.55, radial_segments=4), translation=(0.16, 0.94, -0.08), rotation=(0.0, 2.1, -0.56)),
    ])
    cs = 774411

    def crnd() -> float:
        nonlocal cs
        cs = (cs * 16807) % 2147483647
        return cs / 2147483647.0

    bl_cards = []
    lobes = ((0.0, 0.95, 0.0, 1.0), (-0.46, 0.66, 0.28, 0.74), (0.46, 0.72, -0.26, 0.75))
    for c_idx in range(18):
        lobe = lobes[c_idx % len(lobes)]
        phi = math.acos(1.0 - 2.0 * ((c_idx + 0.5) / 18.0))
        theta = math.pi * (1.0 + math.sqrt(5.0)) * c_idx + crnd() * 0.45
        rad = (0.34 + crnd() * 0.66) * lobe[3]
        ox = lobe[0] + math.sin(phi) * math.cos(theta) * rad
        oy = lobe[1] + math.cos(phi) * rad * 0.78
        oz = lobe[2] + math.sin(phi) * math.sin(theta) * rad
        card = transform_mesh(
            _create_gltf_plane(0.98 + crnd() * 0.44, 0.98 + crnd() * 0.44),
            translation=(ox, oy, oz),
            rotation=((crnd() - 0.5) * 1.45, theta + (crnd() - 0.5) * 1.5, (crnd() - 0.5) * 1.2),
        )
        p = card.positions
        dx, dy, dz = p[:, 0], p[:, 1] - 0.85, p[:, 2]
        dist_c = np.sqrt(dx * dx + dy * dy + dz * dz)
        safe_d = np.maximum(1.0, dist_c)
        nx, ny, nz = (dx / safe_d) * 0.82, (dy / safe_d) * 0.68 + 0.38, (dz / safe_d) * 0.82
        n_inv = 1.0 / np.maximum(1.0, np.sqrt(nx * nx + ny * ny + nz * nz))
        ao_rad = np.clip((dist_c - 0.28) / 0.92, 0.0, 1.0)
        ao_h = np.clip((p[:, 1] - 0.15) / 1.45, 0.0, 1.0)
        ao = 0.48 + 0.34 * ao_rad + 0.24 * ao_h
        bl_cards.append(MeshData(p, np.column_stack((nx * n_inv, ny * n_inv, nz * n_inv)).astype(np.float32), card.uvs, card.indices, np.column_stack((ao, ao * (0.97 + 0.03 * ao_h), ao * 0.92)).astype(np.float32)))

    add_batch(
        "military_broadleaf_trunks",
        "proto_mil_broadleaf_trunk",
        bl_trunk_mesh,
        trunk_mat,
        [((t["x"], t["y"], t["z"]), (0.0, t["ry"], 0.0), (float(t["r"]) * 0.55, t["trunkH"], float(t["r"]) * 0.55)) for t in bl_near],
        quality_role="broadleaf",
    )
    add_batch(
        "military_broadleaf_crowns",
        "proto_mil_broadleaf_crown",
        merge_meshes(bl_cards),
        bl_crown_mat,
        [((t["x"], float(t["y"]) + float(t["trunkH"]) * 0.82, t["z"]), (0.0, t["ry"], 0.0), (t["r"], float(t["r"]) * (0.96 + (idx % 3) * 0.10), t["r"])) for idx, t in enumerate(bl_near)],
        colors_hex=[_BROADLEAF_PALETTE[int(t["tint"])] for t in bl_near],
        quality_role="broadleaf",
    )
    add_batch(
        "military_broadleaf_far",
        "proto_mil_broadleaf_far",
        _make_crossed_tree_mesh(0.54),
        bl_far_mat,
        [((t["x"], t["y"], t["z"]), (0.0, t["ry"], 0.0), (float(t["r"]) * 2.55, float(t["trunkH"]) + float(t["r"]) * 1.95, float(t["r"]) * 2.55)) for t in bl_far],
        colors_hex=[_BROADLEAF_PALETTE[int(t["tint"])] for t in bl_far],
        quality_role="broadleaf",
    )

    # Pine near
    ps = 661188

    def prnd() -> float:
        nonlocal ps
        ps = (ps * 16807) % 2147483647
        return ps / 2147483647.0

    p_cards = []
    for ty, rad, cnt, sz in ((0.22, 1.05, 4, 1.44), (0.44, 0.82, 4, 1.24), (0.65, 0.56, 3, 1.02), (0.83, 0.30, 2, 0.78), (0.95, 0.06, 1, 0.58)):
        for k in range(cnt):
            ang = (k / cnt) * math.tau + ty * 4.5 + (prnd() - 0.5) * 0.32
            card = transform_mesh(
                _create_gltf_plane(sz, sz * 1.06),
                translation=(math.cos(ang) * rad * 0.52, ty, math.sin(ang) * rad * 0.52),
                rotation=(-0.62 + (prnd() - 0.5) * 0.28, ang, 0.0),
            )
            p = card.positions
            r_horiz = np.hypot(p[:, 0], p[:, 2])
            nlen = np.maximum(1.0, np.sqrt(p[:, 0] ** 2 + 0.55 ** 2 + p[:, 2] ** 2))
            ao = 0.45 + 0.30 * np.minimum(1.0, r_horiz / (rad + 0.25)) + 0.30 * p[:, 1]
            p_cards.append(MeshData(p, np.column_stack((p[:, 0] / nlen, 0.55 / nlen, p[:, 2] / nlen)).astype(np.float32), card.uvs, card.indices, np.column_stack((ao * 0.94, ao, ao * 0.92)).astype(np.float32)))

    add_batch(
        "military_pine_trunks",
        "proto_mil_pine_trunk",
        transform_mesh(create_cylinder(0.05, 0.24, 0.90, radial_segments=5), translation=(0.0, 0.45, 0.0)),
        trunk_mat,
        [((t["x"], t["y"], t["z"]), (0.0, t["ry"], 0.0), (float(t["r"]) * 0.5, t["h"], float(t["r"]) * 0.5)) for t in pine_near],
        quality_role="pine",
    )
    add_batch(
        "military_pine_crowns",
        "proto_mil_pine_crown",
        merge_meshes(p_cards),
        pine_crown_mat,
        [((t["x"], t["y"], t["z"]), (0.0, t["ry"], 0.0), (t["r"], t["h"], t["r"])) for t in pine_near],
        colors_hex=[_PINE_PALETTE[int(t["tint"]) % len(_PINE_PALETTE)] for t in pine_near],
        quality_role="pine",
    )
    add_batch(
        "military_slope_conifers",
        "proto_mil_slope_conifer",
        _make_crossed_tree_mesh(0.46),
        slope_mat,
        [((t["x"], t["y"], t["z"]), (0.0, t["ry"], 0.0), (t["w"], t["h"], t["w"])) for t in all_slope_conifers],
        colors_hex=[_PINE_PALETTE[int(t["tint"]) % len(_PINE_PALETTE)] for t in all_slope_conifers],
        quality_role="slopeConifer",
    )

    # Dead trees, bushes, boulders
    dead_mesh = merge_meshes([
        transform_mesh(create_cylinder(0.08, 0.25, 0.85, radial_segments=5), translation=(0.0, 0.425, 0.0)),
        transform_mesh(create_cylinder(0.03, 0.09, 0.48, radial_segments=4), translation=(-0.18, 0.72, 0.04), rotation=(0.0, 0.0, 0.75)),
        transform_mesh(create_cylinder(0.025, 0.08, 0.45, radial_segments=4), translation=(0.16, 0.78, -0.06), rotation=(0.0, 1.4, -0.68)),
    ])
    add_batch(
        "military_dead_trees",
        "proto_mil_dead_tree",
        dead_mesh,
        GLBMaterial("Mil_DeadTree", 0x5C5347, roughness=0.95, metalness=0.0),
        [((t["x"], t["y"], t["z"]), (0.0, t["ry"], 0.0), (float(t["r"]) * 0.65, t["h"], float(t["r"]) * 0.65)) for t in placements["deadList"]],
        quality_role="deadTrees",
    )

    bs = 992233

    def brnd() -> float:
        nonlocal bs
        bs = (bs * 16807) % 2147483647
        return bs / 2147483647.0

    b_cards = []
    for k in range(10):
        ang = (k / 10.0) * math.tau + brnd() * 0.4
        rad = 0.22 + brnd() * 0.36
        c = transform_mesh(
            _create_gltf_plane(0.80 + brnd() * 0.24, 0.74 + brnd() * 0.22),
            translation=(math.cos(ang) * rad, 0.36 + brnd() * 0.26, math.sin(ang) * rad),
            rotation=((brnd() - 0.5) * 1.1, ang + (brnd() - 0.5) * 1.2, 0.0),
        )
        p = c.positions
        nrm = np.column_stack((p[:, 0] * 0.45, np.full(p.shape[0], 0.88), p[:, 2] * 0.45)).astype(np.float32)
        ao = 0.42 + 0.56 * np.clip(p[:, 1] / 0.85, 0.0, 1.0)
        b_cards.append(MeshData(p, nrm, c.uvs, c.indices, np.column_stack((ao, ao * 0.96, ao * 0.88)).astype(np.float32)))

    add_batch(
        "military_bushes",
        "proto_mil_bush",
        merge_meshes(b_cards),
        bl_crown_mat,
        [((b["x"], b["y"], b["z"]), (0.0, b["ry"], 0.0), (float(b["s"]) * 1.15, float(b["s"]) * 0.85, float(b["s"]) * 1.15)) for b in placements["bushList"]],
        colors_hex=[_BUSH_PALETTE[int(b["tint"])] for b in placements["bushList"]],
        quality_role="bushes",
    )
    add_batch(
        "military_foothill_boulders",
        "proto_mil_boulder",
        _make_boulder_icosahedron(),
        GLBMaterial("Mil_Boulder", 0x6E726D, roughness=0.94, metalness=0.04),
        [((rk["x"], rk["y"], rk["z"]), (rk["rx"], rk["ry"], rk["rz"]), (rk["sx"], rk["sy"], rk["sz"])) for rk in placements["boulderList"]],
        colors_hex=[_BOULDER_PALETTE[int(rk["tint"])] for rk in placements["boulderList"]],
        quality_role="boulder",
    )

    # Power poles + sagging catenary cables + outer buffer fence
    pole_mesh = merge_meshes([
        transform_mesh(create_cylinder(0.10, 0.16, 1.0, radial_segments=6), translation=(0.0, 0.50, 0.0)),
        transform_mesh(create_box(1.75, 0.09, 0.10), translation=(0.0, 0.93, 0.0)),
        transform_mesh(create_box(0.55, 0.04, 0.04), translation=(-0.34, 0.84, 0.0), rotation=(0.0, 0.0, 0.65)),
        transform_mesh(create_box(0.55, 0.04, 0.04), translation=(0.34, 0.84, 0.0), rotation=(0.0, 0.0, -0.65)),
    ])
    add_batch(
        "military_perimeter_power_poles",
        "proto_mil_power_pole",
        pole_mesh,
        GLBMaterial("Mil_PowerPole", 0x4B4238, roughness=0.92, metalness=0.08),
        [((pl["x"], pl["y"], pl["z"]), (0.0, pl["ry"], 0.0), (1.0, pl["h"], 1.0)) for pl in placements["powerPoles"]],
    )

    cable_meshes: list[MeshData] = []
    poles = placements["powerPoles"]
    for i, a in enumerate(poles):
        b = poles[(i + 1) % len(poles)]
        if math.hypot(b["x"] - a["x"], b["z"] - a["z"]) > 42.0:
            continue
        ax_c, ax_s = math.cos(a["ry"]), math.sin(a["ry"])
        bx_c, bx_s = math.cos(b["ry"]), math.sin(b["ry"])
        for off in (-0.72, 0.72):
            x0, y0, z0 = a["x"] + ax_c * off, a["y"] + a["h"] * 0.93, a["z"] - ax_s * off
            x1, y1, z1 = b["x"] + bx_c * off, b["y"] + b["h"] * 0.93, b["z"] - bx_s * off
            pts = [
                (x0 + (x1 - x0) * (k / 6.0), y0 + (y1 - y0) * (k / 6.0) - math.sin((k / 6.0) * math.pi) * 0.95, z0 + (z1 - z0) * (k / 6.0))
                for k in range(7)
            ]
            cable_meshes.append(create_tube_along_curve(pts, radius=0.014, tubular_segments=8, radial_segments=3))
    if cable_meshes:
        static_nodes.append(
            GLBNode(
                "military_perimeter_power_cables",
                mesh=merge_meshes(cable_meshes),
                material=GLBMaterial("Mil_PowerCable", 0x2A2D30, transparent=True, opacity=0.72, unlit=True),
                extras={"castShadow": False, "receiveShadow": False},
            )
        )

    outer_fence_mesh = merge_meshes([
        transform_mesh(create_box(0.08, 2.25, 0.08), translation=(0.0, 1.125, 0.0)),
        transform_mesh(create_box(0.06, 0.55, 0.06), translation=(0.14, 2.42, 0.0), rotation=(0.0, 0.0, 0.55)),
        transform_mesh(create_box(0.04, 0.04, 4.4), translation=(0.0, 2.15, 0.0)),
        transform_mesh(create_box(0.035, 0.035, 4.4), translation=(0.0, 1.15, 0.0)),
    ])
    add_batch(
        "military_outer_buffer_fence",
        "proto_mil_outer_fence",
        outer_fence_mesh,
        GLBMaterial("Mil_OuterFence", 0x52575A, roughness=0.74, metalness=0.52),
        [((fp["x"], fp["y"], fp["z"]), (0.0, fp["ry"], 0.0), (1.0, 1.0, 1.0)) for fp in placements["outerFencePosts"]],
        quality_role="outerFence",
    )

    # 3. Grass weeds & concrete rubble (exact PRNG 20261126 shuffle order)
    gs = 20261126

    def grnd() -> float:
        nonlocal gs
        gs = (gs * 16807) % 2147483647
        return gs / 2147483647.0

    def shuffle(arr: list[Any]) -> None:
        for i in range(len(arr) - 1, 0, -1):
            j = int(grnd() * (i + 1))
            arr[i], arr[j] = arr[j], arr[i]

    anchors = [
        o for o in layout["objects"]
        if not o["id"].startswith("perim_") and o["position"][1] < 0.2
        and o["asset"] in ("concrete_wall", "container", "wood_crate", "sandbag", "tire_stack", "warehouse")
    ]
    grass_placements: list[dict[str, float]] = []
    for c in range(52):
        edge = c % 4
        if edge == 0:
            bx, bz = min_x + 0.35 + grnd() * 0.9, min_z + 2.0 + grnd() * (max_z - min_z - 4.0)
        elif edge == 1:
            bx, bz = max_x - 0.35 - grnd() * 0.9, min_z + 2.0 + grnd() * (max_z - min_z - 4.0)
        elif edge == 2:
            bx, bz = min_x + 2.0 + grnd() * (max_x - min_x - 4.0), min_z + 0.35 + grnd() * 0.9
        else:
            bx, bz = min_x + 2.0 + grnd() * (max_x - min_x - 4.0), max_z - 0.35 - grnd() * 0.9
        for _ in range(4 + int(grnd() * 3)):
            grass_placements.append({
                "x": max(min_x + 0.2, min(max_x - 0.2, bx + (grnd() - 0.5) * 1.15)),
                "z": max(min_z + 0.2, min(max_z - 0.2, bz + (grnd() - 0.5) * 1.15)),
                "sx": 0.72 + grnd() * 0.95,
                "sy": 0.55 + grnd() * 1.15,
                "ry": grnd() * math.tau,
            })
    for _ in range(75 if anchors else 0):
        base_obj = anchors[int(grnd() * len(anchors))]
        asset = base_obj["asset"]
        half_x = 5.2 if asset == "warehouse" else 3.1 if asset == "container" else 2.1 if asset == "concrete_wall" else 1.05
        half_z = 7.2 if asset == "warehouse" else 1.35 if asset == "container" else 0.95
        side = int(grnd() * 4)
        if side == 0:
            lx, lz = (grnd() - 0.5) * half_x * 1.8, half_z + 0.12 + grnd() * 0.35
        elif side == 1:
            lx, lz = (grnd() - 0.5) * half_x * 1.8, -half_z - 0.12 - grnd() * 0.35
        elif side == 2:
            lx, lz = half_x + 0.12 + grnd() * 0.35, (grnd() - 0.5) * half_z * 1.8
        else:
            lx, lz = -half_x - 0.12 - grnd() * 0.35, (grnd() - 0.5) * half_z * 1.8
        ry_b = float(base_obj.get("rotationY", 0.0))
        cs_b, sn_b = math.cos(ry_b), math.sin(ry_b)
        bx = base_obj["position"][0] + lx * cs_b + lz * sn_b
        bz = base_obj["position"][2] - lx * sn_b + lz * cs_b
        for _ in range(3 + int(grnd() * 2)):
            grass_placements.append({
                "x": bx + (grnd() - 0.5) * 0.72, "z": bz + (grnd() - 0.5) * 0.72,
                "sx": 0.65 + grnd() * 0.85, "sy": 0.50 + grnd() * 1.05, "ry": grnd() * math.tau,
            })
    shuffle(grass_placements)

    add_batch(
        "military_weeds",
        "proto_mil_grass",
        _make_grass_clump_mesh(),
        GLBMaterial("Mil_Grass", 0xFFFFFF, roughness=0.90, metalness=0.0, double_sided=True),
        [((g["x"], 0.0, g["z"]), (0.0, g["ry"], 0.0), (g["sx"], g["sy"], g["sx"])) for g in grass_placements],
        colors_hex=[_GRASS_TINTS[i % len(_GRASS_TINTS)] for i in range(len(grass_placements))],
        quality_role="grass",
        receive_shadow=True,
    )

    deb_specs = []
    for i in range(280):
        if i < 175 and anchors:
            a = anchors[int(grnd() * len(anchors))]
            x, z = a["position"][0] + (grnd() - 0.5) * 4.8, a["position"][2] + (grnd() - 0.5) * 4.8
        else:
            x, z = -33.0 + grnd() * 66.0, -43.0 + grnd() * 86.0
        deb_specs.append((x, z, 0.55 + grnd() * 1.45, 0.22 + grnd() * 0.36, 0.50 + grnd() * 1.35, grnd() * 3.0, grnd() * 3.0, grnd() * 3.0))
    shuffle(deb_specs)
    add_batch(
        "military_rubble",
        "proto_mil_rubble",
        _make_octahedron(0.11),
        GLBMaterial("Mil_Rubble", 0xFFFFFF, roughness=0.96, metalness=0.0),
        [((x, 0.015 * sy, z), (rx, ry, rz), (sx, sy, sz)) for x, z, sx, sy, sz, rx, ry, rz in deb_specs],
        colors_hex=[_RUBBLE_PALETTE[i % len(_RUBBLE_PALETTE)] for i in range(len(deb_specs))],
        quality_role="rubble",
        receive_shadow=True,
    )

    # 4. Tactical clutter (ammo crates, hazard signs, planks, flag, contact shadows)
    ammo_png, sign_png, contact_png, sun_flare_png = _make_clutter_textures()
    cs2 = 447799

    def crnd2() -> float:
        nonlocal cs2
        cs2 = (cs2 * 16807) % 2147483647
        return cs2 / 2147483647.0

    # Consume RNG ticks matching ammo/sign texture creation so placement jitter matches
    for _ in range(160 * 5 + 90 * 5):
        crnd2()

    ammo_mesh = merge_meshes([
        transform_mesh(_make_unit_uv_box(0.62, 0.28, 0.34), translation=(0.0, 0.14, 0.0)),
        transform_mesh(_make_unit_uv_box(0.65, 0.05, 0.37), translation=(0.0, 0.295, 0.0)),
        transform_mesh(_make_unit_uv_box(0.05, 0.09, 0.03), translation=(-0.18, 0.25, 0.185)),
        transform_mesh(_make_unit_uv_box(0.05, 0.09, 0.03), translation=(0.18, 0.25, 0.185)),
    ])
    ammo_spots = (
        (-2.8, 0, -35.8, 0.28), (-2.0, 0, -36.2, -0.15), (3.6, 0, -35.6, 0.55), (6.1, 0, -34.9, -0.35), (-6.6, 0, -34.0, 0.14),
        (2.8, 0, 35.6, -0.4), (-3.4, 0, 35.5, 0.32), (-14.6, 0, -23.8, 0.45), (-16.6, 0, -4.4, -0.25), (-18.4, 0, -14.8, 0.18),
        (-14.6, 0, 23.6, -0.38), (-15.8, 0, 1.4, 0.72), (2.5, 0, -20.0, 0.52), (3.2, 0, -19.6, -0.22), (-4.8, 0, -24.8, 0.35),
        (2.6, 0, 0.9, 0.42), (5.4, 0, -1.2, -0.60), (-8.8, 0, 2.2, 0.22), (18.6, 0, -24.8, 0.48), (19.4, 0, -24.4, -0.30),
        (20.4, 0, -20.5, 0.18), (20.0, 0, -7.2, 0.65), (14.5, 0, -5.6, -0.22), (23.2, 0, 6.2, 0.45), (13.4, 0, 21.8, -0.52),
        (4.1, 4.0, -0.9, 0.30),
    )
    add_batch(
        "military_ammo_crates",
        "proto_mil_ammo_crate",
        ammo_mesh,
        GLBMaterial("Mil_AmmoCrate", 0xFFFFFF, roughness=0.68, metalness=0.38, base_color_png=ammo_png),
        [((x, y, z), (0.0, ry, 0.0), (0.92 + crnd2() * 0.22, 0.92 + crnd2() * 0.18, 0.92 + crnd2() * 0.22)) for x, y, z, ry in ammo_spots],
        receive_shadow=True,
    )

    sign_mesh = merge_meshes([
        transform_mesh(create_box(0.055, 1.55, 0.055, uv_scale=0.5), translation=(0.0, 0.775, 0.0)),
        transform_mesh(_make_unit_uv_box(0.54, 0.54, 0.03), translation=(0.0, 1.32, 0.03)),
    ])
    sign_spots = (
        (-5.6, 0, -34.4, 3.05, 0.04), (5.8, 0, -34.4, 3.22, -0.05), (-16.4, 0, -19.8, 1.48, 0.03), (-16.4, 0, 19.8, 1.62, -0.04),
        (13.4, 0, -23.6, -2.85, 0.05), (27.2, 0, -23.2, -1.65, -0.03), (12.0, 0, 1.4, -1.55, 0.04), (-10.8, 0, -17.8, 0.65, -0.05),
        (33.8, 0, -16.0, -1.57, 0.02), (-33.8, 0, 10.0, 1.57, -0.03),
    )
    add_batch(
        "military_hazard_signs",
        "proto_mil_hazard_sign",
        sign_mesh,
        GLBMaterial("Mil_HazardSign", 0xFFFFFF, roughness=0.72, metalness=0.28, base_color_png=sign_png),
        [((x, y, z), (tilt * 0.5, ry, tilt), (1.0, 1.0, 1.0)) for x, y, z, ry, tilt in sign_spots],
        receive_shadow=True,
    )

    plank_spots = (
        (-1.6, 0.012, -37.6, 0.42), (2.1, 0.012, -37.2, -0.65), (-5.2, 0.012, -37.5, 1.1), (-15.0, 0.012, -5.5, 0.85),
        (-18.2, 0.012, -7.2, -0.35), (-12.2, 0.012, -10.8, 0.22), (-9.2, 0.012, -16.5, 1.42), (0.8, 0.012, -25.0, -0.45),
        (6.4, 0.012, -22.2, 0.72), (15.6, 0.012, -25.4, 0.35), (18.8, 0.012, -26.2, -0.82), (21.8, 0.012, -18.5, 1.25),
        (18.2, 0.012, -9.8, 0.15), (12.5, 0.012, -8.4, -0.55), (-2.5, 0.012, 18.4, 0.95), (8.2, 0.012, 19.6, -0.32),
        (21.5, 0.012, 14.5, 0.62), (-17.5, 0.012, 8.2, -1.12), (-4.2, 0.012, -6.4, 0.48), (6.4, 0.012, -6.2, -0.78),
        (16.5, 0.012, 3.8, 0.28), (-13.5, 0.012, -19.2, 1.05), (25.6, 0.012, -24.6, -0.44), (0.2, 0.012, -19.8, 0.18),
    )
    add_batch(
        "military_debris_planks",
        "proto_mil_debris_plank",
        create_box(0.95, 0.024, 0.22, uv_scale=1.0),
        GLBMaterial("Mil_DebrisPlank", 0xFFFFFF, roughness=0.94, metalness=0.04),
        [((x, y, z), (0.0, ry, (crnd2() - 0.5) * 0.03), (0.72 + crnd2() * 0.62, 1.0, 0.8 + crnd2() * 0.65)) for x, y, z, ry in plank_spots],
        colors_hex=[_PLANK_PALETTE[i % len(_PLANK_PALETTE)] for i in range(len(plank_spots))],
        receive_shadow=True,
    )

    static_nodes.extend([
        GLBNode(
            "military_watchtower_flag_pole",
            mesh=create_cylinder(0.025, 0.03, 2.3, radial_segments=6),
            material=GLBMaterial("Mil_FlagPole", 0x5C636B, roughness=0.48, metalness=0.76),
            translation=(5.55, 7.25, -1.55),
            extras={"castShadow": False, "receiveShadow": False},
        ),
        GLBNode(
            "military_watchtower_flag",
            mesh=_create_gltf_plane(1.3, 0.52, seg_x=8, seg_y=3),
            material=GLBMaterial("Mil_FlagCloth", 0x8E3B28, roughness=0.86, metalness=0.0, double_sided=True),
            translation=(6.20, 8.05, -1.55),
            extras={"castShadow": False, "receiveShadow": False, "windFlag": True},
        ),
    ])

    # Contact shadows
    cs_dims = {
        "container": (7.7, 3.9), "warehouse": (12.2, 16.2), "wrecked_truck": (3.7, 7.6),
        "watchtower": (4.9, 4.9), "wood_crate": (2.05, 2.05), "oil_barrel": (1.18, 1.18),
        "sandbag": (2.65, 1.55), "tire_stack": (1.62, 1.62), "wood_pallet": (1.82, 1.62),
    }
    cs_entries = []
    for o in layout["objects"]:
        if o["position"][1] >= 0.2:
            continue
        a = o["asset"]
        if a in cs_dims:
            sx, sz = cs_dims[a]
        elif a == "concrete_wall":
            sc = o.get("scale", (1.0, 1.0, 1.0))
            sx, sz = 4.7 * float(sc[0]), 1.65 * float(sc[2])
        else:
            continue
        cs_entries.append(((o["position"][0], 0.014, o["position"][2]), (0.0, float(o.get("rotationY", 0.0)), 0.0), (sx, 1.0, sz)))
    add_batch(
        "military_contact_shadows",
        "proto_mil_contact_shadow",
        transform_mesh(_create_gltf_plane(1.0, 1.0), rotation=(-half_pi, 0.0, 0.0)),
        GLBMaterial("Mil_ContactShadow", 0xFFFFFF, base_color_png=contact_png, transparent=True, opacity=0.92, unlit=True),
        cs_entries,
        render_order=1,
        proto_extras={"depthWrite": False, "polygonOffset": -2},
    )

    carrier_quad = _create_gltf_plane(0.05, 0.05)
    extra_carriers = [
        GLBNode("tex_military_sun_flare", mesh=carrier_quad, material=GLBMaterial("military_sun_flare", 0xFFFFFF, base_color_png=sun_flare_png)),
    ]
    dists = {
        "blDists": [round(float(t["dist"]), 4) for t in bl_near],
        "blFarDists": [round(float(t["dist"]), 4) for t in bl_far],
        "pineDists": [round(float(t["dist"]), 4) for t in pine_near],
        "slopeConiferDists": [round(float(t["dist"]), 4) for t in all_slope_conifers],
    }
    return static_nodes, proto_nodes, batches, extra_carriers, dists


def build_unified_military_glb(
    tex_size: int = 256,
    surface_size: int = 512,
    seed: int = 101,
) -> bytes:
    """Build self-contained unified map_military.glb with baked ground mask, alpine terrain, foliage, props, and BVHs."""
    _validate_pow2("tex_size", tex_size)
    _validate_pow2("surface_size", surface_size)

    layout = build_military_layout()
    tex = build_military_textures(tex_size=tex_size, seed=seed)
    c_albedo, c_normal, c_mr, wmask_rgb, wmask_tire = _synthesize_concrete_and_masks(surface_size)
    cloud_rgb, cloud_cirrus, det_rgb, det_mottle = _synthesize_environment_textures()

    sun_len = math.sqrt(_SUN_POS[0] ** 2 + _SUN_POS[1] ** 2 + _SUN_POS[2] ** 2)
    sun_dir = (_SUN_POS[0] / sun_len, _SUN_POS[1] / sun_len, _SUN_POS[2] / sun_len)

    ground_mesh = transform_mesh(_create_gltf_plane(72.0, 92.0), rotation=(-math.pi * 0.5, 0.0, 0.0))
    g_uvs = ground_mesh.uvs.copy()
    g_uvs[:, 0] *= 5.0
    g_uvs[:, 1] *= 7.0
    ground_mesh = MeshData(ground_mesh.positions, ground_mesh.normals, g_uvs, ground_mesh.indices)
    ground_node = GLBNode(
        "military_ground",
        mesh=ground_mesh,
        material=GLBMaterial(
            "Military_Ground",
            0xFFFFFF,
            metalness=0.02,
            roughness=1.0,
            base_color_png=c_albedo,
            metallic_roughness_png=c_mr,
            normal_png=c_normal,
            normal_scale=1.0,
        ),
        extras={"castShadow": False, "receiveShadow": True},
    )

    prop_protos, prop_batches, bvh_proto_meshes, bvh_instances = _collect_props_and_bvh(layout, tex)
    env_static, env_protos, env_batches, env_carriers, dists = _build_environment_and_clutter(layout, sun_dir)

    carrier_quad = _create_gltf_plane(0.05, 0.05)
    texture_carrier_nodes = [
        GLBNode(f"tex_{name}", mesh=carrier_quad, material=GLBMaterial(name, 0xFFFFFF, base_color_png=png))
        for name, png in (
            ("uWorldMask", wmask_rgb),
            ("uWorldMaskTire", wmask_tire),
            ("military_terrain_detail", det_rgb),
            ("military_terrain_mottle", det_mottle),
            ("military_cloud_noise", cloud_rgb),
            ("military_cloud_cirrus", cloud_cirrus),
        )
    ] + env_carriers

    map_meta: dict[str, Any] = {
        "fogColor": _MILITARY_FOG_HEX,
        "sunFogColor": _MILITARY_SUN_FOG_HEX,
        "fogDensity": 0.0034,
        "bounds": MILITARY_BOUNDS,
        "worldMaskHalfExtents": [_WORLD_MASK_HALF_X, _WORLD_MASK_HALF_Z],
        "isRainy": False,
        "shadowLightCount": 1,
        "spawns": layout["spawns"],
        "sunPos": {"x": _SUN_POS[0], "y": _SUN_POS[1], "z": _SUN_POS[2]},
        **dists,
        "dustMotes": {"count": 140, "seed": 918273, "bounds": [64.0, 7.5, 80.0], "minY": 0.35},
        "batchStyles": {
            "depthWriteFalse": ["military_contact_shadows"],
            "polygonOffset": ["military_contact_shadows"],
        },
        "lights": {
            "hemi": {"sky": 0xA2C0DE, "ground": 0x564B3D, "intensity": 0.52},
            "dir": {"color": 0xFFE9C2, "intensity": 2.65, "pos": list(_SUN_POS), "ext": 28.0, "near": 4.0, "far": 150.0, "bias": -0.0004, "normalBias": 0.022},
        },
    }

    return assemble_unified_map_glb(
        map_id="military",
        static_nodes=[ground_node, *env_static],
        prototype_nodes=[*prop_protos, *env_protos],
        instanced_batches=[*prop_batches, *env_batches],
        bvh_proto_meshes=bvh_proto_meshes,
        bvh_instances=bvh_instances,
        map_meta=map_meta,
        texture_carrier_nodes=texture_carrier_nodes,
    )
