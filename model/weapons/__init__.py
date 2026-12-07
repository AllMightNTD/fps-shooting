"""Weapon 3D model definitions built on top of ``model.core``."""

from .awm import AWM_METADATA, build_awm_glb
from .knife import KNIFE_CLIP_NAMES, KNIFE_METADATA, build_knife_viewmodel_glb, build_knife_world_glb
from .m416 import M416_METADATA, build_m416_nodes
from .pistol import PISTOL_METADATA, build_pistol_glb

__all__ = [
    "AWM_METADATA",
    "KNIFE_CLIP_NAMES",
    "KNIFE_METADATA",
    "M416_METADATA",
    "PISTOL_METADATA",
    "build_awm_glb",
    "build_knife_viewmodel_glb",
    "build_knife_world_glb",
    "build_m416_nodes",
    "build_pistol_glb",
]

