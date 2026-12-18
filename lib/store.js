"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { sniffImage, readImageSize } = require("./image-meta");

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function nowMonth(ts = Date.now()) {
  const date = new Date(ts);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function safeId(id) {
  const value = String(id || "");
  if (!ID_PATTERN.test(value) || value.includes("..")) {
    throw new Error("非法图片 ID");
  }
  return value;
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function writeJsonAtomic(filePath, data) {
  const tmp = `${filePath}.part`;
  await fs.promises.writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
  await fs.promises.rename(tmp, filePath);
}

/**
 * 图库存储。
 *
 * 布局：
 *   <dataDir>/library/<yyyy-mm>/<id>.<ext>
 *   <dataDir>/library/<yyyy-mm>/<id>.json
 *
 * 每张图一个 sidecar，避免单 index 文件的并发写覆盖；启动时扫描建内存索引。
 */
class ImageStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.libraryDir = path.join(dataDir, "library");
    this.items = new Map();
    this.ready = false;
  }

  async init() {
    await fs.promises.mkdir(this.libraryDir, { recursive: true });
    await this.scan();
    this.ready = true;
  }

  async scan() {
    this.items.clear();
    let months = [];
    try {
      months = await fs.promises.readdir(this.libraryDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const month of months) {
      if (!month.isDirectory() || !/^\d{4}-\d{2}$/.test(month.name)) continue;
      const dir = path.join(this.libraryDir, month.name);
      let files = [];
      try {
        files = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith(".json")) continue;
        try {
          const meta = JSON.parse(await fs.promises.readFile(path.join(dir, file.name), "utf8"));
          if (meta && meta.id) this.items.set(meta.id, meta);
        } catch {
          // 损坏的 sidecar 不影响其它图片
        }
      }
    }
  }

  async saveGenerated(buffer, input = {}) {
    const sniffed = sniffImage(buffer);
    if (!sniffed) throw new Error("生成结果不是有效图片");
    const id = crypto.randomUUID();
    const createdAt = Number(input.createdAt) || Date.now();
    const month = nowMonth(createdAt);
    const dir = path.join(this.libraryDir, month);
    await fs.promises.mkdir(dir, { recursive: true });
    const filename = `${id}.${sniffed.ext}`;
    const filePath = path.join(dir, filename);
    const tmp = `${filePath}.part`;
    await fs.promises.writeFile(tmp, buffer);
    await fs.promises.rename(tmp, filePath);

    const size = readImageSize(buffer, sniffed.mime);
    const meta = {
      id,
      file: `${month}/${filename}`,
      mediaType: sniffed.mime,
      bytes: buffer.length,
      width: size?.width || null,
      height: size?.height || null,
      prompt: String(input.prompt || ""),
      negativePrompt: String(input.negativePrompt || ""),
      model: String(input.model || ""),
      provider: String(input.provider || ""),
      mode: input.mode === "image" ? "image" : "text",
      operation: input.operation === "inpaint" ? "inpaint" : "",
      size: String(input.size || ""),
      ratio: String(input.ratio || ""),
      seed: input.seed === undefined || input.seed === null ? null : Number(input.seed),
      quality: String(input.quality || ""),
      background: String(input.background || ""),
      outputFormat: String(input.outputFormat || ""),
      createdAt,
      parentId: input.parentId ? String(input.parentId) : null,
      revisedPrompt: input.revisedPrompt ? String(input.revisedPrompt) : null,
    };
    await writeJsonAtomic(path.join(dir, `${id}.json`), meta);
    this.items.set(id, meta);
    return meta;
  }

  get(id) {
    const meta = this.items.get(safeId(id));
    return meta || null;
  }

  getImagePath(id) {
    const meta = this.get(id);
    if (!meta) return null;
    const filePath = path.resolve(this.libraryDir, meta.file);
    if (!isInside(this.libraryDir, filePath)) {
      throw new Error("图片路径越界");
    }
    return filePath;
  }

  list(options = {}) {
    const limit = Math.max(1, Math.min(100, Number(options.limit) || 24));
    const offset = Math.max(0, Number(options.offset) || 0);
    const query = String(options.query || "").trim().toLowerCase();
    let items = Array.from(this.items.values());
    if (query) {
      items = items.filter((item) => {
        const text = `${item.prompt} ${item.model} ${item.negativePrompt}`.toLowerCase();
        return text.includes(query);
      });
    }
    items.sort((a, b) => b.createdAt - a.createdAt);
    const total = items.length;
    const page = items.slice(offset, offset + limit);
    return {
      items: page,
      total,
      offset,
      limit,
      nextOffset: offset + page.length < total ? offset + page.length : null,
    };
  }

  async remove(id) {
    const meta = this.get(id);
    if (!meta) throw new Error("图片不存在");
    const filePath = this.getImagePath(id);
    const metaPath = filePath.replace(/\.[^.]+$/, ".json");
    try {
      await fs.promises.unlink(filePath);
    } catch {
      // 图片可能已被手动删除
    }
    try {
      await fs.promises.unlink(metaPath);
    } catch {
      // sidecar 可能已被手动删除
    }
    this.items.delete(meta.id);
    return true;
  }

  async persistMeta(meta) {
    const filePath = path.resolve(this.libraryDir, meta.file);
    if (!isInside(this.libraryDir, filePath)) throw new Error("图片路径越界");
    const metaPath = filePath.replace(/\.[^.]+$/, ".json");
    await writeJsonAtomic(metaPath, meta);
  }

  stats() {
    let bytes = 0;
    for (const item of this.items.values()) bytes += Number(item.bytes) || 0;
    return { count: this.items.size, bytes };
  }
}

module.exports = {
  ImageStore,
  safeId,
  isInside,
  writeJsonAtomic,
};
