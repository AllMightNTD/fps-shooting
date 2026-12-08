#!/usr/bin/env python3
"""Convert the 7 512x512 RGBA Elimination Medal PNGs into optimized WebP assets under public/assets/."""

from __future__ import annotations

import os
import numpy as np
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
ASSETS_DIR = os.path.join(ROOT, "public", "assets")

MEDAL_MAP = [
    ("ONE_KILL.png", "medal_1_kill.webp"),
    ("TWO_KILL.png", "medal_2_kill.webp"),
    ("THREE_KILL.png", "medal_3_kill.webp"),
    ("FOUR_KILL.png", "medal_4_kill.webp"),
    ("FIVE_KILL.png", "medal_5_kill.webp"),
    ("SIX_KILL.png", "medal_6_kill.webp"),
    ("ACE_KILL.png", "medal_ace_kill.webp"),
]


def prepare_medals() -> None:
    os.makedirs(ASSETS_DIR, exist_ok=True)
    for src_name, dst_name in MEDAL_MAP:
        src_path = os.path.join(ROOT, src_name)
        dst_path = os.path.join(ASSETS_DIR, dst_name)
        with Image.open(src_path) as im:
            rgba = im.convert("RGBA")
            arr = np.array(rgba, dtype=np.uint8)
            h, w, _ = arr.shape

            # Strip faint isolated dust (< 18 alpha) and feather outer 8px border smoothly
            alpha = arr[:, :, 3].astype(np.float32)
            alpha[alpha < 18.0] = 0.0

            yy, xx = np.mgrid[0:h, 0:w]
            edge_dist = np.minimum(np.minimum(xx, w - 1 - xx), np.minimum(yy, h - 1 - yy))
            edge_mask = np.clip(edge_dist / 8.0, 0.0, 1.0)
            arr[:, :, 3] = np.clip(alpha * edge_mask, 0.0, 255.0).astype(np.uint8)

            # Premultiplied-safe cleanup: zero RGB where fully transparent to maximize WebP compression
            zero_mask = arr[:, :, 3] == 0
            arr[zero_mask, :3] = 0

            out_im = Image.fromarray(arr, mode="RGBA")
            out_im.save(dst_path, format="WEBP", quality=92, method=6)
            print(f"[prepare_kill_medals] {src_name} -> {dst_name} ({os.path.getsize(dst_path) / 1024:.1f} KB)")


if __name__ == "__main__":
    prepare_medals()

