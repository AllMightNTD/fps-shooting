"""Convert and normalize the rigged SkinnedMesh fps_arms.glb to glTF 2.0 metallic-roughness PBR."""

from __future__ import annotations

import io
import json
from pathlib import Path
import struct
from typing import Any, Sequence

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

_GLB_MAGIC = 0x46546C67  # 'glTF'
_CHUNK_JSON = 0x4E4F534A  # 'JSON'
_CHUNK_BIN = 0x004E4942  # 'BIN\0'
_SPEC_GLOSS_EXT = "KHR_materials_pbrSpecularGlossiness"
_ROOT_SOURCE_GLB = Path(__file__).resolve().parents[2] / "fps_arms.glb"
_ASSET_SOURCE_GLB = Path(__file__).resolve().parents[1] / "assets" / "fps_arms.glb"

FPS_ARMS_METADATA: dict[str, object] = {
    "character": "FPS_Arms_Skinned",
    "rigType": "skinned",
    "upperLen": 0.2587,
    "forearmLen": 0.2543,
    "attribution": {
        "author": "DJMaesen",
        "license": "CC-BY-4.0",
        "source": "https://sketchfab.com/3d-models/fps-arms-08ec4403a47645d8ad80633abf13d39d",
    },
    "leftHandBasis": {
        "distal": [-0.0289, 0.5375, -0.8428],
        "radial": [0.8447, 0.4639, 0.2669],
        "palmNormal": [0.5344, -0.7042, -0.4674],
        "palmOffset": [0.0067, 0.0225, -0.0604],
    },
    "rightHandBasis": {
        "distal": [0.0289, 0.5375, -0.8428],
        "radial": [-0.8447, 0.4639, 0.2669],
        "palmNormal": [-0.5344, -0.7042, -0.4674],
        "palmOffset": [-0.0067, 0.0225, -0.0604],
    },
    "bones": {
        "leftArm": "L_arm_01",
        "leftElbow": "L_elbow_02",
        "leftWrist": "L_wrist_03",
        "rightArm": "R_arm_023",
        "rightElbow": "R_elbow_024",
        "rightWrist": "R_wrist_025",
        "rightIndex": ["R_point1_030", "R_point2_031", "R_point3_032"],
    },
}


def _validate_texture_size(texture_size: int) -> int:
    if isinstance(texture_size, bool) or not isinstance(texture_size, int):
        raise ValueError(f"texture_size must be an integer, got {type(texture_size).__name__}")
    if texture_size < 64 or texture_size > 2048 or (texture_size & (texture_size - 1)) != 0:
        raise ValueError(f"texture_size must be a power of two in [64, 2048], got {texture_size}")
    return texture_size


def _parse_glb(raw_bytes: bytes) -> tuple[dict[str, Any], bytes]:
    if len(raw_bytes) < 20:
        raise ValueError("GLB payload too small")

    magic, version, total_len = struct.unpack_from("<III", raw_bytes, 0)
    if magic != _GLB_MAGIC:
        raise ValueError(f"Invalid GLB magic: 0x{magic:08x}")
    if version != 2:
        raise ValueError(f"Unsupported glTF version: {version}")
    if total_len != len(raw_bytes):
        raise ValueError(f"GLB length mismatch: header={total_len}, actual={len(raw_bytes)}")

    json_len, json_type = struct.unpack_from("<II", raw_bytes, 12)
    if json_type != _CHUNK_JSON:
        raise ValueError("First GLB chunk must be JSON")
    json_end = 20 + json_len
    if json_end + 8 > len(raw_bytes):
        raise ValueError("GLB JSON chunk truncated or missing BIN header")

    try:
        gltf = json.loads(raw_bytes[20:json_end].decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("Invalid glTF JSON chunk") from exc

    if not isinstance(gltf, dict):
        raise ValueError("glTF root JSON must be an object")

    bin_len, bin_type = struct.unpack_from("<II", raw_bytes, json_end)
    if bin_type != _CHUNK_BIN:
        raise ValueError("Second GLB chunk must be BIN")
    bin_start = json_end + 8
    bin_end = bin_start + bin_len
    if bin_end > len(raw_bytes):
        raise ValueError("GLB BIN chunk truncated")

    return gltf, raw_bytes[bin_start:bin_end]


def _extract_image_bytes(gltf: dict[str, Any], bin_chunk: bytes, image_idx: int) -> bytes:
    images = gltf.get("images")
    buffer_views = gltf.get("bufferViews")
    if not isinstance(images, list) or not isinstance(buffer_views, list):
        raise ValueError("glTF must contain images and bufferViews")
    if image_idx < 0 or image_idx >= len(images):
        raise ValueError(f"Missing image[{image_idx}] in source GLB")

    bv_idx = images[image_idx].get("bufferView")
    if not isinstance(bv_idx, int) or bv_idx < 0 or bv_idx >= len(buffer_views):
        raise ValueError(f"image[{image_idx}] has invalid bufferView")

    bv = buffer_views[bv_idx]
    offset = int(bv.get("byteOffset", 0))
    length = int(bv.get("byteLength", 0))
    if offset < 0 or length <= 0 or offset + length > len(bin_chunk):
        raise ValueError(f"bufferView[{bv_idx}] out of BIN bounds")
    return bin_chunk[offset : offset + length]


def _resize_image(img_bytes: bytes, texture_size: int, target_mode: str) -> Image.Image:
    # Convert mode before LANCZOS resizing so palette ('P') images interpolate grayscale values cleanly.
    resampling = getattr(Image, "Resampling", Image)
    with Image.open(io.BytesIO(img_bytes)) as opened:
        converted = opened.convert(target_mode)
        return converted.resize((texture_size, texture_size), resampling.LANCZOS)


def _encode_png(image: Image.Image) -> bytes:
    buf = io.BytesIO()
    image.save(buf, format="PNG", compress_level=3)
    return buf.getvalue()


_ACCESSOR_DTYPES: dict[int, np.dtype[Any]] = {
    5121: np.dtype(np.uint8),
    5123: np.dtype(np.uint16),
    5125: np.dtype(np.uint32),
    5126: np.dtype(np.float32),
}

_ACCESSOR_COMPS: dict[str, int] = {
    "SCALAR": 1,
    "VEC2": 2,
    "VEC3": 3,
    "VEC4": 4,
}


def _read_accessor(gltf: dict[str, Any], bin_chunk: bytes, accessor_idx: int) -> np.ndarray:
    acc = gltf["accessors"][accessor_idx]
    bv = gltf["bufferViews"][int(acc["bufferView"])]
    offset = int(bv.get("byteOffset", 0)) + int(acc.get("byteOffset", 0))
    count = int(acc["count"])
    n_comp = _ACCESSOR_COMPS[acc["type"]]
    dt = _ACCESSOR_DTYPES[int(acc["componentType"])]
    elem_bytes = n_comp * dt.itemsize
    stride = int(bv.get("byteStride", elem_bytes))
    raw_bytes = np.frombuffer(bin_chunk, dtype=np.uint8, offset=offset, count=count * stride).reshape(count, stride)
    data = np.ascontiguousarray(raw_bytes[:, :elem_bytes]).view(dt)
    return data.reshape(count) if n_comp == 1 else data.reshape(count, n_comp)


def _extract_mesh_uv_data(
    gltf: dict[str, Any],
    bin_chunk: bytes,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    prim = gltf["meshes"][0]["primitives"][0]
    attrs = prim["attributes"]
    pos = _read_accessor(gltf, bin_chunk, int(attrs["POSITION"])).astype(np.float32)
    nrm = _read_accessor(gltf, bin_chunk, int(attrs["NORMAL"])).astype(np.float32)
    uv0 = _read_accessor(gltf, bin_chunk, int(attrs["TEXCOORD_0"])).astype(np.float32)
    tris = _read_accessor(gltf, bin_chunk, int(prim["indices"])).reshape(-1, 3)
    return pos, nrm, uv0, tris


def _rasterize_uv_islands(
    uv0: np.ndarray,
    nrm: np.ndarray,
    tris: np.ndarray,
    size: int,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Rasterize disjoint UV islands (sleeve, glove, skin) and per-skin-pixel palmar weight."""
    sleeve_img = Image.new("L", (size, size), 0)
    glove_img = Image.new("L", (size, size), 0)
    skin_img = Image.new("L", (size, size), 0)
    palmar_img = Image.new("L", (size, size), 0)

    d_sleeve = ImageDraw.Draw(sleeve_img)
    d_glove = ImageDraw.Draw(glove_img)
    d_skin = ImageDraw.Draw(skin_img)
    d_palmar = ImageDraw.Draw(palmar_img)

    tri_uv = uv0[tris]  # (T, 3, 2)
    centroids = tri_uv.mean(axis=1)  # (T, 2)
    tri_palmar = np.clip(-nrm[tris, 1].mean(axis=1), 0.0, 1.0)
    scale = float(size - 1)

    for idx in range(len(tris)):
        cu, cv = float(centroids[idx, 0]), float(centroids[idx, 1])
        pts = [(float(tri_uv[idx, k, 0]) * scale, float(tri_uv[idx, k, 1]) * scale) for k in range(3)]
        if cu < 0.675 and cv > 0.485:
            d_sleeve.polygon(pts, fill=255, outline=255)
        elif cu < 0.570 and cv < 0.485:
            d_glove.polygon(pts, fill=255, outline=255)
        else:
            d_skin.polygon(pts, fill=255, outline=255)
            p_val = int(round(float(tri_palmar[idx]) * 255.0))
            if p_val > 0:
                d_palmar.polygon(pts, fill=p_val, outline=p_val)

    m_skin = np.asarray(skin_img, dtype=np.uint8) > 0
    m_glove = (np.asarray(glove_img, dtype=np.uint8) > 0) & (~m_skin)
    m_sleeve = (np.asarray(sleeve_img, dtype=np.uint8) > 0) & (~m_skin) & (~m_glove)

    blur_r = max(1.0, 2.5 * size / 512.0)
    palmar_smooth = palmar_img.filter(ImageFilter.GaussianBlur(radius=blur_r))
    palmar_w = np.asarray(palmar_smooth, dtype=np.float32) / 255.0
    return m_sleeve, m_glove, m_skin, palmar_w


def _uv_distance_field(u_grid: np.ndarray, v_grid: np.ndarray, seam_uvs: np.ndarray) -> np.ndarray:
    if len(seam_uvs) == 0:
        return np.full_like(u_grid, 10.0, dtype=np.float32)
    su = seam_uvs[:, 0].astype(np.float32)[None, None, :]
    sv = seam_uvs[:, 1].astype(np.float32)[None, None, :]
    d2 = (u_grid[..., None] - su) ** 2 + (v_grid[..., None] - sv) ** 2
    return np.sqrt(d2.min(axis=2))


def _dilate_gutter(arr: np.ndarray, valid_mask: np.ndarray, pixels: int = 3) -> np.ndarray:
    """Dilate valid island pixels outward into empty UV gutter to prevent mipmap border bleeding."""
    out = arr.copy()
    filled = valid_mask.copy()
    for _ in range(pixels):
        next_filled = filled.copy()
        acc = np.zeros_like(out, dtype=np.float32)
        cnt = np.zeros(valid_mask.shape, dtype=np.float32)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            shifted_val = np.roll(np.roll(out, dy, axis=0), dx, axis=1)
            shifted_mask = np.roll(np.roll(filled, dy, axis=0), dx, axis=1)
            acc += shifted_val * (shifted_mask[..., None] if out.ndim == 3 else shifted_mask)
            cnt += shifted_mask.astype(np.float32)
        grow = (~filled) & (cnt > 0)
        if not np.any(grow):
            break
        if out.ndim == 3:
            out[grow] = (acc[grow] / cnt[grow, None]).astype(out.dtype)
        else:
            out[grow] = (acc[grow] / cnt[grow]).astype(out.dtype)
        next_filled[grow] = True
        filled = next_filled
    return out


def _height_delta_to_normal_rgb(
    base_normal_rgb: np.ndarray,
    height_field: np.ndarray,
    mask: np.ndarray,
    strength: float,
) -> np.ndarray:
    """Perturb an existing tangent-space normal map using central-difference height gradients inside mask."""
    hx = (np.roll(height_field, -1, axis=1) - np.roll(height_field, 1, axis=1)) * (0.5 * strength)
    hy = (np.roll(height_field, -1, axis=0) - np.roll(height_field, 1, axis=0)) * (0.5 * strength)

    nrm = (base_normal_rgb.astype(np.float32) / 255.0) * 2.0 - 1.0
    nrm[..., 0] = np.where(mask, nrm[..., 0] - hx, nrm[..., 0])
    nrm[..., 1] = np.where(mask, nrm[..., 1] - hy, nrm[..., 1])
    inv_len = 1.0 / np.maximum(1e-5, np.linalg.norm(nrm, axis=2, keepdims=True))
    nrm *= inv_len
    return np.clip((nrm * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)


_VALID_ARMS_VARIANTS = ("swat", "female")


def _validate_arms_variant(variant: str) -> str:
    if variant not in _VALID_ARMS_VARIANTS:
        raise ValueError(f"Unsupported fps_arms variant {variant!r}; expected one of {_VALID_ARMS_VARIANTS}")
    return variant


def _urban_digital_camo_pattern(u_grid: np.ndarray, v_grid: np.ndarray) -> np.ndarray:
    """Generate crisp fine-grain matte charcoal urban digital camo matched to VANGUARD uniform."""
    # Multi-scale rectilinear digital pixels (medium clusters + crisp micro flecks, zero sine polka ovals)
    mu = np.floor(u_grid * 88.0).astype(np.int64)
    mv = np.floor(v_grid * 64.0).astype(np.int64)
    cu = np.floor(u_grid * 196.0).astype(np.int64)
    cv = np.floor(v_grid * 144.0).astype(np.int64)
    fu = np.floor(u_grid * 392.0).astype(np.int64)
    fv = np.floor(v_grid * 288.0).astype(np.int64)
    h_macro = ((mu * 374761393) ^ (mv * 668265263)) & 255
    h_coarse = ((cu * 73856093) ^ (cv * 19349663) ^ ((cu >> 1) * 83492791)) & 255
    h_fine = ((fu * 2654435761) ^ (fv * 2246822519)) & 255

    camo_rgb = np.empty((*u_grid.shape, 3), dtype=np.float32)
    camo_rgb[...] = np.array([42.0, 46.0, 52.0], dtype=np.float32)
    m_dark = (h_macro < 72) | ((h_coarse < 96) & (h_fine < 130))
    camo_rgb[m_dark] = np.array([31.0, 34.0, 39.0], dtype=np.float32)
    m_mid = (~m_dark) & ((h_macro > 168) | ((h_coarse > 142) & (h_fine > 148)))
    camo_rgb[m_mid] = np.array([56.0, 62.0, 70.0], dtype=np.float32)
    m_light = (h_coarse > 212) & (h_fine > 112) & (h_macro > 110)
    camo_rgb[m_light] = np.array([72.0, 79.0, 88.0], dtype=np.float32)
    camo_smooth = (
        camo_rgb * 0.52
        + np.roll(camo_rgb, 1, axis=1) * 0.12
        + np.roll(camo_rgb, -1, axis=1) * 0.12
        + np.roll(camo_rgb, 1, axis=0) * 0.12
        + np.roll(camo_rgb, -1, axis=0) * 0.12
    )
    return camo_smooth


def _soften_normal_for_bare_skin(norm_out: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """Replace heavy sleeve cloth-fold normals with smooth anatomical skin normals."""
    out = norm_out.copy()
    flat = np.array([128.0, 128.0, 255.0], dtype=np.float32)
    blended = out.astype(np.float32) * 0.08 + flat[None, None, :] * 0.92
    vec = blended * (2.0 / 255.0) - 1.0
    length = np.linalg.norm(vec, axis=2, keepdims=True)
    vec = vec / np.maximum(length, 1e-6)
    out[mask] = np.clip((vec * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)[mask]
    return out


def _paint_arms_sleeve(
    *,
    variant: str,
    size: int,
    u_grid: np.ndarray,
    xx: np.ndarray,
    yy: np.ndarray,
    orig_diff: np.ndarray,
    orig_occ: np.ndarray,
    m_sleeve: np.ndarray,
    diff_out: np.ndarray,
    mr_out: np.ndarray,
    norm_out: np.ndarray,
    occ_out: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Paint sleeve/forearm + wrist cuff PBR channels for 'swat' or 'female'."""
    occ_t = np.clip((orig_occ - 220.0) / 34.0, 0.0, 1.0)
    lum_t = np.clip((orig_diff.mean(axis=2) - 12.0) / 26.0, 0.0, 1.0)
    crest_t = np.clip(0.62 * occ_t + 0.38 * lum_t, 0.0, 1.0)

    cuff_t = np.clip((u_grid - 0.562) / 0.020, 0.0, 1.0)
    rib_wave = np.sin((yy / max(1.0, float(size - 1))) * (2.0 * np.pi * 76.0))
    cuff_seam = m_sleeve & (np.abs(u_grid - 0.568) < 0.0045)
    stitch_dash = (yy.astype(np.int32) % max(3, round(5.0 * size / 512.0))) < max(2, round(3.0 * size / 512.0))
    cuff_stitch = cuff_seam & stitch_dash

    if variant == "female":
        rng = np.random.default_rng(912)
        pore_noise = rng.normal(0.0, 0.012, (size, size)).astype(np.float32)
        # Warm athletic bare forearm skin calibrated for FPP viewmodel lighting (matches VALKYRIE skin)
        female_arm_base = np.array([172.0, 128.0, 108.0], dtype=np.float32)
        forearm_rgb = female_arm_base[None, None, :] * np.clip(0.92 + 0.06 * crest_t + pore_noise, 0.86, 1.01)[..., None]
        wrap_base = np.array([22.0, 24.0, 28.0], dtype=np.float32)
        wrap_rgb = wrap_base[None, None, :] * (0.88 + 0.12 * rib_wave)[..., None] * (0.82 + 0.20 * crest_t)[..., None]
        sleeve_final_rgb = forearm_rgb * (1.0 - cuff_t[..., None]) + wrap_rgb * cuff_t[..., None]
        # Soft contact band at wrist strap edge instead of fabric stitch seam on bare skin
        wrap_lip = m_sleeve & (u_grid >= 0.558) & (u_grid <= 0.568)
        sleeve_final_rgb[wrap_lip] *= 0.78

        forearm_rough = np.clip(0.66 + 0.04 * (1.0 - crest_t) + pore_noise, 0.60, 0.74)
        wrap_rough = 0.84 - 0.06 * rib_wave
        sleeve_final_rough = forearm_rough * (1.0 - cuff_t) + wrap_rough * cuff_t

        bare_mask = m_sleeve & (cuff_t < 0.5)
        norm_out = _soften_normal_for_bare_skin(norm_out, bare_mask)
        norm_out = _height_delta_to_normal_rgb(norm_out, 0.24 * rib_wave * cuff_t, m_sleeve, strength=1.8)
        occ_out[m_sleeve] = np.where(
            cuff_t[m_sleeve] < 0.2,
            0.94 + 0.06 * occ_t[m_sleeve],
            occ_out[m_sleeve] * (0.86 + 0.14 * rib_wave[m_sleeve]),
        )
    else:
        v_grid_sl = yy / max(1.0, float(size - 1))
        # Smooth continuous ripstop twill fabric micro-weave (fine cordura threads, zero pixel aliasing)
        twill_u = 0.5 + 0.5 * np.sin(u_grid * (2.0 * np.pi * 280.0))
        twill_v = 0.5 + 0.5 * np.sin(v_grid_sl * (2.0 * np.pi * 280.0))
        rip_grid = np.clip((twill_u * 0.5 + twill_v * 0.5) ** 2.0, 0.0, 1.0).astype(np.float32)
        rip_fine = (0.5 + 0.5 * np.sin((u_grid + v_grid_sl) * (2.0 * np.pi * 340.0))) * 0.018
        camo_base = _urban_digital_camo_pattern(u_grid, v_grid_sl)
        cuff_base = np.array([25.0, 28.0, 32.0], dtype=np.float32)  # matte dark charcoal cuff

        sleeve_factor = (0.68 + 0.34 * crest_t) * (1.0 - 0.045 * rip_grid - rip_fine)
        sleeve_rgb = camo_base * sleeve_factor[..., None]
        cuff_rgb = cuff_base[None, None, :] * (0.86 + 0.14 * rib_wave)[..., None] * (0.74 + 0.28 * crest_t)[..., None]
        sleeve_final_rgb = sleeve_rgb * (1.0 - cuff_t[..., None]) + cuff_rgb * cuff_t[..., None]
        sleeve_final_rgb[cuff_stitch] = np.array([68.0, 72.0, 78.0], dtype=np.float32)

        sleeve_rough = 0.96 - 0.28 * (crest_t ** 1.45)
        cuff_rough = 0.88 - 0.06 * rib_wave
        sleeve_final_rough = sleeve_rough * (1.0 - cuff_t) + cuff_rough * cuff_t
        sleeve_final_rough[cuff_stitch] = 0.90

        sleeve_height = (0.16 * rip_grid) * (1.0 - cuff_t) + (0.26 * rib_wave) * cuff_t
        norm_out = _height_delta_to_normal_rgb(norm_out, sleeve_height, m_sleeve, strength=1.8)
        occ_out[m_sleeve] *= np.where(cuff_t[m_sleeve] > 0.2, 0.86 + 0.14 * rib_wave[m_sleeve], 1.0)

    diff_out[m_sleeve] = sleeve_final_rgb[m_sleeve]
    mr_out[m_sleeve, 1] = np.clip(sleeve_final_rough[m_sleeve] * 255.0, 125, 246).astype(np.uint8)
    mr_out[m_sleeve, 2] = 0
    return diff_out, mr_out, norm_out, occ_out


def _paint_arms_skin(
    *,
    variant: str,
    size: int,
    orig_diff: np.ndarray,
    d_sk_collar: np.ndarray,
    m_skin: np.ndarray,
    diff_out: np.ndarray,
    mr_out: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """Paint exposed thumb/finger skin harmonious with either swat or female arms."""
    rng = np.random.default_rng(707)
    skin_noise = rng.normal(0.0, 0.025, (size, size)).astype(np.float32)
    collar_lip = np.clip(1.0 - d_sk_collar / 0.028, 0.0, 1.0)

    if variant == "female":
        skin_luma = np.clip(orig_diff.mean(axis=2) / 145.0, 0.68, 1.04)[..., None]
        female_hand_base = np.array([170.0, 126.0, 106.0], dtype=np.float32)[None, None, :]
        skin_rgb = np.clip(female_hand_base * (0.80 + 0.22 * skin_luma), 0, 255)
        skin_rgb = np.where(skin_rgb > 152.0, 152.0 + (skin_rgb - 152.0) * 0.32, skin_rgb)
        skin_rgb *= (1.0 - 0.50 * collar_lip[..., None])
        skin_rough = np.clip(0.64 + skin_noise, 0.58, 0.72)
    else:
        skin_luma = (0.299 * orig_diff[..., 0] + 0.587 * orig_diff[..., 1] + 0.114 * orig_diff[..., 2])[..., None]
        neutral_skin = skin_luma * np.array([1.10, 0.96, 0.85], dtype=np.float32)[None, None, :]
        skin_balanced = orig_diff * 0.64 + neutral_skin * 0.36
        skin_rgb = np.clip(skin_balanced * 0.64, 0, 255)
        # Soft-knee compress hot skin highlights so thumb knuckle never blows out under overhead key light
        skin_rgb = np.where(skin_rgb > 120.0, 120.0 + (skin_rgb - 120.0) * 0.32, skin_rgb)
        skin_rgb *= (1.0 - 0.58 * collar_lip[..., None])
        skin_rough = np.clip(0.62 + skin_noise, 0.55, 0.69)
        droplet_dots = rng.random((size, size)) < 0.014
        skin_rough[droplet_dots] = 0.42

    diff_out[m_skin] = skin_rgb[m_skin]
    mr_out[m_skin, 1] = np.clip(skin_rough[m_skin] * 255.0, 82, 180).astype(np.uint8)
    mr_out[m_skin, 2] = 0
    return diff_out, mr_out


def _stylize_fps_arms_textures(
    gltf: dict[str, Any],
    orig_bin: bytes,
    diffuse_img: Image.Image,
    spec_gloss_img: Image.Image,
    normal_img: Image.Image,
    occ_img: Image.Image,
    variant: str = "swat",
) -> tuple[bytes, bytes, bytes, bytes]:
    """Apply UV-island-segmented PBR stylization ('swat' urban camo sleeve or 'female' bare forearm)."""
    _validate_arms_variant(variant)
    size = diffuse_img.size[0]
    pos, nrm, uv0, tris = _extract_mesh_uv_data(gltf, orig_bin)
    m_sleeve, m_glove, m_skin, palmar_w = _rasterize_uv_islands(uv0, nrm, tris, size)

    orig_diff = np.asarray(diffuse_img, dtype=np.float32)
    orig_sg = np.asarray(spec_gloss_img, dtype=np.float32)
    orig_norm = np.asarray(normal_img, dtype=np.uint8)
    orig_occ = np.asarray(occ_img, dtype=np.float32)

    # 3D-adjacent seam vertex sets on Left arm (L and R share identical UVs)
    left = pos[:, 0] > 0.0
    v_sleeve = left & (uv0[:, 0] < 0.675) & (uv0[:, 1] > 0.485)
    v_glove = left & (uv0[:, 0] < 0.570) & (uv0[:, 1] < 0.485)
    v_skin = left & (~v_sleeve) & (~v_glove)

    p_sl, p_gl, p_sk = pos[v_sleeve], pos[v_glove], pos[v_skin]
    d_sl_gl = np.linalg.norm(p_sl[:, None, :] - p_gl[None, :, :], axis=2)
    sl_wrist_uvs = uv0[v_sleeve][d_sl_gl.min(axis=1) < 1.5]
    gl_wrist_uvs = uv0[v_glove][d_sl_gl.min(axis=0) < 1.5]

    d_gl_sk = np.linalg.norm(p_gl[:, None, :] - p_sk[None, :, :], axis=2)
    gl_collar_uvs = uv0[v_glove][d_gl_sk.min(axis=1) < 0.8]
    sk_collar_uvs = uv0[v_skin][d_gl_sk.min(axis=0) < 0.8]

    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u_grid = xx / max(1.0, float(size - 1))
    v_grid = yy / max(1.0, float(size - 1))

    d_sl_wrist = _uv_distance_field(u_grid, v_grid, sl_wrist_uvs)
    d_gl_wrist = _uv_distance_field(u_grid, v_grid, gl_wrist_uvs)
    d_gl_collar = _uv_distance_field(u_grid, v_grid, gl_collar_uvs)
    d_sk_collar = _uv_distance_field(u_grid, v_grid, sk_collar_uvs)

    diff_out = orig_diff.copy()
    mr_out = np.zeros((size, size, 3), dtype=np.uint8)
    mr_out[..., 0] = 255
    norm_out = orig_norm.copy()
    occ_out = np.clip((orig_occ / 255.0 - 0.72) / 0.28, 0.25, 1.0)

    # --- F1: Character-Synced Sleeve / Forearm + Wrist Cuff ---
    diff_out, mr_out, norm_out, occ_out = _paint_arms_sleeve(
        variant=variant,
        size=size,
        u_grid=u_grid,
        xx=xx,
        yy=yy,
        orig_diff=orig_diff,
        orig_occ=orig_occ,
        m_sleeve=m_sleeve,
        diff_out=diff_out,
        mr_out=mr_out,
        norm_out=norm_out,
        occ_out=occ_out,
    )

    # --- F2: High-Res Anti-Aliased Tactical Leather, Smooth Kevlar Carbon Knuckles & Clean Wrist Seam ---
    sg_lum = orig_sg[..., :3].mean(axis=2)
    knuck_w = np.clip((sg_lum - 78.0) / 30.0, 0.0, 1.0)
    leather_w = np.clip((sg_lum - 36.0) / 26.0, 0.0, 1.0) * (1.0 - knuck_w)
    fabric_w = np.clip(1.0 - knuck_w - leather_w, 0.0, 1.0)

    # Continuous UV-space anti-aliased Kevlar twill weave (eliminates blocky pixel squares close to vmCam)
    diag_a = np.sin((u_grid + v_grid) * (2.0 * np.pi * 175.0))
    diag_b = np.sin((u_grid - v_grid) * (2.0 * np.pi * 175.0))
    carbon_weave = (0.5 + 0.5 * diag_a * diag_b).astype(np.float32)
    cordura_weave = (0.5 + 0.5 * np.sin(u_grid * (2.0 * np.pi * 220.0)) * np.sin(v_grid * (2.0 * np.pi * 220.0))).astype(np.float32)

    # Fine tactile leather micro-grain (subtle pore noise, zero harsh blotches)
    rng_gl = np.random.default_rng(819)
    leather_grain = rng_gl.normal(0.0, 0.022, (size, size)).astype(np.float32)
    glove_crest = np.clip((orig_occ - 224.0) / 30.0, 0.0, 1.0)

    knuck_rgb = np.array([32.0, 36.0, 42.0], dtype=np.float32)[None, None, :] * (0.90 + 0.14 * carbon_weave)[..., None]
    leather_base = np.array([36.0, 40.0, 46.0], dtype=np.float32)
    leather_worn = np.array([54.0, 59.0, 67.0], dtype=np.float32)
    leather_rgb = (
        leather_base[None, None, :] * (1.0 - 0.52 * glove_crest[..., None])
        + leather_worn[None, None, :] * (0.52 * glove_crest[..., None])
    ) * np.clip(1.0 + leather_grain, 0.92, 1.08)[..., None]
    fabric_rgb = (
        np.array([27.0, 30.0, 35.0], dtype=np.float32)[None, None, :]
        * (0.90 + 0.14 * glove_crest)[..., None]
        * (0.95 + 0.08 * cordura_weave)[..., None]
    )

    glove_rgb = (
        knuck_rgb * knuck_w[..., None]
        + leather_rgb * leather_w[..., None]
        + fabric_rgb * fabric_w[..., None]
    )

    # Clean, thin anti-aliased wrist cuff seam stitching ONLY (no noisy specular-gradient blotches!)
    wrist_seam_band = np.exp(-(((d_gl_wrist - 0.011) / 0.0022) ** 2))
    stitch_wave = np.clip(0.5 + 0.5 * np.sin((u_grid + v_grid) * (2.0 * np.pi * 92.0)), 0.0, 1.0) ** 2.0
    glove_stitch_w = np.where(m_glove, wrist_seam_band * stitch_wave * 0.72, 0.0).astype(np.float32)
    stitch_col = np.array([68.0, 73.0, 80.0], dtype=np.float32)
    glove_rgb = glove_rgb * (1.0 - glove_stitch_w[..., None]) + stitch_col[None, None, :] * glove_stitch_w[..., None]

    glove_rough = (
        (0.42 - 0.04 * carbon_weave) * knuck_w
        + np.clip(0.62 - 0.08 * glove_crest + leather_grain * 1.4, 0.48, 0.78) * leather_w
        + (0.84 - 0.04 * glove_crest) * fabric_w
    )
    glove_rough = glove_rough * (1.0 - glove_stitch_w) + 0.86 * glove_stitch_w
    glove_metal = (0.06 * knuck_w) * (1.0 - glove_stitch_w)

    diff_out[m_glove] = glove_rgb[m_glove]
    mr_out[m_glove, 1] = np.clip(glove_rough[m_glove] * 255.0, 92, 228).astype(np.uint8)
    mr_out[m_glove, 2] = np.clip(glove_metal[m_glove] * 255.0, 0, 28).astype(np.uint8)
    glove_h = 0.09 * carbon_weave * knuck_w + 0.045 * cordura_weave * fabric_w + 0.14 * leather_grain * leather_w
    norm_out = _height_delta_to_normal_rgb(norm_out, glove_h, m_glove, strength=1.15)

    # --- F3: Character-Matched Exposed Skin + Contact AO ---
    diff_out, mr_out = _paint_arms_skin(
        variant=variant,
        size=size,
        orig_diff=orig_diff,
        d_sk_collar=d_sk_collar,
        m_skin=m_skin,
        diff_out=diff_out,
        mr_out=mr_out,
    )

    # Paint contact AO along wrist-cuff seam, 5 finger collars & palmar contact
    wrist_sl_ao = 1.0 - 0.54 * np.exp(-((d_sl_wrist / 0.022) ** 2))
    wrist_gl_ao = 1.0 - 0.58 * np.exp(-((d_gl_wrist / 0.026) ** 2))
    collar_gl_ao = 1.0 - 0.72 * np.exp(-((d_gl_collar / 0.020) ** 2))
    collar_sk_ao = 1.0 - 0.90 * np.exp(-((d_sk_collar / 0.036) ** 2))
    palmar_ao = 1.0 - 0.82 * np.clip((palmar_w - 0.10) / 0.70, 0.0, 1.0)

    occ_out[m_sleeve] *= wrist_sl_ao[m_sleeve]
    occ_out[m_glove] *= np.minimum(wrist_gl_ao[m_glove], collar_gl_ao[m_glove])
    occ_out[m_skin] *= np.minimum(collar_sk_ao[m_skin], palmar_ao[m_skin])
    occ_u8 = np.clip(occ_out * 255.0, 38, 255).astype(np.uint8)

    # Dilate all 4 maps 3px into empty UV gutter so mipmaps never bleed across islands
    valid_uv = m_sleeve | m_glove | m_skin
    diff_final = _dilate_gutter(np.clip(diff_out, 0, 255).astype(np.uint8), valid_uv, pixels=3)
    mr_final = _dilate_gutter(mr_out, valid_uv, pixels=3)
    norm_final = _dilate_gutter(norm_out, valid_uv, pixels=3)
    occ_final = _dilate_gutter(occ_u8, valid_uv, pixels=3)

    return (
        _encode_png(Image.fromarray(diff_final, mode="RGB")),
        _encode_png(Image.fromarray(mr_final, mode="RGB")),
        _encode_png(Image.fromarray(norm_final, mode="RGB")),
        _encode_png(Image.fromarray(occ_final, mode="L")),
    )


def _convert_spec_gloss_to_mr_png(
    spec_gloss_img: Image.Image,
    gloss_factor: float,
    specular_factor: Sequence[float],
) -> bytes:
    arr = np.asarray(spec_gloss_img, dtype=np.float32)
    spec_scale = np.asarray(specular_factor, dtype=np.float32)
    if spec_scale.shape != (3,):
        spec_scale = np.ones(3, dtype=np.float32)

    spec_rgb = arr[..., :3] * spec_scale
    alpha = arr[..., 3]
    spec_lin = np.power(np.clip(spec_rgb.mean(axis=2) / 255.0, 0.0, 1.0), 2.2)

    r_chan = np.full(alpha.shape, 255, dtype=np.uint8)
    g_chan = np.clip(255.0 - np.round(alpha * gloss_factor), 45, 238).astype(np.uint8)
    b_chan = np.clip(np.round(((spec_lin - 0.08) / 0.28) * 255.0), 0, 220).astype(np.uint8)

    mr_rgb = np.stack((r_chan, g_chan, b_chan), axis=-1)
    return _encode_png(Image.fromarray(mr_rgb, mode="RGB"))


def _resolve_material_textures(gltf: dict[str, Any], material: dict[str, Any]) -> tuple[int, int, int, int]:
    textures = gltf.get("textures")
    if not isinstance(textures, list):
        raise ValueError("glTF must contain textures")

    pbr_spec = material.get("extensions", {}).get(_SPEC_GLOSS_EXT)
    if not isinstance(pbr_spec, dict):
        raise ValueError(f"Material missing {_SPEC_GLOSS_EXT} extension")

    try:
        diffuse_tex_idx = int(pbr_spec["diffuseTexture"]["index"])
        spec_tex_idx = int(pbr_spec["specularGlossinessTexture"]["index"])
        normal_tex_idx = int(material["normalTexture"]["index"])
        occ_tex_idx = int(material["occlusionTexture"]["index"])
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError("Source material missing required PBR/normal/occlusion textures") from exc

    for tex_idx in (diffuse_tex_idx, spec_tex_idx, normal_tex_idx, occ_tex_idx):
        if tex_idx < 0 or tex_idx >= len(textures) or not isinstance(textures[tex_idx].get("source"), int):
            raise ValueError(f"Invalid texture[{tex_idx}] source reference")

    return diffuse_tex_idx, spec_tex_idx, normal_tex_idx, occ_tex_idx


def _rebuild_bin_and_views(
    gltf: dict[str, Any],
    orig_bin: bytes,
    converted_png_by_bv: dict[int, bytes],
) -> bytes:
    new_bin = bytearray()
    for bv_idx, bv in enumerate(gltf["bufferViews"]):
        pad = (-len(new_bin)) % 4
        if pad:
            new_bin.extend(b"\x00" * pad)

        new_offset = len(new_bin)
        if bv_idx in converted_png_by_bv:
            payload = converted_png_by_bv[bv_idx]
        else:
            orig_off = int(bv.get("byteOffset", 0))
            orig_len = int(bv["byteLength"])
            if orig_off < 0 or orig_off + orig_len > len(orig_bin):
                raise ValueError(f"bufferView[{bv_idx}] slice exceeds BIN chunk")
            payload = orig_bin[orig_off : orig_off + orig_len]

        new_bin.extend(payload)
        bv["buffer"] = 0
        bv["byteOffset"] = new_offset
        bv["byteLength"] = len(payload)

    trailing_pad = (-len(new_bin)) % 4
    if trailing_pad:
        new_bin.extend(b"\x00" * trailing_pad)

    gltf["buffers"] = [{"byteLength": len(new_bin)}]
    return bytes(new_bin)


def _upgrade_material_and_extensions(
    gltf: dict[str, Any],
    material: dict[str, Any],
    diffuse_tex_idx: int,
    mr_tex_idx: int,
    normal_tex_idx: int,
    occ_tex_idx: int,
) -> None:
    for ext_key in ("extensionsUsed", "extensionsRequired"):
        ext_list = gltf.get(ext_key)
        if isinstance(ext_list, list):
            filtered = [name for name in ext_list if name != _SPEC_GLOSS_EXT]
            if filtered:
                gltf[ext_key] = filtered
            else:
                del gltf[ext_key]

    mat_exts = material.get("extensions")
    if isinstance(mat_exts, dict):
        mat_exts.pop(_SPEC_GLOSS_EXT, None)
        if not mat_exts:
            del material["extensions"]

    material["pbrMetallicRoughness"] = {
        "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
        "baseColorTexture": {"index": diffuse_tex_idx},
        "metallicFactor": 1.0,
        "roughnessFactor": 1.0,
        "metallicRoughnessTexture": {"index": mr_tex_idx},
    }

    orig_normal = material.get("normalTexture", {})
    material["normalTexture"] = {"index": normal_tex_idx}
    if "scale" in orig_normal:
        material["normalTexture"]["scale"] = orig_normal["scale"]

    material["occlusionTexture"] = {
        "index": occ_tex_idx,
        "strength": 0.90,
    }

    material["extras"] = {
        "pbrPhysical": {
            "clearcoat": 0.0,
            "clearcoatRoughness": 0.45,
        }
    }


def _wrap_arms_root(gltf: dict[str, Any]) -> None:
    scenes = gltf.get("scenes")
    nodes = gltf.get("nodes")
    if not isinstance(scenes, list) or not scenes or not isinstance(nodes, list):
        raise ValueError("glTF must contain non-empty scenes and nodes")

    scene_idx = int(gltf.get("scene", 0))
    if scene_idx < 0 or scene_idx >= len(scenes):
        raise ValueError("Invalid default scene index")

    orig_roots = list(scenes[scene_idx].get("nodes", []))
    if not orig_roots:
        raise ValueError("Source scene has no root nodes")

    arms_root_idx = len(nodes)
    nodes.append(
        {
            "name": "arms_root",
            "scale": [0.01, 0.01, 0.01],
            "rotation": [0.0, 1.0, 0.0, 0.0],
            "children": orig_roots,
            "extras": dict(FPS_ARMS_METADATA),
        }
    )
    scenes[scene_idx]["nodes"] = [arms_root_idx]


def _pack_glb(gltf: dict[str, Any], bin_bytes: bytes) -> bytes:
    json_raw = json.dumps(gltf, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    json_pad = (-len(json_raw)) % 4
    json_bytes = json_raw + (b" " * json_pad)

    bin_pad = (-len(bin_bytes)) % 4
    padded_bin = bin_bytes + (b"\x00" * bin_pad)

    total_length = 12 + 8 + len(json_bytes) + 8 + len(padded_bin)
    header = struct.pack("<III", _GLB_MAGIC, 2, total_length)
    json_hdr = struct.pack("<II", len(json_bytes), _CHUNK_JSON)
    bin_hdr = struct.pack("<II", len(padded_bin), _CHUNK_BIN)
    return header + json_hdr + json_bytes + bin_hdr + padded_bin


def _resolve_default_source_glb() -> Path:
    if _ROOT_SOURCE_GLB.is_file():
        return _ROOT_SOURCE_GLB
    return _ASSET_SOURCE_GLB


def _load_and_stylize_fps_arms(
    texture_size: int = 512,
    source_path: Path | None = None,
    variant: str = "swat",
) -> dict[str, Any]:
    """Load source fps_arms GLB, extract & stylize textures for a character variant without duplicating GLB setup."""
    _validate_texture_size(texture_size)
    _validate_arms_variant(variant)
    glb_path = _resolve_default_source_glb() if source_path is None else Path(source_path)
    if not glb_path.is_file():
        raise FileNotFoundError(f"Source fps_arms GLB not found: {glb_path}")

    gltf, orig_bin = _parse_glb(glb_path.read_bytes())

    materials = gltf.get("materials")
    if not isinstance(materials, list) or not materials:
        raise ValueError("Source GLB must contain at least one material")
    material = materials[0]

    diffuse_tex_idx, spec_tex_idx, normal_tex_idx, occ_tex_idx = _resolve_material_textures(gltf, material)
    textures = gltf["textures"]
    diffuse_img_idx = int(textures[diffuse_tex_idx]["source"])
    spec_img_idx = int(textures[spec_tex_idx]["source"])
    normal_img_idx = int(textures[normal_tex_idx]["source"])
    occ_img_idx = int(textures[occ_tex_idx]["source"])

    pbr_spec = material["extensions"][_SPEC_GLOSS_EXT]
    gloss_factor = float(pbr_spec.get("glossinessFactor", 1.0))
    specular_factor = pbr_spec.get("specularFactor", [1.0, 1.0, 1.0])

    diffuse_img = _resize_image(_extract_image_bytes(gltf, orig_bin, diffuse_img_idx), texture_size, "RGB")
    spec_gloss_img = _resize_image(_extract_image_bytes(gltf, orig_bin, spec_img_idx), texture_size, "RGBA")
    normal_img = _resize_image(_extract_image_bytes(gltf, orig_bin, normal_img_idx), texture_size, "RGB")
    occ_img = _resize_image(_extract_image_bytes(gltf, orig_bin, occ_img_idx), texture_size, "L")

    if gltf.get("meshes") and gltf.get("skins"):
        diffuse_png, mr_png, normal_png, occ_png = _stylize_fps_arms_textures(
            gltf,
            orig_bin,
            diffuse_img,
            spec_gloss_img,
            normal_img,
            occ_img,
            variant=variant,
        )
    else:
        diffuse_png = _encode_png(diffuse_img)
        mr_png = _convert_spec_gloss_to_mr_png(spec_gloss_img, gloss_factor, specular_factor)
        normal_png = _encode_png(normal_img)
        occ_png = _encode_png(occ_img)

    return {
        "gltf": gltf,
        "orig_bin": orig_bin,
        "material": material,
        "tex_indices": (diffuse_tex_idx, spec_tex_idx, normal_tex_idx, occ_tex_idx),
        "img_indices": (diffuse_img_idx, spec_img_idx, normal_img_idx, occ_img_idx),
        "textures": {
            "albedo": diffuse_png,
            "mr": mr_png,
            "normal": normal_png,
            "occ": occ_png,
        },
    }


def build_fps_arms_variant_textures(
    variant: str = "female",
    texture_size: int = 512,
    source_path: Path | None = None,
) -> dict[str, bytes]:
    """Generate PNG texture bytes {'albedo','mr','normal','occ'} for character-synced FPP arms."""
    return _load_and_stylize_fps_arms(texture_size=texture_size, source_path=source_path, variant=variant)["textures"]


def build_fps_arms_glb(
    texture_size: int = 512,
    source_path: Path | None = None,
    variant: str = "swat",
) -> bytes:
    """Load root or tracked asset fps_arms.glb, convert Specular-Glossiness textures to standard PBR, and normalize root scale/facing."""
    ctx = _load_and_stylize_fps_arms(texture_size=texture_size, source_path=source_path, variant=variant)
    gltf = ctx["gltf"]
    orig_bin = ctx["orig_bin"]
    material = ctx["material"]
    diffuse_tex_idx, spec_tex_idx, normal_tex_idx, occ_tex_idx = ctx["tex_indices"]
    diffuse_img_idx, spec_img_idx, normal_img_idx, occ_img_idx = ctx["img_indices"]
    packs = ctx["textures"]

    images = gltf["images"]
    converted_png_by_bv = {
        int(images[diffuse_img_idx]["bufferView"]): packs["albedo"],
        int(images[spec_img_idx]["bufferView"]): packs["mr"],
        int(images[normal_img_idx]["bufferView"]): packs["normal"],
        int(images[occ_img_idx]["bufferView"]): packs["occ"],
    }
    for img_idx in (diffuse_img_idx, spec_img_idx, normal_img_idx, occ_img_idx):
        images[img_idx]["mimeType"] = "image/png"

    spec_bv = gltf["bufferViews"][int(images[spec_img_idx]["bufferView"])]
    spec_bv["name"] = "material_metallicRoughness.png"

    new_bin = _rebuild_bin_and_views(gltf, orig_bin, converted_png_by_bv)
    _upgrade_material_and_extensions(
        gltf,
        material,
        diffuse_tex_idx=diffuse_tex_idx,
        mr_tex_idx=spec_tex_idx,
        normal_tex_idx=normal_tex_idx,
        occ_tex_idx=occ_tex_idx,
    )
    _wrap_arms_root(gltf)
    return _pack_glb(gltf, new_bin)
