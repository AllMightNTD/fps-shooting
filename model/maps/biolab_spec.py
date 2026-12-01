"""Single source of truth for Bio Lab 01 (Underground Bio-Research Facility, 52m x 64m) layout & colliders.

Compass & Coordinate Convention (100% N-S symmetrical for 5v5 / 8v8 TDM & FFA):
- Right-handed Y-up, 1 unit = 1 meter, main concrete floor at y = 0, ceiling at y = 8.40m.
- North (-Z): Team A spawn bay at Z in [-30, -21] (facing South +Z, yaw = pi).
- South (+Z): Team B spawn bay at Z in [+21, +30] (facing North -Z, yaw = 0).
- West  (-X): BIO LAB 01 wing (x in [-26.0, -11.5]) with cyan specimen stasis pods & CRT desks.
- East  (+X): SERVER ROOM wing (x in [+11.5, +26.0]) with glowing LED server rack clusters.
- Upper Level (y = 3.80m): Symmetrical steel-grate CATWALK bridges & balconies reached via 4 staircases.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

BIOLAB_BOUNDS = {
    "minX": -26.0,
    "maxX": 26.0,
    "minZ": -32.0,
    "maxZ": 32.0,
    "wallHeight": 8.4,
}

# Prop local AABB half-extents (before rotation) aligned to biolab_assets.py meshes
BIOLAB_PROP_DIMS: dict[str, tuple[float, float, float]] = {
    "bio_stasis_pod": (1.16, 1.16, 3.20),
    "bio_server_rack": (0.96, 0.96, 2.42),
    "bio_desk_crt": (1.72, 0.86, 1.24),
    "bio_pelican_case": (1.28, 0.84, 0.62),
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


def _rot_box(
    px: float,
    py: float,
    pz: float,
    w: float,
    d: float,
    h: float,
    yaw: float,
    tag: str,
) -> dict[str, Any]:
    hx, hz, hy = w * 0.5, d * 0.5, h * 0.5
    c = abs(math.cos(yaw))
    s = abs(math.sin(yaw))
    whx = hx * c + hz * s
    whz = hx * s + hz * c
    return _box(px - whx, px + whx, py, py + h, pz - whz, pz + whz, tag)


def build_biolab_layout() -> dict[str, Any]:
    """Return full declarative architectural + prop layout for Bio Lab 01."""
    spawns_a = [
        {"x": -3.2, "y": 0.0, "z": -28.0, "yaw": round(math.pi, 6)},
        {"x": -1.6, "y": 0.0, "z": -28.5, "yaw": round(math.pi, 6)},
        {"x": 0.0, "y": 0.0, "z": -28.0, "yaw": round(math.pi, 6)},
        {"x": 1.6, "y": 0.0, "z": -28.5, "yaw": round(math.pi, 6)},
        {"x": 3.2, "y": 0.0, "z": -28.0, "yaw": round(math.pi, 6)},
        {"x": -9.2, "y": 0.0, "z": -26.5, "yaw": round(math.pi - 0.12, 6)},
        {"x": 9.2, "y": 0.0, "z": -26.5, "yaw": round(math.pi + 0.12, 6)},
        {"x": -18.5, "y": 0.0, "z": -27.2, "yaw": round(math.pi - 0.15, 6)},
        {"x": 18.5, "y": 0.0, "z": -27.2, "yaw": round(math.pi + 0.15, 6)},
    ]
    spawns_b = [
        {"x": -3.2, "y": 0.0, "z": 28.0, "yaw": 0.0},
        {"x": -1.6, "y": 0.0, "z": 28.5, "yaw": 0.0},
        {"x": 0.0, "y": 0.0, "z": 28.0, "yaw": 0.0},
        {"x": 1.6, "y": 0.0, "z": 28.5, "yaw": 0.0},
        {"x": 3.2, "y": 0.0, "z": 28.0, "yaw": 0.0},
        {"x": -9.2, "y": 0.0, "z": 26.5, "yaw": 0.12},
        {"x": 9.2, "y": 0.0, "z": 26.5, "yaw": -0.12},
        {"x": -18.5, "y": 0.0, "z": 27.2, "yaw": 0.15},
        {"x": 18.5, "y": 0.0, "z": 27.2, "yaw": -0.15},
    ]
    spawns_ffa = [
        {"x": 0.0, "y": 0.0, "z": -27.5, "yaw": round(math.pi, 6)},
        {"x": 0.0, "y": 0.0, "z": 27.5, "yaw": 0.0},
        {"x": -18.5, "y": 0.0, "z": -22.5, "yaw": round(math.pi - 0.25, 6)},
        {"x": 18.5, "y": 0.0, "z": 22.5, "yaw": -0.25},
        {"x": -15.5, "y": 0.0, "z": 0.0, "yaw": round(-math.pi * 0.5, 6)},
        {"x": 15.5, "y": 0.0, "z": 0.0, "yaw": round(math.pi * 0.5, 6)},
        {"x": -10.2, "y": 3.8, "z": -4.0, "yaw": round(-math.pi * 0.35, 6)},
        {"x": 10.2, "y": 3.8, "z": 4.0, "yaw": round(math.pi * 0.65, 6)},
        {"x": -18.5, "y": 0.0, "z": 22.5, "yaw": 0.25},
        {"x": 18.5, "y": 0.0, "z": -22.5, "yaw": round(-math.pi + 0.25, 6)},
    ]

    # GLB prop instances placed inside Bio Lab 01
    objects: list[dict[str, Any]] = [
        {
            "id": "bio_core_center",
            "asset": "bio_core",
            "position": [0.0, 0.0, 0.0],
            "rotationY": 0.0,
            "castShadow": True,
            "bvhCollision": True,
        },
    ]

    # 6 Industrial Bulkhead Blast Doors on West (BIO LAB 01, x=-11.5) & East (SERVER ROOM, x=+11.5) walls
    # Rotated PI/2 around Y so local 4.4m width spans along Z (z in [-2.2, +2.2]) and opening faces X!
    for side_tag, wx, rot_y in (
        ("west_lab", -11.5, math.pi * 0.5),
        ("east_srv", 11.5, -math.pi * 0.5),
    ):
        for z_tag, pz in (("n", -12.0), ("c", 0.0), ("s", 12.0)):
            objects.append({
                "id": f"door_{side_tag}_{z_tag}",
                "asset": "bio_blast_door",
                "position": [wx, 0.0, pz],
                "rotationY": round(rot_y, 6),
                "castShadow": True,
                "bvhCollision": True,
            })

    # 4 Symmetrical North & South Wing Corridor Blast Doors at z = ±17.5, x = ±18.5
    for z_tag, pz in (("n", -17.5), ("s", 17.5)):
        for x_tag, px in (("w", -18.5), ("e", 18.5)):
            objects.append({
                "id": f"wing_door_{z_tag}_{x_tag}",
                "asset": "bio_blast_door",
                "position": [px, 0.0, pz],
                "rotationY": 0.0 if pz > 0 else round(math.pi, 6),
                "castShadow": True,
                "bvhCollision": True,
            })

    # 4 Symmetrical Steel Staircases rising outward (x = ±4.6 y=0 -> x = ±9.4 y=3.80m) along z = ±10.2
    # Local bio_stair rises along +Z ([0..4.8m]).
    # rotationY = -pi/2 rotates +Z -> -X; rotationY = +pi/2 rotates +Z -> +X.
    stair_specs = [
        ("stair_nw", -4.6, -10.2, -math.pi * 0.5),
        ("stair_sw", -4.6, 10.2, -math.pi * 0.5),
        ("stair_ne", 4.6, -10.2, math.pi * 0.5),
        ("stair_se", 4.6, 10.2, math.pi * 0.5),
    ]
    for sid, sx, sz, srot in stair_specs:
        objects.append({
            "id": sid,
            "asset": "bio_stair",
            "position": [sx, 0.0, sz],
            "rotationY": round(srot, 6),
            "castShadow": True,
            "bvhCollision": True,
        })

    # BIO LAB 01 Interior (West Wing x in [-25.5, -11.8]) — glowing cyan stasis tanks + desks + cases
    for idx, pz in enumerate((-6.4, 0.0, 6.4)):
        objects.append({
            "id": f"stasis_pod_{idx}",
            "asset": "bio_stasis_pod",
            "position": [-21.8, 0.0, pz],
            "rotationY": round(math.pi * 0.5, 6),
            "castShadow": True,
            "bvhCollision": False,
        })

    # SERVER ROOM Interior (East Wing x in [+11.8, +25.5]) — twin data center rack rows with red/cyan LEDs
    rack_coords = [
        (16.8, -6.2), (16.8, -4.9),
        (16.8, 4.9), (16.8, 6.2),
        (21.6, -6.2), (21.6, -4.9),
        (21.6, -0.65), (21.6, 0.65),
        (21.6, 4.9), (21.6, 6.2),
    ]
    for idx, (rx, rz) in enumerate(rack_coords):
        objects.append({
            "id": f"server_rack_{idx}",
            "asset": "bio_server_rack",
            "position": [rx, 0.0, rz],
            "rotationY": round(-math.pi * 0.5, 6),
            "castShadow": True,
            "bvhCollision": False,
        })

    # Lab CRT Workstations (Foreground Atrium outside BIO LAB 01 & SERVER ROOM + Spawn Wings)
    desk_specs = [
        ("desk_atr_sw", -8.8, 4.4, round(math.pi * 0.58, 6)),
        ("desk_atr_nw", -8.8, -4.4, round(math.pi * 0.42, 6)),
        ("desk_atr_se", 8.8, 4.4, round(-math.pi * 0.58, 6)),
        ("desk_atr_ne", 8.8, -4.4, round(-math.pi * 0.42, 6)),
        ("desk_lab_w1", -15.6, -4.5, round(math.pi * 0.5, 6)),
        ("desk_lab_w2", -15.6, 4.5, round(math.pi * 0.5, 6)),
        ("desk_spawn_nw", -13.0, -22.8, 0.0),
        ("desk_spawn_sw", -13.0, 22.8, round(math.pi, 6)),
    ]
    for did, dx, dz, drot in desk_specs:
        objects.append({
            "id": did,
            "asset": "bio_desk_crt",
            "position": [dx, 0.0, dz],
            "rotationY": drot,
            "castShadow": True,
            "bvhCollision": False,
        })

    # Olive Tactical Pelican Gear Cases (waist-high gunfight cover across Atrium, Labs, Server & Spawns)
    case_specs = [
        ("case_atr_sw1", -7.1, 6.0, -0.35),
        ("case_atr_sw2", -4.8, 12.8, 0.22),
        ("case_atr_nw1", -7.1, -6.0, 0.35),
        ("case_atr_nw2", -4.8, -12.8, -0.22),
        ("case_atr_se1", 7.1, 6.0, 0.35),
        ("case_atr_se2", 4.8, 12.8, -0.22),
        ("case_atr_ne1", 7.1, -6.0, -0.35),
        ("case_atr_ne2", 4.8, -12.8, 0.22),
        ("case_mid_w", -4.0, 0.0, round(math.pi * 0.5, 6)),
        ("case_mid_e", 4.0, 0.0, round(math.pi * 0.5, 6)),
        ("case_lab_w1", -16.2, -9.2, 0.45),
        ("case_lab_w2", -16.2, 9.2, -0.45),
        ("case_srv_e1", 15.8, -9.2, -0.40),
        ("case_srv_e2", 15.8, 9.2, 0.40),
        ("case_srv_mid", 16.8, 0.0, round(math.pi * 0.5, 6)),
        ("case_spn_a1", -4.5, -22.5, 0.0),
        ("case_spn_a2", 4.5, -22.5, 0.0),
        ("case_spn_b1", -4.5, 22.5, 0.0),
        ("case_spn_b2", 4.5, 22.5, 0.0),
        # Upper CATWALK cover crates so players elevated on catwalk have partial waist cover too!
        ("case_cat_w", -10.2, -2.5, round(math.pi * 0.5, 6)),
        ("case_cat_e", 10.2, 2.5, round(math.pi * 0.5, 6)),
    ]
    for cid, cx, cz, crot in case_specs:
        cy = 3.80 if cid.startswith("case_cat_") else 0.0
        objects.append({
            "id": cid,
            "asset": "bio_pelican_case",
            "position": [cx, cy, cz],
            "rotationY": crot,
            "castShadow": True,
            "bvhCollision": False,
        })

    # Interior Structural Concrete Wall Segments (rendered & collided symmetrically)
    wall_segments: list[dict[str, Any]] = []
    # Wing separating walls x = ±11.5 (z in [-17.5, +17.5]), leaving 3 open 3.7m portals at z=-12, 0, +12 (height 0..2.85)
    for side, wx in (("w", -11.5), ("e", 11.5)):
        for pi, (z0, z1) in enumerate(((-17.5, -13.85), (-10.15, -1.85), (1.85, 10.15), (13.85, 17.5))):
            wall_segments.append({
                "id": f"wing_{side}_pier_{pi}",
                "x0": wx - 0.26, "x1": wx + 0.26,
                "y0": 0.0, "y1": 8.4,
                "z0": z0, "z1": z1,
                "tag": "concrete_wall",
            })
        for li, (z0, z1) in enumerate(((-13.85, -10.15), (-1.85, 1.85), (10.15, 13.85))):
            wall_segments.append({
                "id": f"wing_{side}_lintel_{li}",
                "x0": wx - 0.26, "x1": wx + 0.26,
                "y0": 2.85, "y1": 8.4,
                "z0": z0, "z1": z1,
                "tag": "wall_lintel",
            })

    # North & South Spawn Dividing Bulkheads at z = ±17.5 (leaving wide Atrium arch x in [-5, +5] + Wing doors x in [±20.35, ±16.65])
    for side, wz in (("n", -17.5), ("s", 17.5)):
        for pi, (x0, x1, y1) in enumerate((
            (-26.0, -20.35, 8.4),
            (-16.65, -5.0, 8.4),
            (5.0, 16.65, 8.4),
            (20.35, 26.0, 8.4),
        )):
            wall_segments.append({
                "id": f"bulkhead_{side}_pier_{pi}",
                "x0": x0, "x1": x1,
                "y0": 0.0, "y1": y1,
                "z0": wz - 0.28, "z1": wz + 0.28,
                "tag": "concrete_wall",
            })
        # Arch & wing door lintels
        for li, (x0, x1, y0) in enumerate((
            (-20.35, -16.65, 2.85),
            (-5.0, 5.0, 4.10),
            (16.65, 20.35, 2.85),
        )):
            wall_segments.append({
                "id": f"bulkhead_{side}_lintel_{li}",
                "x0": x0, "x1": x1,
                "y0": y0, "y1": 8.4,
                "z0": wz - 0.28, "z1": wz + 0.28,
                "tag": "wall_lintel",
            })

    # Spawn Anti-Camp Baffle Walls inside North & South Bays (at z = ±24.2, x = ±2.8)
    for side, sz in (("n", -24.2), ("s", 24.2)):
        wall_segments.append({
            "id": f"baffle_{side}_center",
            "x0": -2.4, "x1": 2.4,
            "y0": 0.0, "y1": 2.45,
            "z0": sz - 0.24, "z1": sz + 0.24,
            "tag": "concrete_wall",
        })

    # Elevated 2nd-floor CATWALK Decks (y = 3.80m walkable top surface, 0.22m deck thickness)
    catwalk_decks: list[dict[str, Any]] = [
        # West & East Mezzanine Galleries linking NW<->SW and NE<->SE stairs + bridges
        {"id": "catwalk_west_gallery", "x0": -11.24, "x1": -9.00, "y0": 3.58, "y1": 3.80, "z0": -11.25, "z1": 11.25},
        {"id": "catwalk_east_gallery", "x0": 9.00, "x1": 11.24, "y0": 3.58, "y1": 3.80, "z0": -11.25, "z1": 11.25},
        # North & South Steel Grate Cross-Bridges spanning across the atrium right in front/back of Bio-Core!
        {"id": "catwalk_north_bridge", "x0": -9.00, "x1": 9.00, "y0": 3.58, "y1": 3.80, "z0": -5.15, "z1": -2.75},
        {"id": "catwalk_south_bridge", "x0": -9.00, "x1": 9.00, "y0": 3.58, "y1": 3.80, "z0": 2.75, "z1": 5.15},
    ]

    return {
        "mapId": "biolab",
        "name": "Phòng Thí Nghiệm",
        "bounds": BIOLAB_BOUNDS,
        "spawns": {"A": spawns_a, "B": spawns_b, "FFA": spawns_ffa},
        "objects": objects,
        "walls": wall_segments,
        "catwalkDecks": catwalk_decks,
        "stairs": [
            {"id": sid, "startX": sx, "endX": (-9.4 if sx < 0 else 9.4), "z": sz, "width": 2.1, "topY": 3.80}
            for sid, sx, sz, _ in stair_specs
        ],
        "signage": [
            {"id": "sign_biolab_w_c", "text": "BIO LAB 01", "pos": [-11.20, 3.14, 0.0], "rotY": round(math.pi * 0.5, 6), "w": 3.30, "h": 0.62},
            {"id": "sign_biolab_w_n", "text": "BIO LAB 01", "pos": [-11.20, 3.24, -12.0], "rotY": round(math.pi * 0.5, 6), "w": 3.55, "h": 0.70},
            {"id": "sign_biolab_w_s", "text": "BIO LAB 01", "pos": [-11.20, 3.24, 12.0], "rotY": round(math.pi * 0.5, 6), "w": 3.55, "h": 0.70},
            {"id": "sign_server_e_c", "text": "SERVER ROOM", "pos": [11.20, 3.14, 0.0], "rotY": round(-math.pi * 0.5, 6), "w": 3.50, "h": 0.62},
            {"id": "sign_server_e_n", "text": "SERVER ROOM", "pos": [11.20, 3.24, -12.0], "rotY": round(-math.pi * 0.5, 6), "w": 3.75, "h": 0.70},
            {"id": "sign_server_e_s", "text": "SERVER ROOM", "pos": [11.20, 3.24, 12.0], "rotY": round(-math.pi * 0.5, 6), "w": 3.75, "h": 0.70},
            {"id": "sign_catwalk_nw", "text": "CATWALK", "pos": [-11.20, 5.10, -5.8], "rotY": round(math.pi * 0.5, 6), "w": 2.35, "h": 0.55},
            {"id": "sign_catwalk_ne", "text": "CATWALK", "pos": [11.20, 5.10, -5.8], "rotY": round(-math.pi * 0.5, 6), "w": 2.35, "h": 0.55},
            {"id": "sign_catwalk_sw", "text": "CATWALK", "pos": [-11.20, 5.10, 5.8], "rotY": round(math.pi * 0.5, 6), "w": 2.35, "h": 0.55},
            {"id": "sign_catwalk_se", "text": "CATWALK", "pos": [11.20, 5.10, 5.8], "rotY": round(-math.pi * 0.5, 6), "w": 2.35, "h": 0.55},
        ],
    }


def build_biolab_colliders(layout: dict[str, Any] | None = None) -> dict[str, Any]:
    """Compile watertight AABB colliders, walkable 2nd-floor CATWALK slabs, and smooth 16-step stairs."""
    spec = layout or build_biolab_layout()
    boxes: list[dict[str, Any]] = []
    walkable_slabs: list[dict[str, Any]] = []
    bvh_targets: list[str] = ["bio_core_center"]

    # 1. Outer Concrete Bunker Perimeter Walls
    bx0, bx1 = BIOLAB_BOUNDS["minX"], BIOLAB_BOUNDS["maxX"]
    bz0, bz1 = BIOLAB_BOUNDS["minZ"], BIOLAB_BOUNDS["maxZ"]
    wh = BIOLAB_BOUNDS["wallHeight"]
    boxes.extend([
        _box(bx0 - 1.0, bx0, 0.0, wh + 1.0, bz0 - 1.0, bz1 + 1.0, "perimeter_wall"),
        _box(bx1, bx1 + 1.0, 0.0, wh + 1.0, bz0 - 1.0, bz1 + 1.0, "perimeter_wall"),
        _box(bx0 - 1.0, bx1 + 1.0, 0.0, wh + 1.0, bz0 - 1.0, bz0, "perimeter_wall"),
        _box(bx0 - 1.0, bx1 + 1.0, 0.0, wh + 1.0, bz1, bz1 + 1.0, "perimeter_wall"),
    ])

    # 2. Central Bio-Containment Reactor Core (player movement AABBs; exact cylinder bullets handled by BVH)
    boxes.append(_box(-2.45, 2.45, 0.0, 0.55, -2.45, 2.45, "bio_core_plinth", move_only=True))
    boxes.append(_box(-1.90, 1.90, 0.0, wh, -1.90, 1.90, "bio_core_chamber", move_only=True))

    # 3. Structural Partition Walls & Door Jambs
    for w in spec["walls"]:
        boxes.append(_box(w["x0"], w["x1"], w["y0"], w["y1"], w["z0"], w["z1"], w["tag"]))

    for obj in spec["objects"]:
        asset = obj["asset"]
        oid = obj["id"]
        px, py, pz = obj["position"]
        yaw = obj.get("rotationY", 0.0)
        if asset == "bio_blast_door":
            bvh_targets.append(oid)
            # Local blast door pillars at ±2.04 + lintel y in [2.85, 3.2] along rotated Z/X (movement proxy; bullets use BVH)
            if abs(math.cos(yaw)) < 0.3:  # Rotated +-90deg -> spans along Z
                boxes.append(_box(px - 0.30, px + 0.30, 0.0, 3.20, pz - 2.22, pz - 1.62, "door_jamb", move_only=True))
                boxes.append(_box(px - 0.30, px + 0.30, 0.0, 3.20, pz + 1.62, pz + 2.22, "door_jamb", move_only=True))
            else:
                boxes.append(_box(px - 2.22, px - 1.62, 0.0, 3.20, pz - 0.30, pz + 0.30, "door_jamb", move_only=True))
                boxes.append(_box(px + 1.62, px + 2.22, 0.0, 3.20, pz - 0.30, pz + 0.30, "door_jamb", move_only=True))
        elif asset in BIOLAB_PROP_DIMS:
            pw, pd, ph = BIOLAB_PROP_DIMS[asset]
            boxes.append(_rot_box(px, py, pz, pw, pd, ph, yaw, asset))

    # 4. Upper CATWALK Decks (walkable top at y=3.80m + solid underside so ground jumpers clamp cleanly)
    for deck in spec["catwalkDecks"]:
        walkable_slabs.append(
            _box(deck["x0"], deck["x1"], deck["y0"], deck["y1"], deck["z0"], deck["z1"], "catwalk_deck")
        )
        # Overhead underside collision box (bullets & vertical ceiling clamp handled cleanly)
        boxes.append(
            _box(deck["x0"], deck["x1"], deck["y0"], deck["y1"], deck["z0"], deck["z1"], "catwalk_deck")
        )

    # Guard knee-to-waist rails along exposed cross-bridge edges (0.75m stops accidental walking off, jump can vault!)
    for cz in (-5.15, -2.75, 2.75, 5.15):
        boxes.append(_box(-9.00, 9.00, 3.80, 4.55, cz - 0.05, cz + 0.05, "catwalk_curb", move_only=True))
    # Gallery inner edges facing atrium (with wide opening at bridges z in [-5.15,-2.75], [2.75,5.15] and stairs z in [±9.2..±11.2])
    for gx in (-9.00, 9.00):
        for gz0, gz1 in ((-9.20, -5.15), (-2.75, 2.75), (5.15, 9.20)):
            boxes.append(_box(gx - 0.05, gx + 0.05, 3.80, 4.55, gz0, gz1, "catwalk_curb", move_only=True))

    # 5. Stepped Staircase Walkable Slabs (16 steps * 0.2375m rise <= 0.44m Auto Step-Up!)
    num_steps = 16
    rise = 3.80 / num_steps
    for st in spec["stairs"]:
        sx, ex, sz, sw = st["startX"], st["endX"], st["z"], st["width"]
        dir_x = -1.0 if ex < sx else 1.0
        tread = abs(ex - sx) / num_steps
        hw_z = sw * 0.5
        for step_i in range(num_steps):
            x_a = sx + dir_x * step_i * tread
            x_b = sx + dir_x * (step_i + 1) * tread
            top_y = round((step_i + 1) * rise, 4)
            walkable_slabs.append(
                _box(x_a, x_b, max(0.0, top_y - 0.16), top_y, sz - hw_z, sz + hw_z, "catwalk_stair_step")
            )
        # Side stair stringer curbs so players walk cleanly onto stairs without slipping off sideways
        for side_z in (sz - hw_z - 0.06, sz + hw_z + 0.06):
            boxes.append(_box(sx, ex, 0.0, 4.2, side_z - 0.06, side_z + 0.06, "stair_rail", move_only=True))

    return {
        "mapId": "biolab",
        "bounds": BIOLAB_BOUNDS,
        "boxes": boxes,
        "obbs": [],
        "walkableSlabs": walkable_slabs,
        "ladders": [],
        "bvhTargets": bvh_targets,
        "spawns": spec["spawns"],
    }


def export_biolab_shared_json(out_dir: Path, js_out_path: Path | None = None) -> tuple[Path, Path]:
    """Write biolab_layout.json, biolab_colliders.json, and browser ES module fallback."""
    out_dir.mkdir(parents=True, exist_ok=True)
    layout = build_biolab_layout()
    colliders = build_biolab_colliders(layout)
    layout_path = out_dir / "biolab_layout.json"
    colliders_path = out_dir / "biolab_colliders.json"
    layout_json = json.dumps(layout, indent=2, ensure_ascii=False)
    colliders_json = json.dumps(colliders, indent=2, ensure_ascii=False)
    layout_path.write_text(layout_json + "\n", encoding="utf-8")
    colliders_path.write_text(colliders_json + "\n", encoding="utf-8")

    target_js = js_out_path or (Path(__file__).resolve().parents[2] / "public" / "js" / "biolab_map_data.js")
    target_js.parent.mkdir(parents=True, exist_ok=True)
    target_js.write_text(
        "// Auto-generated by model/maps/biolab_spec.py from shared/maps/biolab_*.json\n"
        f"export const BIOLAB_LAYOUT = {layout_json};\n"
        f"export const BIOLAB_COLLIDERS = {colliders_json};\n",
        encoding="utf-8",
    )
    return layout_path, colliders_path


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2] / "shared" / "maps"
    lp, cp = export_biolab_shared_json(root)
    print(f"Exported {lp} and {cp}")
