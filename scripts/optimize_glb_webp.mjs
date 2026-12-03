/**
 * Converts embedded PNG textures inside glTF 2.0 `.glb` files to WebP (`EXT_texture_webp`)
 * while preserving every `bufferView` integer index, `TexturesRoot`, `extras.fpsMapMeta`,
 * and pre-baked BVH/instancing metadata intact.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

const DATA_IMAGE_RE = /(normal|_mr|_occ|rough|metal|mask|detail|mottle|cloud|cirrus|strata)/i;

function pad4(buf, padByte = 0x00) {
  const rem = buf.length & 3;
  if (rem === 0) return buf;
  const pad = Buffer.alloc(4 - rem, padByte);
  return Buffer.concat([buf, pad]);
}

function collectLosslessImageIndices(gltf) {
  const lossless = new Set();
  const textures = gltf.textures || [];
  const texToImg = (texInfo) => {
    if (!texInfo || typeof texInfo.index !== "number") return;
    const t = textures[texInfo.index];
    if (!t) return;
    const src = t.extensions?.EXT_texture_webp?.source ?? t.source;
    if (typeof src === "number") lossless.add(src);
  };

  for (const mat of gltf.materials || []) {
    texToImg(mat.normalTexture);
    texToImg(mat.occlusionTexture);
    texToImg(mat.pbrMetallicRoughness?.metallicRoughnessTexture);
  }

  for (let i = 0; i < (gltf.images || []).length; i++) {
    const im = gltf.images[i];
    if (im?.name && DATA_IMAGE_RE.test(im.name)) lossless.add(i);
  }

  for (const node of gltf.nodes || []) {
    if (node.name && node.name.startsWith("tex_") && DATA_IMAGE_RE.test(node.name)) {
      const mesh = typeof node.mesh === "number" ? gltf.meshes?.[node.mesh] : null;
      for (const prim of mesh?.primitives || []) {
        const mat = typeof prim.material === "number" ? gltf.materials?.[prim.material] : null;
        if (mat) {
          texToImg(mat.pbrMetallicRoughness?.baseColorTexture);
          texToImg(mat.normalTexture);
          texToImg(mat.pbrMetallicRoughness?.metallicRoughnessTexture);
        }
      }
    }
  }
  return lossless;
}

export async function convertGlbPngsToWebp(glbBuffer) {
  if (!Buffer.isBuffer(glbBuffer) || glbBuffer.length < 20) {
    throw new Error("Invalid GLB buffer");
  }
  const magic = glbBuffer.readUInt32LE(0);
  const version = glbBuffer.readUInt32LE(4);
  const totalLen = glbBuffer.readUInt32LE(8);
  if (magic !== GLB_MAGIC || version !== GLB_VERSION || totalLen > glbBuffer.length) {
    throw new Error("Corrupted GLB header");
  }

  let json = null;
  let binBuf = Buffer.alloc(0);
  let offset = 12;
  while (offset + 8 <= totalLen) {
    const chunkLen = glbBuffer.readUInt32LE(offset);
    const chunkType = glbBuffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (chunkType === CHUNK_JSON) {
      json = JSON.parse(glbBuffer.subarray(start, start + chunkLen).toString("utf8"));
    } else if (chunkType === CHUNK_BIN) {
      binBuf = glbBuffer.subarray(start, start + chunkLen);
    }
    offset = start + chunkLen;
  }
  if (!json) throw new Error("GLB missing JSON chunk");

  const images = json.images || [];
  const bufferViews = json.bufferViews || [];
  const losslessSet = collectLosslessImageIndices(json);
  const bvReplacement = new Map();
  let convertedCount = 0;

  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    if (!img || typeof img.bufferView !== "number") continue;
    if (img.mimeType && img.mimeType !== "image/png") continue;

    const bv = bufferViews[img.bufferView];
    if (!bv) continue;
    const bvStart = bv.byteOffset || 0;
    const rawPng = binBuf.subarray(bvStart, bvStart + bv.byteLength);
    if (rawPng.length < 8) continue;

    const isLossless = losslessSet.has(i);
    const webpBuf = await sharp(rawPng)
      .webp(isLossless ? { lossless: true, effort: 4 } : { quality: 86, alphaQuality: 92, effort: 4 })
      .toBuffer();

    if (webpBuf.length < rawPng.length) {
      bvReplacement.set(img.bufferView, webpBuf);
      img.mimeType = "image/webp";
      convertedCount++;
    }
  }

  if (convertedCount === 0) {
    return { buffer: glbBuffer, convertedCount: 0, origBytes: glbBuffer.length, outBytes: glbBuffer.length };
  }

  // Rebuild BIN keeping every bufferView at its exact integer index 0..N-1
  const binChunks = [];
  let cursor = 0;
  for (let bvIdx = 0; bvIdx < bufferViews.length; bvIdx++) {
    const bv = bufferViews[bvIdx];
    const oldStart = bv.byteOffset || 0;
    const rawSlice = bvReplacement.has(bvIdx)
      ? bvReplacement.get(bvIdx)
      : binBuf.subarray(oldStart, oldStart + bv.byteLength);
    const padded = pad4(Buffer.from(rawSlice), 0x00);
    bv.byteOffset = cursor;
    bv.byteLength = rawSlice.length;
    binChunks.push(padded);
    cursor += padded.length;
  }

  const newBin = Buffer.concat(binChunks);
  if (Array.isArray(json.buffers) && json.buffers[0]) {
    json.buffers[0].byteLength = newBin.length;
  }

  // Wire EXT_texture_webp on textures whose target image became WebP
  for (const tex of json.textures || []) {
    const srcIdx = tex.extensions?.EXT_texture_webp?.source ?? tex.source;
    if (typeof srcIdx === "number" && images[srcIdx]?.mimeType === "image/webp") {
      tex.extensions = { ...(tex.extensions || {}), EXT_texture_webp: { source: srcIdx } };
      delete tex.source;
    }
  }

  const used = new Set(json.extensionsUsed || []);
  const req = new Set(json.extensionsRequired || []);
  used.add("EXT_texture_webp");
  req.add("EXT_texture_webp");
  json.extensionsUsed = Array.from(used);
  json.extensionsRequired = Array.from(req);

  const jsonChunk = pad4(Buffer.from(JSON.stringify(json), "utf8"), 0x20);
  const binChunk = pad4(newBin, 0x00);
  const outLen = 12 + 8 + jsonChunk.length + 8 + binChunk.length;

  const out = Buffer.allocUnsafe(outLen);
  out.writeUInt32LE(GLB_MAGIC, 0);
  out.writeUInt32LE(GLB_VERSION, 4);
  out.writeUInt32LE(outLen, 8);
  out.writeUInt32LE(jsonChunk.length, 12);
  out.writeUInt32LE(CHUNK_JSON, 16);
  jsonChunk.copy(out, 20);

  const binHdrOff = 20 + jsonChunk.length;
  out.writeUInt32LE(binChunk.length, binHdrOff);
  out.writeUInt32LE(CHUNK_BIN, binHdrOff + 4);
  binChunk.copy(out, binHdrOff + 8);

  return {
    buffer: out,
    convertedCount,
    origBytes: glbBuffer.length,
    outBytes: out.length,
  };
}

export async function optimizeAllGlbsToWebp({ srcDir, outDir }) {
  fs.mkdirSync(outDir, { recursive: true });
  const files = fs.readdirSync(srcDir).filter((n) => n.endsWith(".glb")).sort();
  const summary = [];
  for (const name of files) {
    const srcBuf = fs.readFileSync(path.join(srcDir, name));
    const res = await convertGlbPngsToWebp(srcBuf);
    const outPath = path.join(outDir, name);
    fs.writeFileSync(outPath, res.buffer);
    const hash = crypto.createHash("sha256").update(res.buffer).digest("hex").slice(0, 12);
    summary.push({
      name,
      origBytes: res.origBytes,
      outBytes: res.outBytes,
      convertedCount: res.convertedCount,
      hash,
    });
  }
  return summary;
}
