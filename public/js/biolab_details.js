/**
 * Bio Lab 01 rich industrial details, fake bloom/bounce lightmaps, baked wall-base AO,
 * instanced decals, wall pipes/cables, flickering fluorescents, red warning beacons, and steam plumes.
 * All geometry uses InstancedMesh (tiny draw call budget) and updateDetails() is strictly zero-GC.
 */

function createSoftGlowTexture(THREE, stops) {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
  for (const [offset, rgba] of stops) g.addColorStop(offset, rgba);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createAoGradientTexture(THREE) {
  const c = document.createElement("canvas");
  c.width = 16;
  c.height = 64;
  const ctx = c.getContext("2d");
  const g = ctx.createLinearGradient(0, 0, 0, 64);
  g.addColorStop(0.0, "rgba(3, 6, 9, 0.72)");
  g.addColorStop(0.32, "rgba(4, 8, 12, 0.36)");
  g.addColorStop(0.75, "rgba(4, 8, 12, 0.08)");
  g.addColorStop(1.0, "rgba(4, 8, 12, 0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 16, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createSteamPlumeTexture(THREE) {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, 64, 128);
  for (const [cx, cy, r, a] of [
    [32, 92, 24, 0.26],
    [28, 66, 26, 0.22],
    [36, 46, 22, 0.16],
    [32, 26, 18, 0.09],
  ]) {
    const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, r);
    g.addColorStop(0.0, `rgba(175, 232, 242, ${a})`);
    g.addColorStop(0.6, `rgba(155, 218, 230, ${a * 0.4})`);
    g.addColorStop(1.0, "rgba(155, 218, 230, 0.0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 128);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function buildInstancedFromTransforms(THREE, geo, mat, entries, name, { castShadow = false, receiveShadow = false } = {}) {
  const inst = new THREE.InstancedMesh(geo, mat, Math.max(1, entries.length));
  inst.name = name;
  inst.castShadow = castShadow;
  inst.receiveShadow = receiveShadow;
  const dummy = new THREE.Object3D();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    dummy.position.set(e.p[0], e.p[1], e.p[2]);
    dummy.rotation.set(e.r ? e.r[0] : 0, e.r ? e.r[1] : 0, e.r ? e.r[2] : 0);
    dummy.scale.set(e.s ? e.s[0] : 1, e.s ? e.s[1] : 1, e.s ? e.s[2] : 1);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
  }
  inst.instanceMatrix.needsUpdate = true;
  inst.matrixAutoUpdate = false;
  inst.updateMatrix();
  return inst;
}

function addCeilingFixturesAndBeacons({ THREE, group, steelMat, ceilingY, sconceSpots, trackTex }) {
  const fixtureSpots = [
    [-6.5, -12.0, true], [6.5, -12.0, false], [-6.5, 0.0, false], [6.5, 0.0, false],
    [-6.5, 12.0, false], [6.5, 12.0, false], [0.0, -22.5, false], [0.0, 22.5, false],
    [-18.5, -6.5, false], [-18.5, 6.5, false], [18.5, -6.5, false], [18.5, 6.5, true],
    [-18.5, -24.5, false], [18.5, -24.5, false], [-18.5, 24.5, false], [18.5, 24.5, false],
  ];

  const coolGlowTex = trackTex(createSoftGlowTexture(THREE, [
    [0.0, "rgba(235, 252, 255, 0.96)"],
    [0.24, "rgba(162, 238, 252, 0.56)"],
    [0.60, "rgba(96, 204, 228, 0.22)"],
    [1.0, "rgba(60, 150, 180, 0.0)"],
  ]));
  const amberGlowTex = trackTex(createSoftGlowTexture(THREE, [
    [0.0, "rgba(255, 208, 128, 0.92)"],
    [0.32, "rgba(255, 152, 54, 0.44)"],
    [0.72, "rgba(220, 102, 24, 0.14)"],
    [1.0, "rgba(180, 72, 12, 0.0)"],
  ]));
  const redGlowTex = trackTex(createSoftGlowTexture(THREE, [
    [0.0, "rgba(255, 92, 76, 0.96)"],
    [0.28, "rgba(248, 38, 36, 0.56)"],
    [0.68, "rgba(204, 20, 24, 0.20)"],
    [1.0, "rgba(140, 8, 12, 0.0)"],
  ]));

  const housingEntries = [];
  const steadyLampEntries = [];
  const steadyHaloEntries = [];
  const steadyBounceEntries = [];
  const flickerControllers = [];

  for (const [fx, fz, isFlicker] of fixtureSpots) {
    const rotY = Math.abs(fx) > 12 ? Math.PI * 0.5 : 0;
    housingEntries.push({ p: [fx, ceilingY - 0.11, fz], r: [0, rotY, 0], s: [1, 1, 1] });
    if (isFlicker) {
      const fTubeMat = new THREE.MeshBasicMaterial({ color: 0xdff5ff });
      const fTube = new THREE.Mesh(new THREE.BoxGeometry(2.58, 0.065, 0.24), fTubeMat);
      fTube.position.set(fx, ceilingY - 0.18, fz);
      fTube.rotation.y = rotY;
      fTube.matrixAutoUpdate = false;
      fTube.updateMatrix();
      fTube.name = "biolab_flicker_lamp";
      group.add(fTube);

      const fHaloMat = new THREE.MeshBasicMaterial({
        map: coolGlowTex,
        color: 0xcaf6ff,
        transparent: true,
        opacity: 0.62,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const fHalo = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 3.4), fHaloMat);
      fHalo.position.set(fx, ceilingY - 0.24, fz);
      fHalo.rotation.set(-Math.PI * 0.5, 0, rotY);
      fHalo.matrixAutoUpdate = false;
      fHalo.updateMatrix();
      group.add(fHalo);

      const fBounceMat = fHaloMat.clone();
      fBounceMat.opacity = 0.42;
      const fBounce = new THREE.Mesh(new THREE.PlaneGeometry(10.0, 6.2), fBounceMat);
      fBounce.position.set(fx, ceilingY - 0.035, fz);
      fBounce.rotation.set(Math.PI * 0.5, 0, rotY);
      fBounce.matrixAutoUpdate = false;
      fBounce.updateMatrix();
      group.add(fBounce);

      flickerControllers.push({
        tubeMat: fTubeMat,
        haloMat: fHaloMat,
        bounceMat: fBounceMat,
        phase: fx < 0 ? 0.0 : 2.35,
      });
    } else {
      steadyLampEntries.push({ p: [fx, ceilingY - 0.18, fz], r: [0, rotY, 0] });
      steadyHaloEntries.push({ p: [fx, ceilingY - 0.24, fz], r: [-Math.PI * 0.5, 0, rotY], s: [6.4, 3.3, 1] });
      steadyBounceEntries.push({ p: [fx, ceilingY - 0.035, fz], r: [Math.PI * 0.5, 0, rotY], s: [10.0, 6.2, 1] });
    }
  }

  // Recessed steel luminaire frames (eliminates flat-sticker ceiling look)
  const housingInst = buildInstancedFromTransforms(
    THREE,
    new THREE.BoxGeometry(2.86, 0.13, 0.46),
    steelMat,
    housingEntries,
    "biolab_ceiling_housings",
  );
  const lampInst = buildInstancedFromTransforms(
    THREE,
    new THREE.BoxGeometry(2.58, 0.065, 0.24),
    new THREE.MeshBasicMaterial({ color: 0xeefbff }),
    steadyLampEntries,
    "biolab_ceiling_lights",
  );
  const haloMat = new THREE.MeshBasicMaterial({
    map: coolGlowTex,
    color: 0xcaf6ff,
    transparent: true,
    opacity: 0.60,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const haloInst = buildInstancedFromTransforms(THREE, new THREE.PlaneGeometry(1, 1), haloMat, steadyHaloEntries, "biolab_lamp_bloom");

  const bounceMat = new THREE.MeshBasicMaterial({
    map: coolGlowTex,
    color: 0x9ce4f4,
    transparent: true,
    opacity: 0.38,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const ceilingBounceInst = buildInstancedFromTransforms(
    THREE,
    new THREE.PlaneGeometry(1, 1),
    bounceMat,
    steadyBounceEntries,
    "biolab_ceiling_bounce",
  );

  // Soft warm amber wall-splash glow behind each bulkhead sconce so sconces visibly light the wall
  const sconceGlowEntries = sconceSpots.map(([sx, sy, sz]) => {
    const isZWall = Math.abs(sz) > 15;
    const offsetX = isZWall ? 0 : sx < 0 ? 0.06 : -0.06;
    const offsetZ = isZWall ? (sz < 0 ? 0.06 : -0.06) : 0;
    const ry = isZWall ? (sz < 0 ? 0 : Math.PI) : sx < 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
    return { p: [sx + offsetX, sy, sz + offsetZ], r: [0, ry, 0], s: [2.35, 1.85, 1] };
  });
  const sconceGlowMat = new THREE.MeshBasicMaterial({
    map: amberGlowTex,
    color: 0xffa846,
    transparent: true,
    opacity: 0.34,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const sconceGlowInst = buildInstancedFromTransforms(
    THREE,
    new THREE.PlaneGeometry(1, 1),
    sconceGlowMat,
    sconceGlowEntries,
    "biolab_sconce_bloom",
  );

  // Upper wall cool bounce lightmap pools illuminating dark concrete walls near ceiling strips
  const wallBounceEntries = [
    { p: [-11.14, 6.45, -12.0], r: [0, Math.PI * 0.5, 0], s: [6.4, 3.6, 1] },
    { p: [-11.14, 6.45, 0.0], r: [0, Math.PI * 0.5, 0], s: [6.4, 3.6, 1] },
    { p: [-11.14, 6.45, 12.0], r: [0, Math.PI * 0.5, 0], s: [6.4, 3.6, 1] },
    { p: [11.14, 6.45, -12.0], r: [0, -Math.PI * 0.5, 0], s: [6.4, 3.6, 1] },
    { p: [11.14, 6.45, 0.0], r: [0, -Math.PI * 0.5, 0], s: [6.4, 3.6, 1] },
    { p: [11.14, 6.45, 12.0], r: [0, -Math.PI * 0.5, 0], s: [6.4, 3.6, 1] },
    { p: [-25.92, 6.25, -6.5], r: [0, Math.PI * 0.5, 0], s: [7.2, 4.0, 1] },
    { p: [-25.92, 6.25, 6.5], r: [0, Math.PI * 0.5, 0], s: [7.2, 4.0, 1] },
    { p: [25.92, 6.25, -6.5], r: [0, -Math.PI * 0.5, 0], s: [7.2, 4.0, 1] },
    { p: [25.92, 6.25, 6.5], r: [0, -Math.PI * 0.5, 0], s: [7.2, 4.0, 1] },
  ];
  const wallBounceMat = new THREE.MeshBasicMaterial({
    map: coolGlowTex,
    color: 0x88d8ea,
    transparent: true,
    opacity: 0.24,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const wallBounceInst = buildInstancedFromTransforms(
    THREE,
    new THREE.PlaneGeometry(1, 1),
    wallBounceMat,
    wallBounceEntries,
    "biolab_wall_bounce",
  );

  // 4 Emergency Red Biohazard Warning Beacons (zero extra PointLights -> instant shader compile, rich red storytelling!)
  const beaconSpecs = [
    { p: [-11.13, 3.55, -8.2], ry: Math.PI * 0.5 },
    { p: [-11.13, 3.55, 8.2], ry: Math.PI * 0.5 },
    { p: [11.13, 3.55, -8.2], ry: -Math.PI * 0.5 },
    { p: [11.13, 3.55, 8.2], ry: -Math.PI * 0.5 },
  ];
  const beaconCageInst = buildInstancedFromTransforms(
    THREE,
    new THREE.BoxGeometry(0.14, 0.26, 0.22),
    steelMat,
    beaconSpecs.map((b) => ({ p: [b.p[0] + (b.p[0] < 0 ? -0.02 : 0.02), b.p[1], b.p[2]], r: [0, 0, 0] })),
    "biolab_beacon_cages",
  );
  const beaconLensMat = new THREE.MeshBasicMaterial({ color: 0xff2c24 });
  const beaconLensInst = buildInstancedFromTransforms(
    THREE,
    new THREE.CylinderGeometry(0.065, 0.075, 0.16, 10),
    beaconLensMat,
    beaconSpecs.map((b) => ({ p: [b.p[0] + (b.p[0] < 0 ? 0.06 : -0.06), b.p[1], b.p[2]], r: [0, 0, 0] })),
    "biolab_red_beacons",
  );
  const beaconSplashMat = new THREE.MeshBasicMaterial({
    map: redGlowTex,
    color: 0xff2e26,
    transparent: true,
    opacity: 0.52,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const beaconSplashInst = buildInstancedFromTransforms(
    THREE,
    new THREE.PlaneGeometry(1, 1),
    beaconSplashMat,
    beaconSpecs.map((b) => ({ p: [b.p[0] + (b.p[0] < 0 ? 0.04 : -0.04), b.p[1], b.p[2]], r: [0, b.ry, 0], s: [4.2, 3.4, 1] })),
    "biolab_red_beacon_bloom",
  );
  // Subtle red floor bounce right beneath the 4 emergency beacons (pure GPU additive decal, 0 shader light loops!)
  const beaconFloorSplashInst = buildInstancedFromTransforms(
    THREE,
    new THREE.PlaneGeometry(1, 1),
    beaconSplashMat,
    beaconSpecs.map((b) => ({ p: [b.p[0] + (b.p[0] < 0 ? 1.25 : -1.25), 0.022, b.p[2]], r: [-Math.PI * 0.5, 0, 0], s: [4.8, 4.2, 1] })),
    "biolab_red_beacon_floor_bounce",
  );

  group.add(
    housingInst,
    lampInst,
    haloInst,
    ceilingBounceInst,
    sconceGlowInst,
    wallBounceInst,
    beaconCageInst,
    beaconLensInst,
    beaconSplashInst,
    beaconFloorSplashInst,
  );

  return {
    flickerControllers,
    beaconLensMat,
    beaconSplashMat,
    glowMeshes: [haloInst, ceilingBounceInst, wallBounceInst, sconceGlowInst, beaconSplashInst, beaconFloorSplashInst],
  };
}

function addBakedWallAoStrips({ THREE, group, trackTex }) {
  const aoTex = trackTex(createAoGradientTexture(THREE));
  const aoMat = new THREE.MeshBasicMaterial({
    map: aoTex,
    transparent: true,
    opacity: 0.82,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const halfPi = Math.PI * 0.5;
  const strips = [
    // Perimeter base AO hugging West, East, North, South outer bunker walls
    { p: [-25.45, 0.012, 0.0], r: [-halfPi, 0, -halfPi], s: [64.0, 1.10, 1] },
    { p: [25.45, 0.012, 0.0], r: [-halfPi, 0, halfPi], s: [64.0, 1.10, 1] },
    { p: [0.0, 0.012, -31.45], r: [-halfPi, 0, 0], s: [52.0, 1.10, 1] },
    { p: [0.0, 0.012, 31.45], r: [-halfPi, 0, Math.PI], s: [52.0, 1.10, 1] },
    // Partition solid wall segments facing Atrium & Wings (avoids doorways at z = 0, ±12)
    { p: [-10.75, 0.012, -6.0], r: [-halfPi, 0, -halfPi], s: [7.2, 0.90, 1] },
    { p: [-10.75, 0.012, 6.0], r: [-halfPi, 0, -halfPi], s: [7.2, 0.90, 1] },
    { p: [10.75, 0.012, -6.0], r: [-halfPi, 0, halfPi], s: [7.2, 0.90, 1] },
    { p: [10.75, 0.012, 6.0], r: [-halfPi, 0, halfPi], s: [7.2, 0.90, 1] },
    { p: [-12.25, 0.012, -6.0], r: [-halfPi, 0, halfPi], s: [7.2, 0.90, 1] },
    { p: [-12.25, 0.012, 6.0], r: [-halfPi, 0, halfPi], s: [7.2, 0.90, 1] },
    { p: [12.25, 0.012, -6.0], r: [-halfPi, 0, -halfPi], s: [7.2, 0.90, 1] },
    { p: [12.25, 0.012, 6.0], r: [-halfPi, 0, -halfPi], s: [7.2, 0.90, 1] },
  ];
  const aoInst = buildInstancedFromTransforms(THREE, new THREE.PlaneGeometry(1, 1), aoMat, strips, "biolab_wall_base_ao");
  group.add(aoInst);
  return aoInst;
}

function addBiolabDecals({ THREE, group, loadTex, startAniso }) {
  const oilTex = loadTex("/assets/biolab_decal_oil.png", { srgb: true, repeatX: 1, repeatY: 1, aniso: startAniso, clamp: true });
  const crackTex = loadTex("/assets/biolab_decal_crack.png", { srgb: true, repeatX: 1, repeatY: 1, aniso: startAniso, clamp: true });
  const hazTex = loadTex("/assets/biolab_decal_hazard.png", { srgb: true, repeatX: 1, repeatY: 1, aniso: startAniso, clamp: true });

  const halfPi = Math.PI * 0.5;
  // MeshLambertMaterial avoids extra PBR shader permutations & prevents harsh white specular glare on oil spills
  const oilMat = new THREE.MeshLambertMaterial({
    map: oilTex,
    transparent: true,
    opacity: 0.74,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  const oilSpots = [
    { p: [-3.4, 0.018, 2.2], r: [-halfPi, 0, 0.4], s: [2.4, 2.1, 1] },
    { p: [3.6, 0.018, -2.6], r: [-halfPi, 0, 1.9], s: [2.2, 1.9, 1] },
    { p: [-2.8, 0.018, -5.8], r: [-halfPi, 0, 2.7], s: [1.8, 1.6, 1] },
    { p: [5.4, 0.018, 6.4], r: [-halfPi, 0, 0.9], s: [2.0, 1.7, 1] },
    { p: [-7.8, 0.018, 3.6], r: [-halfPi, 0, 1.3], s: [1.9, 1.5, 1] },
    { p: [-15.2, 0.018, -4.4], r: [-halfPi, 0, 0.5], s: [2.5, 2.1, 1] },
    { p: [-19.4, 0.018, 5.2], r: [-halfPi, 0, 2.1], s: [2.2, 2.0, 1] },
    { p: [15.4, 0.018, 4.8], r: [-halfPi, 0, 1.1], s: [2.1, 1.7, 1] },
    { p: [19.0, 0.018, -5.6], r: [-halfPi, 0, 2.8], s: [1.9, 1.6, 1] },
    { p: [-4.2, 0.018, 15.0], r: [-halfPi, 0, 0.2], s: [2.1, 1.8, 1] },
    { p: [4.6, 0.018, -14.8], r: [-halfPi, 0, 1.7], s: [2.2, 1.8, 1] },
    { p: [0.6, 0.018, 19.6], r: [-halfPi, 0, 2.4], s: [2.3, 1.9, 1] },
  ];

  const crackMat = new THREE.MeshBasicMaterial({
    map: crackTex,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  const crackSpots = [
    // Floor concrete fractures
    { p: [-6.2, 0.019, -7.2], r: [-halfPi, 0, 0.35], s: [2.6, 2.2, 1] },
    { p: [6.8, 0.019, 7.6], r: [-halfPi, 0, 1.85], s: [2.4, 2.1, 1] },
    { p: [-1.8, 0.019, 8.8], r: [-halfPi, 0, 2.5], s: [2.5, 2.0, 1] },
    { p: [2.4, 0.019, -9.0], r: [-halfPi, 0, 0.9], s: [2.4, 2.0, 1] },
    { p: [-17.2, 0.019, 0.8], r: [-halfPi, 0, 1.2], s: [2.8, 2.3, 1] },
    { p: [17.4, 0.019, -1.2], r: [-halfPi, 0, 2.1], s: [2.7, 2.2, 1] },
    // Wall concrete fractures (breaks flat dark wall slabs especially on Left/West wing)
    { p: [-11.15, 1.85, -5.8], r: [0, halfPi, 0.15], s: [2.4, 2.0, 1] },
    { p: [-11.15, 2.15, 6.2], r: [0, halfPi, -0.22], s: [2.6, 2.2, 1] },
    { p: [11.15, 1.95, -6.4], r: [0, -halfPi, 0.2], s: [2.3, 1.9, 1] },
    { p: [11.15, 2.05, 5.4], r: [0, -halfPi, -0.18], s: [2.5, 2.1, 1] },
    { p: [-25.92, 2.20, -4.0], r: [0, halfPi, 0.1], s: [3.0, 2.4, 1] },
    { p: [-25.92, 2.00, 8.5], r: [0, halfPi, -0.25], s: [2.8, 2.3, 1] },
    { p: [25.92, 2.10, 4.2], r: [0, -halfPi, 0.18], s: [2.9, 2.4, 1] },
    { p: [-5.8, 2.10, -17.14], r: [0, 0, 0.12], s: [2.4, 2.0, 1] },
    { p: [5.8, 2.10, 17.14], r: [0, Math.PI, -0.14], s: [2.4, 2.0, 1] },
  ];

  const hazMat = new THREE.MeshBasicMaterial({
    map: hazTex,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  const hazSpots = [
    // Perimeter safety lanes around central Bio Core & stair entries
    { p: [0.0, 0.020, 3.65], r: [-halfPi, 0, 0], s: [4.2, 0.72, 1] },
    { p: [0.0, 0.020, -3.65], r: [-halfPi, 0, 0], s: [4.2, 0.72, 1] },
    { p: [-3.65, 0.020, 0.0], r: [-halfPi, 0, halfPi], s: [4.2, 0.72, 1] },
    { p: [3.65, 0.020, 0.0], r: [-halfPi, 0, halfPi], s: [4.2, 0.72, 1] },
    // Stair approach markers
    { p: [-3.55, 0.020, -10.2], r: [-halfPi, 0, halfPi], s: [2.2, 0.62, 1] },
    { p: [3.55, 0.020, -10.2], r: [-halfPi, 0, halfPi], s: [2.2, 0.62, 1] },
    { p: [-3.55, 0.020, 10.2], r: [-halfPi, 0, halfPi], s: [2.2, 0.62, 1] },
    { p: [3.55, 0.020, 10.2], r: [-halfPi, 0, halfPi], s: [2.2, 0.62, 1] },
    // Doorway thresholds into BIO LAB 01 & SERVER ROOM
    { p: [-10.35, 0.020, 0.0], r: [-halfPi, 0, halfPi], s: [3.2, 0.64, 1] },
    { p: [10.35, 0.020, 0.0], r: [-halfPi, 0, halfPi], s: [3.2, 0.64, 1] },
    { p: [-10.35, 0.020, 12.0], r: [-halfPi, 0, halfPi], s: [3.2, 0.64, 1] },
    { p: [10.35, 0.020, 12.0], r: [-halfPi, 0, halfPi], s: [3.2, 0.64, 1] },
    { p: [-10.35, 0.020, -12.0], r: [-halfPi, 0, halfPi], s: [3.2, 0.64, 1] },
    { p: [10.35, 0.020, -12.0], r: [-halfPi, 0, halfPi], s: [3.2, 0.64, 1] },
  ];

  const plane = new THREE.PlaneGeometry(1, 1);
  const oilInst = buildInstancedFromTransforms(THREE, plane, oilMat, oilSpots, "biolab_decal_oil");
  const crackInst = buildInstancedFromTransforms(THREE, plane, crackMat, crackSpots, "biolab_decal_crack");
  const hazInst = buildInstancedFromTransforms(THREE, plane, hazMat, hazSpots, "biolab_decal_hazard");
  group.add(oilInst, crackInst, hazInst);
}

function addIndustrialPropsAndSteam({ THREE, group, steelMat, envMap, trackTex }) {
  const halfPi = Math.PI * 0.5;
  const pipeGeo = new THREE.CylinderGeometry(1, 1, 1, 8);

  // 1. Horizontal wall coolant conduits & vertical riser pipes along partition & outer walls
  const pipeEntries = [];
  for (const wx of [-11.08, 11.08]) {
    for (const cz of [-6.0, 6.0]) {
      pipeEntries.push({ p: [wx, 2.85, cz], r: [halfPi, 0, 0], s: [0.068, 6.8, 0.068] });
      pipeEntries.push({ p: [wx, 2.62, cz], r: [halfPi, 0, 0], s: [0.048, 6.8, 0.048] });
      // Vertical drop risers into floor trench
      pipeEntries.push({ p: [wx, 1.42, cz - 2.9], r: [0, 0, 0], s: [0.058, 2.84, 0.058] });
      pipeEntries.push({ p: [wx, 1.42, cz + 2.9], r: [0, 0, 0], s: [0.058, 2.84, 0.058] });
    }
  }
  // Outer West & East wing wall pipes (adds rich mid-ground silhouette inside dark rooms)
  for (const ox of [-25.82, 25.82]) {
    for (const py of [1.25, 2.75, 3.05]) {
      pipeEntries.push({ p: [ox, py, 0.0], r: [halfPi, 0, 0], s: [0.065, 26.0, 0.065] });
    }
    for (const rz of [-12.0, -4.0, 4.0, 12.0]) {
      pipeEntries.push({ p: [ox, 2.4, rz], r: [0, 0, 0], s: [0.055, 4.8, 0.055] });
    }
  }
  const pipeInst = buildInstancedFromTransforms(THREE, pipeGeo, steelMat, pipeEntries, "biolab_wall_pipes");

  // 2. Crimson industrial shutoff wheel valves (Lambert avoids extra PBR program compile)
  const valveMat = new THREE.MeshLambertMaterial({ color: 0xb82e26 });
  const valveEntries = [
    { p: [-10.96, 1.55, -8.9], r: [0, 0, halfPi], s: [1, 1, 1] },
    { p: [-10.96, 1.55, 3.1], r: [0, 0, halfPi], s: [1, 1, 1] },
    { p: [10.96, 1.55, -3.1], r: [0, 0, halfPi], s: [1, 1, 1] },
    { p: [10.96, 1.55, 8.9], r: [0, 0, halfPi], s: [1, 1, 1] },
    { p: [-25.68, 1.25, -4.0], r: [0, 0, halfPi], s: [1, 1, 1] },
    { p: [-25.68, 1.25, 4.0], r: [0, 0, halfPi], s: [1, 1, 1] },
    { p: [25.68, 1.25, -4.0], r: [0, 0, halfPi], s: [1, 1, 1] },
    { p: [25.68, 1.25, 4.0], r: [0, 0, halfPi], s: [1, 1, 1] },
  ];
  const valveInst = buildInstancedFromTransforms(
    THREE,
    new THREE.TorusGeometry(0.14, 0.026, 8, 14),
    valveMat,
    valveEntries,
    "biolab_pipe_valves",
  );

  // 3. Floor heavy rubber power cable conduits running orthogonally from Bio Core plinth to wings
  const cableMat = new THREE.MeshLambertMaterial({ color: 0x151a1f });
  const cableEntries = [
    // East & West power runs into reactor plinth
    { p: [-6.8, 0.024, -0.58], r: [0, 0, halfPi], s: [0.038, 8.6, 0.038] },
    { p: [-6.8, 0.020, -0.44], r: [0, 0, halfPi], s: [0.028, 8.6, 0.028] },
    { p: [6.8, 0.024, 0.58], r: [0, 0, halfPi], s: [0.038, 8.6, 0.038] },
    { p: [6.8, 0.020, 0.44], r: [0, 0, halfPi], s: [0.028, 8.6, 0.028] },
    // Clean orthogonal North/South atrium cable runs hugging the floor neatly
    { p: [-3.9, 0.022, 7.2], r: [halfPi, 0, 0], s: [0.034, 8.4, 0.034] },
    { p: [-3.78, 0.020, 7.2], r: [halfPi, 0, 0], s: [0.026, 8.4, 0.026] },
    { p: [3.9, 0.022, -7.2], r: [halfPi, 0, 0], s: [0.034, 8.4, 0.034] },
    { p: [3.78, 0.020, -7.2], r: [halfPi, 0, 0], s: [0.026, 8.4, 0.026] },
    // Wing interior floor cable trays
    { p: [-15.8, 0.022, 0.4], r: [0, 0, halfPi], s: [0.034, 7.2, 0.034] },
    { p: [15.8, 0.022, -0.4], r: [0, 0, halfPi], s: [0.034, 7.2, 0.034] },
  ];
  const cableInst = buildInstancedFromTransforms(THREE, pipeGeo, cableMat, cableEntries, "biolab_floor_cables");

  // Low yellow-black protective cable crossing ramps aligned flush over the cables
  const rampMat = new THREE.MeshLambertMaterial({ color: 0xb88a20 });
  const rampEntries = [
    { p: [-6.4, 0.024, -0.51], r: [0, 0, 0], s: [0.55, 0.048, 0.52] },
    { p: [6.4, 0.024, 0.51], r: [0, 0, 0], s: [0.55, 0.048, 0.52] },
    { p: [-3.84, 0.024, 6.4], r: [0, halfPi, 0], s: [0.52, 0.048, 0.46] },
    { p: [3.84, 0.024, -6.4], r: [0, halfPi, 0], s: [0.52, 0.048, 0.46] },
  ];
  const rampInst = buildInstancedFromTransforms(THREE, new THREE.BoxGeometry(1, 1, 1), rampMat, rampEntries, "biolab_cable_ramps");

  // 4. Wall electrical junction cabinets & glowing status indicator strips
  const cabEntries = [
    { p: [-11.08, 1.55, -5.6], r: [0, 0, 0], s: [0.22, 0.78, 0.56] },
    { p: [-11.08, 1.55, 5.6], r: [0, 0, 0], s: [0.22, 0.78, 0.56] },
    { p: [11.08, 1.55, -5.6], r: [0, 0, 0], s: [0.22, 0.78, 0.56] },
    { p: [11.08, 1.55, 5.6], r: [0, 0, 0], s: [0.22, 0.78, 0.56] },
    { p: [-6.2, 1.55, -17.08], r: [0, halfPi, 0], s: [0.22, 0.78, 0.56] },
    { p: [6.2, 1.55, 17.08], r: [0, halfPi, 0], s: [0.22, 0.78, 0.56] },
  ];
  const cabInst = buildInstancedFromTransforms(THREE, new THREE.BoxGeometry(1, 1, 1), steelMat, cabEntries, "biolab_wall_cabinets");
  const ledEntries = cabEntries.map((c) => {
    const isZ = Math.abs(c.p[2]) > 15;
    return {
      p: [c.p[0] + (isZ ? 0 : c.p[0] < 0 ? 0.12 : -0.12), c.p[1] + 0.24, c.p[2] + (isZ ? (c.p[2] < 0 ? 0.12 : -0.12) : 0)],
      r: c.r,
      s: [0.02, 0.05, 0.26],
    };
  });
  const ledInst = buildInstancedFromTransforms(
    THREE,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0x42f0c8 }),
    ledEntries,
    "biolab_cabinet_leds",
  );

  // 5. Rising Cryo-Steam Plumes near Bio Core exhaust & West BioLab pipe valves
  const steamTex = trackTex(createSteamPlumeTexture(THREE));
  const steamMat = new THREE.MeshBasicMaterial({
    map: steamTex,
    color: 0xbaf2f8,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const steamAnchors = [
    [-2.55, 0.95, 1.35], [2.55, 0.95, -1.35],
    [-10.65, 1.55, -8.8], [-10.65, 1.55, 3.1],
    [10.65, 1.55, 8.8],
  ];
  const steamPlanes = [];
  const steamGeo = new THREE.PlaneGeometry(1.15, 2.25);
  for (let i = 0; i < steamAnchors.length; i++) {
    const [sx, sy, sz] = steamAnchors[i];
    for (let k = 0; k < 2; k++) {
      const m = new THREE.Mesh(steamGeo, steamMat);
      m.position.set(sx, sy, sz);
      m.rotation.y = k * halfPi + i * 0.45;
      m.name = `biolab_steam_${i}_${k}`;
      group.add(m);
      steamPlanes.push({ mesh: m, baseY: sy, phase: i * 1.35 + k * 0.5 });
    }
  }

  group.add(pipeInst, valveInst, cableInst, rampInst, cabInst, ledInst);
  return { steamPlanes, steamMat };
}

export function attachBiolabAtmosphereDetails({
  THREE,
  group,
  steelMat,
  envMap,
  ceilingY,
  sconceSpots,
  loadTex,
  trackTex,
  startAniso,
}) {
  const lightRig = addCeilingFixturesAndBeacons({
    THREE,
    group,
    steelMat,
    ceilingY,
    sconceSpots,
    trackTex,
  });
  addBakedWallAoStrips({ THREE, group, trackTex });
  addBiolabDecals({ THREE, group, loadTex, startAniso });
  const propRig = addIndustrialPropsAndSteam({ THREE, group, steelMat, envMap, trackTex });

  const applyDetailQuality = (presetId) => {
    const isLow = presetId === "low";
    for (let i = 0; i < propRig.steamPlanes.length; i++) {
      propRig.steamPlanes[i].mesh.visible = !isLow;
    }
    lightRig.beaconSplashMat.opacity = isLow ? 0.24 : 0.42;
  };

  // Zero-GC per-frame animation for flickering damaged fluorescents, red warning beacons, and rising steam
  const updateDetails = (tSec) => {
    // 1. Realistic stutter-flicker on 2 damaged fluorescent tubes
    for (let i = 0; i < lightRig.flickerControllers.length; i++) {
      const fc = lightRig.flickerControllers[i];
      const u = tSec * 1.9 + fc.phase;
      const wave = Math.sin(u * 3.7) * Math.sin(u * 11.3) * Math.sin(u * 23.1);
      const isDip = wave > 0.42 || (Math.sin(u * 0.65) > 0.86 && Math.sin(u * 19.0) > 0.1);
      const level = isDip ? 0.20 : 1.0;
      fc.tubeMat.color.setRGB(0.88 * level, 0.96 * level, 1.0 * level);
      fc.haloMat.opacity = 0.46 * level;
      fc.bounceMat.opacity = 0.26 * level;
    }

    // 2. Smooth red emergency beacon pulse (breaks teal palette with zero extra dynamic PointLights)
    const redPulse = 0.5 + 0.5 * Math.sin(tSec * 3.1);
    const sharpPulse = 0.24 + 0.76 * (redPulse * redPulse);
    lightRig.beaconLensMat.color.setRGB(0.42 + 0.58 * sharpPulse, 0.07 + 0.12 * sharpPulse, 0.06 + 0.09 * sharpPulse);
    lightRig.beaconSplashMat.opacity = 0.18 + 0.40 * sharpPulse;

    // 3. Gentle rising cryo-steam drift
    for (let i = 0; i < propRig.steamPlanes.length; i++) {
      const sp = propRig.steamPlanes[i];
      if (!sp.mesh.visible) continue;
      const cyc = (tSec * 0.32 + sp.phase) % 1.0;
      sp.mesh.position.y = sp.baseY + cyc * 0.55;
      const sc = 0.85 + Math.sin(cyc * Math.PI) * 0.32;
      sp.mesh.scale.set(sc, 0.90 + cyc * 0.28, 1.0);
    }
  };

  return { applyDetailQuality, updateDetails };
}
