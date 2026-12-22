"use strict";

const http = require("../http");
const { buildMultipart } = require("../multipart");
const { sniffImage } = require("../image-meta");

const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
const MAX_IMAGE_BYTES = 64 * 1024 * 1024;
const SIZE_PATTERN = /^(?:\d{2,5}x\d{2,5}|auto)$/;

class ImageGenError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = "ImageGenError";
    this.detail = detail;
  }
}

function normalizeBaseUrl(baseUrl) {
  const value = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!value) throw new ImageGenError("未配置 API 地址");
  return value;
}

function apiBase(baseUrl) {
  const base = normalizeBaseUrl(baseUrl);
  return /\/v1$/i.test(base) ? base : `${base}/v1`;
}

function imagesEndpoint(baseUrl) {
  return `${apiBase(baseUrl)}/images/generations`;
}

function editsEndpoint(baseUrl) {
  return `${apiBase(baseUrl)}/images/edits`;
}

function modelsEndpoint(baseUrl) {
  return `${apiBase(baseUrl)}/models`;
}

function normalizeToken(apiKey) {
  return String(apiKey || "").trim().replace(/^Bearer\s+/i, "").trim();
}

function authHeaders(apiKey, headers) {
  return {
    ...(headers || {}),
    Authorization: `Bearer ${normalizeToken(apiKey)}`,
    Accept: "application/json",
  };
}

function capabilities() {
  return {
    modes: ["text", "image"],
    mask: true,
    maskFormat: "alpha",
    maxCount: 4,
    maxReferences: 8,
    resolutions: ["1K", "2K", "4K"],
    ratios: ["1:1", "4:3", "16:9", "3:4", "9:16"],
    sizes: {
      "1:1": [1024, 1024],
      "4:3": [1152, 864],
      "16:9": [1280, 720],
      "3:4": [864, 1152],
      "9:16": [720, 1280],
    },
    params: {
      quality: ["auto", "low", "medium", "high"],
      background: ["auto", "opaque", "transparent"],
      outputFormat: ["png", "jpeg", "webp"],
      compression: true,
      moderation: ["auto", "low"],
      seed: false,
      negativePrompt: false,
    },
  };
}

function imageCount(value) {
  return Math.max(1, Math.min(4, Number(value) || 1));
}

function requestCountField(body, opts) {
  const count = imageCount(opts.count);
  if (count > 1) body.n = count;
}

function buildOptionalFields(opts) {
  const body = {};
  const quality = String(opts.quality || "").trim();
  if (quality && quality !== "auto") body.quality = quality;

  const background = String(opts.background || "").trim();
  if (background && background !== "auto") body.background = background;

  const outputFormat = String(opts.outputFormat || "").trim();
  if (outputFormat && outputFormat !== "png") body.output_format = outputFormat;

  const moderation = String(opts.moderation || "").trim();
  if (moderation && moderation !== "auto") body.moderation = moderation;

  if (
    typeof opts.compression === "number" &&
    Number.isFinite(opts.compression) &&
    ["jpeg", "webp"].includes(outputFormat)
  ) {
    body.output_compression = Math.max(0, Math.min(100, Math.round(opts.compression)));
  }

  if (opts.sendSeed && Number.isFinite(Number(opts.seed))) {
    body.seed = Math.trunc(Number(opts.seed));
  }
  if (opts.sendNegative && String(opts.negativePrompt || "").trim()) {
    body.negative_prompt = String(opts.negativePrompt).trim();
  }
  return body;
}

function parsePayload(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function errorMessage(payload, text) {
  return (
    payload?.error?.message ||
    payload?.message ||
    (text ? String(text).slice(0, 300) : "unknown error")
  );
}

function assertHttpOk(res, baseUrl) {
  const text = res.body.toString("utf8");
  const payload = parsePayload(text);
  if (res.statusCode >= 200 && res.statusCode < 300) return { payload, text };
  if (!payload) {
    throw new ImageGenError(
      `生图接口返回非 JSON（HTTP ${res.statusCode}）：${text.slice(0, 200)}`,
      { status: res.statusCode },
    );
  }
  const message = errorMessage(payload, text);
  if (res.statusCode === 401 || res.statusCode === 403) {
    const host = normalizeBaseUrl(baseUrl);
    const other = /agnes-ai\.cn/i.test(host)
      ? "https://apihub.agnes-ai.com/v1"
      : /agnes-ai\.com/i.test(host)
        ? "https://api.agnes-ai.cn/v1"
        : null;
    throw new ImageGenError(
      `鉴权失败（HTTP ${res.statusCode}）：${message}` +
        (other
          ? `\n提示：Agnes 国内站与国际站是两套独立 Key。当前用的是 ${host}，如果这个 Key 属于另一家，请把 API 地址换成 ${other} 再试。`
          : "\n提示：请检查 API Key 是否正确、是否属于当前 API 地址对应的服务。"),
      { status: res.statusCode, taskId: payload?.task_id },
    );
  }
  throw new ImageGenError(`生图失败（HTTP ${res.statusCode}）：${message}`, {
    status: res.statusCode,
    taskId: payload?.task_id,
  });
}

function parseGenerationPayload(payload) {
  const items = Array.isArray(payload?.data) ? payload.data : [];
  if (!items.length) {
    throw new ImageGenError("生图接口没有返回图片", { taskId: payload?.task_id });
  }
  const sources = [];
  let revisedPrompt = null;
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.url === "string" && /^https?:\/\//i.test(item.url)) {
      sources.push({ kind: "url", value: item.url });
    } else if (typeof item.b64_json === "string" && item.b64_json.trim()) {
      sources.push({ kind: "b64", value: item.b64_json.trim() });
    }
    if (!revisedPrompt && typeof item.revised_prompt === "string" && item.revised_prompt) {
      revisedPrompt = item.revised_prompt;
    }
  }
  if (!sources.length) {
    throw new ImageGenError(
      "生图接口返回了空结果：既没有 url 也没有 b64_json（上游可能只回了 task_id）",
      { taskId: payload?.task_id },
    );
  }
  return { sources, revisedPrompt, taskId: payload?.task_id };
}

async function requestGeneration(opts) {
  const token = normalizeToken(opts.apiKey);
  if (!token && !opts.request) throw new ImageGenError("未配置 API Key");
  const prompt = String(opts.prompt || "").trim();
  if (!prompt) throw new ImageGenError("prompt 不能为空");
  const model = String(opts.model || "").trim();
  if (!model) throw new ImageGenError("未配置生图模型");
  const size = String(opts.size || "").trim();
  if (size && !SIZE_PATTERN.test(size)) {
    throw new ImageGenError(`尺寸格式不对：${size}，应为「宽x高」或 auto`);
  }

  const body = {
    model,
    prompt,
    ...buildOptionalFields(opts),
  };
  requestCountField(body, opts);
  if (size) body.size = size;
  if (Array.isArray(opts.imageDataUrls) && opts.imageDataUrls.length) {
    body.image = opts.imageDataUrls.length === 1 ? opts.imageDataUrls[0] : opts.imageDataUrls;
  } else if (opts.imageDataUrl) {
    body.image = opts.imageDataUrl;
  }

  let res;
  try {
    if (opts.request) {
      // provider 模式：宿主注入鉴权与 base URL，插件只给相对路径。
      res = await opts.request({
        method: "POST",
        path: "/images/generations",
        body: Buffer.from(JSON.stringify(body), "utf8"),
        contentType: "application/json",
        timeoutMs: opts.timeoutMs || 120000,
        maxBytes: MAX_RESPONSE_BYTES,
        signal: opts.signal,
      });
    } else {
      res = await http.postPublicJson(imagesEndpoint(opts.baseUrl), {
        headers: {
          ...authHeaders(token, opts.headers),
          "Content-Type": "application/json",
        },
        body,
        timeoutMs: opts.timeoutMs || 120000,
        maxBytes: MAX_RESPONSE_BYTES,
        signal: opts.signal,
      });
    }
  } catch (error) {
    if (error instanceof http.HttpError) {
      throw new ImageGenError(`请求生图接口失败：${error.message}`);
    }
    throw error;
  }
  const { payload } = assertHttpOk(res, opts.baseUrl);
  return parseGenerationPayload(payload);
}

async function requestEdit(opts) {
  const token = normalizeToken(opts.apiKey);
  if (!token && !opts.request) throw new ImageGenError("未配置 API Key");
  const prompt = String(opts.prompt || "").trim();
  if (!prompt) throw new ImageGenError("prompt 不能为空");
  const model = String(opts.model || "").trim();
  if (!model) throw new ImageGenError("未配置生图模型");
  const references = Array.isArray(opts.referenceBuffers) && opts.referenceBuffers.length
    ? opts.referenceBuffers.map((buffer, index) => ({
        buffer,
        mediaType: opts.referenceMediaTypes?.[index] || null,
      }))
    : opts.referenceBuffer
      ? [{ buffer: opts.referenceBuffer, mediaType: opts.referenceMediaType || null }]
      : [];
  if (!references.length) throw new ImageGenError("图生图缺少参考图");
  const size = String(opts.size || "").trim();
  if (size && !SIZE_PATTERN.test(size)) {
    throw new ImageGenError(`尺寸格式不对：${size}，应为「宽x高」或 auto`);
  }

  const fields = {
    model,
    prompt,
    ...buildOptionalFields(opts),
  };
  requestCountField(fields, opts);
  if (size) fields.size = size;

  const mask = Buffer.isBuffer(opts.maskBuffer) && opts.maskBuffer.length
    ? opts.maskBuffer
    : null;
  // mask 只作用于第一张底图，按标准 OpenAI 语义传单个 image 字段。
  const multiReference = references.length > 1 && !mask;
  const files = references.slice(0, mask ? 1 : references.length).map((reference, index) => {
    const sniffed = sniffImage(reference.buffer);
    return {
      field: multiReference ? "image[]" : "image",
      filename: multiReference
        ? `reference-${index + 1}.${sniffed?.ext || "png"}`
        : `reference.${sniffed?.ext || "png"}`,
      contentType: sniffed?.mime || reference.mediaType || "image/png",
      buffer: reference.buffer,
    };
  });
  if (mask) {
    files.push({
      field: "mask",
      filename: "mask.png",
      contentType: "image/png",
      buffer: mask,
    });
  }
  const { body, contentType } = buildMultipart(fields, files);

  let res;
  try {
    if (opts.request) {
      res = await opts.request({
        method: "POST",
        path: "/images/edits",
        body,
        contentType,
        timeoutMs: opts.timeoutMs || 120000,
        maxBytes: MAX_RESPONSE_BYTES,
        signal: opts.signal,
      });
    } else {
      res = await http.postPublicBuffer(editsEndpoint(opts.baseUrl), {
        headers: {
          ...authHeaders(token, opts.headers),
          "Content-Type": contentType,
        },
        body,
        timeoutMs: opts.timeoutMs || 120000,
        maxBytes: MAX_RESPONSE_BYTES,
        signal: opts.signal,
      });
    }
  } catch (error) {
    if (error instanceof http.HttpError) {
      throw new ImageGenError(`请求图生图接口失败：${error.message}`);
    }
    throw error;
  }
  const { payload } = assertHttpOk(res, opts.baseUrl);
  return parseGenerationPayload(payload);
}

async function fetchImageBytes(source, options = {}) {
  if (source.kind === "b64") {
    return Buffer.from(source.value, "base64");
  }
  const res = await http.getPublicUrl(source.value, {
    headers: {
      Accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8",
    },
    timeoutMs: options.timeoutMs || 60000,
    maxBytes: MAX_IMAGE_BYTES,
    signal: options.signal,
  });
  if (res.statusCode !== 200) {
    throw new ImageGenError(`下载生成图失败：HTTP ${res.statusCode}`);
  }
  return res.body;
}

/**
 * 统一生成入口。
 *
 * @returns {Promise<{ images: Array<{buffer: Buffer, mediaType: string, ext: string, revisedPrompt: string|null}>, revisedPrompt: string|null, transport: string, taskId?: string }>}
 */
async function generate(opts, hooks = {}) {
  const hasMask = Buffer.isBuffer(opts.maskBuffer) && opts.maskBuffer.length > 0;
  const mode = opts.mode === "image" || hasMask ? "image" : "text";
  const onProgress = typeof hooks.onProgress === "function" ? hooks.onProgress : () => {};
  const timeoutMs = opts.timeoutMs || 120000;

  onProgress({ stage: "requesting", message: mode === "image" ? "正在提交图生图请求" : "正在提交生图请求" });

  let result;
  let transport = "generations";
  if (mode === "text") {
    result = await requestGeneration({ ...opts, timeoutMs });
  } else if (hasMask) {
    // mask 只存在于 /images/edits，不能回退 generations.image。
    result = await requestEdit({ ...opts, timeoutMs });
    transport = "edits";
  } else if (opts.i2iTransport === "generations-image") {
    const dataUrls = Array.isArray(opts.referenceDataUrls) && opts.referenceDataUrls.length
      ? opts.referenceDataUrls
      : opts.referenceDataUrl
        ? [opts.referenceDataUrl]
        : [];
    if (!dataUrls.length) throw new ImageGenError("图生图缺少参考图");
    result = await requestGeneration({
      ...opts,
      timeoutMs,
      imageDataUrls: dataUrls,
    });
    transport = "generations-image";
  } else {
    try {
      result = await requestEdit({ ...opts, timeoutMs });
      transport = "edits";
    } catch (error) {
      const status = error?.detail?.status;
      const canFallback =
        opts.i2iTransport === "auto" && [404, 405, 501].includes(Number(status));
      if (!canFallback) throw error;
      const dataUrls = Array.isArray(opts.referenceDataUrls) && opts.referenceDataUrls.length
        ? opts.referenceDataUrls
        : opts.referenceDataUrl
          ? [opts.referenceDataUrl]
          : [];
      if (!dataUrls.length) throw error;
      onProgress({ stage: "requesting", message: "上游不支持 /images/edits，回退到 generations.image" });
      result = await requestGeneration({
        ...opts,
        timeoutMs,
        imageDataUrls: dataUrls,
      });
      transport = "generations-image";
    }
  }

  const images = [];
  const warnings = [];
  for (let i = 0; i < result.sources.length; i++) {
    if (opts.signal?.aborted) throw new ImageGenError("已取消");
    onProgress({
      stage: "downloading",
      index: i + 1,
      total: result.sources.length,
      message: `正在下载第 ${i + 1}/${result.sources.length} 张`,
    });
    try {
      const buffer = await fetchImageBytes(result.sources[i], { timeoutMs, signal: opts.signal });
      const sniffed = sniffImage(buffer);
      if (!sniffed) throw new ImageGenError("下载到的内容不是图片");
      images.push({
        buffer,
        mediaType: sniffed.mime,
        ext: sniffed.ext,
        revisedPrompt: result.revisedPrompt || null,
      });
    } catch (error) {
      if (opts.signal?.aborted) throw error;
      warnings.push({
        index: i,
        message: error?.message ? String(error.message) : String(error),
      });
    }
  }
  if (!images.length) {
    throw new ImageGenError(warnings[0]?.message || "生成图下载失败", {
      taskId: result.taskId,
    });
  }

  return {
    images,
    revisedPrompt: result.revisedPrompt || null,
    transport,
    taskId: result.taskId,
    warnings,
  };
}

async function listModels(opts = {}) {
  const token = normalizeToken(opts.apiKey);
  if (!token && !opts.request) throw new ImageGenError("未配置 API Key");
  const res = opts.request
    ? await opts.request({
        method: "GET",
        path: "/models",
        timeoutMs: opts.timeoutMs || 15000,
        maxBytes: 4 * 1024 * 1024,
        signal: opts.signal,
      })
    : await http.getPublicUrl(modelsEndpoint(opts.baseUrl), {
        headers: authHeaders(token, opts.headers),
        timeoutMs: opts.timeoutMs || 15000,
        maxBytes: 4 * 1024 * 1024,
        signal: opts.signal,
      });
  const text = res.body.toString("utf8");
  const payload = parsePayload(text);
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new ImageGenError(
      `获取模型列表失败（HTTP ${res.statusCode}）：${errorMessage(payload, text)}`,
      { status: res.statusCode },
    );
  }
  const items = Array.isArray(payload?.data)
    ? payload.data
    : Array.isArray(payload)
      ? payload
      : [];
  const models = items
    .map((item) => (typeof item === "string" ? item : item?.id || item?.name))
    .filter((item) => typeof item === "string" && item.trim())
    .map((item) => item.trim());
  return { models: Array.from(new Set(models)) };
}

async function testConnection(opts = {}) {
  const started = Date.now();
  const result = await listModels(opts);
  return {
    ok: true,
    latencyMs: Date.now() - started,
    modelCount: result.models.length,
    models: result.models.slice(0, 50),
  };
}

module.exports = {
  ImageGenError,
  capabilities,
  normalizeBaseUrl,
  imagesEndpoint,
  editsEndpoint,
  modelsEndpoint,
  normalizeToken,
  generate,
  requestGeneration,
  requestEdit,
  listModels,
  testConnection,
  fetchImageBytes,
};
