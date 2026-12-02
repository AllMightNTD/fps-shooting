"""Procedural PBR surface & prop textures for Khu Sa Mạc (Desert Canyon Compound — High-Realism Pass).

Generates seamless tiled PBR texture sets (512x512, compress_level=3):
  - desert_sand_*     : Fine windblown desert sand with broken organic micro-ripples (no loud stripes)
  - desert_dirt_*     : Compacted reddish-ochre dirt road with dusty vehicle grit & mud-crack detail
  - desert_gravel_*   : Coarse rocky scree, fractured sandstone gravel & talus pebbles
  - desert_rock_*     : Deeply fissured Navajo red/terracotta stratified canyon sandstone
  - desert_adobe_*    : Sun-baked mudbrick stucco with trowel texture, exposed clay brick & warm dust
  - desert_bunker_*   : Monolithic poured military concrete (wide horizontal formwork bands, drip stains, NO grid-brick look)
  - desert_wood_*     : Sun-bleached weathered desert timber planks
  - desert_steel_*    : Dusty dark gunmetal structural steel with subtle rust
  - desert_grate_*    : Industrial steel bar grating (alpha cutout for crisp shadows)
  - desert_camo_net_* : Perforated olive-tan military camouflage netting (alpha cutout for dappled shadows)
"""

from __future__ import annotations

from dataclasses import dataclass
import io
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from .textures import _encode_png, _height_to_normal_png, _make_mr_png, _periodic_fbm


def _encode_rgba_png(arr_u8: np.ndarray, compress_level: int = 3) -> bytes:
    img = Image.fromarray(arr_u8, mode="RGBA")
    buf = io.BytesIO()
    img.save(buf, format="PNG", compress_level=compress_level)
    return buf.getvalue()


@dataclass(frozen=True)
class DesertTextures:
    """Bundled PBR textures for desert canyon terrain, splat layers, modular structures & .glb props."""

    sand_albedo: bytes
    sand_mr: bytes
    sand_normal: bytes

    dirt_albedo: bytes
    dirt_mr: bytes
    dirt_normal: bytes

    gravel_albedo: bytes
    gravel_mr: bytes
    gravel_normal: bytes

    rock_albedo: bytes
    rock_mr: bytes
    rock_normal: bytes

    adobe_albedo: bytes
    adobe_mr: bytes
    adobe_normal: bytes

    bunker_albedo: bytes
    bunker_mr: bytes
    bunker_normal: bytes

    wood_albedo: bytes
    wood_mr: bytes
    wood_normal: bytes

    steel_albedo: bytes
    steel_mr: bytes
    steel_normal: bytes

    grate_rgba: bytes
    grate_mr: bytes
    grate_normal: bytes

    camo_net_rgba: bytes

    jeep_albedo: bytes
    jeep_mr: bytes
    jeep_normal: bytes

    ammo_albedo: bytes
    ammo_mr: bytes
    ammo_normal: bytes

    sandbag_albedo: bytes
    sandbag_mr: bytes
    sandbag_normal: bytes


def _build_sand_pbr(size: int, seed: int) -> tuple[bytes, bytes, bytes]:
    """Fine windblown desert sand with subtle broken organic ripples & quartz grit (zero loud stripes)."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = xx / size
    v = yy / size
    macro = _periodic_fbm(size, seed=seed + 1, octaves=(4, 8, 16))
    mid = _periodic_fbm(size, seed=seed + 2, octaves=(8, 16, 32))
    grain = _periodic_fbm(size, seed=seed + 3, octaves=(32, 64, 128))
    ripple_mask = np.clip((macro - 0.32) * 1.9, 0.0, 1.0)

    # Subtle wind-broken ripples modulated by macro mask so ground never looks uniformly striped
    phase = (u * 5.0 + v * 3.0) * (2.0 * np.pi) + (macro - 0.5) * 6.5 + (mid - 0.5) * 2.2
    ripples = (0.5 + 0.5 * np.sin(phase)) * ripple_mask
    pebbles = np.clip((grain - 0.76) * 4.4, 0.0, 1.0)
    height = np.clip(0.18 * ripples + 0.42 * macro + 0.26 * mid + 0.14 * grain + 0.12 * pebbles, 0.0, 1.0)

    # Warm sandy desert ochre-tan with organic tonal breakup
    t = np.clip(0.48 * macro + 0.32 * mid + 0.20 * ripples, 0.0, 1.0)
    r = 176.0 + t * 38.0 - pebbles * 28.0 + (grain - 0.5) * 16.0
    g = 132.0 + t * 34.0 - pebbles * 24.0 + (grain - 0.5) * 13.0
    b = 88.0 + t * 26.0 - pebbles * 18.0 + (grain - 0.5) * 10.0
    albedo = np.stack([np.clip(r, 42, 232), np.clip(g, 32, 204), np.clip(b, 22, 166)], axis=-1).astype(np.uint8)

    rough = np.clip(0.88 + (1.0 - ripples) * 0.07 + pebbles * 0.04, 0.82, 0.98)
    metal = np.zeros_like(rough)
    return _encode_png(albedo), _make_mr_png(rough, metal), _height_to_normal_png(height, strength=2.4)


def _build_compacted_dirt_pbr(size: int, seed: int) -> tuple[bytes, bytes, bytes]:
    """Compacted dusty ochre-sienna dirt road with crisp fine desiccation cracks & embedded mineral grit."""
    macro = _periodic_fbm(size, seed=seed + 81, octaves=(4, 8, 16))
    mid = _periodic_fbm(size, seed=seed + 82, octaves=(16, 32, 64))
    fine = _periodic_fbm(size, seed=seed + 83, octaves=(32, 64, 128))
    crack_src = _periodic_fbm(size, seed=seed + 84, octaves=(16, 32, 64))
    # Crisp thin hairline desert hardpan cracks (never wide blurry mud blotches)
    cracks = np.power(np.clip(1.0 - np.abs((crack_src - 0.5) * 2.0), 0.0, 1.0), 14.0) * 0.52
    stones = np.clip((fine - 0.68) * 3.9, 0.0, 1.0)

    height = np.clip(0.38 * macro + 0.34 * mid + 0.22 * fine + 0.16 * stones - cracks * 0.38, 0.0, 1.0)
    # Warm sun-baked terracotta hardpack with fine mineral flecks
    r = (152.0 + macro * 32.0 + (mid - 0.5) * 22.0 + (fine - 0.5) * 16.0 - stones * 18.0) * (1.0 - cracks * 0.34)
    g = (110.0 + macro * 26.0 + (mid - 0.5) * 18.0 + (fine - 0.5) * 13.0 - stones * 16.0) * (1.0 - cracks * 0.36)
    b = (72.0 + macro * 18.0 + (mid - 0.5) * 13.0 + (fine - 0.5) * 9.0 - stones * 12.0) * (1.0 - cracks * 0.34)
    albedo = np.stack([np.clip(r, 36, 216), np.clip(g, 28, 182), np.clip(b, 20, 142)], axis=-1).astype(np.uint8)

    rough = np.clip(0.84 + cracks * 0.10 + (1.0 - fine) * 0.06, 0.78, 0.97)
    metal = np.zeros_like(rough)
    return _encode_png(albedo), _make_mr_png(rough, metal), _height_to_normal_png(height, strength=3.6)


def _build_gravel_scree_pbr(size: int, seed: int) -> tuple[bytes, bytes, bytes]:
    """Coarse desert gravel, fractured red-sandstone scree chips & dusty quarry floor rubble."""
    macro = _periodic_fbm(size, seed=seed + 91, octaves=(4, 8, 16))
    chips_a = _periodic_fbm(size, seed=seed + 92, octaves=(16, 32, 64))
    chips_b = _periodic_fbm(size, seed=seed + 93, octaves=(32, 64, 128))

    # Crisp angular rock fragments peeking through compacted canyon dust
    stone_hi = np.clip((chips_a - 0.54) * 3.4, 0.0, 1.0)
    stone_sm = np.clip((chips_b - 0.60) * 3.6, 0.0, 1.0)
    stones = np.clip(np.maximum(stone_hi, stone_sm * 0.82), 0.0, 1.0)
    height = np.clip(0.32 * macro + 0.42 * stones + 0.26 * chips_b, 0.0, 1.0)

    # Mix dusty pale sand bed with darker red-brown & warm grey angular sandstone scree chips
    base_r = 152.0 + macro * 28.0
    base_g = 112.0 + macro * 24.0
    base_b = 76.0 + macro * 18.0
    chip_var = (chips_b - 0.5) * 36.0
    r = base_r * (1.0 - stones * 0.55) + (116.0 + chip_var) * (stones * 0.55)
    g = base_g * (1.0 - stones * 0.55) + (74.0 + chip_var * 0.75) * (stones * 0.55)
    b = base_b * (1.0 - stones * 0.55) + (50.0 + chip_var * 0.55) * (stones * 0.55)
    albedo = np.stack([np.clip(r, 28, 218), np.clip(g, 22, 186), np.clip(b, 16, 148)], axis=-1).astype(np.uint8)

    rough = np.clip(0.86 + stones * 0.09, 0.80, 0.98)
    metal = np.zeros_like(rough)
    return _encode_png(albedo), _make_mr_png(rough, metal), _height_to_normal_png(height, strength=4.4)


def _build_sandstone_rock_pbr(size: int, seed: int) -> tuple[bytes, bytes, bytes]:
    """Sun-baked Navajo sandstone with natural horizontal sedimentary bedding & crisp granular grit (zero wormy spider-veins)."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = xx / size
    v = yy / size

    warp = _periodic_fbm(size, seed=seed + 11, octaves=(4, 8, 16))
    detail = _periodic_fbm(size, seed=seed + 12, octaves=(16, 32, 64, 128))
    grit = _periodic_fbm(size, seed=seed + 13, octaves=(32, 64, 128))
    block_n = _periodic_fbm(size, seed=seed + 14, octaves=(4, 16))

    # Crisp wind-eroded horizontal sedimentary sandstone laminations with mild gentle wave
    sy = (v + (warp - 0.5) * 0.055 + (block_n - 0.5) * 0.025) * (2.0 * np.pi)
    strata_a = 0.5 + 0.5 * np.sin(sy * 3.0 + warp * 0.9)
    strata_b = 0.5 + 0.5 * np.sin(sy * 11.0 + 1.4 + warp * 1.6)
    strata_c = 0.5 + 0.5 * np.sin(sy * 29.0 + detail * 1.4)
    strata = 0.42 * strata_a + 0.36 * strata_b + 0.22 * strata_c

    # Thin crisp sedimentary bedding joints & subtle vertical blocky clefts (no dark meandering veins!)
    horiz_seam = np.power(np.clip(1.0 - np.abs(np.sin(sy * 5.0 + warp * 0.4)), 0.0, 1.0), 18.0)
    vert_joint = np.power(np.clip(1.0 - np.abs(np.sin((u + (warp - 0.5) * 0.04) * 2.0 * np.pi * 3.0)), 0.0, 1.0), 20.0) * 0.55
    crevice = np.clip(horiz_seam * 0.85 + vert_joint * (0.4 + 0.6 * block_n), 0.0, 1.0)

    terraced = np.floor(strata * 5.0) / 5.0 * 0.34 + strata * 0.66
    height = np.clip(0.46 * terraced + 0.34 * detail + 0.20 * grit - crevice * 0.36, 0.0, 1.0)

    # Rich warm desert terracotta & burnt-ochre sandstone
    band_warm = np.clip(0.54 * strata_a + 0.46 * strata_b, 0.0, 1.0)
    pale_ledge = np.clip((strata_c - 0.64) * 2.6, 0.0, 1.0) * 0.38
    r = (146.0 + band_warm * 56.0 + pale_ledge * 32.0 + (detail - 0.5) * 22.0 + (grit - 0.5) * 14.0) * (1.0 - crevice * 0.30)
    g = (92.0 + band_warm * 44.0 + pale_ledge * 28.0 + (detail - 0.5) * 16.0 + (grit - 0.5) * 11.0) * (1.0 - crevice * 0.32)
    b = (60.0 + band_warm * 30.0 + pale_ledge * 20.0 + (detail - 0.5) * 12.0 + (grit - 0.5) * 8.0) * (1.0 - crevice * 0.30)
    albedo = np.stack([np.clip(r, 34, 232), np.clip(g, 24, 196), np.clip(b, 18, 156)], axis=-1).astype(np.uint8)

    rough = np.clip(0.85 + crevice * 0.11 + (1.0 - detail) * 0.06, 0.78, 0.99)
    metal = np.zeros_like(rough)
    return _encode_png(albedo), _make_mr_png(rough, metal), _height_to_normal_png(height, strength=4.2)


def _build_adobe_pbr(size: int, seed: int) -> tuple[bytes, bytes, bytes]:
    """Sun-baked weathered mudbrick stucco with exposed clay patches, dust wash & trowel relief."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = xx / size
    v = yy / size

    plaster = _periodic_fbm(size, seed=seed + 21, octaves=(4, 8, 16, 32))
    grit = _periodic_fbm(size, seed=seed + 22, octaves=(32, 64, 128))
    peel_mask = np.clip((_periodic_fbm(size, seed=seed + 23, octaves=(4, 8)) - 0.62) * 3.8, 0.0, 1.0)
    stain = _periodic_fbm(size, seed=seed + 24, octaves=(4, 16))

    rows = 12.0
    cols = 6.0
    row_idx = np.floor(v * rows)
    brick_u = (u * cols + (row_idx % 2.0) * 0.5) % 1.0
    brick_v = (v * rows) % 1.0
    mortar = ((brick_u < 0.07) | (brick_u > 0.93) | (brick_v < 0.12) | (brick_v > 0.88)).astype(np.float32)
    brick_relief = (1.0 - mortar * 0.82) * peel_mask

    height = np.clip(0.55 * plaster + 0.24 * grit - peel_mask * 0.25 + brick_relief * 0.19, 0.0, 1.0)

    r = 178.0 + (plaster - 0.5) * 34.0 - peel_mask * 34.0 - mortar * peel_mask * 22.0 + (grit - 0.5) * 16.0
    g = 140.0 + (plaster - 0.5) * 28.0 - peel_mask * 30.0 - mortar * peel_mask * 18.0 + (grit - 0.5) * 13.0
    b = 98.0 + (plaster - 0.5) * 22.0 - peel_mask * 24.0 - mortar * peel_mask * 14.0 + (grit - 0.5) * 10.0
    tint = 0.88 + 0.18 * stain
    albedo = np.stack([
        np.clip(r * tint, 34, 228),
        np.clip(g * tint, 26, 198),
        np.clip(b * tint, 18, 158),
    ], axis=-1).astype(np.uint8)

    rough = np.clip(0.86 + peel_mask * 0.09 + (1.0 - plaster) * 0.06, 0.80, 0.98)
    metal = np.zeros_like(rough)
    return _encode_png(albedo), _make_mr_png(rough, metal), _height_to_normal_png(height, strength=3.0)


def _build_bunker_concrete_pbr(size: int, seed: int) -> tuple[bytes, bytes, bytes]:
    """Monolithic weathered military poured concrete (wide horizontal formwork bands, rain/rust streaks, NO tile/brick grid)."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = xx / size
    v = yy / size

    macro = _periodic_fbm(size, seed=seed + 31, octaves=(4, 8, 16))
    pits = _periodic_fbm(size, seed=seed + 32, octaves=(16, 32, 64))
    dust_n = _periodic_fbm(size, seed=seed + 33, octaves=(4, 8, 16))
    # Vertical rain/dust streaks stretched along V
    streak = _periodic_fbm(size, seed=seed + 34, octaves=(16, 32)) * 0.55 + _periodic_fbm(size, seed=seed + 35, octaves=(4, 8)) * 0.45

    # Subtle wide poured-concrete horizontal lift lines only (no small block grid!)
    lift_line = ((v * 2.0) % 1.0 < 0.012).astype(np.float32)
    # Faint formwork board grain horizontally
    board_grain = 0.5 + 0.5 * np.sin((v * 16.0 + macro * 0.6) * (2.0 * np.pi))
    # Recessed small circular formwork tie holes widely spaced
    hu = ((u * 2.0 + 0.25) % 1.0) - 0.5
    hv = ((v * 2.0 + 0.50) % 1.0) - 0.5
    tie_holes = (np.hypot(hu, hv) < 0.024).astype(np.float32)

    height = np.clip(0.52 * macro + 0.28 * pits + 0.08 * board_grain - lift_line * 0.30 - tie_holes * 0.44, 0.0, 1.0)

    # Warm sun-baked desert sandstone-tinted bunker concrete stained with ochre sand dust & drip streaks (zero sterile blue-grey)
    sand_dust = np.clip((dust_n - 0.24) * 1.15, 0.18, 0.74)
    drip_dark = np.clip((streak - 0.52) * 1.45, 0.0, 0.40)
    grey = (118.0 + (macro - 0.5) * 34.0 + (pits - 0.5) * 20.0 - lift_line * 22.0 - tie_holes * 40.0) * (1.0 - drip_dark * 0.48)
    r = grey * 1.09 * (1.0 - sand_dust * 0.52) + 190.0 * (sand_dust * 0.52)
    g = grey * 0.99 * (1.0 - sand_dust * 0.52) + 148.0 * (sand_dust * 0.52)
    b = grey * 0.80 * (1.0 - sand_dust * 0.52) + 98.0 * (sand_dust * 0.52)
    albedo = np.stack([np.clip(r, 28, 214), np.clip(g, 24, 194), np.clip(b, 18, 162)], axis=-1).astype(np.uint8)

    rough = np.clip(0.84 + lift_line * 0.08 + (1.0 - macro) * 0.08 + drip_dark * 0.05, 0.76, 0.98)
    metal = np.full_like(rough, 0.02)
    return _encode_png(albedo), _make_mr_png(rough, metal), _height_to_normal_png(height, strength=3.1)


def _build_desert_wood_pbr(size: int, seed: int) -> tuple[bytes, bytes, bytes]:
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    v = yy / size

    planks = 8.0
    plank_id = np.floor(v * planks).astype(np.int32)
    plank_v = (v * planks) % 1.0
    seam = ((plank_v < 0.055) | (plank_v > 0.945)).astype(np.float32)

    fiber_base = _periodic_fbm(size, seed=seed + 41, octaves=(4, 16, 32))
    grain_wave = 0.5 + 0.5 * np.sin((v * 48.0 + fiber_base * 6.5) * (2.0 * np.pi))
    rng = np.random.default_rng(seed + 42)
    plank_shade = rng.uniform(0.80, 1.15, size=int(planks)).astype(np.float32)[plank_id]
    dust = _periodic_fbm(size, seed=seed + 43, octaves=(8, 16))

    height = np.clip(0.45 * fiber_base + 0.28 * grain_wave + 0.12 * dust - seam * 0.55, 0.0, 1.0)
    r = (124.0 + grain_wave * 24.0 + (dust - 0.5) * 26.0) * plank_shade * (1.0 - seam * 0.62)
    g = (90.0 + grain_wave * 18.0 + (dust - 0.5) * 20.0) * plank_shade * (1.0 - seam * 0.64)
    b = (62.0 + grain_wave * 12.0 + (dust - 0.5) * 14.0) * plank_shade * (1.0 - seam * 0.64)
    albedo = np.stack([np.clip(r, 18, 212), np.clip(g, 14, 174), np.clip(b, 10, 134)], axis=-1).astype(np.uint8)

    rough = np.clip(0.82 + seam * 0.14 + (1.0 - grain_wave) * 0.08, 0.74, 0.97)
    metal = np.zeros_like(rough)
    return _encode_png(albedo), _make_mr_png(rough, metal), _height_to_normal_png(height, strength=3.4)


def _build_desert_steel_pbr(size: int, seed: int) -> tuple[bytes, bytes, bytes]:
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = xx / size
    v = yy / size

    wear = _periodic_fbm(size, seed=seed + 51, octaves=(4, 8, 16, 32))
    rust = np.clip((_periodic_fbm(size, seed=seed + 52, octaves=(8, 16, 32)) - 0.52) * 2.8, 0.0, 1.0)
    seam = (((u * 2.0) % 1.0 < 0.018) | ((v * 2.0) % 1.0 < 0.018)).astype(np.float32)

    height = np.clip(0.52 * wear - seam * 0.35 + rust * 0.10, 0.0, 1.0)
    base = 70.0 + (wear - 0.5) * 28.0 - seam * 24.0
    r = base * (1.0 - rust * 0.58) + 126.0 * (rust * 0.58)
    g = base * (1.0 - rust * 0.58) + 84.0 * (rust * 0.58)
    b = base * 1.02 * (1.0 - rust * 0.58) + 56.0 * (rust * 0.58)
    albedo = np.stack([np.clip(r, 20, 182), np.clip(g, 20, 162), np.clip(b, 20, 150)], axis=-1).astype(np.uint8)

    rough = np.clip(0.48 + rust * 0.38 + (1.0 - wear) * 0.12, 0.38, 0.92)
    metal = np.clip(0.74 - rust * 0.56, 0.12, 0.84)
    return _encode_png(albedo), _make_mr_png(rough, metal), _height_to_normal_png(height, strength=2.4)


def _build_desert_grate_pbr(size: int, seed: int) -> tuple[bytes, bytes, bytes]:
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = (xx / size * 10.0) % 1.0
    v = (yy / size * 10.0) % 1.0

    bar = ((u < 0.22) | (u > 0.78) | (v < 0.22) | (v > 0.78)).astype(np.float32)
    solid = bar
    dust = _periodic_fbm(size, seed=seed + 61, octaves=(8, 16))

    rgba = np.zeros((size, size, 4), dtype=np.uint8)
    base = 74.0 + (dust - 0.5) * 24.0
    rgba[:, :, 0] = np.clip(base + 14.0, 22, 168).astype(np.uint8)
    rgba[:, :, 1] = np.clip(base + 6.0, 22, 158).astype(np.uint8)
    rgba[:, :, 2] = np.clip(base - 2.0, 20, 148).astype(np.uint8)
    rgba[:, :, 3] = np.where(solid > 0.5, 255, 0).astype(np.uint8)

    rough = np.clip(0.56 + dust * 0.26, 0.42, 0.88)
    metal = np.clip(0.70 - dust * 0.32, 0.25, 0.82)
    return _encode_rgba_png(rgba), _make_mr_png(rough, metal), _height_to_normal_png(solid, strength=2.6)


def _build_camo_net_rgba(size: int, seed: int) -> bytes:
    """Perforated military desert-olive & khaki camouflage netting RGBA texture."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    patch_a = _periodic_fbm(size, seed=seed + 101, octaves=(8, 16, 32))
    patch_b = _periodic_fbm(size, seed=seed + 102, octaves=(16, 32, 64))

    # Mesh rope grid + organic leaf cutout cloth strips
    u = (xx / size * 14.0) % 1.0
    v = (yy / size * 14.0) % 1.0
    rope = ((u < 0.08) | (v < 0.08)).astype(np.float32)
    foliage = (patch_b > 0.38).astype(np.float32)
    alpha = np.clip(np.maximum(rope * 0.9, foliage), 0.0, 1.0)

    # Desert camo blend: dusty khaki tan, dry olive drab, warm brown
    olive_mask = (patch_a > 0.52).astype(np.float32)
    dark_mask = (patch_a < 0.34).astype(np.float32)
    r = 164.0 * (1.0 - olive_mask) * (1.0 - dark_mask) + 106.0 * olive_mask + 114.0 * dark_mask
    g = 138.0 * (1.0 - olive_mask) * (1.0 - dark_mask) + 102.0 * olive_mask + 86.0 * dark_mask
    b = 98.0 * (1.0 - olive_mask) * (1.0 - dark_mask) + 70.0 * olive_mask + 60.0 * dark_mask
    rgba = np.zeros((size, size, 4), dtype=np.uint8)
    rgba[:, :, 0] = np.clip(r + (patch_b - 0.5) * 24.0, 24, 210).astype(np.uint8)
    rgba[:, :, 1] = np.clip(g + (patch_b - 0.5) * 20.0, 22, 190).astype(np.uint8)
    rgba[:, :, 2] = np.clip(b + (patch_b - 0.5) * 16.0, 18, 150).astype(np.uint8)
    rgba[:, :, 3] = np.where(alpha > 0.45, 255, 0).astype(np.uint8)
    return _encode_rgba_png(rgba)


def _build_desert_jeep_pbr(size: int, seed: int) -> tuple[bytes, bytes, bytes]:
    wear = _periodic_fbm(size, seed=seed + 71, octaves=(4, 8, 16, 32))
    dust = np.clip((_periodic_fbm(size, seed=seed + 72, octaves=(4, 8, 16)) - 0.44) * 1.6, 0.0, 0.65)
    scratch = np.clip((_periodic_fbm(size, seed=seed + 73, octaves=(16, 32)) - 0.72) * 3.5, 0.0, 1.0)

    r = (94.0 + (wear - 0.5) * 18.0) * (1.0 - dust * 0.52) + 184.0 * (dust * 0.52) + scratch * 26.0
    g = (92.0 + (wear - 0.5) * 16.0) * (1.0 - dust * 0.52) + 146.0 * (dust * 0.52) + scratch * 24.0
    b = (64.0 + (wear - 0.5) * 14.0) * (1.0 - dust * 0.52) + 102.0 * (dust * 0.52) + scratch * 22.0
    albedo = np.stack([np.clip(r, 26, 212), np.clip(g, 26, 194), np.clip(b, 18, 160)], axis=-1).astype(np.uint8)

    rough = np.clip(0.66 + dust * 0.24 - scratch * 0.26, 0.34, 0.94)
    metal = np.clip(0.28 - dust * 0.22 + scratch * 0.50, 0.04, 0.80)
    return _encode_png(albedo), _make_mr_png(rough, metal), _height_to_normal_png(wear * 0.7 + scratch * 0.3, strength=1.8)


def _build_ammo_crate_pbr(size: int, seed: int) -> tuple[bytes, bytes, bytes]:
    """Military olive-green tactical ammo crate texture with yellow stencil bands & dusty wear."""
    wear = _periodic_fbm(size, seed=seed + 111, octaves=(4, 8, 16, 32))
    dust = np.clip((_periodic_fbm(size, seed=seed + 112, octaves=(8, 16)) - 0.52) * 1.4, 0.0, 0.45)

    r = (66.0 + (wear - 0.5) * 18.0) * (1.0 - dust * 0.48) + 178.0 * (dust * 0.48)
    g = (82.0 + (wear - 0.5) * 20.0) * (1.0 - dust * 0.48) + 142.0 * (dust * 0.48)
    b = (52.0 + (wear - 0.5) * 14.0) * (1.0 - dust * 0.48) + 96.0 * (dust * 0.48)
    rgb = np.stack([np.clip(r, 22, 200), np.clip(g, 28, 188), np.clip(b, 18, 148)], axis=-1).astype(np.uint8)

    # Stamp crisp yellow military stencil marking bars onto crate faces
    img = Image.fromarray(rgb, mode="RGB")
    draw = ImageDraw.Draw(img)
    s = size
    draw.rectangle([int(s * 0.14), int(s * 0.40), int(s * 0.86), int(s * 0.45)], fill=(208, 174, 62))
    draw.rectangle([int(s * 0.22), int(s * 0.52), int(s * 0.52), int(s * 0.58)], fill=(198, 166, 58))
    draw.rectangle([int(s * 0.58), int(s * 0.52), int(s * 0.78), int(s * 0.58)], fill=(198, 166, 58))
    arr = np.asarray(img, dtype=np.uint8)

    rough = np.clip(0.72 + dust * 0.20, 0.58, 0.94)
    metal = np.clip(0.18 - dust * 0.14, 0.02, 0.32)
    return _encode_png(arr), _make_mr_png(rough, metal), _height_to_normal_png(wear, strength=2.0)


def _build_burlap_sandbag_pbr(size: int, seed: int) -> tuple[bytes, bytes, bytes]:
    """Natural weathered desert burlap cloth with organic irregular jute fibers & cloth creases (zero regular grid)."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = xx / size
    v = yy / size

    macro = _periodic_fbm(size, seed=seed + 121, octaves=(4, 8, 16))
    crease = _periodic_fbm(size, seed=seed + 122, octaves=(8, 16, 32))
    fiber_fine = _periodic_fbm(size, seed=seed + 124, octaves=(32, 64, 128))
    dust = np.clip((_periodic_fbm(size, seed=seed + 123, octaves=(4, 16)) - 0.42) * 1.5, 0.0, 0.62)
    # Irregular organic warped burlap fibers + cloth fold crease lines (zero repetitive checkerboard dots!)
    warp_t = 0.5 + 0.5 * np.sin((u * 92.0 + (macro - 0.5) * 3.8 + (crease - 0.5) * 1.6) * (2.0 * np.pi))
    weft_t = 0.5 + 0.5 * np.sin((v * 92.0 + (crease - 0.5) * 3.6 + (macro - 0.5) * 1.5) * (2.0 * np.pi))
    linen = 0.36 * warp_t + 0.36 * weft_t + 0.28 * fiber_fine
    fold_crease = np.power(np.clip(1.0 - np.abs((crease - 0.5) * 2.0), 0.0, 1.0), 6.0) * 0.38

    height = np.clip(0.36 * macro + 0.28 * crease + 0.36 * linen - fold_crease * 0.5, 0.0, 1.0)
    r = (146.0 + (macro - 0.5) * 28.0 + (linen - 0.5) * 14.0) * (1.0 - dust * 0.32 - fold_crease * 0.28) + 188.0 * (dust * 0.32)
    g = (118.0 + (macro - 0.5) * 24.0 + (linen - 0.5) * 12.0) * (1.0 - dust * 0.32 - fold_crease * 0.30) + 148.0 * (dust * 0.32)
    b = (82.0 + (macro - 0.5) * 18.0 + (linen - 0.5) * 9.0) * (1.0 - dust * 0.32 - fold_crease * 0.28) + 102.0 * (dust * 0.32)
    albedo = np.stack([np.clip(r, 34, 214), np.clip(g, 28, 186), np.clip(b, 20, 146)], axis=-1).astype(np.uint8)

    rough = np.clip(0.90 + (1.0 - linen) * 0.07 + fold_crease * 0.04, 0.84, 0.99)
    metal = np.zeros_like(rough)
    return _encode_png(albedo), _make_mr_png(rough, metal), _height_to_normal_png(height, strength=2.8)


def build_desert_textures(
    tex_size: int = 256,
    seed: int = 909,
    surface_size: int | None = None,
) -> DesertTextures:
    """Build all PBR textures for Khu Sa Mạc terrain, splat layers, structures & modular .glb props."""
    prop_sz = max(128, min(512, tex_size))
    surf_sz = max(128, min(512, surface_size if surface_size is not None else max(512, prop_sz)))

    sand_a, sand_mr, sand_n = _build_sand_pbr(surf_sz, seed)
    dirt_a, dirt_mr, dirt_n = _build_compacted_dirt_pbr(surf_sz, seed + 50)
    gravel_a, gravel_mr, gravel_n = _build_gravel_scree_pbr(surf_sz, seed + 75)
    rock_a, rock_mr, rock_n = _build_sandstone_rock_pbr(surf_sz, seed + 100)
    adobe_a, adobe_mr, adobe_n = _build_adobe_pbr(surf_sz, seed + 200)
    bunker_a, bunker_mr, bunker_n = _build_bunker_concrete_pbr(surf_sz, seed + 300)
    wood_a, wood_mr, wood_n = _build_desert_wood_pbr(surf_sz, seed + 400)
    steel_a, steel_mr, steel_n = _build_desert_steel_pbr(prop_sz, seed + 500)
    grate_rgba, grate_mr, grate_n = _build_desert_grate_pbr(prop_sz, seed + 600)
    camo_net_rgba = _build_camo_net_rgba(prop_sz, seed + 650)
    jeep_a, jeep_mr, jeep_n = _build_desert_jeep_pbr(prop_sz, seed + 700)
    ammo_a, ammo_mr, ammo_n = _build_ammo_crate_pbr(prop_sz, seed + 800)
    sb_a, sb_mr, sb_n = _build_burlap_sandbag_pbr(surf_sz, seed + 900)

    return DesertTextures(
        sand_albedo=sand_a,
        sand_mr=sand_mr,
        sand_normal=sand_n,
        dirt_albedo=dirt_a,
        dirt_mr=dirt_mr,
        dirt_normal=dirt_n,
        gravel_albedo=gravel_a,
        gravel_mr=gravel_mr,
        gravel_normal=gravel_n,
        rock_albedo=rock_a,
        rock_mr=rock_mr,
        rock_normal=rock_n,
        adobe_albedo=adobe_a,
        adobe_mr=adobe_mr,
        adobe_normal=adobe_n,
        bunker_albedo=bunker_a,
        bunker_mr=bunker_mr,
        bunker_normal=bunker_n,
        wood_albedo=wood_a,
        wood_mr=wood_mr,
        wood_normal=wood_n,
        steel_albedo=steel_a,
        steel_mr=steel_mr,
        steel_normal=steel_n,
        grate_rgba=grate_rgba,
        grate_mr=grate_mr,
        grate_normal=grate_n,
        camo_net_rgba=camo_net_rgba,
        jeep_albedo=jeep_a,
        jeep_mr=jeep_mr,
        jeep_normal=jeep_n,
        ammo_albedo=ammo_a,
        ammo_mr=ammo_mr,
        ammo_normal=ammo_n,
        sandbag_albedo=sb_a,
        sandbag_mr=sb_mr,
        sandbag_normal=sb_n,
    )


def write_desert_surface_pngs(
    assets_dir: Path,
    textures: DesertTextures | None = None,
    surface_size: int = 512,
    seed: int = 909,
) -> list[Path]:
    """Export standalone Desert Canyon surface PBR textures into public/assets/."""
    assets_dir = Path(assets_dir)
    assets_dir.mkdir(parents=True, exist_ok=True)
    tex = textures or build_desert_textures(tex_size=256, seed=seed, surface_size=surface_size)
    files = {
        "desert_sand_albedo.png": tex.sand_albedo,
        "desert_sand_mr.png": tex.sand_mr,
        "desert_sand_normal.png": tex.sand_normal,
        "desert_dirt_albedo.png": tex.dirt_albedo,
        "desert_dirt_mr.png": tex.dirt_mr,
        "desert_dirt_normal.png": tex.dirt_normal,
        "desert_gravel_albedo.png": tex.gravel_albedo,
        "desert_gravel_mr.png": tex.gravel_mr,
        "desert_gravel_normal.png": tex.gravel_normal,
        "desert_rock_albedo.png": tex.rock_albedo,
        "desert_rock_mr.png": tex.rock_mr,
        "desert_rock_normal.png": tex.rock_normal,
        "desert_adobe_albedo.png": tex.adobe_albedo,
        "desert_adobe_mr.png": tex.adobe_mr,
        "desert_adobe_normal.png": tex.adobe_normal,
        "desert_bunker_albedo.png": tex.bunker_albedo,
        "desert_bunker_mr.png": tex.bunker_mr,
        "desert_bunker_normal.png": tex.bunker_normal,
        "desert_wood_albedo.png": tex.wood_albedo,
        "desert_wood_mr.png": tex.wood_mr,
        "desert_wood_normal.png": tex.wood_normal,
        "desert_steel_albedo.png": tex.steel_albedo,
        "desert_steel_mr.png": tex.steel_mr,
        "desert_steel_normal.png": tex.steel_normal,
        "desert_grate_rgba.png": tex.grate_rgba,
        "desert_grate_mr.png": tex.grate_mr,
        "desert_grate_normal.png": tex.grate_normal,
        "desert_camo_net_rgba.png": tex.camo_net_rgba,
    }
    written: list[Path] = []
    for fname, payload in files.items():
        out_path = assets_dir / fname
        out_path.write_bytes(payload)
        written.append(out_path)
    return written
