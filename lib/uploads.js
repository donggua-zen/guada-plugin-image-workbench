"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { sniffImage, readImageSize } = require("./image-meta");
const { isInside, writeJsonAtomic } = require("./store");

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function uploadsDir(dataDir) {
  return path.join(dataDir, "uploads");
}

async function ensureUploadsDir(dataDir) {
  const dir = uploadsDir(dataDir);
  await fs.promises.mkdir(dir, { recursive: true });
  return dir;
}

/** 读取原始请求体，超过上限立即中止。 */
function readRawBody(req, maxBytes = MAX_UPLOAD_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };

    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        const error = new Error(`参考图过大，上限 ${Math.round(maxBytes / 1024 / 1024)}MB`);
        error.statusCode = 413;
        finish(reject, error);
        try {
          req.destroy();
        } catch {
          /* ignore */
        }
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => finish(resolve, Buffer.concat(chunks)));
    req.on("error", (error) => finish(reject, error));
    req.on("aborted", () => finish(reject, new Error("上传已取消")));
  });
}

async function saveUpload(dataDir, buffer, originalName = "") {
  if (!buffer || !buffer.length) throw new Error("参考图为空");
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new Error(`参考图过大，上限 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB`);
  }
  const sniffed = sniffImage(buffer);
  if (!sniffed) throw new Error("参考图不是有效图片");
  const dir = await ensureUploadsDir(dataDir);
  const id = crypto.createHash("sha1").update(buffer).digest("hex").slice(0, 20);
  const filename = `${id}.${sniffed.ext}`;
  const filePath = path.join(dir, filename);
  const tmp = `${filePath}.part`;
  await fs.promises.writeFile(tmp, buffer);
  await fs.promises.rename(tmp, filePath);
  const size = readImageSize(buffer, sniffed.mime);
  const meta = {
    id,
    file: filename,
    mediaType: sniffed.mime,
    bytes: buffer.length,
    width: size?.width || null,
    height: size?.height || null,
    originalName: String(originalName || "").slice(0, 200),
    createdAt: Date.now(),
  };
  await writeJsonAtomic(path.join(dir, `${id}.json`), meta);
  return meta;
}

async function getUpload(dataDir, id) {
  const safe = String(id || "");
  if (!ID_PATTERN.test(safe) || safe.includes("..")) throw new Error("非法参考图 ID");
  const dir = uploadsDir(dataDir);
  const metaPath = path.join(dir, `${safe}.json`);
  if (!isInside(dir, metaPath)) throw new Error("参考图路径越界");
  let meta;
  try {
    meta = JSON.parse(await fs.promises.readFile(metaPath, "utf8"));
  } catch {
    throw new Error("参考图不存在");
  }
  const filePath = path.join(dir, meta.file);
  if (!isInside(dir, filePath)) throw new Error("参考图路径越界");
  return { meta, filePath };
}

async function loadUploadAsDataUrl(dataDir, id) {
  const { meta, filePath } = await getUpload(dataDir, id);
  const buffer = await fs.promises.readFile(filePath);
  return {
    dataUrl: `data:${meta.mediaType};base64,${buffer.toString("base64")}`,
    mediaType: meta.mediaType,
    bytes: buffer.length,
    meta,
  };
}

module.exports = {
  MAX_UPLOAD_BYTES,
  readRawBody,
  saveUpload,
  getUpload,
  loadUploadAsDataUrl,
};
