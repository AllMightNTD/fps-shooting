/**
 * Procedural 0-KB Micro-Detail Normal/Roughness Texture & Static Map Optimization.
 * Generates a tileable 128x128 tangent-space normal map in RAM (<2ms) so close-up
 * concrete, metal, rock, and sand surfaces stay crisp without inflating GLB sizes.
 */

let _sharedDetailTex = null;

function hash2d(ix, iy, period) {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  let n = (x * 374761393 + y * 668265263) | 0;
  n = (n ^ (n >> 13)) * 1274126177;
  return ((n ^ (n >> 16)) >>> 0) / 4294967295;
}

function tileableValueNoise(u, v, freq) {
  const gx = u * freq;
  const gy = v * freq;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = gx - x0;
  const fy = gy - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2d(x0, y0, freq);
  const b = hash2d(x0 + 1, y0, freq);
  const c = hash2d(x0, y0 + 1, freq);
  const d = hash2d(x0 + 1, y0 + 1, freq);
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

export function getSharedMicroDetailNormalTexture(THREE) {
  if (_sharedDetailTex) return _sharedDetailTex;
  const size = 128;
  const heights = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const n1 = tileableValueNoise(u, v, 8) * 0.50;
      const n2 = tileableValueNoise(u, v, 16) * 0.30;
      const n3 = tileableValueNoise(u, v, 32) * 0.20;
      heights[y * size + x] = n1 + n2 + n3;
    }
  }

  const data = new Uint8Array(size * size * 4);
  const strength = 2.4;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (heights[y * size + xp] - heights[y * size + xm]) * strength;
      const dy = (heights[yp * size + x] - heights[ym * size + x]) * strength;
      const len = Math.hypot(-dx, -dy, 1.0);
      const idx = (y * size + x) * 4;
      data[idx] = Math.round(((-dx / len) * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round(((-dy / len) * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round(((1.0 / len) * 0.5 + 0.5) * 255);
      data[idx + 3] = Math.round(heights[y * size + x] * 255);
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  if (THREE.NoColorSpace !== undefined) tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  _sharedDetailTex = tex;
  return tex;
}

export function injectMapMicroDetailShader(shader, detailTex, { scale = 0.38, strength = 0.22 } = {}) {
  if (!shader || typeof shader.fragmentShader !== "string" || typeof shader.vertexShader !== "string") return shader;
  if (shader.fragmentShader.includes("uMicroDetailStrength")) return shader;

  shader.uniforms = shader.uniforms || {};
  shader.uniforms.uMicroDetailTex = { value: detailTex };
  shader.uniforms.uMicroDetailScale = { value: scale };
  shader.uniforms.uMicroDetailStrength = { value: strength };

  if (!shader.vertexShader.includes("vMicroWorldPos")) {
    shader.vertexShader =
      "varying vec3 vMicroWorldPos;\n" +
      shader.vertexShader.replace(
        "#include <project_vertex>",
        "#include <project_vertex>\nvMicroWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\n",
      );
  }

  const fragHeader = `
varying vec3 vMicroWorldPos;
uniform sampler2D uMicroDetailTex;
uniform float uMicroDetailScale;
uniform float uMicroDetailStrength;
`;

  let fs = shader.fragmentShader;
  if (fs.includes("#include <roughnessmap_fragment>")) {
    fs = fs.replace(
      "#include <roughnessmap_fragment>",
      `#include <roughnessmap_fragment>
      vec4 microSample = texture2D(uMicroDetailTex, (vMicroWorldPos.xz + vMicroWorldPos.xy * 0.5) * uMicroDetailScale);
      roughnessFactor = clamp(roughnessFactor + (microSample.a - 0.5) * (uMicroDetailStrength * 0.65), 0.08, 1.0);`,
    );
  }
  if (fs.includes("#include <normal_fragment_maps>")) {
    fs = fs.replace(
      "#include <normal_fragment_maps>",
      `#include <normal_fragment_maps>
      vec2 microN = (texture2D(uMicroDetailTex, (vMicroWorldPos.xz + vMicroWorldPos.xy * 0.5) * uMicroDetailScale).xy * 2.0 - 1.0) * uMicroDetailStrength;
      normal = normalize(normal + vec3(microN.x, 0.0, microN.y));`,
    );
  }

  shader.fragmentShader = fragHeader + fs;
  return shader;
}

export function optimizeStaticMapHierarchy(root) {
  if (!root || typeof root.traverse !== "function") return 0;
  let count = 0;
  root.traverse((obj) => {
    if (!obj || !obj.isMesh) return;
    const name = String(obj.name || "").toLowerCase();
    // Skip dynamic/animated elements (fans, water, clouds, particles)
    if (name.includes("fan") || name.includes("rotor") || name.includes("water") || name.includes("cloud")) return;
    obj.frustumCulled = true;
    obj.matrixAutoUpdate = false;
    obj.updateMatrix();
    count += 1;
  });
  return count;
}

