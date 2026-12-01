"""Procedural PBR 3D asset builders for Bio Lab 01 (Underground Facility).

Produces modular binary .glb props imported directly by Three.js in public/js/biolab_map.js:
  - map_bio_core.glb         : Multi-story central Bio-Containment Reactor (6.8m-8.4m tall)
  - map_bio_stasis_pod.glb   : Glowing specimen stasis cylinder for BIO LAB 01 wing
  - map_bio_server_rack.glb  : Data-center server rack cabinet with red/cyan status LEDs
  - map_bio_desk_crt.glb     : Lab workstation desk + retro CRT monitor + keyboard
  - map_bio_pelican_case.glb : Olive tactical Pelican crate for waist-high gunfight cover
  - map_bio_stair.glb        : 16-step industrial steel staircase + tubular handrails (0 -> 3.80m)
  - map_bio_blast_door.glb   : Heavy industrial bulkhead portal frame + hazard-striped sliding leaf
"""

from __future__ import annotations

import math

from model.core import (
    GLBMaterial,
    GLBNode,
    MeshData,
    bake_vertical_foot_ao,
    create_beveled_box,
    create_box,
    create_cylinder,
    create_tube_along_curve,
    merge_meshes,
    transform_mesh,
)

from .biolab_textures import BiolabTextures, build_biolab_textures


def _mat_steel(tex: BiolabTextures, name: str = "Bio_Steel", rough: float = 0.44) -> GLBMaterial:
    return GLBMaterial(
        name=name,
        color=0xFFFFFF,
        metalness=0.80,
        roughness=rough,
        base_color_png=tex.steel_albedo,
        metallic_roughness_png=tex.steel_mr,
        normal_png=tex.steel_normal,
        normal_scale=1.1,
    )


def _mat_concrete(tex: BiolabTextures, name: str = "Bio_Concrete") -> GLBMaterial:
    return GLBMaterial(
        name=name,
        color=0xFFFFFF,
        metalness=0.04,
        roughness=0.88,
        base_color_png=tex.concrete_albedo,
        metallic_roughness_png=tex.concrete_mr,
        normal_png=tex.concrete_normal,
        normal_scale=1.25,
    )


def build_bio_core_nodes(textures: BiolabTextures | None = None) -> list[GLBNode]:
    """Build multi-story central Bio-Containment Reactor (radius ~2.45m, height 8.4m)."""
    tex = textures or build_biolab_textures()
    mat_steel = _mat_steel(tex, "BioCore_Steel", rough=0.40)
    mat_hose = GLBMaterial(
        name="BioCore_RubberHose",
        color=0x16191D,
        metalness=0.10,
        roughness=0.68,
    )
    mat_glass = GLBMaterial(
        name="BioCore_CyanGlass",
        color=0x26D0D8,
        metalness=0.10,
        roughness=0.08,
        opacity=0.28,
        transparent=True,
        double_sided=True,
        emissive=0x0E5C66,
        emissive_intensity=0.45,
        clearcoat=0.90,
        clearcoat_roughness=0.08,
    )
    mat_amber_core = GLBMaterial(
        name="BioCore_AmberCore",
        color=0xFF8826,
        metalness=0.04,
        roughness=0.20,
        emissive=0xFF5A0E,
        emissive_intensity=2.45,
    )
    mat_cyan_column = GLBMaterial(
        name="BioCore_CyanCore",
        color=0x44F6EC,
        metalness=0.04,
        roughness=0.16,
        opacity=0.56,
        transparent=True,
        emissive=0x1EDEE0,
        emissive_intensity=1.95,
    )

    steel_parts: list[MeshData] = [
        # Stepped armored floor plinth
        transform_mesh(create_cylinder(2.45, 2.52, 0.28, radial_segments=24), translation=(0.0, 0.14, 0.0)),
        transform_mesh(create_cylinder(2.22, 2.34, 0.28, radial_segments=24), translation=(0.0, 0.42, 0.0)),
        # Horizontal structural pressure collars (0.62, 3.28, 4.18, 7.36, 8.20)
        transform_mesh(create_cylinder(2.08, 2.12, 0.24, radial_segments=24), translation=(0.0, 0.62, 0.0)),
        transform_mesh(create_cylinder(2.14, 2.14, 0.44, radial_segments=24), translation=(0.0, 3.26, 0.0)),
        transform_mesh(create_cylinder(2.28, 2.28, 0.56, radial_segments=24), translation=(0.0, 3.80, 0.0)),
        transform_mesh(create_cylinder(2.14, 2.14, 0.36, radial_segments=24), translation=(0.0, 4.24, 0.0)),
        transform_mesh(create_cylinder(2.18, 2.24, 0.46, radial_segments=24), translation=(0.0, 7.45, 0.0)),
        transform_mesh(create_cylinder(2.35, 2.35, 0.62, radial_segments=24), translation=(0.0, 8.10, 0.0)),
    ]

    # 6 Heavy vertical containment frame ribs + bolt plates framing glass windows
    for idx in range(6):
        ang = (idx * math.pi * 2.0) / 6.0 + math.pi / 6.0
        cx = math.sin(ang) * 1.94
        cz = math.cos(ang) * 1.94
        steel_parts.append(
            transform_mesh(
                create_beveled_box(0.26, 7.20, 0.32, bevel=0.025, segments=1),
                translation=(cx, 4.05, cz),
                rotation=(0.0, ang, 0.0),
            )
        )
        # Flange collars mid-rib
        steel_parts.append(
            transform_mesh(
                create_box(0.34, 0.22, 0.40),
                translation=(math.sin(ang) * 1.98, 2.00, math.cos(ang) * 1.98),
                rotation=(0.0, ang, 0.0),
            )
        )

    # Heavy curved floor hoses & upper hanging conduits
    hose_parts: list[MeshData] = []
    for sx in (-1.0, 1.0):
        for sz in (-1.0, 1.0):
            # Lower floor intake pipes curving from floor (r ~ 3.1m) into base ring
            pts_low = [
                (sx * 2.42, 0.04, sz * 1.88),
                (sx * 2.34, 0.42, sz * 1.64),
                (sx * 2.18, 0.86, sz * 1.38),
                (sx * 1.90, 0.94, sz * 1.15),
            ]
            hose_parts.append(create_tube_along_curve(pts_low, radius=0.105, tubular_segments=10, radial_segments=8))
            # Upper power conduits draping from catwalk collar up to ceiling ring
            pts_up = [
                (sx * 1.96, 4.18, sz * 1.05),
                (sx * 2.48, 4.88, sz * 1.32),
                (sx * 2.35, 6.25, sz * 1.24),
                (sx * 2.05, 7.52, sz * 1.08),
            ]
            hose_parts.append(create_tube_along_curve(pts_up, radius=0.068, tubular_segments=10, radial_segments=6))

    glass_parts = [
        transform_mesh(create_cylinder(1.78, 1.78, 2.48, radial_segments=24), translation=(0.0, 1.96, 0.0)),
        transform_mesh(create_cylinder(1.74, 1.74, 2.94, radial_segments=24), translation=(0.0, 5.82, 0.0)),
    ]
    amber_parts = [
        transform_mesh(create_cylinder(0.46, 0.56, 1.32, radial_segments=16), translation=(0.0, 1.32, 0.0)),
    ]
    cyan_parts = [
        transform_mesh(create_cylinder(0.84, 0.88, 5.20, radial_segments=18), translation=(0.0, 3.92, 0.0)),
    ]

    return [
        GLBNode(
            name="bio_core_root",
            children=[
                GLBNode(
                    name="bio_core_steel",
                    mesh=bake_vertical_foot_ao(merge_meshes(steel_parts), height=0.6, min_factor=0.42),
                    material=mat_steel,
                ),
                GLBNode(name="bio_core_hoses", mesh=merge_meshes(hose_parts), material=mat_hose),
                GLBNode(name="bio_core_glass", mesh=merge_meshes(glass_parts), material=mat_glass),
                GLBNode(name="bio_core_amber", mesh=merge_meshes(amber_parts), material=mat_amber_core),
                GLBNode(name="bio_core_cyan", mesh=merge_meshes(cyan_parts), material=mat_cyan_column),
            ],
        )
    ]


def build_bio_stasis_pod_nodes(textures: BiolabTextures | None = None) -> list[GLBNode]:
    """Build glowing specimen stasis tank for BIO LAB 01 side chambers (1.16m x 1.16m x 3.20m)."""
    tex = textures or build_biolab_textures()
    mat_steel = _mat_steel(tex, "BioPod_Steel", rough=0.42)
    mat_glass = GLBMaterial(
        name="BioPod_CyanGlass",
        color=0x52F6F4,
        metalness=0.08,
        roughness=0.14,
        opacity=0.46,
        transparent=True,
        double_sided=True,
        emissive=0x24C7D2,
        emissive_intensity=0.95,
    )
    mat_core = GLBMaterial(
        name="BioPod_FluidCore",
        color=0x88FFF6,
        metalness=0.0,
        roughness=0.25,
        emissive=0x38F4EA,
        emissive_intensity=1.6,
    )

    steel_parts = [
        transform_mesh(create_cylinder(0.56, 0.60, 0.44, radial_segments=16), translation=(0.0, 0.22, 0.0)),
        transform_mesh(create_cylinder(0.56, 0.54, 0.36, radial_segments=16), translation=(0.0, 2.98, 0.0)),
        transform_mesh(create_box(1.16, 0.14, 1.16), translation=(0.0, 0.07, 0.0)),
    ]
    for idx in range(4):
        ang = idx * (math.pi * 0.5) + math.pi * 0.25
        steel_parts.append(
            transform_mesh(
                create_cylinder(0.036, 0.036, 2.48, radial_segments=8),
                translation=(math.sin(ang) * 0.50, 1.62, math.cos(ang) * 0.50),
            )
        )

    glass = transform_mesh(create_cylinder(0.45, 0.45, 2.38, radial_segments=16), translation=(0.0, 1.62, 0.0))
    core = transform_mesh(create_cylinder(0.18, 0.20, 1.90, radial_segments=12), translation=(0.0, 1.56, 0.0))

    return [
        GLBNode(
            name="bio_stasis_pod_root",
            children=[
                GLBNode(
                    name="bio_pod_steel",
                    mesh=bake_vertical_foot_ao(merge_meshes(steel_parts), height=0.4, min_factor=0.45),
                    material=mat_steel,
                ),
                GLBNode(name="bio_pod_glass", mesh=glass, material=mat_glass),
                GLBNode(name="bio_pod_core", mesh=core, material=mat_core),
            ],
        )
    ]


def build_bio_server_rack_nodes(textures: BiolabTextures | None = None) -> list[GLBNode]:
    """Build heavy steel server rack cabinet with red & cyan status LEDs (0.96m x 1.00m x 2.35m)."""
    tex = textures or build_biolab_textures()
    mat_chassis = _mat_steel(tex, "BioServer_Chassis", rough=0.44)
    mat_face = GLBMaterial(
        name="BioServer_FrontFace",
        color=0xFFFFFF,
        metalness=0.68,
        roughness=0.48,
        base_color_png=tex.server_albedo,
        metallic_roughness_png=tex.server_mr,
        emissive=0xFFFFFF,
        emissive_intensity=1.7,
        emissive_png=tex.server_emissive,
    )
    chassis_parts = [
        transform_mesh(create_beveled_box(0.96, 2.32, 0.94, bevel=0.02, segments=1), translation=(0.0, 1.16, 0.0)),
        # Top cable exhaust cowl
        transform_mesh(create_box(0.76, 0.14, 0.72), translation=(0.0, 2.38, 0.0)),
    ]
    # Twin front/back perforated illuminated faces (+Z and -Z) so racks look detailed from either corridor direction
    front_faces = merge_meshes([
        transform_mesh(create_box(0.88, 2.12, 0.02, uv_scale=1.0), translation=(0.0, 1.16, 0.475)),
        transform_mesh(create_box(0.88, 2.12, 0.02, uv_scale=1.0), translation=(0.0, 1.16, -0.475)),
    ])
    return [
        GLBNode(
            name="bio_server_rack_root",
            children=[
                GLBNode(
                    name="bio_rack_chassis",
                    mesh=bake_vertical_foot_ao(merge_meshes(chassis_parts), height=0.4, min_factor=0.45),
                    material=mat_chassis,
                ),
                GLBNode(name="bio_rack_face", mesh=front_faces, material=mat_face),
            ],
        )
    ]


def build_bio_desk_crt_nodes(textures: BiolabTextures | None = None) -> list[GLBNode]:
    """Build metal lab desk + retro CRT monitor + keyboard (1.72m x 0.86m x 1.24m)."""
    tex = textures or build_biolab_textures()
    mat_steel = _mat_steel(tex, "BioDesk_Metal", rough=0.52)
    mat_crt_case = GLBMaterial(name="BioDesk_CRTCase", color=0x82877C, metalness=0.06, roughness=0.68)
    mat_screen = GLBMaterial(
        name="BioDesk_CRTScreen",
        color=0xFFFFFF,
        metalness=0.05,
        roughness=0.22,
        base_color_png=tex.crt_screen_albedo,
        emissive=0x38D8C8,
        emissive_intensity=0.85,
        emissive_png=tex.crt_screen_albedo,
    )

    metal_parts = [
        # Desktop surface (y = 0.76m)
        transform_mesh(create_beveled_box(1.72, 0.05, 0.84, bevel=0.01, segments=1), translation=(0.0, 0.76, 0.0)),
        # Left drawer cabinet + right H-legs
        transform_mesh(create_box(0.46, 0.72, 0.74), translation=(-0.56, 0.36, 0.0)),
        transform_mesh(create_box(0.06, 0.74, 0.72), translation=(0.74, 0.37, 0.0)),
        transform_mesh(create_box(1.18, 0.22, 0.04), translation=(0.14, 0.62, -0.32)),
    ]
    crt_parts = [
        # CRT monitor stand, main housing & deep cathode rear box
        transform_mesh(create_box(0.28, 0.05, 0.26), translation=(0.10, 0.81, -0.06)),
        transform_mesh(create_beveled_box(0.46, 0.40, 0.26, bevel=0.018, segments=1), translation=(0.10, 1.03, -0.04)),
        transform_mesh(create_box(0.32, 0.28, 0.20), translation=(0.10, 1.02, -0.22)),
        # Secondary terminal tower + keyboard
        transform_mesh(create_box(0.24, 0.38, 0.44), translation=(-0.52, 0.97, -0.08)),
        transform_mesh(create_box(0.44, 0.03, 0.17), translation=(0.10, 0.80, 0.20)),
    ]
    screen = transform_mesh(create_box(0.36, 0.28, 0.018, uv_scale=1.0), translation=(0.10, 1.04, 0.092))

    return [
        GLBNode(
            name="bio_desk_crt_root",
            children=[
                GLBNode(
                    name="bio_desk_frame",
                    mesh=bake_vertical_foot_ao(merge_meshes(metal_parts), height=0.28, min_factor=0.52),
                    material=mat_steel,
                ),
                GLBNode(name="bio_desk_crt", mesh=merge_meshes(crt_parts), material=mat_crt_case),
                GLBNode(name="bio_desk_screen", mesh=screen, material=mat_screen),
            ],
        )
    ]


def build_bio_pelican_case_nodes(textures: BiolabTextures | None = None) -> list[GLBNode]:
    """Build rugged olive polymer Pelican military gear case (1.28m x 0.84m x 0.62m)."""
    tex = textures or build_biolab_textures()
    mat_olive = GLBMaterial(
        name="BioCase_OlivePolymer",
        color=0xFFFFFF,
        metalness=0.08,
        roughness=0.68,
        base_color_png=tex.olive_case_albedo,
        metallic_roughness_png=tex.olive_case_mr,
    )
    mat_latch = GLBMaterial(name="BioCase_DarkHardware", color=0x1D201E, metalness=0.55, roughness=0.48)

    body_parts = [
        transform_mesh(create_beveled_box(1.24, 0.46, 0.80, bevel=0.025, segments=1), translation=(0.0, 0.23, 0.0)),
        transform_mesh(create_beveled_box(1.28, 0.14, 0.84, bevel=0.02, segments=1), translation=(0.0, 0.52, 0.0)),
    ]
    for rx in (-0.36, 0.0, 0.36):
        body_parts.append(transform_mesh(create_box(0.09, 0.04, 0.85), translation=(rx, 0.60, 0.0)))

    hardware_parts = []
    for lx in (-0.36, 0.36):
        hardware_parts.append(transform_mesh(create_box(0.08, 0.14, 0.04), translation=(lx, 0.47, 0.42)))
        hardware_parts.append(transform_mesh(create_box(0.08, 0.14, 0.04), translation=(lx, 0.47, -0.42)))

    return [
        GLBNode(
            name="bio_pelican_case_root",
            children=[
                GLBNode(
                    name="bio_case_body",
                    mesh=bake_vertical_foot_ao(merge_meshes(body_parts), height=0.25, min_factor=0.52),
                    material=mat_olive,
                ),
                GLBNode(name="bio_case_hardware", mesh=merge_meshes(hardware_parts), material=mat_latch),
            ],
        )
    ]


def build_bio_stair_nodes(textures: BiolabTextures | None = None) -> list[GLBNode]:
    """Build 16-step industrial steel staircase rising +Z along [0 -> 4.80m], Y [0 -> 3.80m], width 2.20m."""
    tex = textures or build_biolab_textures()
    mat_steel = _mat_steel(tex, "BioStair_Steel", rough=0.44)
    mat_grate = GLBMaterial(
        name="BioStair_Grate",
        color=0xFFFFFF,
        metalness=0.82,
        roughness=0.44,
        base_color_png=tex.grate_rgba,
        metallic_roughness_png=tex.grate_mr,
        normal_png=tex.grate_normal,
        normal_scale=1.1,
        alpha_mode="MASK",
        alpha_cutoff=0.45,
        double_sided=True,
    )

    frame_parts: list[MeshData] = []
    tread_parts: list[MeshData] = []
    num_steps = 16
    rise = 3.80 / num_steps  # 0.2375m (< 0.44m Auto Step-Up threshold!)
    run = 4.80 / num_steps   # 0.30m tread depth
    width = 2.20
    hw = width * 0.5

    # Sloped side steel stringer beams (clipped cleanly >= y=0)
    slope_len = math.hypot(4.80, 3.80) - 0.14
    pitch = math.atan2(3.80, 4.80)
    for sx in (-hw + 0.06, hw - 0.06):
        frame_parts.append(
            transform_mesh(
                create_box(0.08, 0.22, slope_len),
                translation=(sx, 1.96, 2.40),
                rotation=(-pitch, 0.0, 0.0),
            )
        )
        # Handrail top bar + knee bar along each stringer
        frame_parts.append(
            transform_mesh(
                create_cylinder(0.026, 0.026, slope_len, radial_segments=8),
                translation=(sx, 2.94, 2.40),
                rotation=(math.pi * 0.5 - pitch, 0.0, 0.0),
            )
        )
        frame_parts.append(
            transform_mesh(
                create_cylinder(0.020, 0.020, slope_len, radial_segments=6),
                translation=(sx, 2.48, 2.40),
                rotation=(math.pi * 0.5 - pitch, 0.0, 0.0),
            )
        )
        # Stanchion vertical posts every 4 steps
        for k in (0, 4, 8, 12, 16):
            py = k * rise
            pz = k * run
            frame_parts.append(
                transform_mesh(
                    create_cylinder(0.024, 0.024, 1.02, radial_segments=8),
                    translation=(sx, py + 0.51, pz),
                )
            )

    # Individual perforated steel-grate tread steps
    for i in range(num_steps):
        sy = (i + 1) * rise - 0.025
        sz = (i + 0.5) * run
        tread_parts.append(
            transform_mesh(
                create_box(width - 0.14, 0.04, run + 0.01, uv_scale=2.2),
                translation=(0.0, sy, sz),
            )
        )

    return [
        GLBNode(
            name="bio_stair_root",
            children=[
                GLBNode(
                    name="bio_stair_frame",
                    mesh=bake_vertical_foot_ao(merge_meshes(frame_parts), height=0.45, min_factor=0.55),
                    material=mat_steel,
                ),
                GLBNode(
                    name="bio_stair_treads",
                    mesh=merge_meshes(tread_parts),
                    material=mat_grate,
                ),
            ],
        )
    ]


def build_bio_blast_door_nodes(textures: BiolabTextures | None = None) -> list[GLBNode]:
    """Build recessed industrial bulkhead portal frame + hazard-striped open blast doors (4.2m wide x 3.2m tall)."""
    tex = textures or build_biolab_textures()
    mat_steel = _mat_steel(tex, "BioDoor_Steel", rough=0.44)
    mat_hazard = GLBMaterial(
        name="BioDoor_HazardStripe",
        color=0xFFFFFF,
        metalness=0.14,
        roughness=0.58,
        base_color_png=tex.hazard_albedo,
        metallic_roughness_png=tex.hazard_mr,
    )

    frame_parts: list[MeshData] = [
        # Heavy lintel header + side door jamb pillars (walk-through opening x in [-1.85, +1.85], y in [0, 2.85])
        transform_mesh(create_beveled_box(4.40, 0.34, 0.58, bevel=0.025, segments=1), translation=(0.0, 3.02, 0.0)),
        transform_mesh(create_beveled_box(0.32, 3.16, 0.56, bevel=0.02, segments=1), translation=(-2.04, 1.58, 0.0)),
        transform_mesh(create_beveled_box(0.32, 3.16, 0.56, bevel=0.02, segments=1), translation=(2.04, 1.58, 0.0)),
        # Open sliding heavy blast doors retracted slightly inside portal jambs
        transform_mesh(create_box(0.68, 2.78, 0.14), translation=(-1.62, 1.39, 0.16)),
        transform_mesh(create_box(0.68, 2.78, 0.14), translation=(1.62, 1.39, 0.16)),
    ]
    hazard_parts = [
        transform_mesh(create_box(0.66, 0.88, 0.155, uv_scale=1.1), translation=(-1.62, 0.46, 0.16)),
        transform_mesh(create_box(0.66, 0.88, 0.155, uv_scale=1.1), translation=(1.62, 0.46, 0.16)),
        transform_mesh(create_box(3.72, 0.05, 0.50, uv_scale=0.6), translation=(0.0, 0.025, 0.0)),
    ]
    return [
        GLBNode(
            name="bio_blast_door_root",
            children=[
                GLBNode(
                    name="bio_door_frame",
                    mesh=bake_vertical_foot_ao(merge_meshes(frame_parts), height=0.45, min_factor=0.45),
                    material=mat_steel,
                ),
                GLBNode(name="bio_door_hazard", mesh=merge_meshes(hazard_parts), material=mat_hazard),
            ],
        )
    ]
