"""Unified single-GLB builder for Abandoned Subway Station ("Ga Tàu Điện Bỏ Hoang" — subway).

Builds a high-detail, low-draw-call (~20 static material batches) 3-lane subway station
faithfully matching FPS-MID.png (Mid Concourse, Ticket Booth, Turnstiles, Steel Catwalk),
FPS-LEFT.png (Sunken Dual Tracks, Walk-Through Train + Roof Ramp, Headlight Train), and
FPS-RIGHT.png (Tiled Service Corridor, Overhead Ducts, Electrical Cabinets, Half-Open Rolling Shutter).
"""

from __future__ import annotations

from dataclasses import replace
import math
from pathlib import Path
from typing import Any

import numpy as np

from model.core import (
    GLBMaterial,
    GLBNode,
    MeshData,
    create_box,
    create_cylinder,
    merge_meshes,
    transform_mesh,
)

from .subway_spec import (
    CATWALK_Y,
    CEILING_Y,
    PLATFORM_Y,
    SUBWAY_BOUNDS,
    TRAIN_FLOOR_Y,
    TRAIN_ROOF_Y,
    build_subway_colliders,
    build_subway_layout,
    export_subway_shared_json,
)
from .subway_textures import build_subway_textures
from .unified_builder import assemble_unified_map_glb, write_maps_manifest


def _box_mesh(x0: float, x1: float, y0: float, y1: float, z0: float, z1: float, uv_tile: float = 0.5) -> MeshData:
    w = max(0.01, abs(x1 - x0))
    h = max(0.01, abs(y1 - y0))
    d = max(0.01, abs(z1 - z0))
    cx = (x0 + x1) * 0.5
    cy = (y0 + y1) * 0.5
    cz = (z0 + z1) * 0.5
    m = create_box(w, h, d)
    # World-scale UVs so tiles & concrete never stretch on long walls/floors
    if m.uvs is not None and len(m.uvs) == len(m.positions):
        pos = m.positions
        nrm = m.normals
        u = np.where(np.abs(nrm[:, 0]) > 0.5, pos[:, 2], pos[:, 0]) * uv_tile
        v = np.where(np.abs(nrm[:, 1]) > 0.5, pos[:, 2], pos[:, 1]) * uv_tile
        m = replace(m, uvs=np.stack([u, v], axis=-1).astype(np.float32))
    return transform_mesh(m, translation=(cx, cy, cz))


def _cyl_mesh(
    cx: float,
    cy: float,
    cz: float,
    radius: float,
    length: float,
    axis: str = "y",
    segments: int = 10,
) -> MeshData:
    m = create_cylinder(radius, radius, length, segments)
    if axis == "x":
        m = transform_mesh(m, rotation=(0.0, 0.0, math.pi * 0.5))
    elif axis == "z":
        m = transform_mesh(m, rotation=(math.pi * 0.5, 0.0, 0.0))
    return transform_mesh(m, translation=(cx, cy, cz))


def build_unified_subway_glb() -> bytes:
    layout = build_subway_layout()
    tex = build_subway_textures(512)

    mats: dict[str, GLBMaterial] = {
        "tile_wall": GLBMaterial(
            name="Subway_TileWall",
            color=0xFFFFFF,
            roughness=0.72,
            metalness=0.05,
            base_color_png=tex.tile_albedo,
            normal_png=tex.tile_normal,
            metallic_roughness_png=tex.tile_mr,
        ),
        "concrete_floor": GLBMaterial(
            name="Subway_PlatformConcrete",
            color=0xFFFFFF,
            roughness=0.76,
            metalness=0.04,
            base_color_png=tex.concrete_albedo,
            normal_png=tex.concrete_normal,
            metallic_roughness_png=tex.concrete_mr,
        ),
        "raw_concrete": GLBMaterial(
            name="Subway_RawConcrete",
            color=0xF2EFEA,
            roughness=0.88,
            metalness=0.02,
            base_color_png=tex.raw_concrete_albedo,
            normal_png=tex.concrete_normal,
        ),
        "tactile_yellow": GLBMaterial(
            name="Subway_TactileYellow",
            color=0xFFFFFF,
            roughness=0.78,
            metalness=0.02,
            base_color_png=tex.tactile_albedo,
        ),
        "train_steel": GLBMaterial(
            name="Subway_TrainSteel",
            color=0xFFFFFF,
            roughness=0.42,
            metalness=0.75,
            base_color_png=tex.train_albedo,
            normal_png=tex.train_normal,
            metallic_roughness_png=tex.train_mr,
        ),
        "track_ballast": GLBMaterial(
            name="Subway_TrackBallast",
            color=0xFFFFFF,
            roughness=0.92,
            metalness=0.02,
            base_color_png=tex.ballast_albedo,
            normal_png=tex.ballast_normal,
        ),
        "truss_steel": GLBMaterial(
            name="Subway_TrussSteel",
            color=0xFFFFFF,
            roughness=0.62,
            metalness=0.65,
            base_color_png=tex.truss_albedo,
            metallic_roughness_png=tex.truss_mr,
        ),
        "shutter_rust": GLBMaterial(
            name="Subway_RollingShutter",
            color=0xFFFFFF,
            roughness=0.58,
            metalness=0.55,
            base_color_png=tex.shutter_albedo,
            normal_png=tex.shutter_normal,
            metallic_roughness_png=tex.shutter_mr,
        ),
        "wood_plank": GLBMaterial(
            name="Subway_WoodPlank",
            color=0x7A5C40,
            roughness=0.86,
            metalness=0.02,
        ),
        "crate_olive": GLBMaterial(
            name="Subway_CrateOlive",
            color=0x4D574A,
            roughness=0.72,
            metalness=0.18,
        ),
        "cabinet_steel": GLBMaterial(
            name="Subway_CabinetSteel",
            color=0x5C6870,
            roughness=0.55,
            metalness=0.52,
        ),
        "trim_blue": GLBMaterial(
            name="Subway_TrimBlue",
            color=0x243852,
            roughness=0.42,
            metalness=0.10,
        ),
        "glass_broken": GLBMaterial(
            name="Subway_BrokenGlass",
            color=0xB8DCEB,
            opacity=0.34,
            transparent=True,
            roughness=0.12,
            metalness=0.10,
            alpha_mode="BLEND",
            double_sided=True,
        ),
        "light_white": GLBMaterial(
            name="Subway_FluorescentWhite",
            color=0xEBFAFF,
            emissive=0xDDF6FF,
            emissive_intensity=2.4,
            roughness=0.2,
            metalness=0.0,
        ),
        "light_orange": GLBMaterial(
            name="Subway_EmergencyOrange",
            color=0xFF6B2E,
            emissive=0xFF5A1F,
            emissive_intensity=2.6,
            roughness=0.2,
            metalness=0.0,
        ),
        "light_headlight": GLBMaterial(
            name="Subway_TrainHeadlight",
            color=0xFFF0C7,
            emissive=0xFFE4A0,
            emissive_intensity=3.0,
            roughness=0.15,
            metalness=0.0,
        ),
        "light_shaft": GLBMaterial(
            name="Subway_SkylightShaft",
            color=0xFFF2D1,
            opacity=0.11,
            transparent=True,
            emissive=0xFFE8B8,
            emissive_intensity=0.85,
            roughness=1.0,
            metalness=0.0,
            alpha_mode="BLEND",
            double_sided=True,
        ),
    }

    buckets: dict[str, list[MeshData]] = {k: [] for k in mats}

    def add(bucket: str, mesh: MeshData) -> None:
        buckets[bucket].append(mesh)

    # ===== 1. FLOORS, TRACK BALLAST & PLATFORM =====
    # Track pit floor (y = 0.0)
    add("track_ballast", _box_mesh(-31.2, -9.8, -0.25, 0.0, -40.2, 40.2, uv_tile=0.28))
    # 4 Steel Rails running along both tracks (West track X=-24.0, East track X=-15.5)
    for tx in (-24.0, -15.5):
        for rx in (-0.72, 0.72):
            add("truss_steel", _box_mesh(tx + rx - 0.05, tx + rx + 0.05, 0.0, 0.14, -40.0, 40.0, uv_tile=0.5))

    # Main Station Platform & Right Corridor Slab (y = 1.10)
    add("concrete_floor", _box_mesh(-10.0, 31.2, 0.0, PLATFORM_Y, -40.2, 40.2, uv_tile=0.22))
    # Yellow Tactile Warning Strip along platform edge (FPS-MID.png & FPS-LEFT.png)
    add("tactile_yellow", _box_mesh(-10.0, -9.15, PLATFORM_Y, PLATFORM_Y + 0.025, -40.0, 40.0, uv_tile=0.9))
    # Dark vertical platform lip face under tactile edge
    add("raw_concrete", _box_mesh(-10.12, -9.98, 0.0, PLATFORM_Y, -40.0, 40.0, uv_tile=0.4))

    # Floor drainage grates in Right Service Corridor (FPS-RIGHT.png)
    add("truss_steel", _box_mesh(22.1, 22.8, PLATFORM_Y, PLATFORM_Y + 0.02, -38.0, 38.0, uv_tile=0.8))
    add("truss_steel", _box_mesh(14.5, 30.8, PLATFORM_Y, PLATFORM_Y + 0.02, -8.35, -7.65, uv_tile=0.8))
    add("truss_steel", _box_mesh(14.5, 30.8, PLATFORM_Y, PLATFORM_Y + 0.02, 7.65, 8.35, uv_tile=0.8))

    # Stepped access ramps between Track Pit & Main Platform
    for z0, z1 in ((-28.0, -24.5), (24.5, 28.0), (-4.5, -1.5), (1.5, 4.5)):
        for s in range(5):
            xa = -12.4 + s * 0.48
            xb = xa + 0.48
            yb = (s + 1) * (PLATFORM_Y / 5.0)
            add("raw_concrete", _box_mesh(xa, xb, 0.0, yb, z0, z1, uv_tile=0.4))

    # ===== 2. OUTER WALLS, CEILING BEAMS & 2 COLLAPSED SKYLIGHTS =====
    # Perimeter walls (lower tiled band + blue trim + upper raw concrete)
    for x0, x1, z0, z1 in (
        (-31.6, 31.6, -40.6, -40.0),
        (-31.6, 31.6, 40.0, 40.6),
        (-31.6, -31.0, -40.0, 40.0),
        (31.0, 31.6, -40.0, 40.0),
    ):
        add("tile_wall", _box_mesh(x0, x1, 0.0, 4.6, z0, z1, uv_tile=0.38))
        add("trim_blue", _box_mesh(x0, x1, 4.6, 4.95, z0, z1, uv_tile=0.5))
        add("raw_concrete", _box_mesh(x0, x1, 4.95, CEILING_Y, z0, z1, uv_tile=0.25))

    # Ceiling slabs leaving 2 collapsed skylight holes open to daylight:
    # Hole 1 (Mid): X in [1.5, 9.5], Z in [-8.0, 0.0] | Hole 2 (Left Tracks): X in [-24.5, -15.0], Z in [-1.5, 7.0]
    add("raw_concrete", _box_mesh(-31.6, 31.6, CEILING_Y, CEILING_Y + 0.45, -40.6, -8.0, uv_tile=0.18))
    add("raw_concrete", _box_mesh(-31.6, 31.6, CEILING_Y, CEILING_Y + 0.45, 7.0, 40.6, uv_tile=0.18))
    add("raw_concrete", _box_mesh(-31.6, -24.5, CEILING_Y, CEILING_Y + 0.45, -8.0, 7.0, uv_tile=0.18))
    add("raw_concrete", _box_mesh(-15.0, 1.5, CEILING_Y, CEILING_Y + 0.45, -8.0, 7.0, uv_tile=0.18))
    add("raw_concrete", _box_mesh(9.5, 31.6, CEILING_Y, CEILING_Y + 0.45, -8.0, 7.0, uv_tile=0.18))
    add("raw_concrete", _box_mesh(1.5, 9.5, CEILING_Y, CEILING_Y + 0.45, 0.0, 7.0, uv_tile=0.18))
    add("raw_concrete", _box_mesh(-24.5, -15.0, CEILING_Y, CEILING_Y + 0.45, -8.0, -1.5, uv_tile=0.18))

    # Heavy concrete ceiling beams & exposed broken rebar across skylights (FPS-MID.png & FPS-LEFT.png)
    for bz in (-32.0, -22.0, -12.0, -2.5, 7.5, 17.5, 28.0):
        add("raw_concrete", _box_mesh(-31.0, 31.0, CEILING_Y - 0.65, CEILING_Y, bz - 0.35, bz + 0.35, uv_tile=0.3))
    for sk in layout["skylights"]:
        sx, sz, sw, sd = sk["x"], sk["z"], sk["w"], sk["d"]
        # Rebar rods crossing the broken ceiling opening
        for ri in range(-2, 3):
            add("truss_steel", _cyl_mesh(sx, CEILING_Y - 0.1, sz + ri * 1.1, 0.045, sw, axis="x", segments=6))
            add("truss_steel", _cyl_mesh(sx + ri * 1.2, CEILING_Y + 0.05, sz, 0.045, sd, axis="z", segments=6))
        # Bright sky backdrop patch right above the broken skylight opening
        add("light_headlight", _box_mesh(sx - sw * 0.55, sx + sw * 0.55, CEILING_Y + 0.52, CEILING_Y + 0.62, sz - sd * 0.55, sz + sd * 0.55, uv_tile=0.2))
        # Subtle volumetric daylight shaft planes angling down
        shaft = transform_mesh(
            create_box(sw * 0.72, 8.6, 0.08),
            rotation=(0.0, 0.35, -0.22),
            translation=(sx + 0.8, 5.1, sz + 0.4),
        )
        add("light_shaft", shaft)

    # ===== 3. WEST LANE: SUBWAY TRAINS (FPS-LEFT.png) =====
    # Train West (Walk-through car: X in [-25.6, -22.4], Z in [-18, +18])
    add("truss_steel", _box_mesh(-25.4, -22.6, 0.14, TRAIN_FLOOR_Y, -17.8, 17.8, uv_tile=0.4))  # Bogies & chassis
    add("concrete_floor", _box_mesh(-25.4, -22.6, TRAIN_FLOOR_Y - 0.12, TRAIN_FLOOR_Y, -17.6, 17.6, uv_tile=0.4))
    add("train_steel", _box_mesh(-25.6, -22.4, TRAIN_ROOF_Y - 0.28, TRAIN_ROOF_Y, -18.0, 18.0, uv_tile=0.3))
    # Roof AC units
    for az in (-12.5, 0.0, 12.5):
        add("truss_steel", _box_mesh(-24.8, -23.2, TRAIN_ROOF_Y, TRAIN_ROOF_Y + 0.36, az - 1.4, az + 1.4, uv_tile=0.5))
    # End caps with cab windows
    for ez0, ez1 in ((-18.0, -17.55), (17.55, 18.0)):
        add("train_steel", _box_mesh(-25.6, -22.4, TRAIN_FLOOR_Y, TRAIN_ROOF_Y, ez0, ez1, uv_tile=0.35))
    # Side walls with open doorways & open/broken windows
    side_z_segs = [(-17.55, -11.5), (-9.3, -1.1), (1.1, 9.3), (11.5, 17.55)]
    for za, zb in side_z_segs:
        for wx0, wx1 in ((-25.6, -25.38), (-22.62, -22.4)):
            add("train_steel", _box_mesh(wx0, wx1, TRAIN_FLOOR_Y, 2.15, za, zb, uv_tile=0.38))
            add("train_steel", _box_mesh(wx0, wx1, 3.25, TRAIN_ROOF_Y, za, zb, uv_tile=0.38))
            add("train_steel", _box_mesh(wx0, wx1, 2.15, 3.25, za, za + 0.35, uv_tile=0.4))
            add("train_steel", _box_mesh(wx0, wx1, 2.15, 3.25, zb - 0.35, zb, uv_tile=0.4))
        # Interior subway benches & grab poles
        add("trim_blue", _box_mesh(-25.35, -24.85, TRAIN_FLOOR_Y, TRAIN_FLOOR_Y + 0.52, za + 0.4, zb - 0.4, uv_tile=0.5))
        add("trim_blue", _box_mesh(-23.15, -22.65, TRAIN_FLOOR_Y, TRAIN_FLOOR_Y + 0.52, za + 0.4, zb - 0.4, uv_tile=0.5))
        add("truss_steel", _cyl_mesh(-24.0, (TRAIN_FLOOR_Y + TRAIN_ROOF_Y) * 0.5, (za + zb) * 0.5, 0.035, 2.8, axis="y", segments=8))

    # Boarding steps & wooden plank ramp from Train West roof to Catwalk (FPS-LEFT.png)
    for dz in (-10.4, 0.0, 10.4):
        for s in range(4):
            xa = -21.0 - s * 0.35
            add("wood_plank", _box_mesh(xa - 0.35, xa, 0.0, (s + 1) * (TRAIN_FLOOR_Y / 4.0), dz - 1.0, dz + 1.0, uv_tile=0.6))
    ramp_mesh = transform_mesh(create_box(3.5, 0.14, 3.6), rotation=(0.0, 0.0, 0.30), translation=(-20.8, 4.62, 0.0))
    add("wood_plank", ramp_mesh)
    # 2 Metal ladders up Train West side
    for lz in (-14.2, 14.2):
        for lr in (-0.28, 0.28):
            add("truss_steel", _cyl_mesh(-22.28, TRAIN_ROOF_Y * 0.5, lz + lr, 0.03, TRAIN_ROOF_Y, axis="y", segments=6))
        for ry in np.linspace(0.35, TRAIN_ROOF_Y - 0.25, 11):
            add("truss_steel", _cyl_mesh(-22.28, float(ry), lz, 0.022, 0.58, axis="z", segments=6))

    # Train East (parked North & South with glowing headlights facing Mid — FPS-LEFT.png)
    for tz0, tz1, face_z in ((-31.0, -14.5, -14.48), (14.5, 31.0, 14.48)):
        add("truss_steel", _box_mesh(-16.9, -14.1, 0.14, TRAIN_FLOOR_Y, tz0 + 0.3, tz1 - 0.3, uv_tile=0.4))
        add("train_steel", _box_mesh(-17.1, -13.9, TRAIN_FLOOR_Y, TRAIN_ROOF_Y, tz0, tz1, uv_tile=0.34))
        # Dark front windshield & glowing twin warm headlights
        add("trim_blue", _box_mesh(-16.6, -14.4, 2.35, 3.45, face_z - 0.06, face_z + 0.06, uv_tile=0.5))
        for hx in (-16.35, -14.65):
            add("light_headlight", _cyl_mesh(hx, 1.85, face_z, 0.16, 0.14, axis="z", segments=10))

    # ===== 4. MID CONCOURSE: COLUMNS, TICKET BOOTH, TURNSTILES, CATWALK (FPS-MID.png) =====
    for col in layout["columns"]:
        hw, hd = col["w"] * 0.5, col["d"] * 0.5
        cx, cz = col["x"], col["z"]
        add("tile_wall", _box_mesh(cx - hw, cx + hw, PLATFORM_Y, 4.35, cz - hd, cz + hd, uv_tile=0.45))
        add("raw_concrete", _box_mesh(cx - hw, cx + hw, 4.35, CEILING_Y, cz - hd, cz + hd, uv_tile=0.30))
        if col["emergencyLight"]:
            # Glowing vertical orange-red emergency tube lights on column sides (FPS-MID.png)
            add("light_orange", _cyl_mesh(cx - hw - 0.05, 4.2, cz, 0.055, 1.55, axis="y", segments=8))
            add("light_orange", _cyl_mesh(cx + hw + 0.05, 4.2, cz, 0.055, 1.55, axis="y", segments=8))

    # Overhead cool-white fluorescent light tubes across Concourse & Corridor
    for lx in (-4.0, 2.0, 8.8, 22.4):
        for lz in (-30.0, -20.0, -10.0, 0.0, 10.0, 20.0, 30.0):
            if 1.0 <= lx <= 10.0 and -8.5 <= lz <= 0.5:
                continue  # Inside Mid skylight hole
            add("truss_steel", _box_mesh(lx - 0.95, lx + 0.95, CEILING_Y - 0.25, CEILING_Y - 0.10, lz - 0.14, lz + 0.14, uv_tile=0.5))
            add("light_white", _box_mesh(lx - 0.88, lx + 0.88, CEILING_Y - 0.30, CEILING_Y - 0.24, lz - 0.08, lz + 0.08, uv_tile=0.5))

    # Central Glass Ticket Booth (X in [-1.2, 3.0], Z in [-3.0, 3.0])
    add("tile_wall", _box_mesh(-1.2, 3.0, PLATFORM_Y, 2.25, -3.0, 3.0, uv_tile=0.45))
    add("truss_steel", _box_mesh(-1.28, 3.08, 3.55, 3.95, -3.08, 3.08, uv_tile=0.45))
    for cx in (-1.2, 2.84):
        for cz in (-3.0, 2.84):
            add("truss_steel", _box_mesh(cx, cx + 0.16, 2.25, 3.55, cz, cz + 0.16, uv_tile=0.5))
    # Jagged broken glass remnants along bottom/top edges of booth windows
    add("glass_broken", _box_mesh(-1.18, 2.98, 2.25, 2.55, -2.98, -2.94, uv_tile=0.5))
    add("glass_broken", _box_mesh(-1.18, 2.98, 2.25, 2.55, 2.94, 2.98, uv_tile=0.5))
    add("glass_broken", _box_mesh(-1.18, -1.14, 3.25, 3.55, -2.96, 2.96, uv_tile=0.5))
    add("glass_broken", _box_mesh(2.94, 2.98, 3.25, 3.55, -2.96, 2.96, uv_tile=0.5))

    # Turnstiles (FPS-MID.png)
    for ts in layout["turnstiles"]:
        tx, tz = ts["x"], ts["z"]
        add("cabinet_steel", _box_mesh(tx - 0.28, tx + 0.28, PLATFORM_Y, PLATFORM_Y + 1.04, tz - 0.48, tz + 0.48, uv_tile=0.6))
        add("truss_steel", _box_mesh(tx - 0.30, tx + 0.30, PLATFORM_Y + 1.04, PLATFORM_Y + 1.55, tz - 0.08, tz + 0.08, uv_tile=0.6))
        add("light_orange", _box_mesh(tx - 0.10, tx + 0.10, PLATFORM_Y + 1.38, PLATFORM_Y + 1.46, tz - 0.10, tz + 0.10, uv_tile=0.5))

    # Elevated Steel Truss Catwalk (y = 5.10m, X in [-19.2, 13.5], Z in [-2.6, 2.6])
    add("truss_steel", _box_mesh(-19.2, 13.5, CATWALK_Y - 0.24, CATWALK_Y, -2.6, 2.6, uv_tile=0.4))
    # Truss bottom chord & diagonal braces underneath catwalk (FPS-MID.png)
    for rz in (-2.52, 2.52):
        add("truss_steel", _box_mesh(-19.2, 13.5, CATWALK_Y - 0.95, CATWALK_Y - 0.80, rz - 0.08, rz + 0.08, uv_tile=0.5))
        add("truss_steel", _box_mesh(-19.2, 13.5, CATWALK_Y + 1.02, CATWALK_Y + 1.12, rz - 0.05, rz + 0.05, uv_tile=0.5))
        add("glass_broken", _box_mesh(-19.2, 13.5, CATWALK_Y + 0.05, CATWALK_Y + 0.72, rz - 0.02, rz + 0.02, uv_tile=0.5))
        for bx in np.linspace(-18.5, 13.0, 14):
            add("truss_steel", _box_mesh(float(bx) - 0.06, float(bx) + 0.06, CATWALK_Y - 0.95, CATWALK_Y + 1.08, rz - 0.06, rz + 0.06, uv_tile=0.5))

    # 4 Catwalk Staircases (14 concrete/steel steps each)
    for sx0, sx1, zs, ze in (
        (-9.6, -7.4, -10.6, -2.6),
        (-9.6, -7.4, 10.6, 2.6),
        (11.2, 13.2, -10.6, -2.6),
        (11.2, 13.2, 10.6, 2.6),
    ):
        dz = (ze - zs) / 14.0
        dy = (CATWALK_Y - PLATFORM_Y) / 14.0
        for i in range(14):
            za, zb = zs + i * dz, zs + (i + 1) * dz
            ya, yb = PLATFORM_Y + i * dy, PLATFORM_Y + (i + 1) * dy
            add("raw_concrete", _box_mesh(sx0, sx1, max(PLATFORM_Y, ya - 0.25), yb, za, zb, uv_tile=0.5))

    # ===== 5. RIGHT LANE: SERVICE CORRIDOR & HALF-OPEN ROLLING SHUTTER (FPS-RIGHT.png) =====
    part_segs = [(-40.0, -24.0), (-20.0, -11.0), (-7.0, 7.0), (11.0, 20.0), (24.0, 40.0)]
    for za, zb in part_segs:
        add("tile_wall", _box_mesh(13.7, 14.4, PLATFORM_Y, 4.6, za, zb, uv_tile=0.40))
        add("trim_blue", _box_mesh(13.68, 14.42, 4.6, 4.95, za, zb, uv_tile=0.5))
        add("raw_concrete", _box_mesh(13.7, 14.4, 4.95, CEILING_Y, za, zb, uv_tile=0.3))
    for za, zb in ((-24.0, -20.0), (-11.0, -7.0), (7.0, 11.0), (20.0, 24.0)):
        add("raw_concrete", _box_mesh(13.7, 14.4, 4.2, CEILING_Y, za, zb, uv_tile=0.35))

    # Overhead HVAC air ducts & pipes running down Right Service Corridor (FPS-RIGHT.png)
    add("cabinet_steel", _box_mesh(23.5, 25.4, CEILING_Y - 1.05, CEILING_Y - 0.25, -38.0, 38.0, uv_tile=0.35))
    for px in (19.6, 20.3, 21.0):
        add("truss_steel", _cyl_mesh(px, CEILING_Y - 0.62, 0.0, 0.16, 76.0, axis="z", segments=8))

    # Half-open Rusted Rolling Shutter Door at Z = 0 (1.30m crouch-under gap!)
    add("tile_wall", _box_mesh(14.4, 18.0, PLATFORM_Y, 4.6, -0.45, 0.45, uv_tile=0.40))
    add("raw_concrete", _box_mesh(14.4, 18.0, 4.6, CEILING_Y, -0.45, 0.45, uv_tile=0.30))
    add("tile_wall", _box_mesh(26.8, 31.0, PLATFORM_Y, 4.6, -0.45, 0.45, uv_tile=0.40))
    add("raw_concrete", _box_mesh(26.8, 31.0, 4.6, CEILING_Y, -0.45, 0.45, uv_tile=0.30))
    add("shutter_rust", _box_mesh(18.0, 26.8, PLATFORM_Y + 1.30, 5.2, -0.20, 0.20, uv_tile=0.45))
    add("raw_concrete", _box_mesh(18.0, 26.8, 5.2, CEILING_Y, -0.35, 0.35, uv_tile=0.35))
    # Warm sodium light strip right behind shutter gap
    add("light_orange", _box_mesh(19.0, 25.8, PLATFORM_Y + 1.45, PLATFORM_Y + 1.60, 0.45, 0.65, uv_tile=0.5))

    # ===== 6. PROPS: BENCHES, CRATES, ELECTRICAL CABINETS =====
    for b in layout["benches"]:
        bx, bz = b["x"], b["z"]
        add("cabinet_steel", _box_mesh(bx - 1.05, bx + 1.05, PLATFORM_Y + 0.40, PLATFORM_Y + 0.48, bz - 0.32, bz + 0.32, uv_tile=0.8))
        add("cabinet_steel", _box_mesh(bx - 1.05, bx + 1.05, PLATFORM_Y + 0.48, PLATFORM_Y + 0.88, bz - 0.32, bz - 0.24, uv_tile=0.8))
        add("truss_steel", _box_mesh(bx - 0.90, bx - 0.78, PLATFORM_Y, PLATFORM_Y + 0.42, bz - 0.28, bz + 0.28, uv_tile=0.8))
        add("truss_steel", _box_mesh(bx + 0.78, bx + 0.90, PLATFORM_Y, PLATFORM_Y + 0.42, bz - 0.28, bz + 0.28, uv_tile=0.8))

    for cr in layout["crates"]:
        cx, cy, cz = cr["x"], cr["y"], cr["z"]
        hw, hd = cr["w"] * 0.5, cr["d"] * 0.5
        add("crate_olive", _box_mesh(cx - hw, cx + hw, cy, cy + cr["h"], cz - hd, cz + hd, uv_tile=0.6))

    for cab in layout["cabinets"]:
        cx, cz = cab["x"], cab["z"]
        add("cabinet_steel", _box_mesh(cx - 0.46, cx + 0.46, PLATFORM_Y, PLATFORM_Y + 2.12, cz - 0.62, cz + 0.62, uv_tile=0.6))
        add("truss_steel", _cyl_mesh(cx, 5.6, cz - 0.25, 0.045, 6.2, axis="y", segments=6))
        add("truss_steel", _cyl_mesh(cx, 5.6, cz + 0.25, 0.045, 6.2, axis="y", segments=6))

    static_nodes: list[GLBNode] = []
    for key, mesh_list in buckets.items():
        if not mesh_list:
            continue
        merged = merge_meshes(mesh_list)
        static_nodes.append(GLBNode(name=f"subway_{key}", mesh=merged, material=mats[key]))

    map_meta: dict[str, Any] = {
        "mapId": "subway",
        "version": 1,
        "bounds": SUBWAY_BOUNDS,
        "fogColor": 0x161E24,
        "fogDensity": 0.0085,
        "isRainy": False,
        "shadowLightCount": 1,
        "spawns": layout["spawns"],
        "batchStyles": {
            "additive": ["subway_light_shaft"],
            "depthWriteFalse": ["subway_light_shaft", "subway_glass_broken"],
        },
        "lights": {
            "hemi": {"sky": 0x9EC5DC, "ground": 0x4A3C32, "intensity": 0.95},
            "dir": {"color": 0xFFF0D4, "intensity": 1.15, "pos": [12.0, 28.0, -8.0], "ext": 30.0, "near": 4.0, "far": 64.0},
            "points": [
                {"id": "mid_skylight", "color": 0xFFF2D6, "intensity": 2.6, "distance": 26.0, "decay": 1.4, "pos": [5.5, 7.6, -3.5]},
                {"id": "left_skylight", "color": 0xFFEED0, "intensity": 2.6, "distance": 28.0, "decay": 1.4, "pos": [-19.5, 7.6, 3.0]},
                {"id": "mid_orange_n", "color": 0xFF6B35, "intensity": 2.1, "distance": 16.0, "decay": 1.5, "pos": [4.2, 4.2, -6.5]},
                {"id": "mid_orange_s", "color": 0xFF6B35, "intensity": 2.1, "distance": 16.0, "decay": 1.5, "pos": [4.2, 4.2, 6.5]},
                {"id": "shutter_warm_n", "color": 0xFFAA44, "intensity": 2.8, "distance": 22.0, "decay": 1.4, "pos": [22.4, 3.4, -3.2]},
                {"id": "shutter_warm_s", "color": 0xFFAA44, "intensity": 2.8, "distance": 22.0, "decay": 1.4, "pos": [22.4, 3.4, 3.2]},
                {"id": "corridor_cool_n", "color": 0xC8F0FF, "intensity": 2.2, "distance": 22.0, "decay": 1.4, "pos": [22.4, 7.2, -18.0]},
                {"id": "corridor_cool_s", "color": 0xC8F0FF, "intensity": 2.2, "distance": 22.0, "decay": 1.4, "pos": [22.4, 7.2, 18.0]},
            ],
        },
    }

    return assemble_unified_map_glb(
        map_id="subway",
        static_nodes=static_nodes,
        prototype_nodes=[],
        instanced_batches=[],
        bvh_proto_meshes={},
        bvh_instances=[],
        map_meta=map_meta,
    )


if __name__ == "__main__":
    repo = Path(__file__).resolve().parents[2]
    export_subway_shared_json(repo / "shared" / "maps")
    glb_bytes = build_unified_subway_glb()
    out_glb = repo / "model" / "dist" / "map_subway.glb"
    out_glb.parent.mkdir(parents=True, exist_ok=True)
    out_glb.write_bytes(glb_bytes)
    print(f"Built {out_glb} ({len(glb_bytes) / 1024:.1f} KB)")
    write_maps_manifest(
        repo / "model" / "dist",
        repo / "shared" / "maps",
        repo / "public" / "js" / "maps_manifest.js",
        map_ids=("military", "biolab", "desert", "harbor", "subway"),
    )
    print("Updated maps_manifest.json and public/js/maps_manifest.js with subway")
