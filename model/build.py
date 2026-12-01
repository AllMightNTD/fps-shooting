"""CLI builder that generates .glb and CORS-free .bundle.js assets in model/dist/."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import json
from pathlib import Path
import struct
from typing import Sequence

from model.characters import build_fps_arms_glb, build_fps_arms_variant_textures, build_soldier_nodes
from model.core import export_glb, export_js_bundle
from model.maps import (
    build_barbed_wire_nodes,
    build_bio_blast_door_nodes,
    build_bio_core_nodes,
    build_bio_desk_crt_nodes,
    build_bio_pelican_case_nodes,
    build_bio_server_rack_nodes,
    build_bio_stair_nodes,
    build_bio_stasis_pod_nodes,
    build_biolab_textures,
    build_concrete_wall_nodes,
    build_container_nodes,
    build_fence_nodes,
    build_military_textures,
    build_oil_barrel_nodes,
    build_sandbag_nodes,
    build_tire_stack_nodes,
    build_warehouse_nodes,
    build_watchtower_nodes,
    build_wood_crate_nodes,
    build_wood_pallet_nodes,
    build_wrecked_truck_nodes,
    export_biolab_shared_json,
    export_military_shared_json,
)
from model.weapons import build_awm_glb, build_m416_nodes, build_pistol_glb


@dataclass(frozen=True)
class BuildArtifact:
    """Summary of a generated 3D weapon asset."""

    name: str
    glb_path: Path
    bundle_path: Path
    glb_bytes_len: int
    bundle_bytes_len: int
    node_count: int
    mesh_count: int
    total_vertices: int
    total_triangles: int


def inspect_glb_stats(glb_bytes: bytes) -> dict[str, int]:
    """Parse GLB header and JSON chunk to verify format compliance and gather stats."""
    if len(glb_bytes) < 20:
        raise ValueError("GLB payload too small")
    magic, version, total_len = struct.unpack_from("<III", glb_bytes, 0)
    if magic != 0x46546C67:
        raise ValueError(f"Invalid GLB magic: 0x{magic:08x}")
    if version != 2:
        raise ValueError(f"Unsupported glTF version: {version}")
    if total_len != len(glb_bytes):
        raise ValueError(f"GLB length mismatch: header={total_len}, actual={len(glb_bytes)}")

    json_len, json_type = struct.unpack_from("<II", glb_bytes, 12)
    if json_type != 0x4E4F534A:
        raise ValueError("First GLB chunk must be JSON")
    gltf = json.loads(glb_bytes[20 : 20 + json_len].decode("utf-8"))

    accessors = gltf.get("accessors", [])
    total_verts = 0
    total_tris = 0
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            pos_idx = prim["attributes"]["POSITION"]
            total_verts += accessors[pos_idx]["count"]
            if "indices" in prim:
                total_tris += accessors[prim["indices"]]["count"] // 3

    return {
        "nodes": len(gltf.get("nodes", [])),
        "meshes": len(gltf.get("meshes", [])),
        "materials": len(gltf.get("materials", [])),
        "textures": len(gltf.get("textures", [])),
        "vertices": total_verts,
        "triangles": total_tris,
    }


def build_all(output_dir: Path, texture_size: int = 512, seed: int = 42) -> list[BuildArtifact]:
    """Build all registered 3D weapon and character models into ``output_dir``."""
    output_dir.mkdir(parents=True, exist_ok=True)
    glove_size = max(64, texture_size // 2)
    models_spec = [
        ("m416", lambda: export_glb(build_m416_nodes(texture_size=texture_size, seed=seed), scene_name="M416_PBR_Scene")),
        ("pistol", lambda: build_pistol_glb(texture_size=texture_size)),
        ("awm", lambda: build_awm_glb(texture_size=texture_size)),
        ("fps_arms", lambda: build_fps_arms_glb(texture_size=texture_size)),
        ("soldier", lambda: export_glb(build_soldier_nodes(tex_size=glove_size, seed=seed), scene_name="Soldier_PBR_Scene")),
    ]
    artifacts: list[BuildArtifact] = []

    for name, build_fn in models_spec:
        glb_bytes = build_fn()
        stats = inspect_glb_stats(glb_bytes)

        glb_path = output_dir / f"{name}.glb"
        bundle_path = output_dir / f"{name}.bundle.js"
        glb_path.write_bytes(glb_bytes)
        export_js_bundle(glb_bytes, bundle_path, model_key=name)

        artifacts.append(
            BuildArtifact(
                name=name,
                glb_path=glb_path,
                bundle_path=bundle_path,
                glb_bytes_len=len(glb_bytes),
                bundle_bytes_len=bundle_path.stat().st_size,
                node_count=stats["nodes"],
                mesh_count=stats["meshes"],
                total_vertices=stats["vertices"],
                total_triangles=stats["triangles"],
            )
        )
    return artifacts


def build_biolab_assets(output_dir: Path, texture_size: int = 256, seed: int = 707) -> list[BuildArtifact]:
    """Build all Bio Lab 01 .glb models (+ texture pack PNGs optional for JS surfaces) into ``output_dir``."""
    output_dir.mkdir(parents=True, exist_ok=True)
    bio_tex = build_biolab_textures(tex_size=max(128, min(512, texture_size)), seed=seed)
    bio_specs = [
        ("map_bio_core", lambda: export_glb(build_bio_core_nodes(bio_tex), scene_name="Map_BioCore_Scene")),
        ("map_bio_stasis_pod", lambda: export_glb(build_bio_stasis_pod_nodes(bio_tex), scene_name="Map_BioPod_Scene")),
        ("map_bio_server_rack", lambda: export_glb(build_bio_server_rack_nodes(bio_tex), scene_name="Map_BioRack_Scene")),
        ("map_bio_desk_crt", lambda: export_glb(build_bio_desk_crt_nodes(bio_tex), scene_name="Map_BioDesk_Scene")),
        ("map_bio_pelican_case", lambda: export_glb(build_bio_pelican_case_nodes(bio_tex), scene_name="Map_BioCase_Scene")),
        ("map_bio_stair", lambda: export_glb(build_bio_stair_nodes(bio_tex), scene_name="Map_BioStair_Scene")),
        ("map_bio_blast_door", lambda: export_glb(build_bio_blast_door_nodes(bio_tex), scene_name="Map_BioDoor_Scene")),
    ]
    artifacts: list[BuildArtifact] = []
    for name, build_fn in bio_specs:
        glb_bytes = build_fn()
        stats = inspect_glb_stats(glb_bytes)
        glb_path = output_dir / f"{name}.glb"
        bundle_path = output_dir / f"{name}.bundle.js"
        glb_path.write_bytes(glb_bytes)
        export_js_bundle(glb_bytes, bundle_path, model_key=name)
        artifacts.append(
            BuildArtifact(
                name=name,
                glb_path=glb_path,
                bundle_path=bundle_path,
                glb_bytes_len=len(glb_bytes),
                bundle_bytes_len=bundle_path.stat().st_size,
                node_count=stats["nodes"],
                mesh_count=stats["meshes"],
                total_vertices=stats["vertices"],
                total_triangles=stats["triangles"],
            )
        )
    return artifacts


def write_biolab_surface_pngs(assets_dir: Path, texture_size: int = 256, seed: int = 707) -> list[Path]:
    """Export seamless surface & stencil signage PNGs for public/js/biolab_map.js walls, grating & signs."""
    assets_dir = Path(assets_dir)
    assets_dir.mkdir(parents=True, exist_ok=True)
    bio_tex = build_biolab_textures(tex_size=max(128, min(512, texture_size)), seed=seed)
    files = {
        "biolab_concrete_albedo.png": bio_tex.concrete_albedo,
        "biolab_concrete_mr.png": bio_tex.concrete_mr,
        "biolab_concrete_normal.png": bio_tex.concrete_normal,
        "biolab_steel_albedo.png": bio_tex.steel_albedo,
        "biolab_steel_mr.png": bio_tex.steel_mr,
        "biolab_steel_normal.png": bio_tex.steel_normal,
        "biolab_grate_rgba.png": bio_tex.grate_rgba,
        "biolab_grate_mr.png": bio_tex.grate_mr,
        "biolab_grate_normal.png": bio_tex.grate_normal,
        "biolab_sign_biolab.png": bio_tex.sign_biolab_rgba,
        "biolab_sign_server.png": bio_tex.sign_server_rgba,
        "biolab_sign_catwalk.png": bio_tex.sign_catwalk_rgba,
    }
    written: list[Path] = []
    for fname, payload in files.items():
        out_p = assets_dir / fname
        out_p.write_bytes(payload)
        written.append(out_p)
    return written


def build_map_assets(output_dir: Path, texture_size: int = 256, seed: int = 101) -> list[BuildArtifact]:
    """Build all Khu Quân Sự Cũ 5v5 map .glb/.bundle.js models into ``output_dir``."""
    output_dir.mkdir(parents=True, exist_ok=True)
    map_tex = build_military_textures(tex_size=max(128, min(512, texture_size)), seed=seed)
    map_specs = [
        ("map_container", lambda: export_glb(build_container_nodes(map_tex), scene_name="Map_Container_Scene")),
        ("map_warehouse", lambda: export_glb(build_warehouse_nodes(map_tex), scene_name="Map_Warehouse_Scene")),
        ("map_wrecked_truck", lambda: export_glb(build_wrecked_truck_nodes(map_tex), scene_name="Map_Truck_Scene")),
        ("map_watchtower", lambda: export_glb(build_watchtower_nodes(map_tex), scene_name="Map_Watchtower_Scene")),
        ("map_sandbag", lambda: export_glb(build_sandbag_nodes(map_tex), scene_name="Map_Sandbag_Scene")),
        ("map_concrete_wall", lambda: export_glb(build_concrete_wall_nodes(map_tex), scene_name="Map_ConcreteWall_Scene")),
        ("map_fence", lambda: export_glb(build_fence_nodes(map_tex), scene_name="Map_Fence_Scene")),
        ("map_wood_crate", lambda: export_glb(build_wood_crate_nodes(map_tex), scene_name="Map_WoodCrate_Scene")),
        ("map_oil_barrel", lambda: export_glb(build_oil_barrel_nodes(map_tex), scene_name="Map_OilBarrel_Scene")),
        ("map_wood_pallet", lambda: export_glb(build_wood_pallet_nodes(map_tex), scene_name="Map_WoodPallet_Scene")),
        ("map_tire_stack", lambda: export_glb(build_tire_stack_nodes(map_tex), scene_name="Map_TireStack_Scene")),
        ("map_barbed_wire", lambda: export_glb(build_barbed_wire_nodes(map_tex), scene_name="Map_BarbedWire_Scene")),
    ]
    artifacts: list[BuildArtifact] = []
    for name, build_fn in map_specs:
        glb_bytes = build_fn()
        stats = inspect_glb_stats(glb_bytes)
        glb_path = output_dir / f"{name}.glb"
        bundle_path = output_dir / f"{name}.bundle.js"
        glb_path.write_bytes(glb_bytes)
        export_js_bundle(glb_bytes, bundle_path, model_key=name)
        artifacts.append(
            BuildArtifact(
                name=name,
                glb_path=glb_path,
                bundle_path=bundle_path,
                glb_bytes_len=len(glb_bytes),
                bundle_bytes_len=bundle_path.stat().st_size,
                node_count=stats["nodes"],
                mesh_count=stats["meshes"],
                total_vertices=stats["vertices"],
                total_triangles=stats["triangles"],
            )
        )
    return artifacts


def build_biolab_assets(output_dir: Path, texture_size: int = 256, seed: int = 707) -> list[BuildArtifact]:
    """Build all Bio Lab 01 .glb models (+ texture pack PNGs optional for JS surfaces) into ``output_dir``."""
    output_dir.mkdir(parents=True, exist_ok=True)
    bio_tex = build_biolab_textures(tex_size=max(128, min(512, texture_size)), seed=seed)
    bio_specs = [
        ("map_bio_core", lambda: export_glb(build_bio_core_nodes(bio_tex), scene_name="Map_BioCore_Scene")),
        ("map_bio_stasis_pod", lambda: export_glb(build_bio_stasis_pod_nodes(bio_tex), scene_name="Map_BioPod_Scene")),
        ("map_bio_server_rack", lambda: export_glb(build_bio_server_rack_nodes(bio_tex), scene_name="Map_BioRack_Scene")),
        ("map_bio_desk_crt", lambda: export_glb(build_bio_desk_crt_nodes(bio_tex), scene_name="Map_BioDesk_Scene")),
        ("map_bio_pelican_case", lambda: export_glb(build_bio_pelican_case_nodes(bio_tex), scene_name="Map_BioCase_Scene")),
        ("map_bio_stair", lambda: export_glb(build_bio_stair_nodes(bio_tex), scene_name="Map_BioStair_Scene")),
        ("map_bio_blast_door", lambda: export_glb(build_bio_blast_door_nodes(bio_tex), scene_name="Map_BioDoor_Scene")),
    ]
    artifacts: list[BuildArtifact] = []
    for name, build_fn in bio_specs:
        glb_bytes = build_fn()
        stats = inspect_glb_stats(glb_bytes)
        glb_path = output_dir / f"{name}.glb"
        bundle_path = output_dir / f"{name}.bundle.js"
        glb_path.write_bytes(glb_bytes)
        export_js_bundle(glb_bytes, bundle_path, model_key=name)
        artifacts.append(
            BuildArtifact(
                name=name,
                glb_path=glb_path,
                bundle_path=bundle_path,
                glb_bytes_len=len(glb_bytes),
                bundle_bytes_len=bundle_path.stat().st_size,
                node_count=stats["nodes"],
                mesh_count=stats["meshes"],
                total_vertices=stats["vertices"],
                total_triangles=stats["triangles"],
            )
        )
    return artifacts


def write_biolab_surface_pngs(assets_dir: Path, texture_size: int = 256, seed: int = 707) -> list[Path]:
    """Export seamless surface & stencil signage PNGs for public/js/biolab_map.js walls, grating & signs."""
    assets_dir = Path(assets_dir)
    assets_dir.mkdir(parents=True, exist_ok=True)
    bio_tex = build_biolab_textures(tex_size=max(128, min(512, texture_size)), seed=seed)
    files = {
        "biolab_concrete_albedo.png": bio_tex.concrete_albedo,
        "biolab_concrete_mr.png": bio_tex.concrete_mr,
        "biolab_concrete_normal.png": bio_tex.concrete_normal,
        "biolab_steel_albedo.png": bio_tex.steel_albedo,
        "biolab_steel_mr.png": bio_tex.steel_mr,
        "biolab_steel_normal.png": bio_tex.steel_normal,
        "biolab_grate_rgba.png": bio_tex.grate_rgba,
        "biolab_grate_mr.png": bio_tex.grate_mr,
        "biolab_grate_normal.png": bio_tex.grate_normal,
        "biolab_sign_biolab.png": bio_tex.sign_biolab_rgba,
        "biolab_sign_server.png": bio_tex.sign_server_rgba,
        "biolab_sign_catwalk.png": bio_tex.sign_catwalk_rgba,
    }
    written: list[Path] = []
    for fname, payload in files.items():
        out_p = assets_dir / fname
        out_p.write_bytes(payload)
        written.append(out_p)
    return written


def build_fps_arms_variant_assets(assets_dir: Path, texture_size: int = 512) -> list[Path]:
    """Write standalone PNG PBR maps for character-synced FPP arms runtime swapping."""
    assets_dir = Path(assets_dir)
    assets_dir.mkdir(parents=True, exist_ok=True)
    packs = build_fps_arms_variant_textures(variant="female", texture_size=texture_size)
    written: list[Path] = []
    for key in ("albedo", "mr", "normal", "occ"):
        out_path = assets_dir / f"fps_arms_female_{key}.png"
        out_path.write_bytes(packs[key])
        written.append(out_path)
    return written


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build procedural PBR 3D models for FPS.html")
    parser.add_argument(
        "--out",
        type=Path,
        default=Path(__file__).resolve().parent / "dist",
        help="Output directory for .glb and .bundle.js files",
    )
    parser.add_argument("--tex-size", type=int, default=512, help="PBR texture size (power of 2)")
    parser.add_argument("--seed", type=int, default=42, help="Deterministic RNG seed")
    parser.add_argument("--maps", action="store_true", help="Build only Khu Quân Sự Cũ + Bio Lab map models + shared JSON")
    parser.add_argument("--biolab-only", action="store_true", help="Build only Bio Lab 01 .glb/.bundle.js, shared JSON, and surface PNGs")
    parser.add_argument("--arms-only", action="store_true", help="Build only fps_arms.glb/.bundle.js and female arm variant PNGs without overwriting Blender-baked soldiers")
    parser.add_argument("--awm-only", action="store_true", help="Build only awm.glb/.bundle.js without overwriting Blender-baked soldiers")
    parser.add_argument("--all", action="store_true", help="Build both weapon/character models and map models")
    args = parser.parse_args(argv)

    results: list[BuildArtifact] = []
    variant_paths: list[Path] = []
    assets_dir = Path(__file__).resolve().parents[1] / "public" / "assets"
    if args.awm_only:
        args.out.mkdir(parents=True, exist_ok=True)
        glb_bytes = build_awm_glb(texture_size=args.tex_size)
        stats = inspect_glb_stats(glb_bytes)
        glb_path = args.out / "awm.glb"
        bundle_path = args.out / "awm.bundle.js"
        glb_path.write_bytes(glb_bytes)
        export_js_bundle(glb_bytes, bundle_path, model_key="awm")
        results.append(
            BuildArtifact(
                name="awm",
                glb_path=glb_path,
                bundle_path=bundle_path,
                glb_bytes_len=len(glb_bytes),
                bundle_bytes_len=bundle_path.stat().st_size,
                node_count=stats["nodes"],
                mesh_count=stats["meshes"],
                total_vertices=stats["vertices"],
                total_triangles=stats["triangles"],
            )
        )
    elif args.arms_only:
        args.out.mkdir(parents=True, exist_ok=True)
        glb_bytes = build_fps_arms_glb(texture_size=args.tex_size)
        stats = inspect_glb_stats(glb_bytes)
        glb_path = args.out / "fps_arms.glb"
        bundle_path = args.out / "fps_arms.bundle.js"
        glb_path.write_bytes(glb_bytes)
        export_js_bundle(glb_bytes, bundle_path, model_key="fps_arms")
        results.append(
            BuildArtifact(
                name="fps_arms",
                glb_path=glb_path,
                bundle_path=bundle_path,
                glb_bytes_len=len(glb_bytes),
                bundle_bytes_len=bundle_path.stat().st_size,
                node_count=stats["nodes"],
                mesh_count=stats["meshes"],
                total_vertices=stats["vertices"],
                total_triangles=stats["triangles"],
            )
        )
        variant_paths = build_fps_arms_variant_assets(assets_dir, texture_size=args.tex_size)
    elif args.biolab_only:
        shared_maps_dir = Path(__file__).resolve().parents[1] / "shared" / "maps"
        export_biolab_shared_json(shared_maps_dir)
        results.extend(build_biolab_assets(output_dir=args.out, texture_size=min(256, args.tex_size), seed=args.seed + 665))
        variant_paths = write_biolab_surface_pngs(assets_dir, texture_size=min(256, args.tex_size), seed=args.seed + 665)
    elif not args.maps:
        results.extend(build_all(output_dir=args.out, texture_size=args.tex_size, seed=args.seed))
        variant_paths = build_fps_arms_variant_assets(assets_dir, texture_size=args.tex_size)
    if args.maps or args.all:
        shared_maps_dir = Path(__file__).resolve().parents[1] / "shared" / "maps"
        export_military_shared_json(shared_maps_dir)
        export_biolab_shared_json(shared_maps_dir)
        results.extend(build_map_assets(output_dir=args.out, texture_size=min(256, args.tex_size), seed=args.seed + 59))
        results.extend(build_biolab_assets(output_dir=args.out, texture_size=min(256, args.tex_size), seed=args.seed + 665))
        variant_paths = write_biolab_surface_pngs(assets_dir, texture_size=min(256, args.tex_size), seed=args.seed + 665)
    for item in results:
        print(
            f"[model.build] {item.name}: "
            f"{item.glb_path} ({item.glb_bytes_len:,} B), "
            f"{item.bundle_path} ({item.bundle_bytes_len:,} B) | "
            f"nodes={item.node_count}, meshes={item.mesh_count}, "
            f"verts={item.total_vertices:,}, tris={item.total_triangles:,}"
        )
    for vp in variant_paths:
        print(f"[model.build] asset_tex: {vp} ({vp.stat().st_size:,} B)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

