import test from "node:test";
import assert from "node:assert/strict";
import {
  applyCharacterPbrPolish,
  classifyCharacterMaterialRole,
} from "../../public/js/character_visuals.js";

test("classifyCharacterMaterialRole & applyCharacterPbrPolish work without injecting white rim", () => {
  assert.equal(classifyCharacterMaterialRole("Soldier_Skin", "Head"), "skin");
  assert.equal(classifyCharacterMaterialRole("Arms_WetSkin", "Arm"), "skin");
  assert.equal(classifyCharacterMaterialRole("Soldier_Armor", "Vest"), "armor");
  assert.equal(classifyCharacterMaterialRole("Arms_TacticalGlove", "ArmMesh"), "glove");
  assert.equal(classifyCharacterMaterialRole("Soldier_Visor", "Goggles"), "visor");

  const mockMat = {
    isMeshStandardMaterial: true,
    name: "Soldier_Armor",
    roughness: 0.6,
    envMapIntensity: 0.7,
    normalScale: { set(x, y) { this.x = x; this.y = y; } },
    onBeforeCompile: null,
  };
  applyCharacterPbrPolish(mockMat, { matName: "Soldier_Armor", objName: "Vest", isSkinned: true });
  assert.equal(mockMat.onBeforeCompile, null);
  assert.ok(mockMat.envMapIntensity >= 0.9);
});

