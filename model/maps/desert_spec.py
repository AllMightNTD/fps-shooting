"""Single source of truth for Map 4 Khu Sa Mạc (Desert Canyon Compound, 84m x 76m) layout & colliders.

Compass & Elevation Convention (Y >= 0 everywhere for strict physics & Anti-Cheat sync):
- Tier 0 (y = 0.0m) : Central Sunken Quarry Pit + South Ravine Gorge & Dual Rock-Arch Tunnels.
- Tier 1 (y = 4.2m) : Perimeter Sandy Ring Road, West Adobe Village (Team A), East Concrete Bunker
                      Lower Hall (Team B), Steel Catwalks, Curved Suspension Bridge, South Wood Bridge.
- Tier 2 (y = 7.4..8.2m): Flat Adobe Rooftops (7.4m), Bunker Upper Terrace (7.6m), 2 Watchtowers (8.2m).
- Outer Cliffs (y = 4.2..22m): Terraced red sandstone canyon walls enclosing all 4 sides + North Pass.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

PIT_Y = 0.0
RING_Y = 4.2
ADOBE_ROOF_Y = 7.4
BUNKER_UPPER_Y = 7.6
WATCHTOWER_DECK_Y = 8.2

DESERT_BOUNDS: dict[str, float] = {
    "minX": -42.0,
    "maxX": 42.0,
    "minZ": -38.0,
    "maxZ": 38.0,
    "maxY": 12.0,
    "wallHeight": 22.0,
}

HF_GRID_W = 97
HF_GRID_D = 89
HF_MIN_X = -48.0
HF_MAX_X = 48.0
HF_MIN_Z = -44.0
HF_MAX_Z = 44.0

# Half-extents (w, d, h) matching reused military .glb & new desert .glb assets
DESERT_PROP_DIMS: dict[str, tuple[float, float, float]] = {
    "container": (6.10, 2.44, 2.60),
    "wood_crate": (1.20, 1.20, 1.20),
    "sandbag": (2.20, 0.78, 1.05),
    "oil_barrel": (0.64, 0.64, 0.90),
    "fence": (4.00, 0.24, 1.55),
    "barbed_wire": (3.20, 0.85, 0.92),
    "desert_jeep": (1.84, 3.85, 1.78),
    "desert_watchtower": (3.26, 3.26, 6.55),
    "desert_radar": (2.80, 2.80, 4.40),
    "desert_jersey_barrier": (2.60, 0.68, 1.05),
    "desert_ammo_crate": (1.22, 0.76, 0.92),
}


def _clamp(v: float, lo: float, hi: float) -> float:
    return lo if v < lo else hi if v > hi else v


def _smoothstep(e0: float, e1: float, x: float) -> float:
    t = _clamp((x - e0) / max(1e-6, e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _hash2(ix: int, iz: int, seed: int = 909) -> float:
    n = (ix * 374761393 + iz * 668265263 + seed * 1442695041) & 0xFFFFFFFF
    n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
    return ((n ^ (n >> 16)) & 0xFFFFFFFF) / 4294967295.0


def _noise2(x: float, z: float, seed: int = 909) -> float:
    ix = math.floor(x)
    iz = math.floor(z)
    fx = x - ix
    fz = z - iz
    ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0)
    uz = fz * fz * fz * (fz * (fz * 6.0 - 15.0) + 10.0)
    a = _hash2(ix, iz, seed)
    b = _hash2(ix + 1, iz, seed)
    c = _hash2(ix, iz + 1, seed)
    d = _hash2(ix + 1, iz + 1, seed)
    return (a * (1.0 - ux) + b * ux) * (1.0 - uz) + (c * (1.0 - ux) + d * ux) * uz


def _fbm2(x: float, z: float, octaves: int = 3, seed: int = 909) -> float:
    px, pz = x, z
    acc = 0.0
    amp = 0.52
    norm = 0.0
    for k in range(octaves):
        acc += amp * _noise2(px, pz, seed + k * 23)
        norm += amp
        nx = 0.8 * px + 0.6 * pz
        nz = -0.6 * px + 0.8 * pz
        px = nx * 2.03 + 11.7
        pz = nz * 2.03 - 7.3
        amp *= 0.48
    return acc / max(1e-6, norm)


def _ridged_fbm2(x: float, z: float, octaves: int = 3, seed: int = 971) -> float:
    """Ridged multifractal noise producing sharp fractured canyon spurs and recessed rock clefts."""
    px, pz = x, z
    acc = 0.0
    amp = 0.56
    norm = 0.0
    for k in range(octaves):
        v = 1.0 - abs(2.0 * _noise2(px, pz, seed + k * 31) - 1.0)
        acc += amp * (v * v)
        norm += amp
        nx = 0.8 * px + 0.6 * pz
        nz = -0.6 * px + 0.8 * pz
        px = nx * 2.06 + 7.3
        pz = nz * 2.06 - 9.1
        amp *= 0.46
    return acc / max(1e-6, norm)


def _dist_to_polyline(x: float, z: float, pts: list[tuple[float, float]]) -> tuple[float, float]:
    """Return (min_dist, arc_s) from (x, z) to a 2D polyline."""
    best_d = 1e9
    best_s = 0.0
    cum_s = 0.0
    for i in range(len(pts) - 1):
        ax, az = pts[i]
        bx, bz = pts[i + 1]
        vx, vz = bx - ax, bz - az
        seg_len = math.hypot(vx, vz)
        if seg_len < 1e-6:
            continue
        t = _clamp(((x - ax) * vx + (z - az) * vz) / (seg_len * seg_len), 0.0, 1.0)
        qx = ax + t * vx
        qz = az + t * vz
        d = math.hypot(x - qx, z - qz)
        if d < best_d:
            best_d = d
            best_s = cum_s + t * seg_len
        cum_s += seg_len
    return best_d, best_s


_SE_RAMP_CENTERLINE = [(20.2, 26.0), (28.0, 26.0), (28.0, 13.0)]
_SE_RAMP_TOTAL_LEN = 7.8 + 13.0


def sample_desert_height(x: float, z: float) -> float:
    """Deterministic hybrid canyon heightfield for Khu Sa Mạc (strictly >= 0.0m)."""
    h = RING_Y

    # 1. Central Sunken Quarry Pit: flat floor y=0.0m inside [-12.4..+12.4, -11.8..+9.8], steep jagged rock walls!
    dx_pit = max(0.0, abs(x) - 11.4)
    dz_pit = max(0.0, abs(z + 1.0) - 9.8)
    d_pit = math.hypot(dx_pit, dz_pit) - 1.05
    pit_edge_jag = (_ridged_fbm2(x * 0.24 + 3.1, z * 0.24 - 4.7, 2, 911) - 0.5) * 0.85
    pit_dist = d_pit + pit_edge_jag * _smoothstep(-0.15, 0.95, d_pit)
    # Steep stratified pit wall rise over ~0.95m (exposes dramatic vertical red-rock ledges instead of soft sand!)
    pit_raw = _smoothstep(0.0, 0.98, pit_dist)
    pit_stepped = 0.72 * pit_raw + 0.28 * (
        0.5 * _smoothstep(0.0, 0.42, pit_raw) + 0.5 * _smoothstep(0.54, 1.0, pit_raw)
    )
    h = min(h, RING_Y * pit_stepped)

    # 2. South Ravine Gorge & Underpass Floor: flat y=0.0m inside x in [-19.5..+20.4], z in [23.0..29.0]
    dx_rav = max(0.0, abs(x - 0.45) - 19.95)
    dz_rav = max(0.0, abs(z - 26.0) - 3.0)
    d_rav = math.hypot(dx_rav, dz_rav)
    rav_jag = (_fbm2(x * 0.26 - 2.2, z * 0.26 + 5.1, 2, 919) - 0.5) * 0.45
    rav_t = _smoothstep(0.0, 1.32, d_rav + rav_jag * _smoothstep(0.05, 1.1, d_rav))
    h = min(h, RING_Y * rav_t)

    # 3. SW Stone Staircase trench (carves gently under stair x in [-24.8, -19.2], z in [23.8, 28.2])
    if -25.8 <= x <= -18.5 and 22.0 <= z <= 30.0:
        dz_st = max(0.0, abs(z - 26.0) - 2.0)
        st_side = _smoothstep(0.0, 1.6, dz_st)
        st_ramp = _smoothstep(-19.1, -24.5, x)
        st_h = RING_Y * max(st_ramp, st_side)
        h = min(h, st_h)

    # 4. SE Smooth Sandy Canyon Ramp curving from East Ravine (20.2, 26.0, y=0) -> Bunker Road (28.0, 13.0, y=4.2)
    d_ramp, s_ramp = _dist_to_polyline(x, z, _SE_RAMP_CENTERLINE)
    if d_ramp < 5.4:
        ramp_progress = _clamp(s_ramp / _SE_RAMP_TOTAL_LEN, 0.0, 1.0)
        # Smooth S-ease near start/end while keeping middle grade strictly <= 0.28m per 1m cell
        ramp_y = RING_Y * (0.25 * _smoothstep(0.0, 1.0, ramp_progress) + 0.75 * ramp_progress)
        corridor_blend = _smoothstep(3.1, 5.2, d_ramp)
        h = min(h, ramp_y * (1.0 - corridor_blend) + RING_Y * corridor_blend)

    # 5. Subtle organic desert undulation strictly on flat open ring road away from pads/pit
    pad_clear = (
        h > 4.05
        and not (-38.0 <= x <= -18.5 and -16.5 <= z <= 16.5)  # Adobe pad
        and not (19.0 <= x <= 38.5 and -15.0 <= z <= 14.5)    # Enlarged Bunker pad
        and abs(x) < 36.2
        and abs(z) < 30.6
    )
    if pad_clear:
        h += (_fbm2(x * 0.14, z * 0.14, 2, 933) - 0.5) * 0.11

    # 6. Towering Ridged + Domain-Warped Red Sandstone Canyon Cliffs (no flat box walls!)
    env_x = 37.2
    env_z_north = -30.2
    env_z_south = 31.8
    corner_r = 9.0

    # North Canyon Pass notch around x in [-6.5, +6.5], z < -28.0 (scenic desert gorge vista)
    in_north_pass = z < -27.5 and abs(x) < 10.2
    pass_notch = 0.0
    if in_north_pass:
        pass_notch = (1.0 - _smoothstep(4.0, 9.6, abs(x))) * _smoothstep(-27.5, -31.8, z)

    # Signed rounded-box distance outside the playable canyon basin
    cz_mid = 0.5 * (env_z_north + env_z_south)
    hz_half = 0.5 * (env_z_south - env_z_north)
    qx = abs(x) - (env_x - corner_r)
    qz = abs(z - cz_mid) - (hz_half - corner_r)
    d_rounded = math.hypot(max(0.0, qx), max(0.0, qz)) - corner_r
    if z < -27.5 and pass_notch > 0.0:
        d_rounded = max(0.0, d_rounded) * (1.0 - 0.90 * pass_notch)
    d_cliff = max(0.0, d_rounded)

    if d_cliff > 0.0:
        # Domain-warped coordinates fracture straight cliff walls into dramatic protruding spurs & shadow alcoves
        dw_x = x + (_fbm2(x * 0.068 + 4.3, z * 0.068 - 2.9, 3, 947) - 0.5) * 7.6
        dw_z = z + (_fbm2(x * 0.068 - 6.1, z * 0.068 + 5.7, 3, 953) - 0.5) * 7.6
        ridge = _ridged_fbm2(dw_x * 0.095, dw_z * 0.095, 3, 971)
        buttress_fin = (_ridged_fbm2(dw_x * 0.17 + 1.9, dw_z * 0.17 - 3.3, 2, 983) - 0.45) * 3.8
        # Blend domain distortion progressively into cliff face so playable basin perimeter never clips spawns
        warp_gate = _smoothstep(0.0, 3.2, d_cliff)
        eff = max(0.0, d_cliff + ((ridge - 0.42) * 5.6 + buttress_fin) * warp_gate)
        # Rapid rocky rise up to terraced 18.5..22.5m flat-topped mesa rim
        raw_rise = (
            18.4 * _smoothstep(0.0, 6.8, eff)
            + 3.6 * ridge * _smoothstep(1.2, 5.2, eff)
            + 1.4 * (_fbm2(dw_x * 0.19, dw_z * 0.19, 2, 959) - 0.5) * _smoothstep(2.0, 6.5, eff)
        )
        # Crisp stepped sedimentary sandstone benches (flat ledges + steep risers, matching concept art!)
        terrace_step = 2.65
        frac = (raw_rise % terrace_step) / terrace_step
        terraced = math.floor(raw_rise / terrace_step) * terrace_step + _smoothstep(0.08, 0.42, frac) * terrace_step
        cliff_rise = 0.70 * terraced + 0.30 * raw_rise
        h = max(h, RING_Y + cliff_rise)

    # Gentle rocky rise at the very back of the North Pass so the gorge floor frames the vista naturally
    if pass_notch > 0.05 and z < -34.0:
        h = max(h, RING_Y + _smoothstep(-34.0, -44.0, z) * 2.4)

    return round(max(0.0, h), 3)


def build_desert_heightfield() -> dict[str, Any]:
    """Generate compact deterministic 97x89 heightfield covering [-48..48, -44..44]."""
    heights: list[float] = []
    dx = (HF_MAX_X - HF_MIN_X) / (HF_GRID_W - 1)
    dz = (HF_MAX_Z - HF_MIN_Z) / (HF_GRID_D - 1)
    for iz in range(HF_GRID_D):
        wz = HF_MIN_Z + iz * dz
        for ix in range(HF_GRID_W):
            wx = HF_MIN_X + ix * dx
            heights.append(round(sample_desert_height(wx, wz), 2))
    return {
        "gridW": HF_GRID_W,
        "gridD": HF_GRID_D,
        "minX": HF_MIN_X,
        "maxX": HF_MAX_X,
        "minZ": HF_MIN_Z,
        "maxZ": HF_MAX_Z,
        "heights": heights,
    }


def _box(
    x0: float,
    x1: float,
    y0: float,
    y1: float,
    z0: float,
    z1: float,
    tag: str,
    *,
    bullet_only: bool = False,
    move_only: bool = False,
) -> dict[str, Any]:
    d: dict[str, Any] = {
        "x0": round(min(x0, x1), 4),
        "x1": round(max(x0, x1), 4),
        "y0": round(min(y0, y1), 4),
        "y1": round(max(y0, y1), 4),
        "z0": round(min(z0, z1), 4),
        "z1": round(max(z0, z1), 4),
        "tag": tag,
    }
    if bullet_only:
        d["bulletOnly"] = True
    if move_only:
        d["moveOnly"] = True
    return d


def _obb(
    cx: float,
    cy: float,
    cz: float,
    hx: float,
    hy: float,
    hz: float,
    yaw: float,
    tag: str,
    *,
    bullet_only: bool = False,
    move_only: bool = False,
) -> dict[str, Any]:
    d: dict[str, Any] = {
        "cx": round(cx, 4),
        "cy": round(cy, 4),
        "cz": round(cz, 4),
        "hx": round(hx, 4),
        "hy": round(hy, 4),
        "hz": round(hz, 4),
        "yaw": round(yaw, 6),
        "tag": tag,
    }
    if bullet_only:
        d["bulletOnly"] = True
    if move_only:
        d["moveOnly"] = True
    return d


def build_desert_layout() -> dict[str, Any]:
    """Return full declarative architecture, terrain, bridge, tunnel & prop layout for Khu Sa Mạc."""
    heightfield = build_desert_heightfield()

    # Team A (West Adobe Village, y=4.2m, facing East -pi/2) — 9 spawns for up to 9v9
    e_yaw = round(-math.pi * 0.5, 6)
    w_yaw = round(math.pi * 0.5, 6)
    spawns_a = [
        {"x": -35.8, "y": RING_Y, "z": -1.5, "yaw": e_yaw},
        {"x": -35.8, "y": RING_Y, "z": 1.5, "yaw": e_yaw},
        {"x": -34.2, "y": RING_Y, "z": -4.2, "yaw": e_yaw},
        {"x": -32.2, "y": RING_Y, "z": 0.0, "yaw": e_yaw},
        {"x": -32.0, "y": RING_Y, "z": 3.0, "yaw": e_yaw},
        {"x": -29.8, "y": RING_Y, "z": -3.2, "yaw": e_yaw},
        {"x": -29.5, "y": RING_Y, "z": 2.2, "yaw": e_yaw},
        {"x": -35.5, "y": RING_Y, "z": -16.8, "yaw": round(e_yaw + 0.18, 6)},
        {"x": -34.0, "y": RING_Y, "z": 18.0, "yaw": round(e_yaw - 0.18, 6)},
    ]

    # Team B (East Concrete Bunker apron & rear, y=4.2m, facing West +pi/2) — 9 spawns
    spawns_b = [
        {"x": 35.8, "y": RING_Y, "z": -2.0, "yaw": w_yaw},
        {"x": 35.8, "y": RING_Y, "z": 1.5, "yaw": w_yaw},
        {"x": 35.8, "y": RING_Y, "z": 5.0, "yaw": w_yaw},
        {"x": 35.6, "y": RING_Y, "z": -5.5, "yaw": w_yaw},
        {"x": 32.5, "y": RING_Y, "z": -12.5, "yaw": round(w_yaw - 0.18, 6)},
        {"x": 28.5, "y": RING_Y, "z": -14.2, "yaw": round(w_yaw - 0.25, 6)},
        {"x": 28.5, "y": RING_Y, "z": 0.0, "yaw": w_yaw},
        {"x": 28.5, "y": RING_Y, "z": -4.2, "yaw": w_yaw},
        {"x": 34.2, "y": RING_Y, "z": 10.6, "yaw": round(w_yaw + 0.20, 6)},
    ]

    # FFA (12 spawns across Pit, South Ravine, Ring Road, Adobe & Bunker tiers)
    spawns_ffa = [
        {"x": -32.2, "y": RING_Y, "z": 0.0, "yaw": e_yaw},
        {"x": 35.8, "y": RING_Y, "z": 0.0, "yaw": w_yaw},
        {"x": 0.0, "y": RING_Y, "z": -21.0, "yaw": round(math.pi, 6)},
        {"x": -8.5, "y": RING_Y, "z": -21.5, "yaw": round(math.pi - 0.2, 6)},
        {"x": 12.0, "y": RING_Y, "z": -20.5, "yaw": round(math.pi + 0.2, 6)},
        {"x": -11.5, "y": RING_Y, "z": 16.5, "yaw": 0.0},
        {"x": 14.5, "y": RING_Y, "z": 16.0, "yaw": 0.18},
        {"x": -6.5, "y": PIT_Y, "z": -8.5, "yaw": round(-math.pi * 0.75, 6)},
        {"x": 9.5, "y": PIT_Y, "z": -4.0, "yaw": round(math.pi * 0.65, 6)},
        {"x": 0.0, "y": PIT_Y, "z": 26.0, "yaw": 0.0},
        {"x": -29.5, "y": ADOBE_ROOF_Y, "z": -10.5, "yaw": e_yaw},
        {"x": 27.0, "y": BUNKER_UPPER_Y, "z": 3.5, "yaw": w_yaw},
    ]

    # ---- Modular Architectural Boxes (rendered via merged static geometry & collided identically) ----
    # Groups: adobeWalls, adobeRoofs, bunkerWalls, bunkerFloors, catwalkDecks, rockArches, woodStructures
    adobe_walls: list[dict[str, Any]] = []
    adobe_roofs: list[dict[str, Any]] = []
    bunker_walls: list[dict[str, Any]] = []
    bunker_floors: list[dict[str, Any]] = []
    catwalk_decks: list[dict[str, Any]] = []
    rock_arches: list[dict[str, Any]] = []
    wood_structures: list[dict[str, Any]] = []
    stairs: list[dict[str, Any]] = []
    ladders: list[dict[str, Any]] = []

    # --- A. WEST ADOBE VILLAGE (Team A, base y=4.2m, roofs y=7.4m) ---
    # 1) Adobe North House: x in [-34.5, -24.5], z in [-14.8, -6.4]
    y0, y1, yr = RING_Y, ADOBE_ROOF_Y - 0.24, ADOBE_ROOF_Y
    adobe_walls.extend([
        # North solid wall
        _box(-34.5, -24.5, y0, y1, -14.8, -14.35, "adobe_wall"),
        # South wall with courtyard doorway x in [-31.0, -28.0]
        _box(-34.5, -31.0, y0, y1, -6.85, -6.4, "adobe_wall"),
        _box(-28.0, -24.5, y0, y1, -6.85, -6.4, "adobe_wall"),
        _box(-31.0, -28.0, y0 + 2.35, y1, -6.85, -6.4, "adobe_lintel"),
        # West wall with rear alley doorway z in [-12.0, -9.2]
        _box(-34.5, -34.05, y0, y1, -14.35, -12.0, "adobe_wall"),
        _box(-34.5, -34.05, y0, y1, -9.2, -6.85, "adobe_wall"),
        _box(-34.5, -34.05, y0 + 2.35, y1, -12.0, -9.2, "adobe_lintel"),
        # East facade facing pit with doorway z in [-12.0, -9.5] + window z in [-8.5, -7.2]
        _box(-24.95, -24.5, y0, y1, -14.35, -12.0, "adobe_wall"),
        _box(-24.95, -24.5, y0, y1, -9.5, -8.5, "adobe_wall"),
        _box(-24.95, -24.5, y0, y1, -7.2, -6.85, "adobe_wall"),
        _box(-24.95, -24.5, y0 + 2.35, y1, -12.0, -9.5, "adobe_lintel"),
        _box(-24.95, -24.5, y0, y0 + 1.10, -8.5, -7.2, "adobe_sill"),
        _box(-24.95, -24.5, y0 + 2.30, y1, -8.5, -7.2, "adobe_lintel"),
        # Rooftop parapet (open on West stair entry z in [-14.0, -11.8])
        _box(-34.5, -24.5, yr, yr + 0.88, -14.8, -14.42, "adobe_parapet"),
        _box(-34.5, -24.5, yr, yr + 0.88, -6.78, -6.4, "adobe_parapet"),
        _box(-24.88, -24.5, yr, yr + 0.88, -14.42, -6.78, "adobe_parapet"),
        _box(-34.5, -34.12, yr, yr + 0.88, -11.4, -6.78, "adobe_parapet"),
    ])
    adobe_roofs.append(_box(-34.5, -24.5, yr - 0.24, yr, -14.8, -6.4, "adobe_roof"))

    # Exterior stone staircase onto Adobe North Roof (along West wall x in [-36.8, -34.5], z from -7.4 -> -13.0)
    stairs.append({
        "id": "stair_adobe_north",
        "kind": "stone",
        "axis": "-z",
        "x0": -36.8,
        "x1": -34.5,
        "startZ": -7.4,
        "endZ": -13.0,
        "baseY": RING_Y,
        "topY": ADOBE_ROOF_Y,
        "steps": 16,
    })

    # 2) Adobe Center-East Watch House: x in [-26.2, -19.8], z in [-2.6, +6.2]
    adobe_walls.extend([
        # North wall doorway x in [-24.4, -21.6]
        _box(-26.2, -24.4, y0, y1, -2.6, -2.18, "adobe_wall"),
        _box(-21.6, -19.8, y0, y1, -2.6, -2.18, "adobe_wall"),
        _box(-24.4, -21.6, y0 + 2.35, y1, -2.6, -2.18, "adobe_lintel"),
        # South wall doorway x in [-24.4, -21.6]
        _box(-26.2, -24.4, y0, y1, 5.78, 6.2, "adobe_wall"),
        _box(-21.6, -19.8, y0, y1, 5.78, 6.2, "adobe_wall"),
        _box(-24.4, -21.6, y0 + 2.35, y1, 5.78, 6.2, "adobe_lintel"),
        # West wall (solid courtyard baffle + doorway z in [0.4, 3.0])
        _box(-26.2, -25.78, y0, y1, -2.18, 0.4, "adobe_wall"),
        _box(-26.2, -25.78, y0, y1, 3.0, 5.78, "adobe_wall"),
        _box(-26.2, -25.78, y0 + 2.35, y1, 0.4, 3.0, "adobe_lintel"),
        # East wall facing Pit with 2 firing windows
        _box(-20.22, -19.8, y0, y1, -2.18, -0.8, "adobe_wall"),
        _box(-20.22, -19.8, y0, y1, 1.0, 2.6, "adobe_wall"),
        _box(-20.22, -19.8, y0, y1, 4.4, 5.78, "adobe_wall"),
        _box(-20.22, -19.8, y0, y0 + 1.08, -0.8, 1.0, "adobe_sill"),
        _box(-20.22, -19.8, y0 + 2.32, y1, -0.8, 1.0, "adobe_lintel"),
        _box(-20.22, -19.8, y0, y0 + 1.08, 2.6, 4.4, "adobe_sill"),
        _box(-20.22, -19.8, y0 + 2.32, y1, 2.6, 4.4, "adobe_lintel"),
        # Rooftop parapet (open on West ladder spot z in [-1.5, -0.2])
        _box(-26.2, -19.8, yr, yr + 0.88, -2.6, -2.24, "adobe_parapet"),
        _box(-26.2, -19.8, yr, yr + 0.88, 5.84, 6.2, "adobe_parapet"),
        _box(-20.16, -19.8, yr, yr + 0.88, -2.24, 5.84, "adobe_parapet"),
        _box(-26.2, -25.84, yr, yr + 0.88, 0.2, 5.84, "adobe_parapet"),
    ])
    adobe_roofs.append(_box(-26.2, -19.8, yr - 0.24, yr, -2.6, 6.2, "adobe_roof"))
    ladders.append({
        "id": "ladder_adobe_center",
        "x": -26.45,
        "z": -0.85,
        "minY": RING_Y,
        "maxY": ADOBE_ROOF_Y,
        "exitX": -25.1,
        "exitZ": -0.85,
        "radius": 0.78,
    })

    # 3) Adobe South-West House: x in [-36.2, -28.0], z in [+5.6, +14.2]
    adobe_walls.extend([
        _box(-36.2, -33.2, y0, y1, 5.6, 6.02, "adobe_wall"),
        _box(-30.6, -28.0, y0, y1, 5.6, 6.02, "adobe_wall"),
        _box(-33.2, -30.6, y0 + 2.35, y1, 5.6, 6.02, "adobe_lintel"),
        _box(-36.2, -28.0, y0, y1, 13.78, 14.2, "adobe_wall"),
        _box(-36.2, -35.78, y0, y1, 6.02, 13.78, "adobe_wall"),
        _box(-28.42, -28.0, y0, y1, 6.02, 8.6, "adobe_wall"),
        _box(-28.42, -28.0, y0, y1, 11.2, 13.78, "adobe_wall"),
        _box(-28.42, -28.0, y0 + 2.35, y1, 8.6, 11.2, "adobe_lintel"),
        # Rooftop parapet (open on East stair top z in [11.8, 13.8])
        _box(-36.2, -28.0, yr, yr + 0.88, 5.6, 5.96, "adobe_parapet"),
        _box(-36.2, -28.0, yr, yr + 0.88, 13.84, 14.2, "adobe_parapet"),
        _box(-36.2, -35.84, yr, yr + 0.88, 5.96, 13.84, "adobe_parapet"),
        _box(-28.36, -28.0, yr, yr + 0.88, 5.96, 11.6, "adobe_parapet"),
    ])
    adobe_roofs.append(_box(-36.2, -28.0, yr - 0.24, yr, 5.6, 14.2, "adobe_roof"))

    stairs.append({
        "id": "stair_adobe_south",
        "kind": "stone",
        "axis": "+z",
        "x0": -28.0,
        "x1": -25.8,
        "startZ": 7.0,
        "endZ": 12.6,
        "baseY": RING_Y,
        "topY": ADOBE_ROOF_Y,
        "steps": 16,
    })

    # Iconic Arched Courtyard Gateway Wall at South entrance of Adobe Village (z = 15.6, x in [-34.5, -21.5])
    adobe_walls.extend([
        _box(-34.5, -29.2, RING_Y, RING_Y + 3.1, 15.25, 15.95, "adobe_wall"),
        _box(-25.2, -21.5, RING_Y, RING_Y + 3.1, 15.25, 15.95, "adobe_wall"),
        _box(-29.2, -25.2, RING_Y + 2.55, RING_Y + 3.55, 15.25, 15.95, "adobe_lintel"),
    ])

    # --- B. EAST MONUMENTAL REINFORCED CONCRETE BUNKER (Team B, base y=4.2m, upper terrace y=7.6m) ---
    by0, by1, by_up = RING_Y, BUNKER_UPPER_Y - 0.32, BUNKER_UPPER_Y
    bunker_walls.extend([
        # Enlarged West facade (x in [22.2, 22.90], z in [-10.8, +9.0]): monumental central portal + 2 wide firing embrasures
        _box(22.2, 22.90, by0, by1, -10.8, -8.4, "bunker_wall"),
        _box(22.2, 22.90, by0, by1, -4.2, -1.9, "bunker_wall"),
        _box(22.2, 22.90, by0, by1, 1.9, 4.0, "bunker_wall"),
        _box(22.2, 22.90, by0, by1, 7.6, 9.0, "bunker_wall"),
        # Heavy concrete buttress pilasters protruding outward along West facade (monolithic fortress silhouette)
        _box(21.72, 22.2, by0, by_up + 0.15, -10.8, -9.8, "bunker_buttress"),
        _box(21.72, 22.2, by0, by_up + 0.15, -3.5, -2.5, "bunker_buttress"),
        _box(21.72, 22.2, by0, by_up + 0.15, 2.5, 3.5, "bunker_buttress"),
        _box(21.72, 22.2, by0, by_up + 0.15, 8.0, 9.0, "bunker_buttress"),
        # Central door lintel
        _box(22.2, 22.90, by0 + 2.48, by1, -1.9, 1.9, "bunker_lintel"),
        # North firing embrasure z in [-8.4, -4.2]
        _box(22.2, 22.90, by0, by0 + 1.12, -8.4, -4.2, "bunker_sill"),
        _box(22.2, 22.90, by0 + 2.38, by1, -8.4, -4.2, "bunker_lintel"),
        # South firing embrasure z in [4.0, 7.6]
        _box(22.2, 22.90, by0, by0 + 1.12, 4.0, 7.6, "bunker_sill"),
        _box(22.2, 22.90, by0 + 2.38, by1, 4.0, 7.6, "bunker_lintel"),

        # East rear bunker wall (x in [33.75, 34.4]): 2 wide Team B spawn portals z in [-7.6, -3.6] & [+2.4, +6.4]
        _box(33.75, 34.4, by0, by1, -10.8, -7.6, "bunker_wall"),
        _box(33.75, 34.4, by0, by1, -3.6, 2.4, "bunker_wall"),
        _box(33.75, 34.4, by0, by1, 6.4, 9.0, "bunker_wall"),
        _box(33.75, 34.4, by0 + 2.48, by1, -7.6, -3.6, "bunker_lintel"),
        _box(33.75, 34.4, by0 + 2.48, by1, 2.4, 6.4, "bunker_lintel"),

        # North bunker wall (z in [-10.8, -10.15]) with wide side portal x in [26.8, 30.6]
        _box(22.90, 26.8, by0, by1, -10.8, -10.15, "bunker_wall"),
        _box(30.6, 33.75, by0, by1, -10.8, -10.15, "bunker_wall"),
        _box(26.8, 30.6, by0 + 2.48, by1, -10.8, -10.15, "bunker_lintel"),

        # South bunker wall (z in [8.35, 9.0]) with wide side portal x in [29.4, 32.8]
        _box(22.90, 29.4, by0, by1, 8.35, 9.0, "bunker_wall"),
        _box(32.8, 33.75, by0, by1, 8.35, 9.0, "bunker_wall"),
        _box(29.4, 32.8, by0 + 2.48, by1, 8.35, 9.0, "bunker_lintel"),

        # Upper Terrace Parapet Walls (y = 7.6..8.72m, stepped crenellations & stair entries)
        # West terrace parapet (split for wide front concrete stair landing z in [-5.8, -3.0])
        _box(22.0, 22.62, by_up, by_up + 1.08, -10.8, -5.9, "bunker_parapet"),
        _box(22.0, 22.62, by_up, by_up + 1.08, -2.9, 9.0, "bunker_parapet"),
        # Thick upper parapet piers framing West gunports
        _box(21.88, 22.66, by_up, by_up + 1.38, -10.8, -9.8, "bunker_parapet"),
        _box(21.88, 22.66, by_up, by_up + 1.38, -2.9, -1.9, "bunker_parapet"),
        _box(21.88, 22.66, by_up, by_up + 1.38, 2.4, 3.4, "bunker_parapet"),
        _box(21.88, 22.66, by_up, by_up + 1.38, 8.0, 9.0, "bunker_parapet"),
        # North & East terrace parapets
        _box(22.0, 34.4, by_up, by_up + 1.08, -10.8, -10.20, "bunker_parapet"),
        _box(33.80, 34.4, by_up, by_up + 1.08, -10.20, 9.0, "bunker_parapet"),
        # South terrace parapet (open at rear stair x in [25.8, 28.4])
        _box(22.0, 25.6, by_up, by_up + 1.08, 8.40, 9.0, "bunker_parapet"),
        _box(28.6, 34.4, by_up, by_up + 1.08, 8.40, 9.0, "bunker_parapet"),

        # Upper Bunker Monumental Rooftop Sentry Casemate (matching concept top-right pillbox: x in [28.8, 34.4], z in [-5.6, +3.6])
        _box(28.8, 29.40, by_up, by_up + 2.75, -5.6, -3.6, "bunker_wall"),
        _box(28.8, 29.40, by_up, by_up + 2.75, -0.4, 1.0, "bunker_wall"),
        _box(28.8, 29.40, by_up, by_up + 2.75, 2.8, 3.6, "bunker_wall"),
        # Dual wide armored upper pillbox firing slits (z in [-3.6, -0.4] and [1.0, 2.8])
        _box(28.8, 29.40, by_up, by_up + 1.12, -3.6, -0.4, "bunker_sill"),
        _box(28.8, 29.40, by_up + 2.15, by_up + 2.75, -3.6, -0.4, "bunker_lintel"),
        _box(28.8, 29.40, by_up, by_up + 1.12, 1.0, 2.8, "bunker_sill"),
        _box(28.8, 29.40, by_up + 2.15, by_up + 2.75, 1.0, 2.8, "bunker_lintel"),
        # North, East & Roof slabs of upper casemate + heavy roof overhang cornice
        _box(28.8, 34.4, by_up, by_up + 2.75, -5.6, -5.05, "bunker_wall"),
        _box(33.80, 34.4, by_up, by_up + 2.75, -5.05, 3.6, "bunker_wall"),
        _box(28.5, 34.5, by_up + 2.75, by_up + 3.16, -5.8, 3.8, "bunker_roof"),
        # Low roof parapet lip on top of casemate (holds rooftop vent box & crates)
        _box(28.5, 28.9, by_up + 3.16, by_up + 3.65, -5.8, 3.8, "bunker_parapet"),
        _box(28.5, 34.5, by_up + 3.16, by_up + 3.65, -5.8, -5.4, "bunker_parapet"),
        _box(28.5, 34.5, by_up + 3.16, by_up + 3.65, 3.4, 3.8, "bunker_parapet"),
    ])
    bunker_floors.append(_box(21.95, 34.45, by_up - 0.34, by_up, -10.85, 9.05, "bunker_upper_deck"))

    # Wide Exterior Concrete Staircase on Bunker West Face (matching concept!) + South Rear Stair
    stairs.extend([
        {
            "id": "stair_bunker_front",
            "kind": "concrete",
            "axis": "+z",
            "x0": 19.7,
            "x1": 22.1,
            "startZ": -11.4,
            "endZ": -5.8,
            "baseY": RING_Y,
            "topY": BUNKER_UPPER_Y,
            "steps": 16,
        },
        {
            "id": "stair_bunker_south",
            "kind": "concrete",
            "axis": "-z",
            "x0": 25.8,
            "x1": 28.4,
            "startZ": 14.2,
            "endZ": 9.0,
            "baseY": RING_Y,
            "topY": BUNKER_UPPER_Y,
            "steps": 16,
        },
    ])

    # --- C. ELEVATED STEEL CATWALKS & PIT STAIRS (y = 4.2m spanning Pit) ---
    catwalk_decks.extend([
        # Main North-South Steel Truss Catwalk spanning right across the pit
        {"id": "catwalk_main_ns", "x0": 1.2, "x1": 3.8, "y0": RING_Y - 0.26, "y1": RING_Y, "z0": -15.2, "z1": 12.6},
        # SE Catwalk Spur connecting Main Catwalk to SE Pit Stair & SE rim
        {"id": "catwalk_se_spur", "x0": 3.8, "x1": 11.0, "y0": RING_Y - 0.26, "y1": RING_Y, "z0": 8.2, "z1": 10.8},
        # West Catwalk Spur connecting Main Catwalk flush to West Adobe Rim
        {"id": "catwalk_west_spur", "x0": -14.8, "x1": 1.2, "y0": RING_Y - 0.26, "y1": RING_Y, "z0": -7.4, "z1": -5.0},
    ])

    # 2 Steel Truss Staircases descending into Central Pit (18 steps x 0.233m, matched to map_desert_catwalk_stair.glb)
    stairs.extend([
        {
            "id": "stair_pit_nw",
            "kind": "steel_glb",
            "axis": "-z",
            "x0": -5.85,
            "x1": -3.75,
            "startZ": 0.4,
            "endZ": -5.0,
            "baseY": PIT_Y,
            "topY": RING_Y,
            "steps": 18,
        },
        {
            "id": "stair_pit_se",
            "kind": "steel_glb",
            "axis": "+z",
            "x0": 8.55,
            "x1": 10.65,
            "startZ": 2.8,
            "endZ": 8.2,
            "baseY": PIT_Y,
            "topY": RING_Y,
            "steps": 18,
        },
    ])

    # --- D. SOUTH RAVINE OVERPASSES (West Carved Rock Arch + East Wooden Bridge + SW Stone Stairs) ---
    # West Carved Sandstone Arch Overpass: top deck y=4.2m, clear tunnel y0=3.2m (headroom 3.2m) for z in [23.0, 29.0]
    rock_arches.append({
        "id": "south_west_rock_arch",
        "x0": -13.5,
        "x1": -4.5,
        "z0": 20.5,
        "z1": 31.2,
        "deckY0": 3.20,
        "deckY1": RING_Y,
        "tunnelZ0": 23.0,
        "tunnelZ1": 29.0,
    })

    # East Wooden Ravine Bridge (crossing South Ravine N-S at y=4.2m, matching bottom-right of concept!)
    wood_structures.append({
        "id": "south_wood_bridge",
        "kind": "bridge",
        "x0": 5.2,
        "x1": 11.0,
        "z0": 20.2,
        "z1": 31.2,
        "y0": 3.72,
        "y1": RING_Y,
    })

    # SW Carved Stone Staircase descending from Adobe South Rim (-24.5, y=4.2) -> Ravine Floor (-19.1, y=0.0)
    stairs.append({
        "id": "stair_sw_ravine",
        "kind": "stone",
        "axis": "-x",
        "z0": 24.1,
        "z1": 27.9,
        "startX": -19.1,
        "endX": -24.5,
        "baseY": PIT_Y,
        "topY": RING_Y,
        "steps": 18,
    })

    # --- E. PIT SUPPLY SHACK & SW TIMBER PLATFORM (y = 0.0m) ---
    wood_structures.append({
        "id": "pit_supply_shack",
        "kind": "shack",
        "x0": 3.8,
        "x1": 7.6,
        "z0": -4.4,
        "z1": -1.0,
        "y0": PIT_Y,
        "y1": 2.65,
    })
    wood_structures.append({
        "id": "pit_sw_platform",
        "kind": "platform",
        "x0": -9.6,
        "x1": -5.0,
        "z0": 5.0,
        "z1": 8.6,
        "y0": PIT_Y,
        "y1": 1.05,
    })
    stairs.append({
        "id": "stair_pit_platform",
        "kind": "wood",
        "axis": "+z",
        "x0": -8.2,
        "x1": -6.2,
        "startZ": 3.4,
        "endZ": 5.0,
        "baseY": PIT_Y,
        "topY": 1.05,
        "steps": 4,
    })

    # ---- GLB Object Placements (5 new desert GLBs + 6 reused military GLBs) ----
    objects: list[dict[str, Any]] = [
        # 2 North Rim Watchtowers (deck at 4.2 + 4.0 = 8.2m, ladder on -Z north face)
        {
            "id": "watchtower_nw",
            "asset": "desert_watchtower",
            "position": [-13.6, RING_Y, -16.8],
            "rotationY": 0.0,
            "castShadow": True,
            "bvhCollision": True,
        },
        {
            "id": "watchtower_ne",
            "asset": "desert_watchtower",
            "position": [4.2, RING_Y, -17.4],
            "rotationY": 0.0,
            "castShadow": True,
            "bvhCollision": True,
        },
        # Iconic Curved Suspension Bridge (x = 3.8 -> 15.7, z = 2.2, y = 4.2m)
        {
            "id": "suspension_bridge_east",
            "asset": "desert_suspension_bridge",
            "position": [3.8, RING_Y, 2.2],
            "rotationY": 0.0,
            "castShadow": True,
            "bvhCollision": True,
        },
        # 2 Steel Catwalk Pit Staircases (GLB aligned along local +Z from start -> end)
        {
            "id": "glb_stair_pit_nw",
            "asset": "desert_catwalk_stair",
            "position": [-4.8, PIT_Y, 0.4],
            "rotationY": round(math.pi, 6),
            "castShadow": True,
            "bvhCollision": True,
        },
        {
            "id": "glb_stair_pit_se",
            "asset": "desert_catwalk_stair",
            "position": [9.6, PIT_Y, 2.8],
            "rotationY": 0.0,
            "castShadow": True,
            "bvhCollision": True,
        },
        # 2 Desert Military Jeeps (SE cliffside road & North Canyon Pass)
        {
            "id": "jeep_se_road",
            "asset": "desert_jeep",
            "position": [33.5, RING_Y, 13.8],
            "rotationY": -0.32,
            "castShadow": True,
            "bvhCollision": True,
        },
        {
            "id": "jeep_north_pass",
            "asset": "desert_jeep",
            "position": [-3.6, RING_Y, -24.8],
            "rotationY": 0.58,
            "castShadow": True,
            "bvhCollision": True,
        },
        # Cliffside Satellite Radar Dish anchored solidly onto reinforced cliff bastion ledge (y=7.6m)
        {
            "id": "radar_north_cliff",
            "asset": "desert_radar",
            "position": [7.4, 7.6, -29.8],
            "rotationY": -0.22,
            "castShadow": True,
            "bvhCollision": False,
        },
        # 3 Shipping Containers on Pit Floor (reusing map_container.glb with desert tints)
        {
            "id": "pit_cont_center",
            "asset": "container",
            "position": [0.4, PIT_Y, 2.4],
            "rotationY": 0.36,
            "colorVariant": 0,  # Dusty blue-steel
            "castShadow": True,
            "bvhCollision": False,
        },
        {
            "id": "pit_cont_west",
            "asset": "container",
            "position": [-9.2, PIT_Y, -2.4],
            "rotationY": round(math.pi * 0.5 - 0.14, 6),
            "colorVariant": 2,  # Slate-blue
            "castShadow": True,
            "bvhCollision": False,
        },
        {
            "id": "pit_cont_north",
            "asset": "container",
            "position": [7.2, PIT_Y, -8.8],
            "rotationY": -0.18,
            "colorVariant": 1,  # Desert olive-rust
            "castShadow": True,
            "bvhCollision": False,
        },
    ]

    # Watchtower climbable ladders (aligned to -Z face of watchtower GLB at z - 1.63)
    ladders.extend([
        {
            "id": "ladder_watchtower_nw",
            "x": -13.6,
            "z": -18.45,
            "minY": RING_Y,
            "maxY": WATCHTOWER_DECK_Y,
            "exitX": -13.6,
            "exitZ": -16.8,
            "radius": 0.80,
        },
        {
            "id": "ladder_watchtower_ne",
            "x": 4.2,
            "z": -19.05,
            "minY": RING_Y,
            "maxY": WATCHTOWER_DECK_Y,
            "exitX": 4.2,
            "exitZ": -17.4,
            "radius": 0.80,
        },
    ])

    # ---- Tactical Cover Props (Crates, Sandbags, Barrels, Fences, Barbed Wire) ----
    crate_specs = [
        # Pit floor cover clusters
        ("crate_pit_1", -2.2, PIT_Y, 6.2, 0.20),
        ("crate_pit_2", -0.8, PIT_Y, 6.6, -0.12),
        ("crate_pit_3", 4.6, PIT_Y, 5.2, 0.35),
        ("crate_pit_4", 5.8, PIT_Y, 5.8, 0.10),
        ("crate_pit_5", -7.8, PIT_Y, -9.2, 0.40),
        ("crate_pit_6", 1.2, PIT_Y, -9.5, -0.25),
        # South Ravine tunnel supply crates
        ("crate_rav_w", -15.5, PIT_Y, 27.6, 0.22),
        ("crate_rav_mid1", -1.4, PIT_Y, 28.0, -0.18),
        ("crate_rav_mid2", 0.2, PIT_Y, 28.4, 0.30),
        ("crate_rav_e", 14.5, PIT_Y, 27.8, -0.22),
        # Ring Road & Village & Bunker cover crates
        ("crate_adobe_c1", -27.8, RING_Y, -3.5, 0.15),
        ("crate_adobe_c2", -34.6, RING_Y, 4.4, -0.30),
        ("crate_adobe_r1", -27.5, ADOBE_ROOF_Y, -12.6, 0.08),
        ("crate_adobe_r2", -21.8, ADOBE_ROOF_Y, 3.8, -0.14),
        ("crate_bunker_u1", 25.0, BUNKER_UPPER_Y, -7.2, 0.12),
        ("crate_bunker_u2", 25.2, BUNKER_UPPER_Y, 5.6, -0.20),
        ("crate_bunker_u3", 32.0, BUNKER_UPPER_Y, 5.8, 0.05),
        ("crate_north_1", -8.0, RING_Y, -25.2, 0.28),
        ("crate_north_2", 14.2, RING_Y, -19.8, -0.15),
        ("crate_south_1", -16.2, RING_Y, 17.6, 0.24),
        ("crate_south_2", 16.5, RING_Y, 17.8, -0.32),
    ]
    for cid, cx, cy, cz, rot in crate_specs:
        objects.append({
            "id": cid,
            "asset": "wood_crate",
            "position": [cx, cy, cz],
            "rotationY": rot,
            "castShadow": True,
            "bvhCollision": False,
        })

    sandbag_specs = [
        # Pit SW platform & pit floor emplacements
        ("sb_pit_sw1", -6.2, 1.05, 5.3, 0.0),
        ("sb_pit_sw2", -5.2, 1.05, 7.2, round(math.pi * 0.5, 6)),
        ("sb_pit_n_cov", -1.6, PIT_Y, -8.8, 0.14),
        ("sb_pit_e_cov", 7.4, PIT_Y, 1.2, -0.35),
        # South rim overlooking pit (matching stacked sandbag bunker wall in concept)
        ("sb_rim_s1", -5.8, RING_Y, 13.0, 0.08),
        ("sb_rim_s2", -3.0, RING_Y, 13.2, -0.06),
        ("sb_rim_s3", 7.8, RING_Y, 13.2, 0.12),
        ("sb_rim_s4", 10.6, RING_Y, 13.0, -0.10),
        # North rim & pass roadblocks
        ("sb_rim_n1", -6.5, RING_Y, -15.4, -0.08),
        ("sb_rim_n2", 10.5, RING_Y, -15.8, 0.14),
        ("sb_pass_n", 4.5, RING_Y, -25.6, -0.24),
        # Adobe & Bunker ground/upper terrace firing cover + sandbags tucked in Bunker upper gunports!
        ("sb_adobe_w", -17.6, RING_Y, 2.2, round(math.pi * 0.5, 6)),
        ("sb_adobe_s", -18.4, RING_Y, 12.6, 0.25),
        ("sb_bunker_e", 18.2, RING_Y, -3.5, round(math.pi * 0.5, 6)),
        ("sb_bunker_top1", 23.6, BUNKER_UPPER_Y, -0.4, round(math.pi * 0.5, 6)),
        ("sb_bunker_top2", 23.6, BUNKER_UPPER_Y, 4.8, round(math.pi * 0.5, 6)),
        ("sb_bunker_slit1", 28.1, BUNKER_UPPER_Y, -2.0, round(math.pi * 0.5, 6)),
        # South ravine wood bridgehead cover
        ("sb_rav_bridge", 3.4, RING_Y, 19.2, -0.18),
    ]
    for sid, sx, sy, sz, rot in sandbag_specs:
        objects.append({
            "id": sid,
            "asset": "sandbag",
            "position": [sx, sy, sz],
            "rotationY": rot,
            "castShadow": True,
            "bvhCollision": False,
        })

    # Precast Concrete Jersey Barriers (tactical military roadblocks along roads, bunker apron & ravine)
    jersey_specs = [
        ("jb_pass_w", -6.2, RING_Y, -27.4, 0.14),
        ("jb_pass_c", 0.4, RING_Y, -27.8, -0.06),
        ("jb_pass_e", 6.8, RING_Y, -27.0, -0.22),
        ("jb_adobe_n", -21.2, RING_Y, -19.8, 0.36),
        ("jb_bunker_n", 20.6, RING_Y, -15.4, -0.28),
        ("jb_bunker_se1", 25.8, RING_Y, 18.2, -0.48),
        ("jb_bunker_se2", 31.2, 2.25, 22.8, round(math.pi * 0.5 - 0.16, 6)),
        ("jb_south_w", -16.8, RING_Y, 21.6, 0.12),
        ("jb_south_c", 1.2, RING_Y, 18.4, -0.08),
        ("jb_rav_w", -12.8, PIT_Y, 28.4, 0.18),
        ("jb_rav_e", 15.8, PIT_Y, 28.2, -0.16),
    ]
    for jid, jx, jy, jz, rot in jersey_specs:
        objects.append({
            "id": jid,
            "asset": "desert_jersey_barrier",
            "position": [jx, jy, jz],
            "rotationY": rot,
            "castShadow": True,
            "bvhCollision": False,
        })

    # Stacked Olive-Green Military Ammo Crates (matches concept art military silhouette on roofs, bunker & pit!)
    ammo_specs = [
        # Central pit & containers
        ("ammo_pit_1", -3.6, PIT_Y, 5.8, 0.24),
        ("ammo_pit_2", 3.4, PIT_Y, 5.4, -0.30),
        ("ammo_pit_3", 5.8, PIT_Y, -5.8, 0.18),
        ("ammo_pit_4", -8.8, PIT_Y, -7.2, -0.42),
        ("ammo_pit_5", 0.6, 2.60, 2.5, 0.36),   # Stacked atop central shipping container!
        # South ravine tunnel mouths
        ("ammo_rav_w", -14.2, PIT_Y, 28.4, 0.14),
        ("ammo_rav_c", -0.8, PIT_Y, 28.8, -0.22),
        ("ammo_rav_e", 13.4, PIT_Y, 28.5, 0.28),
        # Adobe courtyard gate & flat rooftops
        ("ammo_adobe_g1", -31.8, RING_Y, 16.9, 0.08),
        ("ammo_adobe_g2", -23.0, RING_Y, 16.9, -0.16),
        ("ammo_adobe_r1", -32.4, ADOBE_ROOF_Y, -8.4, 0.18),
        ("ammo_adobe_r2", -33.4, ADOBE_ROOF_Y, 11.8, -0.12),
        ("ammo_adobe_r3", -21.8, ADOBE_ROOF_Y, -0.6, 0.32),
        # Concrete Bunker upper terrace & casemate rooftop!
        ("ammo_bunk_u1", 24.4, BUNKER_UPPER_Y, -8.8, 0.12),
        ("ammo_bunk_u2", 29.6, BUNKER_UPPER_Y, -8.8, -0.20),
        ("ammo_bunk_u3", 32.2, BUNKER_UPPER_Y, 6.8, 0.06),
        ("ammo_bunk_u4", 24.4, BUNKER_UPPER_Y, 7.0, -0.18),
        ("ammo_bunk_roof", 30.8, BUNKER_UPPER_Y + 3.16, -2.4, 0.14),
        ("ammo_bunk_roof2", 32.8, BUNKER_UPPER_Y + 3.16, 1.8, -0.24),
    ]
    for aid, ax, ay, az, rot in ammo_specs:
        objects.append({
            "id": aid,
            "asset": "desert_ammo_crate",
            "position": [ax, ay, az],
            "rotationY": rot,
            "castShadow": True,
            "bvhCollision": False,
        })

    barrel_specs = [
        ("bar_pit_1", 2.8, PIT_Y, -3.5),
        ("bar_pit_2", 3.1, PIT_Y, -2.7),
        ("bar_pit_3", -10.4, PIT_Y, 3.6),
        ("bar_pit_4", -10.8, PIT_Y, 4.4),
        ("bar_north_1", -16.8, RING_Y, -21.8),
        ("bar_north_2", 18.4, RING_Y, -18.5),
        ("bar_bunker_1", 21.8, RING_Y, 10.6),
        ("bar_bunker_2", 22.6, RING_Y, 10.8),
        ("bar_south_1", 13.2, RING_Y, 18.8),
    ]
    for idx, (bid, bx, by, bz) in enumerate(barrel_specs):
        objects.append({
            "id": bid,
            "asset": "oil_barrel",
            "position": [bx, by, bz],
            "rotationY": round(idx * 0.7, 4),
            "colorVariant": idx % 3,
            "castShadow": True,
            "bvhCollision": False,
        })

    barbed_specs = [
        ("wire_north_w", -20.5, RING_Y, -24.5, 0.22),
        ("wire_north_e", 21.0, RING_Y, -23.5, -0.25),
        ("wire_south_w", -26.5, RING_Y, 20.5, -0.12),
    ]
    for wid, wx, wy, wz, rot in barbed_specs:
        objects.append({
            "id": wid,
            "asset": "barbed_wire",
            "position": [wx, wy, wz],
            "rotationY": rot,
            "castShadow": False,
            "bvhCollision": False,
        })

    # Tapered Asymmetric Sandstone Canyon Spurs nestled into cliff walls BELOW the mesa skyline
    # Varied scaleY [0.68..1.18] and rotated angles prevent repetitive vertical pillar stacking!
    cliff_buttresses = [
        # West canyon spurs behind Adobe Village (tucked cleanly into cliff slope below skyline)
        {"pos": [-40.4, 4.2, -23.0], "rotY": 1.18, "scale": [1.15, 0.92, 1.08]},
        {"pos": [-41.0, 4.2, -9.8],  "rotY": 1.88, "scale": [1.22, 1.06, 1.14]},
        {"pos": [-40.5, 4.2, 4.6],   "rotY": 1.32, "scale": [1.10, 0.98, 1.05]},
        {"pos": [-40.2, 4.2, 17.8],  "rotY": 1.74, "scale": [1.18, 0.88, 1.12]},
        {"pos": [-36.6, 4.2, 29.5],  "rotY": 0.78, "scale": [1.20, 0.90, 1.08]},
        # East canyon spurs behind Concrete Bunker (asymmetric varied heights)
        {"pos": [40.8, 4.2, -22.0],  "rotY": -1.24, "scale": [1.18, 0.96, 1.10]},
        {"pos": [40.5, 4.2, -7.2],   "rotY": -1.84, "scale": [1.24, 1.08, 1.16]},
        {"pos": [40.6, 4.2, 7.4],    "rotY": -1.36, "scale": [1.15, 0.92, 1.06]},
        {"pos": [39.8, 4.2, 20.5],   "rotY": -1.12, "scale": [1.22, 0.86, 1.14]},
        {"pos": [35.4, 4.2, 31.0],   "rotY": -0.68, "scale": [1.16, 0.84, 1.06]},
        # North canyon spurs flanking North Pass Gorge (kept low-profile inside heightfield terraces)
        {"pos": [-32.2, 4.2, -33.4], "rotY": 0.42, "scale": [1.18, 0.94, 1.08]},
        {"pos": [-19.6, 4.2, -33.8], "rotY": -0.34, "scale": [1.12, 1.02, 1.04]},
        {"pos": [20.4, 4.2, -33.6],  "rotY": 0.38, "scale": [1.16, 0.98, 1.08]},
        {"pos": [32.8, 4.2, -32.8],  "rotY": -0.44, "scale": [1.20, 0.90, 1.10]},
        # Distant North Gorge entrance shoulders
        {"pos": [-11.5, 4.2, -43.0], "rotY": 1.12, "scale": [1.24, 1.08, 1.12]},
        {"pos": [11.6, 4.2, -42.8],  "rotY": -1.16, "scale": [1.22, 1.10, 1.10]},
        # South rim spurs behind South Ravine
        {"pos": [-23.8, 4.2, 34.4],  "rotY": 2.74, "scale": [1.16, 0.88, 1.06]},
        {"pos": [-9.2, 4.2, 35.0],   "rotY": 3.42, "scale": [1.12, 0.82, 1.04]},
        {"pos": [8.4, 4.2, 34.8],    "rotY": 2.86, "scale": [1.16, 0.86, 1.06]},
        {"pos": [24.2, 4.2, 34.2],   "rotY": 3.56, "scale": [1.20, 0.90, 1.10]},
        # Steep pit corner rock ledges (adds natural sandstone crags on pit walls)
        {"pos": [-13.2, 0.0, -9.6],  "rotY": 1.15, "scale": [0.34, 0.34, 0.34]},
        {"pos": [13.2, 0.0, -9.0],   "rotY": -1.18, "scale": [0.36, 0.34, 0.34]},
        {"pos": [-13.0, 0.0, 7.6],   "rotY": 1.85, "scale": [0.34, 0.34, 0.34]},
        {"pos": [13.0, 0.0, 7.8],    "rotY": -1.82, "scale": [0.35, 0.34, 0.34]},
    ]

    # Monumental concrete & sandstone bastion plinth beneath cliffside Radar Dish (anchors radar solidly y=4.2 -> 7.6m)
    bunker_walls.extend([
        _box(5.4, 9.4, RING_Y, 7.60, -32.0, -28.0, "radar_bastion"),
        _box(5.1, 9.7, 7.35, 7.65, -32.2, -27.7, "radar_bastion_cap"),
    ])

    # Grounded Chiseled Angular Sandstone Rock Clusters (strictly <1.10m walkable OR >=1.80m tall wall; zero 1.21-1.60m deadzone!)
    rock_clusters = [
        # Pit floor corner talus scree (y=0.0m, walkable 0.92..1.05m boulder steps clear of spawns & stairs)
        {"pos": [-11.8, 0.0, -10.2], "rotY": 0.42, "scale": [0.95, 0.78, 0.92]},
        {"pos": [-11.8, 0.0, 8.2], "rotY": 1.65, "scale": [0.88, 0.76, 0.90]},
        {"pos": [11.8, 0.0, -9.8], "rotY": 2.40, "scale": [0.92, 0.78, 0.88]},
        {"pos": [11.8, 0.0, 8.4], "rotY": -0.75, "scale": [0.86, 0.74, 0.88]},
        {"pos": [-11.9, 0.0, 2.2], "rotY": 1.12, "scale": [0.72, 0.68, 0.74]},
        {"pos": [11.9, 0.0, -1.8], "rotY": -1.42, "scale": [0.76, 0.72, 0.74]},
        {"pos": [-3.0, 0.0, -11.4], "rotY": 0.28, "scale": [0.78, 0.70, 0.76]},
        {"pos": [4.2, 0.0, -11.4], "rotY": 2.95, "scale": [0.75, 0.68, 0.72]},
        # North Pass & cliff toes (large >=1.81m wall boulders on y=4.2m ring rim, flanking wedge <=1.10m)
        {"pos": [-10.2, 4.2, -28.8], "rotY": 0.65, "scale": [1.45, 1.35, 1.40]},
        {"pos": [-16.8, 4.2, -28.2], "rotY": 1.88, "scale": [1.55, 1.42, 1.48]},
        {"pos": [-25.0, 4.2, -27.2], "rotY": 2.74, "scale": [1.42, 1.34, 1.38]},
        {"pos": [10.6, 4.2, -28.4], "rotY": -0.52, "scale": [1.50, 1.40, 1.42]},
        {"pos": [18.2, 4.2, -27.6], "rotY": -1.64, "scale": [1.40, 1.34, 1.36]},
        {"pos": [26.2, 4.2, -26.2], "rotY": 0.94, "scale": [1.48, 1.36, 1.40]},
        {"pos": [-34.6, 4.2, -24.2], "rotY": 2.15, "scale": [1.35, 1.34, 1.32]},
        {"pos": [34.8, 4.2, -22.2], "rotY": -2.08, "scale": [1.38, 1.34, 1.34]},
        # South ravine cliff base rocks (walkable ~0.95..1.05m tactical cover or >=1.85m outer bank rock)
        {"pos": [-18.4, 0.0, 29.6], "rotY": 0.35, "scale": [1.02, 0.76, 1.00]},
        {"pos": [-2.8, 0.0, 29.8], "rotY": 1.44, "scale": [0.98, 0.75, 0.96]},
        {"pos": [3.4, 0.0, 29.6], "rotY": 2.68, "scale": [0.94, 0.74, 0.94]},
        {"pos": [14.8, 0.0, 29.8], "rotY": -0.85, "scale": [1.02, 0.76, 1.00]},
        {"pos": [-25.6, 4.2, 29.2], "rotY": 1.92, "scale": [1.32, 1.34, 1.26]},
        {"pos": [22.4, 0.2, 29.6], "rotY": -1.54, "scale": [1.14, 0.78, 1.10]},
        {"pos": [33.0, 2.0, 25.4], "rotY": 0.82, "scale": [1.34, 1.34, 1.28]},
        # West & East cliff shoulders (>=1.85m solid cliff-foot anchors)
        {"pos": [-36.6, 4.2, -19.2], "rotY": 1.24, "scale": [1.26, 1.34, 1.22]},
        {"pos": [-36.8, 4.2, 18.6], "rotY": 2.52, "scale": [1.28, 1.34, 1.24]},
        {"pos": [36.6, 4.2, -16.2], "rotY": -1.18, "scale": [1.22, 1.34, 1.20]},
        {"pos": [36.0, 4.2, 18.6], "rotY": -2.36, "scale": [1.26, 1.34, 1.22]},
    ]

    # Single-source rustic wooden fence runs along pit rims, South ring road, and SE cliff road
    rim_fences = [
        {"id": f"rim_fence_{idx}", "p0": p0, "p1": p1}
        for idx, (p0, p1) in enumerate([
            ([-19.5, 20.4], [-13.8, 20.4]),
            ([-4.2, 20.4], [4.8, 20.4]),
            ([11.4, 20.4], [19.8, 20.4]),
            ([-11.2, -14.8], [-7.5, -14.8]),
            ([-2.5, -14.8], [0.8, -14.8]),
            ([6.8, -14.8], [13.5, -14.8]),
            ([-13.2, 12.6], [-7.2, 12.6]),
            ([-1.0, 12.6], [1.0, 12.6]),
            ([10.2, 12.6], [14.2, 12.6]),
            ([23.8, 21.8], [23.8, 15.8]),
            ([31.6, 26.8], [31.6, 17.5]),
            ([4.6, 31.4], [11.6, 31.4]),
            ([20.2, 14.5], [22.2, 19.6]),
        ])
    ]

    # Dark recessed sandstone cave/mine tunnel alcoves embedded into steep Pit & South Ravine cliff faces
    pit_alcoves = [
        # West pit cliff dark storage cave mouth under Adobe ledge
        {"id": "alcove_pit_west", "pos": [-12.55, 0.0, 0.8], "rotY": round(math.pi * 0.5, 6), "width": 3.4, "height": 3.1, "depth": 1.6},
        # North-East pit cliff dark rock-cut shaft under East rim
        {"id": "alcove_pit_ne", "pos": [12.55, 0.0, -5.8], "rotY": round(-math.pi * 0.5, 6), "width": 3.2, "height": 3.0, "depth": 1.5},
        # East South-Ravine dark rock cave archway under Bunker road shoulder (matches concept right cave!)
        {"id": "alcove_ravine_east", "pos": [16.6, 0.0, 22.85], "rotY": 0.0, "width": 4.2, "height": 3.2, "depth": 1.8},
    ]

    # Background cliffside timber guard outposts (sturdy heavy-braced ledges high on North canyon walls)
    cliff_outposts = [
        {"id": "vista_outpost_nw", "pos": [-26.8, 9.8, -30.8], "rotY": 0.24, "walkwayLen": 14.0},
        {"id": "vista_outpost_n", "pos": [-15.2, 9.4, -31.8], "rotY": 0.12, "walkwayLen": 9.2},
        {"id": "vista_outpost_ne", "pos": [14.8, 10.4, -31.2], "rotY": -0.22, "walkwayLen": 15.5},
    ]

    return {
        "mapId": "desert",
        "name": "Khu Sa Mạc",
        "bounds": DESERT_BOUNDS,
        "heightfield": heightfield,
        "spawns": {"A": spawns_a, "B": spawns_b, "FFA": spawns_ffa},
        "adobeWalls": adobe_walls,
        "adobeRoofs": adobe_roofs,
        "bunkerWalls": bunker_walls,
        "bunkerFloors": bunker_floors,
        "catwalkDecks": catwalk_decks,
        "rockArches": rock_arches,
        "woodStructures": wood_structures,
        "stairs": stairs,
        "ladders": ladders,
        "objects": objects,
        "cliffButtresses": cliff_buttresses,
        "rockClusters": rock_clusters,
        "rimFences": rim_fences,
        "pitAlcoves": pit_alcoves,
        "cliffOutposts": cliff_outposts,
    }


def _emit_stair_slabs(st: dict[str, Any], slabs: list[dict[str, Any]], boxes: list[dict[str, Any]]) -> None:
    """Emit smooth Auto-Step-Up walkableSlabs & under-stair bullet/blocking prisms for a staircase."""
    n = int(st["steps"])
    base_y = float(st["baseY"])
    top_y = float(st["topY"])
    step_h = (top_y - base_y) / n
    axis = st["axis"]
    tag = f"stair_{st['id']}"

    if axis in ("+z", "-z"):
        x0, x1 = float(st["x0"]), float(st["x1"])
        z_start, z_end = float(st["startZ"]), float(st["endZ"])
        dz = (z_end - z_start) / n
        for i in range(n):
            za = z_start + i * dz
            zb = z_start + (i + 1) * dz
            y_top = base_y + (i + 1) * step_h
            slabs.append(_box(x0, x1, max(base_y, y_top - 0.24), y_top, za, zb, tag))
        # Solid support prism under stone/concrete stairs so players don't walk through masonry stairs
        if st["kind"] in ("stone", "concrete"):
            for i in range(0, n, 4):
                za = z_start + i * dz
                zb = z_start + min(n, i + 4) * dz
                y_cut = base_y + i * step_h
                if y_cut > base_y + 0.35:
                    boxes.append(_box(x0, x1, base_y, y_cut, za, zb, f"{st['kind']}_stair_body"))
    else:
        z0, z1 = float(st["z0"]), float(st["z1"])
        x_start, x_end = float(st["startX"]), float(st["endX"])
        dx = (x_end - x_start) / n
        for i in range(n):
            xa = x_start + i * dx
            xb = x_start + (i + 1) * dx
            y_top = base_y + (i + 1) * step_h
            slabs.append(_box(xa, xb, max(base_y, y_top - 0.24), y_top, z0, z1, tag))


def _rotated_local_obb(
    origin: list[float] | tuple[float, float, float],
    rot_y: float,
    lx: float,
    ly: float,
    lz: float,
    hx: float,
    hy: float,
    hz: float,
    tag: str,
    *,
    move_only: bool = False,
    bullet_only: bool = False,
) -> dict[str, Any]:
    c = math.cos(rot_y)
    s = math.sin(rot_y)
    wx = float(origin[0]) + lx * c + lz * s
    wy = float(origin[1]) + ly
    wz = float(origin[2]) - lx * s + lz * c
    return _obb(wx, wy, wz, hx, hy, hz, rot_y, tag, bullet_only=bullet_only, move_only=move_only)


def build_desert_colliders(layout: dict[str, Any] | None = None) -> dict[str, Any]:
    """Generate synchronized Client/Server/Bot colliders from the desert layout."""
    lay = layout or build_desert_layout()
    boxes: list[dict[str, Any]] = []
    obbs: list[dict[str, Any]] = []
    walkable_slabs: list[dict[str, Any]] = []
    ladders: list[dict[str, Any]] = list(lay["ladders"])

    # 1. Outer Canyon Cliff Boundary Containment Walls (keep players inside playable basin [-37.6..37.6, -30.5..31.8])
    # Plus North Pass roadblock at z = -30.5 so players can see down the pass without walking off-map
    boxes.extend([
        _box(-43.0, -37.6, 0.0, 22.0, -39.0, 39.0, "canyon_cliff_west"),
        _box(37.6, 43.0, 0.0, 22.0, -39.0, 39.0, "canyon_cliff_east"),
        _box(-43.0, 43.0, 0.0, 22.0, -39.0, -30.2, "canyon_cliff_north"),
        _box(-43.0, 43.0, 0.0, 22.0, 31.8, 39.0, "canyon_cliff_south"),
    ])

    # 2. Adobe Village walls & walkable roofs
    boxes.extend(lay["adobeWalls"])
    for roof in lay["adobeRoofs"]:
        walkable_slabs.append(dict(roof))
        boxes.append({**roof, "tag": "adobe_roof_slab"})

    # 3. Concrete Bunker walls & walkable upper deck
    boxes.extend(lay["bunkerWalls"])
    for deck in lay["bunkerFloors"]:
        walkable_slabs.append(dict(deck))
        boxes.append({**deck, "tag": "bunker_upper_slab"})

    # 4. Elevated Steel Catwalks (walkable deck + ceiling/bullet slab + moveOnly 0.75m curbs on open pit drops)
    for cw in lay["catwalkDecks"]:
        slab = _box(cw["x0"], cw["x1"], cw["y0"], cw["y1"], cw["z0"], cw["z1"], "catwalk_deck")
        walkable_slabs.append(slab)
        boxes.append({**slab, "tag": "catwalk_slab"})

    # Low moveOnly handrail curbs along open catwalk edges (leaves stair/bridge junctions wide open!)
    curb_y0, curb_y1 = RING_Y, RING_Y + 0.75
    boxes.extend([
        # Main NS catwalk West curb (split for West spur z in [-7.4, -5.0])
        _box(1.12, 1.32, curb_y0, curb_y1, -13.6, -7.5, "catwalk_curb", move_only=True),
        _box(1.12, 1.32, curb_y0, curb_y1, -4.9, 11.4, "catwalk_curb", move_only=True),
        # Main NS catwalk East curb (split for Suspension Bridge z in [1.0, 3.4] & SE spur z in [8.2, 10.8])
        _box(3.68, 3.88, curb_y0, curb_y1, -13.6, 0.9, "catwalk_curb", move_only=True),
        _box(3.68, 3.88, curb_y0, curb_y1, 3.5, 8.1, "catwalk_curb", move_only=True),
        # West spur North & South curbs (split on South for NW pit stair x in [-5.85, -3.75])
        _box(-13.8, 1.1, curb_y0, curb_y1, -7.48, -7.28, "catwalk_curb", move_only=True),
        _box(-13.8, -5.95, curb_y0, curb_y1, -5.12, -4.92, "catwalk_curb", move_only=True),
        _box(-3.65, 1.1, curb_y0, curb_y1, -5.12, -4.92, "catwalk_curb", move_only=True),
        # SE spur North curb (split for SE pit stair x in [8.55, 10.65]) & South curb
        _box(3.9, 8.45, curb_y0, curb_y1, 8.12, 8.32, "catwalk_curb", move_only=True),
        _box(3.9, 10.9, curb_y0, curb_y1, 10.68, 10.88, "catwalk_curb", move_only=True),
    ])

    # 5. Curved Suspension Bridge walkable sagging slabs (9 smooth segments along x in [3.8, 15.7], z in [1.05, 3.35])
    sb_x0, sb_span = 3.8, 11.9
    sb_segs = 9
    for si in range(sb_segs):
        u0 = si / sb_segs
        u1 = (si + 1) / sb_segs
        um = 0.5 * (u0 + u1)
        sag = -0.36 * (4.0 * um * (1.0 - um))
        top_y = RING_Y + sag
        slab = _box(sb_x0 + u0 * sb_span, sb_x0 + u1 * sb_span, top_y - 0.24, top_y, 1.05, 3.35, "suspension_bridge")
        walkable_slabs.append(slab)
        boxes.append({**slab, "tag": "suspension_bridge_slab"})
    # Move-only side rope curbs on suspension bridge
    boxes.extend([
        _box(4.0, 15.5, RING_Y - 0.36, RING_Y + 0.72, 0.96, 1.14, "bridge_curb", move_only=True),
        _box(4.0, 15.5, RING_Y - 0.36, RING_Y + 0.72, 3.26, 3.44, "bridge_curb", move_only=True),
    ])

    # 6. South Rock-Arch Tunnel Overpasses (walkable top at y=4.2m, clear tunnel y0=3.2m, solid north/south cliff piers!)
    for arch in lay["rockArches"]:
        # Top overpass road deck (solid ceiling at y0=3.2m, walkable top at y1=4.2m)
        deck = _box(arch["x0"], arch["x1"], arch["deckY0"], arch["deckY1"], arch["z0"], arch["z1"], "south_arch_deck")
        walkable_slabs.append(deck)
        boxes.append({**deck, "tag": "south_arch_ceiling"})
        # Solid rocky piers on North & South sides of the tunnel opening
        boxes.append(_box(arch["x0"], arch["x1"], PIT_Y, arch["deckY0"], arch["z0"], arch["tunnelZ0"], "rock_arch_pier"))
        boxes.append(_box(arch["x0"], arch["x1"], PIT_Y, arch["deckY0"], arch["tunnelZ1"], arch["z1"], "rock_arch_pier"))

    # 7. Wooden Structures: East Ravine Bridge, Pit Supply Shack, Pit SW Timber Platform
    for ws in lay["woodStructures"]:
        kind = ws["kind"]
        if kind == "bridge":
            deck = _box(ws["x0"], ws["x1"], ws["y0"], ws["y1"], ws["z0"], ws["z1"], "south_wood_bridge")
            walkable_slabs.append(deck)
            boxes.append({**deck, "tag": "south_wood_bridge_slab"})
            # Low side curbs along the ravine bridge
            boxes.append(_box(ws["x0"] - 0.08, ws["x0"] + 0.14, RING_Y, RING_Y + 0.72, ws["z0"] + 0.4, ws["z1"] - 0.4, "bridge_curb", move_only=True))
            boxes.append(_box(ws["x1"] - 0.14, ws["x1"] + 0.08, RING_Y, RING_Y + 0.72, ws["z0"] + 0.4, ws["z1"] - 0.4, "bridge_curb", move_only=True))
        elif kind == "shack":
            # Open-front supply shack in pit (West & South open, North & East walls + roof)
            boxes.append(_box(ws["x0"], ws["x1"], PIT_Y, ws["y1"], ws["z0"], ws["z0"] + 0.24, "shack_wall"))
            boxes.append(_box(ws["x1"] - 0.24, ws["x1"], PIT_Y, ws["y1"], ws["z0"], ws["z1"], "shack_wall"))
            roof = _box(ws["x0"], ws["x1"], ws["y1"] - 0.18, ws["y1"], ws["z0"], ws["z1"], "shack_roof")
            boxes.append(roof)
        elif kind == "platform":
            plat = _box(ws["x0"], ws["x1"], ws["y0"], ws["y1"], ws["z0"], ws["z1"], "pit_platform")
            walkable_slabs.append(plat)
            boxes.append({**plat, "tag": "pit_platform_body"})

    # 8. All Staircases (Auto Step-Up walkableSlabs)
    for st in lay["stairs"]:
        _emit_stair_slabs(st, walkable_slabs, boxes)

    # 9. Props & GLB Colliders (Containers, Jeeps, Watchtowers, Crates, Sandbags, Barrels)
    for obj in lay["objects"]:
        asset = obj["asset"]
        px, py, pz = obj["position"]
        yaw = float(obj.get("rotationY", 0.0))

        if asset == "desert_watchtower":
            # Walkable lookout deck at py + 4.0m
            deck = _box(px - 1.63, px + 1.63, py + 3.84, py + 4.00, pz - 1.63, pz + 1.63, "watchtower_deck")
            walkable_slabs.append(deck)
            boxes.append({**deck, "tag": "watchtower_deck"})
            # 4 corner support legs
            for sx in (-1.45, 1.45):
                for sz in (-1.45, 1.45):
                    boxes.append(_box(px + sx - 0.16, px + sx + 0.16, py, py + 6.26, pz + sz - 0.16, pz + sz + 0.16, "watchtower_leg"))
            # Waist-high parapet walls (leaving -Z ladder opening clear)
            p_y0, p_y1 = py + 4.00, py + 5.06
            boxes.append(_box(px - 1.60, px + 1.60, p_y0, p_y1, pz + 1.40, pz + 1.60, "watchtower_parapet"))
            boxes.append(_box(px - 1.60, px - 1.40, p_y0, p_y1, pz - 1.60, pz + 1.60, "watchtower_parapet"))
            boxes.append(_box(px + 1.40, px + 1.60, p_y0, p_y1, pz - 1.60, pz + 1.60, "watchtower_parapet"))
            boxes.append(_box(px - 1.60, px - 0.52, p_y0, p_y1, pz - 1.60, pz - 1.40, "watchtower_parapet"))
            boxes.append(_box(px + 0.52, px + 1.60, p_y0, p_y1, pz - 1.60, pz - 1.40, "watchtower_parapet"))
            boxes.append(_box(px - 1.98, px + 1.98, py + 6.26, py + 6.66, pz - 1.98, pz + 1.98, "watchtower_roof"))
        elif asset == "desert_jeep":
            # Rotated OBB for walkable lower tub/hood (height 1.18m <= MAX_WALKABLE_PROP_Y) + upper rollcage bullet collider
            obbs.append(_obb(px, py + 0.59, pz, 0.92, 0.59, 1.88, yaw, "desert_jeep_hood"))
            obbs.append(_obb(px, py + 1.46, pz, 0.78, 0.30, 0.55, yaw, "desert_jeep_cab", bullet_only=True))
        elif asset == "container":
            obbs.append(_obb(px, py + 1.30, pz, 3.05, 1.30, 1.22, yaw, "container"))
        elif asset == "wood_crate":
            obbs.append(_obb(px, py + 0.60, pz, 0.60, 0.60, 0.60, yaw, "wood_crate"))
        elif asset == "sandbag":
            obbs.append(_obb(px, py + 0.525, pz, 1.10, 0.525, 0.39, yaw, "sandbag"))
        elif asset == "oil_barrel":
            boxes.append(_box(px - 0.33, px + 0.33, py, py + 0.90, pz - 0.33, pz + 0.33, "oil_barrel"))
        elif asset == "barbed_wire":
            obbs.append(_obb(px, py + 0.46, pz, 1.60, 0.46, 0.42, yaw, "barbed_wire", move_only=True))
        elif asset == "desert_jersey_barrier":
            obbs.append(_obb(px, py + 0.525, pz, 1.30, 0.525, 0.34, yaw, "desert_jersey_barrier"))
        elif asset == "desert_ammo_crate":
            obbs.append(_obb(px, py + 0.46, pz, 0.61, 0.46, 0.38, yaw, "desert_ammo_crate"))
        elif asset == "desert_radar":
            boxes.append(_box(px - 1.15, px + 1.15, py, py + 4.10, pz - 1.15, pz + 1.15, "desert_radar"))

    # 10. Single-source colliders for cliff buttresses, rock clusters, rim fences, pit alcoves & cliff outposts
    for cb in lay.get("cliffButtresses", []):
        c_pos = cb["pos"]
        c_yaw = float(cb.get("rotY", 0.0))
        sx, sy, sz = [float(v) for v in cb.get("scale", (1.0, 1.0, 1.0))]
        # Core spine & asymmetric flanking shoulders matching map_desert_cliff_buttress.glb
        obbs.append(_rotated_local_obb(c_pos, c_yaw, 0.0, 4.8 * sy, -0.35 * sz, 2.75 * sx, 5.2 * sy, 2.35 * sz, "cliff_buttress"))
        obbs.append(_rotated_local_obb(c_pos, c_yaw, -2.85 * sx, 3.6 * sy, -0.25 * sz, 1.65 * sx, 4.0 * sy, 1.80 * sz, "cliff_buttress"))
        obbs.append(_rotated_local_obb(c_pos, c_yaw, 2.65 * sx, 2.6 * sy, -0.20 * sz, 1.45 * sx, 3.0 * sy, 1.65 * sz, "cliff_buttress"))

    for rc in lay.get("rockClusters", []):
        rx, raw_y, rz = [float(v) for v in rc["pos"]]
        r_yaw = float(rc.get("rotY", 0.0))
        sx, sy, sz = [float(v) for v in rc.get("scale", (1.0, 1.0, 1.0))]
        ry = min(raw_y, sample_desert_height(rx, rz)) - 0.06
        origin = (rx, ry, rz)
        main_h = 1.42 * sy
        main_tag = "desert_rock_walkable" if main_h <= 1.12 else "desert_rock_wall"
        obbs.append(_rotated_local_obb(origin, r_yaw, -0.18 * sx, main_h * 0.5, 0.0, 1.00 * sx, main_h * 0.5, 0.80 * sz, main_tag))
        wedge_h = 0.84 * sy
        wedge_tag = "desert_rock_walkable" if wedge_h <= 1.12 else "desert_rock_wall"
        obbs.append(_rotated_local_obb(origin, r_yaw, 0.76 * sx, wedge_h * 0.5, 0.28 * sz, 0.56 * sx, wedge_h * 0.5, 0.50 * sz, wedge_tag))

    for rf in lay.get("rimFences", []):
        x0, z0 = [float(v) for v in rf["p0"]]
        x1, z1 = [float(v) for v in rf["p1"]]
        dx, dz = x1 - x0, z1 - z0
        seg_len = math.hypot(dx, dz)
        if seg_len < 0.4:
            continue
        yaw_f = math.atan2(dx, dz)
        fy0 = min(sample_desert_height(x0, z0), sample_desert_height(x1, z1))
        fy1 = max(sample_desert_height(x0, z0), sample_desert_height(x1, z1)) + 1.05
        obbs.append(_obb(0.5 * (x0 + x1), 0.5 * (fy0 + fy1), 0.5 * (z0 + z1), 0.14, 0.5 * (fy1 - fy0), seg_len * 0.5 + 0.08, yaw_f, "rim_fence", move_only=True))

    for alc in lay.get("pitAlcoves", []):
        a_pos = alc["pos"]
        a_yaw = float(alc.get("rotY", 0.0))
        w = float(alc.get("width", 3.4))
        h = float(alc.get("height", 3.1))
        d = float(alc.get("depth", 1.6))
        obbs.append(_rotated_local_obb(a_pos, a_yaw, 0.0, (h - 0.45) * 0.5, -d * 0.42, (w - 0.5) * 0.5, (h - 0.45) * 0.5, d * 0.5, "pit_alcove_back"))
        obbs.append(_rotated_local_obb(a_pos, a_yaw, -w * 0.5 - 0.2, h * 0.5, -0.12, 0.475, (h + 0.2) * 0.5, (d + 0.4) * 0.5, "pit_alcove_pier"))
        obbs.append(_rotated_local_obb(a_pos, a_yaw, w * 0.5 + 0.2, h * 0.5, -0.12, 0.475, (h + 0.2) * 0.5, (d + 0.4) * 0.5, "pit_alcove_pier"))
        obbs.append(_rotated_local_obb(a_pos, a_yaw, 0.0, h + 0.32, -0.15, (w + 1.5) * 0.5, 0.575, (d + 0.55) * 0.5, "pit_alcove_brow"))

    for op in lay.get("cliffOutposts", []):
        o_pos = op["pos"]
        o_yaw = float(op.get("rotY", 0.0))
        o_len = float(op.get("walkwayLen", 12.0))
        obbs.append(_rotated_local_obb(o_pos, o_yaw, 0.0, 0.0, 0.0, o_len * 0.5, 0.14, 1.30, "cliff_outpost"))
        obbs.append(_rotated_local_obb(o_pos, o_yaw, 0.0, 1.6, -0.32, 2.25, 1.60, 1.50, "cliff_outpost"))
        col_steps = max(3, round(o_len / 3.2))
        for ci in range(col_steps):
            lx = -o_len * 0.44 + (ci / max(1, col_steps - 1)) * (o_len * 0.88) if col_steps > 1 else 0.0
            obbs.append(_rotated_local_obb(o_pos, o_yaw, lx, -2.85, 0.96, 0.20, 2.85, 0.20, "cliff_outpost"))

    return {
        "mapId": "desert",
        "bounds": lay["bounds"],
        "heightfield": lay["heightfield"],
        "boxes": boxes,
        "obbs": obbs,
        "walkableSlabs": walkable_slabs,
        "ladders": ladders,
        "spawns": lay["spawns"],
    }


def export_desert_shared_json(
    shared_maps_dir: Path,
    *,
    write_browser_module: bool = True,
) -> tuple[Path, Path]:
    """Write desert_layout.json, desert_colliders.json, and browser public/js/desert_map_data.js."""
    shared_maps_dir = Path(shared_maps_dir)
    shared_maps_dir.mkdir(parents=True, exist_ok=True)
    layout = build_desert_layout()
    colliders = build_desert_colliders(layout)

    layout_path = shared_maps_dir / "desert_layout.json"
    colliders_path = shared_maps_dir / "desert_colliders.json"
    layout_json = json.dumps(layout, separators=(",", ":"), ensure_ascii=False)
    colliders_json = json.dumps(colliders, separators=(",", ":"), ensure_ascii=False)
    layout_path.write_text(layout_json, encoding="utf-8")
    colliders_path.write_text(colliders_json, encoding="utf-8")

    if write_browser_module:
        repo_root = Path(__file__).resolve().parents[2]
        js_out = repo_root / "public" / "js" / "desert_map_data.js"
        js_out.write_text(
            "// Auto-generated by model/maps/desert_spec.py (python3 -B -m model.build --desert-only)\n"
            f"export const DESERT_LAYOUT = {layout_json};\n"
            f"export const DESERT_COLLIDERS = {colliders_json};\n",
            encoding="utf-8",
        )

    return layout_path, colliders_path
