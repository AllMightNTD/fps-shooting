"""Single source of truth for Rainy Harbor ("Bến Cảng Mưa") layout and colliders."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

MAP_SEED = 11042026

HARBOR_BOUNDS: dict[str, float] = {
    "minX": -51.5,
    "maxX": 51.5,
    "minZ": -51.5,
    "maxZ": 51.5,
    "wallHeight": 10.0,
}

# Perimeter wall definitions: (cx, cz, width_x, depth_z) matching server/spawn.js
_PERIMETER_WALLS: tuple[tuple[float, float, float, float], ...] = (
    (0.0, -52.0, 100.0, 1.0),
    (0.0, 52.0, 100.0, 1.0),
    (-52.0, 0.0, 1.0, 100.0),
    (52.0, 0.0, 1.0, 100.0),
)

_RAW_SPAWNS_A: tuple[tuple[float, float, float], ...] = (
    (-22.0, -45.0, 0.0),
    (-10.0, -46.0, 0.0),
    (4.0, -45.0, 0.0),
    (18.0, -46.0, 0.0),
    (-33.0, -43.0, -0.35),
    (33.0, -43.0, 0.35),
    (-42.0, -38.0, -0.55),
    (42.0, -38.0, 0.55),
)

_RAW_SPAWNS_B: tuple[tuple[float, float, float], ...] = (
    (-22.0, 45.0, math.pi),
    (-10.0, 46.0, math.pi),
    (4.0, 45.0, math.pi),
    (18.0, 46.0, math.pi),
    (-33.0, 43.0, math.pi + 0.35),
    (33.0, 43.0, math.pi - 0.35),
    (-42.0, 38.0, math.pi + 0.55),
    (42.0, 38.0, math.pi - 0.55),
)

_RAW_SPAWNS_FFA: tuple[tuple[float, float, float], ...] = (
    *_RAW_SPAWNS_A,
    *_RAW_SPAWNS_B,
    (-45.0, -20.0, -math.pi * 0.5),
    (-45.0, 20.0, -math.pi * 0.5),
    (45.0, -20.0, math.pi * 0.5),
    (45.0, 20.0, math.pi * 0.5),
    (-7.0, 0.0, 0.0),
    (7.0, 0.0, math.pi),
)


def _is_spawn_clear(x: float, z: float, boxes: list[dict[str, Any]], margin: float = 0.9) -> bool:
    """Match public/js/spawn_rules.js isPointClear(x, z, boxes, 0.9) for Harbor spawn generation."""
    arena_bound = 48.0
    if x < -arena_bound + margin or x > arena_bound - margin or z < -arena_bound + margin or z > arena_bound - margin:
        return False
    clear_lo, clear_hi = 0.36, 2.2
    for b in boxes:
        if b.get("bulletOnly") or b["y1"] >= 9.0:
            continue
        if b["y0"] >= clear_hi or b["y1"] <= clear_lo:
            continue
        if b["x0"] - margin <= x <= b["x1"] + margin and b["z0"] - margin <= z <= b["z1"] + margin:
            return False
    return True


def _generate_spawns(boxes: list[dict[str, Any]]) -> dict[str, list[dict[str, float]]]:
    """Match public/js/spawn_rules.js generateSpawnPoints(boxes)."""
    def nudge_clear(pt: tuple[float, float, float]) -> dict[str, float]:
        x, z, yaw = pt
        if _is_spawn_clear(x, z, boxes):
            return {"x": x, "y": 0.0, "z": z, "yaw": yaw}
        for step in range(1, 6):
            r = step * 1.5
            for k in range(8):
                ang = (k / 8.0) * math.pi * 2.0
                nx = x + math.cos(ang) * r
                nz = z + math.sin(ang) * r
                if _is_spawn_clear(nx, nz, boxes):
                    return {"x": nx, "y": 0.0, "z": nz, "yaw": yaw}
        return {"x": 0.0, "y": 0.0, "z": 0.0, "yaw": yaw}

    return {
        "A": [nudge_clear(pt) for pt in _RAW_SPAWNS_A],
        "B": [nudge_clear(pt) for pt in _RAW_SPAWNS_B],
        "FFA": [nudge_clear(pt) for pt in _RAW_SPAWNS_FFA],
    }


def _boxes_from_layout(containers: list[dict[str, Any]], walls: list[dict[str, float]]) -> list[dict[str, Any]]:
    boxes: list[dict[str, Any]] = []
    for c in containers:
        x, z, hx, hz = c["x"], c["z"], c["hx"], c["hz"]
        boxes.append({
            "x0": x - hx,
            "x1": x + hx,
            "y0": 0.0,
            "y1": 5.2 if c["stacked"] else 2.6,
            "z0": z - hz,
            "z1": z + hz,
            "tag": "container",
        })
    for w in walls:
        hw = w["w"] * 0.5
        hd = w["d"] * 0.5
        boxes.append({
            "x0": w["x"] - hw,
            "x1": w["x"] + hw,
            "y0": 0.0,
            "y1": w["h"],
            "z0": w["z"] - hd,
            "z1": w["z"] + hd,
            "tag": "perimeter",
        })
    return boxes


def build_harbor_layout(seed_init: int = MAP_SEED) -> dict[str, Any]:
    """Build deterministic Harbor layout matching server/spawn.js buildHarborMap."""
    s = seed_init

    def msr() -> float:
        nonlocal s
        s = (s * 16807) % 2147483647
        return s / 2147483647

    containers: list[dict[str, Any]] = []
    for gx in range(-3, 4):
        for gz in range(-3, 4):
            if (gx == 0 and gz == 0) or msr() < 0.42:
                continue
            x = gx * 13 + (msr() - 0.5) * 3
            z = gz * 13 + (msr() - 0.5) * 3
            rot = msr() < 0.5
            mat_idx = int(msr() * 6)
            stacked = msr() < 0.3
            hx = 1.22 if rot else 3.05
            hz = 3.05 if rot else 1.22
            containers.append({
                "x": x,
                "z": z,
                "rot": rot,
                "matIdx": mat_idx,
                "stacked": stacked,
                "hx": hx,
                "hz": hz,
            })

    walls = [
        {"x": x, "z": z, "w": w, "d": d, "h": 10.0}
        for x, z, w, d in _PERIMETER_WALLS
    ]
    boxes = _boxes_from_layout(containers, walls)

    return {
        "mapId": "harbor",
        "name": "Bến Cảng Mưa",
        "seed": seed_init,
        "bounds": dict(HARBOR_BOUNDS),
        "containers": containers,
        "walls": walls,
        "spawns": _generate_spawns(boxes),
    }


def build_harbor_colliders(seed_init: int = MAP_SEED) -> dict[str, Any]:
    """Build Harbor AABB colliders matching server/spawn.js buildHarborMap."""
    layout = build_harbor_layout(seed_init)
    return {
        "mapId": "harbor",
        "bounds": layout["bounds"],
        "boxes": _boxes_from_layout(layout["containers"], layout["walls"]),
        "obbs": [],
        "walkableSlabs": [],
        "ladders": [],
        "spawns": layout["spawns"],
    }


def export_harbor_shared_json(out_dir: Path, seed_init: int = MAP_SEED) -> tuple[Path, Path]:
    """Write harbor_layout.json and harbor_colliders.json into out_dir."""
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    layout = build_harbor_layout(seed_init)
    colliders = build_harbor_colliders(seed_init)
    layout_path = out_dir / "harbor_layout.json"
    colliders_path = out_dir / "harbor_colliders.json"
    layout_path.write_text(json.dumps(layout, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    colliders_path.write_text(json.dumps(colliders, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return layout_path, colliders_path


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2] / "shared" / "maps"
    lp, cp = export_harbor_shared_json(root)
    print(f"Exported {lp} and {cp}")
