/**
 * Client asset pipeline:
 * 1. Converts embedded PNG textures in model/dist/*.glb to WebP (EXT_texture_webp) -> public/dist/model/*.glb
 * 2. Emits SHA-256 maps_manifest.json & assets_manifest.json for IndexedDB cache invalidation
 * 3. Bundles client ES modules (including Three.js r174 + GLTFLoader) and CSS via esbuild -> public/dist/
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

import { optimizeAllGlbsToWebp } from "./optimize_glb_webp.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, "..");

const MAP_IDS = ["military", "biolab", "desert", "harbor", "subway"];
const MODEL_KEYS = ["m416", "pistol", "awm", "fps_arms", "soldier", "soldier_female"];

function createClientBundlePlugin(rootDir, mapsManifestObj, assetsManifestObj) {
  const publicJsDir = path.join(rootDir, "public", "js");
  const serverDir = path.join(rootDir, "server");
  return {
    name: "fps-client-bundle-plugin",
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /^\/js\// }, (args) => {
        const rel = args.path.slice("/js/".length);
        if (rel === "protocol.js" || rel === "weapons.js") {
          return { path: path.join(serverDir, rel) };
        }
        return { path: path.join(publicJsDir, rel) };
      });
      pluginBuild.onLoad({ filter: /[/\\]maps_manifest\.js$/ }, () => ({
        contents: `export const MAPS_MANIFEST = ${JSON.stringify(mapsManifestObj, null, 2)};\n`,
        loader: "js",
      }));
      pluginBuild.onLoad({ filter: /[/\\]assets_manifest\.js$/ }, () => ({
        contents: `export const ASSETS_MANIFEST = ${JSON.stringify(assetsManifestObj, null, 2)};\n`,
        loader: "js",
      }));
    },
  };
}

export async function buildClientBundle({ rootDir = REPO_ROOT, skipGlb = false } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const publicDir = path.join(resolvedRoot, "public");
  const distDir = path.join(publicDir, "dist");
  const distModelDir = path.join(distDir, "model");
  const srcModelDir = path.join(resolvedRoot, "model", "dist");

  fs.mkdirSync(distDir, { recursive: true });
  for (const name of fs.readdirSync(distDir)) {
    if (/^app\.[A-Za-z0-9_-]+\.(js|css)(\.map)?$/.test(name)) {
      fs.rmSync(path.join(distDir, name), { force: true });
    }
  }

  let glbSummary = [];
  if (!skipGlb && fs.existsSync(srcModelDir)) {
    glbSummary = await optimizeAllGlbsToWebp({ srcDir: srcModelDir, outDir: distModelDir });
  }

  const byFile = new Map(glbSummary.map((item) => [item.name, item]));
  const readGlbMeta = (fileName) => {
    const opt = byFile.get(fileName);
    if (opt) return { hash: opt.hash, bytes: opt.outBytes };
    const distGlbPath = path.join(distModelDir, fileName);
    const srcGlbPath = path.join(srcModelDir, fileName);
    const chosen = fs.existsSync(distGlbPath) ? distGlbPath : srcGlbPath;
    if (!fs.existsSync(chosen)) return null;
    const raw = fs.readFileSync(chosen);
    return {
      hash: crypto.createHash("sha256").update(raw).digest("hex").slice(0, 12),
      bytes: raw.length,
    };
  };

  const baseMapsManifest = JSON.parse(
    fs.readFileSync(path.join(resolvedRoot, "shared", "maps", "maps_manifest.json"), "utf8"),
  );
  const mapsManifestObj = { version: baseMapsManifest.version || 1, maps: {} };
  for (const mapId of MAP_IDS) {
    const baseEntry = baseMapsManifest.maps?.[mapId] || {
      glb: `/model/dist/map_${mapId}.glb`,
      colliders: `/shared/maps/${mapId}_colliders.json`,
    };
    const meta = readGlbMeta(`map_${mapId}.glb`);
    mapsManifestObj.maps[mapId] = meta
      ? { ...baseEntry, hash: meta.hash, bytes: meta.bytes }
      : baseEntry;
  }

  const assetsManifestObj = { version: 1, models: {} };
  for (const key of MODEL_KEYS) {
    const file = `${key}.glb`;
    const meta = readGlbMeta(file);
    if (meta) {
      assetsManifestObj.models[key] = {
        glb: `/model/dist/${file}`,
        hash: meta.hash,
        bytes: meta.bytes,
      };
    }
  }

  fs.writeFileSync(
    path.join(distDir, "maps_manifest.json"),
    JSON.stringify(mapsManifestObj, null, 2) + "\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(distDir, "assets_manifest.json"),
    JSON.stringify(assetsManifestObj, null, 2) + "\n",
    "utf8",
  );

  const jsEntry = path.join(publicDir, "js", "main.js");
  const cssEntry = path.join(publicDir, "css", "fps.css");

  const [jsResult, cssResult] = await Promise.all([
    build({
      entryPoints: { app: jsEntry },
      bundle: true,
      minify: true,
      format: "esm",
      target: ["es2020"],
      platform: "browser",
      outdir: distDir,
      entryNames: "[name].[hash]",
      metafile: true,
      plugins: [createClientBundlePlugin(resolvedRoot, mapsManifestObj, assetsManifestObj)],
      logLevel: "silent",
    }),
    build({
      entryPoints: { app: cssEntry },
      bundle: true,
      minify: true,
      external: ["/assets/*"],
      outdir: distDir,
      entryNames: "[name].[hash]",
      metafile: true,
      logLevel: "silent",
    }),
  ]);

  const jsOutPath = Object.keys(jsResult.metafile.outputs).find((p) => p.endsWith(".js"));
  const cssOutPath = Object.keys(cssResult.metafile.outputs).find((p) => p.endsWith(".css"));
  if (!jsOutPath || !cssOutPath) {
    throw new Error("esbuild failed to emit hashed JS/CSS outputs");
  }

  const jsFile = path.basename(jsOutPath);
  const cssFile = path.basename(cssOutPath);

  const rawHtml = fs.readFileSync(path.join(publicDir, "FPS.html"), "utf8");
  const builtHtml = rawHtml
    .replace(
      /<link\s+rel="stylesheet"\s+href="\/css\/fps\.css"\s*\/?>/i,
      `<link rel="stylesheet" href="/dist/${cssFile}" />`,
    )
    .replace(
      /<script\s+type="module"\s+src="\/js\/main\.js"\s*><\/script>/i,
      `<script type="module" src="/dist/${jsFile}"></script>`,
    );

  fs.writeFileSync(path.join(distDir, "FPS.html"), builtHtml, "utf8");
  fs.writeFileSync(
    path.join(distDir, "bundle_manifest.json"),
    JSON.stringify({ js: `/dist/${jsFile}`, css: `/dist/${cssFile}` }, null, 2) + "\n",
    "utf8",
  );

  return {
    distDir,
    jsFile,
    cssFile,
    jsBytes: fs.statSync(path.join(distDir, jsFile)).size,
    cssBytes: fs.statSync(path.join(distDir, cssFile)).size,
    glbSummary,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const skipGlb = process.argv.includes("--skip-glb");
  const res = await buildClientBundle({ skipGlb });
  const origMb = res.glbSummary.reduce((a, b) => a + b.origBytes, 0) / 1048576;
  const outMb = res.glbSummary.reduce((a, b) => a + b.outBytes, 0) / 1048576;
  console.log(
    `[build_client] ${res.jsFile} (${(res.jsBytes / 1024).toFixed(1)} KB), ` +
      `${res.cssFile} (${(res.cssBytes / 1024).toFixed(1)} KB)` +
      (res.glbSummary.length ? `, ${res.glbSummary.length} WebP GLBs (${origMb.toFixed(2)} MB -> ${outMb.toFixed(2)} MB)` : "") +
      ` -> ${res.distDir}`,
  );
}
