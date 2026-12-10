"""Single source of truth for Abandoned Subway Station ("Ga Tàu Điện Bỏ Hoang" — subway, 64m x 80m).

Coordinate Convention (100% N-S symmetrical for 5v5 / 8v8 TDM & FFA):
- Right-handed Y-up, 1 unit = 1 meter.
- Sunken Track Pit (West, X in [-31, -10]): floor at y = 0.0m (gravel ballast & steel rails).
- Main Station Platform & Service Corridor (X in [-10, +31]): elevated deck at y = 1.10m (platform slab).
- Train West Roof: y = 4.10m; Elevated Steel Truss Catwalk: y = 5.10m; Ceiling: y = 9.50m.
- North (-Z): Team A spawn concourse at Z in [-38, -32] (facing South +Z, yaw = pi).
- South (+Z): Team B spawn concourse at Z in [+32, +38] (facing North -Z, yaw = 0).
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

PLATFORM_Y = 1.10
TRAIN_FLOOR_Y = 1.05
TRAIN_ROOF_Y = 4.10
CATWALK_Y = 5.10
CEILING_Y = 9.50

SUBWAY_BOUNDS = {
    "minX": -31.0,
    "maxX": 31.0,
    "minZ": -40.0,
    "maxZ": 40.0,
    "wallHeight": CEILING_Y,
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


def _add_stairs_along_z(
    boxes: list[dict[str, Any]],
    walkable_slabs: list[dict[str, Any]],
    x0: float,
    x1: float,
    z_start: float,
    z_end: float,
    y_start: float,
    y_end: float,
    steps: int,
    tag: str,
) -> None:
    """Create stepped climbable stair boxes & walkable slabs from (z_start, y_start) to (z_end, y_end)."""
    dz = (z_end - z_start) / steps
    dy = (y_end - y_start) / steps
    for i in range(steps):
        za = z_start + i * dz
        zb = z_start + (i + 1) * dz
        ya = y_start + i * dy
        yb = y_start + (i + 1) * dy
        slab = _box(x0, x1, max(0.0, ya - 0.18), yb, za, zb, tag)
        boxes.append(slab)
        walkable_slabs.append(slab)


def _add_stairs_along_x(
    boxes: list[dict[str, Any]],
    walkable_slabs: list[dict[str, Any]],
    x_start: float,
    x_end: float,
    z0: float,
    z1: float,
    y_start: float,
    y_end: float,
    steps: int,
    tag: str,
) -> None:
    dx = (x_end - x_start) / steps
    dy = (y_end - y_start) / steps
    for i in range(steps):
        xa = x_start + i * dx
        xb = x_start + (i + 1) * dx
        ya = y_start + i * dy
        yb = y_start + (i + 1) * dy
        slab = _box(xa, xb, max(0.0, ya - 0.18), yb, z0, z1, tag)
        boxes.append(slab)
        walkable_slabs.append(slab)


def build_subway_layout() -> dict[str, Any]:
    """Declarative symmetrical layout for Abandoned Subway Station."""
    # Tiled structural columns along Mid Concourse (FPS-MID.png)
    columns = []
    for cx in (-8.6, 4.2, 13.4):
        for cz in (-28.0, -16.0, -6.5, 6.5, 16.0, 28.0):
            columns.append({"x": cx, "z": cz, "w": 1.05, "d": 1.05, "emergencyLight": abs(cz) in (6.5, 16.0)})

    # Turnstiles row on Mid-Right (FPS-MID.png)
    turnstiles = [
        {"x": tx, "z": tz}
        for tz in (-2.4, 2.4)
        for tx in (6.4, 8.2, 10.0, 11.8)
    ]

    # Metal waiting benches & luggage carts
    benches = [
        {"x": 1.2, "z": -5.4, "yaw": 0.0},
        {"x": 1.2, "z": 5.4, "yaw": math.pi},
        {"x": -5.4, "z": -16.5, "yaw": math.pi * 0.5},
        {"x": -5.4, "z": 16.5, "yaw": math.pi * 0.5},
    ]
    carts = [
        {"x": -7.2, "z": -10.5, "yaw": 0.32},
        {"x": -7.2, "z": 10.5, "yaw": -0.32},
        {"x": -4.0, "z": -23.0, "yaw": 0.15},
        {"x": -4.0, "z": 23.0, "yaw": -0.15},
    ]
    crates = [
        # Mid concourse tactical crates
        {"x": -3.2, "z": -1.8, "y": PLATFORM_Y, "w": 1.35, "h": 1.05, "d": 1.15},
        {"x": -3.2, "z": 1.8, "y": PLATFORM_Y, "w": 1.35, "h": 1.05, "d": 1.15},
        {"x": -1.8, "z": -14.0, "y": PLATFORM_Y, "w": 1.50, "h": 1.15, "d": 1.20},
        {"x": -1.8, "z": 14.0, "y": PLATFORM_Y, "w": 1.50, "h": 1.15, "d": 1.20},
        # Train West roof tactical crates (FPS-LEFT.png)
        {"x": -24.0, "z": -7.5, "y": TRAIN_ROOF_Y, "w": 1.40, "h": 0.95, "d": 1.25},
        {"x": -24.0, "z": 7.5, "y": TRAIN_ROOF_Y, "w": 1.40, "h": 0.95, "d": 1.25},
        # Service corridor crates
        {"x": 27.5, "z": -8.5, "y": PLATFORM_Y, "w": 1.30, "h": 1.15, "d": 1.20},
        {"x": 27.5, "z": 8.5, "y": PLATFORM_Y, "w": 1.30, "h": 1.15, "d": 1.20},
    ]

    # Electrical cabinets along Right Service Corridor (FPS-RIGHT.png)
    cabinets = [
        {"x": 15.2, "z": -13.0, "yaw": math.pi * 0.5},
        {"x": 15.2, "z": -4.8, "yaw": math.pi * 0.5},
        {"x": 15.2, "z": 4.8, "yaw": math.pi * 0.5},
        {"x": 15.2, "z": 13.0, "yaw": math.pi * 0.5},
        {"x": 29.8, "z": -14.5, "yaw": -math.pi * 0.5},
        {"x": 29.8, "z": -5.5, "yaw": -math.pi * 0.5},
        {"x": 29.8, "z": 5.5, "yaw": -math.pi * 0.5},
        {"x": 29.8, "z": 14.5, "yaw": -math.pi * 0.5},
    ]

    # Symmetrical Spawns (all on main platform y = PLATFORM_Y)
    spawns_a = [
        {"x": -5.5, "y": PLATFORM_Y, "z": -35.5, "yaw": math.pi},
        {"x": -1.5, "y": PLATFORM_Y, "z": -36.5, "yaw": math.pi},
        {"x": 2.5, "y": PLATFORM_Y, "z": -36.5, "yaw": math.pi},
        {"x": 6.5, "y": PLATFORM_Y, "z": -35.5, "yaw": math.pi},
        {"x": 10.5, "y": PLATFORM_Y, "z": -35.0, "yaw": math.pi},
        {"x": 18.0, "y": PLATFORM_Y, "z": -34.5, "yaw": math.pi},
        {"x": 23.0, "y": PLATFORM_Y, "z": -34.5, "yaw": math.pi},
        {"x": -8.0, "y": PLATFORM_Y, "z": -33.0, "yaw": math.pi},
    ]
    spawns_b = [
        {"x": -5.5, "y": PLATFORM_Y, "z": 35.5, "yaw": 0.0},
        {"x": -1.5, "y": PLATFORM_Y, "z": 36.5, "yaw": 0.0},
        {"x": 2.5, "y": PLATFORM_Y, "z": 36.5, "yaw": 0.0},
        {"x": 6.5, "y": PLATFORM_Y, "z": 35.5, "yaw": 0.0},
        {"x": 10.5, "y": PLATFORM_Y, "z": 35.0, "yaw": 0.0},
        {"x": 18.0, "y": PLATFORM_Y, "z": 34.5, "yaw": 0.0},
        {"x": 23.0, "y": PLATFORM_Y, "z": 34.5, "yaw": 0.0},
        {"x": -8.0, "y": PLATFORM_Y, "z": 33.0, "yaw": 0.0},
    ]
    spawns_ffa = [
        {"x": -4.0, "y": PLATFORM_Y, "z": -35.0, "yaw": math.pi},
        {"x": 6.0, "y": PLATFORM_Y, "z": -35.0, "yaw": math.pi},
        {"x": -4.0, "y": PLATFORM_Y, "z": 35.0, "yaw": 0.0},
        {"x": 6.0, "y": PLATFORM_Y, "z": 35.0, "yaw": 0.0},
        {"x": 21.5, "y": PLATFORM_Y, "z": -24.0, "yaw": math.pi},
        {"x": 21.5, "y": PLATFORM_Y, "z": 24.0, "yaw": 0.0},
        {"x": -20.0, "y": 0.0, "z": -12.0, "yaw": math.pi},
        {"x": -20.0, "y": 0.0, "z": 12.0, "yaw": 0.0},
        {"x": -24.0, "y": TRAIN_FLOOR_Y, "z": 0.0, "yaw": -math.pi * 0.5},
        {"x": 0.0, "y": CATWALK_Y, "z": 0.0, "yaw": 0.0},
        {"x": -6.0, "y": PLATFORM_Y, "z": -20.0, "yaw": math.pi},
        {"x": -6.0, "y": PLATFORM_Y, "z": 20.0, "yaw": 0.0},
    ]

    return {
        "mapId": "subway",
        "bounds": SUBWAY_BOUNDS,
        "platformY": PLATFORM_Y,
        "trainFloorY": TRAIN_FLOOR_Y,
        "trainRoofY": TRAIN_ROOF_Y,
        "catwalkY": CATWALK_Y,
        "ceilingY": CEILING_Y,
        "columns": columns,
        "turnstiles": turnstiles,
        "benches": benches,
        "carts": carts,
        "crates": crates,
        "cabinets": cabinets,
        "skylights": [
            {"x": 5.5, "z": -4.0, "w": 8.0, "d": 7.5},
            {"x": -19.5, "z": 3.0, "w": 9.5, "d": 8.5},
        ],
        "spawns": {
            "A": spawns_a,
            "B": spawns_b,
            "FFA": spawns_ffa,
        },
    }


def build_subway_colliders(layout: dict[str, Any] | None = None) -> dict[str, Any]:
    if layout is None:
        layout = build_subway_layout()

    boxes: list[dict[str, Any]] = []
    obbs: list[dict[str, Any]] = []
    walkable_slabs: list[dict[str, Any]] = []
    ladders: list[dict[str, Any]] = []

    # 1. Outer perimeter concrete walls
    boxes.extend([
        _box(-31.8, 31.8, 0.0, CEILING_Y, -40.8, -40.0, "subway_perimeter"),
        _box(-31.8, 31.8, 0.0, CEILING_Y, 40.0, 40.8, "subway_perimeter"),
        _box(-31.8, -31.0, 0.0, CEILING_Y, -40.0, 40.0, "subway_perimeter"),
        _box(31.0, 31.8, 0.0, CEILING_Y, -40.0, 40.0, "subway_perimeter"),
    ])

    # 2. Main Station Platform & Right Service Corridor Slab (X in [-10.0, +31.0], Y in [0, 1.10])
    # North & South ends also bridge over the West tracks so spawns have clean circulation
    main_plat = _box(-10.0, 31.0, 0.0, PLATFORM_Y, -40.0, 40.0, "subway_platform")
    boxes.append(main_plat)
    walkable_slabs.append(main_plat)

    # Stepped ramps connecting Track Pit (y=0.0) <-> Main Platform (y=1.10) at Z=-26 and Z=+26
    _add_stairs_along_x(boxes, walkable_slabs, -12.6, -10.0, -28.0, -24.5, 0.0, PLATFORM_Y, 5, "subway_track_step")
    _add_stairs_along_x(boxes, walkable_slabs, -12.6, -10.0, 24.5, 28.0, 0.0, PLATFORM_Y, 5, "subway_track_step")
    # Mid platform climb-up steps from track pit
    _add_stairs_along_x(boxes, walkable_slabs, -12.2, -10.0, -4.5, -1.5, 0.0, PLATFORM_Y, 5, "subway_track_step")
    _add_stairs_along_x(boxes, walkable_slabs, -12.2, -10.0, 1.5, 4.5, 0.0, PLATFORM_Y, 5, "subway_track_step")

    # 3. WEST LANE (FPS-LEFT.png): Train West (Walk-through interior + Roof + Wooden Ramp + Ladder)
    # Train West spans X in [-25.6, -22.4], Z in [-18.0, +18.0]
    tw_floor = _box(-25.6, -22.4, 0.0, TRAIN_FLOOR_Y, -18.0, 18.0, "train_west_floor")
    boxes.append(tw_floor)
    walkable_slabs.append(tw_floor)
    tw_roof = _box(-25.6, -22.4, TRAIN_ROOF_Y - 0.25, TRAIN_ROOF_Y, -18.0, 18.0, "train_west_roof")
    boxes.append(tw_roof)
    walkable_slabs.append(tw_roof)
    # Train West front/rear end caps (solid)
    boxes.append(_box(-25.6, -22.4, TRAIN_FLOOR_Y, TRAIN_ROOF_Y, -18.0, -17.5, "train_west_wall"))
    boxes.append(_box(-25.6, -22.4, TRAIN_FLOOR_Y, TRAIN_ROOF_Y, 17.5, 18.0, "train_west_wall"))
    # Train West side wall segments leaving 3 wide open sliding doorways at Z in [-11.5,-9.3], [-1.1,+1.1], [+9.3,+11.5]
    side_z_segs = [(-17.5, -11.5), (-9.3, -1.1), (1.1, 9.3), (11.5, 17.5)]
    for za, zb in side_z_segs:
        for wx0, wx1 in ((-25.6, -25.35), (-22.65, -22.4)):
            # Lower solid hull + upper header, with shoot-through windows in [2.15, 3.25]
            boxes.append(_box(wx0, wx1, TRAIN_FLOOR_Y, 2.15, za, zb, "train_west_wall"))
            boxes.append(_box(wx0, wx1, 3.25, TRAIN_ROOF_Y, za, zb, "train_west_wall"))
            # Window mullion posts at segment ends
            boxes.append(_box(wx0, wx1, 2.15, 3.25, za, za + 0.35, "train_west_wall"))
            boxes.append(_box(wx0, wx1, 2.15, 3.25, zb - 0.35, zb, "train_west_wall"))
    # Small boarding steps on East side of Train West doorways so players step in smoothly from ballast
    for dz in (-10.4, 0.0, 10.4):
        _add_stairs_along_x(boxes, walkable_slabs, -21.0, -22.4, dz - 1.0, dz + 1.0, 0.0, TRAIN_FLOOR_Y, 4, "train_board_step")

    # Wooden ramp plank & ladder connecting Train West roof (y=4.10) <-> Catwalk (y=5.10) & Track Pit
    _add_stairs_along_x(boxes, walkable_slabs, -22.4, -19.2, -2.2, 2.2, TRAIN_ROOF_Y, CATWALK_Y, 5, "train_roof_ramp")
    ladders.append({
        "id": "subway_train_west_ladder_n",
        "x": -22.15,
        "z": -14.2,
        "minY": 0.0,
        "maxY": TRAIN_ROOF_Y,
        "radius": 0.72,
        "normalX": 1.0,
        "normalZ": 0.0,
        "exitX": -23.4,
        "exitZ": -14.2,
    })
    ladders.append({
        "id": "subway_train_west_ladder_s",
        "x": -22.15,
        "z": 14.2,
        "minY": 0.0,
        "maxY": TRAIN_ROOF_Y,
        "radius": 0.72,
        "normalX": 1.0,
        "normalZ": 0.0,
        "exitX": -23.4,
        "exitZ": 14.2,
    })

    # Train East (parked North & South with glowing headlights, solid hull + walkable roof)
    for tz0, tz1 in ((-31.0, -14.5), (14.5, 31.0)):
        te_body = _box(-17.1, -13.9, 0.0, TRAIN_ROOF_Y, tz0, tz1, "train_east_body")
        boxes.append(te_body)
        walkable_slabs.append(te_body)

    # 4. MID CONCOURSE (FPS-MID.png): Columns, Central Broken-Glass Ticket Booth, Turnstiles, Elevated Catwalk
    for col in layout["columns"]:
        hw = col["w"] * 0.5
        hd = col["d"] * 0.5
        boxes.append(_box(col["x"] - hw, col["x"] + hw, PLATFORM_Y, CEILING_Y, col["z"] - hd, col["z"] + hd, "subway_column"))

    # Central Glass Ticket Booth: X in [-1.2, +3.0], Z in [-3.0, +3.0]
    # Solid lower counter (y in [1.10, 2.25]), upper roof cap (y in [3.55, 3.95]), 4 slim corner posts
    # Upper glass band (y in [2.25, 3.55]) is OPEN to bullets (broken glass!) and blocks walking via moveOnly
    boxes.append(_box(-1.2, 3.0, PLATFORM_Y, 2.25, -3.0, 3.0, "ticket_booth_base"))
    boxes.append(_box(-1.2, 3.0, 3.55, 3.95, -3.0, 3.0, "ticket_booth_roof"))
    boxes.append(_box(-1.2, 3.0, 2.25, 3.55, -3.0, 3.0, "ticket_booth_glass", move_only=True))
    for cx in (-1.2, 2.82):
        for cz in (-3.0, 2.82):
            boxes.append(_box(cx, cx + 0.18, 2.25, 3.55, cz, cz + 0.18, "ticket_booth_post"))

    # Turnstiles (waist-high cover with gaps between units)
    for ts in layout["turnstiles"]:
        boxes.append(_box(ts["x"] - 0.34, ts["x"] + 0.34, PLATFORM_Y, PLATFORM_Y + 1.05, ts["z"] - 0.52, ts["z"] + 0.52, "subway_turnstile"))

    # Elevated Steel Truss Catwalk (y = 5.10m) spanning X in [-19.2, +13.5], Z in [-2.6, +2.6]
    catwalk = _box(-19.2, 13.5, CATWALK_Y - 0.35, CATWALK_Y, -2.6, 2.6, "subway_catwalk")
    boxes.append(catwalk)
    walkable_slabs.append(catwalk)
    # Catwalk shattered glass railings (moveOnly above waist so bullets shoot cleanly through/over)
    for rz in (-2.6, 2.48):
        boxes.append(_box(-19.2, 13.5, CATWALK_Y, CATWALK_Y + 1.10, rz, rz + 0.12, "catwalk_railing", move_only=True))

    # Dual staircases up to Catwalk on West-Mid (X in [-9.6, -7.4]) and East-Mid (X in [11.2, 13.2])
    _add_stairs_along_z(boxes, walkable_slabs, -9.6, -7.4, -10.6, -2.6, PLATFORM_Y, CATWALK_Y, 14, "subway_catwalk_stair")
    _add_stairs_along_z(boxes, walkable_slabs, -9.6, -7.4, 10.6, 2.6, PLATFORM_Y, CATWALK_Y, 14, "subway_catwalk_stair")
    _add_stairs_along_z(boxes, walkable_slabs, 11.2, 13.2, -10.6, -2.6, PLATFORM_Y, CATWALK_Y, 14, "subway_catwalk_stair")
    _add_stairs_along_z(boxes, walkable_slabs, 11.2, 13.2, 10.6, 2.6, PLATFORM_Y, CATWALK_Y, 14, "subway_catwalk_stair")

    # 5. RIGHT LANE (FPS-RIGHT.png): Partition Wall (X = 14.0) with 4 Doorways + Half-Open Rolling Shutter at Z = 0
    # Solid segments along X in [13.7, 14.4], leaving doorways at Z in [-24,-20], [-11,-7], [7,11], [20,24]
    part_segs = [(-40.0, -24.0), (-20.0, -11.0), (-7.0, 7.0), (11.0, 20.0), (24.0, 40.0)]
    for za, zb in part_segs:
        boxes.append(_box(13.7, 14.4, PLATFORM_Y, CEILING_Y, za, zb, "subway_corridor_wall"))
    # Doorway headers above y = 4.2m
    for za, zb in ((-24.0, -20.0), (-11.0, -7.0), (7.0, 11.0), (20.0, 24.0)):
        boxes.append(_box(13.7, 14.4, 4.2, CEILING_Y, za, zb, "subway_corridor_wall"))

    # Half-open Rusted Rolling Shutter Door across Right Service Corridor at Z = 0 (X in [14.4, 31.0])
    # Side wall jambs on left & right of shutter opening (opening X in [18.0, 26.8])
    boxes.append(_box(14.4, 18.0, PLATFORM_Y, CEILING_Y, -0.45, 0.45, "subway_shutter_frame"))
    boxes.append(_box(26.8, 31.0, PLATFORM_Y, CEILING_Y, -0.45, 0.45, "subway_shutter_frame"))
    # Rolling shutter curtain: y0 = PLATFORM_Y + 1.30 (2.40m) to CEILING_Y!
    # Leaves a 1.30m crouch/prone pass-through & peek gap underneath!
    boxes.append(_box(18.0, 26.8, PLATFORM_Y + 1.30, CEILING_Y, -0.22, 0.22, "subway_rolling_shutter"))

    # 6. Props: Benches, Crates, Electrical Cabinets
    for b in layout["benches"]:
        boxes.append(_box(b["x"] - 1.1, b["x"] + 1.1, PLATFORM_Y, PLATFORM_Y + 0.88, b["z"] - 0.36, b["z"] + 0.36, "subway_bench"))
    for cr in layout["crates"]:
        cbox = _box(cr["x"] - cr["w"] * 0.5, cr["x"] + cr["w"] * 0.5, cr["y"], cr["y"] + cr["h"], cr["z"] - cr["d"] * 0.5, cr["z"] + cr["d"] * 0.5, "subway_crate")
        boxes.append(cbox)
        walkable_slabs.append(cbox)
    for cab in layout["cabinets"]:
        boxes.append(_box(cab["x"] - 0.48, cab["x"] + 0.48, PLATFORM_Y, PLATFORM_Y + 2.15, cab["z"] - 0.65, cab["z"] + 0.65, "subway_cabinet"))

    return {
        "mapId": "subway",
        "bounds": SUBWAY_BOUNDS,
        "boxes": boxes,
        "obbs": obbs,
        "walkableSlabs": walkable_slabs,
        "ladders": ladders,
        "bvhTargets": [],
        "spawns": layout["spawns"],
    }


def export_subway_shared_json(out_dir: Path, js_out_path: Path | None = None) -> tuple[Path, Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    layout = build_subway_layout()
    colliders = build_subway_colliders(layout)
    layout_path = out_dir / "subway_layout.json"
    colliders_path = out_dir / "subway_colliders.json"
    layout_json = json.dumps(layout, indent=2, ensure_ascii=False)
    colliders_json = json.dumps(colliders, indent=2, ensure_ascii=False)
    layout_path.write_text(layout_json + "\n", encoding="utf-8")
    colliders_path.write_text(colliders_json + "\n", encoding="utf-8")

    target_js = js_out_path or (Path(__file__).resolve().parents[2] / "public" / "js" / "subway_map_data.js")
    target_js.parent.mkdir(parents=True, exist_ok=True)
    target_js.write_text(
        "// Auto-generated by model/maps/subway_spec.py from shared/maps/subway_*.json\n"
        f"export const SUBWAY_LAYOUT = {layout_json};\n"
        f"export const SUBWAY_COLLIDERS = {colliders_json};\n",
        encoding="utf-8",
    )
    return layout_path, colliders_path


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2] / "shared" / "maps"
    lp, cp = export_subway_shared_json(root)
    print(f"Exported {lp} and {cp}")

