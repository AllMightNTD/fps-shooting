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
    build_unified_biolab_glb,
    build_unified_desert_glb,
    build_unified_harbor_glb,
    build_unified_military_glb,
    export_biolab_shared_json,
    export_desert_shared_json,
    export_harbor_shared_json,
    export_military_shared_json,
    write_maps_manifest,
)
from model.weapons import (
    build_awm_glb,
    build_knife_viewmodel_glb,
    build_knife_world_glb,
    build_m416_nodes,
    build_pistol_glb,
)

ALL_MAP_IDS: tuple[str, ...] = ("military", "biolab", "desert", "harbor")


@dataclass(frozen=True)
class BuildArtifact:
    """Summary of a generated 3D asset."""

    name: str
    glb_path: Path
    bundle_path: Path | None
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
        ("knife", lambda: build_knife_world_glb(texture_size=texture_size)),
        ("knife_vm", lambda: build_knife_viewmodel_glb(texture_size=texture_size)),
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


def build_fps_arms_variant_assets(assets_dir: Path, texture_size: int = 1024) -> list[Path]:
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


def prune_legacy_map_assets(output_dir: Path, assets_dir: Path) -> list[Path]:
    """Remove obsolete split map GLBs, map JS bundles, and standalone surface PNGs."""
    kept_glbs = {f"map_{m}.glb" for m in ALL_MAP_IDS}
    removed: list[Path] = []
    if output_dir.is_dir():
        for path in sorted(output_dir.glob("map_*.glb")):
            if path.name not in kept_glbs:
                path.unlink()
                removed.append(path)
        for path in sorted(output_dir.glob("map_*.bundle.js")):
            path.unlink()
            removed.append(path)
    if assets_dir.is_dir():
        for pattern in ("biolab_*.png", "desert_*.png"):
            for path in sorted(assets_dir.glob(pattern)):
                path.unlink()
                removed.append(path)
    return removed


def build_unified_maps(
    output_dir: Path,
    map_ids: Sequence[str] = ALL_MAP_IDS,
    texture_size: int = 512,
    seed: int = 42,
    shared_maps_dir: Path | None = None,
    manifest_js_path: Path | None = None,
    assets_dir: Path | None = None,
    prune_legacy: bool = True,
) -> tuple[list[BuildArtifact], dict[str, object]]:
    """Build unified single-GLB map assets, export shared JSONs, prune legacy files, and write manifest."""
    if not map_ids:
        raise ValueError("map_ids must not be empty")
    invalid = [m for m in map_ids if m not in ALL_MAP_IDS]
    if invalid:
        raise ValueError(f"Unknown map id(s): {invalid}")

    repo_root = Path(__file__).resolve().parents[1]
    default_shared = repo_root / "shared" / "maps"
    target_shared = Path(shared_maps_dir) if shared_maps_dir is not None else default_shared
    target_js = Path(manifest_js_path) if manifest_js_path is not None else repo_root / "public" / "js" / "maps_manifest.js"
    target_assets = Path(assets_dir) if assets_dir is not None else repo_root / "public" / "assets"
    custom_shared = target_shared.resolve() != default_shared.resolve()

    output_dir.mkdir(parents=True, exist_ok=True)
    prop_tex = min(256, texture_size)
    surf_tex = min(512, texture_size)

    def _export_shared(map_id: str) -> None:
        if map_id == "military":
            js_p = target_shared / "military_map_data.js" if custom_shared else None
            export_military_shared_json(target_shared, js_out_path=js_p)
        elif map_id == "biolab":
            js_p = target_shared / "biolab_map_data.js" if custom_shared else None
            export_biolab_shared_json(target_shared, js_out_path=js_p)
        elif map_id == "desert":
            export_desert_shared_json(target_shared, write_browser_module=not custom_shared)
        elif map_id == "harbor":
            export_harbor_shared_json(target_shared)

    builders = {
        "military": lambda: build_unified_military_glb(tex_size=prop_tex, surface_size=surf_tex, seed=seed + 59),
        "biolab": lambda: build_unified_biolab_glb(tex_size=prop_tex, surface_size=surf_tex, seed=seed + 665),
        "desert": lambda: build_unified_desert_glb(tex_size=prop_tex, surface_size=surf_tex, seed=seed + 867),
        "harbor": lambda: build_unified_harbor_glb(tex_size=surf_tex),
    }

    artifacts: list[BuildArtifact] = []
    for map_id in map_ids:
        _export_shared(map_id)
        glb_bytes = builders[map_id]()
        stats = inspect_glb_stats(glb_bytes)
        glb_path = output_dir / f"map_{map_id}.glb"
        glb_path.write_bytes(glb_bytes)
        artifacts.append(
            BuildArtifact(
                name=f"map_{map_id}",
                glb_path=glb_path,
                bundle_path=None,
                glb_bytes_len=len(glb_bytes),
                bundle_bytes_len=0,
                node_count=stats["nodes"],
                mesh_count=stats["meshes"],
                total_vertices=stats["vertices"],
                total_triangles=stats["triangles"],
            )
        )

    if prune_legacy:
        prune_legacy_map_assets(output_dir=output_dir, assets_dir=target_assets)

    present_ids = tuple(m for m in ALL_MAP_IDS if (output_dir / f"map_{m}.glb").is_file())
    manifest = write_maps_manifest(
        dist_dir=output_dir,
        shared_maps_dir=target_shared,
        js_out_path=target_js,
        map_ids=present_ids,
    )
    return artifacts, manifest


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build procedural PBR 3D models for FPS.html")
    parser.add_argument(
        "--out",
        type=Path,
        default=Path(__file__).resolve().parent / "dist",
        help="Output directory for .glb and .bundle.js files",
    )
    parser.add_argument("--tex-size", type=int, default=None, help="PBR texture size (power of 2; default 1024 for --arms-only, 512 otherwise)")
    parser.add_argument("--seed", type=int, default=42, help="Deterministic RNG seed")
    parser.add_argument("--maps", action="store_true", help="Build all 4 unified map_<id>.glb models, shared JSONs, and manifest, and prune legacy split map assets")
    parser.add_argument("--map", choices=ALL_MAP_IDS, default=None, help="Build a single unified map_<id>.glb, export its shared JSON, and refresh maps_manifest")
    parser.add_argument("--military-only", action="store_true", help="Alias for --map military")
    parser.add_argument("--biolab-only", action="store_true", help="Alias for --map biolab")
    parser.add_argument("--desert-only", action="store_true", help="Alias for --map desert")
    parser.add_argument("--harbor-only", action="store_true", help="Alias for --map harbor")
    parser.add_argument("--arms-only", action="store_true", help="Build only fps_arms.glb/.bundle.js and female arm variant PNGs without overwriting Blender-baked soldiers")
    parser.add_argument("--weapons-only", action="store_true", help="Build only m416, pistol, and awm .glb/.bundle.js without overwriting Blender-baked soldiers")
    parser.add_argument("--awm-only", action="store_true", help="Build only awm.glb/.bundle.js without overwriting Blender-baked soldiers")
    parser.add_argument("--knife-only", action="store_true", help="Build only knife.glb/.bundle.js and knife_vm.glb/.bundle.js")
    parser.add_argument("--all", action="store_true", help="Build both weapon/character models and unified map models")
    args = parser.parse_args(argv)

    tex_size = args.tex_size if args.tex_size is not None else (1024 if args.arms_only else 512)
    results: list[BuildArtifact] = []
    variant_paths: list[Path] = []
    assets_dir = Path(__file__).resolve().parents[1] / "public" / "assets"

    alias_map = next(
        (
            m
            for flag, m in (
                (args.military_only, "military"),
                (args.biolab_only, "biolab"),
                (args.desert_only, "desert"),
                (args.harbor_only, "harbor"),
            )
            if flag
        ),
        None,
    )
    if args.map is not None:
        selected_maps: tuple[str, ...] = (args.map,)
    elif alias_map is not None:
        selected_maps = (alias_map,)
    elif args.maps or args.all:
        selected_maps = ALL_MAP_IDS
    else:
        selected_maps = ()

    non_map_only = args.awm_only or args.arms_only or args.weapons_only or args.knife_only
    if args.awm_only:
        args.out.mkdir(parents=True, exist_ok=True)
        glb_bytes = build_awm_glb(texture_size=tex_size)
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
        glb_bytes = build_fps_arms_glb(texture_size=tex_size)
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
        variant_paths = build_fps_arms_variant_assets(assets_dir, texture_size=tex_size)
    elif args.knife_only:
        args.out.mkdir(parents=True, exist_ok=True)
        knife_specs = [
            ("knife", lambda: build_knife_world_glb(texture_size=tex_size)),
            ("knife_vm", lambda: build_knife_viewmodel_glb(texture_size=tex_size)),
        ]
        for k_name, build_fn in knife_specs:
            glb_bytes = build_fn()
            stats = inspect_glb_stats(glb_bytes)
            glb_path = args.out / f"{k_name}.glb"
            bundle_path = args.out / f"{k_name}.bundle.js"
            glb_path.write_bytes(glb_bytes)
            export_js_bundle(glb_bytes, bundle_path, model_key=k_name)
            results.append(
                BuildArtifact(
                    name=k_name,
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
    elif args.weapons_only:
        args.out.mkdir(parents=True, exist_ok=True)
        weapon_specs = [
            ("m416", lambda: export_glb(build_m416_nodes(texture_size=tex_size, seed=args.seed), scene_name="M416_PBR_Scene")),
            ("pistol", lambda: build_pistol_glb(texture_size=tex_size)),
            ("awm", lambda: build_awm_glb(texture_size=tex_size)),
            ("knife", lambda: build_knife_world_glb(texture_size=tex_size)),
            ("knife_vm", lambda: build_knife_viewmodel_glb(texture_size=tex_size)),
        ]
        for w_name, build_fn in weapon_specs:
            glb_bytes = build_fn()
            stats = inspect_glb_stats(glb_bytes)
            glb_path = args.out / f"{w_name}.glb"
            bundle_path = args.out / f"{w_name}.bundle.js"
            glb_path.write_bytes(glb_bytes)
            export_js_bundle(glb_bytes, bundle_path, model_key=w_name)
            results.append(
                BuildArtifact(
                    name=w_name,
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
    elif args.all or not selected_maps:
        results.extend(build_all(output_dir=args.out, texture_size=tex_size, seed=args.seed))
        variant_paths = build_fps_arms_variant_assets(assets_dir, texture_size=tex_size)

    if selected_maps and not non_map_only:
        map_artifacts, _ = build_unified_maps(
            output_dir=args.out,
            map_ids=selected_maps,
            texture_size=tex_size,
            seed=args.seed,
            assets_dir=assets_dir,
            prune_legacy=bool(args.maps or args.all),
        )
        results.extend(map_artifacts)

    for item in results:
        bundle_info = (
            f", {item.bundle_path} ({item.bundle_bytes_len:,} B)"
            if item.bundle_path is not None
            else ""
        )
        print(
            f"[model.build] {item.name}: "
            f"{item.glb_path} ({item.glb_bytes_len:,} B){bundle_info} | "
            f"nodes={item.node_count}, meshes={item.mesh_count}, "
            f"verts={item.total_vertices:,}, tris={item.total_triangles:,}"
        )
    for vp in variant_paths:
        print(f"[model.build] asset_tex: {vp} ({vp.stat().st_size:,} B)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

