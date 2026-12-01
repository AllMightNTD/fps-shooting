"""Procedural PBR textures for Bio Lab 01 (Underground Bio-Research Facility)."""

from __future__ import annotations

from dataclasses import dataclass
import io

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from .textures import _encode_png, _height_to_normal_png, _make_mr_png, _periodic_fbm


def _make_stencil_sign_png(
    text: str,
    width: int = 512,
    height: int = 128,
    bg_rgba: tuple[int, int, int, int] = (34, 40, 44, 0),
    fg_rgba: tuple[int, int, int, int] = (218, 228, 232, 235),
    seed: int = 701,
) -> bytes:
    """Create worn industrial stencil wall signage RGBA PNG with concrete grunge breakup."""
    img = Image.new("RGBA", (width, height), bg_rgba)
    draw = ImageDraw.Draw(img)

    font = None
    for font_path in (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    ):
        try:
            font = ImageFont.truetype(font_path, int(height * 0.56))
            break
        except OSError:
            continue
    if font is None:
        font = ImageFont.load_default()

    bbox = draw.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    tx = max(4, (width - tw) // 2 - bbox[0])
    ty = max(2, (height - th) // 2 - bbox[1])
    draw.text((tx, ty), text, font=font, fill=fg_rgba)

    arr = np.asarray(img, dtype=np.float32)
    grunge = _periodic_fbm(max(width, height), seed=seed, octaves=(8, 16, 32, 64))[:height, :width]
    wear = np.clip((grunge - 0.25) / 0.55, 0.45, 1.0)
    arr[:, :, 3] = np.clip(arr[:, :, 3] * wear, 0, 255)
    out = Image.fromarray(arr.astype(np.uint8), mode="RGBA")
    buf = io.BytesIO()
    out.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def _make_hazard_stripe_png(size: int = 256, seed: int = 709) -> tuple[bytes, bytes]:
    """Create worn yellow-black diagonal hazard warning tape albedo + MR PNGs."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    stripe = (((xx + yy) / (size / 6.0)) % 1.0) < 0.5
    noise = _periodic_fbm(size, seed=seed, octaves=(8, 16, 32))
    scuff = np.clip(0.80 + (noise - 0.5) * 0.36, 0.52, 1.05)

    albedo = np.zeros((size, size, 3), dtype=np.uint8)
    yellow = np.array([196.0, 146.0, 28.0], dtype=np.float32)
    dark = np.array([22.0, 24.0, 26.0], dtype=np.float32)
    for ch in range(3):
        base = np.where(stripe, yellow[ch], dark[ch]) * scuff
        albedo[:, :, ch] = np.clip(base, 0, 255).astype(np.uint8)

    rough = np.clip(0.58 + (1.0 - noise) * 0.26, 0.42, 0.88)
    metal = np.full((size, size), 0.14, dtype=np.float32)
    return _encode_png(albedo), _make_mr_png(rough, metal)


def _make_server_front_png(size: int = 256, seed: int = 721) -> tuple[bytes, bytes, bytes]:
    """Create perforated server rack front face albedo, emissive LEDs, and MR PNGs."""
    rng = np.random.default_rng(seed)
    noise = _periodic_fbm(size, seed=seed, octaves=(8, 16, 32))

    # Base dark chassis steel + horizontal 2U bay grooves + ventilated mesh dots
    yy, xx = np.mgrid[0:size, 0:size]
    bay_y = yy % (size // 12)
    groove = (bay_y <= 1) | (xx <= 8) | (xx >= size - 9)
    mesh = ((xx > 18) & (xx < size - 44) & ((xx % 4) <= 1) & ((yy % 4) <= 1) & (bay_y > 3))

    albedo = np.zeros((size, size, 3), dtype=np.float32)
    albedo[:, :, 0] = 28 + noise * 12
    albedo[:, :, 1] = 32 + noise * 13
    albedo[:, :, 2] = 36 + noise * 14
    albedo[groove] *= 0.48
    albedo[mesh] *= 0.34

    emissive = np.zeros((size, size, 3), dtype=np.float32)
    num_bays = 12
    bay_h = size // num_bays
    for b in range(num_bays):
        y0 = b * bay_h + 4
        y1 = min(size - 2, y0 + 4)
        # Right status LED column (crisp red fault + cyan/blue data activity)
        for col_idx in range(4):
            lx0 = size - 36 + col_idx * 7
            lx1 = lx0 + 4
            if lx1 >= size - 2:
                continue
            r_draw = rng.random()
            if r_draw < 0.34:
                col = np.array([255.0, 48.0, 54.0])  # Alert red LED
            elif r_draw < 0.72:
                col = np.array([56.0, 198.0, 255.0])  # Activity cyan-blue LED
            else:
                col = np.array([22.0, 26.0, 28.0])  # Off LED
            if r_draw < 0.72:
                albedo[y0:y1, lx0:lx1] = col
                emissive[y0:y1, lx0:lx1] = col
        # Subtle cyan optical bar on select blade bays
        if b in (2, 5, 9):
            albedo[y0 + 1 : y1 - 1, 20:54] = np.array([40.0, 210.0, 224.0])
            emissive[y0 + 1 : y1 - 1, 20:54] = np.array([36.0, 185.0, 204.0])

    rough = np.where(mesh, 0.72, 0.42 + noise * 0.14).astype(np.float32)
    metal = np.where(groove, 0.55, 0.78).astype(np.float32)
    return (
        _encode_png(np.clip(albedo, 0, 255).astype(np.uint8)),
        _encode_png(np.clip(emissive, 0, 255).astype(np.uint8)),
        _make_mr_png(rough, metal),
    )


def _make_grate_rgba_png(size: int = 256, seed: int = 733) -> tuple[bytes, bytes, bytes]:
    """Create perforated industrial catwalk steel floor grating (RGBA alpha cutout + MR + Normal)."""
    noise = _periodic_fbm(size, seed=seed, octaves=(8, 16, 32))
    yy, xx = np.mgrid[0:size, 0:size]
    cell = 16
    gx = xx % cell
    gy = yy % cell
    is_bar = (gx < 3) | (gx >= cell - 2) | (gy < 3) | (gy >= cell - 2)

    rgba = np.zeros((size, size, 4), dtype=np.uint8)
    base_rgb = np.clip(74.0 + noise * 28.0, 44, 128)
    rgba[:, :, 0] = base_rgb.astype(np.uint8)
    rgba[:, :, 1] = np.clip(base_rgb * 1.04, 46, 134).astype(np.uint8)
    rgba[:, :, 2] = np.clip(base_rgb * 1.08, 48, 140).astype(np.uint8)
    rgba[:, :, 3] = np.where(is_bar, 255, 0).astype(np.uint8)

    img = Image.fromarray(rgba, mode="RGBA")
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)

    rough = np.clip(0.42 + noise * 0.18, 0.30, 0.68).astype(np.float32)
    metal = np.full((size, size), 0.84, dtype=np.float32)
    height = np.where(is_bar, 0.78 + noise * 0.12, 0.10).astype(np.float32)
    return buf.getvalue(), _make_mr_png(rough, metal), _height_to_normal_png(height, strength=3.0)


@dataclass(frozen=True)
class BiolabTextures:
    """Compact PBR texture set for Bio Lab 01 underground facility."""

    concrete_albedo: bytes
    concrete_mr: bytes
    concrete_normal: bytes
    steel_albedo: bytes
    steel_mr: bytes
    steel_normal: bytes
    olive_case_albedo: bytes
    olive_case_mr: bytes
    hazard_albedo: bytes
    hazard_mr: bytes
    server_albedo: bytes
    server_emissive: bytes
    server_mr: bytes
    crt_screen_albedo: bytes
    grate_rgba: bytes
    grate_mr: bytes
    grate_normal: bytes
    sign_biolab_rgba: bytes
    sign_server_rgba: bytes
    sign_catwalk_rgba: bytes


def build_biolab_textures(tex_size: int = 256, seed: int = 707) -> BiolabTextures:
    """Generate deterministic, seamless PBR texture maps for Bio Lab 01."""
    if tex_size < 64 or tex_size > 1024 or (tex_size & (tex_size - 1)) != 0:
        raise ValueError(f"tex_size must be a power of 2 in [64, 1024], got {tex_size}")

    # 1. Dark underground reinforced concrete panels (cool slate-grey tint + form seams + damp grime)
    c_macro = _periodic_fbm(tex_size, seed=seed + 1, octaves=(4, 8, 16))
    c_fine = _periodic_fbm(tex_size, seed=seed + 2, octaves=(16, 32, 64))
    c_h = np.clip(c_macro * 0.45 + c_fine * 0.55, 0.0, 1.0)
    seam_step = max(32, tex_size // 2)
    yy, xx = np.mgrid[0:tex_size, 0:tex_size]
    seam = ((xx % seam_step) < 2) | ((yy % seam_step) < 2)
    c_h = np.where(seam, c_h * 0.35, c_h)

    c_rgb = np.zeros((tex_size, tex_size, 3), dtype=np.uint8)
    tone = 52.0 + c_h * 34.0
    c_rgb[:, :, 0] = np.clip(tone * 0.94, 18, 128).astype(np.uint8)
    c_rgb[:, :, 1] = np.clip(tone * 1.00, 20, 134).astype(np.uint8)
    c_rgb[:, :, 2] = np.clip(tone * 1.05, 22, 140).astype(np.uint8)
    c_rough = np.clip(0.76 + (1.0 - c_macro) * 0.16, 0.58, 0.95)
    c_metal = np.full((tex_size, tex_size), 0.04, dtype=np.float32)

    # 2. Heavy gunmetal industrial steel (reactor rings, trusses, blast doors, pipe clamps)
    s_macro = _periodic_fbm(tex_size, seed=seed + 11, octaves=(4, 8, 16))
    s_streak = _periodic_fbm(tex_size, seed=seed + 12, octaves=(8, 32))
    s_h = np.clip(s_macro * 0.5 + s_streak * 0.5, 0.0, 1.0)
    s_rgb = np.zeros((tex_size, tex_size, 3), dtype=np.uint8)
    s_base = 56.0 + s_h * 32.0
    s_rgb[:, :, 0] = np.clip(s_base * 0.96, 26, 130).astype(np.uint8)
    s_rgb[:, :, 1] = np.clip(s_base * 1.01, 28, 136).astype(np.uint8)
    s_rgb[:, :, 2] = np.clip(s_base * 1.06, 30, 144).astype(np.uint8)
    s_rough = np.clip(0.38 + (1.0 - s_h) * 0.24, 0.26, 0.68)
    s_metal = np.full((tex_size, tex_size), 0.80, dtype=np.float32)

    # 3. Military olive Pelican rugged polymer case
    o_noise = _periodic_fbm(tex_size, seed=seed + 21, octaves=(8, 16, 32))
    o_rgb = np.zeros((tex_size, tex_size, 3), dtype=np.uint8)
    o_rgb[:, :, 0] = np.clip(58.0 + o_noise * 24.0, 32, 98).astype(np.uint8)
    o_rgb[:, :, 1] = np.clip(66.0 + o_noise * 26.0, 38, 108).astype(np.uint8)
    o_rgb[:, :, 2] = np.clip(54.0 + o_noise * 20.0, 30, 88).astype(np.uint8)
    o_rough = np.clip(0.64 + (1.0 - o_noise) * 0.20, 0.48, 0.88)
    o_metal = np.full((tex_size, tex_size), 0.08, dtype=np.float32)

    # 4. Retro CRT green/amber terminal readout screen
    crt_img = Image.new("RGB", (128, 128), (12, 26, 24))
    cd = ImageDraw.Draw(crt_img)
    cd.rectangle([6, 6, 121, 121], outline=(42, 130, 118), width=2)
    for row in range(6):
        w_line = 38 + ((row * 29) % 58)
        col = (64, 215, 192) if row != 2 else (240, 165, 58)
        cd.rectangle([14, 18 + row * 16, 14 + w_line, 24 + row * 16], fill=col)
    crt_buf = io.BytesIO()
    crt_img.save(crt_buf, format="PNG", optimize=True)

    hazard_alb, hazard_mr = _make_hazard_stripe_png(size=tex_size, seed=seed + 31)
    srv_alb, srv_emi, srv_mr = _make_server_front_png(size=tex_size, seed=seed + 41)
    grate_rgba, grate_mr, grate_norm = _make_grate_rgba_png(size=tex_size, seed=seed + 51)

    return BiolabTextures(
        concrete_albedo=_encode_png(c_rgb),
        concrete_mr=_make_mr_png(c_rough, c_metal),
        concrete_normal=_height_to_normal_png(c_h, strength=2.4),
        steel_albedo=_encode_png(s_rgb),
        steel_mr=_make_mr_png(s_rough, s_metal),
        steel_normal=_height_to_normal_png(s_h, strength=2.2),
        olive_case_albedo=_encode_png(o_rgb),
        olive_case_mr=_make_mr_png(o_rough, o_metal),
        hazard_albedo=hazard_alb,
        hazard_mr=hazard_mr,
        server_albedo=srv_alb,
        server_emissive=srv_emi,
        server_mr=srv_mr,
        crt_screen_albedo=crt_buf.getvalue(),
        grate_rgba=grate_rgba,
        grate_mr=grate_mr,
        grate_normal=grate_norm,
        sign_biolab_rgba=_make_stencil_sign_png("BIO LAB 01", seed=seed + 61),
        sign_server_rgba=_make_stencil_sign_png("SERVER ROOM", seed=seed + 62),
        sign_catwalk_rgba=_make_stencil_sign_png("CATWALK", width=384, height=112, seed=seed + 63),
    )

