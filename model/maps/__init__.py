"""Procedural PBR military map assets and shared layout/collider definitions."""

from .container import build_container_nodes
from .biolab_assets import (
    build_bio_blast_door_nodes,
    build_bio_core_nodes,
    build_bio_desk_crt_nodes,
    build_bio_pelican_case_nodes,
    build_bio_server_rack_nodes,
    build_bio_stair_nodes,
    build_bio_stasis_pod_nodes,
)
from .biolab_map_builder import build_unified_biolab_glb
from .biolab_spec import (
    BIOLAB_BOUNDS,
    build_biolab_colliders,
    build_biolab_layout,
    export_biolab_shared_json,
)
from .biolab_textures import BiolabTextures, build_biolab_textures
from .desert_assets import (
    build_desert_ammo_crate_nodes,
    build_desert_catwalk_stair_nodes,
    build_desert_cliff_buttress_nodes,
    build_desert_jeep_nodes,
    build_desert_jersey_barrier_nodes,
    build_desert_radar_nodes,
    build_desert_rock_cluster_nodes,
    build_desert_sandbag_nodes,
    build_desert_suspension_bridge_nodes,
    build_desert_watchtower_nodes,
)
from .desert_map_builder import build_unified_desert_glb
from .desert_spec import (
    DESERT_BOUNDS,
    build_desert_colliders,
    build_desert_heightfield,
    build_desert_layout,
    export_desert_shared_json,
    sample_desert_height,
)
from .desert_textures import DesertTextures, build_desert_textures, write_desert_surface_pngs
from .harbor_map_builder import build_unified_harbor_glb
from .harbor_spec import (
    HARBOR_BOUNDS,
    build_harbor_colliders,
    build_harbor_layout,
    export_harbor_shared_json,
)
from .layout_spec import (
    MILITARY_BOUNDS,
    build_military_colliders,
    build_military_layout,
    export_military_shared_json,
)
from .military_map_builder import build_unified_military_glb
from .props import (
    build_barbed_wire_nodes,
    build_concrete_wall_nodes,
    build_fence_nodes,
    build_oil_barrel_nodes,
    build_sandbag_nodes,
    build_tire_stack_nodes,
    build_wood_crate_nodes,
    build_wood_pallet_nodes,
)
from .textures import MilitaryMapTextures, build_military_textures
from .unified_builder import (
    UnifiedBvhInstance,
    UnifiedInstancedBatch,
    assemble_unified_map_glb,
    write_maps_manifest,
)
from .warehouse import build_warehouse_nodes
from .watchtower import build_watchtower_nodes
from .wrecked_truck import build_wrecked_truck_nodes

__all__ = [
    "BIOLAB_BOUNDS",
    "BiolabTextures",
    "DESERT_BOUNDS",
    "DesertTextures",
    "HARBOR_BOUNDS",
    "MILITARY_BOUNDS",
    "MilitaryMapTextures",
    "UnifiedBvhInstance",
    "UnifiedInstancedBatch",
    "assemble_unified_map_glb",
    "build_barbed_wire_nodes",
    "build_bio_blast_door_nodes",
    "build_bio_core_nodes",
    "build_bio_desk_crt_nodes",
    "build_bio_pelican_case_nodes",
    "build_bio_server_rack_nodes",
    "build_bio_stair_nodes",
    "build_bio_stasis_pod_nodes",
    "build_biolab_colliders",
    "build_biolab_layout",
    "build_biolab_textures",
    "build_concrete_wall_nodes",
    "build_container_nodes",
    "build_desert_ammo_crate_nodes",
    "build_desert_catwalk_stair_nodes",
    "build_desert_cliff_buttress_nodes",
    "build_desert_colliders",
    "build_desert_heightfield",
    "build_desert_jeep_nodes",
    "build_desert_jersey_barrier_nodes",
    "build_desert_layout",
    "build_desert_radar_nodes",
    "build_desert_rock_cluster_nodes",
    "build_desert_sandbag_nodes",
    "build_desert_suspension_bridge_nodes",
    "build_desert_textures",
    "build_desert_watchtower_nodes",
    "build_fence_nodes",
    "build_harbor_colliders",
    "build_harbor_layout",
    "build_unified_biolab_glb",
    "build_unified_desert_glb",
    "build_unified_harbor_glb",
    "build_unified_military_glb",
    "build_military_colliders",
    "build_military_layout",
    "build_military_textures",
    "build_oil_barrel_nodes",
    "build_sandbag_nodes",
    "build_tire_stack_nodes",
    "build_warehouse_nodes",
    "build_watchtower_nodes",
    "build_wood_crate_nodes",
    "build_wood_pallet_nodes",
    "build_wrecked_truck_nodes",
    "export_biolab_shared_json",
    "export_desert_shared_json",
    "export_harbor_shared_json",
    "export_military_shared_json",
    "sample_desert_height",
    "write_desert_surface_pngs",
    "write_maps_manifest",
]
