"use strict";

/**
 * 模板市场：从 GitHub（或任意静态托管）拉取 `index.json` 模板清单 + 图片缓存。
 *
 * 数据格式见仓库 `image-prompt-templates` 的 README：
 *   { schema: "image-prompt-templates", schemaVersion: 1, templates: [{ id, title_zh, title_en,
 *     prompt, image, recommended_model, ref_count, variables, license, source_url }] }
 *
 * 设计要点：
 * - 拉取走 `lib/http.js` 的 `getPublicUrl`（https / 重定向 / 大小上限 / 超时 / 解压）；
 * - **镜像兜底**：jsDelivr 与 raw.githubusercontent 地址可互转，前者失败自动试后者；
 * - 清单、图片都缓存在 `dataDir/template-market/` 下；拉取失败时回退旧缓存；
 * - 所有 id 都做白名单校验 + `isInside`，避免路径穿越。
 */

const fs = require("fs");
const path = require("path");
const { getPublicUrl } = require("./http");
const { sniffImage, readImageSize } = require("./image-meta");
const { isInside, writeJsonAtomic } = require("./store");

const TEMPLATE_DIR_NAME = "template-market";
const IMAGE_DIR_NAME = "images";
const MAX_INDEX_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_TEMPLATES = 2000;
const MAX_PROMPT_LEN = 12000;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
/** 同一份清单的缓存有效期：1 天（refresh=true 时绕过） */
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

class TemplateError extends Error {}

function templateRoot(dataDir) {
  return path.join(String(dataDir || ""), TEMPLATE_DIR_NAME);
}

function templateCacheFile(dataDir) {
  return path.join(templateRoot(dataDir), "index.json");
}

function templatesImagesDir(dataDir) {
  return path.join(templateRoot(dataDir), IMAGE_DIR_NAME);
}

function assertTemplateId(id) {
  const safe = String(id || "");
  if (!ID_PATTERN.test(safe)) throw new TemplateError(`非法模板 ID: ${safe.slice(0, 60)}`);
  return safe;
}

/**
 * 把用户填的地址整理成可直接拉取的 index.json 地址：
 * - `https://github.com/<owner>/<repo>` → jsDelivr `@main/index.json`
 * - 其他地址原样返回（需是 .json 的直链）
 */
function normalizeMarketUrl(input) {
  const raw = String(input || "").trim();
  if (!raw) return "";
  let url;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  const host = url.hostname.toLowerCase();
  if (host === "github.com") {
    const parts = url.pathname.replace(/^\/+/, "").split("/").filter(Boolean);
    if (parts.length >= 2) {
      const owner = parts[0];
      const repo = parts[1].replace(/\.git$/, "");
      return `https://cdn.jsdelivr.net/gh/${owner}/${repo}@main/index.json`;
    }
  }
  return url.toString();
}

/**
 * 镜像互转：jsDelivr <-> raw.githubusercontent。
 * 传入其它地址返回空串。
 */
function alternateMarketUrl(input) {
  const raw = String(input || "").trim();
  if (!raw) return "";
  let url;
  try {
    url = new URL(raw);
  } catch {
    return "";
  }
  const host = url.hostname.toLowerCase();

  // https://cdn.jsdelivr.net/gh/owner/repo@ref/path -> raw.githubusercontent.com/owner/repo/ref/path
  if (host === "cdn.jsdelivr.net") {
    const m = url.pathname.match(/^\/gh\/([^/]+)\/([^/@]+)@([^/]+)\/(.+)$/);
    if (m) {
      const [, owner, repo, ref, rest] = m;
      return `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${rest}`;
    }
    return "";
  }

  // https://raw.githubusercontent.com/owner/repo/ref/path -> cdn.jsdelivr.net/gh/owner/repo@ref/path
  if (host === "raw.githubusercontent.com") {
    const parts = url.pathname.replace(/^\/+/, "").split("/");
    if (parts.length >= 4) {
      const [owner, repo, ref, ...rest] = parts;
      return `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${ref}/${rest.join("/")}`;
    }
    return "";
  }

  return "";
}

/** 候选地址（原地址 → 镜像），去重去空 */
function candidateUrls(input) {
  const normalized = normalizeMarketUrl(input);
  const alt = alternateMarketUrl(normalized);
  return [normalized, alt].filter(Boolean);
}

function clampRefCount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(99, Math.trunc(n));
}

/**
 * 规范化一份 index.json。
 * @param {any} data
 * @param {string} sourceUrl 实际成功拉取的地址（用于解析相对图片路径）
 */
function normalizeTemplateIndex(data, sourceUrl) {
  if (!data || typeof data !== "object") {
    throw new TemplateError("模板清单不是 JSON 对象");
  }
  const list = Array.isArray(data.templates) ? data.templates : null;
  if (!list) throw new TemplateError("模板清单缺少 templates 数组");

  const templates = [];
  const seen = new Set();
  for (const raw of list.slice(0, MAX_TEMPLATES)) {
    if (!raw || typeof raw !== "object") continue;
    const id = String(raw.id || "").trim();
    if (!ID_PATTERN.test(id) || seen.has(id)) continue;
    const prompt = String(raw.prompt || "").trim().slice(0, MAX_PROMPT_LEN);
    if (!prompt) continue;

    let image = "";
    if (typeof raw.image === "string" && raw.image.trim()) {
      try {
        image = new URL(raw.image.trim(), sourceUrl).toString();
      } catch {
        image = "";
      }
    }

    const variables = Array.isArray(raw.variables)
      ? raw.variables
          .filter((v) => v && typeof v === "object" && /^[a-z0-9_]+$/.test(String(v.name || "")))
          .map((v) => ({
            name: String(v.name),
            default: String(v.default === undefined || v.default === null ? "" : v.default),
          }))
      : [];

    seen.add(id);
    templates.push({
      id,
      title_zh: String(raw.title_zh || "").trim(),
      title_en: String(raw.title_en || "").trim(),
      prompt,
      image,
      recommended_model: String(raw.recommended_model || "").trim(),
      ref_count: clampRefCount(raw.ref_count),
      variables,
      license: String(raw.license || "").trim(),
      attribution_required: raw.attribution_required === true,
      source_url: String(raw.source_url || "").trim(),
      // 标签只存 key；文案在顶层 labels 里按语言取
      category: /^[a-z0-9_]+$/.test(String(raw.category || "")) ? String(raw.category) : "",
      styles: Array.isArray(raw.styles)
        ? [...new Set(raw.styles.filter((s) => /^[a-z0-9_]+$/.test(String(s || ""))))].slice(0, 8)
        : [],
    });
  }

  // 顶层标签文案表：{ category: { key: {zh,en} }, style: { key: {zh,en} } }
  const labels = {};
  for (const group of ["category", "style"]) {
    const src = data.labels && typeof data.labels === "object" ? data.labels[group] : null;
    if (!src || typeof src !== "object") continue;
    const out = {};
    for (const [key, v] of Object.entries(src)) {
      if (!/^[a-z0-9_]+$/.test(key) || !v || typeof v !== "object") continue;
      out[key] = { zh: String(v.zh || ""), en: String(v.en || "") };
    }
    labels[group] = out;
  }

  return {
    schema: String(data.schema || ""),
    schemaVersion: Number(data.schemaVersion) || 0,
    updatedAt: String(data.updatedAt || ""),
    labels,
    templates,
    source: sourceUrl,
  };
}

/**
 * 拉取模板清单（含镜像兜底）。
 * @param {string} rawUrl 用户配置的地址（jsDelivr / raw / GitHub 仓库页 URL 均可）
 * @param {{timeoutMs?:number, maxBytes?:number, signal?:AbortSignal}} options
 */
async function fetchTemplateIndex(rawUrl, options = {}) {
  const candidates = candidateUrls(rawUrl);
  if (!candidates.length) throw new TemplateError("未配置模板市场地址");

  let lastError = null;
  for (const url of candidates) {
    try {
      const res = await getPublicUrl(url, {
        timeoutMs: options.timeoutMs || 15000,
        maxBytes: options.maxBytes || MAX_INDEX_BYTES,
        signal: options.signal,
      });
      if (res.statusCode !== 200) {
        throw new TemplateError(`HTTP ${res.statusCode}`);
      }
      const text = res.body.toString("utf8");
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new TemplateError("index.json 不是合法 JSON");
      }
      return normalizeTemplateIndex(data, url);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new TemplateError("模板清单拉取失败");
}

/** 读本地缓存（不存在/坏文件返回 null） */
async function readTemplateCache(dataDir) {
  try {
    const file = templateCacheFile(dataDir);
    if (!fs.existsSync(file)) return null;
    const text = await fs.promises.readFile(file, "utf8");
    const cached = JSON.parse(text);
    if (!cached || !Array.isArray(cached.templates)) return null;
    return cached;
  } catch {
    return null;
  }
}

async function writeTemplateCache(dataDir, snapshot) {
  const dir = templateRoot(dataDir);
  await fs.promises.mkdir(dir, { recursive: true });
  const file = templateCacheFile(dataDir);
  if (!isInside(dir, file)) throw new TemplateError("模板缓存路径越界");
  await writeJsonAtomic(file, snapshot);
  return snapshot;
}

function isCacheFresh(snapshot, now = Date.now()) {
  if (!snapshot || !snapshot.fetchedAt) return false;
  const t = Number(snapshot.fetchedAt);
  return Number.isFinite(t) && now - t < CACHE_TTL_MS;
}

/** 在清单里找一条模板（按 id） */
function findTemplate(snapshot, id) {
  if (!snapshot || !Array.isArray(snapshot.templates)) return null;
  return snapshot.templates.find((t) => t.id === id) || null;
}

/** 找已缓存的模板图片文件：返回 { filePath, mime } 或 null */
async function getTemplateImage(dataDir, id) {
  const safe = assertTemplateId(id);
  const dir = templatesImagesDir(dataDir);
  const candidates = [
    ["webp", "image/webp"],
    ["png", "image/png"],
    ["jpg", "image/jpeg"],
    ["jpeg", "image/jpeg"],
    ["gif", "image/gif"],
    ["avif", "image/avif"],
  ];
  for (const [ext, mime] of candidates) {
    const filePath = path.join(dir, `${safe}.${ext}`);
    if (!isInside(dir, filePath)) continue;
    try {
      const stat = await fs.promises.stat(filePath);
      if (stat.isFile()) return { filePath, mime, size: stat.size };
    } catch {
      /* 下一个 */
    }
  }
  return null;
}

/** 落盘一张模板图片（按内容嗅探扩展名），返回 meta */
async function saveTemplateImage(dataDir, id, buffer) {
  const safe = assertTemplateId(id);
  if (!buffer || !buffer.length) throw new TemplateError("模板图片为空");
  if (buffer.length > MAX_IMAGE_BYTES) throw new TemplateError("模板图片过大");
  const sniffed = sniffImage(buffer);
  if (!sniffed) throw new TemplateError("模板图片不是有效图片");
  const dir = templatesImagesDir(dataDir);
  await fs.promises.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `${safe}.${sniffed.ext}`);
  if (!isInside(dir, filePath)) throw new TemplateError("模板图片路径越界");
  const tmp = `${filePath}.part`;
  await fs.promises.writeFile(tmp, buffer);
  await fs.promises.rename(tmp, filePath);
  const size = readImageSize(buffer, sniffed.mime);
  return {
    filePath,
    mime: sniffed.mime,
    width: size?.width || null,
    height: size?.height || null,
    bytes: buffer.length,
  };
}

/** 下载一张模板图片（走镜像兜底）并缓存，返回 { filePath, mime } */
async function downloadTemplateImage(dataDir, id, imageUrl, options = {}) {
  const candidates = [];
  if (imageUrl) candidates.push(imageUrl);
  const alt = alternateMarketUrl(imageUrl);
  if (alt) candidates.push(alt);
  if (!candidates.length) throw new TemplateError("模板没有图片地址");

  let lastError = null;
  for (const url of candidates) {
    try {
      const res = await getPublicUrl(url, {
        timeoutMs: options.timeoutMs || 20000,
        maxBytes: options.maxBytes || MAX_IMAGE_BYTES,
        signal: options.signal,
      });
      if (res.statusCode !== 200) throw new TemplateError(`HTTP ${res.statusCode}`);
      return await saveTemplateImage(dataDir, id, res.body);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new TemplateError("模板图片下载失败");
}

module.exports = {
  TEMPLATE_DIR_NAME,
  MAX_INDEX_BYTES,
  MAX_IMAGE_BYTES,
  TemplateError,
  templateRoot,
  templateCacheFile,
  templatesImagesDir,
  normalizeMarketUrl,
  alternateMarketUrl,
  candidateUrls,
  normalizeTemplateIndex,
  fetchTemplateIndex,
  readTemplateCache,
  writeTemplateCache,
  isCacheFresh,
  findTemplate,
  getTemplateImage,
  saveTemplateImage,
  downloadTemplateImage,
  CACHE_TTL_MS,
  ID_PATTERN,
};
