"""Repaint SWAT operator 1024px textures into matte charcoal tactical armor + urban digital camo.

Usage:
    uv run --offline --with numpy --with pillow python scripts/blender/recolor_swat_tactical.py
"""

from __future__ import annotations

import argparse
import io
import json
from pathlib import Path
import struct
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

_GLB_MAGIC = 0x46546C67
_ACCESSOR_DTYPES: dict[int, np.dtype[Any]] = {
    5121: np.dtype(np.uint8),
    5123: np.dtype(np.uint16),
    5125: np.dtype(np.uint32),
    5126: np.dtype(np.float32),
}
_ACCESSOR_COMPS: dict[str, int] = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def _validate_tex_size(tex_size: int) -> int:
    if isinstance(tex_size, bool) or not isinstance(tex_size, int):
        raise ValueError(f"tex_size must be int, got {type(tex_size).__name__}")
    if tex_size < 64 or tex_size > 2048 or (tex_size & (tex_size - 1)) != 0:
        raise ValueError(f"tex_size must be power-of-two in [64, 2048], got {tex_size}")
    return tex_size


def _parse_glb(glb_path: Path) -> tuple[dict[str, Any], bytes]:
    if not glb_path.is_file():
        raise FileNotFoundError(f"Missing GLB source: {glb_path}")
    raw = glb_path.read_bytes()
    magic, _, _ = struct.unpack_from("<III", raw, 0)
    if magic != _GLB_MAGIC:
        raise ValueError(f"Invalid GLB header in {glb_path}")
    jlen, _ = struct.unpack_from("<II", raw, 12)
    gltf = json.loads(raw[20 : 20 + jlen].decode("utf-8"))
    bin_off = 20 + jlen + 8
    return gltf, raw[bin_off:]


def _read_accessor(gltf: dict[str, Any], bin_chunk: bytes, acc_idx: int) -> np.ndarray:
    acc = gltf["accessors"][acc_idx]
    bv = gltf["bufferViews"][int(acc["bufferView"])]
    off = int(bv.get("byteOffset", 0)) + int(acc.get("byteOffset", 0))
    cnt = int(acc["count"])
    n_comp = _ACCESSOR_COMPS[acc["type"]]
    dt = _ACCESSOR_DTYPES[int(acc["componentType"])]
    eb = n_comp * dt.itemsize
    stride = int(bv.get("byteStride", eb))
    arr = np.frombuffer(bin_chunk, dtype=np.uint8, offset=off, count=cnt * stride).reshape(cnt, stride)
    out = np.ascontiguousarray(arr[:, :eb]).view(dt)
    return out.reshape(cnt) if n_comp == 1 else out.reshape(cnt, n_comp)


def _extract_embedded_images(gltf: dict[str, Any], bin_chunk: bytes, size: int) -> tuple[np.ndarray, np.ndarray]:
    resamp = getattr(Image, "Resampling", Image)
    bc_arr: np.ndarray | None = None
    mr_arr: np.ndarray | None = None
    bvs = gltf.get("bufferViews", [])
    for im in gltf.get("images", []):
        name = (im.get("name") or "").lower()
        bv = bvs[int(im["bufferView"])]
        off = int(bv.get("byteOffset", 0))
        length = int(bv["byteLength"])
        with Image.open(io.BytesIO(bin_chunk[off : off + length])) as pil_im:
            rgb = np.asarray(pil_im.convert("RGB").resize((size, size), resamp.LANCZOS), dtype=np.float32)
        if "basecolor" in name or "albedo" in name:
            bc_arr = rgb
        elif "mr" in name or "rough" in name or "metal" in name:
            mr_arr = rgb
    if bc_arr is None or mr_arr is None:
        raise ValueError("Source GLB must embed both basecolor and mr PNG images")
    return bc_arr, mr_arr


def _dilate_mask(mask: np.ndarray, pixels: int = 2) -> np.ndarray:
    out = mask.copy()
    for _ in range(pixels):
        grown = out.copy()
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            grown |= np.roll(np.roll(out, dy, axis=0), dx, axis=1)
        out = grown
    return out


def _dilate_gutter_rgb(arr: np.ndarray, valid_mask: np.ndarray, pixels: int = 3) -> np.ndarray:
    out = arr.astype(np.float32).copy()
    filled = valid_mask.copy()
    for _ in range(pixels):
        acc = np.zeros_like(out, dtype=np.float32)
        cnt = np.zeros(valid_mask.shape, dtype=np.float32)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            s_val = np.roll(np.roll(out, dy, axis=0), dx, axis=1)
            s_msk = np.roll(np.roll(filled, dy, axis=0), dx, axis=1)
            acc += s_val * s_msk[..., None]
            cnt += s_msk.astype(np.float32)
        grow = (~filled) & (cnt > 0)
        if not np.any(grow):
            break
        out[grow] = acc[grow] / cnt[grow, None]
        filled = filled | grow
    return np.clip(out, 0, 255).astype(np.uint8)


def _compute_vivid_insignia_mask(src_bc: np.ndarray) -> np.ndarray:
    r, g, b = src_bc[..., 0], src_bc[..., 1], src_bc[..., 2]
    mx = np.maximum(r, np.maximum(g, b))
    mn = np.minimum(r, np.minimum(g, b))
    sat = (mx - mn) / np.maximum(mx, 1.0)
    # Match strictly high-chroma LOB yellow gold and red/blue flag stripes (ignore dull tan khaki)
    is_yellow = (sat > 0.52) & ((r - b) > 85.0) & ((g - b) > 65.0) & (r > 150.0)
    is_flag = (sat > 0.42) & (((r - g) > 45.0) | ((b - r) > 30.0)) & (mx > 90.0)
    return _dilate_mask(is_yellow | is_flag, pixels=1)


def rasterize_swat_uv_masks(prep_glb: Path, tex_size: int = 1024) -> dict[str, np.ndarray]:
    """Rasterize 3D-segmented tactical part masks (armor, camo, preserve, valid) in UV space."""
    size = _validate_tex_size(tex_size)
    gltf, bin_chunk = _parse_glb(prep_glb)
    src_bc, _ = _extract_embedded_images(gltf, bin_chunk, size)

    prim = gltf["meshes"][0]["primitives"][0]
    pos = _read_accessor(gltf, bin_chunk, int(prim["attributes"]["POSITION"])).astype(np.float32)
    nrm = _read_accessor(gltf, bin_chunk, int(prim["attributes"]["NORMAL"])).astype(np.float32)
    uv0 = _read_accessor(gltf, bin_chunk, int(prim["attributes"]["TEXCOORD_0"])).astype(np.float32)
    tris = _read_accessor(gltf, bin_chunk, int(prim["indices"])).reshape(-1, 3)

    tri_pos = pos[tris].mean(axis=1)
    tri_nrm = nrm[tris].mean(axis=1)
    tri_uv = uv0[tris]

    x, y, z = tri_pos[:, 0], tri_pos[:, 1], tri_pos[:, 2]
    nz = tri_nrm[:, 2]
    is_head = y >= 1.455
    is_boots = y <= 0.24
    is_vest = (y >= 1.03) & (y < 1.455) & (np.abs(x) < 0.175)
    is_collar = (y >= 1.36) & (y < 1.455) & (np.abs(x) < 0.205)
    is_belt = (y >= 0.885) & (y < 1.03) & (np.abs(x) < 0.208)
    is_holster = (y >= 0.68) & (y < 0.885) & (x < -0.155) & (np.abs(x) < 0.22)
    is_gloves = (y >= 0.70) & (y < 0.985) & (np.abs(x) >= 0.23)
    is_kneepads = (y >= 0.40) & (y <= 0.56) & (np.abs(x) < 0.22) & (z > 0.045) & (nz > 0.20)
    tri_armor = is_head | is_boots | is_vest | is_collar | is_belt | is_holster | is_gloves | is_kneepads

    armor_img = Image.new("L", (size, size), 0)
    camo_img = Image.new("L", (size, size), 0)
    d_armor = ImageDraw.Draw(armor_img)
    d_camo = ImageDraw.Draw(camo_img)
    scale = float(size - 1)

    for idx in range(len(tris)):
        pts = [(float(tri_uv[idx, k, 0]) * scale, float(tri_uv[idx, k, 1]) * scale) for k in range(3)]
        if tri_armor[idx]:
            d_armor.polygon(pts, fill=255, outline=255)
        else:
            d_camo.polygon(pts, fill=255, outline=255)

    armor_raw = np.asarray(armor_img, dtype=np.uint8) > 0
    camo_raw = np.asarray(camo_img, dtype=np.uint8) > 0
    valid_m = armor_raw | camo_raw

    preserve_m = _compute_vivid_insignia_mask(src_bc) & valid_m
    armor_m = armor_raw & (~preserve_m)
    camo_m = camo_raw & (~armor_m) & (~preserve_m)
    return {"armor": armor_m, "camo": camo_m, "preserve": preserve_m, "valid": valid_m}


def _generate_urban_digital_camo(size: int, seed: int = 2026) -> np.ndarray:
    """Create multi-scale grey/slate/charcoal digital block camo array in [0..255]."""
    rng = np.random.default_rng(seed)
    coarse_step = max(4, round(size / 84))
    fine_step = max(2, round(size / 192))

    c_h = (size + coarse_step - 1) // coarse_step
    c_w = (size + coarse_step - 1) // coarse_step
    f_h = (size + fine_step - 1) // fine_step
    f_w = (size + fine_step - 1) // fine_step

    c_idx = rng.choice([0, 1, 2, 3], size=(c_h, c_w), p=[0.24, 0.36, 0.25, 0.15])
    f_idx = rng.choice([0, 1, 2, 3], size=(f_h, f_w), p=[0.30, 0.32, 0.24, 0.14])

    c_up = np.repeat(np.repeat(c_idx, coarse_step, axis=0), coarse_step, axis=1)[:size, :size]
    f_up = np.repeat(np.repeat(f_idx, fine_step, axis=0), fine_step, axis=1)[:size, :size]

    # Blend micro digital speckle onto coarse digital patches
    patch_override = rng.random((f_h, f_w)) < 0.34
    p_up = np.repeat(np.repeat(patch_override, fine_step, axis=0), fine_step, axis=1)[:size, :size]
    tone_idx = np.where(p_up, f_up, c_up)

    palette = np.array(
        [
            [28.0, 30.0, 34.0],    # #1C1E22 deep slate
            [56.0, 60.0, 66.0],    # #383C42 tactical charcoal-grey
            [90.0, 95.0, 102.0],   # #5A5F66 steel grey
            [132.0, 138.0, 146.0], # #848A92 crisp light ash digital accent
        ],
        dtype=np.float32,
    )
    return palette[tone_idx]


def recolor_swat_textures(
    prep_glb: Path,
    out_basecolor: Path,
    out_mr: Path,
    tex_size: int = 1024,
) -> dict[str, int]:
    """Repaint SWAT basecolor & MR maps from fsb_ready_for_rig.glb embedded sources."""
    size = _validate_tex_size(tex_size)
    gltf, bin_chunk = _parse_glb(prep_glb)
    src_bc, src_mr = _extract_embedded_images(gltf, bin_chunk, size)
    masks = rasterize_swat_uv_masks(prep_glb, size)
    armor_m = masks["armor"]
    camo_m = masks["camo"]
    preserve_m = masks["preserve"]
    valid_m = masks["valid"]

    src_luma = (0.2126 * src_bc[..., 0] + 0.7152 * src_bc[..., 1] + 0.0722 * src_bc[..., 2])
    ref_luma = max(45.0, float(np.median(src_luma[valid_m]))) if np.any(valid_m) else 95.0
    shade_armor = np.clip(src_luma / ref_luma, 0.24, 1.38)[..., None]
    shade_camo = np.clip(src_luma / ref_luma, 0.34, 1.48)[..., None]

    # Armor plates/helmet/boots: rich matte charcoal preserving fold seams & straps
    charcoal_base = np.array([32.0, 37.0, 44.0], dtype=np.float32)[None, None, :]
    armor_rgb = np.clip(charcoal_base * shade_armor, 8.0, 110.0)

    # Trousers & sleeves: multi-tone Urban Digital Camo retaining fabric wrinkles
    camo_pattern = _generate_urban_digital_camo(size)
    camo_rgb = np.clip(camo_pattern * shade_camo, 12.0, 196.0)

    out_bc = np.full_like(src_bc, np.array([32.0, 36.0, 42.0], dtype=np.float32))
    out_bc[armor_m] = armor_rgb[armor_m]
    out_bc[camo_m] = camo_rgb[camo_m]
    out_bc[preserve_m] = np.clip(src_bc[preserve_m] * 1.06, 0.0, 255.0)
    bc_u8 = _dilate_gutter_rgb(out_bc, valid_m, pixels=10)

    # Subtle crispness lift without harsh haloing
    pil_bc = Image.fromarray(bc_u8, mode="RGB").filter(ImageFilter.UnsharpMask(radius=1.0, percent=78, threshold=2))

    # Calibrate Roughness/Metalness: armor plates (0.54) show studio form vs matte camo cloth (0.86)
    mr_out = np.full_like(src_mr, np.array([255.0, 212.0, 0.0], dtype=np.float32))
    src_rough = np.clip(src_mr[..., 1] / 255.0, 0.3, 1.0)
    armor_rough = np.clip(0.54 + (src_rough - 0.85) * 0.45 + (1.0 - shade_armor[..., 0]) * 0.14, 0.42, 0.72)
    camo_rough = np.clip(0.84 + (src_rough - 0.85) * 0.35, 0.76, 0.94)
    mr_out[armor_m, 1] = armor_rough[armor_m] * 255.0
    mr_out[camo_m, 1] = camo_rough[camo_m] * 255.0
    mr_out[preserve_m, 1] = 220.0
    mr_out[armor_m, 2] = 14.0  # slight hardware/coated shell specular response
    mr_out[camo_m, 2] = 0.0
    mr_u8 = _dilate_gutter_rgb(mr_out, valid_m, pixels=10)
    pil_mr = Image.fromarray(mr_u8, mode="RGB")

    out_basecolor.parent.mkdir(parents=True, exist_ok=True)
    out_mr.parent.mkdir(parents=True, exist_ok=True)
    pil_bc.save(out_basecolor, format="PNG", optimize=True)
    pil_mr.save(out_mr, format="PNG", optimize=True)

    return {
        "armor_pixels": int(armor_m.sum()),
        "camo_pixels": int(camo_m.sum()),
        "preserve_pixels": int(preserve_m.sum()),
    }


def main() -> int:
    repo_root = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(description="Repaint SWAT tactical charcoal armor + urban camo textures")
    parser.add_argument("--prep-glb", type=Path, default=repo_root / "model" / "assets" / "fsb_ready_for_rig.glb")
    parser.add_argument(
        "--out-basecolor",
        type=Path,
        default=repo_root / "model" / "assets" / "fsb_textures" / "fsb_basecolor.png",
    )
    parser.add_argument(
        "--out-mr",
        type=Path,
        default=repo_root / "model" / "assets" / "fsb_textures" / "fsb_mr.png",
    )
    parser.add_argument("--tex-size", type=int, default=1024)
    args = parser.parse_args()

    stats = recolor_swat_textures(
        prep_glb=args.prep_glb.resolve(),
        out_basecolor=args.out_basecolor.resolve(),
        out_mr=args.out_mr.resolve(),
        tex_size=args.tex_size,
    )
    print(f"[OK] Repainted SWAT textures ({args.tex_size}px): {stats}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
