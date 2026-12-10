import { QUALITY_PRESETS, updateTexturesAnisotropyInPlace } from "./graphics_quality.js";
import {
  getSharedMicroDetailNormalTexture,
  injectMapMicroDetailShader,
  optimizeStaticMapHierarchy,
} from "./map_detail_textures.js";

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash2(ix, iz, mult = 1274126177) {
  let n = Math.imul(ix * 374761393 + iz * 668265263, mult);
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function noise2(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return (a * (1 - ux) + b * ux) * (1 - uz) + (c * (1 - ux) + d * ux) * uz;
}

function fbm2(x, z, octaves, ampInit, rotX, rotZ) {
  let px = x;
  let pz = z;
  let v = 0;
  let a = ampInit;
  for (let k = 0; k < octaves; k++) {
    v += a * noise2(px, pz);
    const nx = 0.8 * px + 0.6 * pz;
    const nz = -0.6 * px + 0.8 * pz;
    px = nx * 2.02 + rotX;
    pz = nz * 2.02 + rotZ;
    a *= 0.48;
  }
  return v;
}

function periodicNoise(nx, ny, period, seedOff) {
  const x0 = Math.floor(nx);
  const y0 = Math.floor(ny);
  const fx = nx - x0;
  const fy = ny - y0;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const h = (ix, iy) => {
    const wx = ((ix % period) + period) % period;
    const wy = ((iy % period) + period) % period;
    let n = Math.imul(wx * 374761393 + wy * 668265263 + seedOff, 1274126177);
    n = (n ^ (n >>> 13)) * 1274126177;
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  };
  const a = h(x0, y0);
  const b = h(x0 + 1, y0);
  const c = h(x0, y0 + 1);
  const d = h(x0 + 1, y0 + 1);
  return (a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy;
}

function makeSeededRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function sampleHarborPuddle(x, z) {
  const w =
    0.5 +
    0.28 * Math.sin(x * 0.21 + 0.7) * Math.cos(z * 0.19 - 0.4) +
    0.22 * Math.sin((x + z) * 0.13);
  return clamp(w, 0, 1);
}

export function sampleMilitaryPuddle(x, z) {
  if (x > -27.2 && x < -16.8 && Math.abs(Math.abs(z) - 14.0) < 7.2) return 0;
  const pField = fbm2(x * 0.072, z * 0.072, 4, 0.52, 17.3, 9.2);
  return smoothstep(0.58, 0.68, pField);
}

export function sampleMilitaryDirt(x, z) {
  if (x > -27.2 && x < -16.8 && Math.abs(Math.abs(z) - 14.0) < 7.2) return 0;
  const macroA = fbm2(x * 0.042, z * 0.042, 3, 0.52, 17.3, 9.2);
  return smoothstep(0.46, 0.72, macroA);
}

export function sampleBiolabPuddle(x, z) {
  const rCore = Math.hypot(x, z);
  const halo = rCore > 2.4 && rCore < 6.4 ? smoothstep(6.4, 3.6, rCore) * 0.16 : 0.0;
  const f = fbm2(x * 0.14 + 4.2, z * 0.14 - 3.1, 2, 0.54, 11.4, -7.8) + halo;
  return smoothstep(0.58, 0.74, f);
}

export function sampleSubwayPuddle(x, z) {
  const f = fbm2(x * 0.16 + 2.3, z * 0.16 + 4.9, 2, 0.54, 7.1, -5.2);
  return smoothstep(0.58, 0.76, f);
}

export function sampleDesertSurface(x, y, z) {
  if (y >= 7.85) return "metal";
  if (y >= 3.6 && y <= 4.5) {
    if (x >= 1.0 && x <= 4.0 && z >= -15.4 && z <= 12.8) return "metal";
    if (x >= 3.8 && x <= 11.2 && z >= 8.0 && z <= 11.0) return "metal";
    if (x >= -15.0 && x <= 1.2 && z >= -7.6 && z <= -4.8) return "metal";
  }
  if (x >= 19.5 && x <= 34.8 && z >= -11.8 && z <= 14.6 && y >= 4.0) return "concrete";
  return "dirt";
}

export function createCanvasTexture(THREE, w, h, drawFn, repeat = 0, maxAniso = 8) {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (ctx) drawFn(ctx, w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (repeat) t.repeat.set(repeat, repeat);
  t.anisotropy = maxAniso;
  return t;
}

function resizeShadowMapInPlace(light, nextSize) {
  if (!light?.shadow?.mapSize) return;
  if (light.shadow.mapSize.x === nextSize && light.shadow.mapSize.y === nextSize) return;
  light.shadow.mapSize.set(nextSize, nextSize);
  if (light.shadow.map) {
    light.shadow.map.dispose();
    light.shadow.map = null;
  }
}

function setShadowCameraBounds(light, left, right, top, bottom, near, far) {
  const cam = light.shadow.camera;
  cam.left = left;
  cam.right = right;
  cam.top = top;
  cam.bottom = bottom;
  cam.near = near;
  cam.far = far;
  cam.updateProjectionMatrix();
}

function applyShadowBiasAndLayers(THREE, light, cfg = {}) {
  light.castShadow = true;
  if (cfg.bias !== undefined) light.shadow.bias = cfg.bias;
  if (cfg.normalBias !== undefined) light.shadow.normalBias = cfg.normalBias;
  if (cfg.radius !== undefined) light.shadow.radius = cfg.radius;
  if (light.layers && typeof light.layers.enableAll === "function") {
    light.layers.enableAll();
  }
}

const _pmremCache = new WeakMap();

function getCachedPMREMGenerator(THREE, renderer) {
  if (!renderer || typeof THREE.PMREMGenerator !== "function") return null;
  let entry = _pmremCache.get(renderer);
  if (!entry || entry.Ctor !== THREE.PMREMGenerator) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    entry = { Ctor: THREE.PMREMGenerator, pmrem };
    _pmremCache.set(renderer, entry);
  }
  return entry.pmrem;
}

function safeBuildPMREMFromScene(THREE, renderer, buildSceneFn, sigma = 0.03) {
  const pmrem = getCachedPMREMGenerator(THREE, renderer);
  if (!pmrem) return null;
  try {
    const envScene = new THREE.Scene();
    const disposables = [];
    buildSceneFn(envScene, disposables);
    const rt = pmrem.fromScene(envScene, sigma);
    for (const d of disposables) d?.dispose?.();
    return rt?.texture || null;
  } catch {
    return null;
  }
}

function createEnvMapHandle({ group, managedTextures, deferEnvMap, buildFn }) {
  let envMap = null;
  let built = false;
  const ensureEnvMap = () => {
    if (built) return envMap;
    built = true;
    envMap = buildFn() || null;
    if (envMap) {
      managedTextures?.add(envMap);
      applyEnvMapToGroup(group, envMap);
    }
    return envMap;
  };
  if (!deferEnvMap) ensureEnvMap();
  return {
    getEnvMap: () => envMap,
    ensureEnvMap,
  };
}

function applyEnvMapToGroup(group, envMap) {
  if (!group || !envMap) return;
  group.traverse((o) => {
    if ((o.isMesh || o.isInstancedMesh) && o.material && !o.material.isShaderMaterial) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (m && "envMap" in m && m.envMap !== envMap) {
          m.envMap = envMap;
          m.needsUpdate = true;
        }
      }
    }
  });
}

function getHwMaxAniso(renderer) {
  return renderer?.capabilities?.getMaxAnisotropy?.() || 8;
}

export function resolveQualityPreset(preset, fallback = QUALITY_PRESETS.high) {
  if (typeof preset === "string") {
    return QUALITY_PRESETS[preset] || fallback;
  }
  return preset && typeof preset === "object" ? preset : fallback;
}

function createShadowPresetController(
  light,
  {
    basePos,
    targetY = 0,
    parkY = 500,
    near = 4,
    far = 150,
    defaultExtent = 24,
    lowParkedExtent = 0.05,
    getShadowMapSize = (p, active) => (active ? (p.shadowMapSize || 1024) : (p.shadowMapSize || 16)),
    getExtent = (p, active) => (active ? (p.shadowExtent || defaultExtent) : lowParkedExtent),
    clampCenter = null,
    snapToTexel = false,
  } = {},
) {
  let shadowsActive = true;
  let lastCenterX = Number.NaN;
  let lastCenterZ = Number.NaN;

  const parkShadow = () => {
    light.target.position.set(0, parkY, 0);
    light.target.updateMatrixWorld();
    light.position.set(basePos[0], parkY + basePos[1], basePos[2]);
    if (typeof light.updateMatrixWorld === "function") light.updateMatrixWorld();
  };

  const centerOn = (cx, cz, force = false) => {
    if (!shadowsActive) {
      parkShadow();
      return false;
    }
    let sx = cx;
    let sz = cz;
    if (clampCenter) {
      sx = clamp(sx, clampCenter.minX, clampCenter.maxX);
      sz = clamp(sz, clampCenter.minZ, clampCenter.maxZ);
    }
    if (snapToTexel) {
      const ext = Math.abs(light.shadow.camera.right - light.shadow.camera.left) * 0.5 || defaultExtent;
      const mapSz = light.shadow.mapSize.x || 1024;
      const texelSize = (ext * 2) / mapSz;
      sx = Math.round(sx / texelSize) * texelSize;
      sz = Math.round(sz / texelSize) * texelSize;
      if (!force && Math.abs(sx - lastCenterX) < 1e-3 && Math.abs(sz - lastCenterZ) < 1e-3) {
        return false;
      }
    }
    lastCenterX = sx;
    lastCenterZ = sz;
    light.target.position.set(sx, targetY, sz);
    light.target.updateMatrixWorld();
    light.position.set(sx + basePos[0], basePos[1], sz + basePos[2]);
    if (typeof light.updateMatrixWorld === "function") light.updateMatrixWorld();
    return true;
  };

  const applyPreset = (preset, focusPos = null) => {
    const p = resolveQualityPreset(preset);
    light.castShadow = true;
    shadowsActive = Boolean(p.shadowsEnabled);
    lastCenterX = Number.NaN;
    lastCenterZ = Number.NaN;
    const ext = getExtent(p, shadowsActive);
    const mapSz = getShadowMapSize(p, shadowsActive);
    setShadowCameraBounds(
      light,
      -ext,
      ext,
      ext,
      -ext,
      shadowsActive ? near : 0.1,
      shadowsActive ? far : 1.0,
    );
    resizeShadowMapInPlace(light, mapSz);
    if (shadowsActive) {
      centerOn(focusPos ? focusPos.x : 0, focusPos ? focusPos.z : 0, true);
    } else {
      parkShadow();
    }
  };

  const unparkForWarmup = (warmupExtent, focusPos = null) => {
    shadowsActive = true;
    setShadowCameraBounds(light, -warmupExtent, warmupExtent, warmupExtent, -warmupExtent, near, far);
    centerOn(focusPos ? focusPos.x : 0, focusPos ? focusPos.z : 0, true);
  };

  return {
    isActive: () => shadowsActive,
    getLastCenter: () => ({ x: lastCenterX, z: lastCenterZ }),
    centerOn,
    applyPreset,
    unparkForWarmup,
  };
}

function createDirectionalSun(THREE, cfg, fallbackColor, fallbackIntensity, fallbackPos) {
  const pos = cfg?.pos || fallbackPos;
  const light = new THREE.DirectionalLight(cfg?.color ?? fallbackColor, cfg?.intensity ?? fallbackIntensity);
  light.position.set(pos[0], pos[1], pos[2]);
  applyShadowBiasAndLayers(THREE, light, {
    bias: cfg?.bias ?? -0.0004,
    normalBias: cfg?.normalBias ?? 0.02,
    radius: cfg?.radius,
  });
  return light;
}

// ---------- Military Runtime Hooks ----------

const MIL_HEIGHT_FOG_VERT = `
  #include <project_vertex>
  vec4 milFogWp = vec4( transformed, 1.0 );
  #ifdef USE_INSTANCING
    milFogWp = instanceMatrix * milFogWp;
  #endif
  milFogWp = modelMatrix * milFogWp;
  vMilWorldPos = milFogWp.xyz;
`;

const MIL_HEIGHT_FOG_FRAG = `
  #ifdef USE_FOG
    vec3 milToFrag = vMilWorldPos - cameraPosition;
    float milDist = length(milToFrag);
    vec3 milViewDir = milToFrag / max(milDist, 0.0001);
    float milNearClear = smoothstep(uMilFogParams.x, uMilFogParams.y, milDist);
    float milHeightBand = exp(-max(0.0, vMilWorldPos.y - 0.4) * 0.048);
    float milDistFog = 1.0 - exp(-milDist * (uMilFogParams.z + uMilFogParams.w * milHeightBand));
    float milFogAmt = clamp(milDistFog * milNearClear, 0.0, 0.88);
    float milSunScatter = pow(max(dot(milViewDir, uMilSunDir), 0.0), 4.5);
    vec3 milFogCol = mix(fogColor, uMilSunFogColor, milSunScatter * 0.22);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, milFogCol, milFogAmt);
  #endif
  if (uMilPostGrade > 0.5) {
    float milLum = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
    gl_FragColor.rgb = mix(vec3(milLum), gl_FragColor.rgb, 1.09);
    gl_FragColor.rgb = max(vec3(0.0), (gl_FragColor.rgb - 0.16) * 1.08 + 0.16);
  }
`;

function applyMilitaryHeightFog(mat, fogUniforms, extraHook = null, cacheTag = "mil_hfog_std") {
  const prevCompile = mat.onBeforeCompile;
  mat.customProgramCacheKey = () => cacheTag;
  mat.onBeforeCompile = (shader, r) => {
    if (prevCompile) prevCompile(shader, r);
    shader.uniforms.uMilSunDir = fogUniforms.uMilSunDir;
    shader.uniforms.uMilSunFogColor = fogUniforms.uMilSunFogColor;
    shader.uniforms.uMilFogParams = fogUniforms.uMilFogParams;
    shader.uniforms.uMilPostGrade = fogUniforms.uMilPostGrade;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vMilWorldPos;")
      .replace("#include <project_vertex>", MIL_HEIGHT_FOG_VERT);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vMilWorldPos;\nuniform vec3 uMilSunDir;\nuniform vec3 uMilSunFogColor;\nuniform vec4 uMilFogParams;\nuniform float uMilPostGrade;",
      )
      .replace("#include <fog_fragment>", MIL_HEIGHT_FOG_FRAG);
    if (extraHook) extraHook(shader, r);
  };
  mat.needsUpdate = true;
}

function buildMilitaryEnvMap(THREE, renderer, sunDir) {
  const tex = createCanvasTexture(THREE, 128, 64, (ctx, w, h) => {
    const img = ctx.createImageData(w, h);
    const d = img.data;
    for (let py = 0; py < h; py++) {
      const v = py / (h - 1);
      const phi = v * Math.PI;
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);
      for (let px = 0; px < w; px++) {
        const u = px / w;
        const theta = u * Math.PI * 2;
        const dx = -Math.cos(theta) * sinP;
        const dy = cosP;
        const dz = Math.sin(theta) * sinP;
        const idx = (py * w + px) * 4;
        if (dy < -0.02) {
          const gFade = clamp((-dy - 0.02) * 3.0, 0, 1);
          d[idx] = Math.round(92 * (1 - gFade) + 42 * gFade);
          d[idx + 1] = Math.round(96 * (1 - gFade) + 46 * gFade);
          d[idx + 2] = Math.round(88 * (1 - gFade) + 38 * gFade);
          d[idx + 3] = 255;
          continue;
        }
        const sunDot = Math.max(0, dx * sunDir.x + dy * sunDir.y + dz * sunDir.z);
        const mie = Math.pow(sunDot, 4.5) * 0.32 + Math.pow(sunDot, 32.0) * 0.65;
        const hMix = Math.pow(1 - clamp(dy, 0, 1), 2.5);
        const cld = smoothstep(0.46, 0.72, periodicNoise(u * 6, v * 4, 6, 43)) * smoothstep(0.05, 0.25, dy);
        let r = 0.20 + 0.56 * hMix + mie * 0.45;
        let g = 0.36 + 0.46 * hMix + mie * 0.36;
        let b = 0.58 + 0.29 * hMix + mie * 0.18;
        r = r * (1 - cld * 0.55) + (0.86 + mie * 0.18) * (cld * 0.55);
        g = g * (1 - cld * 0.55) + (0.88 + mie * 0.14) * (cld * 0.55);
        b = b * (1 - cld * 0.55) + (0.90 + mie * 0.08) * (cld * 0.55);
        d[idx] = clamp(Math.round(r * 255), 0, 255);
        d[idx + 1] = clamp(Math.round(g * 255), 0, 255);
        d[idx + 2] = clamp(Math.round(b * 255), 0, 255);
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  });
  if (tex) {
    if (THREE.SRGBColorSpace !== undefined) tex.colorSpace = THREE.SRGBColorSpace;
    if (THREE.sRGBEncoding !== undefined) tex.encoding = THREE.sRGBEncoding;
  }

  const envMap = safeBuildPMREMFromScene(
    THREE,
    renderer,
    (es, disposables) => {
      const pmremGeo = new THREE.SphereGeometry(28, 28, 14);
      const pmremMat = new THREE.MeshBasicMaterial({ map: tex || undefined, color: tex ? 0xffffff : 0x8aa8c8, side: THREE.BackSide, toneMapped: false });
      const sunBounceGeo = new THREE.SphereGeometry(3.4, 12, 8);
      const sunBounceMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.15, 1.78, 1.35), toneMapped: false });
      const sunBounce = new THREE.Mesh(sunBounceGeo, sunBounceMat);
      sunBounce.position.set(sunDir.x * 24, sunDir.y * 24, sunDir.z * 24);
      es.add(new THREE.Mesh(pmremGeo, pmremMat), sunBounce);
      disposables.push(pmremGeo, pmremMat, sunBounceGeo, sunBounceMat, tex);
    },
    0.032,
  );
  return envMap;
}

function buildMilitarySkyDome(THREE, cloudNoiseTex, cloudCirrusTex, sunDir) {
  const uniforms = {
    uSunDir: { value: sunDir.clone() },
    uCloudTex: { value: cloudNoiseTex || null },
    uCirrusTex: { value: cloudCirrusTex || cloudNoiseTex || null },
    uTime: { value: 0.0 },
    uCloudDetail: { value: 1.0 },
    uCloudEnabled: { value: 1.0 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vWorldDir = position;
        vec4 clipPos = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0);
        gl_Position = vec4(clipPos.xy, clipPos.w * 0.99999, clipPos.w);
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform sampler2D uCloudTex;
      uniform sampler2D uCirrusTex;
      uniform float uTime;
      uniform float uCloudDetail;
      uniform float uCloudEnabled;
      varying vec3 vWorldDir;
      float sampleCumulus(vec2 p, vec2 drift, float detail) {
        vec4 macro = texture2D(uCloudTex, p * 0.32 + drift * 0.30);
        vec4 med = texture2D(uCloudTex, p * 0.78 + drift);
        float coverage = macro.b * 0.56 + med.r * 0.68 - 0.43;
        float erode = (1.0 - med.g) * mix(0.12, 0.28, detail);
        float fine = detail > 0.45 ? (texture2D(uCloudTex, p * 1.95 - drift * 0.45).g - 0.5) * 0.17 * detail : 0.0;
        float crisp = detail > 0.75 ? (texture2D(uCloudTex, p * 3.65 + drift * 0.65).r - 0.5) * 0.09 : 0.0;
        return smoothstep(0.025, 0.22, coverage - erode + fine + crisp);
      }
      void main() {
        vec3 dir = normalize(vWorldDir);
        float elev = dir.y;
        float sunDot = max(0.0, dot(dir, uSunDir));
        if (elev < -0.05) {
          vec3 groundCol = mix(vec3(0.30, 0.36, 0.42), vec3(0.10, 0.12, 0.14), smoothstep(-0.05, -0.42, elev));
          gl_FragColor = vec4(groundCol, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          return;
        }
        float tElev = clamp(elev, 0.0, 1.0);
        float horizonPow = pow(1.0 - tElev, 3.1);
        float midSkyPow = pow(1.0 - tElev, 1.38);
        vec3 zenithCol = vec3(0.016, 0.078, 0.235);
        vec3 midSkyCol = vec3(0.088, 0.235, 0.462);
        vec3 horizonCol = vec3(0.58, 0.70, 0.81);
        vec3 sunHorizonTint = vec3(0.98, 0.92, 0.82);
        vec3 sky = mix(zenithCol, midSkyCol, midSkyPow);
        sky = mix(sky, horizonCol, horizonPow);
        float mieWide = pow(sunDot, 5.2) * 0.32;
        float mieTight = pow(sunDot, 38.0) * 0.66;
        float sunCorona = pow(sunDot, 280.0) * 1.55;
        float sunDisc = smoothstep(0.99938, 0.99978, sunDot) * 6.5;
        sky = mix(sky, sunHorizonTint, clamp(pow(sunDot, 2.2) * horizonPow * 0.56 + mieWide * 0.44, 0.0, 0.84));
        sky += vec3(1.0, 0.92, 0.76) * (mieWide * 0.38 + mieTight * 0.70);
        float cloudSunOccl = 0.0;
        if (uCloudEnabled > 0.5 && elev > 0.005) {
          float horizonFade = smoothstep(0.015, 0.14, elev);
          vec2 drift = vec2(uTime * 0.0040, uTime * 0.0014);
          if (uCloudDetail > 0.65) {
            vec2 cirUv = dir.xz / (elev + 0.34) * vec2(0.24, 0.34) + drift * 0.25;
            float cirMask = texture2D(uCirrusTex, cirUv).r;
            float cirVal = smoothstep(0.58, 0.86, cirMask) * horizonFade * (1.0 - smoothstep(0.75, 0.98, elev)) * 0.24;
            vec3 cirCol = mix(vec3(0.80, 0.86, 0.93), vec3(1.22, 1.16, 1.06), pow(sunDot, 2.4));
            sky = mix(sky, cirCol, cirVal);
          }
          vec2 cloudP = dir.xz / (elev + 0.26) * 0.34;
          float density = sampleCumulus(cloudP, drift, uCloudDetail) * horizonFade;
          cloudSunOccl = density;
          if (density > 0.004) {
            vec2 sunPlane = normalize(uSunDir.xz + vec2(0.0001, 0.0)) * 0.072;
            float dSun1 = sampleCumulus(cloudP + sunPlane, drift, uCloudDetail * 0.65);
            float dSun2 = uCloudDetail > 0.35 ? sampleCumulus(cloudP + sunPlane * 2.5, drift, 0.25) : dSun1;
            float optDepth = (dSun1 * 0.60 + dSun2 * 0.40) * 2.05;
            float lightTrans = exp(-optDepth * 2.05);
            float powder = mix(0.60, 1.08, 1.0 - exp(-density * 4.5));
            float silverLining = pow(sunDot, 9.5) * (1.0 - density * 0.42) * 1.45 + pow(sunDot, 2.8) * 0.30;
            vec3 cloudLitCol = vec3(1.56, 1.50, 1.42) * (lightTrans * powder + silverLining * 0.60);
            vec3 cloudShadowCol = mix(vec3(0.14, 0.21, 0.31), vec3(0.34, 0.43, 0.54), clamp(elev * 1.0 + 0.16, 0.0, 1.0));
            vec3 cloudRgb = mix(cloudShadowCol, cloudLitCol, clamp(lightTrans * 0.88 + 0.12, 0.0, 1.0));
            cloudRgb = mix(horizonCol * 1.06, cloudRgb, smoothstep(0.015, 0.20, elev));
            sky = mix(sky, cloudRgb, clamp(density * 0.97, 0.0, 0.98));
          }
        }
        float sunThroughCloud = 1.0 - cloudSunOccl * 0.58;
        sky += vec3(1.0, 0.96, 0.86) * (sunCorona * sunThroughCloud + sunDisc * (0.48 + 0.52 * sunThroughCloud));
        gl_FragColor = vec4(sky, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  mat.customProgramCacheKey = () => "mil_sky_dome_main";
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(10.0, 24, 14), mat);
  mesh.name = "military_sky_dome";
  mesh.frustumCulled = false;
  return { skyMesh: mesh, skyUniforms: uniforms };
}

function createMilitaryTerrainMaterial(THREE, sunDir, detailTex, mottleTex, fogUniforms, fogHorizonHex) {
  const toLinear = (hex) => new THREE.Color(hex);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDir.clone() },
      uDetailTex: { value: detailTex || null },
      uMottleTex: { value: mottleTex || detailTex || null },
      uFogHorizon: { value: toLinear(fogHorizonHex) },
      uFogFarPeak: { value: toLinear(0xc5d6e4) },
      uFogSunTint: { value: toLinear(0xf2e6d0) },
      uValleyMistCol: { value: toLinear(0xd6e2ea) },
      uMilPostGrade: fogUniforms.uMilPostGrade,
      uHazeScale: { value: 1.0 },
    },
    side: THREE.FrontSide,
    fog: false,
    vertexShader: `
      attribute vec3 color;
      varying vec3 vWorldPos;
      varying vec3 vWorldNrm;
      varying vec3 vTerrainData;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNrm = normalize(mat3(modelMatrix) * normal);
        vTerrainData = color;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform sampler2D uDetailTex;
      uniform sampler2D uMottleTex;
      uniform vec3 uFogHorizon;
      uniform vec3 uFogFarPeak;
      uniform vec3 uFogSunTint;
      uniform vec3 uValleyMistCol;
      uniform float uMilPostGrade;
      uniform float uHazeScale;
      varying vec3 vWorldPos;
      varying vec3 vWorldNrm;
      varying vec3 vTerrainData;
      void main() {
        vec2 wpXZ = vWorldPos.xz;
        float elev = vWorldPos.y;
        vec2 uvMacro = wpXZ * 0.0115 + vec2(elev * 0.008, -elev * 0.006);
        vec2 uvMicro = wpXZ * 0.048 + vec2(elev * 0.022, elev * 0.016);
        vec2 uvFine = wpXZ * 0.145 - vec2(elev * 0.035, 0.44);
        vec4 detMacro = texture2D(uDetailTex, uvMacro);
        vec4 detMicro = texture2D(uDetailTex, uvMicro);
        vec4 detFine = texture2D(uDetailTex, uvFine);
        float mMacro = texture2D(uMottleTex, uvMacro).r;
        float mMicro = texture2D(uMottleTex, uvMicro).r;
        float mFine = texture2D(uMottleTex, uvFine).r;
        float angW = atan(wpXZ.y, wpXZ.x);
        float erodRib = sin(angW * 68.0 + detMacro.b * 5.2 + elev * 0.09) * 0.65 +
                        sin(angW * 124.0 - detMicro.b * 4.4 - elev * 0.14) * 0.35;
        float cragCrevice = smoothstep(-0.72, 0.72, erodRib);
        float strata = clamp(detMacro.b * 0.42 + detMicro.b * 0.34 + cragCrevice * 0.32, 0.0, 1.0);
        float mottle = mMacro * 0.50 + mMicro * 0.34 + mFine * 0.16;
        vec2 nOff = (detMicro.rg - 0.5) * 1.65 + (detFine.rg - 0.5) * 0.85 + vec2(erodRib * 0.48, (detMacro.r - 0.5) * 0.65);
        float baseSlope = clamp(1.0 - vWorldNrm.y, 0.0, 1.0);
        float rockMask = clamp(
          smoothstep(0.16, 0.35, baseSlope + (strata - 0.5) * 0.20) +
          smoothstep(22.0, 40.0, elev + (mottle - 0.5) * 12.0),
          0.0, 1.0
        );
        float reliefAmp = mix(0.45, 1.45, rockMask);
        vec3 N = normalize(vWorldNrm + vec3(nOff.x * reliefAmp, 0.0, nOff.y * reliefAmp));
        vec3 grassSun = vec3(0.098, 0.125, 0.045);
        vec3 grassOlive = vec3(0.046, 0.072, 0.028);
        vec3 earthDirt = vec3(0.112, 0.090, 0.058);
        vec3 meadowCol = mix(grassOlive, grassSun, smoothstep(0.28, 0.76, mottle));
        float wallEdgeDirt = (1.0 - smoothstep(38.0, 62.0, max(abs(wpXZ.x), abs(wpXZ.y) * 0.8))) * (0.45 + 0.55 * detMicro.b);
        meadowCol = mix(meadowCol, earthDirt, clamp(wallEdgeDirt * 0.52 + smoothstep(0.68, 0.88, detMacro.b) * 0.30, 0.0, 0.65));
        vec3 forestCol = mix(vec3(0.012, 0.032, 0.016), vec3(0.032, 0.058, 0.026), mottle);
        float forestBelt = smoothstep(2.0, 10.0, elev) * (1.0 - smoothstep(23.0, 38.0, elev));
        vec3 vegCol = mix(meadowCol, forestCol, forestBelt * 0.86);
        vec3 rockCol = mix(vec3(0.012, 0.017, 0.024), vec3(0.052, 0.058, 0.064), smoothstep(0.16, 0.66, strata));
        rockCol = mix(rockCol, vec3(0.145, 0.148, 0.144), smoothstep(0.64, 0.92, strata) * 0.72 + smoothstep(30.0, 72.0, elev) * 0.32 * detMacro.b);
        vec3 albedo = mix(vegCol, rockCol, rockMask);
        float sunVis = vTerrainData.x;
        float gullyAO = vTerrainData.y * mix(0.56, 1.18, cragCrevice);
        float ndl = max(0.0, dot(N, uSunDir));
        float direct = (pow(ndl, 0.88) * 0.92 + smoothstep(-0.24, 0.34, dot(N, uSunDir)) * 0.16) * sunVis;
        vec3 lit = albedo * (vec3(2.55, 2.22, 1.76) * direct + mix(vec3(0.055, 0.092, 0.155), vec3(0.165, 0.245, 0.375), N.y * 0.5 + 0.5) * gullyAO);
        vec3 toCam = cameraPosition - vWorldPos;
        float dist = length(toCam);
        vec3 viewDir = -toCam / max(dist, 0.001);
        float sunScatter = pow(max(0.0, dot(viewDir, uSunDir)), 4.0);
        float aerialAmt = clamp((1.0 - exp(-max(0.0, dist - 112.0) * 0.0029 * uHazeScale)) * mix(1.0, 0.74, smoothstep(14.0, 82.0, elev)), 0.0, 0.74);
        vec3 aerialCol = mix(mix(uFogHorizon, uFogFarPeak, smoothstep(175.0, 325.0, dist)), uFogSunTint, sunScatter * 0.32);
        lit = mix(lit, aerialCol, aerialAmt);
        float valleyMist = clamp(exp(-max(0.0, elev - 0.5) * 0.082) * smoothstep(58.0, 155.0, dist) * (1.0 - smoothstep(265.0, 365.0, dist) * 0.35) * (0.42 + sunScatter * 0.38) * uHazeScale, 0.0, 0.68);
        lit = mix(lit, mix(uValleyMistCol, uFogSunTint, sunScatter * 0.42), valleyMist);
        if (uMilPostGrade > 0.5) {
          float lum = dot(lit, vec3(0.2126, 0.7152, 0.0722));
          lit = mix(vec3(lum), lit, 1.07);
          lit = max(vec3(0.0), (lit - 0.14) * 1.06 + 0.14);
        }
        gl_FragColor = vec4(lit, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  mat.customProgramCacheKey = () => "mil_hfog_terrain";
  return mat;
}

function hydrateMilitaryHooks({ THREE, renderer, group, meta, texturesMap, instancedMap, staticMap, managedTextures, initialPreset, deferEnvMap = false }) {
  const fogHex = meta.fogColor ?? 0x9eb6cb;
  const sunFogHex = meta.sunFogColor ?? 0xf3e4c9;
  const sunCfg = meta.sunPos || { x: 68, y: 78, z: -56 };
  const sunPos = new THREE.Vector3(sunCfg.x, sunCfg.y, sunCfg.z);
  const sunDir = sunPos.clone().normalize();
  const halfExt = meta.worldMaskHalfExtents || [72, 82];

  const fogUniforms = {
    uMilSunDir: { value: sunDir.clone() },
    uMilSunFogColor: { value: new THREE.Color(sunFogHex) },
    uMilFogParams: { value: new THREE.Vector4(14.0, 34.0, 0.0022, 0.0030) },
    uMilPostGrade: { value: 1.0 },
  };
  const windUniform = { value: 0.0 };
  const windScaleUniform = { value: 1.0 };

  const hemiCfg = meta.lights?.hemi || {};
  const hemi = new THREE.HemisphereLight(hemiCfg.sky ?? 0xa2c0de, hemiCfg.ground ?? 0x564b3d, hemiCfg.intensity ?? 0.52);
  group.add(hemi);
  const dirCfg = meta.lights?.dir || {};
  const sun = createDirectionalSun(THREE, dirCfg, 0xffe9c2, 2.65, [sunPos.x, sunPos.y, sunPos.z]);
  group.add(sun, sun.target);

  const envHandle = createEnvMapHandle({
    group,
    managedTextures,
    deferEnvMap,
    buildFn: () => buildMilitaryEnvMap(THREE, renderer, sunDir),
  });

  const cloudTex = texturesMap.military_cloud_noise || null;
  const cirrusTex = texturesMap.military_cloud_cirrus || cloudTex;
  const { skyMesh, skyUniforms } = buildMilitarySkyDome(THREE, cloudTex, cirrusTex, sunDir);
  group.add(skyMesh);

  const detailTex = texturesMap.military_terrain_detail || null;
  const mottleTex = texturesMap.military_terrain_mottle || detailTex;
  const terrainUniforms = (staticMap.military_sculpted_mountains || staticMap.military_far_alpine_peaks)
    ? (() => {
        const tMat = createMilitaryTerrainMaterial(THREE, sunDir, detailTex, mottleTex, fogUniforms, fogHex);
        if (staticMap.military_sculpted_mountains) staticMap.military_sculpted_mountains.material = tMat;
        if (staticMap.military_far_alpine_peaks) staticMap.military_far_alpine_peaks.material = tMat;
        return tMat.uniforms;
      })()
    : null;

  let mistUniforms = null;
  if (staticMap.military_valley_mist) {
    const mistMat = new THREE.ShaderMaterial({
      uniforms: { uSunDir: { value: sunDir.clone() }, uTime: { value: 0.0 }, uOpacity: { value: 0.26 } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
      vertexShader: "varying vec2 vUv; varying vec3 vWorldPos; void main() { vUv = uv; vec4 wp = modelMatrix * vec4(position, 1.0); vWorldPos = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }",
      fragmentShader: `
        uniform vec3 uSunDir; uniform float uTime; uniform float uOpacity;
        varying vec2 vUv; varying vec3 vWorldPos;
        void main() {
          vec2 c = (vUv - 0.5) * 2.0; float radial = 1.0 - dot(c, c);
          if (radial <= 0.0) discard;
          float soft = pow(radial, 1.85);
          float wave = 0.80 + 0.20 * sin(vUv.x * 7.5 + uTime * 0.16) * cos(vUv.y * 5.0 - uTime * 0.10);
          vec3 viewDir = normalize(vWorldPos - cameraPosition);
          float sunScatter = pow(max(0.0, dot(viewDir, uSunDir)), 3.0);
          vec3 col = mix(vec3(0.68, 0.77, 0.85), vec3(0.95, 0.90, 0.80), sunScatter * 0.52);
          gl_FragColor = vec4(col, soft * wave * uOpacity);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    mistMat.customProgramCacheKey = () => "mil_valley_mist";
    staticMap.military_valley_mist.material = mistMat;
    mistUniforms = mistMat.uniforms;
  }

  let rayUniforms = null;
  if (staticMap.military_god_ray_shafts) {
    const rayMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0.0 }, uOpacity: { value: 0.15 } },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
      vertexShader: "attribute vec3 color; varying vec2 vUv; varying float vInt; varying vec3 vRayNormal; varying vec3 vRayViewDir; void main() { vUv = uv; vInt = color.r; vec4 mvPos = modelViewMatrix * vec4(position, 1.0); vRayNormal = normalize(normalMatrix * normal); vRayViewDir = normalize(-mvPos.xyz); gl_Position = projectionMatrix * mvPos; }",
      fragmentShader: `
        uniform float uTime; uniform float uOpacity;
        varying vec2 vUv; varying float vInt; varying vec3 vRayNormal; varying vec3 vRayViewDir;
        void main() {
          float horiz = pow(max(0.0, sin(vUv.x * 3.14159265)), 2.35);
          float vert = smoothstep(0.0, 0.30, vUv.y) * (1.0 - smoothstep(0.54, 1.0, vUv.y));
          float stria = 0.68 + 0.32 * sin(vUv.x * 16.0 + uTime * 0.12) * cos(vUv.x * 8.0 - 0.5);
          float facing = pow(abs(dot(normalize(vRayNormal), normalize(vRayViewDir))), 1.35);
          gl_FragColor = vec4(mix(vec3(0.86, 0.90, 0.95), vec3(1.0, 0.94, 0.80), vUv.y), horiz * vert * stria * facing * vInt * uOpacity);
        }
      `,
    });
    rayMat.customProgramCacheKey = () => "mil_godray_plane";
    staticMap.military_god_ray_shafts.material = rayMat;
    rayUniforms = rayMat.uniforms;
  }

  const flareTex = texturesMap.military_sun_flare || null;
  const sunFlare = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: flareTex,
      transparent: true,
      opacity: 0.32,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false,
      fog: false,
    }),
  );
  sunFlare.name = "military_sun_flare";
  sunFlare.scale.set(95, 95, 1);
  sunFlare.position.set(sunDir.x * 300, sunDir.y * 300, sunDir.z * 300);
  sunFlare.renderOrder = -1;
  group.add(sunFlare);

  const dmCfg = meta.dustMotes || { count: 140, seed: 918273, bounds: [64.0, 7.5, 80.0], minY: 0.35 };
  const dmCount = dmCfg.count || 140;
  const dmRng = makeSeededRng(dmCfg.seed || 918273);
  const dmPos = new Float32Array(dmCount * 3);
  const dmBase = new Float32Array(dmCount * 3);
  const dmPhase = new Float32Array(dmCount);
  const [bw, bh, bd] = dmCfg.bounds || [64.0, 7.5, 80.0];
  const minY = dmCfg.minY ?? 0.35;
  for (let i = 0; i < dmCount; i++) {
    const x = (dmRng() - 0.5) * bw;
    const y = minY + dmRng() * bh;
    const z = (dmRng() - 0.5) * bd;
    dmBase[i * 3] = dmPos[i * 3] = x;
    dmBase[i * 3 + 1] = dmPos[i * 3 + 1] = y;
    dmBase[i * 3 + 2] = dmPos[i * 3 + 2] = z;
    dmPhase[i] = dmRng() * Math.PI * 2;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute("position", new THREE.BufferAttribute(dmPos, 3));
  const dustPoints = new THREE.Points(
    dustGeo,
    new THREE.PointsMaterial({
      map: flareTex,
      color: 0xffe9c2,
      size: 0.24,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    }),
  );
  dustPoints.name = "military_dust_motes";
  group.add(dustPoints);

  // Patch height fog + wind + world mask on Military meshes
  const uWorldMask = texturesMap.uWorldMask || null;
  const uWorldMaskTire = texturesMap.uWorldMaskTire || null;
  const skipFog = new Set([
    "military_sky_dome",
    "military_sculpted_mountains",
    "military_far_alpine_peaks",
    "military_valley_mist",
    "military_god_ray_shafts",
    "military_contact_shadows",
    "military_sun_flare",
    "military_dust_motes",
  ]);
  const foliageWindSet = new Set([
    "military_broadleaf_crowns",
    "military_broadleaf_far",
    "military_pine_crowns",
    "military_slope_conifers",
    "military_bushes",
  ]);
  const grassWindSet = new Set(["military_weeds", "military_grass"]);

  const patchedMats = new WeakSet();
  group.traverse((o) => {
    if (!(o.isMesh || o.isInstancedMesh) || skipFog.has(o.name)) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const mat of mats) {
      if (!mat || mat.isShaderMaterial || patchedMats.has(mat)) continue;
      patchedMats.add(mat);
      if (o.name === "military_ground" && uWorldMask) {
        applyMilitaryHeightFog(
          mat,
          fogUniforms,
          (shader) => {
            shader.uniforms.uWorldMask = { value: uWorldMask };
            shader.uniforms.uWorldMaskTire = { value: uWorldMaskTire || uWorldMask };
            shader.uniforms.uWindTime = windUniform;
            shader.uniforms.uWindScale = windScaleUniform;
            shader.fragmentShader = shader.fragmentShader
              .replace(
                "#include <common>",
                "#include <common>\nuniform sampler2D uWorldMask;\nuniform sampler2D uWorldMaskTire;\nuniform float uWindTime;\nuniform float uWindScale;",
              )
              .replace(
                "#include <map_fragment>",
                `#include <map_fragment>
                vec2 gXZ = vMilWorldPos.xz;
                vec2 wUv = clamp(gXZ / vec2(${halfExt[0].toFixed(1)}, ${halfExt[1].toFixed(1)}) * 0.5 + 0.5, 0.0, 1.0);
                vec4 wMask = texture2D(uWorldMask, wUv);
                float dirtPatch = wMask.r;
                float asphaltPatch = wMask.g;
                float pField = wMask.b;
                float tireW = texture2D(uWorldMaskTire, wUv).r;
                float microBreak = sin(gXZ.x * 1.7 + sin(gXZ.y * 1.3)) * cos(gXZ.y * 1.9 - cos(gXZ.x * 1.1));
                diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.28, 0.23, 0.17), dirtPatch * 0.46);
                diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.14, 0.145, 0.15), asphaltPatch * 0.42);
                diffuseColor.rgb *= (0.96 + 0.04 * microBreak);
                float tread = 0.74 + 0.26 * sin(gXZ.y * 16.0);
                diffuseColor.rgb *= (1.0 - tireW * tread * 0.22);
                float pVal = pField + microBreak * 0.020;
                float outdoorOk = step(0.02, pField);
                float milDamp = smoothstep(0.55, 0.66, pVal) * outdoorOk;
                float milWet = smoothstep(0.63, 0.72, pVal) * outdoorOk;
                diffuseColor.rgb *= mix(1.0, 0.72, milDamp);
                diffuseColor.rgb *= mix(1.0, 0.68, milWet);`,
              )
              .replace(
                "#include <roughnessmap_fragment>",
                "#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.58, milDamp);\nroughnessFactor = mix(roughnessFactor, 0.06, milWet);",
              )
              .replace(
                "vec3 mapN = texture2D( normalMap, vUv ).xyz * 2.0 - 1.0;\n\tmapN.xy *= normalScale;",
                `vec3 mapN = texture2D( normalMap, vUv ).xyz * 2.0 - 1.0;
                mapN.xy *= normalScale;
                float dryWeight = (1.0 - milDamp * 0.55) * (1.0 - milWet * 0.96);
                mapN.xy *= dryWeight;
                float ripX = sin(vMilWorldPos.x * 5.2 + uWindTime * 1.8) * cos(vMilWorldPos.z * 4.8 - uWindTime * 1.3);
                float ripY = cos(vMilWorldPos.x * 4.5 - uWindTime * 1.5) * sin(vMilWorldPos.z * 5.6 + uWindTime * 1.6);
                mapN.xy += vec2(ripX, ripY) * 0.010 * milWet * uWindScale;
                mapN = normalize(mapN);`,
              )
              .replace(
                "#include <lights_fragment_end>",
                "#include <lights_fragment_end>\nreflectedLight.indirectSpecular *= mix(1.0, 2.25, milWet);",
              );
          },
          "mil_hfog_ground",
        );
      } else if (o.userData?.windFlag || o.name === "military_watchtower_flag") {
        applyMilitaryHeightFog(
          mat,
          fogUniforms,
          (shader) => {
            shader.uniforms.uWindTime = windUniform;
            shader.uniforms.uWindScale = windScaleUniform;
            shader.vertexShader = shader.vertexShader
              .replace("#include <common>", "#include <common>\nuniform float uWindTime;\nuniform float uWindScale;")
              .replace(
                "#include <begin_vertex>",
                "#include <begin_vertex>\nfloat fPin = clamp((transformed.x + 0.65) / 1.3, 0.0, 1.0);\ntransformed.z += (sin(uWindTime * 4.5 + transformed.x * 5.2 + transformed.y * 3.0) * 0.09 + sin(uWindTime * 8.2 + transformed.x * 9.0) * 0.03) * fPin * uWindScale;",
              );
          },
          "mil_hfog_flag",
        );
      } else if (grassWindSet.has(o.name)) {
        applyMilitaryHeightFog(
          mat,
          fogUniforms,
          (shader) => {
            shader.uniforms.uWindTime = windUniform;
            shader.uniforms.uWindScale = windScaleUniform;
            shader.vertexShader = shader.vertexShader
              .replace("#include <common>", "#include <common>\nuniform float uWindTime;\nuniform float uWindScale;")
              .replace(
                "#include <begin_vertex>",
                `#include <begin_vertex>
                vec4 milGrassWp = vec4( transformed, 1.0 );
                #ifdef USE_INSTANCING
                  milGrassWp = instanceMatrix * milGrassWp;
                #endif
                milGrassWp = modelMatrix * milGrassWp;
                float gSway = max(0.0, transformed.y) * 0.14 * uWindScale;
                transformed.x += sin(uWindTime * 2.1 + milGrassWp.x * 0.65 + milGrassWp.z * 0.45) * gSway;
                transformed.z += cos(uWindTime * 1.7 + milGrassWp.z * 0.65) * gSway * 0.65;`,
              );
          },
          "mil_hfog_grass",
        );
      } else if (foliageWindSet.has(o.name)) {
        applyMilitaryHeightFog(
          mat,
          fogUniforms,
          (shader) => {
            shader.uniforms.uWindTime = windUniform;
            shader.uniforms.uWindScale = windScaleUniform;
            shader.vertexShader = shader.vertexShader
              .replace("#include <common>", "#include <common>\nuniform float uWindTime;\nuniform float uWindScale;")
              .replace(
                "#include <begin_vertex>",
                "#include <begin_vertex>\nfloat wAmp = max(0.0, transformed.y - 0.22) * 0.042 * uWindScale;\ntransformed.x += sin(uWindTime * 1.55 + transformed.y * 2.2 + transformed.z * 1.9) * wAmp;\ntransformed.z += cos(uWindTime * 1.18 + transformed.x * 2.1) * wAmp * 0.55;",
              );
            shader.fragmentShader = shader.fragmentShader
              .replace(
                "#include <normal_fragment_begin>",
                "#include <normal_fragment_begin>\nvec3 folWorldUp = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);\nnormal = normalize(mix(normalize(vNormal), folWorldUp, 0.36));",
              )
              .replace(
                "#include <lights_fragment_end>",
                "#include <lights_fragment_end>\nreflectedLight.directSpecular *= 0.03;\nreflectedLight.indirectSpecular *= 0.08;",
              );
          },
          "mil_hfog_foliage",
        );
      } else {
        applyMilitaryHeightFog(mat, fogUniforms, null, mat.alphaTest > 0 ? "mil_hfog_alpha" : "mil_hfog_std");
      }
    }
  });

  const blDists = meta.blDists || [];
  const blFarDists = meta.blFarDists || [];
  const pineDists = meta.pineDists || [];
  const slopeConiferDists = meta.slopeConiferDists || [];
  const blTrunkInst = instancedMap.military_broadleaf_trunks || null;
  const blCrownInst = instancedMap.military_broadleaf_crowns || null;
  const maxBlCount = blTrunkInst ? blTrunkInst.count : 0;
  const blFarLodInst = instancedMap.military_broadleaf_far || null;
  const maxBlFarCount = blFarLodInst ? blFarLodInst.count : 0;
  const pineTrunkInst = instancedMap.military_pine_trunks || null;
  const pineCrownInst = instancedMap.military_pine_crowns || null;
  const maxPineCount = pineTrunkInst ? pineTrunkInst.count : 0;
  const slopeConiferInst = instancedMap.military_slope_conifers || null;
  const maxSlopeCount = slopeConiferInst ? slopeConiferInst.count : 0;
  const weedsInst = instancedMap.military_weeds || null;
  const maxWeedsCount = weedsInst ? weedsInst.count : 0;
  const rubbleInst = instancedMap.military_rubble || null;
  const maxRubbleCount = rubbleInst ? rubbleInst.count : 0;

  const countWithinDist = (dists, maxDist, minKeep = 0) => {
    let n = 0;
    for (let i = 0; i < dists.length; i++) {
      if (dists[i] <= maxDist) n++;
      else break;
    }
    return Math.max(Math.min(minKeep, dists.length), n);
  };

  let lastCamX = 0;
  let lastCamZ = 0;
  let curFogDensity = meta.fogDensity ?? 0.0034;

  const shadowCtrl = createShadowPresetController(sun, {
    basePos: [sunPos.x, sunPos.y, sunPos.z],
    targetY: 0,
    parkY: 400,
    near: 4,
    far: 150,
    defaultExtent: 24,
    snapToTexel: true,
  });

  const applyQualityPreset = (preset = QUALITY_PRESETS.high, camPos = null) => {
    const p = resolveQualityPreset(preset, QUALITY_PRESETS.high);
    if (camPos) {
      lastCamX = camPos.x;
      lastCamZ = camPos.z;
    }
    shadowCtrl.applyPreset(p, { x: lastCamX, z: lastCamZ });

    fogUniforms.uMilPostGrade.value = p.postGradeEnabled ? 1.0 : 0.0;
    if (staticMap.military_god_ray_shafts) staticMap.military_god_ray_shafts.visible = Boolean(p.godRaysEnabled);
    sunFlare.visible = Boolean(p.sunFlareEnabled);
    if (sunFlare.visible) {
      sunFlare.position.set(lastCamX + sunDir.x * 300, (camPos?.y || 0) + sunDir.y * 300, lastCamZ + sunDir.z * 300);
    }
    skyUniforms.uCloudEnabled.value = p.cloudsEnabled ? 1.0 : 0.0;
    skyUniforms.uCloudDetail.value = p.cloudDetail ?? 1.0;
    if (staticMap.military_valley_mist) staticMap.military_valley_mist.visible = Boolean(p.valleyMistEnabled);
    if (terrainUniforms) terrainUniforms.uHazeScale.value = p.id === "low" ? 1.25 : p.id === "medium" ? 1.08 : 1.0;
    dustPoints.visible = Boolean(p.dustEnabled);
    windScaleUniform.value = p.windEnabled ? (p.id === "medium" ? 0.6 : 1.0) : 0.0;

    if (weedsInst) weedsInst.count = Math.max(1, Math.round(maxWeedsCount * (p.grassDensity ?? 1.0)));
    if (rubbleInst) rubbleInst.count = Math.max(1, Math.round(maxRubbleCount * (p.rubbleDensity ?? 1.0)));

    const maxTreeDist = p.treeDrawDistance ?? 215;
    if (blTrunkInst && blCrownInst) {
      const cnt = countWithinDist(blDists, maxTreeDist, 6);
      blTrunkInst.count = cnt;
      blCrownInst.count = cnt;
    }
    if (blFarLodInst) {
      const cnt = countWithinDist(blFarDists, maxTreeDist, 0);
      blFarLodInst.count = cnt;
      blFarLodInst.visible = cnt > 0;
    }
    if (pineTrunkInst && pineCrownInst) {
      const cnt = countWithinDist(pineDists, maxTreeDist, 6);
      pineTrunkInst.count = cnt;
      pineCrownInst.count = cnt;
    }
    if (slopeConiferInst) {
      const slopeDens = p.slopeForestDensity ?? 1.0;
      const maxByDist = countWithinDist(slopeConiferDists, maxTreeDist, 0);
      const cnt = slopeDens <= 0 ? 0 : Math.min(maxByDist, Math.round(slopeConiferDists.length * slopeDens));
      slopeConiferInst.count = cnt;
      slopeConiferInst.visible = cnt > 0;
    }
    if (instancedMap.military_dead_trees) instancedMap.military_dead_trees.visible = Boolean(p.showDeadTrees);
    if (instancedMap.military_bushes) instancedMap.military_bushes.visible = Boolean(p.showBushes);
    if (instancedMap.military_foothill_boulders) instancedMap.military_foothill_boulders.visible = p.id !== "low";
    if (instancedMap.military_outer_buffer_fence) instancedMap.military_outer_buffer_fence.visible = p.id !== "low";
    if (staticMap.military_far_alpine_peaks) staticMap.military_far_alpine_peaks.visible = p.id !== "low";

    curFogDensity = p.fogDensity ?? 0.0034;
    fogUniforms.uMilFogParams.value.set(p.fogNearStart ?? 14.0, p.fogNearEnd ?? 34.0, p.fogDistBase ?? 0.0022, p.fogHeightAmp ?? 0.0030);
    updateTexturesAnisotropyInPlace(renderer, managedTextures, Math.min(getHwMaxAniso(renderer), p.maxAnisotropy || 4));
  };

  const setWarmupPassActive = (active, preset = QUALITY_PRESETS.high, camPos = null) => {
    if (active) {
      if (staticMap.military_god_ray_shafts) staticMap.military_god_ray_shafts.visible = true;
      sunFlare.visible = true;
      skyUniforms.uCloudEnabled.value = 1.0;
      skyUniforms.uCloudDetail.value = 1.0;
      dustPoints.visible = true;
      if (staticMap.military_valley_mist) staticMap.military_valley_mist.visible = true;
      if (instancedMap.military_dead_trees) instancedMap.military_dead_trees.visible = true;
      if (instancedMap.military_bushes) instancedMap.military_bushes.visible = true;
      if (instancedMap.military_foothill_boulders) instancedMap.military_foothill_boulders.visible = true;
      if (instancedMap.military_outer_buffer_fence) instancedMap.military_outer_buffer_fence.visible = true;
      if (staticMap.military_far_alpine_peaks) staticMap.military_far_alpine_peaks.visible = true;
      if (weedsInst) weedsInst.count = maxWeedsCount;
      if (rubbleInst) rubbleInst.count = maxRubbleCount;
      if (blTrunkInst && blCrownInst) {
        blTrunkInst.count = maxBlCount;
        blCrownInst.count = maxBlCount;
      }
      if (pineTrunkInst && pineCrownInst) {
        pineTrunkInst.count = maxPineCount;
        pineCrownInst.count = maxPineCount;
      }
      if (blFarLodInst) {
        blFarLodInst.visible = true;
        blFarLodInst.count = Math.max(1, maxBlFarCount || blFarDists.length);
      }
      if (slopeConiferInst) {
        slopeConiferInst.visible = true;
        slopeConiferInst.count = Math.max(1, maxSlopeCount || slopeConiferDists.length);
      }
      if (!shadowCtrl.isActive()) {
        shadowCtrl.unparkForWarmup(55);
      }
      return;
    }
    applyQualityPreset(resolveQualityPreset(preset, QUALITY_PRESETS.high), camPos);
  };

  applyQualityPreset(initialPreset);

  const updateAtmosphere = (tSec, camPos, preset = QUALITY_PRESETS.high) => {
    const p = resolveQualityPreset(preset, QUALITY_PRESETS.high);
    if (p.windEnabled) windUniform.value = tSec;
    if (p.cloudsEnabled && p.windEnabled) skyUniforms.uTime.value = tSec;
    if (mistUniforms && p.valleyMistEnabled && p.windEnabled) mistUniforms.uTime.value = tSec;
    if (rayUniforms && p.godRaysEnabled) rayUniforms.uTime.value = tSec;
    if (p.dustEnabled || p.godRaysEnabled) {
      for (let i = 0; i < dmCount; i++) {
        const ph = dmPhase[i];
        dmPos[i * 3] = dmBase[i * 3] + Math.sin(tSec * 0.28 + ph) * 0.65;
        dmPos[i * 3 + 1] = dmBase[i * 3 + 1] + Math.sin(tSec * 0.42 + ph * 1.3) * 0.32;
        dmPos[i * 3 + 2] = dmBase[i * 3 + 2] + Math.cos(tSec * 0.24 + ph * 0.7) * 0.55;
      }
      dustGeo.attributes.position.needsUpdate = true;
    }
    if (camPos) {
      lastCamX = camPos.x;
      lastCamZ = camPos.z;
      if (sunFlare.visible) {
        sunFlare.position.set(camPos.x + sunDir.x * 300, (camPos.y || 0) + sunDir.y * 300, camPos.z + sunDir.z * 300);
      }
      if (p.shadowsEnabled) return shadowCtrl.centerOn(camPos.x, camPos.z);
    }
    return false;
  };

  return {
    get envMap() { return envHandle.getEnvMap(); },
    ensureEnvMap: envHandle.ensureEnvMap,
    fogColor: fogHex,
    get fogDensity() { return curFogDensity; },
    applyQualityPreset,
    setWarmupPassActive,
    updateAtmosphere,
    samplePuddle: sampleMilitaryPuddle,
    sampleDirt: sampleMilitaryDirt,
    shadowLightCount: meta.shadowLightCount ?? 1,
    isRainy: Boolean(meta.isRainy),
    getQualityStats: () => ({
      shadowActive: shadowCtrl.isActive(),
      dynamicShadowsActive: shadowCtrl.isActive(),
      sunCastShadow: sun.castShadow,
      sunPos: { x: sunPos.x, y: sunPos.y, z: sunPos.z },
      shadowMapSize: sun.shadow.mapSize.x,
      grassCount: weedsInst ? weedsInst.count : 0,
      maxGrassCount: maxWeedsCount,
      rubbleCount: rubbleInst ? rubbleInst.count : 0,
      broadleafCount: blTrunkInst ? blTrunkInst.count : 0,
      broadleafFarCount: blFarLodInst ? blFarLodInst.count : 0,
      pineCount: pineTrunkInst ? pineTrunkInst.count : 0,
      slopeConiferCount: slopeConiferInst ? slopeConiferInst.count : 0,
      farTreeLodCount:
        (blFarLodInst && blFarLodInst.visible ? blFarLodInst.count : 0) +
        (slopeConiferInst && slopeConiferInst.visible ? slopeConiferInst.count : 0),
      slopeForestCount: slopeConiferInst && slopeConiferInst.visible ? slopeConiferInst.count : 0,
      deadTreesVisible: instancedMap.military_dead_trees ? instancedMap.military_dead_trees.visible : false,
      bushesVisible: instancedMap.military_bushes ? instancedMap.military_bushes.visible : false,
      valleyMistVisible: staticMap.military_valley_mist ? staticMap.military_valley_mist.visible : false,
      cloudsVisible: skyUniforms.uCloudEnabled.value > 0.5,
      godRaysVisible: staticMap.military_god_ray_shafts ? staticMap.military_god_ray_shafts.visible : false,
      dustVisible: dustPoints.visible,
      sunFlareVisible: sunFlare.visible,
      postGradeValue: fogUniforms.uMilPostGrade.value,
      fogDensity: curFogDensity,
    }),
  };
}

// ---------- Biolab Runtime Hooks ----------

function buildBiolabEnvMap(THREE, renderer) {
  return safeBuildPMREMFromScene(
    THREE,
    renderer,
    (envScene, disposables) => {
      envScene.background = new THREE.Color(0x1b2e3b);
      const shellGeo = new THREE.BoxGeometry(24, 10, 28);
      const shellMat = new THREE.MeshBasicMaterial({ color: 0x284354, side: THREE.BackSide });
      envScene.add(new THREE.Mesh(shellGeo, shellMat));
      const stripGeo = new THREE.PlaneGeometry(3.8, 0.55);
      const stripMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.8, 4.4, 4.8) });
      for (const [sx, sz] of [[-5, -6], [5, -6], [-5, 6], [5, 6], [0, -10], [0, 10], [-10, 0], [10, 0]]) {
        const s = new THREE.Mesh(stripGeo, stripMat);
        s.position.set(sx, 4.9, sz);
        s.rotation.x = Math.PI * 0.5;
        envScene.add(s);
      }
      const wallStripGeo = new THREE.PlaneGeometry(8.0, 1.4);
      const wallStripMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.8, 2.5, 3.0), side: THREE.DoubleSide });
      for (const [wx, rotY] of [[-11.8, Math.PI * 0.5], [11.8, -Math.PI * 0.5]]) {
        const ws = new THREE.Mesh(wallStripGeo, wallStripMat);
        ws.position.set(wx, 2.4, 0);
        ws.rotation.y = rotY;
        envScene.add(ws);
      }
      const cyanMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.55, 3.2, 3.1) });
      const coreGeo = new THREE.CylinderGeometry(1.1, 1.1, 6.2, 12);
      envScene.add(new THREE.Mesh(coreGeo, cyanMat));
      disposables.push(shellGeo, shellMat, stripGeo, stripMat, wallStripGeo, wallStripMat, coreGeo, cyanMat);
    },
    0.03,
  );
}

function hydrateBiolabHooks({ THREE, renderer, group, meta, texturesMap, instancedMap, staticMap, managedTextures, initialPreset, deferEnvMap = false }) {
  const fogHex = meta.fogColor ?? 0x070d12;
  const fogDensity = meta.fogDensity ?? 0.0175;
  const halfExt = meta.groundHalfExtents || [28.0, 34.0];

  const envHandle = createEnvMapHandle({
    group,
    managedTextures,
    deferEnvMap,
    buildFn: () => buildBiolabEnvMap(THREE, renderer),
  });

  const uBioMask = texturesMap.uBioMask || null;
  if (staticMap.biolab_ground && uBioMask) {
    const floorMat = staticMap.biolab_ground.material;
    floorMat.customProgramCacheKey = () => "biolab_wet_ground_v2";
    floorMat.onBeforeCompile = (shader) => {
      shader.uniforms.uBioMask = { value: uBioMask };
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vBioWorldPos;")
        .replace("#include <project_vertex>", "#include <project_vertex>\nvBioWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vBioWorldPos;\nuniform sampler2D uBioMask;")
        .replace(
          "#include <map_fragment>",
          `#include <map_fragment>
          vec2 bUv = clamp(vBioWorldPos.xz / vec2(${halfExt[0].toFixed(1)}, ${halfExt[1].toFixed(1)}) * 0.5 + 0.5, 0.0, 1.0);
          vec4 bMask = texture2D(uBioMask, bUv);
          float bWet = bMask.r; float bGrime = bMask.g; float bScuff = bMask.b;
          diffuseColor.rgb *= mix(1.0, 0.78, bGrime * 0.45);
          diffuseColor.rgb *= (1.0 - bScuff * 0.14);
          diffuseColor.rgb *= mix(1.0, 0.88, bWet);`,
        )
        .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.26, bWet * 0.82);")
        .replace(
          "vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;\n\tmapN.xy *= normalScale;",
          "vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;\nmapN.xy *= normalScale * mix(1.0, 0.35, bWet);",
        )
        .replace(
          "vec3 mapN = texture2D( normalMap, vUv ).xyz * 2.0 - 1.0;\n\tmapN.xy *= normalScale;",
          "vec3 mapN = texture2D( normalMap, vUv ).xyz * 2.0 - 1.0;\nmapN.xy *= normalScale * mix(1.0, 0.35, bWet);",
        )
        .replace("#include <lights_fragment_end>", "#include <lights_fragment_end>\nreflectedLight.indirectSpecular *= mix(1.0, 1.38, bWet);");
    };
    floorMat.needsUpdate = true;
  }

  // Calibrate Biolab lights for Three.js >= r155 physical lighting units (PI diffuse & inverse-square falloff)
  const ambient = new THREE.AmbientLight(0xc2e3f5, 1.05);
  group.add(ambient);
  const hemiCfg = meta.lights?.hemi || {};
  const hemi = new THREE.HemisphereLight(hemiCfg.sky ?? 0x90cbe8, 0x4d6b7e, (hemiCfg.intensity ?? 0.85) * 2.65);
  group.add(hemi);
  const dirCfg = meta.lights?.dir || {};
  const dirPos = dirCfg.pos || [-6.0, 26.0, 6.0];
  const dirLight = createDirectionalSun(THREE, { ...dirCfg, intensity: (dirCfg.intensity ?? 0.96) * 3.15 }, 0xd8f0ff, 3.02, dirPos);
  group.add(dirLight, dirLight.target);

  const ptMap = {};
  for (const pt of meta.lights?.points || []) {
    const pLight = new THREE.PointLight(
      pt.color,
      (pt.intensity ?? 2.0) * 8.5,
      (pt.distance ?? 18) * 1.45,
      Math.max(1.0, (pt.decay ?? 1.6) * 0.82),
    );
    pLight.position.set(pt.pos[0], pt.pos[1], pt.pos[2]);
    group.add(pLight);
    ptMap[pt.id] = pLight;
  }

  const flickerControllers = [];
  for (let i = 0; i < 4; i++) {
    const lamp = staticMap[`biolab_flicker_lamp_${i}`];
    if (!lamp) continue;
    flickerControllers.push({
      tubeMat: lamp.material,
      haloMat: staticMap[`biolab_flicker_halo_${i}`]?.material || null,
      bounceMat: staticMap[`biolab_flicker_bounce_${i}`]?.material || null,
      phase: i * 1.9 + 0.3,
    });
  }
  const steamPlanes = [];
  group.traverse((o) => {
    if (o.name && o.name.startsWith("biolab_steam_")) {
      const phase = Number.isFinite(o.userData?.steamPhase) ? o.userData.steamPhase : steamPlanes.length * 0.85;
      const baseY = Number.isFinite(o.userData?.steamBaseY) ? o.userData.steamBaseY : o.position.y;
      steamPlanes.push({ mesh: o, baseY, phase });
    }
  });
  const beaconLensMat = instancedMap.biolab_red_beacons?.material || staticMap.biolab_red_beacon_lens?.material || null;
  const beaconSplashMats = [];
  for (const cand of [
    instancedMap.biolab_red_beacon_bloom?.material,
    instancedMap.biolab_red_beacon_floor_bounce?.material,
    staticMap.biolab_red_beacon_splash?.material,
  ]) {
    if (cand && !beaconSplashMats.includes(cand)) beaconSplashMats.push(cand);
  }
  const shaftInst = instancedMap.biolab_light_shafts || instancedMap.biolab_volumetric_shafts || null;

  const shadowCtrl = createShadowPresetController(dirLight, {
    basePos: dirPos,
    targetY: 0,
    parkY: 500,
    near: dirCfg.near ?? 4,
    far: dirCfg.far ?? 52,
    defaultExtent: dirCfg.ext ?? 23,
    getShadowMapSize: (p, active) => (active ? (p.id === "high" ? 1024 : 512) : 16),
    getExtent: (_p, active) => (active ? (dirCfg.ext ?? 23) : 0.05),
  });

  const applyQualityPreset = (preset = QUALITY_PRESETS.high) => {
    const p = resolveQualityPreset(preset, QUALITY_PRESETS.high);
    shadowCtrl.applyPreset(p);
    const isLow = p.id === "low";
    if (shaftInst) shaftInst.visible = !isLow;
    for (let i = 0; i < steamPlanes.length; i++) steamPlanes[i].mesh.visible = !isLow;
    const splashOp = isLow ? 0.24 : 0.42;
    for (let i = 0; i < beaconSplashMats.length; i++) beaconSplashMats[i].opacity = splashOp;
    updateTexturesAnisotropyInPlace(renderer, managedTextures, Math.min(getHwMaxAniso(renderer), p.maxAnisotropy || 4));
  };

  const setWarmupPassActive = (active, preset = QUALITY_PRESETS.high) => {
    if (active) {
      shadowCtrl.unparkForWarmup(dirCfg.ext ?? 23);
      if (shaftInst) shaftInst.visible = true;
    } else {
      applyQualityPreset(resolveQualityPreset(preset, QUALITY_PRESETS.high));
    }
  };

  applyQualityPreset(initialPreset);

  const updateAtmosphere = (tSec) => {
    const pulse = Math.sin(tSec * 2.1);
    if (ptMap.core_cyan) ptMap.core_cyan.intensity = 14.5 + pulse * 1.6;
    if (ptMap.core_amber) ptMap.core_amber.intensity = 12.2 - pulse * 1.1;
    for (let i = 0; i < flickerControllers.length; i++) {
      const fc = flickerControllers[i];
      const u = tSec * 1.9 + fc.phase;
      const wave = Math.sin(u * 3.7) * Math.sin(u * 11.3) * Math.sin(u * 23.1);
      const level = wave > 0.42 || (Math.sin(u * 0.65) > 0.86 && Math.sin(u * 19.0) > 0.1) ? 0.20 : 1.0;
      if (fc.tubeMat?.color) fc.tubeMat.color.setRGB(0.88 * level, 0.96 * level, 1.0 * level);
      if (fc.haloMat) fc.haloMat.opacity = 0.46 * level;
      if (fc.bounceMat) fc.bounceMat.opacity = 0.26 * level;
    }
    const redPulse = 0.5 + 0.5 * Math.sin(tSec * 3.1);
    const sharpPulse = 0.24 + 0.76 * (redPulse * redPulse);
    if (beaconLensMat?.color) beaconLensMat.color.setRGB(0.42 + 0.58 * sharpPulse, 0.07 + 0.12 * sharpPulse, 0.06 + 0.09 * sharpPulse);
    const pulseOp = 0.18 + 0.40 * sharpPulse;
    for (let i = 0; i < beaconSplashMats.length; i++) beaconSplashMats[i].opacity = pulseOp;
    for (let i = 0; i < steamPlanes.length; i++) {
      const sp = steamPlanes[i];
      if (!sp.mesh.visible) continue;
      const cyc = (tSec * 0.32 + sp.phase) % 1.0;
      sp.mesh.position.y = sp.baseY + cyc * 0.55;
      const sc = 0.85 + Math.sin(cyc * Math.PI) * 0.32;
      sp.mesh.scale.set(sc, 0.90 + cyc * 0.28, 1.0);
    }
    return false;
  };

  return {
    get envMap() { return envHandle.getEnvMap(); },
    ensureEnvMap: envHandle.ensureEnvMap,
    fogColor: fogHex,
    fogDensity,
    applyQualityPreset,
    setWarmupPassActive,
    updateAtmosphere,
    samplePuddle: sampleBiolabPuddle,
    sampleDirt: () => 0,
    shadowLightCount: meta.shadowLightCount ?? 1,
    isRainy: false,
  };
}

// ---------- Desert Runtime Hooks ----------

function buildDesertSkyDome(THREE, sunDir) {
  const skyGeo = new THREE.SphereGeometry(320, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { uSunDir: { value: sunDir.clone().normalize() } },
    vertexShader: "varying vec3 vDir; void main() { vec4 wp = modelMatrix * vec4(position, 1.0); vDir = normalize(position); gl_Position = projectionMatrix * viewMatrix * wp; }",
    fragmentShader: `
      uniform vec3 uSunDir; varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float elev = clamp(d.y, 0.0, 1.0);
        vec3 col = mix(vec3(0.92, 0.74, 0.54), vec3(0.56, 0.70, 0.82), pow(elev, 0.34));
        col = mix(col, vec3(0.18, 0.42, 0.74), pow(elev, 1.10));
        col += vec3(0.95, 0.72, 0.44) * (1.0 - smoothstep(0.0, 0.28, elev)) * 0.14;
        float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
        col += vec3(1.0, 0.82, 0.54) * pow(sunDot, 3.0) * 0.20;
        col += vec3(1.0, 0.86, 0.60) * pow(sunDot, 10.0) * 0.42;
        col += vec3(1.0, 0.95, 0.84) * smoothstep(0.9980, 0.9993, sunDot) * 1.5;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(skyGeo, skyMat);
  mesh.name = "desert_sky_dome";
  mesh.renderOrder = -10;
  return mesh;
}

function injectDesertWallWeathering(mat) {
  if (!mat || mat.isShaderMaterial || mat.userData?.desertWallPatched) return;
  mat.userData = mat.userData || {};
  mat.userData.desertWallPatched = true;
  mat.customProgramCacheKey = () => "desert_wall_weather_v1";
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWallWPos;\nvarying vec3 vWallWNrm;")
      .replace("#include <beginnormal_vertex>", "#include <beginnormal_vertex>\nvWallWNrm = normalize( mat3( modelMatrix ) * objectNormal );")
      .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvWallWPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWallWPos;\nvarying vec3 vWallWNrm;")
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        float wTier = vWallWPos.y < 3.95 ? 0.0 : (vWallWPos.y < 7.25 ? 4.2 : 7.6);
        float wAbove = max(0.0, vWallWPos.y - wTier);
        float wFoot = 1.0 - smoothstep(0.0, 1.35, wAbove);
        float wVert = 1.0 - abs(normalize(vWallWNrm).y);
        float wStreak = 0.5 + 0.5 * sin(vWallWPos.x * 1.9 + vWallWPos.z * 2.1 + sin(vWallWPos.x * 0.55 - vWallWPos.z * 0.48) * 2.6);
        float wAo = 1.0 - wFoot * wVert * (0.22 + 0.08 * wStreak);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.92, 0.76, 0.60), wFoot * wVert * 0.34) * wAo;
        float wMacro = 0.95 + 0.08 * sin(vWallWPos.x * 0.33 + vWallWPos.z * 0.37) * cos(vWallWPos.y * 0.48 + 0.7);
        diffuseColor.rgb *= wMacro;`,
      );
  };
  mat.needsUpdate = true;
}

function injectDesertTerrainTriplanar(THREE, mat, texturesMap, maskBoundsArr) {
  if (!mat || mat.isShaderMaterial || mat.userData?.desertTerrainPatched) return;
  const rockAlbedo = texturesMap.desert_rock || null;
  const dirtAlbedo = texturesMap.desert_dirt || null;
  const gravelAlbedo = texturesMap.desert_gravel || null;
  const desertMask = texturesMap.desertMask || null;
  const desertMaskStrata = texturesMap.desertMaskStrata || desertMask;
  if (!rockAlbedo || !dirtAlbedo || !gravelAlbedo || !desertMask) return;

  mat.userData = mat.userData || {};
  mat.userData.desertTerrainPatched = true;
  const mb = maskBoundsArr || [-100, -100, 200, 200];
  const maskBounds = new THREE.Vector4(mb[0], mb[1], mb[2], mb[3]);
  mat.customProgramCacheKey = () => "desert_terrain_triplanar_v2";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRockMap = { value: rockAlbedo };
    shader.uniforms.uDirtMap = { value: dirtAlbedo };
    shader.uniforms.uGravelMap = { value: gravelAlbedo };
    shader.uniforms.uDesertMask = { value: desertMask };
    shader.uniforms.uDesertMaskStrata = { value: desertMaskStrata };
    shader.uniforms.uMaskBounds = { value: maskBounds };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vDesertWPos;\nvarying vec3 vDesertWNrm;")
      .replace("#include <beginnormal_vertex>", "#include <beginnormal_vertex>\nvDesertWNrm = normalize( mat3( modelMatrix ) * objectNormal );")
      .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvDesertWPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform sampler2D uRockMap; uniform sampler2D uDirtMap; uniform sampler2D uGravelMap;
        uniform sampler2D uDesertMask; uniform sampler2D uDesertMaskStrata; uniform vec4 uMaskBounds;
        varying vec3 vDesertWPos; varying vec3 vDesertWNrm;
        vec3 sampleTriplanarRock(sampler2D tex, vec3 wp, vec3 tw, float sc, vec2 off) {
          vec3 rx = texture2D(tex, wp.zy * sc + off).rgb;
          vec3 ry = texture2D(tex, wp.xz * sc + off).rgb;
          vec3 rz = texture2D(tex, wp.xy * sc + off).rgb;
          return rx * tw.x + ry * tw.y + rz * tw.z;
        }`,
      )
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        vec2 dMaskUv = clamp((vDesertWPos.xz - uMaskBounds.xy) / uMaskBounds.zw, 0.0, 1.0);
        vec4 dMask = texture2D(uDesertMask, dMaskUv);
        float dStrataWarp = texture2D(uDesertMaskStrata, dMaskUv).r;
        vec3 dWN = normalize(vDesertWNrm);
        float dUp = clamp(dWN.y, 0.0, 1.0);
        float dPitWall = (1.0 - smoothstep(3.65, 4.08, vDesertWPos.y)) * (1.0 - smoothstep(0.68, 0.92, dUp));
        float dSlopeRock = 1.0 - smoothstep(0.54, 0.86, dUp);
        float dHighMesa = smoothstep(5.4, 9.8, vDesertWPos.y) * 0.90;
        float dRockW = clamp(max(max(dSlopeRock, dPitWall), dHighMesa) + dMask.g * 0.18, 0.0, 1.0);
        vec3 dGroundCol = diffuseColor.rgb;
        vec3 dDirtCol = diffuseColor.rgb;
        if (dRockW < 0.99 || dUp > 0.78) {
          vec2 gUvRot = vec2(vDesertWPos.x * 0.8 + vDesertWPos.z * 0.6, -vDesertWPos.x * 0.6 + vDesertWPos.z * 0.8);
          vec3 dDirtMacro = texture2D(uDirtMap, vDesertWPos.xz * 0.28).rgb;
          vec3 dDirtMicro = texture2D(uDirtMap, gUvRot * 0.86 + vec2(0.41, 0.17)).rgb;
          dDirtCol = mix(dDirtMacro, dDirtMicro, 0.44);
          dGroundCol = mix(dGroundCol, dGroundCol * (0.86 + 0.30 * dDirtMicro), 0.55);
          if (dRockW < 0.99) {
            vec3 dGravelMacro = texture2D(uGravelMap, vDesertWPos.xz * 0.36).rgb;
            vec3 dGravelMicro = texture2D(uGravelMap, gUvRot * 1.02 + vec2(0.23, 0.67)).rgb;
            vec3 dGravelCol = mix(dGravelMacro, dGravelMicro, 0.42);
            dGroundCol = mix(dGroundCol, dDirtCol, clamp(dMask.r * 0.92, 0.0, 1.0));
            dGroundCol = mix(dGroundCol, dGravelCol, clamp(dMask.g * 0.88, 0.0, 1.0));
            dGroundCol *= mix(vec3(0.95, 0.89, 0.82), vec3(1.06, 1.02, 0.96), dMask.b) * (0.84 + 0.30 * dMask.b);
          }
        }
        vec3 dRockCol = dGroundCol;
        if (dRockW > 0.01) {
          vec3 dAbsN = abs(dWN);
          vec3 dTriW = pow(dAbsN, vec3(4.5));
          dTriW /= max(dTriW.x + dTriW.y + dTriW.z, 1e-4);
          vec3 dRockMacro = sampleTriplanarRock(uRockMap, vDesertWPos, dTriW, 0.082, vec2(0.0, 0.0));
          vec2 dFineUv = dAbsN.y > max(dAbsN.x, dAbsN.z) ? vDesertWPos.xz : (dAbsN.x > dAbsN.z ? vDesertWPos.zy : vDesertWPos.xy);
          vec3 dRockFine = texture2D(uRockMap, dFineUv * 0.213 + vec2(0.37, 0.73)).rgb;
          dRockCol = mix(dRockMacro, dRockFine, 0.42);
          float dStrataPhase = vDesertWPos.y * 1.18 + dStrataWarp * 4.4 + sin(vDesertWPos.x * 0.045 - vDesertWPos.z * 0.042) * 0.85;
          float dBandA = 0.5 + 0.5 * sin(dStrataPhase);
          float dBandB = 0.5 + 0.5 * sin(dStrataPhase * 2.75 + 1.3);
          float dFissure = smoothstep(0.92, 0.995, abs(sin(dStrataPhase * 1.95)));
          vec3 dGeoTint = mix(vec3(0.88, 0.70, 0.58), vec3(1.10, 0.96, 0.84), dBandA) * mix(vec3(0.94, 0.88, 0.82), vec3(1.05, 0.99, 0.92), dBandB);
          dRockCol = mix(dRockCol * dGeoTint * (1.0 - dFissure * 0.16), dDirtCol * 1.04, smoothstep(0.80, 0.96, dUp) * smoothstep(5.5, 14.0, vDesertWPos.y) * 0.36);
        }
        diffuseColor.rgb = mix(dGroundCol, dRockCol, dRockW);`,
      );
  };
  mat.needsUpdate = true;
}

function hydrateDesertHooks({ THREE, renderer, group, meta, texturesMap, instancedMap, staticMap, managedTextures, initialPreset, deferEnvMap = false }) {
  const fogHex = meta.fogColor ?? 0xd9a878;
  const sunCfg = meta.sunPos || { x: 56, y: 82, z: -48 };
  const sunDir = new THREE.Vector3(sunCfg.x, sunCfg.y, sunCfg.z).normalize();

  const skyDome = buildDesertSkyDome(THREE, sunDir);
  group.add(skyDome);

  const envHandle = createEnvMapHandle({
    group,
    managedTextures,
    deferEnvMap,
    buildFn: () =>
      safeBuildPMREMFromScene(
        THREE,
        renderer,
        (envScene, disposables) => {
          const sky = buildDesertSkyDome(THREE, sunDir);
          const bounceGeo = new THREE.SphereGeometry(200, 16, 12, 0, Math.PI * 2, Math.PI * 0.5, Math.PI * 0.5);
          const bounceMat = new THREE.MeshBasicMaterial({ color: 0xb87e4c, side: THREE.BackSide });
          const specSpotGeo = new THREE.SphereGeometry(22, 12, 8);
          const specSpotMat = new THREE.MeshBasicMaterial({ color: 0xfff0d0 });
          const specSpot = new THREE.Mesh(specSpotGeo, specSpotMat);
          specSpot.position.copy(sunDir).multiplyScalar(140);
          envScene.add(sky, new THREE.Mesh(bounceGeo, bounceMat), specSpot);
          disposables.push(sky.geometry, sky.material, bounceGeo, bounceMat, specSpotGeo, specSpotMat);
        },
        0.026,
      ),
  });

  group.traverse((o) => {
    if (!(o.isMesh || o.isInstancedMesh)) return;
    const isTerrain = o.userData?.isDesertTerrain || o.name === "desert_canyon_terrain" || o.name === "desert_outer_mesa_skirt";
    const isWall = o.userData?.wallWeathering || o.name === "desert_adobe_village" || o.name === "desert_concrete_bunker";
    if (isTerrain) injectDesertTerrainTriplanar(THREE, o.material, texturesMap, meta.maskBounds);
    else if (isWall) injectDesertWallWeathering(o.material);
  });

  const desertAmbient = new THREE.AmbientLight(0xffe7c8, 0.85);
  group.add(desertAmbient);
  const hemiCfg = meta.lights?.hemi || {};
  const hemi = new THREE.HemisphereLight(
    hemiCfg.sky ?? 0x9bc8f0,
    hemiCfg.ground ?? 0xc98852,
    (hemiCfg.intensity ?? 0.78) * 2.15,
  );
  group.add(hemi);
  const dirCfg = meta.lights?.dir || {};
  const sunOffset = dirCfg.pos || [sunCfg.x, sunCfg.y, sunCfg.z];
  const sunLight = createDirectionalSun(
    THREE,
    { ...dirCfg, intensity: (dirCfg.intensity ?? 1.05) * 3.1 },
    0xffe8be,
    3.25,
    sunOffset,
  );
  group.add(sunLight, sunLight.target);

  // Airborne pit dust motes & puffs from fpsMapMeta.pitDust
  const spriteTex = texturesMap.desert_dust_sprite || null;
  const dustCfg = meta.pitDust?.motes || { count: 240, medCount: 170, color: 0xe6b478, size: 0.19, opacity: 0.28, seed: 921 };
  const puffCfg = meta.pitDust?.puffs || { count: 12, color: 0xdfb27c, size: 9.2, opacity: 0.085, seed: 951 };
  const maxDust = dustCfg.count || 240;
  const dRng = makeSeededRng(dustCfg.seed || 921);
  const dPos = new Float32Array(maxDust * 3);
  const dBase = new Float32Array(maxDust * 3);
  const dPhase = new Float32Array(maxDust);
  for (let i = 0; i < maxDust; i++) {
    dBase[i * 3] = dPos[i * 3] = (dRng() - 0.5) * 44;
    dBase[i * 3 + 1] = dPos[i * 3 + 1] = 1.4 + dRng() * 7.8;
    dBase[i * 3 + 2] = dPos[i * 3 + 2] = (dRng() - 0.5) * 44;
    dPhase[i] = dRng() * Math.PI * 2;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute("position", new THREE.BufferAttribute(dPos, 3));
  const dustPoints = new THREE.Points(
    dustGeo,
    new THREE.PointsMaterial({ map: spriteTex, color: dustCfg.color ?? 0xe6b478, size: dustCfg.size ?? 0.19, transparent: true, opacity: dustCfg.opacity ?? 0.28, depthWrite: false }),
  );
  dustPoints.name = "desert_pit_dust_points";
  dustPoints.frustumCulled = false;
  group.add(dustPoints);

  const puffCount = puffCfg.count || 12;
  const pRng = makeSeededRng(puffCfg.seed || 951);
  const pPos = new Float32Array(puffCount * 3);
  const pBase = new Float32Array(puffCount * 3);
  const pPhase = new Float32Array(puffCount);
  for (let i = 0; i < puffCount; i++) {
    pBase[i * 3] = pPos[i * 3] = (pRng() - 0.5) * 32;
    pBase[i * 3 + 1] = pPos[i * 3 + 1] = 2.0 + pRng() * 2.5;
    pBase[i * 3 + 2] = pPos[i * 3 + 2] = (pRng() - 0.5) * 32;
    pPhase[i] = pRng() * Math.PI * 2;
  }
  const puffGeo = new THREE.BufferGeometry();
  puffGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
  const puffPoints = new THREE.Points(
    puffGeo,
    new THREE.PointsMaterial({ map: spriteTex, color: puffCfg.color ?? 0xdfb27c, size: puffCfg.size ?? 9.2, transparent: true, opacity: puffCfg.opacity ?? 0.085, depthWrite: false }),
  );
  puffPoints.name = "desert_pit_haze_puffs";
  puffPoints.frustumCulled = false;
  group.add(puffPoints);

  const scrubInst = instancedMap.desert_scrub_tufts || null;
  const fogByQ = meta.fogDensityByQuality || { low: 0.0064, medium: 0.0056, high: 0.0048 };
  let curFogDensity = fogByQ[initialPreset.id] ?? meta.fogDensity ?? 0.0080;
  let lastDustT = -1;

  const shadowCtrl = createShadowPresetController(sunLight, {
    basePos: sunOffset,
    targetY: 3.0,
    parkY: -400,
    near: dirCfg.near ?? 8.0,
    far: dirCfg.far ?? 210.0,
    lowParkedExtent: 1.0,
    getShadowMapSize: (p, active) => (active ? (p.shadowMapSize || 1024) : 16),
    getExtent: (p, active) => (active ? (p.shadowExtent || 22) + 26 : 1.0),
    clampCenter: { minX: -26, maxX: 26, minZ: -24, maxZ: 24 },
  });

  const updateShadowCenter = (focusPos) => {
    if (!shadowCtrl.isActive()) {
      shadowCtrl.centerOn(0, 0);
      return false;
    }
    if (!focusPos) return false;
    return shadowCtrl.centerOn(focusPos.x, focusPos.z, true);
  };

  const applyQualityPreset = (preset = QUALITY_PRESETS.medium, focusPos = null) => {
    const p = resolveQualityPreset(preset, QUALITY_PRESETS.medium);
    shadowCtrl.applyPreset(p, focusPos || { x: 0, y: 3.0, z: 0 });
    curFogDensity = fogByQ[p.id] ?? meta.fogDensity ?? 0.0080;
    const isLow = p.id === "low";
    const showDust = p.dustEnabled !== false && !isLow;
    dustPoints.visible = showDust;
    puffPoints.visible = showDust;
    if (scrubInst) scrubInst.visible = !isLow;
    if (typeof dustGeo.setDrawRange === "function") {
      dustGeo.setDrawRange(0, p.id === "medium" ? (dustCfg.medCount || 170) : maxDust);
    }
    updateTexturesAnisotropyInPlace(renderer, managedTextures, Math.min(getHwMaxAniso(renderer), p.maxAnisotropy || 8));
  };

  applyQualityPreset(initialPreset, { x: 0, y: 3.0, z: 0 });

  return {
    get envMap() { return envHandle.getEnvMap(); },
    ensureEnvMap: envHandle.ensureEnvMap,
    fogColor: fogHex,
    get fogDensity() { return curFogDensity; },
    applyQualityPreset,
    updateShadowCenter,
    updateAtmosphere(t, camPos, preset) {
      let movedShadow = false;
      if (camPos) {
        skyDome.position.set(camPos.x, 0, camPos.z);
        const last = shadowCtrl.getLastCenter();
        if (shadowCtrl.isActive() && Math.hypot(camPos.x - (last.x || 0), camPos.z - (last.z || 0)) > 14.0) {
          movedShadow = updateShadowCenter(camPos);
        }
      }
      const p = resolveQualityPreset(preset, initialPreset);
      const isLow = p && p.id === "low";
      dustPoints.visible = p?.dustEnabled !== false && !isLow;
      puffPoints.visible = dustPoints.visible;
      if (dustPoints.visible && (lastDustT < 0 || Math.abs(t - lastDustT) >= 0.032)) {
        lastDustT = t;
        for (let i = 0; i < maxDust; i++) {
          const ph = dPhase[i];
          dPos[i * 3] = dBase[i * 3] + (((t * 0.72 + ph * 3.1) % 14.0) - 7.0);
          dPos[i * 3 + 1] = dBase[i * 3 + 1] + Math.sin(t * 0.62 + ph * 1.7) * 0.48;
          dPos[i * 3 + 2] = dBase[i * 3 + 2] + Math.sin(t * 0.45 + ph) * 1.15;
        }
        dustGeo.attributes.position.needsUpdate = true;
        for (let i = 0; i < puffCount; i++) {
          const ph = pPhase[i];
          pPos[i * 3] = pBase[i * 3] + Math.sin(t * 0.18 + ph) * 2.4;
          pPos[i * 3 + 1] = pBase[i * 3 + 1] + Math.sin(t * 0.25 + ph * 1.3) * 0.55;
          pPos[i * 3 + 2] = pBase[i * 3 + 2] + Math.cos(t * 0.16 + ph) * 1.8;
        }
        puffGeo.attributes.position.needsUpdate = true;
      }
      return movedShadow;
    },
    setWarmupPassActive(active, preset, focusPos) {
      if (active) {
        shadowCtrl.unparkForWarmup(52, focusPos || { x: 0, y: 3.0, z: 0 });
        if (typeof dustGeo.setDrawRange === "function") dustGeo.setDrawRange(0, maxDust);
        dustPoints.visible = true;
        puffPoints.visible = true;
        if (scrubInst) scrubInst.visible = true;
      } else {
        applyQualityPreset(resolveQualityPreset(preset, initialPreset), focusPos || { x: 0, y: 3.0, z: 0 });
      }
    },
    sampleSurface: sampleDesertSurface,
    shadowLightCount: meta.shadowLightCount ?? 1,
    isRainy: false,
  };
}

// ---------- Harbor Runtime Hooks ----------

function buildHarborEnvMap(THREE, renderer) {
  return safeBuildPMREMFromScene(
    THREE,
    renderer,
    (es, disposables) => {
      es.background = new THREE.Color(0x04070d);
      const geo = new THREE.PlaneGeometry(1, 1);
      disposables.push(geo);
      const panel = (sx, sy, r, g, b, x, y, z) => {
        const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b), side: THREE.DoubleSide });
        const m = new THREE.Mesh(geo, mat);
        m.scale.set(sx, sy, 1);
        m.position.set(x, y, z);
        m.lookAt(0, 1.5, 0);
        es.add(m);
        disposables.push(mat);
      };
      for (const [x, y, z] of [[-12, 8, -14], [12, 8, -14], [-12, 8, 14], [12, 8, 14]]) {
        panel(8.8, 4.9, 1.7, 2.0, 2.0, x, y, z);
      }
      panel(1.9, 2.5, 3.6, 2.2, 2.2, 0, 14, -11);
    },
    0.025,
  );
}

function hydrateHarborHooks({ THREE, renderer, group, meta, texturesMap, staticMap, managedTextures, initialPreset, deferEnvMap = false }) {
  const fogHex = meta.fogColor ?? 0x050a11;
  const fogDensity = meta.fogDensity ?? 0.025;

  const envHandle = createEnvMapHandle({
    group,
    managedTextures,
    deferEnvMap,
    buildFn: () => buildHarborEnvMap(THREE, renderer),
  });

  const asphaltDetail = texturesMap.harbor_asphalt_detail || null;
  if (staticMap.harbor_ground && asphaltDetail) {
    const gMat = staticMap.harbor_ground.material;
    gMat.customProgramCacheKey = () => "harbor_asphalt_detail_v1";
    gMat.onBeforeCompile = (shader) => {
      shader.uniforms.detailNormalMap = { value: asphaltDetail };
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vHarborUv;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvHarborUv = uv;");
      const normalTarget = shader.fragmentShader.includes("vNormalMapUv")
        ? "vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;\n\tmapN.xy *= normalScale;"
        : "vec3 mapN = texture2D( normalMap, vUv ).xyz * 2.0 - 1.0;\n\tmapN.xy *= normalScale;";
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <normalmap_pars_fragment>", "#include <normalmap_pars_fragment>\nvarying vec2 vHarborUv;\nuniform sampler2D detailNormalMap;")
        .replace("#include <map_fragment>", "#include <map_fragment>\n\tfloat gritA = texture2D( detailNormalMap, vHarborUv * 22.0 ).z;\n\tfloat gritB = texture2D( detailNormalMap, vHarborUv * 57.0 ).z;\n\tdiffuseColor.rgb *= (0.62 + 0.68 * mix(gritA, gritB, 0.48));")
        .replace(normalTarget, `${normalTarget}\n\tvec3 detN1 = texture2D( detailNormalMap, vHarborUv * 22.0 ).xyz * 2.0 - 1.0;\n\tvec3 detN2 = texture2D( detailNormalMap, vHarborUv * 57.0 ).xyz * 2.0 - 1.0;\n\tfloat puddleCalm = clamp((0.32 - roughnessFactor) * 4.5, 0.0, 1.0);\n\tmapN.xy += (detN1.xy * 1.75 + detN2.xy * 1.35) * (1.0 - puddleCalm);\n\tmapN = normalize(mapN);`)
        .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\n\tvec3 detR = texture2D( detailNormalMap, vHarborUv * 22.0 ).xyz * 2.0 - 1.0;\n\tfloat rCalm = clamp((0.32 - roughnessFactor) * 4.5, 0.0, 1.0);\n\troughnessFactor = clamp(roughnessFactor - abs(detR.x + detR.y) * 0.24 * (1.0 - rCalm), 0.035, 0.94);");
    };
    gMat.needsUpdate = true;
  }

  const ambient = new THREE.AmbientLight(0x3a5878, 0.34);
  group.add(ambient);
  const hemiCfg = meta.lights?.hemi || {};
  const baseHemiIntensity = (hemiCfg.intensity ?? 0.28) * 2.1;
  const hemi = new THREE.HemisphereLight(hemiCfg.sky ?? 0x3b6394, 0x101824, baseHemiIntensity);
  group.add(hemi);
  const moonCfg = meta.lights?.moon || {};
  const moonPos = moonCfg.pos || [-30, 50, 20];
  const baseMoonIntensity = (moonCfg.intensity ?? 0.38) * 2.4;
  const moon = createDirectionalSun(THREE, { ...moonCfg, intensity: baseMoonIntensity, bias: -0.0004, normalBias: 0.02 }, 0x6f98cc, baseMoonIntensity, moonPos);
  group.add(moon, moon.target);
  const warmCfg = meta.lights?.warmFill || {};
  const warmPos = warmCfg.pos || [12, 8, -6];
  const warmFill = new THREE.DirectionalLight(warmCfg.color ?? 0xffb45c, (warmCfg.intensity ?? 0.20) * 2.2);
  warmFill.position.set(warmPos[0], warmPos[1], warmPos[2]);
  group.add(warmFill);

  for (const l of meta.harborLampLights || []) {
    const pt = new THREE.PointLight(l.color, (l.intensity ?? 1.55) * 5.2, (l.distance ?? 30) * 1.2, Math.max(1.0, (l.decay ?? 1.75) * 0.85));
    pt.position.set(l.x, l.y, l.z);
    group.add(pt);
  }
  const haloTex = texturesMap.harbor_lamp_halo || null;
  for (const h of meta.harborLampHalos || []) {
    const sp = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: haloTex, transparent: true, opacity: h.opacity ?? 0.9, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    sp.position.set(h.x, h.y, h.z);
    sp.scale.set(h.scale ?? 7.8, h.scale ?? 7.8, 1);
    group.add(sp);
  }
  const mistTex = texturesMap.harbor_mist || null;
  for (const m of meta.harborMistSpots || []) {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: mistTex, transparent: true, opacity: m.opacity ?? 0.16, depthWrite: false }));
    sp.position.set(m.x, m.y, m.z);
    sp.scale.set(m.scaleX ?? 16, m.scaleY ?? 6, 1);
    group.add(sp);
  }

  // Rain ripples (InstancedMesh) & rain streaks (LineSegments)
  const sr = makeSeededRng(1337);
  const POOL = 112;
  const ripGeo = typeof THREE.RingGeometry === "function" ? new THREE.RingGeometry(0.86, 1.0, 24) : new THREE.BufferGeometry();
  if (typeof ripGeo.rotateX === "function") ripGeo.rotateX(-Math.PI / 2);
  const ripMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 1.0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const ripInst = new THREE.InstancedMesh(ripGeo, ripMat, POOL);
  ripInst.name = "harbor_rain_ripples";
  ripInst.position.set(0, 0.014, 0);
  ripInst.frustumCulled = false;
  group.add(ripInst);

  const rDummy = new THREE.Object3D();
  const fadeColor = new THREE.Color();
  const ripState = [];
  for (let i = 0; i < POOL; i++) {
    const active = i < 76;
    const inCenter = i < 48;
    const rx = inCenter ? (-8 + sr() * 14) : (sr() - 0.5) * 24;
    const rz = inCenter ? (-6 + sr() * 12) : (sr() - 0.5) * 24;
    const maxRadius = 0.24 + sr() * 0.11;
    const life = active ? sr() * 0.34 : 0;
    const maxLife = 0.46 + sr() * 0.12;
    const t0 = life / maxLife;
    const sc0 = active ? (0.11 + (maxRadius - 0.11) * t0) : 0.001;
    ripState.push({ active, x: rx, z: rz, life, maxLife, size: maxRadius });
    rDummy.position.set(rx, active ? 0 : -50, rz);
    rDummy.scale.set(sc0, 1, sc0);
    rDummy.updateMatrix();
    ripInst.setMatrixAt(i, rDummy.matrix);
    const f0 = active ? Math.min(1, t0 / 0.14) * Math.pow(1 - t0, 1.45) * 0.29 : 0;
    ripInst.setColorAt(i, fadeColor.set(0xffffff));
    if (ripInst.instanceColor) {
      ripInst.instanceColor.array[i * 3] = 0.70 * f0;
      ripInst.instanceColor.array[i * 3 + 1] = 0.84 * f0;
      ripInst.instanceColor.array[i * 3 + 2] = 0.98 * f0;
    }
  }
  ripInst.instanceMatrix.needsUpdate = true;
  if (ripInst.instanceColor) ripInst.instanceColor.needsUpdate = true;

  let nextRipple = 0;
  const ND2 = 3000;
  const rd = new Float32Array(ND2 * 4);
  const rp2 = new Float32Array(ND2 * 6);
  const rc2 = new Float32Array(ND2 * 6);
  for (let i = 0; i < ND2; i++) {
    const v = 0.6 + sr() * 0.8;
    rd.set([(sr() - 0.5) * 48, sr() * 26, (sr() - 0.5) * 48, v], i * 4);
    const b = v * 0.27;
    rc2.set([0, 0, 0, b * 0.55, b * 0.68, b * 0.82], i * 6);
  }
  const rg2 = new THREE.BufferGeometry();
  rg2.setAttribute("position", new THREE.BufferAttribute(rp2, 3));
  rg2.setAttribute("color", new THREE.BufferAttribute(rc2, 3));
  let rain2 = null;
  if (typeof THREE.LineSegments === "function" && typeof THREE.LineBasicMaterial === "function") {
    rain2 = new THREE.LineSegments(rg2, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    rain2.frustumCulled = false;
    group.add(rain2);
  }

  const updateRain = (dt, tSec, px, pz) => {
    const wind = Math.sin(tSec * 0.23) * 0.6 + Math.sin(tSec * 0.71) * 0.25;
    for (let i = 0; i < ND2; i++) {
      const k = i * 4;
      const v = rd[k + 3];
      const sp = 24 + 16 * v;
      let x = rd[k] + wind * 3 * dt;
      let y = rd[k + 1] - sp * dt;
      let z = rd[k + 2];
      if (x - px > 24) x -= 48; else if (x - px < -24) x += 48;
      if (z - pz > 24) z -= 48; else if (z - pz < -24) z += 48;
      if (y < 0) {
        y += 26;
        if (i % 3 !== 0 && Math.abs(x - px) < 11 && Math.abs(z - pz) < 11) {
          const s = ripState[nextRipple++ % POOL];
          s.active = true; s.x = x; s.z = z; s.life = 0;
          s.maxLife = 0.46 + sr() * 0.12; s.size = 0.24 + sr() * 0.11;
        }
      }
      rd[k] = x; rd[k + 1] = y; rd[k + 2] = z;
      rp2.set([x - wind * 0.07, y + sp * 0.022, z, x, y, z], i * 6);
    }
    rg2.attributes.position.needsUpdate = true;
    for (let i = 0; i < POOL; i++) {
      const s = ripState[i];
      if (!s.active) continue;
      s.life += dt;
      const t = s.life / s.maxLife;
      if (t >= 1) {
        s.active = false;
        rDummy.position.set(0, -50, 0); rDummy.scale.set(0.001, 0.001, 0.001); rDummy.updateMatrix();
        ripInst.setMatrixAt(i, rDummy.matrix);
        continue;
      }
      const sc = 0.11 + (s.size - 0.11) * t;
      rDummy.position.set(s.x, 0, s.z); rDummy.scale.set(sc, 1, sc); rDummy.updateMatrix();
      ripInst.setMatrixAt(i, rDummy.matrix);
      const fade = Math.min(1, t / 0.14) * Math.pow(1 - t, 1.45) * 0.29;
      if (ripInst.instanceColor) {
        ripInst.instanceColor.array[i * 3] = 0.70 * fade;
        ripInst.instanceColor.array[i * 3 + 1] = 0.84 * fade;
        ripInst.instanceColor.array[i * 3 + 2] = 0.98 * fade;
      }
    }
    ripInst.instanceMatrix.needsUpdate = true;
    if (ripInst.instanceColor) ripInst.instanceColor.needsUpdate = true;
  };

  const shadowCtrl = createShadowPresetController(moon, {
    basePos: moonPos,
    targetY: 0,
    parkY: 500,
    near: moonCfg.near ?? 0.5,
    far: moonCfg.far ?? 140,
    defaultExtent: moonCfg.ext ?? 50,
    getShadowMapSize: (p, active) => (active ? (p.shadowMapSize || 1024) : 16),
    getExtent: (_p, active) => (active ? (moonCfg.ext ?? 50) : 0.05),
  });

  const applyQualityPreset = (preset = QUALITY_PRESETS.high) => {
    const p = resolveQualityPreset(preset, QUALITY_PRESETS.high);
    shadowCtrl.applyPreset(p);
    updateTexturesAnisotropyInPlace(renderer, managedTextures, Math.min(getHwMaxAniso(renderer), p.maxAnisotropy || 4));
  };

  const setWarmupPassActive = (active, preset = QUALITY_PRESETS.high) => {
    if (active) shadowCtrl.unparkForWarmup(moonCfg.ext ?? 50);
    else applyQualityPreset(resolveQualityPreset(preset, QUALITY_PRESETS.high));
  };

  applyQualityPreset(initialPreset);

  return {
    get envMap() { return envHandle.getEnvMap(); },
    ensureEnvMap: envHandle.ensureEnvMap,
    fogColor: fogHex,
    fogDensity,
    lights: { hemi, moon, warmFill, baseHemiIntensity, baseMoonIntensity },
    applyQualityPreset,
    setWarmupPassActive,
    updateAtmosphere: () => false,
    updateRain,
    samplePuddle: sampleHarborPuddle,
    sampleDirt: () => 0,
    shadowLightCount: meta.shadowLightCount ?? 1,
    isRainy: Boolean(meta.isRainy ?? true),
  };
}

function hydrateSubwayHooks({ THREE, renderer, group, meta, managedTextures, initialPreset, deferEnvMap = false }) {
  const fogHex = meta.fogColor ?? 0x161e24;
  const fogDensity = meta.fogDensity ?? 0.0085;

  const envHandle = createEnvMapHandle({
    group,
    managedTextures,
    deferEnvMap,
    buildFn: () =>
      safeBuildPMREMFromScene(
        THREE,
        renderer,
        (envScene, disposables) => {
          const roomGeo = new THREE.BoxGeometry(40, 20, 40);
          const roomMat = new THREE.MeshBasicMaterial({ color: 0x3b4d5a, side: THREE.BackSide });
          const skyGeo = new THREE.PlaneGeometry(14, 14);
          const skyMat = new THREE.MeshBasicMaterial({ color: 0xfff0d4 });
          const skyPatch = new THREE.Mesh(skyGeo, skyMat);
          skyPatch.position.set(0, 9.8, 0);
          skyPatch.rotation.x = Math.PI * 0.5;
          const warmGeo = new THREE.PlaneGeometry(10, 6);
          const warmMat = new THREE.MeshBasicMaterial({ color: 0xff8838 });
          const warmPatch = new THREE.Mesh(warmGeo, warmMat);
          warmPatch.position.set(14, 2, 0);
          warmPatch.rotation.y = -Math.PI * 0.5;
          envScene.add(new THREE.Mesh(roomGeo, roomMat), skyPatch, warmPatch);
          disposables.push(roomGeo, roomMat, skyGeo, skyMat, warmGeo, warmMat);
        },
        0.04,
      ),
  });

  const ambient = new THREE.AmbientLight(0xcde2ec, 0.96);
  group.add(ambient);
  const hemiCfg = meta.lights?.hemi || {};
  const hemi = new THREE.HemisphereLight(
    hemiCfg.sky ?? 0x9ec5dc,
    hemiCfg.ground ?? 0x4a3c32,
    (hemiCfg.intensity ?? 0.95) * 2.35,
  );
  group.add(hemi);
  const dirCfg = meta.lights?.dir || {};
  const dirPos = dirCfg.pos || [12.0, 28.0, -8.0];
  const dirLight = createDirectionalSun(
    THREE,
    { ...dirCfg, intensity: (dirCfg.intensity ?? 1.15) * 2.8 },
    0xfff0d4,
    3.2,
    dirPos,
  );
  group.add(dirLight, dirLight.target);

  for (const pt of meta.lights?.points || []) {
    const pLight = new THREE.PointLight(
      pt.color,
      (pt.intensity ?? 2.2) * 7.8,
      (pt.distance ?? 22) * 1.4,
      Math.max(1.0, (pt.decay ?? 1.45) * 0.85),
    );
    pLight.position.set(pt.pos[0], pt.pos[1], pt.pos[2]);
    group.add(pLight);
  }

  const shadowCtrl = createShadowPresetController(dirLight, {
    basePos: dirPos,
    targetY: 1.1,
    parkY: 500,
    near: dirCfg.near ?? 4,
    far: dirCfg.far ?? 64,
    defaultExtent: dirCfg.ext ?? 30,
    getShadowMapSize: (p, active) => (active ? (p.id === "high" ? 1024 : 512) : 16),
    getExtent: (_p, active) => (active ? (dirCfg.ext ?? 30) : 0.05),
  });

  function applyQualityPreset(preset) {
    const p = resolveQualityPreset(preset, QUALITY_PRESETS.high);
    shadowCtrl.applyPreset(p);
  }
  applyQualityPreset(initialPreset);

  return {
    get envMap() {
      return envHandle.envMap;
    },
    ensureEnvMap: envHandle.ensureEnvMap,
    dirLight,
    sunLight: dirLight,
    hemi,
    fogColor: fogHex,
    fogDensity,
    skyColor: fogHex,
    updateAtmosphere: () => {},
    updateShadowTarget: shadowCtrl.centerOn,
    applyQualityPreset,
    samplePuddle: sampleSubwayPuddle,
    sampleDirt: () => 0,
    shadowLightCount: 1,
    isRainy: false,
  };
}

export async function hydrateMapRuntimeHooks(opts) {
  const resolvedOpts = {
    ...opts,
    initialPreset: resolveQualityPreset(opts.initialPreset, QUALITY_PRESETS.high),
  };
  const { mapId, group } = resolvedOpts;
  let hooks;
  if (mapId === "military") hooks = hydrateMilitaryHooks(resolvedOpts);
  else if (mapId === "biolab") hooks = hydrateBiolabHooks(resolvedOpts);
  else if (mapId === "desert") hooks = hydrateDesertHooks(resolvedOpts);
  else if (mapId === "harbor") hooks = hydrateHarborHooks(resolvedOpts);
  else if (mapId === "subway") hooks = hydrateSubwayHooks(resolvedOpts);
  else throw new Error(`Unsupported mapId in hydrateMapRuntimeHooks: ${mapId}`);

  // Expose all map lights to VIEW_LAYER so first-person arms/weapons share map ambient & point lighting
  const microDetailStrengthUniform = {
    value: resolvedOpts.initialPreset.id === "low" ? 0.0 : resolvedOpts.initialPreset.id === "medium" ? 0.18 : 0.24,
  };
  if (group && typeof group.traverse === "function") {
    const detailTex = resolvedOpts.THREE ? getSharedMicroDetailNormalTexture(resolvedOpts.THREE) : null;
    const seenMats = new Set();
    group.traverse((o) => {
      if (o?.isLight && o.layers && typeof o.layers.enableAll === "function") {
        o.layers.enableAll();
        if (o.isDirectionalLight && o.shadow) {
          o.shadow.bias = -0.00045;
          o.shadow.normalBias = 0.028;
        }
      }
      if (o?.isMesh && o.material && detailTex) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (!m || seenMats.has(m) || !m.isMeshStandardMaterial || m.transparent) continue;
          seenMats.add(m);
          if (mapId === "harbor" || mapId === "biolab") {
            m.envMapIntensity = Math.max(m.envMapIntensity || 0.75, 0.92);
          }
          if (!m.userData?.__microDetailPatched) {
            m.userData = m.userData || {};
            m.userData.__microDetailPatched = true;
            const prevCompile = m.onBeforeCompile;
            const prevKey = m.customProgramCacheKey;
            m.onBeforeCompile = (shader, renderer) => {
              if (typeof prevCompile === "function") prevCompile(shader, renderer);
              injectMapMicroDetailShader(shader, detailTex, {
                scale: mapId === "desert" ? 0.28 : 0.42,
                strength: microDetailStrengthUniform.value,
              });
              shader.uniforms.uMicroDetailStrength = microDetailStrengthUniform;
            };
            m.customProgramCacheKey = () => `${typeof prevKey === "function" ? prevKey.call(m) : m.type}_md1`;
          }
        }
      }
    });
    optimizeStaticMapHierarchy(group);
  }
  if (hooks && typeof hooks.applyQualityPreset === "function") {
    const origApply = hooks.applyQualityPreset;
    hooks.applyQualityPreset = (nextPreset) => {
      const p = resolveQualityPreset(nextPreset, QUALITY_PRESETS.high);
      microDetailStrengthUniform.value = p.id === "low" ? 0.0 : p.id === "medium" ? 0.18 : 0.24;
      return origApply(nextPreset);
    };
  }
  return hooks;
}
