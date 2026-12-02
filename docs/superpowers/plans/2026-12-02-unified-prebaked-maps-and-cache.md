# Unified Pre-Baked Map Models & Persistent Cache Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pre-bake each map (`military`, `biolab`, `desert`, `harbor`, and future maps) offline into a single self-contained `.glb` model (`model/dist/map_<id>.glb`) with pre-built BVH & baked textures, and add persistent `IndexedDB` caching + tier-aware background preloading in Lobby so starting or switching maps renders immediately without runtime build stalls.

**Architecture:** Offline Python builders under `model/maps/` assemble merged static architecture/terrain, embedded textures/masks, hidden prototype meshes, instanced transform/color tables, and binary Triangle-BVHs into one glTF 2.0 `.glb` per map, emitting `shared/maps/maps_manifest.json` and `public/js/maps_manifest.js`. At runtime, `UnifiedMapLoader` reads cached `.glb` buffers from `IndexedDB` (`map_cache.js`), hydrates `THREE.InstancedMesh` + lightweight per-map GLSL/atmosphere hooks (`map_runtime_hooks.js`), and `scene_manager.js` silently preloads inactive maps in the background after initial Lobby boot.

**Tech Stack:** Python 3 (`numpy`, `Pillow`), glTF 2.0 binary (`.glb`), Three.js r128 (`GLTFLoader`), ES Modules, IndexedDB, Node.js test runner (`node --test`), Playwright.

**Spec:** [2026-12-02-unified-prebaked-maps-design.md](file:///d:/FPS/fps-shooting/docs/superpowers/specs/2026-12-02-unified-prebaked-maps-design.md)

## Global Constraints

- **Cloudflare Pages asset limit:** Every `model/dist/map_<id>.glb` MUST be strictly `< 25 MB` (target `<= 8 MB`).
- **Three.js r128 compatibility:** Standard glTF 2.0 binary (`image/png`, `bufferView`, scene `extras.fpsMapMeta`); zero dependency on `EXT_mesh_gpu_instancing`.
- **Shader invariance:** Preserve `castShadow = true` always-on, parked shadow frustums on Low, and `setWarmupPassActive()` so `compileShader === 0` and `linkProgram === 0` on Low <-> High preset switches.
- **Cache invalidation & fallback:** Hash mismatch in `maps_manifest.json` invalidates only that map in `IndexedDB`; blocked/corrupt/full `IndexedDB` falls back cleanly to `fetch` without crashing.
- **Background preload safety:** Background preload/warmup must never overwrite active camera, `activeMapId`, or `S.fog`/`S.background` if user switches maps or enters a match mid-warmup.
- **Collision & server parity:** `shared/maps/<id>_colliders.json` (including new `harbor_colliders.json`) and pre-baked BVHs must match `server/Match.js` and `server/spawn.js` 1:1.

## Review Focus

1. **Corrupted or truncated `.glb` bytes stored in `IndexedDB`:** Must fail glTF magic/version validation (`0x46546C67`, version 2), evict the bad entry, and re-fetch from network cleanly (tested in Task 7).
2. **`IndexedDB` unavailable or throwing `QuotaExceededError` (private browsing / strict storage):** `getCachedMapBuffer` and `putCachedMapBuffer` must resolve gracefully and never reject `loadMapGlbCached` (tested in Task 7).
3. **Empty/degenerate-triangle mesh passed to Python `bake_triangle_bvh`:** Must return `None` without `ZeroDivisionError` or out-of-bounds buffer reads, and hydrated JS BVH must produce identical raycast hits to `buildTriangleBVH` (tested in Task 1 & Task 8).
4. **User clicks/joins a map while background idle preloader is mid-build or mid-warmup for that same map or another map:** `createMapSwitchGuard` must share the in-flight promise (`inFlightBuilds`) and restore/cancel stale warmup state without corrupting the active map's fog/camera (tested in Task 9).
5. **Pre-baked `desert_colliders.json`, `harbor_colliders.json`, or `military_colliders.json` missing BVH prototypes on non-box objects:** Every `bvhCollision: true` instance referenced in `fpsMapMeta.bvhInstances` must resolve to a valid `bvhProtoIdx` inside `.glb` and pass `raycastShot` bullet occlusion tests (tested in Task 6 & Task 8).

---

### Task 1: GLB Binary Extension & Offline Triangle-BVH Baker

**Files:**
- Create: `model/core/bvh_baker.py`
- Modify: `model/core/glb_exporter.py:208-451`
- Modify: `model/core/__init__.py`
- Test: `model/tests/test_bvh_and_glb.py`

**Interfaces:**
- Consumes: `MeshData` (`model/core/geometry.py`), `pack_glb` / `parse_glb` (`model/core/glb_exporter.py`)
- Produces:
  - `bake_triangle_bvh(positions: np.ndarray, indices: np.ndarray | None, max_leaf_tris: int = 12) -> dict[str, bytes | int] | None` (returns `{"tri_count": int, "node_count": int, "tri_order_bytes": bytes, "node_bounds_bytes": bytes, "node_meta_bytes": bytes}`)
  - `export_glb(root_nodes: list[GLBNode], scene_name: str = "Scene", extra_bin_blobs: Sequence[bytes] | None = None, scene_extras_builder: Callable[[list[int]], dict[str, Any]] | None = None) -> bytes`

- [ ] **Step 1: Write failing tests in `model/tests/test_bvh_and_glb.py`**

```python
def test_bake_triangle_bvh_and_degenerate_inputs(self) -> None:
    empty = bake_triangle_bvh(np.zeros((0, 3), dtype=np.float32), np.zeros((0,), dtype=np.uint32))
    self.assertIsNone(empty)
    box = make_box(2.0, 2.0, 2.0)
    baked = bake_triangle_bvh(box.positions, box.indices, max_leaf_tris=4)
    self.assertIsNotNone(baked)
    self.assertEqual(baked["tri_count"], 12)
    self.assertEqual(len(baked["tri_order_bytes"]), 12 * 4)
    self.assertEqual(len(baked["node_bounds_bytes"]), baked["node_count"] * 24)
    self.assertEqual(len(baked["node_meta_bytes"]), baked["node_count"] * 16)
    tri_order = np.frombuffer(baked["tri_order_bytes"], dtype="<u4")
    self.assertEqual(sorted(tri_order.tolist()), list(range(12)))

def test_export_glb_packs_extra_bin_blobs_and_scene_extras(self) -> None:
    node = GLBNode(name="cube", mesh=make_box(1, 1, 1), material=GLBMaterial("M", 0xFFFFFF))
    raw = export_glb(
        [node],
        scene_name="MapTest",
        extra_bin_blobs=[b"BVH_TEST_123"],
        scene_extras_builder=lambda bvs: {"fpsMapMeta": {"mapId": "test", "bv": bvs[0]}},
    )
    gltf, bin_chunk = parse_glb(raw)
    meta = gltf["scenes"][0]["extras"]["fpsMapMeta"]
    self.assertEqual(meta["mapId"], "test")
    bv = gltf["bufferViews"][meta["bv"]]
    self.assertEqual(bin_chunk[bv["byteOffset"] : bv["byteOffset"] + bv["byteLength"]], b"BVH_TEST_123")
```

- [ ] **Step 2: Run test to verify it fails**

Run: `python -m unittest model.tests.test_bvh_and_glb -v`  
Expected: FAIL (`ModuleNotFoundError: No module named 'model.core.bvh_baker'`)

- [ ] **Step 3: Implement `bake_triangle_bvh` and extend `export_glb`**

- `model/core/bvh_baker.py`: implement median-split AABB BVH mirroring `public/js/map_collision.js:117-200`, serializing `<u4` `tri_order`, `<f4` `node_bounds` (6 floats/node), and `<i4` `node_meta` (`[left, right, start, count]`). Return `None` when `tri_count <= 0` or `positions.size == 0`.
- `model/core/glb_exporter.py`: append `extra_bin_blobs` via `bin_builder.add_view(blob, target=None)` after traversing `root_nodes`, pass assigned bufferView indices to `scene_extras_builder(extra_bvs)` to populate `gltf_doc["scenes"][0]["extras"]`.
- Export `bake_triangle_bvh` from `model/core/__init__.py`.

- [ ] **Step 4: Run test to verify it passes**

Run: `python -m unittest model.tests.test_bvh_and_glb -v`  
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add model/core/bvh_baker.py model/core/glb_exporter.py model/core/__init__.py model/tests/test_bvh_and_glb.py
git commit -m "feat(model): add offline triangle BVH baker and glTF extras/blob export support"
```

---

### Task 2: Harbor Spec & Server-Browser Layout Parity

**Files:**
- Create: `model/maps/harbor_spec.py`
- Modify: `model/maps/__init__.py`
- Test: `model/tests/test_harbor_spec.py`

**Interfaces:**
- Consumes: `MAP_SEED = 11042026` PRNG layout contract (`server/spawn.js:110-158`)
- Produces:
  - `build_harbor_layout(seed_init: int = 11042026) -> dict`
  - `build_harbor_colliders(seed_init: int = 11042026) -> dict`
  - `export_harbor_shared_json(out_dir: Path) -> tuple[Path, Path]`

- [ ] **Step 1: Write failing test in `model/tests/test_harbor_spec.py`**

```python
def test_harbor_colliders_match_server_spawn_js(self) -> None:
    raw = subprocess.check_output(
        ["node", "-e", "import('./server/spawn.js').then(m => console.log(JSON.stringify(m.buildHarborMap())))"],
        text=True,
    )
    js_harbor = json.loads(raw)
    py_cols = build_harbor_colliders(11042026)
    self.assertEqual(py_cols["mapId"], "harbor")
    self.assertEqual(len(py_cols["boxes"]), len(js_harbor["boxes"]))
    for py_b, js_b in zip(py_cols["boxes"], js_harbor["boxes"]):
        for k in ("x0", "x1", "y0", "y1", "z0", "z1"):
            self.assertAlmostEqual(py_b[k], js_b[k], places=5)
```

- [ ] **Step 2: Run test to verify it fails**

Run: `python -m unittest model.tests.test_harbor_spec -v`  
Expected: FAIL (`ModuleNotFoundError: No module named 'model.maps.harbor_spec'`)

- [ ] **Step 3: Implement `model/maps/harbor_spec.py`**

Implement Park-Miller PRNG `s = (s * 16807) % 2147483647` matching `server/spawn.js:110-158` (`gx, gz in -3..3`, perimeter walls at `±52`, `bounds: {minX: -51.5, maxX: 51.5, minZ: -51.5, maxZ: 51.5, wallHeight: 10.0}`), write `harbor_layout.json` and `harbor_colliders.json`, and export from `model/maps/__init__.py`.

- [ ] **Step 4: Run test to verify it passes**

Run: `python -m unittest model.tests.test_harbor_spec -v`  
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add model/maps/harbor_spec.py model/maps/__init__.py model/tests/test_harbor_spec.py
git commit -m "feat(harbor): add deterministic harbor_spec matching server/spawn.js"
```

---

### Task 3: Unified Map GLB Assembler & Hashed Manifest Generator

**Files:**
- Create: `model/maps/unified_builder.py`
- Modify: `model/core/geometry.py`
- Test: `model/tests/test_unified_builder.py`

**Interfaces:**
- Consumes: `export_glb`, `bake_triangle_bvh`, `GLBNode`, `GLBMaterial`, `MeshData`
- Produces:
  - `UnifiedInstancedBatch(name, proto_node_name, matrices_flat, colors_flat, cast_shadow, receive_shadow, frustum_culled, render_order, quality_role)`
  - `UnifiedBvhInstance(id, tag, proto_name, inv_matrix, world_box)`
  - `assemble_unified_map_glb(map_id: str, static_nodes: list[GLBNode], prototype_nodes: list[GLBNode], instanced_batches: list[UnifiedInstancedBatch], bvh_proto_meshes: dict[str, MeshData], bvh_instances: list[UnifiedBvhInstance], map_meta: dict, texture_carrier_nodes: list[GLBNode] | None = None) -> bytes`
  - `write_maps_manifest(dist_dir: Path, shared_maps_dir: Path, js_out_path: Path, map_ids: Sequence[str] = ("military", "biolab", "desert", "harbor")) -> dict`

- [ ] **Step 1: Write failing test in `model/tests/test_unified_builder.py`**

```python
def test_assemble_unified_map_glb_and_manifest(self) -> None:
    box = make_box(1, 1, 1)
    mat = GLBMaterial("UnitMat", 0x808080)
    glb_bytes = assemble_unified_map_glb(
        map_id="unit",
        static_nodes=[GLBNode("ground", mesh=box, material=mat)],
        prototype_nodes=[GLBNode("proto_box", mesh=box, material=mat)],
        instanced_batches=[UnifiedInstancedBatch("inst_box", "proto_box", [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1], None, True, True, False, 0, "default")],
        bvh_proto_meshes={"proto_box": box},
        bvh_instances=[UnifiedBvhInstance("b0", "box", "proto_box", [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1], {"x0":-0.5,"x1":0.5,"y0":-0.5,"y1":0.5,"z0":-0.5,"z1":0.5})],
        map_meta={"fogColor": 0x112233, "fogDensity": 0.01},
    )
    gltf, _ = parse_glb(glb_bytes)
    meta = gltf["scenes"][0]["extras"]["fpsMapMeta"]
    self.assertIn("proto_box", meta["bvhPrototypes"])
    self.assertEqual(len(meta["instancedGroups"]), 1)
    with tempfile.TemporaryDirectory() as td:
        p = Path(td)
        (p / "dist").mkdir()
        (p / "dist" / "map_unit.glb").write_bytes(glb_bytes)
        manifest = write_maps_manifest(p / "dist", p / "shared", p / "maps_manifest.js", map_ids=("unit",))
        self.assertEqual(len(manifest["maps"]["unit"]["hash"]), 12)
        self.assertTrue((p / "maps_manifest.js").read_text(encoding="utf-8").startswith("// Auto-generated"))
```

- [ ] **Step 2: Run test to verify it fails**

Run: `python -m unittest model.tests.test_unified_builder -v`  
Expected: FAIL (`ModuleNotFoundError: No module named 'model.maps.unified_builder'`)

- [ ] **Step 3: Implement `model/maps/unified_builder.py`**

- Wrap `static_nodes`, `prototype_nodes`, and `texture_carrier_nodes` under `StaticRoot`, `PrototypesRoot`, and `TexturesRoot` root `GLBNode`s.
- Bake each `bvh_proto_meshes[proto_name]` via `bake_triangle_bvh`, append `(tri_order_bytes, node_bounds_bytes, node_meta_bytes)` to `extra_bin_blobs`, and populate `fpsMapMeta["bvhPrototypes"][proto_name] = {"triOrderBv", "nodeBoundsBv", "nodeMetaBv", "triCount", "nodeCount"}`.
- Enforce `len(glb_bytes) < 25 * 1024 * 1024`.
- In `write_maps_manifest`, compute `sha256[:12]` + byte length for each `map_<id>.glb`, write `shared/maps/maps_manifest.json` and `public/js/maps_manifest.js` (`export const MAPS_MANIFEST = ...`).

- [ ] **Step 4: Run test to verify it passes**

Run: `python -m unittest model.tests.test_unified_builder -v`  
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add model/maps/unified_builder.py model/core/geometry.py model/tests/test_unified_builder.py
git commit -m "feat(model): add unified map GLB assembler and SHA-256 maps_manifest writer"
```

---

### Task 4: Port BioLab & Harbor into Unified Map Builders (`map_biolab.glb`, `map_harbor.glb`)

**Files:**
- Create: `model/maps/biolab_map_builder.py`
- Create: `model/maps/harbor_map_builder.py`
- Modify: `model/maps/__init__.py`
- Test: `model/tests/test_biolab_harbor_unified.py`

**Interfaces:**
- Consumes: `assemble_unified_map_glb`, `biolab_spec.py`, `biolab_textures.py`, `biolab_assets.py`, `harbor_spec.py`
- Produces:
  - `build_unified_biolab_glb(tex_size: int = 256, surface_size: int = 512, seed: int = 707) -> bytes`
  - `build_unified_harbor_glb(tex_size: int = 512, seed: int = 11042026) -> bytes`

- [ ] **Step 1: Write failing tests in `model/tests/test_biolab_harbor_unified.py`**

```python
def test_unified_biolab_and_harbor_glbs(self) -> None:
    bio_bytes = build_unified_biolab_glb(tex_size=128, surface_size=256)
    self.assertLess(len(bio_bytes), 10 * 1024 * 1024)
    bio_gltf, _ = parse_glb(bio_bytes)
    bio_meta = bio_gltf["scenes"][0]["extras"]["fpsMapMeta"]
    self.assertEqual(bio_meta["mapId"], "biolab")
    self.assertTrue({"bio_core", "bio_stair", "bio_blast_door"}.issubset(bio_meta["bvhPrototypes"].keys()))

    harbor_bytes = build_unified_harbor_glb(tex_size=256)
    self.assertLess(len(harbor_bytes), 10 * 1024 * 1024)
    harbor_gltf, _ = parse_glb(harbor_bytes)
    harbor_meta = harbor_gltf["scenes"][0]["extras"]["fpsMapMeta"]
    self.assertEqual(harbor_meta["mapId"], "harbor")
    node_names = {n["name"] for n in harbor_gltf["nodes"]}
    self.assertTrue({"StaticRoot", "PrototypesRoot", "TexturesRoot"}.issubset(node_names))
```

- [ ] **Step 2: Run test to verify it fails**

Run: `python -m unittest model.tests.test_biolab_harbor_unified -v`  
Expected: FAIL (`ModuleNotFoundError`)

- [ ] **Step 3: Implement `biolab_map_builder.py` and `harbor_map_builder.py`**

- `biolab_map_builder.py`: bake `256×256` `bioMask` (wet/grime/scuff matching `biolab_map.js:132-194`), merge wall/truss/grate/signage/detail meshes, embed all `BiolabTextures` PBR maps + signage/decals inside `map_biolab.glb`, pack the 7 prop prototypes + instanced transforms/contact shadows, and bake BVHs for `bio_core`, `bio_stair`, `bio_blast_door`.
- `harbor_map_builder.py`: port `harbor_map.js` periodic noise wet asphalt (`512×512` albedo, normal, roughness, detail normal), 6-palette weathered container textures, merged multi-group containers, perimeter walls, lamp poles/bulbs/halos, mist cards, contact shadows, and puddle reflections into `map_harbor.glb` matching `harbor_spec.build_harbor_layout`.

- [ ] **Step 4: Run test to verify it passes**

Run: `python -m unittest model.tests.test_biolab_harbor_unified -v`  
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add model/maps/biolab_map_builder.py model/maps/harbor_map_builder.py model/maps/__init__.py model/tests/test_biolab_harbor_unified.py
git commit -m "feat(model): port BioLab and Harbor into unified single-GLB map builders"
```

---

### Task 5: Port Military & Desert into Unified Map Builders (`map_military.glb`, `map_desert.glb`)

**Files:**
- Create: `model/maps/military_map_builder.py`
- Create: `model/maps/desert_map_builder.py`
- Modify: `model/maps/__init__.py`
- Test: `model/tests/test_military_desert_unified.py`

**Interfaces:**
- Consumes: `assemble_unified_map_glb`, `layout_spec.py`, `military_textures` + prop builders, `desert_spec.py`, `desert_textures.py`, `desert_assets.py`
- Produces:
  - `build_unified_military_glb(tex_size: int = 256, surface_size: int = 512, seed: int = 101) -> bytes`
  - `build_unified_desert_glb(tex_size: int = 256, surface_size: int = 512, seed: int = 909) -> bytes`

- [ ] **Step 1: Write failing tests in `model/tests/test_military_desert_unified.py`**

```python
def test_unified_military_and_desert_glbs(self) -> None:
    mil_bytes = build_unified_military_glb(tex_size=128, surface_size=256)
    self.assertLess(len(mil_bytes), 15 * 1024 * 1024)
    mil_gltf, _ = parse_glb(mil_bytes)
    mil_meta = mil_gltf["scenes"][0]["extras"]["fpsMapMeta"]
    self.assertEqual(mil_meta["mapId"], "military")
    roles = {g["qualityRole"] for g in mil_meta["instancedGroups"]}
    self.assertTrue({"grass", "rubble", "slopeConifer"}.issubset(roles))
    self.assertTrue(any("warehouse" in k for k in mil_meta["bvhPrototypes"]))

    des_bytes = build_unified_desert_glb(tex_size=128, surface_size=256)
    self.assertLess(len(des_bytes), 15 * 1024 * 1024)
    des_gltf, _ = parse_glb(des_bytes)
    des_meta = des_gltf["scenes"][0]["extras"]["fpsMapMeta"]
    self.assertEqual(des_meta["mapId"], "desert")
    self.assertTrue(any(g["name"] == "desert_inst_cliff_buttresses" for g in des_meta["instancedGroups"]))
    self.assertTrue(any("desert_jeep" in k for k in des_meta["bvhPrototypes"]))
```

- [ ] **Step 2: Run test to verify it fails**

Run: `python -m unittest model.tests.test_military_desert_unified -v`  
Expected: FAIL (`ModuleNotFoundError`)

- [ ] **Step 3: Implement `military_map_builder.py` and `desert_map_builder.py`**

- `military_map_builder.py`: vectorize `concrete` albedo/normal/roughness + `worldMask` (`512×512`), port mountain/ridge terrain geometry + tree/bush/boulder/grass/debris/ammo/sign/plank/power-pole placements + 12 prop prototypes + BVHs for `warehouse`, `wrecked_truck`, `watchtower`.
- `desert_map_builder.py`: vectorize `desertMask` (`256×256` with Horizon Cavity AO & tire ruts), heightfield terrain + outer mesa skirt, merged Adobe/Bunker/RockArches/RoadCap/Wood/Steel/Grate/Camo/Recess meshes, 8 PBR surface sets in `TexturesRoot`, 14 prop prototypes + `cliffButtresses`/`rockClusters`/`rimFences`/pebbles/scrub/AO in `instancedGroups`, and BVH prototypes for `bvhCollision: true` props.

- [ ] **Step 4: Run test to verify it passes**

Run: `python -m unittest model.tests.test_military_desert_unified -v`  
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add model/maps/military_map_builder.py model/maps/desert_map_builder.py model/maps/__init__.py model/tests/test_military_desert_unified.py
git commit -m "feat(model): port Military and Desert into unified single-GLB map builders"
```

---

### Task 6: Update `model/build.py` CLI, Clean Legacy Split Map Assets & Rebuild

**Files:**
- Modify: `model/build.py:382-532`
- Modify: `model/tests/test_military_assets.py`
- Modify: `model/tests/test_biolab_model.py`
- Modify: `model/tests/test_desert_model.py`
- Delete (during Step 3): legacy split `model/dist/map_*.glb` (except `map_{military,biolab,desert,harbor}.glb`), `model/dist/map_*.bundle.js`, `public/assets/biolab_*.png`, `public/assets/desert_*.png`

**Interfaces:**
- Produces CLI flags in `model/build.py`:
  - `--maps`: builds all 4 unified `map_<id>.glb`, exports `shared/maps/*_{layout,colliders}.json`, prunes obsolete split map files, writes `shared/maps/maps_manifest.json` + `public/js/maps_manifest.js`.
  - `--map <id>` (plus `--military-only` / `--biolab-only` / `--desert-only` / `--harbor-only` aliases): rebuilds 1 unified map + refreshes `maps_manifest.*`.
  - `--weapons-only` / `--arms-only` / `--awm-only` remain unchanged.

- [ ] **Step 1: Update Python unit tests (`test_military_assets.py`, `test_biolab_model.py`, `test_desert_model.py`) for unified GLB outputs & Review Focus #5**

Assert across all 3 test files (plus `test_unified_map_build` assertions):
```python
def test_unified_maps_cli_manifest_and_bvh_completeness(self) -> None:
    manifest = json.loads(Path("shared/maps/maps_manifest.json").read_text(encoding="utf-8"))
    self.assertEqual(set(manifest["maps"].keys()), {"military", "biolab", "desert", "harbor"})
    for map_id, entry in manifest["maps"].items():
        glb_path = Path("model/dist") / f"map_{map_id}.glb"
        self.assertTrue(glb_path.exists())
        self.assertLess(glb_path.stat().st_size, 25 * 1024 * 1024)
        self.assertEqual(entry["bytes"], glb_path.stat().st_size)
        gltf, _ = parse_glb(glb_path.read_bytes())
        meta = gltf["scenes"][0]["extras"]["fpsMapMeta"]
        for inst in meta["bvhInstances"]:
            self.assertIn(inst["protoName"], meta["bvhPrototypes"])
```
Also verify `soldier.glb` and `soldier_female.glb` SHA-256 digests are identical before and after running `main(["--maps"])`.

- [ ] **Step 2: Run updated Python tests to verify they fail before wiring `build.py`**

Run: `python -m unittest discover -s model/tests -p "test_*.py" -v`  
Expected: FAIL on missing unified `--maps` manifest/builder wiring

- [ ] **Step 3: Wire `model/build.py`, run `python -m model.build --maps`, and prune legacy split map files**

Update `model/build.py`, run `python -m model.build --maps`, delete obsolete split `model/dist/map_*.glb` (excluding `map_{military,biolab,desert,harbor}.glb`), `model/dist/map_*.bundle.js`, and `public/assets/{biolab,desert}_*.png` (keep `map_*_thumb.webp`, `avatar_*`, `loading_bg.webp`, `fps_arms_female_*`).

- [ ] **Step 4: Run full Python test suite to verify everything passes**

Run: `python -m unittest discover -s model/tests -p "test_*.py" -v`  
Expected: All Python tests PASS

- [ ] **Step 5: Commit**

```bash
git add model/build.py model/tests/ shared/maps/ public/js/maps_manifest.js model/dist/
git commit -m "build(maps): unify map builds into 4 self-contained GLBs and manifest"
```

---

### Task 7: Persistent Browser `IndexedDB` Map Cache (`public/js/map_cache.js`)

**Files:**
- Create: `public/js/map_cache.js`
- Test: `server/tests/test_map_cache.mjs`

**Interfaces:**
- Consumes: `globalThis.indexedDB`, `fetch`, `MAPS_MANIFEST.maps[mapId]` (`{ glb, hash, bytes }`)
- Produces:
  - `isValidGlbBuffer(buf: ArrayBuffer | Uint8Array) -> boolean`
  - `createMapAssetCache({ indexedDB = globalThis.indexedDB, fetchFn = globalThis.fetch, dbName = "fps-map-cache-v1", storeName = "maps" } = {})`:
    - `loadMapGlbCached(mapId: string, manifestEntry: { glb: string, hash: string }) -> Promise<{ buffer: ArrayBuffer, source: "idb" | "network", hash: string }>`
    - `hasCachedMapHash(mapId: string, hash: string) -> Promise<boolean>`
    - `evictMapCache(mapId: string) -> Promise<void>`

- [ ] **Step 1: Write failing tests in `server/tests/test_map_cache.mjs`**

```js
test("loadMapGlbCached hits IDB on matching hash, invalidates on mismatch, and recovers from corruption/quota errors", async () => {
  const validBuf = makeDummyGlbBuffer(64);
  const idbStub = createInMemoryIdbStub();
  let fetches = 0;
  const cache = createMapAssetCache({
    indexedDB: idbStub,
    fetchFn: async () => { fetches++; return { ok: true, arrayBuffer: async () => validBuf.slice(0) }; },
  });
  const first = await cache.loadMapGlbCached("desert", { glb: "/model/dist/map_desert.glb", hash: "abc123" });
  assert.equal(first.source, "network");
  assert.equal(fetches, 1);

  const second = await cache.loadMapGlbCached("desert", { glb: "/model/dist/map_desert.glb", hash: "abc123" });
  assert.equal(second.source, "idb");
  assert.equal(fetches, 1);

  // Hash mismatch -> re-fetches
  const third = await cache.loadMapGlbCached("desert", { glb: "/model/dist/map_desert.glb", hash: "def456" });
  assert.equal(third.source, "network");
  assert.equal(fetches, 2);

  // Review Focus #1: Corrupted IDB payload under matching hash -> evict and re-fetch
  await idbStub.seed("desert", { mapId: "desert", hash: "def456", buffer: new Uint8Array([1, 2, 3, 4]).buffer });
  const recovered = await cache.loadMapGlbCached("desert", { glb: "/model/dist/map_desert.glb", hash: "def456" });
  assert.equal(recovered.source, "network");
  assert.equal(fetches, 3);

  // Review Focus #2: Blocked IDB / QuotaExceededError -> falls back cleanly to fetch
  const noIdbCache = createMapAssetCache({
    indexedDB: null,
    fetchFn: async () => ({ ok: true, arrayBuffer: async () => validBuf.slice(0) }),
  });
  const fallback = await noIdbCache.loadMapGlbCached("harbor", { glb: "/model/dist/map_harbor.glb", hash: "h1" });
  assert.equal(fallback.source, "network");
  assert.equal(isValidGlbBuffer(fallback.buffer), true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/tests/test_map_cache.mjs`  
Expected: FAIL (`ERR_MODULE_NOT_FOUND`)

- [ ] **Step 3: Implement `public/js/map_cache.js`**

Check GLB header (`magic === 0x46546C67`, `version === 2`, `totalLen === byteLength`) in `isValidGlbBuffer`; wrap all IDB transactions in safe Promise helpers with `try/catch` fallback so blocked or quota-exceeded storage never rejects `loadMapGlbCached`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/tests/test_map_cache.mjs`  
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add public/js/map_cache.js server/tests/test_map_cache.mjs
git commit -m "feat(cache): add IndexedDB binary map cache with hash invalidation and corruption recovery"
```

---

### Task 8: Unified JS Map Loader & Lightweight Runtime Hooks

**Files:**
- Create: `public/js/unified_map_loader.js`
- Create: `public/js/map_runtime_hooks.js`
- Modify: `public/js/map_collision.js` (add `hydrateBakedTriangleBVH`)
- Test: `server/tests/test_unified_map_loader.mjs`

**Interfaces:**
- Consumes: `map_cache.js`, `maps_manifest.js`, `map_collision.js`, `graphics_quality.js`, `loading_manager.js`, `military_environment.js`, `biolab_details.js`, `desert_details.js`
- Produces:
  - `hydrateBakedTriangleBVH(positions: Float32Array, indices: Uint16Array | Uint32Array | null, triOrder: Uint32Array, nodeBounds: Float32Array, nodeMeta: Int32Array) -> { positions, indices, triOrder, nodes }`
  - `createUnifiedMapLoader({ renderer, THREE, mapCache, manifest = MAPS_MANIFEST })` returning `loadMapScene({ mapId, scene, initialPreset, onProgress, yieldFn, deferActivate })`
  - `map_runtime_hooks.js` exporting `sampleHarborPuddle`, `sampleMilitaryPuddle`, `sampleMilitaryDirt`, `sampleBiolabPuddle`, `sampleDesertSurface`, `createCanvasTexture`, and `hydrateMapRuntimeHooks({ mapId, THREE, renderer, group, rootScene, texturesMap, instancedMap, initialPreset, yieldFn })`

- [ ] **Step 1: Write failing tests in `server/tests/test_unified_map_loader.mjs`**

```js
test("hydrateBakedTriangleBVH matches JS buildTriangleBVH and all 4 unified GLBs pass BVH integrity checks", () => {
  for (const mapId of ["military", "biolab", "desert", "harbor"]) {
    const raw = fs.readFileSync(path.join(REPO_ROOT, "model", "dist", `map_${mapId}.glb`));
    const { gltf } = parseGlbRaw(raw);
    const meta = gltf.scenes[0].extras.fpsMapMeta;
    assert.equal(meta.mapId, mapId);
    for (const [, info] of Object.entries(meta.bvhPrototypes)) {
      assert.equal(gltf.bufferViews[info.triOrderBv].byteLength, info.triCount * 4);
      assert.equal(gltf.bufferViews[info.nodeBoundsBv].byteLength, info.nodeCount * 24);
      assert.equal(gltf.bufferViews[info.nodeMetaBv].byteLength, info.nodeCount * 16);
    }
    for (const inst of meta.bvhInstances) {
      assert.ok(meta.bvhPrototypes[inst.protoName], `Missing BVH prototype ${inst.protoName} in ${mapId}`);
    }
  }
  // Review Focus #3: verify hydrated raycast hit matches JS buildTriangleBVH on warehouse geometry from map_military.glb
  const { gltf, bin } = parseGlbRaw(fs.readFileSync(path.join(REPO_ROOT, "model", "dist", "map_military.glb")));
  const meta = gltf.scenes[0].extras.fpsMapMeta;
  const [protoKey, protoInfo] = Object.entries(meta.bvhPrototypes)[0];
  const { positions, indices } = extractMeshArraysFromGlb(gltf, bin, protoKey);
  const jsBvh = buildTriangleBVH(positions, indices, 12);
  const bakedBvh = hydrateBakedTriangleBVH(positions, indices, ...sliceBvhViews(gltf, bin, protoInfo));
  const hitJs = raycastTriangleBVH(jsBvh, 0, 2, -25, 0, 0, 1, 60);
  const hitBaked = raycastTriangleBVH(bakedBvh, 0, 2, -25, 0, 0, 1, 60);
  assert.deepEqual(hitBaked, hitJs);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/tests/test_unified_map_loader.mjs`  
Expected: FAIL (`hydrateBakedTriangleBVH` / `unified_map_loader.js` not found)

- [ ] **Step 3: Implement `hydrateBakedTriangleBVH`, `map_runtime_hooks.js`, and `unified_map_loader.js`**

- `public/js/map_collision.js`: add `hydrateBakedTriangleBVH` building `{ positions, indices, triOrder, nodes }` from flat typed arrays.
- `public/js/unified_map_loader.js`: fetch buffer via `mapCache.loadMapGlbCached`, parse single `.glb`, unpack `StaticRoot`, create `THREE.InstancedMesh` from `PrototypesRoot` + `instancedGroups`, hydrate binary `bvhPrototypes` from BIN chunk slices, bind `hydrateMapRuntimeHooks`, and return `{ mapId, group, collision, envMap, extraTextures, fogColor, fogDensity, cacheSource, applyQualityPreset, setWarmupPassActive, updateAtmosphere, ... }`.
- `public/js/map_runtime_hooks.js`: move lightweight GLSL shader hooks (`uWorldMask`, `uBioMask`, `desert_terrain_triplanar_v2`, `desert_wall_weather_v1`, `harbor` asphalt detail), dynamic atmosphere loops (`updateAtmosphere` for wind/rain/steam/beacons/dust), PMREM sky maps, shadow-frustum parking (`setWarmupPassActive` keeping `castShadow = true` invariant), and surface audio samplers (`sample*`) into one focused module.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test server/tests/test_unified_map_loader.mjs`  
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add public/js/map_collision.js public/js/map_runtime_hooks.js public/js/unified_map_loader.js server/tests/test_unified_map_loader.mjs
git commit -m "feat(client): add UnifiedMapLoader with pre-baked BVH hydration and slim runtime hooks"
```

---

### Task 9: Wire `scene_manager.js` + `game.js` Background Idle Preloader, Prune Legacy Loaders & Full Verification

**Files:**
- Modify: `public/js/scene_manager.js`
- Modify: `public/js/game.js`
- Modify: `public/js/lobby.js` (if needed to reflect background-cached status cleanly)
- Delete or slim: obsolete runtime builder logic in `public/js/harbor_map.js`, `public/js/map_loader.js`, `public/js/biolab_map.js`, `public/js/desert_map.js` (keep `*_map_data.js` and `military_environment.js` exports used by tests)
- Modify: `server/tests/test_military_map.mjs`, `server/tests/test_biolab_map.mjs`, `server/tests/test_desert_map.mjs`, `server/tests/test_render_optimization.mjs`
- Create: `server/tests/test_background_preload.mjs`

**Interfaces:**
- Consumes: `createMapAssetCache`, `createUnifiedMapLoader`, `MAPS_MANIFEST`, `createMapSwitchGuard`
- Produces:
  - `sceneMgr.startBackgroundMapPreload() -> Promise<void>` (queues remaining maps in `["military", "biolab", "desert", "harbor"]` after `window.__fpsReady = true`, yields while `mapGuard.isBusy()` or `engineMode !== "idle"`, warms GPU only when `detectedQualityTier !== "low"`)
  - `sceneMgr.getLoadingStats(isBootstrapped)` adds `backgroundPreload` status & per-map `cacheSource`

- [ ] **Step 1: Write failing tests in `server/tests/test_background_preload.mjs` (Review Focus #4)**

```js
test("background preload shares in-flight promise with user switch, respects low-tier VRAM budget, and handles stale warmup", async () => {
  const buildCalls = [];
  const warmCalls = [];
  let releaseDesert;
  const guard = createMapSwitchGuard({
    isMapReady: (id) => readySet.has(id),
    getActiveMapId: () => activeId,
    activateCached: (id) => { activeId = id; },
    buildAndWarmup: async (id, opts) => {
      buildCalls.push(id);
      if (id === "desert") await new Promise((r) => { releaseDesert = r; });
      if (!opts.isStale()) warmCalls.push(id);
      readySet.add(id);
    },
  });
  const bgProm = guard.ensureMapReady("desert", { background: true });
  const userProm = guard.ensureMapReady("desert");
  assert.equal(buildCalls.length, 1, "User click must join existing background build");
  releaseDesert();
  const [bgRes, userRes] = await Promise.all([bgProm, userProm]);
  assert.equal(bgRes.status, "stale");
  assert.equal(userRes.ok, true);
  assert.equal(activeId, "desert");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test server/tests/test_background_preload.mjs`  
Expected: FAIL

- [ ] **Step 3: Wire `UnifiedMapLoader`, `map_cache.js`, and `startBackgroundMapPreload` into `scene_manager.js` & `game.js`**

- Replace `buildHarborSceneAsync`, `militaryLoader`, `biolabLoader`, `desertLoader` wiring in `game.js` & `scene_manager.js` with `unifiedMapLoader`; import `sampleHarborPuddle`, `sampleDesertSurface`, `sampleBiolabPuddle`, `createCanvasTexture` from `/js/map_runtime_hooks.js`.
- Remove obsolete procedural builder modules (`public/js/harbor_map.js`, `public/js/map_loader.js`, `public/js/biolab_map.js`, `public/js/desert_map.js`) once all callers & tests migrate.
- Launch `sceneMgr.startBackgroundMapPreload()` non-blockingly at the end of `bootstrapInitialScene` after `window.__fpsReady = true`.
- Update `server/tests/test_military_map.mjs`, `test_biolab_map.mjs`, `test_desert_map.mjs`, and `test_render_optimization.mjs` to validate unified `/model/dist/map_<id>.glb`, `/shared/maps/maps_manifest.json`, and `/shared/maps/harbor_colliders.json`.

- [ ] **Step 4: Run full verification suite**

Run:
1. `python -m unittest discover -s model/tests -p "test_*.py" -v`
2. `node --test server/tests/*.mjs`
3. `node server/tests/test_lan_v2.js`
4. `node scripts/build_static.mjs` (verify `dist-static/` contains `map_*.glb` + `maps_manifest.json`, zero `.bundle.js`, every file `< 25 MB`)
5. Playwright E2E checks: `python server/tests/verify_military_e2e.py`, `python server/tests/verify_biolab_e2e.py`, `python server/tests/verify_desert_e2e.py` (confirm `0` `compileShader`/`linkProgram` on quality switches, `0` console errors, and background-preloaded Practice -> Desert switch runs in `elapsedMs: 0`)

- [ ] **Step 5: Update `agents/context.md` and commit**

Update `agents/context.md` with the new unified map build & IndexedDB cache decision, then commit:

```bash
git add public/js/ shared/maps/ scripts/ server/tests/ agents/context.md
git commit -m "feat(maps): integrate unified prebaked map loader, IndexedDB cache, and background preload"
```
