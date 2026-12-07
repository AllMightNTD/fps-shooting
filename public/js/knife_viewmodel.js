/**
 * Drives knife_vm.glb sockets + M9 blade mount via THREE.AnimationMixer,
 * feeds animated sockets to fps_arms.glb (character-uniform sleeves/skin),
 * and renders an additive VIEW_LAYER Blade Slash Arc ribbon trail.
 */

export function createKnifeViewmodelController(root, animations, THREE, { viewLayer = 1 } = {}) {
  const clips = Array.isArray(animations) ? animations : [];
  const hasSockets = Boolean(
    root &&
    typeof root.getObjectByName === "function" &&
    root.getObjectByName("knife_left_socket") &&
    root.getObjectByName("knife_right_socket"),
  );
  if (!root || !clips.length || !hasSockets || !THREE || typeof THREE.AnimationMixer !== "function") {
    return {
      ready: false,
      playDraw() {},
      playAttack() {},
      playInspect() {},
      cancelInspect() {},
      update() {},
      getSocketWorldTransforms: () => false,
      getClipNames: () => [],
      getActiveClipName: () => "",
    };
  }

  const lSocket = root.getObjectByName("knife_left_socket");
  const rSocket = root.getObjectByName("knife_right_socket");
  const bladeBase = root.getObjectByName("blade_base");
  const bladeTip = root.getObjectByName("blade_tip");

  const mixer = new THREE.AnimationMixer(root);
  const actions = new Map();
  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    if (!clip || !clip.name) continue;
    const act = mixer.clipAction(clip);
    if (clip.name === "idle") {
      act.setLoop(THREE.LoopRepeat, Infinity);
    } else {
      act.setLoop(THREE.LoopOnce, 1);
      act.clampWhenFinished = true;
    }
    actions.set(clip.name, act);
  }

  // Pre-allocated additive Blade Slash Arc ribbon mesh on VIEW_LAYER (zero per-frame GC)
  const TRAIL_SAMPLES = 16;
  const trailPos = new Float32Array(TRAIL_SAMPLES * 2 * 3);
  const trailCol = new Float32Array(TRAIL_SAMPLES * 2 * 4);
  const trailIdx = [];
  for (let i = 0; i < TRAIL_SAMPLES - 1; i++) {
    const v = i * 2;
    trailIdx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
  }
  let trailMesh = null;
  let trailCount = 0;
  let trailElapsed = 0;
  let trailActiveUntil = 0;
  let trailHeavy = false;
  const baseHist = Array.from({ length: TRAIL_SAMPLES }, () => new THREE.Vector3());
  const tipHist = Array.from({ length: TRAIL_SAMPLES }, () => new THREE.Vector3());
  const _tmpBase = new THREE.Vector3();
  const _tmpTip = new THREE.Vector3();

  if (typeof THREE.BufferGeometry === "function" && typeof THREE.Mesh === "function") {
    const geo = new THREE.BufferGeometry();
    if (typeof geo.setIndex === "function") geo.setIndex(trailIdx);
    const posAttr = new THREE.BufferAttribute(trailPos, 3);
    const colAttr = new THREE.BufferAttribute(trailCol, 4);
    geo.setAttribute("position", posAttr);
    geo.setAttribute("color", colAttr);
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
    });
    trailMesh = new THREE.Mesh(geo, mat);
    trailMesh.frustumCulled = false;
    trailMesh.visible = false;
    if (trailMesh.layers) trailMesh.layers.set(viewLayer);
    if (typeof root.add === "function") root.add(trailMesh);
  }

  let activeAction = null;
  let activeClipName = "";
  let bobPhase = 0;
  let sprK = 0;
  const basePos = {
    x: root.position ? root.position.x : 0,
    y: root.position ? root.position.y : 0,
    z: root.position ? root.position.z : 0,
  };

  function crossfadeTo(name, fadeSec = 0.055, speed = 1.0) {
    const next = actions.get(name) || actions.get("idle");
    if (!next) return;
    if (activeAction && activeAction !== next) {
      activeAction.fadeOut(fadeSec);
    }
    next.reset();
    next.timeScale = speed;
    next.setEffectiveWeight(1);
    next.fadeIn(fadeSec).play();
    activeAction = next;
    activeClipName = next.getClip ? next.getClip().name : name;
  }

  mixer.addEventListener("finished", (ev) => {
    const finishedName = ev && ev.action && ev.action.getClip ? ev.action.getClip().name : "";
    if (finishedName && finishedName !== "idle") {
      crossfadeTo("idle", 0.08, 1.0);
    }
  });

  function playDraw() {
    trailCount = 0;
    trailActiveUntil = 0;
    if (trailMesh) trailMesh.visible = false;
    crossfadeTo(actions.has("draw") ? "draw" : "idle", 0.035, 1.0);
  }

  function playAttack(mode = "light", comboIdx = 0) {
    const isHeavy = mode === "heavy";
    const clipName = isHeavy
      ? (comboIdx % 2 === 0 ? "stab1" : "stab2")
      : (comboIdx % 2 === 0 ? "slash1" : "slash2");
    const chosen = actions.has(clipName) ? clipName : (isHeavy ? "stab1" : "slash1");
    trailCount = 0;
    trailElapsed = 0;
    trailHeavy = isHeavy;
    trailActiveUntil = isHeavy ? 0.34 : 0.26;
    crossfadeTo(chosen, 0.04, 1.0);
  }

  function playInspect() {
    if (!actions.has("inspect")) return;
    if (activeClipName === "slash1" || activeClipName === "slash2" || activeClipName === "stab1" || activeClipName === "stab2") {
      return;
    }
    crossfadeTo("inspect", 0.08, 1.0);
  }

  function cancelInspect() {
    if (activeClipName === "inspect") crossfadeTo("idle", 0.06, 1.0);
  }

  function updateTrailRibbon() {
    if (!trailMesh || !bladeBase || !bladeTip) return;
    if (trailElapsed > trailActiveUntil + 0.14) {
      trailMesh.visible = false;
      trailCount = 0;
      return;
    }
    if (trailElapsed <= trailActiveUntil) {
      bladeBase.getWorldPosition(_tmpBase);
      bladeTip.getWorldPosition(_tmpTip);
      if (typeof root.worldToLocal === "function") {
        root.worldToLocal(_tmpBase);
        root.worldToLocal(_tmpTip);
      }
      for (let i = Math.min(trailCount, TRAIL_SAMPLES - 1); i > 0; i--) {
        baseHist[i].copy(baseHist[i - 1]);
        tipHist[i].copy(tipHist[i - 1]);
      }
      baseHist[0].copy(_tmpBase);
      tipHist[0].copy(_tmpTip);
      if (trailCount < TRAIL_SAMPLES) trailCount++;
    }
    if (trailCount < 2) {
      trailMesh.visible = false;
      return;
    }
    const fadeTail = trailElapsed > trailActiveUntil
      ? Math.max(0, 1 - (trailElapsed - trailActiveUntil) / 0.14)
      : 1;
    const posAttr = trailMesh.geometry.attributes && trailMesh.geometry.attributes.position;
    const colAttr = trailMesh.geometry.attributes && trailMesh.geometry.attributes.color;
    if (!posAttr || !colAttr) return;
    const rCol = trailHeavy ? 1.0 : 0.85;
    const gCol = trailHeavy ? 0.86 : 0.94;
    const bCol = 1.0;

    for (let i = 0; i < TRAIL_SAMPLES; i++) {
      const idx = Math.min(i, trailCount - 1);
      const u = 1 - i / Math.max(1, trailCount - 1);
      const alpha = Math.pow(u, 1.8) * fadeTail * (trailHeavy ? 0.62 : 0.45);
      const pOff = i * 6;
      const cOff = i * 8;
      trailPos[pOff] = baseHist[idx].x;
      trailPos[pOff + 1] = baseHist[idx].y;
      trailPos[pOff + 2] = baseHist[idx].z;
      trailPos[pOff + 3] = tipHist[idx].x;
      trailPos[pOff + 4] = tipHist[idx].y;
      trailPos[pOff + 5] = tipHist[idx].z;

      trailCol[cOff] = rCol; trailCol[cOff + 1] = gCol; trailCol[cOff + 2] = bCol; trailCol[cOff + 3] = alpha * 0.15;
      trailCol[cOff + 4] = rCol; trailCol[cOff + 5] = gCol; trailCol[cOff + 6] = bCol; trailCol[cOff + 7] = alpha;
    }
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    if (typeof trailMesh.geometry.setDrawRange === "function") {
      trailMesh.geometry.setDrawRange(0, (trailCount - 1) * 6);
    }
    trailMesh.visible = true;
  }

  function update(dt, { active = false, mvRatio = 0, isSprinting = false } = {}) {
    if (!active) {
      if (trailMesh) trailMesh.visible = false;
      return;
    }
    const safeDt = Math.min(Math.max(0, dt || 0), 0.05);
    mixer.update(safeDt);

    sprK += ((isSprinting ? 1 : 0) - sprK) * Math.min(1, 10 * safeDt);
    bobPhase += safeDt * (mvRatio > 0.05 ? (isSprinting ? 11.4 : 7.8) : 1.4);
    const amp = mvRatio > 0.05 ? (isSprinting ? 0.0085 : 0.0045) : 0.0012;

    if (root.position && typeof root.position.set === "function") {
      root.position.set(
        basePos.x + Math.cos(bobPhase * 0.5) * amp * 0.85 - 0.015 * sprK,
        basePos.y - Math.abs(Math.sin(bobPhase)) * amp * 0.85 - 0.042 * sprK,
        basePos.z + 0.018 * sprK,
      );
    }
    if (root.rotation) {
      root.rotation.x = -0.14 * sprK;
      root.rotation.y = 0.22 * sprK;
      root.rotation.z = -0.12 * sprK;
    }
    if (typeof root.updateMatrixWorld === "function") root.updateMatrixWorld(true);
    trailElapsed += safeDt;
    updateTrailRibbon();
  }

  function getSocketWorldTransforms(outLeftPos, outLeftQuat, outRightPos, outRightQuat) {
    if (typeof root.updateMatrixWorld === "function") root.updateMatrixWorld(true);
    lSocket.getWorldPosition(outLeftPos);
    lSocket.getWorldQuaternion(outLeftQuat);
    rSocket.getWorldPosition(outRightPos);
    rSocket.getWorldQuaternion(outRightQuat);
    return true;
  }

  return {
    ready: actions.size > 0,
    playDraw,
    playAttack,
    playInspect,
    cancelInspect,
    update,
    getSocketWorldTransforms,
    getClipNames: () => Array.from(actions.keys()),
    getActiveClipName: () => activeClipName,
  };
}
