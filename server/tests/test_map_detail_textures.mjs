import test from "node:test";
import assert from "node:assert/strict";
import { injectMapMicroDetailShader } from "../../public/js/map_detail_textures.js";

test("injectMapMicroDetailShader patches standard material shader cleanly and idempotently", () => {
  const shader = {
    vertexShader: "varying vec3 vViewPosition;\n#include <worldpos_vertex>\n",
    fragmentShader: "#include <roughnessmap_fragment>\n#include <normal_fragment_maps>\n",
    uniforms: {},
  };
  injectMapMicroDetailShader(shader, { isTexture: true }, { scale: 0.35, strength: 0.24 });
  assert.ok(shader.uniforms.uMicroDetailTex);
  assert.ok(shader.uniforms.uMicroDetailScale);
  assert.ok(shader.uniforms.uMicroDetailStrength);
  assert.ok(shader.fragmentShader.includes("vMicroWorldPos"));
  assert.ok(shader.fragmentShader.includes("uMicroDetailStrength"));

  const beforeLen = shader.fragmentShader.length;
  injectMapMicroDetailShader(shader, { isTexture: true }, { scale: 0.35, strength: 0.24 });
  assert.equal(shader.fragmentShader.length, beforeLen);
});

