import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const MODEL_DIR = path.resolve(process.cwd(), "public/dist/model");

test("GLB asset sizes stay within +20% load-speed budget (~27.6 MB total)", () => {
  const files = fs.readdirSync(MODEL_DIR).filter((f) => f.endsWith(".glb"));
  assert.ok(files.length >= 10, `Expected >= 10 GLB files in ${MODEL_DIR}, got ${files.length}`);

  let totalBytes = 0;
  for (const file of files) {
    const stat = fs.statSync(path.join(MODEL_DIR, file));
    totalBytes += stat.size;
    if (file.startsWith("map_")) {
      assert.ok(stat.size <= 6.6 * 1024 * 1024, `${file} exceeds 6.6 MB budget: ${stat.size}`);
    }
  }
  const totalMb = totalBytes / (1024 * 1024);
  assert.ok(totalMb <= 27.6, `Total GLB size ${totalMb.toFixed(2)} MB exceeds 27.6 MB (+20%) cap`);
});

