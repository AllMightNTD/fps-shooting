/**
 * Character PBR Polish, Tactical Rim-Light Shader & Radial Contact Shadow helpers.
 * Zero top-level Three.js imports so Node ESM unit tests run without a DOM/WebGL context.
 */

export function classifyCharacterMaterialRole(matName = "", objName = "") {
  const m = String(matName || "").toLowerCase();
  const o = String(objName || "").toLowerCase();
  if (m.includes("skin") || o.includes("face") || o.includes("head_skin")) return "skin";
  if (m.includes("visor") || m.includes("goggle") || m.includes("lens") || o.includes("visor")) return "visor";
  if (m.includes("glove") || o.includes("armmesh")) return "glove";
  if (m.includes("armor") || m.includes("vest") || m.includes("helmet") || m.includes("plate")) return "armor";
  if (m.includes("metal") || m.includes("buckle") || m.includes("steel")) return "metal";
  return "cloth";
}

export function injectCharacterRimShader(shader, { rimStrength = 0.24, rimColor = [0.62, 0.80, 1.0] } = {}) {
  if (!shader || typeof shader.fragmentShader !== "string") return shader;
  if (shader.fragmentShader.includes("uCharRimStrength")) return shader;

  shader.uniforms = shader.uniforms || {};
  shader.uniforms.uCharRimStrength = { value: rimStrength };
  shader.uniforms.uCharRimColor = { value: Array.isArray(rimColor) ? rimColor : [0.62, 0.80, 1.0] };

  const header = `
uniform float uCharRimStrength;
uniform vec3 uCharRimColor;
`;
  const rimBlock = `
  {
    vec3 viewDirRim = normalize(vViewPosition);
    float ndvRim = clamp(dot(normalize(normal), viewDirRim), 0.0, 1.0);
    float fresnelRim = pow(1.0 - ndvRim, 2.6);
    gl_FragColor.rgb += uCharRimColor * (fresnelRim * uCharRimStrength);
  }
#include <dithering_fragment>
`;

  if (shader.fragmentShader.includes("#include <dithering_fragment>")) {
    shader.fragmentShader = header + shader.fragmentShader.replace("#include <dithering_fragment>", rimBlock);
  }
  return shader;
}

export function applyCharacterPbrPolish(mat, { matName = "", objName = "", isSkinned = false } = {}) {
  if (!mat || !mat.isMeshStandardMaterial) return mat;
  const role = classifyCharacterMaterialRole(matName || mat.name, objName);

  if (role === "skin") {
    mat.roughness = Math.min(0.68, Math.max(0.42, Number(mat.roughness) || 0.56));
    mat.envMapIntensity = 0.48;
    if ("sheen" in mat) {
      mat.sheen = 0.25;
      mat.sheenRoughness = 0.72;
      if (mat.sheenColor && typeof mat.sheenColor.setRGB === "function") {
        mat.sheenColor.setRGB(0.95, 0.62, 0.48);
      }
    }
  } else if (role === "armor") {
    if (mat.normalScale && typeof mat.normalScale.set === "function") {
      mat.normalScale.set(1.18, 1.18);
    }
    mat.envMapIntensity = Math.max(mat.envMapIntensity || 0.8, 0.92);
    if ("clearcoat" in mat) {
      mat.clearcoat = Math.max(mat.clearcoat || 0, 0.14);
      mat.clearcoatRoughness = 0.42;
    }
  } else if (role === "glove") {
    if (mat.normalScale && typeof mat.normalScale.set === "function") {
      mat.normalScale.set(1.12, 1.12);
    }
    mat.envMapIntensity = 0.46;
  } else if (role === "visor") {
    if ("clearcoat" in mat) {
      mat.clearcoat = 0.85;
      mat.clearcoatRoughness = 0.08;
    }
    mat.envMapIntensity = Math.max(mat.envMapIntensity || 1.2, 1.55);
  } else if (role === "cloth") {
    if (mat.normalScale && typeof mat.normalScale.set === "function") {
      mat.normalScale.set(1.1, 1.1);
    }
    if ("sheen" in mat) {
      mat.sheen = Math.max(mat.sheen || 0, 0.42);
      mat.sheenRoughness = 0.84;
    }
  }

  if (isSkinned && !mat.userData?.__charRimPatched) {
    mat.userData = mat.userData || {};
    mat.userData.__charRimPatched = true;
    const prevCompile = mat.onBeforeCompile;
    const rimStrength = role === "skin" ? 0.16 : role === "visor" ? 0.30 : 0.22;
    mat.onBeforeCompile = (shader, renderer) => {
      if (typeof prevCompile === "function") prevCompile(shader, renderer);
      injectCharacterRimShader(shader, { rimStrength, rimColor: [0.64, 0.82, 1.0] });
    };
    mat.customProgramCacheKey = () => `char_rim_v1_${role}`;
  }
  return mat;
}

let _sharedContactShadowTex = null;
let _sharedContactShadowGeo = null;

export function getSharedContactShadowTexture(THREE) {
  if (_sharedContactShadowTex) return _sharedContactShadowTex;
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const g = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  g.addColorStop(0.0, "rgba(0, 0, 0, 0.62)");
  g.addColorStop(0.48, "rgba(0, 0, 0, 0.28)");
  g.addColorStop(1.0, "rgba(0, 0, 0, 0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  _sharedContactShadowTex = tex;
  return tex;
}

export function createContactShadowMesh(THREE, { radius = 0.52, opacity = 0.55 } = {}) {
  if (!_sharedContactShadowGeo) {
    _sharedContactShadowGeo = new THREE.PlaneGeometry(1, 1);
    _sharedContactShadowGeo.rotateX(-Math.PI / 2);
  }
  const mat = new THREE.MeshBasicMaterial({
    map: getSharedContactShadowTexture(THREE),
    transparent: true,
    opacity,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  const mesh = new THREE.Mesh(_sharedContactShadowGeo, mat);
  mesh.name = "CharacterContactShadow";
  mesh.scale.set(radius * 2, 1, radius * 2);
  mesh.position.set(0, 0.024, 0);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 1;
  return mesh;
}

