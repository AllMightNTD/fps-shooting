"""M9 Bayonet 3P world GLB & Valorant-pose retargeted socket/clip FPP viewmodel GLB builder."""

from __future__ import annotations

import copy
import io
import math
from pathlib import Path
from typing import Sequence
import numpy as np
from PIL import Image

from model.core.glb_exporter import pack_glb, parse_glb

ASSETS_DIR = Path(__file__).resolve().parents[1] / "assets"
DIST_DIR = Path(__file__).resolve().parents[1] / "dist"
REPO_ROOT = Path(__file__).resolve().parents[2]


def _resolve_source_asset(filename: str) -> Path:
    in_assets = ASSETS_DIR / filename
    return in_assets if in_assets.is_file() else REPO_ROOT / filename


KNIFE_METADATA = {
    "id": "knife",
    "name": "M9 Bayonet",
    "clip_count": 7,
    "world_scale": 0.0115,
    "vm_scale": 0.01,
}

# Exact clip names consumed by runtime knife_viewmodel.js & inspect controller
KNIFE_CLIP_NAMES: tuple[str, ...] = ("idle", "slash1", "slash2", "stab1", "stab2", "draw", "inspect")

# Frame intervals (seconds) inside knife_animated.glb ('anims': 0.00..4.833333s @ 30fps)
_SRC_CLIP_RANGES: dict[str, tuple[float, float]] = {
    "idle": (0.00, 1.30),
    "slash1": (1.30, 2.00),
    "slash2": (2.00, 2.70),
    "stab1": (2.70, 3.40),
    "stab2": (3.40, 4.10),
    "draw": (4.10, 4.833333),
}

# Valorant-calibrated target clip playback durations (seconds) for crisp combat responsiveness
_OUT_CLIP_DURATIONS: dict[str, float] = {
    "idle": 1.60,
    "slash1": 0.46,
    "slash2": 0.46,
    "stab1": 0.76,
    "stab2": 0.76,
    "draw": 0.42,
    "inspect": 1.85,
}

# Verified shoulders & reach cap from public/js/arm_rig.js (metric vmCam coordinates)
_L_SHOULDER = np.array([-0.21, -0.26, -0.10], dtype=np.float64)
_R_SHOULDER = np.array([0.22, -0.26, -0.04], dtype=np.float64)
_MAX_REACH_M = 0.472

# Valorant idle palm socket centers in vmCam metric space (framed cleanly in lower foreground)
_VALO_IDLE_L_POS = np.array([-0.165, -0.120, -0.320], dtype=np.float64)
_VALO_IDLE_R_POS = np.array([0.165, -0.115, -0.335], dtype=np.float64)

_CTYPE_INFO = {
    5120: (np.int8, 1),
    5121: (np.uint8, 1),
    5122: (np.int16, 2),
    5123: (np.uint16, 2),
    5125: (np.uint32, 4),
    5126: (np.float32, 4),
}
_TYPE_COMPS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def _read_accessor(gltf: dict, bin_bytes: bytes, acc_idx: int) -> np.ndarray:
    acc = gltf["accessors"][acc_idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    dtype, elem_bytes = _CTYPE_INFO[acc["componentType"]]
    comps = _TYPE_COMPS[acc["type"]]
    count = acc["count"]
    row_bytes = comps * elem_bytes
    stride = bv.get("byteStride") or row_bytes
    start = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    if stride == row_bytes:
        arr = np.frombuffer(bin_bytes, dtype=dtype, count=count * comps, offset=start).copy()
        return arr if comps == 1 else arr.reshape(count, comps)
    raw = np.empty((count, comps), dtype=dtype)
    for i in range(count):
        raw[i] = np.frombuffer(bin_bytes, dtype=dtype, count=comps, offset=start + i * stride)
    return raw.reshape(-1) if comps == 1 else raw


def _extract_image_bytes(gltf: dict, bin_bytes: bytes, img_idx: int) -> tuple[bytes, str]:
    img = gltf["images"][img_idx]
    bv = gltf["bufferViews"][img["bufferView"]]
    start = bv.get("byteOffset", 0)
    return bin_bytes[start : start + bv["byteLength"]], img.get("mimeType", "image/png")


def _downscale_png(raw: bytes, max_size: int) -> bytes:
    if max_size <= 0:
        return raw
    resample = getattr(Image, "Resampling", Image).LANCZOS
    with Image.open(io.BytesIO(raw)) as im:
        if max(im.size) <= max_size:
            return raw
        scale = max_size / float(max(im.size))
        w = max(1, int(round(im.width * scale)))
        h = max(1, int(round(im.height * scale)))
        buf = io.BytesIO()
        im.resize((w, h), resample=resample).save(buf, format="PNG", optimize=True)
        return buf.getvalue()


class _GlbBinBuilder:
    def __init__(self) -> None:
        self.buf = bytearray()
        self.buffer_views: list[dict] = []
        self.accessors: list[dict] = []

    def _align4(self) -> None:
        rem = len(self.buf) & 3
        if rem:
            self.buf.extend(b"\x00" * (4 - rem))

    def append_bytes(self, data: bytes, target: int | None = None) -> int:
        self._align4()
        bv_idx = len(self.buffer_views)
        bv = {"buffer": 0, "byteOffset": len(self.buf), "byteLength": len(data)}
        if target is not None:
            bv["target"] = target
        self.buffer_views.append(bv)
        self.buf.extend(data)
        return bv_idx

    def append_array(
        self,
        arr: np.ndarray,
        component_type: int,
        acc_type: str,
        target: int | None = None,
        include_minmax: bool = False,
    ) -> int:
        dtype, _ = _CTYPE_INFO[component_type]
        contiguous = np.ascontiguousarray(arr, dtype=dtype)
        bv_idx = self.append_bytes(contiguous.tobytes(), target=target)
        acc: dict = {
            "bufferView": bv_idx,
            "componentType": component_type,
            "count": int(contiguous.shape[0]),
            "type": acc_type,
        }
        if include_minmax and contiguous.size > 0:
            flat = contiguous.reshape(-1, _TYPE_COMPS[acc_type])
            acc["min"] = [float(x) for x in flat.min(axis=0)]
            acc["max"] = [float(x) for x in flat.max(axis=0)]
        acc_idx = len(self.accessors)
        self.accessors.append(acc)
        return acc_idx


def _quat_to_mat3(q: np.ndarray) -> np.ndarray:
    x, y, z, w = [float(v) for v in q]
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ],
        dtype=np.float64,
    )


def _mat3_to_quat(R: np.ndarray) -> np.ndarray:
    m00, m01, m02 = R[0]
    m10, m11, m12 = R[1]
    m20, m21, m22 = R[2]
    tr = m00 + m11 + m22
    if tr > 0.0:
        s = math.sqrt(tr + 1.0) * 2.0
        q = np.array([(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s], dtype=np.float64)
    elif m00 > m11 and m00 > m22:
        s = math.sqrt(1.0 + m00 - m11 - m22) * 2.0
        q = np.array([0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s], dtype=np.float64)
    elif m11 > m22:
        s = math.sqrt(1.0 + m11 - m00 - m22) * 2.0
        q = np.array([(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s], dtype=np.float64)
    else:
        s = math.sqrt(1.0 + m22 - m00 - m11) * 2.0
        q = np.array([(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s], dtype=np.float64)
    q /= max(1e-9, np.linalg.norm(q))
    return q.astype(np.float32)


def _slerp_quat(q0: np.ndarray, q1: np.ndarray, u: float) -> np.ndarray:
    a = np.asarray(q0, dtype=np.float64)
    b = np.asarray(q1, dtype=np.float64)
    dot = float(np.dot(a, b))
    if dot < 0.0:
        b = -b
        dot = -dot
    if dot > 0.9995:
        out = a + u * (b - a)
        return (out / max(1e-9, np.linalg.norm(out))).astype(np.float32)
    theta = math.acos(min(1.0, max(-1.0, dot)))
    s0 = math.sin((1.0 - u) * theta) / math.sin(theta)
    s1 = math.sin(u * theta) / math.sin(theta)
    out = s0 * a + s1 * b
    return (out / max(1e-9, np.linalg.norm(out))).astype(np.float32)


def _sample_track(times: np.ndarray, vals: np.ndarray, t: float, is_quat: bool) -> np.ndarray:
    if t <= times[0]:
        return vals[0].copy()
    if t >= times[-1]:
        return vals[-1].copy()
    hi = int(np.searchsorted(times, t, side="right"))
    lo = max(0, hi - 1)
    hi = min(len(times) - 1, lo + 1)
    dt = float(times[hi] - times[lo])
    u = 0.0 if dt <= 1e-8 else (t - float(times[lo])) / dt
    if is_quat:
        return _slerp_quat(vals[lo], vals[hi], u)
    return ((1.0 - u) * vals[lo] + u * vals[hi]).astype(np.float64)


def _clamp_reach(pos: np.ndarray, shoulder: np.ndarray, max_reach: float = _MAX_REACH_M) -> np.ndarray:
    delta = pos - shoulder
    dist = float(np.linalg.norm(delta))
    if dist > max_reach and dist > 1e-6:
        return shoulder + delta * (max_reach / dist)
    return pos


def _build_socket_basis(distal: Sequence[float], palm_normal: Sequence[float], is_right: bool) -> np.ndarray:
    # Matches buildSocketPose in public/js/arm_rig.js verbatim
    z_ax = -np.asarray(distal, dtype=np.float64)
    z_ax /= np.linalg.norm(z_ax)
    sign = -1.0 if is_right else 1.0
    x_ax = np.asarray(palm_normal, dtype=np.float64) * sign
    x_ax -= np.dot(x_ax, z_ax) * z_ax
    x_ax /= np.linalg.norm(x_ax)
    y_ax = np.cross(z_ax, x_ax)
    y_ax /= np.linalg.norm(y_ax)
    return np.column_stack([x_ax, y_ax, z_ax])


def _rot_axis_angle(axis: np.ndarray, rad: float) -> np.ndarray:
    ax = np.asarray(axis, dtype=np.float64)
    ax /= np.linalg.norm(ax)
    c, s = math.cos(rad), math.sin(rad)
    ux, uy, uz = ax
    K = np.array([[0, -uz, uy], [uz, 0, -ux], [-uy, ux, 0]], dtype=np.float64)
    return c * np.eye(3) + s * K + (1.0 - c) * np.outer(ax, ax)


# Target Valorant socket bases in vmCam space (natural forearm pronation):
# Left guard hand angles inward-up; Right knife hand holds M9 angled up-left-forward in lower-right foreground.
_M_VAL_L_BASE = _build_socket_basis([0.52, 0.22, -0.82], [0.76, -0.35, 0.54], is_right=False)
_M_VAL_R_BASE = _build_socket_basis([-0.55, 0.14, -0.82], [-0.82, -0.34, 0.22], is_right=True)
_R_BLADE_FOREHAND = _rot_axis_angle(np.array([1.0, 0.0, 0.0]), math.radians(-28.0)) @ _rot_axis_angle(
    np.array([0.0, 0.0, 1.0]), math.radians(-12.0)
)
_P_BLADE_FOREHAND = np.array([-0.012, 0.002, -0.014], dtype=np.float64)


def _eval_source_fk_sampler(anim_gltf: dict, anim_bin: bytes) -> tuple[dict[int, dict[str, tuple[np.ndarray, np.ndarray]]], dict[int, int]]:
    anim = anim_gltf["animations"][0]
    tracks: dict[int, dict[str, tuple[np.ndarray, np.ndarray]]] = {}
    for ch in anim["channels"]:
        smp = anim["samplers"][ch["sampler"]]
        t_arr = _read_accessor(anim_gltf, anim_bin, smp["input"]).astype(np.float64)
        v_arr = _read_accessor(anim_gltf, anim_bin, smp["output"]).astype(np.float64)
        tracks.setdefault(ch["target"]["node"], {})[ch["target"]["path"]] = (t_arr, v_arr)
    parents: dict[int, int] = {}
    for idx, node in enumerate(anim_gltf["nodes"]):
        for child in node.get("children", []):
            parents[child] = idx
    return tracks, parents


def _eval_node_vm_mat(
    anim_gltf: dict,
    tracks: dict[int, dict[str, tuple[np.ndarray, np.ndarray]]],
    parents: dict[int, int],
    node_idx: int,
    t: float,
) -> np.ndarray:
    chain: list[int] = []
    cur: int | None = node_idx
    while cur is not None:
        chain.append(cur)
        cur = parents.get(cur)
    M = np.eye(4, dtype=np.float64)
    for idx in reversed(chain):
        node = anim_gltf["nodes"][idx]
        tr = tracks.get(idx, {})
        T = np.eye(4, dtype=np.float64)
        if "rotation" in tr:
            q = _sample_track(tr["rotation"][0], tr["rotation"][1], t, True)
            T[:3, :3] = _quat_to_mat3(q)
        elif "rotation" in node:
            T[:3, :3] = _quat_to_mat3(node["rotation"])
        if "translation" in tr:
            T[:3, 3] = _sample_track(tr["translation"][0], tr["translation"][1], t, False)
        elif "translation" in node:
            T[:3, 3] = node["translation"]
        if "scale" in node:
            T[:3, :3] *= np.asarray(node["scale"], dtype=np.float64)
        M = M @ T
    # Apply scale=0.01 & rotY=pi matching fps_arms vmCam coordinate basis (flip R to proper +det)
    return np.diag([-0.01, 0.01, -0.01, 1.0]) @ M @ np.diag([-1.0, 1.0, -1.0, 1.0])


def _build_knife_clips(
    anim_gltf: dict,
    anim_bin: bytes,
    builder: _GlbBinBuilder,
    node_map: dict[str, int],
) -> list[dict]:
    tracks, parents = _eval_source_fk_sampler(anim_gltf, anim_bin)
    name_to_idx = {n.get("name", ""): i for i, n in enumerate(anim_gltf["nodes"])}
    l_wrist_idx = name_to_idx["L_wrist_04"]
    r_wrist_idx = name_to_idx["R_wrist_027"]

    M_l0 = _eval_node_vm_mat(anim_gltf, tracks, parents, l_wrist_idx, 0.0)
    M_r0 = _eval_node_vm_mat(anim_gltf, tracks, parents, r_wrist_idx, 0.0)
    R_l0_inv = M_l0[:3, :3].T
    R_r0_inv = M_r0[:3, :3].T

    def _ensure_continuous_quats(q_list: np.ndarray) -> np.ndarray:
        out = q_list.copy()
        for k in range(1, len(out)):
            if float(np.dot(out[k - 1], out[k])) < 0.0:
                out[k:] = -out[k:]
        return out

    def _encode_clip(name: str, t_rel: np.ndarray, l_pos: np.ndarray, l_q: np.ndarray, r_pos: np.ndarray, r_q: np.ndarray, b_pos: np.ndarray, b_q: np.ndarray) -> dict:
        t_acc = builder.append_array(t_rel.astype(np.float32), 5126, "SCALAR", include_minmax=True)
        channels = []
        samplers = []
        for nd_key, pos_arr, q_arr in (
            ("knife_left_socket", l_pos, _ensure_continuous_quats(l_q)),
            ("knife_right_socket", r_pos, _ensure_continuous_quats(r_q)),
            ("knife_blade_mount", b_pos, _ensure_continuous_quats(b_q)),
        ):
            p_acc = builder.append_array(pos_arr.astype(np.float32), 5126, "VEC3")
            q_acc = builder.append_array(q_arr.astype(np.float32), 5126, "VEC4")
            s_p = len(samplers)
            samplers.append({"input": t_acc, "interpolation": "LINEAR", "output": p_acc})
            s_q = len(samplers)
            samplers.append({"input": t_acc, "interpolation": "LINEAR", "output": q_acc})
            channels.append({"sampler": s_p, "target": {"node": node_map[nd_key], "path": "translation"}})
            channels.append({"sampler": s_q, "target": {"node": node_map[nd_key], "path": "rotation"}})
        return {"name": name, "channels": channels, "samplers": samplers}

    clips: list[dict] = []
    for clip_name, (src_t0, src_t1) in _SRC_CLIP_RANGES.items():
        dur = _OUT_CLIP_DURATIONS[clip_name]
        n_steps = 28 if clip_name in ("stab1", "stab2", "idle") else 22
        u_grid = np.linspace(0.0, 1.0, n_steps, dtype=np.float64)
        t_rel = u_grid * dur
        src_times = src_t0 + u_grid * (src_t1 - src_t0)

        l_pos_arr = np.zeros((n_steps, 3), dtype=np.float64)
        r_pos_arr = np.zeros((n_steps, 3), dtype=np.float64)
        b_pos_arr = np.zeros((n_steps, 3), dtype=np.float64)
        l_q_arr = np.zeros((n_steps, 4), dtype=np.float32)
        r_q_arr = np.zeros((n_steps, 4), dtype=np.float32)
        b_q_arr = np.zeros((n_steps, 4), dtype=np.float32)

        is_stab = clip_name in ("stab1", "stab2")
        for i, st in enumerate(src_times):
            u = float(u_grid[i])
            M_l = _eval_node_vm_mat(anim_gltf, tracks, parents, l_wrist_idx, st)
            M_r = _eval_node_vm_mat(anim_gltf, tracks, parents, r_wrist_idx, st)

            dP_l = M_l[:3, 3] - M_l0[:3, 3]
            dP_r = M_r[:3, 3] - M_r0[:3, 3]
            dR_l = M_l[:3, :3] @ R_l0_inv
            dR_r = M_r[:3, :3] @ R_r0_inv

            if clip_name == "idle":
                sway = math.sin(u * math.pi * 2.0)
                lp = _VALO_IDLE_L_POS + np.array([0.004 * sway, 0.005 * math.cos(u * math.pi * 2.0), 0.003 * sway])
                rp = _VALO_IDLE_R_POS + np.array([-0.003 * sway, 0.006 * math.sin(u * math.pi * 2.0), 0.003 * sway])
                R_l = _rot_axis_angle(np.array([0, 0, 1]), 0.02 * sway) @ _M_VAL_L_BASE
                R_r = _rot_axis_angle(np.array([1, 0, 0]), 0.025 * sway) @ _M_VAL_R_BASE
            elif clip_name == "draw":
                ease = 1.0 - math.pow(1.0 - u, 3.0)
                drop = (1.0 - ease) * np.array([0.06, -0.15, 0.07])
                lp = _VALO_IDLE_L_POS + np.array([-0.04 * (1.0 - ease), -0.12 * (1.0 - ease), 0.05 * (1.0 - ease)])
                rp = _VALO_IDLE_R_POS + drop
                flip_angle = (1.0 - ease) * math.radians(-110.0)
                R_l = _rot_axis_angle(np.array([1, 0, 0]), -0.45 * (1.0 - ease)) @ _M_VAL_L_BASE
                R_r = _rot_axis_angle(np.array([1, 0, 0]), -0.55 * (1.0 - ease)) @ _M_VAL_R_BASE
                b_q_arr[i] = _mat3_to_quat(_R_BLADE_FOREHAND @ _rot_axis_angle(np.array([0, 1, 0]), flip_angle))
                b_pos_arr[i] = _P_BLADE_FOREHAND
            else:
                scale_delta = 0.72 if clip_name in ("slash1", "slash2") else 0.78
                lp = _VALO_IDLE_L_POS + np.array([dP_l[0] * 0.45, dP_l[1] * 0.55, dP_l[2] * 0.35])
                rp = _VALO_IDLE_R_POS + dP_r * scale_delta
                R_l = dR_l @ _M_VAL_L_BASE
                R_r = dR_r @ _M_VAL_R_BASE

            l_pos_arr[i] = _clamp_reach(lp, _L_SHOULDER)
            r_pos_arr[i] = _clamp_reach(rp, _R_SHOULDER)
            l_q_arr[i] = _mat3_to_quat(R_l)
            r_q_arr[i] = _mat3_to_quat(R_r)

            if clip_name != "draw":
                if is_stab:
                    flip_u = math.sin(max(0.0, min(1.0, (u - 0.04) / 0.92)) * math.pi)
                    flip_k = 1.0 if flip_u > 0.25 else flip_u / 0.25
                    flip_rad = math.pi * min(1.0, flip_k)
                    R_grip_rel = _rot_axis_angle(np.array([1.0, 0.0, 0.0]), flip_rad)
                    b_pos_arr[i] = _P_BLADE_FOREHAND
                    b_q_arr[i] = _mat3_to_quat(_R_BLADE_FOREHAND @ R_grip_rel)
                else:
                    b_pos_arr[i] = _P_BLADE_FOREHAND
                    b_q_arr[i] = _mat3_to_quat(_R_BLADE_FOREHAND)

        clips.append(_encode_clip(clip_name, t_rel, l_pos_arr, l_q_arr, r_pos_arr, r_q_arr, b_pos_arr, b_q_arr))

    # Clip 7: Valorant-style KeyF Inspect spin & steel glint showcase
    n_insp = 36
    u_insp = np.linspace(0.0, 1.0, n_insp, dtype=np.float64)
    t_insp = u_insp * _OUT_CLIP_DURATIONS["inspect"]
    l_pos_i = np.zeros((n_insp, 3), dtype=np.float64)
    r_pos_i = np.zeros((n_insp, 3), dtype=np.float64)
    b_pos_i = np.tile(_P_BLADE_FOREHAND, (n_insp, 1))
    l_q_i = np.zeros((n_insp, 4), dtype=np.float32)
    r_q_i = np.zeros((n_insp, 4), dtype=np.float32)
    b_q_i = np.zeros((n_insp, 4), dtype=np.float32)
    for i, u in enumerate(u_insp):
        env = math.sin(float(u) * math.pi)
        spin_k = max(0.0, min(1.0, (float(u) - 0.14) / 0.56))
        spin_angle = math.pi * 2.0 * (spin_k * spin_k * (3.0 - 2.0 * spin_k))
        l_pos_i[i] = _clamp_reach(_VALO_IDLE_L_POS + np.array([0.02 * env, -0.045 * env, 0.02 * env]), _L_SHOULDER)
        r_pos_i[i] = _clamp_reach(_VALO_IDLE_R_POS + np.array([-0.065 * env, 0.032 * env, 0.030 * env]), _R_SHOULDER)
        l_q_i[i] = _mat3_to_quat(_rot_axis_angle(np.array([1, 0, 0]), -0.18 * env) @ _M_VAL_L_BASE)
        R_inspect = _rot_axis_angle(np.array([0.2, 0.85, 0.45]), 0.65 * env) @ _M_VAL_R_BASE
        r_q_i[i] = _mat3_to_quat(R_inspect)
        b_q_i[i] = _mat3_to_quat(_R_BLADE_FOREHAND @ _rot_axis_angle(np.array([0.0, 1.0, 0.0]), spin_angle))
    clips.append(_encode_clip("inspect", t_insp, l_pos_i, l_q_i, r_pos_i, r_q_i, b_pos_i, b_q_i))
    return clips


def build_knife_world_glb(texture_size: int = 512, source_path: Path | None = None) -> bytes:
    """Build metric 3P world M9 Bayonet GLB pointing forward along -Z."""
    src_path = Path(source_path) if source_path is not None else _resolve_source_asset("m9_bayonet_knife.glb")
    src_gltf, src_bin = parse_glb(src_path.read_bytes())

    prim = src_gltf["meshes"][0]["primitives"][0]
    attrs = prim["attributes"]
    idx_arr = _read_accessor(src_gltf, src_bin, prim["indices"])
    pos = _read_accessor(src_gltf, src_bin, attrs["POSITION"])
    nrm = _read_accessor(src_gltf, src_bin, attrs["NORMAL"])
    tan = _read_accessor(src_gltf, src_bin, attrs["TANGENT"])
    uv0 = _read_accessor(src_gltf, src_bin, attrs["TEXCOORD_0"])

    scale = float(KNIFE_METADATA["world_scale"])
    w_pos = np.column_stack([-pos[:, 0], pos[:, 1], -pos[:, 2]]).astype(np.float32) * scale
    w_nrm = np.column_stack([-nrm[:, 0], nrm[:, 1], -nrm[:, 2]]).astype(np.float32)
    w_tan = np.column_stack([-tan[:, 0], tan[:, 1], -tan[:, 2], tan[:, 3]]).astype(np.float32)

    builder = _GlbBinBuilder()
    idx_acc = builder.append_array(idx_arr, 5125, "SCALAR", target=34963)
    pos_acc = builder.append_array(w_pos, 5126, "VEC3", target=34962, include_minmax=True)
    nrm_acc = builder.append_array(w_nrm, 5126, "VEC3", target=34962)
    tan_acc = builder.append_array(w_tan, 5126, "VEC4", target=34962)
    uv0_acc = builder.append_array(uv0, 5126, "VEC2", target=34962)

    images_out = []
    for img_idx in range(3):
        raw, mime = _extract_image_bytes(src_gltf, src_bin, img_idx)
        images_out.append({"bufferView": builder.append_bytes(_downscale_png(raw, texture_size)), "mimeType": mime})

    out_gltf = {
        "asset": {"version": "2.0", "generator": "fps_knife_world_builder"},
        "scene": 0,
        "scenes": [{"name": "M9_World_Scene", "nodes": [0]}],
        "nodes": [{"name": "m9_bayonet", "mesh": 0}],
        "meshes": [
            {
                "name": "M9_World",
                "primitives": [
                    {
                        "attributes": {"POSITION": pos_acc, "NORMAL": nrm_acc, "TANGENT": tan_acc, "TEXCOORD_0": uv0_acc},
                        "indices": idx_acc,
                        "material": 0,
                    }
                ],
            }
        ],
        "materials": [copy.deepcopy(src_gltf["materials"][0])],
        "textures": [{"sampler": 0, "source": i} for i in range(3)],
        "samplers": [{"magFilter": 9729, "minFilter": 9987}],
        "images": images_out,
        "accessors": builder.accessors,
        "bufferViews": builder.buffer_views,
        "buffers": [{"byteLength": len(builder.buf)}],
    }
    return pack_glb(out_gltf, bytes(builder.buf))


def build_knife_viewmodel_glb(
    texture_size: int = 512,
    knife_source_path: Path | None = None,
    anim_source_path: Path | None = None,
) -> bytes:
    """Build pure M9 viewmodel GLB containing retargeted Valorant sockets, blade trail anchors & 7 clips."""
    k_path = Path(knife_source_path) if knife_source_path is not None else _resolve_source_asset("m9_bayonet_knife.glb")
    a_path = Path(anim_source_path) if anim_source_path is not None else _resolve_source_asset("knife_animated.glb")
    m9_gltf, m9_bin = parse_glb(k_path.read_bytes())
    anim_gltf, anim_bin = parse_glb(a_path.read_bytes())

    prim = m9_gltf["meshes"][0]["primitives"][0]
    attrs = prim["attributes"]
    idx_arr = _read_accessor(m9_gltf, m9_bin, prim["indices"])
    pos = _read_accessor(m9_gltf, m9_bin, attrs["POSITION"])
    nrm = _read_accessor(m9_gltf, m9_bin, attrs["NORMAL"])
    tan = _read_accessor(m9_gltf, m9_bin, attrs["TANGENT"])
    uv0 = _read_accessor(m9_gltf, m9_bin, attrs["TEXCOORD_0"])

    # Center M9 handle grip at (0,0,0), rotate R_m9: (x, y, z) -> (-x, z, y) so tip -> +Y (thumb), spine -> +Z (wrist), edge -> -Z
    grip_center = np.array([0.0, 0.23, -1.564], dtype=np.float32)
    centered = (pos - grip_center) * float(KNIFE_METADATA["vm_scale"])
    v_pos = np.column_stack([-centered[:, 0], centered[:, 2], centered[:, 1]]).astype(np.float32)
    v_nrm = np.column_stack([-nrm[:, 0], nrm[:, 2], nrm[:, 1]]).astype(np.float32)
    v_tan = np.column_stack([-tan[:, 0], tan[:, 2], tan[:, 1], tan[:, 3]]).astype(np.float32)

    builder = _GlbBinBuilder()
    idx_acc = builder.append_array(idx_arr, 5125, "SCALAR", target=34963)
    pos_acc = builder.append_array(v_pos, 5126, "VEC3", target=34962, include_minmax=True)
    nrm_acc = builder.append_array(v_nrm, 5126, "VEC3", target=34962)
    tan_acc = builder.append_array(v_tan, 5126, "VEC4", target=34962)
    uv0_acc = builder.append_array(uv0, 5126, "VEC2", target=34962)

    images_out = []
    for img_idx in range(3):
        raw, mime = _extract_image_bytes(m9_gltf, m9_bin, img_idx)
        images_out.append({"bufferView": builder.append_bytes(_downscale_png(raw, texture_size)), "mimeType": mime})

    m9_mat = copy.deepcopy(m9_gltf["materials"][0])
    m9_mat["name"] = "m9_knife"

    nodes = [
        {
            "name": "knife_left_socket",
            "translation": [float(x) for x in _VALO_IDLE_L_POS],
            "rotation": [float(x) for x in _mat3_to_quat(_M_VAL_L_BASE)],
        },
        {
            "name": "knife_right_socket",
            "translation": [float(x) for x in _VALO_IDLE_R_POS],
            "rotation": [float(x) for x in _mat3_to_quat(_M_VAL_R_BASE)],
            "children": [2],
        },
        {
            "name": "knife_blade_mount",
            "translation": [float(x) for x in _P_BLADE_FOREHAND],
            "rotation": [float(x) for x in _mat3_to_quat(_R_BLADE_FOREHAND)],
            "children": [3, 4, 5],
        },
        {"name": "knife_blade_mesh", "mesh": 0},
        {"name": "blade_base", "translation": [0.0, 0.065, 0.0]},
        {"name": "blade_tip", "translation": [0.0, 0.245, 0.005]},
    ]
    node_map = {n["name"]: i for i, n in enumerate(nodes)}
    clips = _build_knife_clips(anim_gltf, anim_bin, builder, node_map)

    out_gltf = {
        "asset": {"version": "2.0", "generator": "fps_knife_vm_retarget_builder"},
        "scene": 0,
        "scenes": [{"name": "M9_VM_Scene", "nodes": [0, 1]}],
        "nodes": nodes,
        "meshes": [
            {
                "name": "M9_M9_0",
                "primitives": [
                    {
                        "attributes": {"POSITION": pos_acc, "NORMAL": nrm_acc, "TANGENT": tan_acc, "TEXCOORD_0": uv0_acc},
                        "indices": idx_acc,
                        "material": 0,
                    }
                ],
            }
        ],
        "materials": [m9_mat],
        "textures": [{"sampler": 0, "source": i} for i in range(3)],
        "samplers": [{"magFilter": 9729, "minFilter": 9987}],
        "images": images_out,
        "animations": clips,
        "accessors": builder.accessors,
        "bufferViews": builder.buffer_views,
        "buffers": [{"byteLength": len(builder.buf)}],
    }
    return pack_glb(out_gltf, bytes(builder.buf))

