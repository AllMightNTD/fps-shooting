"""Procedural PBR textures for Abandoned Subway Station ("Ga Tàu Điện Bỏ Hoang").

Compact 512x512 tiled textures matching FPS-MID.png, FPS-LEFT.png, and FPS-RIGHT.png:
- Chipped white ceramic subway tiles with dark grout & grime
- Cracked concrete platform floor & yellow tactile edge strip
- Corrugated stainless-steel subway car siding with rust streaks
- Gravel track ballast with wooden sleepers
- Weathered structural steel truss & rusted corrugated rolling shutter
"""

from __future__ import annotations

from dataclasses import dataclass
import numpy as np
from PIL import Image

from .textures import _encode_png


def _noise_grid(h: int, w: int, seed: int, scale: int = 8) -> np.ndarray:
    rng = np.random.default_rng(seed)
    gh = max(2, h // scale)
    gw = max(2, w // scale)
    base = rng.random((gh, gw), dtype=np.float32)
    img = Image.fromarray((base * 255).astype(np.uint8), mode="L").resize((w, h), Image.BILINEAR)
    return np.asarray(img, dtype=np.float32) / 255.0


def _fbm(h: int, w: int, seed: int) -> np.ndarray:
    return (
        _noise_grid(h, w, seed, 32) * 0.50
        + _noise_grid(h, w, seed + 17, 12) * 0.32
        + _noise_grid(h, w, seed + 53, 4) * 0.18
    )


def _normal_from_height(height: np.ndarray, strength: float = 2.6) -> bytes:
    gx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * strength
    gy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * strength
    nx = -gx
    ny = -gy
    nz = np.ones_like(height)
    inv = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    rgb = np.stack([
        np.clip((nx * inv * 0.5 + 0.5) * 255, 0, 255),
        np.clip((ny * inv * 0.5 + 0.5) * 255, 0, 255),
        np.clip((nz * inv * 0.5 + 0.5) * 255, 0, 255),
    ], axis=-1).astype(np.uint8)
    return _encode_png(rgb)


def _mr_png(roughness: np.ndarray, metalness: np.ndarray) -> bytes:
    # glTF metallicRoughnessTexture: G = roughness, B = metallic
    r = np.zeros_like(roughness, dtype=np.uint8)
    g = np.clip(roughness * 255, 0, 255).astype(np.uint8)
    b = np.clip(metalness * 255, 0, 255).astype(np.uint8)
    return _encode_png(np.stack([r, g, b], axis=-1))


@dataclass(frozen=True)
class SubwayTextureSet:
    tile_albedo: bytes
    tile_normal: bytes
    tile_mr: bytes
    concrete_albedo: bytes
    concrete_normal: bytes
    concrete_mr: bytes
    tactile_albedo: bytes
    train_albedo: bytes
    train_normal: bytes
    train_mr: bytes
    ballast_albedo: bytes
    ballast_normal: bytes
    truss_albedo: bytes
    truss_mr: bytes
    shutter_albedo: bytes
    shutter_normal: bytes
    shutter_mr: bytes
    raw_concrete_albedo: bytes


def build_subway_textures(size: int = 512) -> SubwayTextureSet:
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)

    # 1. Subway White Ceramic Tiles (chipped patches, dark grout, grime streaks)
    n_tile = _fbm(size, size, 101)
    n_chip = _fbm(size, size, 211)
    tile_px = size // 8
    gx = (xx % tile_px)
    gy = (yy % tile_px)
    grout = ((gx < 3) | (gy < 3)).astype(np.float32)
    chipped = (n_chip > 0.72).astype(np.float32)
    # Grime stronger near bottom & cracks
    grime = np.clip(n_tile * 0.55 + (yy / size) * 0.28, 0.0, 1.0)
    base_tile = np.stack([
        214 - grime * 52,
        210 - grime * 56,
        198 - grime * 60,
    ], axis=-1)
    plaster = np.stack([
        96 + n_tile * 26,
        92 + n_tile * 24,
        86 + n_tile * 22,
    ], axis=-1)
    tile_rgb = base_tile * (1.0 - chipped[..., None]) + plaster * chipped[..., None]
    tile_rgb *= (1.0 - grout[..., None] * 0.58)
    tile_h = (1.0 - grout * 0.65) * (1.0 - chipped * 0.45) + n_tile * 0.08
    tile_rough = np.clip(0.32 + grime * 0.34 + chipped * 0.45 + grout * 0.35, 0.18, 0.96)
    tile_metal = np.full((size, size), 0.04, dtype=np.float32)

    # 2. Cracked Platform Concrete
    n_conc = _fbm(size, size, 307)
    slab_px = size // 4
    joint = (((xx % slab_px) < 3) | ((yy % slab_px) < 3)).astype(np.float32)
    conc_val = 112 + (n_conc - 0.5) * 48 - joint * 34
    conc_rgb = np.stack([conc_val * 1.01, conc_val * 1.0, conc_val * 0.97], axis=-1)
    conc_h = n_conc * 0.55 - joint * 0.45
    conc_rough = np.clip(0.72 + (n_conc - 0.5) * 0.25 + joint * 0.15, 0.35, 0.95)
    conc_metal = np.full((size, size), 0.03, dtype=np.float32)

    # 3. Yellow Tactile Warning Strip (bumpy domes)
    n_tac = _fbm(size, size, 409)
    bump_px = size // 16
    bx = (xx % bump_px) - bump_px * 0.5
    by = (yy % bump_px) - bump_px * 0.5
    bump = (np.sqrt(bx * bx + by * by) < bump_px * 0.30).astype(np.float32)
    tac_rgb = np.stack([
        212 - n_tac * 42 + bump * 24,
        166 - n_tac * 38 + bump * 18,
        42 - n_tac * 18 + bump * 8,
    ], axis=-1)

    # 4. Corrugated Stainless-Steel Subway Train Siding + Rust Streaks
    n_tr = _fbm(size, size, 521)
    flute = np.sin(yy * (2.0 * np.pi / 14.0)) * 0.5 + 0.5
    lower_band = (yy > size * 0.55).astype(np.float32)
    rib = flute * lower_band
    rust = np.clip((n_tr - 0.54) * 2.8, 0.0, 1.0) * (0.45 + 0.55 * (yy / size))
    steel = np.stack([
        148 + rib * 28 - n_tr * 26,
        152 + rib * 28 - n_tr * 26,
        158 + rib * 26 - n_tr * 24,
    ], axis=-1)
    rust_col = np.stack([118 + n_tr * 25, 62 + n_tr * 16, 36 + n_tr * 10], axis=-1)
    train_rgb = steel * (1.0 - rust[..., None]) + rust_col * rust[..., None]
    train_h = rib * 0.45 + n_tr * 0.18
    train_rough = np.clip(0.32 + rust * 0.52 + n_tr * 0.15, 0.20, 0.92)
    train_metal = np.clip(0.78 - rust * 0.65, 0.08, 0.88)

    # 5. Track Ballast Gravel + Wooden Sleepers
    n_bal = _fbm(size, size, 613)
    n_grit = _noise_grid(size, size, 619, 2)
    sleeper = ((yy % (size // 8)) < (size // 20)).astype(np.float32)
    grav = np.stack([
        86 + n_grit * 46 - n_bal * 18,
        82 + n_grit * 44 - n_bal * 18,
        76 + n_grit * 40 - n_bal * 16,
    ], axis=-1)
    wood = np.stack([68 + n_bal * 24, 52 + n_bal * 18, 40 + n_bal * 14], axis=-1)
    bal_rgb = grav * (1.0 - sleeper[..., None]) + wood * sleeper[..., None]
    bal_h = n_grit * 0.55 + sleeper * 0.45

    # 6. Weathered Structural Steel Truss (Dark Iron + Rust Patina)
    n_tu = _fbm(size, size, 733)
    tu_rust = np.clip((n_tu - 0.48) * 2.4, 0.0, 1.0)
    truss_rgb = np.stack([
        64 + tu_rust * 62,
        66 + tu_rust * 26,
        68 + tu_rust * 8,
    ], axis=-1)
    truss_rough = np.clip(0.55 + tu_rust * 0.35, 0.35, 0.95)
    truss_metal = np.clip(0.68 - tu_rust * 0.48, 0.12, 0.78)

    # 7. Corrugated Rusted Rolling Shutter (FPS-RIGHT.png)
    n_sh = _fbm(size, size, 829)
    slat = np.sin(yy * (2.0 * np.pi / 16.0)) * 0.5 + 0.5
    sh_rust = np.clip((n_sh - 0.42) * 2.3, 0.0, 1.0)
    sh_rgb = np.stack([
        94 + slat * 26 + sh_rust * 48,
        86 + slat * 24 + sh_rust * 16,
        80 + slat * 20 - sh_rust * 14,
    ], axis=-1)
    sh_h = slat * 0.65 + n_sh * 0.18
    sh_rough = np.clip(0.48 + sh_rust * 0.42, 0.30, 0.95)
    sh_metal = np.clip(0.62 - sh_rust * 0.42, 0.12, 0.72)

    # 8. Raw Weathered Concrete (Ceilings, Beams, Column Tops)
    n_raw = _fbm(size, size, 941)
    raw_v = 96 + (n_raw - 0.5) * 44
    raw_rgb = np.stack([raw_v * 1.02, raw_v * 1.0, raw_v * 0.96], axis=-1)

    return SubwayTextureSet(
        tile_albedo=_encode_png(np.clip(tile_rgb, 0, 255).astype(np.uint8)),
        tile_normal=_normal_from_height(tile_h, 2.8),
        tile_mr=_mr_png(tile_rough, tile_metal),
        concrete_albedo=_encode_png(np.clip(conc_rgb, 0, 255).astype(np.uint8)),
        concrete_normal=_normal_from_height(conc_h, 2.4),
        concrete_mr=_mr_png(conc_rough, conc_metal),
        tactile_albedo=_encode_png(np.clip(tac_rgb, 0, 255).astype(np.uint8)),
        train_albedo=_encode_png(np.clip(train_rgb, 0, 255).astype(np.uint8)),
        train_normal=_normal_from_height(train_h, 2.2),
        train_mr=_mr_png(train_rough, train_metal),
        ballast_albedo=_encode_png(np.clip(bal_rgb, 0, 255).astype(np.uint8)),
        ballast_normal=_normal_from_height(bal_h, 3.0),
        truss_albedo=_encode_png(np.clip(truss_rgb, 0, 255).astype(np.uint8)),
        truss_mr=_mr_png(truss_rough, truss_metal),
        shutter_albedo=_encode_png(np.clip(sh_rgb, 0, 255).astype(np.uint8)),
        shutter_normal=_normal_from_height(sh_h, 2.6),
        shutter_mr=_mr_png(sh_rough, sh_metal),
        raw_concrete_albedo=_encode_png(np.clip(raw_rgb, 0, 255).astype(np.uint8)),
    )
