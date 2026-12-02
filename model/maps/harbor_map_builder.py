"""Unified single-GLB builder for Rainy Harbor ("Bến Cảng Mưa")."""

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
    create_lathe,
    create_plane,
    merge_meshes,
    transform_mesh,
)

from .harbor_spec import MAP_SEED, build_harbor_layout
from .textures import _encode_png, _height_to_normal_png
from .unified_builder import UnifiedInstancedBatch, assemble_unified_map_glb

_HARBOR_FOG_HEX = 0x050A11
_CONTAINER_PALETTE = (0x8C3A2B, 0x2C5878, 0x3B6A4A, 0xB08428, 0x6A7077, 0x6E3F55)
_LAMP_SPOTS = ((-6.5, -6.5), (6.5, -6.5), (-6.5, 6.5), (6.5, 6.5))
_MIST_SPOTS = ((-7.0, 1.8, -14.0), (8.0, 1.9, -18.0), (0.0, 2.1, -24.0), (-15.0, 2.0, -22.0), (14.0, 1.8, -12.0))
_FONT_CANDIDATES = (
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "C:/Windows/Fonts/arialbd.ttf",
    "C:/Windows/Fonts/segoeuib.ttf",
)


def _load_font(px: int) -> ImageFont.ImageFont | ImageFont.FreeTypeFont:
    for path in _FONT_CANDIDATES:
        try:
            return ImageFont.truetype(path, max(8, int(px)))
        except OSError:
            continue
    return ImageFont.load_default()


def _tile_noise_grid(width: int, height: int, scale_x: float, scale_y: float, period: int, seed_off: int) -> np.ndarray:
    """Vectorized periodic lattice noise matching public/js/harbor_map.js tileNoise."""
    ix = np.arange(period, dtype=np.int64)[None, :]
    iy = np.arange(period, dtype=np.int64)[:, None]
    with np.errstate(over="ignore"):
        mix = (ix * 374761393 + iy * 668265263 + seed_off) & 0xFFFFFFFF
        n = ((mix.astype(np.int32).astype(np.int64) * 1274126177) & 0xFFFFFFFF).astype(np.uint32)
        n2 = (n ^ (n >> np.uint32(13))).astype(np.int32).astype(np.int64)
        n3 = ((n2 * 1274126177) & 0xFFFFFFFF).astype(np.uint32)
        table = ((n3 ^ (n3 >> np.uint32(16))).astype(np.float64) / 4294967295.0).astype(np.float32)

    nx = (np.arange(width, dtype=np.float32) / width) * scale_x
    ny = (np.arange(height, dtype=np.float32) / height) * scale_y
    x0 = np.floor(nx).astype(np.int64) % period
    y0 = np.floor(ny).astype(np.int64) % period
    x1 = (x0 + 1) % period
    y1 = (y0 + 1) % period
    fx = (nx - np.floor(nx))[None, :]
    fy = (ny - np.floor(ny))[:, None]
    ux = fx * fx * (3.0 - 2.0 * fx)
    uy = fy * fy * (3.0 - 2.0 * fy)

    a = table[np.ix_(y0, x0)]
    b = table[np.ix_(y0, x1)]
    c = table[np.ix_(y1, x0)]
    d = table[np.ix_(y1, x1)]
    return (a * (1.0 - ux) + b * ux) * (1.0 - uy) + (c * (1.0 - ux) + d * ux) * uy


def _make_radial_sprite_png(size: int, stops: Sequence[tuple[float, tuple[int, int, int, float]]]) -> bytes:
    half = size * 0.5
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    r = np.clip(np.hypot(xx - half, yy - half) / half, 0.0, 1.0)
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


def _flip_plane_v(width: float, height: float) -> MeshData:
    p = create_plane(width, height)
    uv = p.uvs.copy()
    uv[:, 1] = 1.0 - uv[:, 1]
    return MeshData(positions=p.positions, normals=p.normals, uvs=uv, indices=p.indices)


def _synthesize_asphalt_maps(size: int, sr: Any) -> tuple[bytes, bytes, bytes, bytes]:
    """Synthesize wet harbor asphalt albedo, normal, MR, and detail normal PNGs."""
    puddle_defs = []
    for _ in range(18):
        ang = sr() * math.pi
        puddle_defs.append((
            0.22 + sr() * 0.56,
            0.22 + sr() * 0.56,
            0.06 + sr() * 0.07,
            0.04 + sr() * 0.05,
            math.cos(ang),
            math.sin(ang),
            0.80 + sr() * 0.20,
        ))

    px = (np.arange(size, dtype=np.float32) / size)[None, :]
    py = (np.arange(size, dtype=np.float32) / size)[:, None]
    edge_warp = (
        (_tile_noise_grid(size, size, 8.0, 8.0, 8, 17) - 0.5) * 0.42
        + (_tile_noise_grid(size, size, 22.0, 22.0, 22, 43) - 0.5) * 0.18
        + (_tile_noise_grid(size, size, 52.0, 52.0, 52, 79) - 0.5) * 0.07
    )
    puddle_mask = np.zeros((size, size), dtype=np.float32)
    for cx, cy, rx, ry, cs, sn, strength in puddle_defs:
        dx = ((px - cx + 0.5) % 1.0) - 0.5
        dy = ((py - cy + 0.5) % 1.0) - 0.5
        u = (dx * cs + dy * sn) / rx
        v = (-dx * sn + dy * cs) / ry
        d = np.sqrt(u * u + v * v) + edge_warp
        t_shore = np.clip((0.96 - d) / 0.20, 0.0, 1.0)
        s_val = np.where(d < 0.96, t_shore * t_shore * (3.0 - 2.0 * t_shore) * strength, 0.0)
        puddle_mask = np.maximum(puddle_mask, s_val)

    # 1. Albedo
    n_macro = _tile_noise_grid(size, size, 8.0, 8.0, 8, 31)
    n_mid = _tile_noise_grid(size, size, 32.0, 32.0, 32, 73)
    n_fine = _tile_noise_grid(size, size, 128.0, 128.0, 128, 137)
    base = (7.5 + n_macro * 4.5 + (0.40 * n_mid + 0.60 * n_fine) * 8.5) * (1.0 - puddle_mask * 0.42)
    albedo = np.stack([
        np.clip(np.round(base * 0.90), 2, 255),
        np.clip(np.round(base * 0.98), 3, 255),
        np.clip(np.round(base * 1.12), 4, 255),
    ], axis=-1).astype(np.uint8)

    # 2. Normal
    n_nfine = _tile_noise_grid(size, size, 96.0, 96.0, 96, 211)
    n_nmid = _tile_noise_grid(size, size, 32.0, 32.0, 32, 97)
    h_map = (0.62 * n_nfine + 0.38 * n_nmid) * (1.0 - np.minimum(1.0, puddle_mask * 1.15))
    dx = (np.roll(h_map, -1, axis=1) - np.roll(h_map, 1, axis=1)) * 1.15
    dy = (np.roll(h_map, -1, axis=0) - np.roll(h_map, 1, axis=0)) * 1.15
    normal = np.stack([
        np.clip(np.round(128.0 - dx * 48.0), 0, 255),
        np.clip(np.round(128.0 - dy * 48.0), 0, 255),
        np.full((size, size), 255.0, dtype=np.float32),
    ], axis=-1).astype(np.uint8)

    # 3. Metallic-Roughness (G = roughness, B = 255 for metallicFactor=0.04)
    damp_var = _tile_noise_grid(size, size, 18.0, 18.0, 18, 313)
    rough = (0.56 + 0.22 * damp_var) * (1.0 - puddle_mask) + 0.035 * puddle_mask
    mr = np.zeros((size, size, 3), dtype=np.uint8)
    mr[:, :, 0] = 255
    mr[:, :, 1] = np.clip(np.round(rough * 255.0), 8, 225).astype(np.uint8)
    mr[:, :, 2] = 255

    # 4. Detail normal (xy micro-bumps + z grit & crack darkening)
    g1 = _tile_noise_grid(size, size, 64.0, 64.0, 64, 509)
    g2 = _tile_noise_grid(size, size, 32.0, 32.0, 32, 617)
    g3 = _tile_noise_grid(size, size, 16.0, 16.0, 16, 733)
    d_h = (g1 ** 1.35) * 0.55 + g2 * 0.30 + g3 * 0.15

    wx = (_tile_noise_grid(size, size, 4.0, 4.0, 4, 811) - 0.5) * 0.32
    wy = (_tile_noise_grid(size, size, 4.0, 4.0, 4, 823) - 0.5) * 0.32
    r1_table = _tile_noise_grid(64, 64, 3.0, 3.0, 3, 911)
    r2_table = _tile_noise_grid(64, 64, 4.0, 4.0, 4, 977)
    iu1 = np.floor(((px + wx) % 1.0) * 64).astype(np.int64)
    iv1 = np.floor(((py + wy) % 1.0) * 64).astype(np.int64)
    iu2 = np.floor(((px - wy * 0.8) % 1.0) * 64).astype(np.int64)
    iv2 = np.floor(((py + wx * 0.8) % 1.0) * 64).astype(np.int64)
    c1 = np.maximum(0.0, 1.0 - np.abs(r1_table[iv1, iu1] - 0.5) / 0.032)
    c2 = np.maximum(0.0, 1.0 - np.abs(r2_table[iv2, iu2] - 0.5) / 0.028)
    det_crack = np.maximum(c1, c2)

    h_tot = d_h - det_crack * 0.28
    ddx = (np.roll(h_tot, -1, axis=1) - np.roll(h_tot, 1, axis=1)) * 1.85
    ddy = (np.roll(h_tot, -1, axis=0) - np.roll(h_tot, 1, axis=0)) * 1.85
    grit_val = 150.0 + (d_h - 0.45) * 165.0 - det_crack * 95.0
    detail_n = np.stack([
        np.clip(np.round(128.0 - ddx * 60.0), 0, 255),
        np.clip(np.round(128.0 - ddy * 60.0), 0, 255),
        np.clip(np.round(grit_val), 24, 255),
    ], axis=-1).astype(np.uint8)

    return _encode_png(albedo), _encode_png(normal), _encode_png(mr), _encode_png(detail_n)


def _make_container_texture_png(
    base_rgb: tuple[int, int, int],
    face_kind: int,
    width: int,
    height: int,
    sr: Any,
) -> bytes:
    """Synthesize corrugated weathered container face PNG matching harbor_map.js cTex."""
    rb = (44, 12, 10, 30)[face_kind]
    xs = np.arange(width, dtype=np.float32) / width
    rib = np.cos(xs * (2.0 * math.pi * rb))[None, :]
    arr = np.empty((height, width, 3), dtype=np.float32)
    for ch in range(3):
        arr[:, :, ch] = base_rgb[ch]
    pos_mask = rib > 0.0
    arr = np.where(pos_mask[..., None], arr * (1.0 - rib[..., None] * 0.12) + 255.0 * (rib[..., None] * 0.12), arr * (1.0 + rib[..., None] * 0.30))

    rail_h = max(2, int(round(height * 0.045)))
    arr[:rail_h, :, :] = base_rgb
    arr[height - rail_h :, :, :] = base_rgb

    # 65 rust drips (preserving exact PRNG call cadence)
    ys_col = np.arange(height, dtype=np.float32)
    for _ in range(65):
        x = int(sr() * width)
        y = int(sr() * height * 0.6)
        length = max(2, int(height * (0.1 + sr() * 0.5)))
        w_drip = max(1, int(round(1.0 + sr() * 3.0)))
        x1 = min(width, x + w_drip)
        y1 = min(height, y + length)
        if x >= width or y >= height or x1 <= x or y1 <= y:
            continue
        fade = (1.0 - (ys_col[y:y1] - y) / max(1.0, float(length))) * 0.45
        arr[y:y1, x:x1, :] = arr[y:y1, x:x1, :] * (1.0 - fade[:, None, None]) + np.array([120.0, 52.0, 18.0]) * fade[:, None, None]

    img = Image.fromarray(np.clip(np.round(arr), 0, 255).astype(np.uint8), mode="RGB")
    draw = ImageDraw.Draw(img)
    if face_kind == 0:
        code = f"MSKU {int(100000 + sr() * 899999)} {int(sr() * 9)}"
        scale = min(width / 1024.0, height / 512.0)
        draw.text((int(30 * scale), int(height * 0.1)), code, fill=(235, 235, 230), font=_load_font(int(56 * scale)))
        draw.text((int(width * 0.42), int(height * 0.3)), "HALDEN", fill=(235, 235, 230), font=_load_font(int(120 * scale)))
        draw.text((int(width * 0.42), int(height * 0.62)), "MAX GROSS 30480 KG   TARE 2220 KG", fill=(235, 235, 230), font=_load_font(int(30 * scale)))
    elif face_kind == 1:
        mid_x = width // 2
        draw.rectangle([mid_x - 2, rail_h, mid_x + 2, height - rail_h], fill=(12, 12, 12))

    # Bottom-up wet grime gradient (0.46h..h)
    out = np.asarray(img, dtype=np.float32)
    y_norm = np.arange(height, dtype=np.float32) / max(1.0, float(height - 1))
    g_stops = [(0.46, (35.0, 25.0, 15.0, 0.0)), (0.65, (14.0, 12.0, 10.0, 0.45)), (0.85, (4.0, 5.0, 7.0, 0.90)), (1.0, (1.0, 2.0, 3.0, 0.99))]
    for idx in range(len(g_stops) - 1):
        t0, c0 = g_stops[idx]
        t1, c1 = g_stops[idx + 1]
        mask = (y_norm >= t0) & (y_norm <= t1 if idx == len(g_stops) - 2 else y_norm < t1)
        frac = np.clip((y_norm - t0) / max(1e-6, t1 - t0), 0.0, 1.0)
        alpha = (c0[3] + (c1[3] - c0[3]) * frac)[:, None, None]
        col = np.stack([c0[ch] + (c1[ch] - c0[ch]) * frac for ch in range(3)], axis=-1)[:, None, :]
        out = np.where(mask[:, None, None], out * (1.0 - alpha) + col * alpha, out)

    return _encode_png(np.clip(np.round(out), 0, 255).astype(np.uint8))


def _make_contact_shadow_png() -> bytes:
    img = Image.new("RGBA", (256, 128), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rectangle([14, 12, 242, 116], fill=(0, 0, 0, 235))
    img = img.filter(ImageFilter.GaussianBlur(radius=9))
    draw2 = ImageDraw.Draw(img)
    draw2.rectangle([26, 22, 230, 106], fill=(0, 0, 0, 255))
    img = img.filter(ImageFilter.GaussianBlur(radius=2))
    return _encode_png(np.asarray(img, dtype=np.uint8))


def _make_box_face(
    n_vec: tuple[float, float, float],
    u_vec: tuple[float, float, float],
    v_vec: tuple[float, float, float],
    half_ext: tuple[float, float, float],
) -> MeshData:
    n = np.asarray(n_vec, dtype=np.float32)
    u = np.asarray(u_vec, dtype=np.float32)
    v = np.asarray(v_vec, dtype=np.float32)
    half = np.asarray(half_ext, dtype=np.float32)
    corners = [n - u - v, n + u - v, n + u + v, n - u + v]
    pos = np.array([c * half for c in corners], dtype=np.float32)
    norms = np.tile(n, (4, 1))
    # Upright [0,1] UVs for glTF flipY=false
    uvs = np.array([[0.0, 1.0], [1.0, 1.0], [1.0, 0.0], [0.0, 0.0]], dtype=np.float32)
    indices = np.array([0, 1, 2, 0, 2, 3], dtype=np.uint32)
    return MeshData(positions=pos, normals=norms, uvs=uvs, indices=indices)


def _make_sphere_mesh(radius: float, radial_segments: int = 8, lat_segments: int = 6) -> MeshData:
    profile = [
        (max(0.0, radius * math.cos(-math.pi * 0.5 + (i / lat_segments) * math.pi)), radius * math.sin(-math.pi * 0.5 + (i / lat_segments) * math.pi))
        for i in range(lat_segments + 1)
    ]
    return create_lathe(profile, segments=radial_segments, uv_scale=1.0)


def build_unified_harbor_glb(tex_size: int = 512, seed: int = MAP_SEED) -> bytes:
    """Build self-contained unified map_harbor.glb matching harbor_spec.build_harbor_layout."""
    if tex_size < 64 or tex_size > 1024 or (tex_size & (tex_size - 1)) != 0:
        raise ValueError(f"tex_size must be a power of 2 in [64, 1024], got {tex_size}")

    h_seed = 11

    def sr() -> float:
        nonlocal h_seed
        h_seed = (h_seed * 16807) % 2147483647
        return h_seed / 2147483647.0

    layout = build_harbor_layout(seed)
    g_albedo, g_normal, g_mr, asphalt_detail = _synthesize_asphalt_maps(tex_size, sr)

    lamp_halo_png = _make_radial_sprite_png(
        128,
        [(0.0, (255, 208, 132, 0.95)), (0.20, (255, 176, 84, 0.48)), (0.55, (195, 120, 40, 0.14)), (1.0, (0, 0, 0, 0.0))],
    )
    container_refl_png = _make_radial_sprite_png(
        128,
        [(0.0, (255, 255, 255, 0.0)), (0.19, (255, 255, 255, 0.0)), (0.42, (255, 255, 255, 0.34)), (0.75, (255, 255, 255, 0.16)), (1.0, (255, 255, 255, 0.0))],
    )
    mist_png = _make_radial_sprite_png(
        128,
        [(0.0, (105, 138, 172, 0.22)), (0.5, (65, 92, 124, 0.08)), (1.0, (0, 0, 0, 0.0))],
    )
    contact_shadow_png = _make_contact_shadow_png()

    # Shared corrugation normal maps for face kinds 0..3 (deduplicated across all 6 palettes)
    w_side = min(1024, tex_size * 2)
    w_end = max(128, tex_size // 2)
    h_tex = min(512, tex_size)
    rib_normals = {}
    for k, w_k, rb in ((0, w_side, 44), (1, w_end, 12), (2, w_end, 10), (3, w_end, 30)):
        xs = np.linspace(0.0, 1.0, w_k, dtype=np.float32)[None, :]
        wave = np.repeat(0.5 + 0.5 * np.cos(xs * (2.0 * math.pi * rb)), h_tex, axis=0)
        rib_normals[k] = _height_to_normal_png(wave, strength=1.4)

    palette_mats: list[dict[str, GLBMaterial]] = []
    for ci, hex_col in enumerate(_CONTAINER_PALETTE):
        rgb = ((hex_col >> 16) & 0xFF, (hex_col >> 8) & 0xFF, hex_col & 0xFF)
        tex_0 = _make_container_texture_png(rgb, 0, w_side, h_tex, sr)
        tex_1 = _make_container_texture_png(rgb, 1, w_end, h_tex, sr)
        tex_2 = _make_container_texture_png(rgb, 2, w_end, h_tex, sr)
        tex_3 = _make_container_texture_png(rgb, 3, w_end, h_tex, sr)
        palette_mats.append({
            "side": GLBMaterial(f"Harbor_Cont_P{ci}_Side", 0xFFFFFF, metalness=0.20, roughness=0.74, base_color_png=tex_0, normal_png=rib_normals[0], normal_scale=0.8),
            "door": GLBMaterial(f"Harbor_Cont_P{ci}_Door", 0xFFFFFF, metalness=0.20, roughness=0.74, base_color_png=tex_1, normal_png=rib_normals[1], normal_scale=0.8),
            "end": GLBMaterial(f"Harbor_Cont_P{ci}_End", 0xFFFFFF, metalness=0.20, roughness=0.74, base_color_png=tex_2, normal_png=rib_normals[2], normal_scale=0.8),
            "roof": GLBMaterial(f"Harbor_Cont_P{ci}_Roof", 0xFFFFFF, metalness=0.20, roughness=0.74, base_color_png=tex_3, normal_png=rib_normals[3], normal_scale=0.8),
        })

    # Ground mesh (130x130, repeat 4x4 baked into UVs)
    ground_mesh = transform_mesh(_flip_plane_v(130.0, 130.0), rotation=(-math.pi * 0.5, 0.0, 0.0))
    ground_mesh = MeshData(ground_mesh.positions, ground_mesh.normals, ground_mesh.uvs * 4.0, ground_mesh.indices)
    ground_node = GLBNode(
        "harbor_ground",
        mesh=ground_mesh,
        material=GLBMaterial(
            "Harbor_Ground",
            0xFFFFFF,
            metalness=0.04,
            roughness=1.0,
            base_color_png=g_albedo,
            metallic_roughness_png=g_mr,
            normal_png=g_normal,
            normal_scale=0.65,
        ),
        extras={"castShadow": False, "receiveShadow": True},
    )

    # Container face geometry templates (6.1 x 2.6 x 2.44)
    half_ext = (3.05, 1.30, 1.22)
    face_templates = {
        "side": merge_meshes([
            _make_box_face((0, 0, 1), (1, 0, 0), (0, 1, 0), half_ext),
            _make_box_face((0, 0, -1), (-1, 0, 0), (0, 1, 0), half_ext),
        ]),
        "door": _make_box_face((1, 0, 0), (0, 0, -1), (0, 1, 0), half_ext),
        "end": _make_box_face((-1, 0, 0), (0, 0, 1), (0, 1, 0), half_ext),
        "roof": _make_box_face((0, 1, 0), (1, 0, 0), (0, 0, -1), half_ext),
        "bottom": _make_box_face((0, -1, 0), (1, 0, 0), (0, 0, 1), half_ext),
    }

    palette_buckets: list[dict[str, list[MeshData]]] = [{k: [] for k in ("side", "door", "end", "roof")} for _ in _CONTAINER_PALETTE]
    bottom_meshes: list[MeshData] = []
    shadow_meshes: list[MeshData] = []
    refl_matrices: list[np.ndarray] = []
    refl_colors: list[float] = []
    shadow_base = _flip_plane_v(8.8, 5.0)

    for c in layout["containers"]:
        x, z, rot, ci = float(c["x"]), float(c["z"]), bool(c["rot"]), int(c["matIdx"])
        ry = math.pi * 0.5 if rot else 0.0
        ys = (1.285, 3.885) if c["stacked"] else (1.285,)
        for cy in ys:
            for fk in ("side", "door", "end", "roof"):
                palette_buckets[ci][fk].append(transform_mesh(face_templates[fk], translation=(x, cy, z), rotation=(0.0, ry, 0.0)))
            bottom_meshes.append(transform_mesh(face_templates["bottom"], translation=(x, cy, z), rotation=(0.0, ry, 0.0)))

        shadow_meshes.append(transform_mesh(shadow_base, translation=(x, 0.007, z), rotation=(-math.pi * 0.5, 0.0, ry)))

        cs, sn = math.cos(ry), math.sin(ry)
        mat4 = np.array([
            [cs, 0.0, sn, x],
            [0.0, 1.0, 0.0, 0.005],
            [-sn, 0.0, cs, z],
            [0.0, 0.0, 0.0, 1.0],
        ], dtype=np.float32)
        refl_matrices.append(mat4.T.reshape(-1))
        hex_col = _CONTAINER_PALETTE[ci]
        refl_colors.extend([
            (((hex_col >> 16) & 0xFF) / 255.0) * 0.55,
            (((hex_col >> 8) & 0xFF) / 255.0) * 0.55,
            ((hex_col & 0xFF) / 255.0) * 0.55,
        ])

    static_nodes: list[GLBNode] = [ground_node]
    for ci, bucket in enumerate(palette_buckets):
        children = [
            GLBNode(
                f"harbor_containers_p{ci}_{fk}",
                mesh=merge_meshes(bucket[fk]),
                material=palette_mats[ci][fk],
                extras={"castShadow": True, "receiveShadow": True},
            )
            for fk in ("side", "door", "end", "roof")
            if bucket[fk]
        ]
        if children:
            static_nodes.append(GLBNode(f"harbor_containers_p{ci}", children=children))
    if bottom_meshes:
        static_nodes.append(
            GLBNode(
                "harbor_containers_bottom",
                mesh=merge_meshes(bottom_meshes),
                material=GLBMaterial("Harbor_Cont_Bottom", 0x1B1D1F, roughness=0.9, metalness=0.1),
                extras={"castShadow": True, "receiveShadow": True},
            )
        )
    if shadow_meshes:
        static_nodes.append(
            GLBNode(
                "harbor_contact_shadows",
                mesh=merge_meshes(shadow_meshes),
                material=GLBMaterial("Harbor_ContactShadow", 0x000000, base_color_png=contact_shadow_png, transparent=True, unlit=True),
                extras={"renderOrder": 1, "depthWrite": False, "polygonOffset": -2, "castShadow": False, "receiveShadow": False},
            )
        )

    # Perimeter walls, lamp poles, lamp bulbs
    wall_meshes = [
        transform_mesh(create_box(w["w"], w["h"], w["d"], uv_scale=0.25), translation=(w["x"], w["h"] * 0.5, w["z"]))
        for w in layout["walls"]
    ]
    static_nodes.append(
        GLBNode(
            "harbor_perimeter_walls",
            mesh=merge_meshes(wall_meshes),
            material=GLBMaterial("Harbor_PerimeterWall", 0x1A2128, roughness=0.9, metalness=0.0),
            extras={"castShadow": False, "receiveShadow": False},
        )
    )

    base_pole = create_cylinder(0.07, 0.09, 6.2, radial_segments=8)
    base_bulb = _make_sphere_mesh(0.14, radial_segments=8, lat_segments=6)
    static_nodes.append(
        GLBNode(
            "harbor_lamp_poles",
            mesh=merge_meshes([transform_mesh(base_pole, translation=(lx, 3.1, lz)) for lx, lz in _LAMP_SPOTS]),
            material=GLBMaterial("Harbor_LampPole", 0x1B2128, metalness=0.6, roughness=0.5),
            extras={"castShadow": False, "receiveShadow": False},
        )
    )
    static_nodes.append(
        GLBNode(
            "harbor_lamp_bulbs",
            mesh=merge_meshes([transform_mesh(base_bulb, translation=(lx, 6.2, lz)) for lx, lz in _LAMP_SPOTS]),
            material=GLBMaterial("Harbor_LampBulb", 0xFFE4BE, unlit=True),
            extras={"castShadow": False, "receiveShadow": False},
        )
    )

    refl_proto = GLBNode(
        "proto_harbor_puddle_refl",
        mesh=transform_mesh(_flip_plane_v(8.2, 5.2), rotation=(-math.pi * 0.5, 0.0, 0.0)),
        material=GLBMaterial("Harbor_PuddleRefl", 0xFFFFFF, base_color_png=container_refl_png, transparent=True, opacity=0.44, unlit=True),
        extras={"depthWrite": False},
    )
    instanced_batches: list[UnifiedInstancedBatch] = []
    if refl_matrices:
        instanced_batches.append(
            UnifiedInstancedBatch(
                name="harbor_puddle_reflections",
                proto_node_name="proto_harbor_puddle_refl",
                matrices_flat=np.concatenate(refl_matrices).astype(np.float32),
                colors_flat=np.asarray(refl_colors, dtype=np.float32),
                cast_shadow=False,
                receive_shadow=False,
            )
        )

    carrier_quad = _flip_plane_v(0.05, 0.05)
    texture_carrier_nodes = [
        GLBNode(f"tex_{name}", mesh=carrier_quad, material=GLBMaterial(name, 0xFFFFFF, base_color_png=png))
        for name, png in (
            ("harbor_asphalt_detail", asphalt_detail),
            ("harbor_lamp_halo", lamp_halo_png),
            ("harbor_mist", mist_png),
        )
    ]

    map_meta: dict[str, Any] = {
        "fogColor": _HARBOR_FOG_HEX,
        "fogDensity": 0.025,
        "bounds": layout["bounds"],
        "isRainy": True,
        "shadowLightCount": 1,
        "spawns": layout["spawns"],
        "batchStyles": {"depthWriteFalse": ["harbor_puddle_reflections"]},
        "harborLampLights": [{"x": lx, "y": 6.2, "z": lz, "color": 0xFFA94D, "intensity": 1.55, "distance": 30.0, "decay": 1.75} for lx, lz in _LAMP_SPOTS],
        "harborLampHalos": [{"x": lx, "y": 6.2, "z": lz, "scale": 7.8, "opacity": 0.90} for lx, lz in _LAMP_SPOTS],
        "harborMistSpots": [{"x": mx, "y": my, "z": mz, "scaleX": 16.0, "scaleY": 6.0, "opacity": 0.16} for mx, my, mz in _MIST_SPOTS],
        "lights": {
            "hemi": {"sky": 0x28456B, "ground": 0x030509, "intensity": 0.28},
            "moon": {"color": 0x5B82B8, "intensity": 0.38, "pos": [-30.0, 50.0, 20.0], "ext": 50.0, "near": 0.5, "far": 140.0},
            "warmFill": {"color": 0xFFB45C, "intensity": 0.20, "pos": [12.0, 8.0, -6.0]},
        },
    }

    return assemble_unified_map_glb(
        map_id="harbor",
        static_nodes=static_nodes,
        prototype_nodes=[refl_proto],
        instanced_batches=instanced_batches,
        bvh_proto_meshes={},
        bvh_instances=[],
        map_meta=map_meta,
        texture_carrier_nodes=texture_carrier_nodes,
    )
