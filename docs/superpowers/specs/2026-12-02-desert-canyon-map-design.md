# Design Specification: Map 4 — Khu Sa Mạc (`desert`)

- **Date:** 2026-12-02
- **Map ID / Display Name:** `desert` / `Khu Sa Mạc` (Lobby badge: `KHU SA MẠC`)
- **Status:** Draft awaiting User Review Gate
- **Target Engine:** Three.js r128 (zero bundler, zero external npm/CDN dependencies, offline LAN-ready) + Node.js 22+ WebSocket Server + Python 3 (`PIL`/`NumPy`) Asset Pipeline

---

## 1. Goals & Architectural Principles

Build a 4th competitive FPS map (**Khu Sa Mạc / Desert Canyon Military Compound**) faithful to the reference canyon compound concept while integrating seamlessly into the existing game engine:

1. **Zero-Dependency Offline LAN Architecture:** All heightmap data, layout/collider JSON, `512×512` PBR textures, and modular `.glb` assets are deterministically built offline via `python3 -B -m model.build --desert-only` (strictly isolated so Blender-baked `soldier.glb` and `soldier_female.glb` are never modified).
2. **True 3-Tier Vertical Combat (`Y ≥ 0` everywhere):**
   - **Tier 0 (`y = 0.0m`):** Central Sunken Quarry Pit (`Hố trũng`) + South Ravine Gorge & Dual Carved Sandstone Underpass Tunnels (`Hầm chui phía Nam`).
   - **Tier 1 (`y = +4.2m`):** Perimeter Sandy Ring Road (`Vành đai`), West Adobe Village ground/courtyard (Team A), East Reinforced Concrete Bunker ground hall (Team B), Elevated Steel Truss Catwalks & Curved Cable Suspension Bridge spanning the pit, and South Wooden Ravine Bridge.
   - **Tier 2 (`y = +7.4m..+8.2m`):** Flat Adobe Rooftops (`y = +7.4m`), Concrete Bunker Upper Terrace (`y = +7.6m`), and Two North Steel/Timber Watchtowers (`y = +8.2m`).
   - **Background Vista (`y = +10m..+24m`):** Towering stratified red sandstone canyon cliffs enclosing all 4 sides, North mountain pass + Radar Dish landmark, and inaccessible cliffside wooden outposts anchored into the far North canyon rock faces.
3. **Hybrid Heightmap + Modular Overpass Strategy:**
   - The Python heightmap carves the central pit (`y = 0`), South ravine (`y = 0`), South-East smooth sandy ramp (`y = 0 → 4.2m`), perimeter ring road (`y = 4.2m`), and surrounding canyon walls (`y = 4.2 → 24m`).
   - Where the South Ring Road and Wooden Bridge cross *over* the South Ravine, the heightmap remains at `y = 0.0m` while modular sandstone rock arches, overpass road decks, and timber bridge decks sit above at `y = 4.2m` via `walkableSlabs` + arch pier AABBs + Triangle-BVH. This delivers real walk-over and walk-under tunnels without heightmap artifacts.
4. **Performance & Visual Quality Guardrails:**
   - Maximum **1 shadow-casting `DirectionalLight`** (harsh desert sun casting crisp long shadows) + 1 `HemisphereLight` + pre-baked desert PMREM `EnvMap` (preventing ANGLE D3D11 multi-shadow shader compile stalls).
   - **Triplanar + Slope-Blended GLSL** injected into `MeshStandardMaterial` (`customProgramCacheKey = "desert_terrain_triplanar_v1"`) so vertical 20m sandstone canyon walls exhibit crisp horizontal strata with zero UV stretching.
   - **Baked Contact / Wall-Base AO** (`InstancedMesh`) + `ACESFilmicToneMapping` + warm apricot-sand `FogExp2` + drifting pit dust (`THREE.Points`) replacing heavy post-process SSAO to preserve MSAA and **90–110+ FPS** with **0 runtime shader recompiles**.

---

## 2. Coordinate System, 2D Blockout & Spatial Layout

- **Right-handed Y-up, `1 unit = 1 meter`.**
- **Playable Bounds:** `minX: -42.0`, `maxX: 42.0`, `minZ: -38.0`, `maxZ: 38.0`, `maxY: 12.0`, `wallHeight: 22.0` (`84m × 76m` playable basin inside outer sandstone canyon cliffs; outer visual mesa extends to `r = 260m`).
- **Compass & TDM Axis (East–West Competitive Symmetry):**
  - **West (`-X`, `x ∈ [-41, -16]`):** **Adobe Village (`Làng Adobe`) — Team A Spawn Bay** (facing East `+X`, `yaw = -π/2`).
  - **East (`+X`, `x ∈ [+16, +41]`):** **Concrete Bunker Complex (`Boong-ke Bê Tông`) — Team B Spawn Bay** (facing West `-X`, `yaw = +π/2`).
  - **Center (`x ∈ [-13.5, +13.5], z ∈ [-13.0, +11.0]`):** **Sunken Quarry Pit (`y = 0.0m`)** crossed overhead by steel catwalks & cable suspension bridge (`y = +4.2m`).
  - **North (`-Z`, `z ∈ [-36, -14]`):** **Watchtower Ridge & Canyon Pass (`y = +4.2m`, towers at `y = +8.2m`)**.
  - **South (`+Z`, `z ∈ [+12, +36]`):** **South Ring Road Overpass (`y = +4.2m`) + Lower Carved Ravine & Dual Rock Arch Tunnels (`y = 0.0m`)**.

```text
                       NORTH (-Z = -38m) — Canyon Pass, Radar Dish & Cliff Vista
    =====================================================================================
    | [RED SANDSTONE CLIFFS]   [Pass Wrecked Jeep + Radar Dish]  [RED SANDSTONE CLIFFS] |
    |                   ~~~~~~~~~ North Ring Road (y=+4.2m) ~~~~~~~~~                   |
    |                 [Watchtower NW]              [Watchtower NE]                      |
    |   +-----------+   (deck 8.2m)                  (deck 8.2m)      +---------------+ |
    |   | ADOBE N   |      |                             ||           | CONCRETE      | |
    |   | (Roof 7.4)|  +---|---[West Catwalk Spur]-------++           | BUNKER (2F)   | |
WEST| [TEAM A SPWN] |  |   |  +-[NW Steel Stair]-----+   ||           | Hall y=+4.2m  |EAST
-42m|  Courtyard &  |==+   |  |  CENTRAL QUARRY PIT  |   ||==[Susp.   | Upper y=+7.6m |+42m
    |  Arch Gate    |  |   |  |      (y = 0.0m)      |   ||  Bridge]  | + Ext. Stairs | |
    |   | ADOBE S   |  |   |  | 3 Containers, Shack, |   ||  (4.2m)   | [TEAM B SPWN] | |
    |   +-----------+  |   |  | Crates, Timber Ramp  |   ||           +---------------+ |
    |         |        |   |  +----------------------+   ||                   |         |
    |   [SW Stone      |   |      [Main Catwalk + SE Pit ||            [SE Jeep +       |
    |    Stairs 4.2->0]|   |       Stairs & Rim Stairs]  ++             Sand Ramp       |
    |         |        ~~~~~~~ South Ring Road (y=+4.2m) ~~~~~~~~       0.0 -> 4.2m]    |
    |         \========[West Rock Arch]====[Wood Ravine Bridge]=========/               |
    |              Lower South Ravine & Underpass Tunnels (y = 0.0m, H=3.2m)            |
    =====================================================================================
                       SOUTH (+Z = +38m) — Foreground Canyon Cliffs
```

### 2.1 Detailed Landmark & Elevation Table

| Zone | Footprint (`X`, `Z`) | Floor `Y` | Access / Connections | Tactical Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **Central Quarry Pit** | `x ∈ [-13.5, +13.5]`, `z ∈ [-13.0, +11.0]` | `0.0m` | 2 Steel Catwalk Staircases (`NW` & `SE`, `18` steps × `0.233m`), drop-down from any rim/catwalk | High-intensity CQB arena; 3 shipping containers, supply shack, crates, barrels, SW timber/sandbag platform (`y=1.05m`). |
| **Main Steel Catwalk** | `x ∈ [+1.5, +4.3], z ∈ [-15.5, +12.5]` + SE spur to `x=+10.5, z=+12.5` | `+4.2m` | Flush with North & South-East Ring Road; descends to Pit (`y=0`) via SE steel stair (`18` steps) | Primary elevated mid-map bridge; steel grating floor + `0.75m` `moveOnly` curbs + shoot-through handrails. |
| **West Catwalk Spur** | `x ∈ [-15.5, +1.5], z ∈ [-7.2, -4.8]` | `+4.2m` | Flush with West Adobe rim & Main Catwalk; descends to Pit NW via steel stair (`18` steps) | Fast Team A entry to center high ground & pit flank. |
| **Curved Suspension Bridge** | `x ∈ [+4.3, +16.2], z ∈ [+2.2, +4.6]` | `+4.2m` (sags to `3.95m` mid-span, smooth slabs) | Flush with Main Catwalk (`+4.3`) and East Bunker rim (`+16.2`) | Iconic exposed Team B cross-bridge matching concept art; twin cables + wooden planks. |
| **West Adobe Village (Team A)** | `x ∈ [-38.0, -19.5], z ∈ [-16.0, +16.0]` | `+4.2m` (Roofs `+7.4m`) | 3 buildings + arched perimeter courtyard + alleyways; exterior stone steps + 2 wooden ladders (`4.2→7.4m`) | Protected Team A spawn bay with anti-camp courtyard walls, window peeking lanes, and rooftop counter-snipe cover. |
| **East Concrete Bunker (Team B)** | `x ∈ [+21.0, +38.5], z ∈ [-14.0, +13.0]` | `+4.2m` (Upper terrace `+7.6m`) | Covered concrete lower hall (3 portals + 2 wide embrasures); wide exterior concrete staircase (`16` steps × `0.2125m` on South/West face) | Protected Team B spawn stronghold mirroring Adobe elevation; parapet walls, sandbags, rooftop sentry box & crates. |
| **Watchtowers NW & NE** | `NW: (-12.5, -16.0)`, `NE: (+3.5, -16.8)` | Base `+4.2m`, Deck `+8.2m` | Climbable `ladders[]` (`4.2m → 8.2m`) | High-risk sniper perches overlooking pit & catwalks; exposed to Adobe roof & Bunker upper deck. |
| **North Ring Road & Pass** | `x ∈ [-26, +26], z ∈ [-26, -15]` (Pass visual to `-38`) | `+4.2m` | Connects Adobe North alley ↔ Bunker North flank | Long-range rifle lane with wrecked Jeep, sandbags, wood fences, and Radar Dish landmark on cliff (`-2, -33, y=9.5m`). |
| **South Ring Road & Wood Bridge** | `x ∈ [-22, +24], z ∈ [+13.5, +21.5]`; Wood Bridge `x ∈ [+4.0, +13.0], z ∈ [+19.5, +28.5]` | `+4.2m` | Overpasses South Ravine via rock arches + wooden plank bridge | Mid-height flank route overlooking both pit (north) and ravine (south). |
| **South Ravine & Dual Rock Tunnels** | `x ∈ [-24, +24], z ∈ [+21.5, +31.5]` | `0.0m` (Arch ceiling `+3.2m`) | SW carved stone staircase (`x ∈ [-24,-18], z ∈ [22,28]`, `18` steps `4.2→0m`); SE smooth sandy ramp (`x ∈ [+22,+31], z ∈ [+13,+27]`, `0→4.2m`) | Covered low-ground flank route under the South ring road & wood bridge; crates & sandbags inside gorge. |

### 2.2 Spawn Points (Symmetric & Spawn-Protection Ready)
- **Team A (`9` points, `y = +4.2m`, facing East `yaw ≈ -π/2`):** Spread across West Adobe courtyard & rear alleys (`x ∈ [-36.5, -29.0]`, `z ∈ [-13.5, +13.5]`), shielded from direct cross-map spawn LoS by Adobe courtyard walls & arched gate.
- **Team B (`9` points, `y = +4.2m`, facing West `yaw ≈ +π/2`):** Spread inside & beside Concrete Bunker rear/side apron (`x ∈ [+29.0, +36.5]`, `z ∈ [-12.5, +12.5]`), shielded by Bunker facade walls & concrete blast baffle.
- **FFA (`12` points):** Distributed evenly across all 3 tiers — Adobe courtyard (`y=4.2`), Bunker flank (`y=4.2`), North ring road (`y=4.2`), South ring road (`y=4.2`), Pit NW/SE corners (`y=0.0`), South Ravine east/west (`y=0.0`), Adobe roof (`y=7.4`), Bunker upper terrace (`y=7.6`), and SE Jeep road (`y=4.2`).

---

## 3. Terrain Heightmap & Triplanar Material Pipeline

### 3.1 Python Heightfield Generation (`model/maps/desert_spec.py`)
- **Grid Specification:** `gridW = 97`, `gridD = 89`, `minX = -48.0`, `maxX = 48.0`, `minZ = -44.0`, `maxZ = 44.0` (`cellSize = 1.0m`), storing quantized heights (rounded to `0.01m`, serialized as flat numeric array `heights` of length `8,633`, ~`40 KB` JSON).
- **Deterministic Carving Layers (in order):**
  1. **Base Plateau:** `y = 4.20m` across the entire playable ring road, Adobe village, and Bunker footprint (with subtle `±0.08m` organic wind-blown sand undulation strictly outside flat building pads so structures sit flush with zero gaps).
  2. **Central Quarry Pit Carve:** Rounded-rectangle smoothstep drop inside `x ∈ [-13.8, +13.8], z ∈ [-13.2, +11.2]` plunging sharply (`slope width ~1.6m`) from `4.20m` down to `0.00m` flat quarry floor, accented with stepped sandstone shelf ledges (`y ≈ 1.4m, 2.8m`) along non-stair edges.
  3. **South Ravine Gorge & SE Sandy Ramp:** Carves the South trench `x ∈ [-22.0, +23.0], z ∈ [+21.5, +31.5]` down to `y = 0.00m` (going right under the modular rock-arch & wood bridge overpasses), then smoothly ramps back up from `0.00m` to `4.20m` along the South-East curving canyon road (`x ∈ [+22.0, +31.5], z ∈ [+13.0, +27.5]`, max slope `~18°`, comfortably walkable without jumping).
  4. **Perimeter Stratified Sandstone Canyon Cliffs:** Outside playable bounds (`|x| > 38.5` or `|z| > 33.5`, with narrow scenic North Pass notch around `x ∈ [-7, +7], z < -34`), rises in terraced horizontal strata steps (`4.2m → 9.5m → 15.5m → 22.0m`) using deterministic domain-warped FBM + quantized strata shelves.
  5. **Outer Horizon Mesa Skirt (`public/js/desert_map.js`):** Beyond `[-48..+48, -44..+44]`, a lower-resolution radial canyon skirt (`r = 55m → 260m`) continues the red sandstone mesas and North canyon pass smoothly into the desert horizon fog.

### 3.2 Procedural PBR Textures (`model/maps/desert_textures.py` → `public/assets/desert_*.png`)
All `512×512` seamless tiled PNGs (`compress_level=3` for `<2s` build time):
1. **`desert_sand_{albedo,mr,normal}.png`:** Warm golden-ochre desert sand (`#c89c68`), wind ripples, fine quartz grain, subtle pebble grit (`roughness 0.86–0.96`, `metalness 0.0`).
2. **`desert_rock_{albedo,mr,normal}.png`:** Stratified red-terracotta & ochre Navajo sandstone (`#b26a43` / `#8f4a2d` / `#cfa06e`) with crisp horizontal sediment bands, micro-fractures, and erosion ledges (`roughness 0.82–0.95`).
3. **`desert_adobe_{albedo,mr,normal}.png`:** Sun-baked mudbrick stucco (`#bfa078`) with hand-troweled bump, weathered plaster patches exposing darker clay brick, and warm dust wash.
4. **`desert_bunker_{albedo,mr,normal}.png`:** Dusty military poured concrete (`#8f8a7d`) with formwork tie-holes, panel seams, and sand-blown lower weathering.
5. **`desert_wood_{albedo,mr,normal}.png`:** Sun-bleached rough desert timber planks (`#8c6b49`) with grain cracks and dark plank seams (bridges, watchtowers, fences, adobe roof beams).
6. **`desert_steel_{albedo,mr,normal}.png`:** Dusty dark gunmetal riveted steel & diamond-plate/grate texture (`#4b4e52`) for catwalk trusses and pit stairs.

### 3.3 Triplanar + Slope-Blended Terrain Shader (`public/js/desert_map.js`)
Injected via `material.onBeforeCompile` on `THREE.MeshStandardMaterial` with `customProgramCacheKey = () => "desert_terrain_triplanar_v1"` (single compiled program, preserves Three.js r128 directional shadows, fog, PMREM IBL, and ACES tone mapping):
- **Varyings passed from vertex shader:** `vWorldPos`, `vWorldNormal`.
- **Slope Blend Factor:** `float rockWeight = 1.0 - smoothstep(0.64, 0.84, clamp(vWorldNormal.y, 0.0, 1.0));`
- **Triplanar Projection for Rock (`rockWeight > 0.01`):**
  - Blending weights: `vec3 triW = pow(abs(normalize(vWorldNormal)), vec3(4.0)); triW /= max(dot(triW, vec3(1.0)), 1e-4);`
  - Samples `uRockMap` & `uRockNormal` along `vWorldPos.zy * 0.14`, `vWorldPos.xz * 0.14`, `vWorldPos.xy * 0.14`, modulated by horizontal geological strata bands `sin(vWorldPos.y * 1.45 + noise) * 0.12` so cliffs match the layered sandstone shelves in the reference image with zero UV stretching.
- **Flat/Slope Sand + Macro World Mask (`256×256` DataTexture):**
  - Samples `desert_sand_*` at high tiling (`0.22/m`), modulated by a pre-baked `256×256` RGBA world mask encoding: `R = compacted tire-track road path` (slightly darker ochre along the ring road), `G = pit dust/scree darkening`, `B = cliff-base crevice AO`, `A = shadow-side warmth`.
  - Perturbs surface normal cleanly in world/view space and outputs blended roughness (`0.84` packed road → `0.95` loose sand/rock).

---

## 4. Modular Architecture & 3D Asset Catalog

### 4.1 New Desert `.glb` Assets (`model/maps/desert_assets.py`)
Built into `model/dist/map_desert_*.{glb,bundle.js}` (no Draco, Three.js r128 direct load, parallel `Promise.all` fetch):
1. **`map_desert_jeep.glb`** (~`2,400 tris`): Open-top military desert 4×4 Jeep (armored hood, slat grille, headlights, folding windshield frame, canvas/roll-cage bars, 4 knobby tires + rear spare tire, bucket seats, dusty olive-tan PBR). Placed at SE Bunker Road and North Canyon Pass.
2. **`map_desert_watchtower.glb`** (~`1,600 tris`): `4.0m`-tall desert timber-and-steel watchtower with X-braced corner posts, plank lookout deck (`y=+4.0m`), corrugated metal sloped shade roof, waist-high timber parapet + sandbags, and vertical side ladder. Placed at NW & NE pit rim (`base y=4.2m → deck y=8.2m`).
3. **`map_desert_catwalk_stair.glb`** (~`1,200 tris`): Modular `4.2m`-rise steel truss staircase (`18` perforated steps × `0.233m` rise, `0.30m` tread, twin stringers, intermediate landing strut, tubular steel handrails). Used for Pit NW & Pit SE stair runs and South-East rim ramp.
4. **`map_desert_suspension_bridge.glb`** (~`1,400 tris`): Iconic sagging wooden-plank suspension bridge (`~12.0m` span, `2.3m` wide) with 4 timber end pylons, dual main catenary steel cables, vertical suspender ropes, rope side netting, and weathered wooden deck planks spanning East from Main Catwalk to Bunker rim.
5. **`map_desert_radar.glb`** (~`900 tris`): Military parabolic satellite dish + feed horn + steel tripod mount perched on the North canyon cliff ridge.

### 4.2 Reused Existing `.glb` Assets (Zero Extra Build Bloat)
Loaded in parallel from existing `model/dist/`:
- `map_container.glb` (3 pit containers with desert-weathered blue / rust / olive tints)
- `map_wood_crate.glb` (ammo & supply crate clusters across pit, rooftops, bunker, tunnels)
- `map_sandbag.glb` (rim firing emplacements, bunker parapet, pit timber platform, North pass)
- `map_oil_barrel.glb` (supply depot corners & pit shack)
- `map_fence.glb` & `map_barbed_wire.glb` (outer road barriers & cliff rim guardrails)

### 4.3 Modular Architectural & Instanced Systems (`desert_map.js` + `desert_details.js`)
Built from declarative layout arrays in `desert_spec.py` using `mergeStaticBoxGeometries` (1 draw call per material!) and `THREE.InstancedMesh`:
- **Adobe Village Modules:** Modular wall slabs, arched courtyard gateway, recessed doorways/windows, flat parapet rooftops, protruding timber ceiling beams (`vigas`), exterior stone staircases (`16` steps `4.2→7.4m`), rooftop wooden ladders, and tattered cloth shade awnings.
- **Reinforced Concrete Bunker (2-Tier):** Heavy chamfered concrete retaining base, lower interior bunker hall with thick piers & wide horizontal firing embrasures, wide `16`-step exterior concrete staircase (`4.2→7.6m`), upper fortified terrace parapet, and rooftop sentry blockhouse.
- **Steel Truss Catwalk Bridges:** Elevated steel I-beam girders, perforated grate deck plates, diagonal under-truss columns anchored down to the pit floor (`y=0→4.2m`), and open tubular handrails.
- **South Rock-Arch Overpasses & Wooden Ravine Bridge:** Two sculpted sandstone arch tunnels (`3.2m` clear headroom, rocky side piers & textured capstone deck at `y=4.2m`) plus a heavy timber plank-and-beam bridge (`x ∈ [4, 13], z ∈ [19.5, 28.5]`) crossing over the East ravine mouth.
- **Pit Supply Shack & Timber Ramp:** Corrugated metal/wood shack on pit floor + SW raised wooden scaffolding deck with sandbags.
- **Cliffside Vista Outposts (Non-Playable):** 3 elevated wooden guard shacks + cliff-hugging plank walkways bolted into the high North canyon walls (`y = 10..13m`) purely for faithful silhouette & depth matching the concept image.
- **Instanced Details (`desert_details.js`):** Timber rim fence posts/rails, scattered canyon boulders/scree rocks along cliff bases, dry desert scrub tufts, baked dark Contact/Wall-Base AO strips under all walls/containers/arches, and animated drifting pit dust motes (`THREE.Points`).

---

## 5. Synchronized Collision, Physics, Server Anti-Cheat & Bot AI

All physics and line-of-sight math remains in zero-dependency ES modules shared verbatim between Browser 60Hz client, Node.js authoritative server, and Offline Bot AI:

1. **`sampleHeightfield(heightfield, x, z)` (`public/js/spawn_rules.js`):**
   - Pure `O(1)` bilinear interpolation over `{ gridW, gridD, minX, maxX, minZ, maxZ, heights }`.
   - Clamps out-of-bounds queries cleanly to grid edges; returns `0.0` if `heightfield` is null/absent (100% backward compatible with `harbor`, `military`, `biolab`).
2. **`computePropSupportFloorY(x, z, curY, walkableSlabs, boxes, obbs, heightfield = null)` (`public/js/spawn_rules.js`):**
   - Base terrain floor starts at `let floorY = heightfield ? sampleHeightfield(heightfield, x, z) : 0.0;`.
   - Layers `walkableSlabs` (catwalks, suspension bridge segments, South rock-arch & wood-bridge overpasses, adobe roofs, bunker terrace, stair steps), `WALKABLE_PROP_TAGS` (`wood_crate`, `sandbag`, `oil_barrel`, `desert_jeep_hood`), and OBB tops whenever `curY >= surfaceY - lookDown` (`lookDown = 0.48m`).
   - **Relative Prop Height Gate:** Replace absolute `y1 > MAX_WALKABLE_PROP_Y` checks with relative prop height `(b.y1 - (b.y0 ?? 0)) > MAX_WALKABLE_PROP_Y` (and `2 * o.hy > MAX_WALKABLE_PROP_Y` for OBBs) so crates/sandbags/barrels/jeeps placed on the `y = 4.2m` ring road or `y = 7.4m` rooftops remain jumpable identically to `y = 0m` maps (100% backward-compatible when `y0 = 0`).
   - **Underpass Tunnel Correctness:** When a player is inside the South Tunnel (`curY ≈ 0.0m`), `curY < 4.2 - 0.48`, so the overhead overpass slab (`y1 = 4.2m`) is ignored as a floor and acts strictly as a ceiling (`clampAgainstCeiling` + `canStandUp` against `y0 = 3.2m`). When a player walks *on top* of the South Ring Road (`curY ≈ 4.2m`), `curY >= 4.2 - 0.48`, so they walk smoothly across `y = 4.2m`!
3. **Slope-Sticking & Safe Falling (`public/js/map_collision.js` & `public/js/spawn_rules.js`):**
   - In `stepPlayerMovement`: when `wasGrounded && state.vy <= 0 && prevY > floorY && (prevY - floorY) <= 0.46`, gently snap `state.y = floorY` so walking downhill on the SE sand ramp (`0 → 4.2m`) or descending stairs feels smooth without micro-hops, while stepping off a catwalk/cliff (`drop > 0.46m`) transitions naturally into gravity freefall.
   - In `clampAndResolvePlayerPos` (Server Anti-Cheat):
     - Replace hardcoded `Math.min(8, pos.y)` with `Math.min(bounds.maxY ?? 8, pos.y)` (`bounds.maxY = 12.0` for `desert`).
     - Pass `arena.heightfield` to `computePropSupportFloorY`.
     - Preserve valid airborne drops from elevated tiers (e.g. jumping off a `4.2m` catwalk or `8.2m` watchtower into the `0.0m` pit): when `isAir` is set and `pos.y` is descending cleanly below `bounds.maxY`, do not prematurely teleport `y` down to `2.2m` mid-fall (still enforce `maxY` and upward jump-cap against fly-hacks via `Match.js` vertical velocity bounds).
4. **Terrain Bullet & LoS Occlusion (`raycastHeightfield` in `public/js/spawn_rules.js` + Triangle-BVH in `desert_map.js`):**
   - Add pure `raycastHeightfield(hf, ox, oy, oz, dx, dy, dz, maxDist)` using a fast `0.6m`-step march with binary refinement (`4` bisection iterations on crossing) inside `raycastArenaDistance()` so Server authoritative hitreg & Bot LoS are accurately blocked by sandstone pit walls, slopes, and canyon cliffs.
   - Client bullet impact/decal raycasting registers the terrain mesh + architectural meshes + BVH props into `bvhEntries` (`buildTriangleBVH`) for crisp spark/dust impacts on every rock ledge, stair step, adobe wall, and bunker embrasure.
5. **Elevation-Aware `isPointClear()` & Bot AI (`public/js/spawn_rules.js`, `public/js/bot_ai.js`):**
   - `isPointClear(x, z, arenaOrBoxes, margin = 0.9, refY = null)`: when `refY` is omitted and `arena.heightfield` exists, resolves `baseY = sampleHeightfield(arena.heightfield, x, z)` (or uses explicit `refY` for elevated spawn/waypoint checks like `y = 4.2m` / `7.4m`), checking solid obstacle vertical overlap against `[baseY + 0.36, baseY + 2.2]`.
   - `bot_ai.js`:
     - Add `DESERT_WAYPOINT_SEEDS` (`~44` `(x, z, y)` nodes covering pit floor, NW/SE pit stairs, main catwalk, West catwalk spur, suspension bridge, full perimeter ring road, Adobe courtyard, Bunker lower hall & upper terrace stairs, SW stone stairs, South Ravine tunnels, and SE sand ramp).
     - Update bot vertical step to pass `safeArena.heightfield` into `computePropSupportFloorY` and apply gravity whenever `bot.y > botFloor + 0.04` so bots walk smoothly down ramps, drop into the pit, and cross bridges naturally.

---

## 6. Desert Lighting, Atmosphere, Audio & Quality Tiers

- **Sun DirectionalLight (Single Shadow Caster):**
  - Position `(-26, 48, -44)` (~`43°` elevation, casting crisp long angled shadows diagonally across red canyon cliffs, watchtowers, catwalks, and the sunken pit while maintaining East–West team visual balance).
  - Color `#fff0d2`, intensity `2.55`, shadow camera ortho frustum covering playable core dynamically centered around player (just like `military`).
  - Shadow map sizes: Low = disabled (`16px` parked), Medium = `1024px`, High = `2048px`.
- **HemisphereLight & PMREM EnvMap:**
  - Sky `#96c6f0` (clear desert blue), Ground `#c88448` (warm ochre sand bounce), intensity `0.95`.
  - Pre-baked procedural Desert Canyon `PMREMGenerator` environment map (warm sky dome + golden canyon rim bounce).
- **Sky Dome, Fog & Atmospheric Dust:**
  - Custom GLSL Desert Sky Dome (`desert_sky_v1`): clean azure desert zenith → warm hazy apricot-tan horizon (`#e3b685`) → glowing solar disc + soft Mie scattering halo.
  - `THREE.FogExp2(0xdca978, density)` scaled cleanly per quality tier (`Low: 0.0052`, `Med: 0.0040`, `High: 0.0032`).
  - `THREE.Points` golden sunlit dust motes drifting lazily through the sunken pit and catwalk shafts (`Low: hidden`, `Med: 160 pts`, `High: 320 pts`, zero-GC vertex/position drift in `updateAtmosphere`).
- **Footstep Audio Surface (`public/js/game.js`):**
  - On steel catwalks / watchtower decks / stairs (`catwalk`/`stair` tag or `y > 7.8` on towers) → `"metal"`.
  - On concrete bunker slabs → `"concrete"`.
  - On desert sand / adobe courtyard / pit floor / ravine → `"dirt"` (existing granular dry-earth/sand crunch footsteps!).
- **IFF Readability (`public/js/iff_system.js`):**
  - Bright warm desert calibration (`mapId === "desert"`): crisp cool-slate shadow fill & clean enemy Fresnel rim so Cobalt-Navy allies and Titanium-Slate + Red/Yellow/Purple-rimmed enemies stand out sharply against warm ochre sand & red sandstone.

---

## 7. Full Integration & Verification Checklist

### Files Created
1. `model/maps/desert_spec.py` — Heightmap (`97×89`), modular layout, colliders, spawns, waypoints, JSON/JS exporter
2. `model/maps/desert_textures.py` — 6× `512×512` procedural PBR texture sets (`public/assets/desert_*.png`)
3. `model/maps/desert_assets.py` — 5 new `.glb` desert asset builders (`jeep`, `watchtower`, `catwalk_stair`, `suspension_bridge`, `radar`)
4. `shared/maps/desert_layout.json` & `shared/maps/desert_colliders.json` — Generated shared maps
5. `public/js/desert_map_data.js` — Generated browser ES module data
6. `public/js/desert_map.js` — Three.js terrain + Triplanar GLSL + modular Adobe/Bunker/Catwalk/Arch builders + quality & atmosphere controller
7. `public/js/desert_details.js` — Instanced fences, boulders, desert scrub, cliffside vista shacks, baked Contact/Wall-Base AO, dust `Points`
8. `public/assets/map_desert_thumb.webp` — Real WebGL-rendered thumbnail for Lobby & Waiting Room
9. `model/tests/test_desert_model.py` — Python unit tests (GLB integrity, heightmap continuity, non-overlapping spawns, stair step `≤ 0.44m`, tunnel headroom `≥ 3.0m`)
10. `server/tests/test_desert_map.mjs` — Node unit tests (`sampleHeightfield`, `raycastHeightfield`, underpass walk-under vs walk-over, stair auto step-up, SE sand ramp, spawn clear checks, Bot AI 3-tier combat & movement, Room/Match LAN lifecycle)

### Files Updated
- `model/maps/__init__.py`, `model/build.py` (add `--desert-only` flag & export hook; never overwrite `soldier.glb`)
- `public/js/spawn_rules.js`, `public/js/map_collision.js` (heightfield floor/raycast/clearance + slope-sticking + `bounds.maxY`)
- `public/js/bot_ai.js` (`desert` map normalization, `DESERT_WAYPOINT_SEEDS`, bot heightfield floor/gravity)
- `server/protocol.js`, `server/spawn.js`, `server/Room.js`, `server/RoomManager.js` (register `desert` arena & `MAP_LIST`)
- `public/js/loading_manager.js`, `public/js/iff_system.js`, `public/js/room_preview_math.js` (add optional `podiumY` to `ROOM_PREVIEW_STAGE_PRESETS`, `podiumY: 4.2` for `desert` so the 3D Waiting Room avatar stands cleanly on the sunlit ring road overlooking the pit & catwalks!), `public/js/room_utils.js`, `public/js/scene_manager.js`, `public/js/game.js` (also adjust Solo Drone spawn altitude relative to `sampleHeightfield` so Solo Survival works cleanly across the `0m` pit & `4.2m` ring road), `public/js/lobby.js`, `public/js/room.js`, `public/FPS.html`
- `scripts/build_static.mjs` (verify `dist-static/` automatically bundles all `desert` JSON, PNG, `.glb`, JS files)
- `agents/context.md`, `README.md` (updated after implementation & verification)

### Verification Criteria (Definition of Done)
1. `python3 -B -m model.build --desert-only` succeeds in `< 4s` without touching `soldier.glb` or `soldier_female.glb`.
2. All Python tests (`model/tests/test_*.py`) pass with 0 failures.
3. All Node & LAN tests (`server/tests/test_*.mjs` + `test_lan_v2.js`) pass with 0 failures (noting pre-existing `soldier.glb` procedural state separately if Blender isn't present).
4. Live Chrome WebGL visual audit captures & verifies:
   - Overview vista matching concept art (central pit, catwalks, curved suspension bridge, Adobe village, 2-tier Bunker, watchtowers, South bridge/tunnels, red sandstone strata cliffs)
   - Close-up canyon cliff Triplanar texture (zero UV stretching)
   - Inside South Rock-Arch Tunnel (walk-under clearance & sunlight framing)
   - 3D Waiting Room showcase (`desert` podium standing cleanly on ring road `y = 4.2m`)
   - Active Bot Match TDM & FFA with SWAT + VALKYRIE (`0` console errors, `0` HTTP 404s, `0` shader recompiles, smooth framerate)
5. `node scripts/build_static.mjs` succeeds cleanly and OWASP security check (`0` innerHTML/XSS, sanitized map IDs, server authoritative bounds) passes.
