import test from "node:test";
import assert from "node:assert/strict";
import { classifyCharacterMaterialRole, injectCharacterRimShader } from "../../public/js/character_visuals.js";

test("classifyCharacterMaterialRole & injectCharacterRimShader work cleanly", () => {
  assert.equal(classifyCharacterMaterialRole("Soldier_Skin", "Head"), "skin");
  assert.equal(classifyCharacterMaterialRole("Arms_WetSkin", "Arm"), "skin");
  assert.equal(classifyCharacterMaterialRole("Soldier_Armor", "Vest"), "armor");
  assert.equal(classifyCharacterMaterialRole("Arms_TacticalGlove", "ArmMesh"), "glove");
  assert.equal(classifyCharacterMaterialRole("Soldier_Visor", "Goggles"), "visor");

  const shader = {
    fragmentShader: "#include <dithering_fragment>\n",
    uniforms: {},
  };
  injectCharacterRimShader(shader, { rimStrength: 0.28, rimColor: [0.55, 0.78, 1.0] });
  assert.ok(shader.uniforms.uCharRimStrength);
  assert.ok(shader.uniforms.uCharRimColor);
  assert.ok(shader.fragmentShader.includes("uCharRimStrength"));
  assert.ok(shader.fragmentShader.includes("#include <dithering_fragment>"));
});

