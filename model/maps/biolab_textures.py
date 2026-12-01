"""Procedural PBR textures & decals for Bio Lab 01 (Underground Bio-Research Facility)."""

from __future__ import annotations

from dataclasses import dataclass
import io

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from .textures import _encode_png, _height_to_normal_png, _make_mr_png, _periodic_fbm

_BOLD_FONT_CANDIDATES = (
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "C:/Windows/Fonts/arialbd.ttf",
    "C:/Windows/Fonts/segoeuib.ttf",
    "C:/Windows/Fonts/bahnschrift.ttf",
)


def _encode_rgba_png(arr_u8: np.ndarray, compress_level: int = 3) -> bytes:
    img = Image.fromarray(arr_u8, mode="RGBA")
    buf = io.BytesIO()
    img.save(buf, format="PNG", compress_level=compress_level)
    return buf.getvalue()


def _load_bold_font(px: int) -> ImageFont.ImageFont | ImageFont.FreeTypeFont:
    for font_path in _BOLD_FONT_CANDIDATES:
        try:
            return ImageFont.truetype(font_path, px)
        except OSError:
            continue
    return ImageFont.load_default()


def _make_stencil_sign_png(
    text: str,
    width: int = 512,
    height: int = 128,
    bg_rgba: tuple[int, int, int, int] = (34, 40, 44, 0),
    fg_rgba: tuple[int, int, int, int] = (224, 234, 238, 240),
    shared_grunge: np.ndarray | None = None,
    seed: int = 701,
) -> bytes:
    """Create worn industrial stencil wall signage RGBA PNG with concrete grunge breakup."""
    img = Image.new("RGBA", (width, height), bg_rgba)
    draw = ImageDraw.Draw(img)
    font = _load_bold_font(int(height * 0.50))

    # Subtle industrial top/bottom stencil bracket rule lines for crisp readability
    bar_col = (fg_rgba[0], fg_rgba[1], fg_rgba[2], 145)
    draw.rectangle([18, 12, width - 19, 16], fill=bar_col)
    draw.rectangle([18, height - 17, width - 19, height - 13], fill=bar_col)

    bbox = draw.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    tx = max(16, (width - tw) // 2 - bbox[0])
    ty = max(14, (height - th) // 2 - bbox[1])
    draw.text((tx, ty), text, font=font, fill=fg_rgba)

    arr = np.asarray(img, dtype=np.float32)
    if shared_grunge is not None:
        gh, gw = shared_grunge.shape
        yy = (np.arange(height) * gh) // height
        xx = (np.arange(width) * gw) // width
        grunge = shared_grunge[np.ix_(yy, xx)]
    else:
        grunge = _periodic_fbm(256, seed=seed, octaves=(4, 12, 24))[:height, :width]
    wear = np.clip((grunge - 0.22) / 0.56, 0.56, 1.0)
    arr[:, :, 3] = np.clip(arr[:, :, 3] * wear, 0, 255)
    return _encode_rgba_png(arr.astype(np.uint8))


def _make_hazard_stripe_png(size: int = 256, seed: int = 709) -> tuple[bytes, bytes]:
    """Create worn yellow-black diagonal hazard warning tape albedo + MR PNGs."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    stripe = (((xx + yy) / (size / 6.0)) % 1.0) < 0.5
    noise = _periodic_fbm(size, seed=seed, octaves=(8, 16, 32))
    scuff = np.clip(0.80 + (noise - 0.5) * 0.36, 0.52, 1.05)

    albedo = np.zeros((size, size, 3), dtype=np.uint8)
    yellow = np.array([204.0, 152.0, 30.0], dtype=np.float32)
    dark = np.array([22.0, 24.0, 26.0], dtype=np.float32)
    for ch in range(3):
        base = np.where(stripe, yellow[ch], dark[ch]) * scuff
        albedo[:, :, ch] = np.clip(base, 0, 255).astype(np.uint8)

    rough = np.clip(0.56 + (1.0 - noise) * 0.26, 0.40, 0.88)
    metal = np.full((size, size), 0.14, dtype=np.float32)
    return _encode_png(albedo), _make_mr_png(rough, metal)


def _make_server_front_png(size: int = 256, seed: int = 721) -> tuple[bytes, bytes, bytes]:
    """Create perforated server rack front face albedo, emissive LEDs, and MR PNGs."""
    rng = np.random.default_rng(seed)
    noise = _periodic_fbm(size, seed=seed, octaves=(8, 16, 32))

    yy, xx = np.mgrid[0:size, 0:size]
    bay_y = yy % max(8, size // 12)
    groove = (bay_y <= 1) | (xx <= 8) | (xx >= size - 9)
    mesh = ((xx > 18) & (xx < size - 44) & ((xx % 4) <= 1) & ((yy % 4) <= 1) & (bay_y > 3))

    albedo = np.zeros((size, size, 3), dtype=np.float32)
    albedo[:, :, 0] = 32 + noise * 13
    albedo[:, :, 1] = 36 + noise * 14
    albedo[:, :, 2] = 41 + noise * 15
    albedo[groove] *= 0.48
    albedo[mesh] *= 0.34

    emissive = np.zeros((size, size, 3), dtype=np.float32)
    num_bays = 12
    bay_h = max(8, size // num_bays)
    for b in range(num_bays):
        y0 = b * bay_h + 4
        y1 = min(size - 2, y0 + 4)
        for col_idx in range(4):
            lx0 = size - 36 + col_idx * 7
            lx1 = lx0 + 4
            if lx1 >= size - 2:
                continue
            r_draw = rng.random()
            if r_draw < 0.34:
                col = np.array([255.0, 48.0, 54.0])
            elif r_draw < 0.74:
                col = np.array([56.0, 206.0, 255.0])
            else:
                col = np.array([22.0, 26.0, 28.0])
            if r_draw < 0.74:
                albedo[y0:y1, lx0:lx1] = col
                emissive[y0:y1, lx0:lx1] = col
        if b in (2, 5, 9):
            albedo[y0 + 1 : y1 - 1, 20:54] = np.array([44.0, 214.0, 228.0])
            emissive[y0 + 1 : y1 - 1, 20:54] = np.array([38.0, 190.0, 210.0])

    rough = np.where(mesh, 0.72, 0.40 + noise * 0.14).astype(np.float32)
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
    cell = max(8, size // 16)
    bar_w = max(2, cell // 5)
    gx = xx % cell
    gy = yy % cell
    is_bar = (gx < bar_w) | (gx >= cell - bar_w + 1) | (gy < bar_w) | (gy >= cell - bar_w + 1)

    rgba = np.zeros((size, size, 4), dtype=np.uint8)
    base_rgb = np.clip(78.0 + noise * 30.0, 48, 134)
    rgba[:, :, 0] = base_rgb.astype(np.uint8)
    rgba[:, :, 1] = np.clip(base_rgb * 1.04, 50, 138).astype(np.uint8)
    rgba[:, :, 2] = np.clip(base_rgb * 1.08, 52, 144).astype(np.uint8)
    rgba[:, :, 3] = np.where(is_bar, 255, 0).astype(np.uint8)

    rough = np.clip(0.40 + noise * 0.18, 0.28, 0.66).astype(np.float32)
    metal = np.full((size, size), 0.84, dtype=np.float32)
    height = np.where(is_bar, 0.80 + noise * 0.12, 0.10).astype(np.float32)
    return _encode_rgba_png(rgba), _make_mr_png(rough, metal), _height_to_normal_png(height, strength=3.0)


def _make_wall_concrete_maps(size: int, seed: int) -> tuple[bytes, bytes, bytes]:
    """Create crisp architectural concrete wall panels with formwork seams, bolts, damp streaks & hairline cracks."""
    ys = np.linspace(0.0, 1.0, size, dtype=np.float32)[:, None]
    xs = np.linspace(0.0, 1.0, size, dtype=np.float32)[None, :]

    c_macro = _periodic_fbm(size, seed=seed + 1, octaves=(4, 8, 16))
    c_fine = _periodic_fbm(size, seed=seed + 2, octaves=(16, 32, 64))
    c_grit = _periodic_fbm(size, seed=seed + 3, octaves=(32, 64))

    # 2x2 poured concrete formwork slabs with beveled joints & recessed tie-rod sockets
    seam_v = np.clip(1.0 - np.minimum(np.abs(xs - 0.50), np.minimum(xs, 1.0 - xs)) / 0.0085, 0.0, 1.0)
    seam_h = np.clip(1.0 - np.minimum(np.abs(ys - 0.50), np.minimum(ys, 1.0 - ys)) / 0.0095, 0.0, 1.0)
    seam = np.maximum(seam_v, seam_h)

    tie_holes = np.zeros((size, size), dtype=np.float32)
    for hy in (0.24, 0.74):
        for hx in (0.16, 0.34, 0.66, 0.84):
            dist = np.sqrt((xs - hx) ** 2 + (ys - hy) ** 2)
            tie_holes = np.maximum(tie_holes, np.clip(1.0 - dist / 0.014, 0.0, 1.0))

    # Vertical damp/mineral water leak streaks & subtle hairline tension cracks
    drip_raw = _periodic_fbm(size, seed=seed + 4, octaves=(8, 24, 48))
    drip_col = 0.32 * drip_raw + 0.68 * np.mean(drip_raw, axis=0, keepdims=True)
    damp_streaks = np.clip((drip_col - 0.48) * 3.1, 0.0, 1.0) * (0.45 + 0.55 * np.clip(1.0 - np.abs(ys - 0.55), 0.2, 1.0))

    # Subtle lower dado grime stripe band + fine cement pore speckle (cracks applied via non-repeating decals!)
    dado_trim = np.clip(1.0 - np.abs(ys - 0.72) / 0.014, 0.0, 1.0)
    lower_grime = np.clip((ys - 0.73) / 0.27, 0.0, 1.0) * (0.55 + 0.45 * c_macro)
    rng = np.random.default_rng(seed + 19)
    pore_speck = rng.normal(0.0, 4.2, (size, size)).astype(np.float32)

    # Spalled rough pockets & aggregate micro-relief
    spall = np.clip((c_macro * 0.55 + c_fine * 0.45 - 0.63) * 3.6, 0.0, 1.0) * c_grit

    # Lifted readable industrial slate-concrete tone (prevents murky black dark walls in BioLab West)
    tone = (
        76.0
        + c_macro * 18.0
        + c_fine * 16.0
        + (c_grit - 0.5) * 16.0
        + pore_speck
        - seam * 24.0
        - tie_holes * 26.0
        - damp_streaks * 20.0
        - lower_grime * 18.0
        - spall * 14.0
        + dado_trim * 11.0
    )
    rgb = np.zeros((size, size, 3), dtype=np.uint8)
    rgb[:, :, 0] = np.clip(tone * 0.94 + damp_streaks * 5.0, 24, 154).astype(np.uint8)
    rgb[:, :, 1] = np.clip(tone * 1.00 + damp_streaks * 2.0, 26, 160).astype(np.uint8)
    rgb[:, :, 2] = np.clip(tone * 1.04 - lower_grime * 3.0, 28, 168).astype(np.uint8)

    rough = np.clip(
        0.74 + c_fine * 0.14 + spall * 0.10 - damp_streaks * 0.18 + seam * 0.08,
        0.50,
        0.95,
    ).astype(np.float32)
    metal = np.clip(0.04 + tie_holes * 0.48 + dado_trim * 0.24, 0.03, 0.62).astype(np.float32)
    height = np.clip(
        0.55 + c_fine * 0.28 + c_grit * 0.16 + pore_speck * 0.008 - seam * 0.34 - tie_holes * 0.38 - spall * 0.24 + dado_trim * 0.14,
        0.0,
        1.0,
    ).astype(np.float32)
    return _encode_png(rgb), _make_mr_png(rough, metal), _height_to_normal_png(height, strength=2.8)


def _make_industrial_floor_maps(size: int, seed: int) -> tuple[bytes, bytes, bytes]:
    """Create realistic cast-concrete & sealed bunker floor tiles (zero caustic cloud noise)."""
    ys = np.linspace(0.0, 1.0, size, dtype=np.float32)[:, None]
    xs = np.linspace(0.0, 1.0, size, dtype=np.float32)[None, :]

    # High-frequency fine aggregate & subtle troweled concrete micro-grain (no big wavy clouds!)
    f_fine = _periodic_fbm(size, seed=seed + 71, octaves=(16, 32, 64))
    f_micro = _periodic_fbm(size, seed=seed + 72, octaves=(32, 64, 128))
    # Gentle brushed trowel polish along X axis
    trowel_raw = _periodic_fbm(size, seed=seed + 73, octaves=(8, 32, 64))
    trowel = 0.28 * trowel_raw + 0.72 * np.mean(trowel_raw, axis=1, keepdims=True)
    # Subtle localized mineral/oil scuff blotches (low contrast, natural industrial floor wear)
    stain_raw = _periodic_fbm(size, seed=seed + 74, octaves=(4, 12, 24))
    stain = np.clip((stain_raw - 0.58) * 2.5, 0.0, 1.0) * (0.45 + 0.55 * f_fine)

    # 2x2 beveled concrete expansion-joint slabs (clear industrial concrete tile scale)
    dist_vx = np.minimum(np.abs(xs - 0.50), np.minimum(xs, 1.0 - xs))
    dist_hy = np.minimum(np.abs(ys - 0.50), np.minimum(ys, 1.0 - ys))
    joint_v = np.clip(1.0 - dist_vx / 0.008, 0.0, 1.0)
    joint_h = np.clip(1.0 - dist_hy / 0.008, 0.0, 1.0)
    joint = np.maximum(joint_v, joint_h)
    # Subtle bright chamfered concrete edge right next to expansion joint
    bevel_edge = np.clip(1.0 - np.abs(np.minimum(dist_vx, dist_hy) - 0.011) / 0.005, 0.0, 1.0) * (1.0 - joint)

    # Slight per-slab concrete pour tone variation (each of the 4 quadrants differs subtly)
    qx = (xs >= 0.50).astype(np.float32)
    qy = (ys >= 0.50).astype(np.float32)
    slab_delta = (qx * 4.5 - qy * 3.5 + (qx * qy) * 2.5) - 1.5

    # Corner steel anchor tie-plates with 4 bolts at slab intersections
    plate = ((dist_vx < 0.045) & (dist_hy < 0.045)).astype(np.float32) * (1.0 - joint * 0.65)
    bolt = np.zeros((size, size), dtype=np.float32)
    for bx in (0.025, 0.475, 0.525, 0.975):
        for by in (0.025, 0.475, 0.525, 0.975):
            bd = np.sqrt((xs - bx) ** 2 + (ys - by) ** 2)
            bolt = np.maximum(bolt, np.clip(1.0 - bd / 0.0085, 0.0, 1.0))

    # Realistic cool industrial concrete slab color with crisp mineral grit speckle (zero caustic noise)
    rng_fl = np.random.default_rng(seed + 79)
    fl_grit = rng_fl.normal(0.0, 3.8, (size, size)).astype(np.float32)
    base_luma = (
        74.0
        + slab_delta
        + (f_fine - 0.5) * 14.0
        + (f_micro - 0.5) * 14.0
        + (trowel - 0.5) * 9.0
        + fl_grit
        + bevel_edge * 8.0
        - joint * 34.0
        - stain * 16.0
        + plate * 15.0
        + bolt * 18.0
    )
    rgb = np.zeros((size, size, 3), dtype=np.uint8)
    rgb[:, :, 0] = np.clip(base_luma * 0.96 - stain * 1.5, 22, 138).astype(np.uint8)
    rgb[:, :, 1] = np.clip(base_luma * 0.99, 24, 142).astype(np.uint8)
    rgb[:, :, 2] = np.clip(base_luma * 1.02 + plate * 3.0, 26, 148).astype(np.uint8)

    rough = np.clip(
        0.64 + (f_fine - 0.5) * 0.14 + (f_micro - 0.5) * 0.08 + joint * 0.22 - stain * 0.14 - plate * 0.24,
        0.34,
        0.94,
    ).astype(np.float32)
    metal = np.clip(0.05 + plate * 0.66 + bolt * 0.22, 0.04, 0.88).astype(np.float32)
    height = np.clip(
        0.56 + f_fine * 0.18 + f_micro * 0.16 + bevel_edge * 0.07 + plate * 0.06 + bolt * 0.18 - joint * 0.44,
        0.0,
        1.0,
    ).astype(np.float32)
    return _encode_png(rgb), _make_mr_png(rough, metal), _height_to_normal_png(height, strength=2.6)


def _make_steel_maps(size: int, seed: int) -> tuple[bytes, bytes, bytes]:
    """Create directional brushed gunmetal industrial steel with seam rivets & subtle edge wear."""
    ys = np.linspace(0.0, 1.0, size, dtype=np.float32)[:, None]
    xs = np.linspace(0.0, 1.0, size, dtype=np.float32)[None, :]
    s_macro = _periodic_fbm(size, seed=seed + 11, octaves=(4, 8, 16))
    s_brush_raw = _periodic_fbm(size, seed=seed + 12, octaves=(16, 48))
    s_brush = 0.25 * s_brush_raw + 0.75 * np.mean(s_brush_raw, axis=1, keepdims=True)

    seam = np.clip(1.0 - np.minimum(np.abs(ys - 0.50), np.minimum(ys, 1.0 - ys)) / 0.012, 0.0, 1.0)
    rivets = np.zeros((size, size), dtype=np.float32)
    for ry in (0.045, 0.455, 0.545, 0.955):
        for rx in (0.125, 0.375, 0.625, 0.875):
            rd = np.sqrt((xs - rx) ** 2 + (ys - ry) ** 2)
            rivets = np.maximum(rivets, np.clip(1.0 - rd / 0.016, 0.0, 1.0))

    s_h = np.clip(s_macro * 0.42 + s_brush * 0.48 - seam * 0.30 + rivets * 0.24, 0.0, 1.0)
    s_rgb = np.zeros((size, size, 3), dtype=np.uint8)
    s_base = 62.0 + s_h * 38.0 + rivets * 16.0 - seam * 18.0
    s_rgb[:, :, 0] = np.clip(s_base * 0.96, 26, 146).astype(np.uint8)
    s_rgb[:, :, 1] = np.clip(s_base * 1.01, 28, 152).astype(np.uint8)
    s_rgb[:, :, 2] = np.clip(s_base * 1.06, 30, 160).astype(np.uint8)
    s_rough = np.clip(0.34 + (1.0 - s_h) * 0.24 + seam * 0.18, 0.22, 0.72).astype(np.float32)
    s_metal = np.full((size, size), 0.82, dtype=np.float32)
    return _encode_png(s_rgb), _make_mr_png(s_rough, s_metal), _height_to_normal_png(s_h, strength=2.3)


def _make_decal_textures(size: int = 256, seed: int = 755) -> tuple[bytes, bytes, bytes]:
    """Create 3 transparent RGBA industrial decals: oil spill, concrete crack, and floor hazard strip."""
    d_size = max(128, min(256, size))
    yy, xx = np.mgrid[0:d_size, 0:d_size].astype(np.float32)
    u = (xx / max(1.0, float(d_size - 1))) * 2.0 - 1.0
    v = (yy / max(1.0, float(d_size - 1))) * 2.0 - 1.0
    r = np.hypot(u, v)

    # 1. Organic oil/coolant spill puddle (dark slick center + feathered rim)
    n_oil = _periodic_fbm(d_size, seed=seed + 1, octaves=(4, 8, 16))
    rad_warp = r + (n_oil - 0.5) * 0.42
    oil_alpha = np.clip((0.76 - rad_warp) / 0.24, 0.0, 1.0)
    oil_rim = np.clip(1.0 - np.abs(rad_warp - 0.62) / 0.11, 0.0, 1.0) * oil_alpha
    oil_rgba = np.zeros((d_size, d_size, 4), dtype=np.uint8)
    oil_rgba[:, :, 0] = np.clip(12.0 + oil_rim * 18.0 + n_oil * 10.0, 6, 48).astype(np.uint8)
    oil_rgba[:, :, 1] = np.clip(16.0 + oil_rim * 34.0 + n_oil * 12.0, 8, 66).astype(np.uint8)
    oil_rgba[:, :, 2] = np.clip(18.0 + oil_rim * 38.0 + n_oil * 14.0, 10, 74).astype(np.uint8)
    oil_rgba[:, :, 3] = np.clip(oil_alpha * 208.0, 0, 215).astype(np.uint8)

    # 2. Branching concrete fracture crack (usable on both floor and walls)
    crack_img = Image.new("RGBA", (d_size, d_size), (0, 0, 0, 0))
    cd = ImageDraw.Draw(crack_img)
    s = d_size / 256.0
    main_pts = [
        (28 * s, 134 * s),
        (66 * s, 118 * s),
        (104 * s, 130 * s),
        (132 * s, 112 * s),
        (174 * s, 126 * s),
        (224 * s, 104 * s),
    ]
    branch_a = [(104 * s, 130 * s), (122 * s, 166 * s), (156 * s, 194 * s), (178 * s, 224 * s)]
    branch_b = [(132 * s, 112 * s), (144 * s, 72 * s), (128 * s, 38 * s)]
    branch_c = [(66 * s, 118 * s), (52 * s, 84 * s), (36 * s, 60 * s)]
    # Dusty chipped rim first, then deep dark core fracture
    for pts, w_rim, w_core in (
        (main_pts, max(3, int(7 * s)), max(2, int(3 * s))),
        (branch_a, max(2, int(5 * s)), max(1, int(2 * s))),
        (branch_b, max(2, int(5 * s)), max(1, int(2 * s))),
        (branch_c, max(2, int(4 * s)), max(1, int(2 * s))),
    ):
        cd.line(pts, fill=(46, 52, 56, 135), width=w_rim)
        cd.line(pts, fill=(10, 13, 15, 232), width=w_core)
    crack_arr = np.asarray(crack_img, dtype=np.float32)
    edge_fade = np.clip((0.96 - np.maximum(np.abs(u), np.abs(v))) / 0.14, 0.0, 1.0)
    crack_arr[:, :, 3] *= edge_fade
    crack_rgba = crack_arr.astype(np.uint8)

    # 3. Weathered yellow-black floor warning strip / biohazard lane decal
    haz_rgba = np.zeros((d_size, d_size, 4), dtype=np.uint8)
    n_wear = _periodic_fbm(d_size, seed=seed + 3, octaves=(8, 16, 32))
    in_band = (np.abs(v) < 0.34) & (np.abs(u) < 0.94)
    in_border = (np.abs(v) >= 0.28) & (np.abs(v) < 0.34) & (np.abs(u) < 0.94)
    stripe = (((xx + yy) / max(8.0, d_size / 8.0)) % 1.0) < 0.52
    yellow_px = in_band & (stripe | in_border)
    black_px = in_band & (~yellow_px)
    scuff_mask = np.clip((n_wear - 0.28) / 0.42, 0.0, 1.0)
    haz_rgba[yellow_px, 0] = 208
    haz_rgba[yellow_px, 1] = 156
    haz_rgba[yellow_px, 2] = 30
    haz_rgba[black_px, 0] = 20
    haz_rgba[black_px, 1] = 22
    haz_rgba[black_px, 2] = 24
    haz_rgba[in_band, 3] = np.clip(scuff_mask[in_band] * 218.0, 0, 224).astype(np.uint8)

    return _encode_rgba_png(oil_rgba), _encode_rgba_png(crack_rgba), _encode_rgba_png(haz_rgba)


@dataclass(frozen=True)
class BiolabTextures:
    """PBR texture & decal bundle for Bio Lab 01 underground facility."""

    concrete_albedo: bytes
    concrete_mr: bytes
    concrete_normal: bytes
    floor_albedo: bytes
    floor_mr: bytes
    floor_normal: bytes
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
    decal_oil_rgba: bytes
    decal_crack_rgba: bytes
    decal_hazard_rgba: bytes


def build_biolab_textures(
    tex_size: int = 256,
    seed: int = 707,
    surface_size: int | None = None,
) -> BiolabTextures:
    """Generate deterministic, seamless PBR maps & decals for Bio Lab 01."""
    if tex_size < 64 or tex_size > 1024 or (tex_size & (tex_size - 1)) != 0:
        raise ValueError(f"tex_size must be a power of 2 in [64, 1024], got {tex_size}")
    surf_s = tex_size if surface_size is None else surface_size
    if surf_s < 64 or surf_s > 1024 or (surf_s & (surf_s - 1)) != 0:
        raise ValueError(f"surface_size must be a power of 2 in [64, 1024], got {surf_s}")

    concrete_alb, concrete_mr, concrete_nrm = _make_wall_concrete_maps(surf_s, seed=seed)
    floor_alb, floor_mr, floor_nrm = _make_industrial_floor_maps(surf_s, seed=seed)
    steel_alb, steel_mr, steel_nrm = _make_steel_maps(tex_size, seed=seed)

    # Military olive Pelican rugged polymer case
    o_noise = _periodic_fbm(tex_size, seed=seed + 21, octaves=(8, 16, 32))
    o_rgb = np.zeros((tex_size, tex_size, 3), dtype=np.uint8)
    o_rgb[:, :, 0] = np.clip(62.0 + o_noise * 24.0, 34, 104).astype(np.uint8)
    o_rgb[:, :, 1] = np.clip(72.0 + o_noise * 26.0, 40, 114).astype(np.uint8)
    o_rgb[:, :, 2] = np.clip(58.0 + o_noise * 20.0, 32, 92).astype(np.uint8)
    o_rough = np.clip(0.62 + (1.0 - o_noise) * 0.20, 0.46, 0.86)
    o_metal = np.full((tex_size, tex_size), 0.08, dtype=np.float32)

    # Retro CRT green/amber terminal readout screen
    crt_img = Image.new("RGB", (128, 128), (12, 28, 26))
    cd = ImageDraw.Draw(crt_img)
    cd.rectangle([6, 6, 121, 121], outline=(48, 146, 132), width=2)
    for row in range(6):
        w_line = 38 + ((row * 29) % 58)
        col = (68, 224, 198) if row != 2 else (246, 168, 58)
        cd.rectangle([14, 18 + row * 16, 14 + w_line, 24 + row * 16], fill=col)
    crt_buf = io.BytesIO()
    crt_img.save(crt_buf, format="PNG", compress_level=3)

    hazard_alb, hazard_mr = _make_hazard_stripe_png(size=tex_size, seed=seed + 31)
    srv_alb, srv_emi, srv_mr = _make_server_front_png(size=tex_size, seed=seed + 41)
    grate_rgba, grate_mr, grate_norm = _make_grate_rgba_png(size=tex_size, seed=seed + 51)
    oil_rgba, crack_rgba, haz_decal_rgba = _make_decal_textures(size=min(256, surf_s), seed=seed + 81)

    # Single shared 256x256 grunge buffer reused across all 3 stencil signs (3x faster build)
    sign_grunge = _periodic_fbm(256, seed=seed + 60, octaves=(4, 12, 24))

    return BiolabTextures(
        concrete_albedo=concrete_alb,
        concrete_mr=concrete_mr,
        concrete_normal=concrete_nrm,
        floor_albedo=floor_alb,
        floor_mr=floor_mr,
        floor_normal=floor_nrm,
        steel_albedo=steel_alb,
        steel_mr=steel_mr,
        steel_normal=steel_nrm,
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
        sign_biolab_rgba=_make_stencil_sign_png("BIO LAB 01", shared_grunge=sign_grunge, seed=seed + 61),
        sign_server_rgba=_make_stencil_sign_png("SERVER ROOM", shared_grunge=sign_grunge, seed=seed + 62),
        sign_catwalk_rgba=_make_stencil_sign_png("CATWALK", width=384, height=112, shared_grunge=sign_grunge, seed=seed + 63),
        decal_oil_rgba=oil_rgba,
        decal_crack_rgba=crack_rgba,
        decal_hazard_rgba=haz_decal_rgba,
    )
