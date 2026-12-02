"""Procedural PBR 3D asset builders for Khu Sa Mạc (Desert Canyon Military Compound).

Produces 9 modular binary .glb assets imported directly by Three.js in public/js/desert_map.js:
  - map_desert_jeep.glb              : Open-top tactical desert 4x4 military jeep (L=3.85m, W=1.84m)
  - map_desert_watchtower.glb        : 4.0m desert timber/steel lookout tower + roof + climbable ladder
  - map_desert_catwalk_stair.glb     : 18-step 4.20m-rise steel truss catwalk staircase (Auto Step-Up)
  - map_desert_suspension_bridge.glb : 11.9m sagging plank & dual steel cable suspension bridge
  - map_desert_radar.glb             : Cliffside parabolic satellite radar dish & tripod mast
  - map_desert_cliff_buttress.glb    : Tapered asymmetrical red-sandstone canyon spur & rock ledge
  - map_desert_rock_cluster.glb      : Chiseled angular sandstone boulder & talus cluster
  - map_desert_jersey_barrier.glb    : Precast tapered military concrete Jersey barrier (L=2.60m, H=1.05m)
  - map_desert_ammo_crate.glb        : Stacked olive-drab military ammunition crates with steel clasps
  - map_desert_sandbag.glb           : Plump woven-burlap military sandbag fortification wall (1.9m x 1.02m)
"""

from __future__ import annotations

import math

import numpy as np

from model.core import (
    GLBMaterial,
    GLBNode,
    MeshData,
    bake_vertical_foot_ao,
    create_beveled_box,
    create_box,
    create_cylinder,
    create_lathe,
    create_tube_along_curve,
    extrude_shape,
    merge_meshes,
    transform_mesh,
)

from .desert_textures import DesertTextures, build_desert_textures


def _mat_wood(tex: DesertTextures, name: str = "Desert_Wood", embed: bool = False) -> GLBMaterial:
    if not embed:
        return GLBMaterial(name=name, color=0xA67D56, metalness=0.0, roughness=0.90)
    return GLBMaterial(
        name=name,
        color=0xFFFFFF,
        metalness=0.0,
        roughness=0.88,
        base_color_png=tex.wood_albedo,
        metallic_roughness_png=tex.wood_mr,
        normal_png=tex.wood_normal,
        normal_scale=1.25,
    )


def _mat_steel(tex: DesertTextures, name: str = "Desert_Steel", rough: float = 0.56, embed: bool = False) -> GLBMaterial:
    if not embed:
        return GLBMaterial(name=name, color=0x5C6066, metalness=0.72, roughness=rough)
    return GLBMaterial(
        name=name,
        color=0xFFFFFF,
        metalness=0.72,
        roughness=rough,
        base_color_png=tex.steel_albedo,
        metallic_roughness_png=tex.steel_mr,
        normal_png=tex.steel_normal,
        normal_scale=1.1,
    )


def _mat_bunker(tex: DesertTextures, name: str = "Desert_Concrete", embed: bool = False) -> GLBMaterial:
    if not embed:
        return GLBMaterial(name=name, color=0x8D887F, metalness=0.03, roughness=0.90)
    return GLBMaterial(
        name=name,
        color=0xFFFFFF,
        metalness=0.03,
        roughness=0.88,
        base_color_png=tex.bunker_albedo,
        metallic_roughness_png=tex.bunker_mr,
        normal_png=tex.bunker_normal,
        normal_scale=1.2,
    )


def _mat_rubber(name: str = "Desert_Rubber") -> GLBMaterial:
    return GLBMaterial(
        name=name,
        color=0x262422,
        metalness=0.04,
        roughness=0.88,
    )


def _mat_canvas(name: str = "Desert_Canvas") -> GLBMaterial:
    return GLBMaterial(
        name=name,
        color=0xA68D67,
        metalness=0.0,
        roughness=0.92,
    )


def _make_beam_between(
    p0: tuple[float, float, float],
    p1: tuple[float, float, float],
    thickness: float,
    depth: float | None = None,
) -> MeshData:
    """Create a box strut aligned cleanly from p0 to p1."""
    dx = p1[0] - p0[0]
    dy = p1[1] - p0[1]
    dz = p1[2] - p0[2]
    length = math.sqrt(dx * dx + dy * dy + dz * dz)
    if length < 1e-4:
        return create_box(thickness, thickness, thickness)
    cx = 0.5 * (p0[0] + p1[0])
    cy = 0.5 * (p0[1] + p1[1])
    cz = 0.5 * (p0[2] + p1[2])
    yaw = math.atan2(dx, dz)
    horiz = math.hypot(dx, dz)
    pitch = -math.atan2(dy, horiz)
    return transform_mesh(
        create_box(thickness, depth if depth is not None else thickness, length),
        translation=(cx, cy, cz),
        rotation=(pitch, yaw, 0.0),
    )


def build_desert_jeep_nodes(textures: DesertTextures | None = None) -> list[GLBNode]:
    """Build tactical desert open-top 4x4 Jeep (L=3.85m along Z, W=1.84m along X, hood y~1.18m)."""
    tex = textures or build_desert_textures()
    mat_body = GLBMaterial(
        name="DesertJeep_Body",
        color=0xFFFFFF,
        metalness=0.26,
        roughness=0.68,
        base_color_png=tex.jeep_albedo,
        metallic_roughness_png=tex.jeep_mr,
        normal_png=tex.jeep_normal,
        normal_scale=1.1,
    )
    mat_steel = _mat_steel(tex, "DesertJeep_Steel", rough=0.52)
    mat_tire = _mat_rubber("DesertJeep_Tire")
    mat_seat = _mat_canvas("DesertJeep_Seat")
    mat_glass = GLBMaterial(
        name="DesertJeep_Glass",
        color=0x9CB4BA,
        metalness=0.10,
        roughness=0.18,
        opacity=0.38,
        transparent=True,
        double_sided=True,
    )

    body_parts: list[MeshData] = [
        # Main lower tub & floor pan
        transform_mesh(create_beveled_box(1.56, 0.42, 3.55, bevel=0.03, segments=1), translation=(0.0, 0.64, 0.0)),
        # Front engine hood (walkable top at y ~ 1.18m)
        transform_mesh(create_beveled_box(1.32, 0.34, 1.24, bevel=0.04, segments=1), translation=(0.0, 1.01, -1.08)),
        # Front radiator grille fascia
        transform_mesh(create_beveled_box(1.38, 0.48, 0.14, bevel=0.02, segments=1), translation=(0.0, 0.92, -1.72)),
        # Left & right side body walls & rear quarter panels
        transform_mesh(create_beveled_box(0.14, 0.44, 1.98, bevel=0.02, segments=1), translation=(-0.74, 1.00, 0.68)),
        transform_mesh(create_beveled_box(0.14, 0.44, 1.98, bevel=0.02, segments=1), translation=(0.74, 1.00, 0.68)),
        transform_mesh(create_beveled_box(1.56, 0.46, 0.16, bevel=0.02, segments=1), translation=(0.0, 1.00, 1.66)),
        # Flared wheel fenders (front & rear)
        transform_mesh(create_box(0.28, 0.08, 0.96), translation=(-0.78, 0.92, -1.16)),
        transform_mesh(create_box(0.28, 0.08, 0.96), translation=(0.78, 0.92, -1.16)),
        transform_mesh(create_box(0.24, 0.08, 0.96), translation=(-0.79, 0.92, 1.12)),
        transform_mesh(create_box(0.24, 0.08, 0.96), translation=(0.79, 0.92, 1.12)),
        # Windshield frame
        transform_mesh(create_box(1.44, 0.08, 0.07), translation=(0.0, 1.20, -0.44), rotation=(0.18, 0.0, 0.0)),
        transform_mesh(create_box(1.44, 0.08, 0.07), translation=(0.0, 1.72, -0.34), rotation=(0.18, 0.0, 0.0)),
        transform_mesh(create_box(0.08, 0.56, 0.07), translation=(-0.68, 1.46, -0.39), rotation=(0.18, 0.0, 0.0)),
        transform_mesh(create_box(0.08, 0.56, 0.07), translation=(0.68, 1.46, -0.39), rotation=(0.18, 0.0, 0.0)),
        # Rear jerrycan
        transform_mesh(create_beveled_box(0.32, 0.44, 0.18, bevel=0.02, segments=1), translation=(0.48, 0.98, 1.84)),
    ]

    steel_parts: list[MeshData] = [
        # Heavy front & rear bumpers + tow hooks
        transform_mesh(create_beveled_box(1.76, 0.16, 0.18, bevel=0.02, segments=1), translation=(0.0, 0.56, -1.86)),
        transform_mesh(create_beveled_box(1.72, 0.14, 0.16, bevel=0.02, segments=1), translation=(0.0, 0.56, 1.82)),
        # Undercarriage chassis rails & front/rear axles
        transform_mesh(create_box(0.12, 0.14, 3.40), translation=(-0.44, 0.44, 0.0)),
        transform_mesh(create_box(0.12, 0.14, 3.40), translation=(0.44, 0.44, 0.0)),
        transform_mesh(create_cylinder(0.065, 0.065, 1.62, radial_segments=10), translation=(0.0, 0.40, -1.16), rotation=(0.0, 0.0, math.pi * 0.5)),
        transform_mesh(create_cylinder(0.065, 0.065, 1.62, radial_segments=10), translation=(0.0, 0.40, 1.12), rotation=(0.0, 0.0, math.pi * 0.5)),
        # Radiator grille vertical slat cutouts & headlight bezels
        transform_mesh(create_cylinder(0.10, 0.10, 0.08, radial_segments=12), translation=(-0.48, 0.94, -1.79), rotation=(math.pi * 0.5, 0.0, 0.0)),
        transform_mesh(create_cylinder(0.10, 0.10, 0.08, radial_segments=12), translation=(0.48, 0.94, -1.79), rotation=(math.pi * 0.5, 0.0, 0.0)),
        # Dashboard & steering column
        transform_mesh(create_box(1.36, 0.24, 0.28), translation=(0.0, 1.06, -0.32)),
        transform_mesh(create_cylinder(0.03, 0.03, 0.52, radial_segments=8), translation=(-0.36, 1.08, -0.10), rotation=(0.78, 0.0, 0.0)),
        # Tubular roll cage (main hoop + rear diagonal braces + roof bars)
        create_tube_along_curve([(-0.68, 1.18, 0.36), (-0.68, 1.78, 0.36), (0.68, 1.78, 0.36), (0.68, 1.18, 0.36)], radius=0.032, tubular_segments=14, radial_segments=8),
        create_tube_along_curve([(-0.68, 1.76, 0.36), (-0.68, 1.74, -0.32)], radius=0.028, tubular_segments=6, radial_segments=8),
        create_tube_along_curve([(0.68, 1.76, 0.36), (0.68, 1.74, -0.32)], radius=0.028, tubular_segments=6, radial_segments=8),
        create_tube_along_curve([(-0.68, 1.74, 0.36), (-0.68, 1.22, 1.54)], radius=0.028, tubular_segments=8, radial_segments=8),
        create_tube_along_curve([(0.68, 1.74, 0.36), (0.68, 1.22, 1.54)], radius=0.028, tubular_segments=8, radial_segments=8),
    ]
    for sx in (-0.30, -0.18, -0.06, 0.06, 0.18, 0.30):
        steel_parts.append(transform_mesh(create_box(0.05, 0.32, 0.05), translation=(sx, 0.92, -1.78)))

    tire_parts: list[MeshData] = []
    # 4 road wheels + steel hubcaps
    for wx in (-0.80, 0.80):
        for wz in (-1.16, 1.12):
            tire_parts.append(
                transform_mesh(
                    create_cylinder(0.40, 0.40, 0.28, radial_segments=16),
                    translation=(wx, 0.40, wz),
                    rotation=(0.0, 0.0, math.pi * 0.5),
                )
            )
            steel_parts.append(
                transform_mesh(
                    create_cylinder(0.21, 0.21, 0.30, radial_segments=12),
                    translation=(wx, 0.40, wz),
                    rotation=(0.0, 0.0, math.pi * 0.5),
                )
            )
    # Rear-mounted spare tire
    tire_parts.append(
        transform_mesh(
            create_cylinder(0.37, 0.37, 0.24, radial_segments=16),
            translation=(-0.22, 0.96, 1.84),
            rotation=(math.pi * 0.5, 0.0, 0.0),
        )
    )
    steel_parts.append(
        transform_mesh(
            create_cylinder(0.19, 0.19, 0.26, radial_segments=12),
            translation=(-0.22, 0.96, 1.84),
            rotation=(math.pi * 0.5, 0.0, 0.0),
        )
    )

    seat_parts: list[MeshData] = [
        # Driver & passenger bucket seats
        transform_mesh(create_beveled_box(0.48, 0.14, 0.46, bevel=0.02, segments=1), translation=(-0.36, 0.90, 0.18)),
        transform_mesh(create_beveled_box(0.46, 0.48, 0.12, bevel=0.02, segments=1), translation=(-0.36, 1.18, 0.38), rotation=(-0.15, 0.0, 0.0)),
        transform_mesh(create_beveled_box(0.48, 0.14, 0.46, bevel=0.02, segments=1), translation=(0.36, 0.90, 0.18)),
        transform_mesh(create_beveled_box(0.46, 0.48, 0.12, bevel=0.02, segments=1), translation=(0.36, 1.18, 0.38), rotation=(-0.15, 0.0, 0.0)),
        # Rear bench seat
        transform_mesh(create_beveled_box(1.18, 0.14, 0.44, bevel=0.02, segments=1), translation=(0.0, 0.90, 1.16)),
        transform_mesh(create_beveled_box(1.18, 0.42, 0.12, bevel=0.02, segments=1), translation=(0.0, 1.14, 1.38), rotation=(-0.14, 0.0, 0.0)),
    ]

    glass_mesh = transform_mesh(
        create_box(1.26, 0.44, 0.02),
        translation=(0.0, 1.46, -0.39),
        rotation=(0.18, 0.0, 0.0),
    )

    return [
        GLBNode(name="DesertJeep_Body", mesh=bake_vertical_foot_ao(merge_meshes(body_parts), 0.85, 0.72), material=mat_body),
        GLBNode(name="DesertJeep_Steel", mesh=bake_vertical_foot_ao(merge_meshes(steel_parts), 0.75, 0.65), material=mat_steel),
        GLBNode(name="DesertJeep_Tires", mesh=bake_vertical_foot_ao(merge_meshes(tire_parts), 0.45, 0.58), material=mat_tire),
        GLBNode(name="DesertJeep_Seats", mesh=merge_meshes(seat_parts), material=mat_seat),
        GLBNode(name="DesertJeep_Glass", mesh=glass_mesh, material=mat_glass),
    ]


def build_desert_watchtower_nodes(textures: DesertTextures | None = None) -> list[GLBNode]:
    """Build 4.0m desert timber/steel watchtower (deck top y=4.0m, ladder on -Z face)."""
    tex = textures or build_desert_textures()
    mat_wood = _mat_wood(tex, "DesertTower_Wood")
    mat_steel = _mat_steel(tex, "DesertTower_Steel", rough=0.58)
    mat_roof = GLBMaterial(
        name="DesertTower_Roof",
        color=0xA48C72,
        metalness=0.42,
        roughness=0.68,
    )

    wood_parts: list[MeshData] = []
    steel_parts: list[MeshData] = []
    roof_parts: list[MeshData] = []

    half = 1.45
    deck_y = 4.00
    roof_eave_y = 6.26

    # 4 heavy corner timber posts running ground -> roof
    for sx in (-half, half):
        for sz in (-half, half):
            wood_parts.append(transform_mesh(create_box(0.20, roof_eave_y, 0.20), translation=(sx, roof_eave_y * 0.5, sz)))
            # Concrete/steel anchor footings
            steel_parts.append(transform_mesh(create_box(0.32, 0.24, 0.32), translation=(sx, 0.12, sz)))

    # Mid-level horizontal ledger beams & X-bracing on 3 non-ladder sides (leave -Z lower half clear for ladder)
    for y_beam in (2.00, 3.82):
        wood_parts.append(transform_mesh(create_box(half * 2.0 + 0.16, 0.16, 0.16), translation=(0.0, y_beam, half)))
        wood_parts.append(transform_mesh(create_box(half * 2.0 + 0.16, 0.16, 0.16), translation=(0.0, y_beam, -half)))
        wood_parts.append(transform_mesh(create_box(0.16, 0.16, half * 2.0 + 0.16), translation=(-half, y_beam, 0.0)))
        wood_parts.append(transform_mesh(create_box(0.16, 0.16, half * 2.0 + 0.16), translation=(half, y_beam, 0.0)))

    # X-braces on +Z, -X, +X faces (lower & upper bays)
    for y0, y1 in ((0.22, 1.98), (2.04, 3.80)):
        wood_parts.append(_make_beam_between((-half, y0, half), (half, y1, half), 0.10))
        wood_parts.append(_make_beam_between((half, y0, half), (-half, y1, half), 0.10))
        wood_parts.append(_make_beam_between((-half, y0, -half), (-half, y1, half), 0.10))
        wood_parts.append(_make_beam_between((-half, y0, half), (-half, y1, -half), 0.10))
        wood_parts.append(_make_beam_between((half, y0, -half), (half, y1, half), 0.10))
        wood_parts.append(_make_beam_between((half, y0, half), (half, y1, -half), 0.10))

    # Timber lookout floor planks (top surface y = 4.00m)
    for idx in range(11):
        pz = -1.55 + idx * 0.31
        wood_parts.append(transform_mesh(create_box(3.26, 0.14, 0.27), translation=(0.0, deck_y - 0.07, pz)))

    # Waist-high parapet walls (leave ladder opening on -Z center x in [-0.45, +0.45])
    parapet_h = 1.06
    parapet_y = deck_y + parapet_h * 0.5
    wood_parts.append(transform_mesh(create_box(3.16, parapet_h, 0.12), translation=(0.0, parapet_y, half + 0.02)))
    wood_parts.append(transform_mesh(create_box(0.12, parapet_h, 3.16), translation=(-half - 0.02, parapet_y, 0.0)))
    wood_parts.append(transform_mesh(create_box(0.12, parapet_h, 3.16), translation=(half + 0.02, parapet_y, 0.0)))
    # -Z split parapet flanking ladder entry
    wood_parts.append(transform_mesh(create_box(1.06, parapet_h, 0.12), translation=(-1.04, parapet_y, -half - 0.02)))
    wood_parts.append(transform_mesh(create_box(1.06, parapet_h, 0.12), translation=(1.04, parapet_y, -half - 0.02)))

    # Top railing bar around roof eaves
    for sz in (-half, half):
        wood_parts.append(transform_mesh(create_box(3.30, 0.12, 0.12), translation=(0.0, roof_eave_y, sz)))
    for sx in (-half, half):
        wood_parts.append(transform_mesh(create_box(0.12, 0.12, 3.30), translation=(sx, roof_eave_y, 0.0)))

    # Pitched corrugated metal sun-shade roof (two sloped eaves meeting at ridge y=6.62)
    roof_parts.append(
        transform_mesh(create_box(3.96, 0.08, 2.08), translation=(0.0, 6.46, -0.96), rotation=(-0.18, 0.0, 0.0))
    )
    roof_parts.append(
        transform_mesh(create_box(3.96, 0.08, 2.08), translation=(0.0, 6.46, 0.96), rotation=(0.18, 0.0, 0.0))
    )
    roof_parts.append(transform_mesh(create_box(4.02, 0.12, 0.22), translation=(0.0, 6.64, 0.0)))

    # Steel climbable ladder mounted on -Z exterior (z = -1.62)
    lad_z = -half - 0.18
    for lx in (-0.28, 0.28):
        steel_parts.append(transform_mesh(create_cylinder(0.028, 0.028, 4.35, radial_segments=8), translation=(lx, 2.18, lad_z)))
    for rung_i in range(12):
        ry = 0.28 + rung_i * 0.34
        steel_parts.append(
            transform_mesh(
                create_cylinder(0.018, 0.018, 0.56, radial_segments=8),
                translation=(0.0, ry, lad_z),
                rotation=(0.0, 0.0, math.pi * 0.5),
            )
        )

    return [
        GLBNode(name="DesertTower_Wood", mesh=bake_vertical_foot_ao(merge_meshes(wood_parts), 1.2, 0.58), material=mat_wood),
        GLBNode(name="DesertTower_Steel", mesh=merge_meshes(steel_parts), material=mat_steel),
        GLBNode(name="DesertTower_Roof", mesh=merge_meshes(roof_parts), material=mat_roof),
    ]


def build_desert_catwalk_stair_nodes(textures: DesertTextures | None = None) -> list[GLBNode]:
    """Build 18-step 4.20m-rise steel truss catwalk staircase along local +Z (z in [0, 5.40m], W=2.10m)."""
    tex = textures or build_desert_textures()
    mat_steel = _mat_steel(tex, "DesertStair_Steel", rough=0.50)
    mat_tread = _mat_steel(tex, "DesertStair_Tread", rough=0.62)

    frame_parts: list[MeshData] = []
    tread_parts: list[MeshData] = []

    steps = 18
    total_h = 4.20
    total_run = 5.40
    width = 2.10
    step_h = total_h / steps
    step_d = total_run / steps
    half_w = width * 0.5

    for idx in range(steps):
        y_top = (idx + 1) * step_h
        z_center = (idx + 0.5) * step_d
        tread_parts.append(
            transform_mesh(
                create_beveled_box(width - 0.14, 0.065, step_d + 0.03, bevel=0.008, segments=1),
                translation=(0.0, y_top - 0.032, z_center),
            )
        )
        # Anti-slip front nosing lip
        frame_parts.append(
            transform_mesh(
                create_box(width - 0.12, 0.035, 0.03),
                translation=(0.0, y_top - 0.018, idx * step_d + 0.015),
            )
        )

    # Twin sloped heavy steel C-channel stringers
    for sx in (-half_w + 0.05, half_w - 0.05):
        frame_parts.append(_make_beam_between((sx, 0.06, 0.0), (sx, total_h - 0.06, total_run), 0.10, 0.24))
        # Handrail top & mid rails
        frame_parts.append(_make_beam_between((sx, 0.98, 0.08), (sx, total_h + 0.94, total_run - 0.04), 0.048, 0.048))
        frame_parts.append(_make_beam_between((sx, 0.54, 0.08), (sx, total_h + 0.50, total_run - 0.04), 0.034, 0.034))
        # Vertical balusters
        for bi in range(6):
            frac = bi / 5.0
            bz = 0.08 + frac * (total_run - 0.12)
            by = frac * total_h
            frame_parts.append(transform_mesh(create_box(0.048, 0.98, 0.048), translation=(sx, by + 0.48, bz)))

    # Mid-span & top steel support columns + under-stair X-bracing down to y = 0
    for col_z, col_h in ((total_run * 0.52, total_h * 0.50), (total_run - 0.12, total_h - 0.10)):
        for sx in (-half_w + 0.08, half_w - 0.08):
            frame_parts.append(transform_mesh(create_box(0.13, col_h, 0.13), translation=(sx, col_h * 0.5, col_z)))
        frame_parts.append(transform_mesh(create_box(width - 0.12, 0.12, 0.12), translation=(0.0, col_h * 0.52, col_z)))
        frame_parts.append(_make_beam_between((-half_w + 0.08, 0.12, col_z), (half_w - 0.08, col_h - 0.10, col_z), 0.065))
        frame_parts.append(_make_beam_between((half_w - 0.08, 0.12, col_z), (-half_w + 0.08, col_h - 0.10, col_z), 0.065))

    return [
        GLBNode(name="DesertStair_Frame", mesh=bake_vertical_foot_ao(merge_meshes(frame_parts), 1.1, 0.60), material=mat_steel),
        GLBNode(name="DesertStair_Treads", mesh=merge_meshes(tread_parts), material=mat_tread),
    ]


def build_desert_suspension_bridge_nodes(textures: DesertTextures | None = None) -> list[GLBNode]:
    """Build 11.9m sagging wooden plank & dual steel cable suspension bridge along local +X (x in [0, 11.9])."""
    tex = textures or build_desert_textures()
    mat_wood = _mat_wood(tex, "DesertBridge_Wood")
    mat_cable = _mat_steel(tex, "DesertBridge_Cable", rough=0.46)

    wood_parts: list[MeshData] = []
    cable_parts: list[MeshData] = []

    span = 11.90
    width = 2.30
    half_w = width * 0.5
    max_sag = 0.36

    def deck_sag(u: float) -> float:
        return -max_sag * (4.0 * u * (1.0 - u))

    def cable_height(u: float) -> float:
        # Catenary main cable anchored at top of 2.25m pylons dipping to 0.96m above mid-deck
        dip = 1.62 * (4.0 * u * (1.0 - u))
        return 2.25 - dip

    # 4 heavy timber end pylons + top cross-caps + steel tie-back brackets
    for px in (0.14, span - 0.14):
        for pz in (-half_w, half_w):
            wood_parts.append(transform_mesh(create_box(0.24, 2.48, 0.24), translation=(px, 1.12, pz)))
            cable_parts.append(transform_mesh(create_box(0.30, 0.14, 0.30), translation=(px, 2.30, pz)))
        # Under-deck abutment timber beam
        wood_parts.append(transform_mesh(create_box(0.28, 0.22, width + 0.28), translation=(px, -0.14, 0.0)))

    # 36 weathered wooden deck planks following gentle parabolic sag
    plank_count = 36
    plank_pitch = span / plank_count
    for idx in range(plank_count):
        u = (idx + 0.5) / plank_count
        px = u * span
        py = deck_sag(u)
        slope = -max_sag * (4.0 - 8.0 * u) / span
        roll_z = math.atan(slope)
        # Slight alternating plank length jitter for hand-built desert look
        pw = width + (0.08 if idx % 3 == 0 else -0.04 if idx % 5 == 0 else 0.0)
        wood_parts.append(
            transform_mesh(
                create_box(plank_pitch * 0.84, 0.09, pw, uv_scale=0.55),
                translation=(px, py - 0.045, 0.0),
                rotation=(0.0, 0.0, roll_z),
            )
        )

    # Twin longitudinal under-deck timber stringers + side safety rope/timber curbs
    for sz in (-half_w + 0.16, half_w - 0.16):
        pts_deck = [(i / 10.0 * span, deck_sag(i / 10.0) - 0.12, sz) for i in range(11)]
        cable_parts.append(create_tube_along_curve(pts_deck, radius=0.055, tubular_segments=14, radial_segments=5))

    # Main upper suspension cables + mid guide cables + vertical suspender hangers
    for sz in (-half_w, half_w):
        pts_top = [(i / 12.0 * span, cable_height(i / 12.0), sz) for i in range(13)]
        cable_parts.append(create_tube_along_curve(pts_top, radius=0.042, tubular_segments=16, radial_segments=5))
        pts_mid = [(i / 10.0 * span, deck_sag(i / 10.0) + 0.54, sz) for i in range(11)]
        cable_parts.append(create_tube_along_curve(pts_mid, radius=0.022, tubular_segments=14, radial_segments=4))

        for hi in range(1, 12):
            u = hi / 12.0
            hx = u * span
            y_lo = deck_sag(u) - 0.06
            y_hi = cable_height(u)
            cable_parts.append(_make_beam_between((hx, y_lo, sz), (hx, y_hi, sz), 0.026))
            # Wooden vertical rail post every second hanger
            if hi % 2 == 0:
                wood_parts.append(
                    transform_mesh(
                        create_box(0.085, 1.05, 0.085),
                        translation=(hx, deck_sag(u) + 0.48, sz * 0.96),
                    )
                )

    return [
        GLBNode(name="DesertBridge_Wood", mesh=merge_meshes(wood_parts), material=mat_wood),
        GLBNode(name="DesertBridge_Cables", mesh=merge_meshes(cable_parts), material=mat_cable),
    ]


def build_desert_radar_nodes(textures: DesertTextures | None = None) -> list[GLBNode]:
    """Build cliffside parabolic satellite radar dish & concrete/steel tripod mast (H ~ 4.4m)."""
    tex = textures or build_desert_textures()
    mat_steel = _mat_steel(tex, "DesertRadar_Steel", rough=0.46)
    mat_concrete = _mat_bunker(tex, "DesertRadar_Base")
    mat_dish = GLBMaterial(
        name="DesertRadar_Dish",
        color=0xD8CFC0,
        metalness=0.18,
        roughness=0.62,
        double_sided=True,
    )

    base_parts: list[MeshData] = [
        transform_mesh(create_cylinder(1.15, 1.32, 0.56, radial_segments=12), translation=(0.0, 0.28, 0.0)),
    ]

    steel_parts: list[MeshData] = [
        # Central pedestal mast
        transform_mesh(create_cylinder(0.24, 0.30, 2.20, radial_segments=12), translation=(0.0, 1.56, 0.0)),
        # Swivel yoke & counter-weight housing
        transform_mesh(create_beveled_box(0.68, 0.58, 0.72, bevel=0.04, segments=1), translation=(0.0, 2.75, -0.18)),
    ]
    # 3 steel tripod diagonal legs anchored to concrete plinth
    for idx in range(3):
        ang = (idx * math.pi * 2.0) / 3.0
        steel_parts.append(
            _make_beam_between(
                (math.sin(ang) * 0.95, 0.52, math.cos(ang) * 0.95),
                (math.sin(ang) * 0.22, 2.45, math.cos(ang) * 0.22),
                0.11,
            )
        )

    # Parabolic satellite dish bowl revolved via create_lathe, tilted upward +42 deg toward +Z
    dish_profile: list[tuple[float, float]] = []
    for k in range(10):
        r = 0.08 + (k / 9.0) * 1.62
        y = 0.24 * (r * r)
        dish_profile.append((r, y))
    dish_bowl = create_lathe(dish_profile, segments=20, uv_scale=2.0)

    # Feed-horn tripod struts & central receiver cone in dish local frame
    feed_parts: list[MeshData] = [
        transform_mesh(create_cylinder(0.12, 0.18, 0.28, radial_segments=10), translation=(0.0, 1.24, 0.0)),
    ]
    for idx in range(3):
        ang = (idx * math.pi * 2.0) / 3.0
        feed_parts.append(
            _make_beam_between(
                (math.sin(ang) * 1.28, 0.40, math.cos(ang) * 1.28),
                (0.0, 1.22, 0.0),
                0.045,
            )
        )

    dish_rot = (math.radians(52.0), 0.0, 0.0)
    dish_pos = (0.0, 2.95, 0.24)
    dish_mesh = transform_mesh(dish_bowl, translation=dish_pos, rotation=dish_rot)
    steel_parts.append(transform_mesh(merge_meshes(feed_parts), translation=dish_pos, rotation=dish_rot))

    return [
        GLBNode(name="DesertRadar_Base", mesh=bake_vertical_foot_ao(merge_meshes(base_parts), 0.55, 0.56), material=mat_concrete),
        GLBNode(name="DesertRadar_Steel", mesh=merge_meshes(steel_parts), material=mat_steel),
        GLBNode(name="DesertRadar_Dish", mesh=dish_mesh, material=mat_dish),
    ]


def _mat_rock(tex: DesertTextures, name: str = "Desert_Sandstone", embed: bool = False) -> GLBMaterial:
    if not embed:
        return GLBMaterial(name=name, color=0x9A563B, metalness=0.0, roughness=0.95)
    return GLBMaterial(
        name=name,
        color=0xFFFFFF,
        metalness=0.0,
        roughness=0.95,
        base_color_png=tex.rock_albedo,
        metallic_roughness_png=tex.rock_mr,
        normal_png=tex.rock_normal,
        normal_scale=1.55,
    )


def _mat_ammo(tex: DesertTextures, name: str = "Desert_AmmoCrate") -> GLBMaterial:
    return GLBMaterial(
        name=name,
        color=0xFFFFFF,
        metalness=0.14,
        roughness=0.76,
        base_color_png=tex.ammo_albedo,
        metallic_roughness_png=tex.ammo_mr,
        normal_png=tex.ammo_normal,
        normal_scale=1.25,
    )


def _tint_mesh(mesh: MeshData, rgb: tuple[float, float, float]) -> MeshData:
    """Multiply or assign a linear RGB vertex color tint to a mesh for natural variation & crevice shading."""
    n = mesh.positions.shape[0]
    tint = np.tile(np.asarray(rgb, dtype=np.float32), (n, 1))
    base = mesh.colors if mesh.colors is not None else np.ones((n, 3), dtype=np.float32)
    return MeshData(
        positions=mesh.positions,
        normals=mesh.normals,
        uvs=mesh.uvs,
        indices=mesh.indices,
        colors=np.clip(base * tint, 0.0, 1.0).astype(np.float32),
    )


def _make_rock_slab(
    pts_xz: list[tuple[float, float]],
    height: float,
    y_bottom: float,
    *,
    bevel: float = 0.14,
    uv_scale: float = 0.18,
    offset_xz: tuple[float, float] = (0.0, 0.0),
    rot_xyz: tuple[float, float, float] = (0.0, 0.0, 0.0),
    tint: tuple[float, float, float] = (1.0, 1.0, 1.0),
) -> MeshData:
    """Extrude an irregular polygonal sandstone stratum slab vertically along +Y."""
    # extrude_shape extrudes XY polygon along +Z; rotate -pi/2 around X maps local +Z -> +Y.
    raw = extrude_shape(
        pts_xz,
        depth=max(0.12, height - 2.0 * bevel),
        bevel_size=bevel,
        bevel_thickness=bevel,
        bevel_segments=1,
        center=True,
        uv_scale=uv_scale,
    )
    oriented = transform_mesh(raw, rotation=(-math.pi * 0.5, 0.0, 0.0))
    placed = transform_mesh(
        oriented,
        translation=(offset_xz[0], y_bottom + height * 0.5, offset_xz[1]),
        rotation=rot_xyz,
    )
    return _tint_mesh(placed, tint)


def build_desert_cliff_buttress_nodes(textures: DesertTextures | None = None) -> list[GLBNode]:
    """Build broad tapered asymmetrical red-sandstone canyon spur (~10.4m W x 11.8m H x 6.2m D).

    Flared wide talus base tapering into rugged slanted sandstone fins & asymmetric side shelves
    so buttresses blend naturally into canyon walls without forming repetitive vertical rectangular towers.
    """
    tex = textures or build_desert_textures()
    mat_rock = _mat_rock(tex, "DesertCliffButtress_Rock")
    parts: list[MeshData] = []

    core_poly = [
        (-2.85, -2.35), (-0.75, -2.60), (1.45, -2.30), (2.80, -1.20),
        (2.35, 0.95), (1.35, 2.05), (-0.45, 2.20), (-2.25, 1.55), (-2.95, 0.15),
    ]
    left_spur_poly = [
        (-4.55, -1.85), (-2.30, -2.25), (-1.10, -0.55), (-1.45, 1.35),
        (-3.20, 1.65), (-4.70, 0.25),
    ]
    right_spur_poly = [
        (1.30, -1.95), (3.85, -1.65), (4.25, 0.15), (3.10, 1.55),
        (1.45, 1.25), (1.00, -0.35),
    ]

    # Tapered central ridge: broad wide talus foot (1.26x) stepping back toward the cliff wall as it rises to ~11.8m
    strata_spec = [
        (-1.20, 2.85, 1.28, -0.10, 0.45, 0.04, (0.86, 0.78, 0.70)),
        (1.50, 2.25, 1.12, 0.08, 0.12, -0.08, (0.94, 0.86, 0.78)),
        (3.60, 2.15, 0.96, -0.14, -0.18, 0.10, (1.02, 0.92, 0.84)),
        (5.60, 2.20, 0.82, 0.18, -0.48, -0.12, (0.90, 0.80, 0.72)),
        (7.65, 2.10, 0.66, -0.06, -0.82, 0.08, (0.98, 0.88, 0.78)),
        (9.60, 2.05, 0.50, 0.14, -1.16, -0.14, (0.88, 0.78, 0.70)),
    ]
    for y_lo, h, sxy, ox, oz, yaw, tint in strata_spec:
        scaled = [(px * sxy, pz * sxy) for px, pz in core_poly]
        parts.append(
            _make_rock_slab(
                scaled,
                h,
                y_lo,
                bevel=0.18,
                uv_scale=0.14,
                offset_xz=(ox, oz),
                rot_xyz=(0.0, yaw, 0.0),
                tint=tint,
            )
        )

    # Wide asymmetric left shoulder descending naturally onto ring floor (peaks at ~8.9m)
    for y_lo, h, sxy, ox, oz, tint in (
        (-1.00, 2.75, 1.22, -0.35, 0.25, (0.84, 0.76, 0.68)),
        (1.60, 2.40, 1.02, -0.15, -0.05, (0.98, 0.88, 0.78)),
        (3.85, 2.55, 0.84, 0.10, -0.45, (0.90, 0.80, 0.72)),
        (6.25, 2.35, 0.64, 0.28, -0.82, (0.94, 0.84, 0.74)),
    ):
        scaled = [(px * sxy, pz * sxy) for px, pz in left_spur_poly]
        parts.append(
            _make_rock_slab(scaled, h, y_lo, bevel=0.16, uv_scale=0.15, offset_xz=(ox, oz), tint=tint)
        )

    # Low rugged right talus bench & slanted fin (peaks at ~6.4m for asymmetric broken silhouette)
    for y_lo, h, sxy, oz, tint in (
        (-1.00, 2.70, 1.18, 0.28, (0.88, 0.78, 0.70)),
        (1.55, 2.45, 0.94, -0.08, (0.98, 0.88, 0.78)),
        (3.85, 2.45, 0.70, -0.52, (0.84, 0.74, 0.66)),
    ):
        scaled = [(px * sxy, pz * sxy) for px, pz in right_spur_poly]
        parts.append(
            _make_rock_slab(scaled, h, y_lo, bevel=0.16, uv_scale=0.15, offset_xz=(0.24, oz), tint=tint)
        )

    merged = bake_vertical_foot_ao(merge_meshes(parts), 2.6, 0.45)
    return [GLBNode(name="DesertCliffButtress_Rock", mesh=merged, material=mat_rock)]


def build_desert_rock_cluster_nodes(textures: DesertTextures | None = None) -> list[GLBNode]:
    """Build chiseled angular sandstone talus boulder cluster (~2.8m W x 1.55m H x 2.2m D).

    Uses stepped multi-faceted beveled slabs (never spherical discs) deeply rooted below y=0
    for grounded natural rubble along cliff toes, pit corners, and ravine banks.
    """
    tex = textures or build_desert_textures()
    mat_rock = _mat_rock(tex, "DesertRockCluster_Rock")

    main_base = [(-0.88, -0.68), (0.35, -0.82), (0.98, -0.18), (0.72, 0.68), (-0.42, 0.80), (-0.96, 0.12)]
    main_cap = [(-0.66, -0.50), (0.28, -0.60), (0.76, -0.10), (0.50, 0.48), (-0.36, 0.56), (-0.74, 0.06)]
    wedge_a = [(-0.56, -0.44), (0.48, -0.52), (0.64, 0.18), (0.12, 0.56), (-0.52, 0.34)]
    wedge_b = [(-0.46, -0.40), (0.40, -0.36), (0.52, 0.26), (-0.12, 0.48), (-0.54, 0.10)]
    chunk = [(-0.34, -0.26), (0.26, -0.32), (0.38, 0.14), (0.04, 0.34), (-0.32, 0.18)]

    parts: list[MeshData] = [
        # Main 2-tier stratified angular sandstone block
        _make_rock_slab(
            main_base, 0.92, -0.14, bevel=0.11, uv_scale=0.32,
            offset_xz=(-0.18, 0.02), rot_xyz=(0.05, 0.22, -0.06), tint=(0.94, 0.84, 0.76),
        ),
        _make_rock_slab(
            main_cap, 0.76, 0.66, bevel=0.10, uv_scale=0.34,
            offset_xz=(-0.22, -0.04), rot_xyz=(-0.06, 0.34, 0.05), tint=(1.04, 0.94, 0.86),
        ),
        # Flanking chiseled angular rock wedges leaning against main block
        _make_rock_slab(
            wedge_a, 0.96, -0.12, bevel=0.09, uv_scale=0.35,
            offset_xz=(0.76, 0.28), rot_xyz=(0.12, -0.48, -0.14), tint=(0.86, 0.76, 0.68),
        ),
        _make_rock_slab(
            wedge_b, 0.78, -0.12, bevel=0.09, uv_scale=0.36,
            offset_xz=(-0.92, -0.48), rot_xyz=(-0.10, 1.15, 0.12), tint=(0.82, 0.74, 0.66),
        ),
        # Grounded angular talus chunks nestled tight around the base
        _make_rock_slab(
            chunk, 0.48, -0.08, bevel=0.06, uv_scale=0.40,
            offset_xz=(0.56, -0.62), rot_xyz=(0.08, 0.78, -0.10), tint=(0.90, 0.82, 0.74),
        ),
        _make_rock_slab(
            chunk, 0.42, -0.08, bevel=0.06, uv_scale=0.42,
            offset_xz=(-0.62, 0.68), rot_xyz=(-0.09, -0.92, 0.08), tint=(0.78, 0.70, 0.62),
        ),
        _make_rock_slab(
            chunk, 0.36, -0.06, bevel=0.05, uv_scale=0.45,
            offset_xz=(1.18, -0.12), rot_xyz=(0.06, 2.05, 0.12), tint=(0.96, 0.88, 0.78),
        ),
    ]

    merged = bake_vertical_foot_ao(merge_meshes(parts), 0.58, 0.44)
    return [GLBNode(name="DesertRockCluster_Rock", mesh=merged, material=mat_rock)]


def build_desert_jersey_barrier_nodes(textures: DesertTextures | None = None) -> list[GLBNode]:
    """Build precast military concrete Jersey barrier (L=2.60m along X, W=0.68m along Z, H=1.05m)."""
    tex = textures or build_desert_textures()
    mat_concrete = _mat_bunker(tex, "DesertBarrier_Concrete")
    mat_steel = _mat_steel(tex, "DesertBarrier_Steel", rough=0.62)

    # Classic F-shape Jersey barrier cross-section in XY, extruded along Z then rotated so length lies on X
    profile = [
        (-0.34, 0.00),
        (0.34, 0.00),
        (0.34, 0.12),
        (0.17, 0.36),
        (0.11, 1.05),
        (-0.11, 1.05),
        (-0.17, 0.36),
        (-0.34, 0.12),
    ]
    body_raw = extrude_shape(
        profile,
        depth=2.54,
        bevel_size=0.018,
        bevel_thickness=0.025,
        bevel_segments=1,
        center=True,
        uv_scale=0.45,
    )
    body = transform_mesh(body_raw, rotation=(0.0, math.pi * 0.5, 0.0))

    # Subtle weathered end-cap lip & bottom anchor feet flanking recessed forklift pockets
    concrete_parts: list[MeshData] = [
        body,
        transform_mesh(create_beveled_box(0.46, 0.10, 0.66, bevel=0.01, segments=1), translation=(-1.04, 0.05, 0.0)),
        transform_mesh(create_beveled_box(0.46, 0.10, 0.66, bevel=0.01, segments=1), translation=(0.00, 0.05, 0.0)),
        transform_mesh(create_beveled_box(0.46, 0.10, 0.66, bevel=0.01, segments=1), translation=(1.04, 0.05, 0.0)),
    ]

    # Recessed weathered steel lifting anchor plates flush with concrete barrier ends
    steel_parts: list[MeshData] = []
    for ex in (-1.29, 1.29):
        for ey in (0.34, 0.78):
            steel_parts.append(transform_mesh(create_box(0.04, 0.10, 0.12), translation=(ex, ey, 0.0)))

    return [
        GLBNode(
            name="DesertBarrier_Concrete",
            mesh=bake_vertical_foot_ao(merge_meshes(concrete_parts), 0.48, 0.46),
            material=mat_concrete,
        ),
        GLBNode(name="DesertBarrier_Steel", mesh=merge_meshes(steel_parts), material=mat_steel),
    ]


def build_desert_ammo_crate_nodes(textures: DesertTextures | None = None) -> list[GLBNode]:
    """Build tactical stack of 3 olive-green military ammunition cases (W=1.22m, D=0.76m, H=0.92m)."""
    tex = textures or build_desert_textures()
    mat_ammo = _mat_ammo(tex, "DesertAmmo_Body")
    mat_steel = _mat_steel(tex, "DesertAmmo_Steel", rough=0.52)

    body_parts: list[MeshData] = []
    steel_parts: list[MeshData] = []

    def add_ammo_box(w: float, h: float, d: float, pos: tuple[float, float, float], rot_y: float) -> None:
        local_body: list[MeshData] = [
            # Main olive-drab wooden/steel ordnance box (crisp 12-tri box saves ~12k tris map-wide!)
            create_box(w, h - 0.06, d, uv_scale=1.15),
            # Slightly overhanging beveled reinforced lid
            transform_mesh(
                create_beveled_box(w + 0.035, 0.075, d + 0.035, bevel=0.012, segments=1, uv_scale=1.15),
                translation=(0.0, h * 0.5 - 0.038, 0.0),
            ),
        ]
        # Vertical reinforcement ribs along front & back
        for rx in (-w * 0.34, w * 0.34):
            local_body.append(transform_mesh(create_box(0.055, h - 0.07, d + 0.025, uv_scale=1.15), translation=(rx, -0.02, 0.0)))

        local_steel: list[MeshData] = []
        # Front & back toggle latches
        for lx in (-w * 0.24, w * 0.24):
            for sz in (-d * 0.5 - 0.012, d * 0.5 + 0.012):
                local_steel.append(transform_mesh(create_box(0.045, 0.11, 0.022), translation=(lx, h * 0.26, sz)))
        # Side carry handles
        for sx in (-w * 0.5 - 0.022, w * 0.5 + 0.022):
            local_steel.append(transform_mesh(create_box(0.028, 0.032, d * 0.38), translation=(sx, 0.02, 0.0)))

        body_parts.append(transform_mesh(merge_meshes(local_body), translation=pos, rotation=(0.0, rot_y, 0.0)))
        steel_parts.append(transform_mesh(merge_meshes(local_steel), translation=pos, rotation=(0.0, rot_y, 0.0)))

    # Bottom primary ordnance chest
    add_ammo_box(0.92, 0.46, 0.52, (-0.14, 0.23, -0.06), 0.04)
    # Adjacent side ammunition box
    add_ammo_box(0.56, 0.42, 0.44, (0.34, 0.21, 0.16), 0.28)
    # Top stacked case angled naturally
    add_ammo_box(0.84, 0.42, 0.46, (-0.08, 0.67, -0.02), -0.16)

    return [
        GLBNode(
            name="DesertAmmo_Body",
            mesh=bake_vertical_foot_ao(merge_meshes(body_parts), 0.40, 0.48),
            material=mat_ammo,
        ),
        GLBNode(name="DesertAmmo_Steel", mesh=merge_meshes(steel_parts), material=mat_steel),
    ]


def _make_pillow_sandbag(w: float, h: float, d: float, phase: float = 0.0, sag: float = 0.008, uv_scale: float = 1.45) -> MeshData:
    """Build an organic slumped, end-cinched pillow sandbag with guaranteed outward normals & flush stacking."""
    nx, ny, nz = 6, 2, 2
    hx, hy, hz = w * 0.5, h * 0.5, d * 0.5
    pos_list: list[list[float]] = []
    uv_list: list[list[float]] = []
    col_list: list[list[float]] = []
    idx_list: list[int] = []

    def deform(lx: float, ly: float, lz: float) -> tuple[float, float, float, float]:
        u = max(-1.0, min(1.0, lx / max(1e-5, hx)))
        v = max(-1.0, min(1.0, ly / max(1e-5, hy)))
        w_z = max(-1.0, min(1.0, lz / max(1e-5, hz)))
        # Keep broad flat bearing belly in middle 75%, cinching only the stitched outer ends
        end_taper = 1.0 - 0.26 * (abs(u) ** 3.2)
        waist_bulge = 1.0 + 0.08 * (1.0 - u * u) * (1.0 - abs(v) * 0.3)
        belly_sag = -sag * (1.0 - u * u) * max(0.0, v)
        crease = 1.0 - 0.03 * (math.sin(u * math.pi * 3.0 + phase) ** 2) * (1.0 - abs(u) * 0.5)
        round_profile = math.sqrt(max(0.58, 1.0 - 0.22 * (v * v) - 0.18 * (w_z * w_z)))
        px = lx * (1.0 - 0.04 * (v * v + w_z * w_z))
        py = ly * end_taper * round_profile * crease + belly_sag
        pz = lz * end_taper * waist_bulge * round_profile
        tint = max(0.76, min(1.02, 0.98 - 0.14 * (abs(u) ** 3.0) - 0.05 * (1.0 - crease)))
        return px, py, pz, tint

    def add_grid_face(axes_fn, nu: int, nv: int, flip: bool = False) -> None:
        base_v = len(pos_list)
        for j in range(nv + 1):
            tv = j / nv
            for i in range(nu + 1):
                tu = i / nu
                lx, ly, lz, u_tex, v_tex = axes_fn(tu, tv)
                px, py, pz, shade = deform(lx, ly, lz)
                pos_list.append([px, py, pz])
                uv_list.append([u_tex * uv_scale, v_tex * uv_scale])
                col_list.append([shade, shade * 0.98, shade * 0.95])
        row = nu + 1
        for j in range(nv):
            for i in range(nu):
                a = base_v + j * row + i
                b = a + 1
                c = a + row
                d = c + 1
                if flip:
                    idx_list.extend([a, b, c, b, d, c])
                else:
                    idx_list.extend([a, c, b, b, c, d])

    # Winding oriented outward: (+X x +Z = -Y, so Top +Y uses flip=False: a,c,b!)
    add_grid_face(lambda tu, tv: ((tu - 0.5) * w, hy, (tv - 0.5) * d, tu * w, tv * d), nx, nz, flip=False)
    add_grid_face(lambda tu, tv: ((tu - 0.5) * w, -hy, (tv - 0.5) * d, tu * w, tv * d), nx, nz, flip=True)
    add_grid_face(lambda tu, tv: ((tu - 0.5) * w, (tv - 0.5) * h, hz, tu * w, tv * h), nx, ny, flip=True)
    add_grid_face(lambda tu, tv: ((tu - 0.5) * w, (tv - 0.5) * h, -hz, tu * w, tv * h), nx, ny, flip=False)
    add_grid_face(lambda tu, tv: (hx, (tv - 0.5) * h, (tu - 0.5) * d, tu * d, tv * h), nz, ny, flip=False)
    add_grid_face(lambda tu, tv: (-hx, (tv - 0.5) * h, (tu - 0.5) * d, tu * d, tv * h), nz, ny, flip=True)

    pos_arr = np.asarray(pos_list, dtype=np.float32)
    idx_arr = np.asarray(idx_list, dtype=np.uint32)
    tris = idx_arr.reshape(-1, 3)
    v0 = pos_arr[tris[:, 0]]
    v1 = pos_arr[tris[:, 1]]
    v2 = pos_arr[tris[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    tri_center = (v0 + v1 + v2) / 3.0
    inward = np.sum(fn * tri_center, axis=1) < 0.0
    if np.any(inward):
        tris[inward, 1], tris[inward, 2] = tris[inward, 2].copy(), tris[inward, 1].copy()
        idx_arr = tris.reshape(-1)
        fn = np.cross(pos_arr[tris[:, 1]] - pos_arr[tris[:, 0]], pos_arr[tris[:, 2]] - pos_arr[tris[:, 0]])

    nrm_arr = np.zeros_like(pos_arr)
    np.add.at(nrm_arr, tris[:, 0], fn)
    np.add.at(nrm_arr, tris[:, 1], fn)
    np.add.at(nrm_arr, tris[:, 2], fn)
    nrm_len = np.linalg.norm(nrm_arr, axis=1, keepdims=True)
    nrm_arr = nrm_arr / np.maximum(1e-6, nrm_len)
    uv_arr = np.asarray(uv_list, dtype=np.float32)
    col_arr = np.asarray(col_list, dtype=np.float32)
    return MeshData(positions=pos_arr, normals=nrm_arr, uvs=uv_arr, indices=idx_arr, colors=col_arr)


def build_desert_sandbag_nodes(textures: DesertTextures | None = None) -> list[GLBNode]:
    """Build plump staggered woven-burlap desert sandbag wall (1.92m W x 0.74m D x 1.02m H)."""
    tex = textures or build_desert_textures()
    mat_bag = GLBMaterial(
        name="DesertSandbag_Burlap",
        color=0xFFFFFF,
        metalness=0.0,
        roughness=0.94,
        base_color_png=tex.sandbag_albedo,
        metallic_roughness_png=tex.sandbag_mr,
        normal_png=tex.sandbag_normal,
        normal_scale=1.25,
    )
    parts: list[MeshData] = []
    # Tightly nested plump burlap pillow courses (zero vertical air gaps)
    courses = [
        # (y, row_z_pair, x_centers, w_each, bag_d, bag_h)
        (0.11, (-0.17, 0.17), (-0.64, 0.0, 0.64), 0.70, 0.40, 0.25),
        (0.31, (-0.16, 0.16), (-0.42, 0.22, 0.70), 0.72, 0.39, 0.24),
        (0.50, (-0.14, 0.14), (-0.60, 0.02, 0.62), 0.68, 0.37, 0.24),
        (0.69, (-0.12, 0.12), (-0.36, 0.28),       0.76, 0.35, 0.23),
        (0.88, (0.0,),         (-0.46, 0.0, 0.46), 0.66, 0.40, 0.23),
    ]
    for r_idx, (cy, zs, xs, w_each, bd, bh) in enumerate(courses):
        for z_idx, bz in enumerate(zs):
            for x_idx, bx in enumerate(xs):
                yaw = ((r_idx + x_idx + z_idx) % 3 - 1) * 0.042
                roll = ((x_idx * 2 + z_idx) % 3 - 1) * 0.024
                sag = 0.006 if r_idx == 0 else 0.011
                bag = _make_pillow_sandbag(w_each, bh, bd, phase=r_idx * 1.1 + x_idx * 0.9, sag=sag, uv_scale=1.45)
                shade = 0.89 + 0.11 * (((r_idx * 3 + x_idx + z_idx) % 4) / 3.0)
                bag = _tint_mesh(bag, (shade, shade * 0.99, shade * 0.97))
                parts.append(
                    transform_mesh(
                        bag,
                        translation=(bx, cy, bz),
                        rotation=(0.0, yaw, roll),
                    )
                )

    merged = bake_vertical_foot_ao(merge_meshes(parts), 0.42, 0.44)
    return [GLBNode(name="DesertSandbag_Burlap", mesh=merged, material=mat_bag)]
