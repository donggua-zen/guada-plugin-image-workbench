"use strict";

/**
 * 阿里云百炼 DashScope 图像协议适配器。
 *
 * Qwen-Image 系列同时提供 OpenAI 兼容与 DashScope 原生协议：
 * - qwen-image-2.0 只能走 DashScope 原生同步；
 * - qwen-image-3.0 / 2.1 支持原生同步与异步（本适配器默认走异步，避免长时间占用连接）；
 * - 局部重绘没有独立 mask 字段，qwen-image-2.1 通过“原图 + 黑白蒙版”两张图输入。
 */

const http = require("../http");
const { ImageGenError, fetchImageBytes } = require("./openai-images");
const { sniffImage } = require("../image-meta");

const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
const MAX_IMAGE_BYTES = 64 * 1024 * 1024;
const DEFAULT_ASYNC_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 1500;
const MIN_OUTPUT_AREA = 512 * 512;
const MAX_OUTPUT_AREA = 2048 * 2048;

const BASE_CAPABILITIES = {
  modes: ["text", "image"],
  maxCount: 4,
  ratios: ["1:1", "4:3", "16:9", "3:4", "9:16"],
  sizes: {
    "1:1": [1024, 1024],
    "4:3": [1152, 864],
    "16:9": [1280, 720],
    "3:4": [864, 1152],
    "9:16": [720, 1280],
  },
  resolutions: ["1K", "2K"],
  params: {
    quality: ["auto"],
    background: ["auto"],
    outputFormat: ["png"],
    compression: false,
    moderation: ["auto"],
    seed: true,
    negativePrompt: false,
  },
};

function normalizeBaseUrl(baseUrl) {
  const value = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!value) throw new ImageGenError("未配置 API 地址");
  return value;
}

/** 兼容用户填写根域名、compatible-mode/v1 或 /api/v1。 */
function normalizeRoot(baseUrl) {
  return normalizeBaseUrl(baseUrl)
    .replace(/\/compatible-mode\/v1$/i, "")
    .replace(/\/api\/v1$/i, "");
}

function syncEndpoint(baseUrl) {
  return `${normalizeRoot(baseUrl)}/api/v1/services/aigc/multimodal-generation/generation`;
}

function asyncEndpoint(baseUrl) {
  return `${normalizeRoot(baseUrl)}/api/v1/services/aigc/image-generation/generation`;
}

function taskEndpoint(baseUrl, taskId) {
  return `${normalizeRoot(baseUrl)}/api/v1/tasks/${encodeURIComponent(String(taskId))}`;
}

function cancelEndpoint(baseUrl, taskId) {
  return `${taskEndpoint(baseUrl, taskId)}/cancel`;
}

function modelsEndpoint(baseUrl) {
  return `${normalizeRoot(baseUrl)}/compatible-mode/v1/models`;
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

function modelProfile(model) {
  const id = String(model || "").trim().toLowerCase();
  if (!id) {
    return {
      family: "",
      supported: true,
      maxReferences: 3,
      mask: false,
      negativePrompt: true,
      async: true,
    };
  }
  if (id.startsWith("qwen-image-2.1")) {
    return {
      family: "qwen-image-2.1",
      supported: true,
      maxReferences: 10,
      mask: true,
      negativePrompt: false,
      async: true,
    };
  }
  if (id.startsWith("qwen-image-3.0")) {
    return {
      family: "qwen-image-3.0",
      supported: true,
      maxReferences: 3,
      mask: false,
      negativePrompt: true,
      async: true,
    };
  }
  if (id.startsWith("qwen-image-2.0")) {
    return {
      family: "qwen-image-2.0",
      supported: true,
      maxReferences: 3,
      mask: false,
      negativePrompt: true,
      async: false,
    };
  }
  if (id === "qwen-image" || id.startsWith("qwen-image-")) {
    return {
      family: "qwen-image",
      supported: true,
      maxReferences: 1,
      mask: false,
      negativePrompt: false,
      async: false,
    };
  }
  return {
    family: "",
    supported: false,
    maxReferences: 1,
    mask: false,
    negativePrompt: false,
    async: false,
  };
}

function capabilities(options = {}) {
  const model =
    typeof options === "string" ? options : String(options?.model || "");
  const profile = modelProfile(model);
  return {
    ...BASE_CAPABILITIES,
    sizes: { ...BASE_CAPABILITIES.sizes },
    mask: profile.mask,
    maskFormat: profile.mask ? "binary" : "alpha",
    maxReferences: profile.maxReferences,
    params: {
      ...BASE_CAPABILITIES.params,
      negativePrompt: profile.negativePrompt,
    },
  };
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
    payload?.output?.message ||
    (text ? String(text).slice(0, 300) : "unknown error")
  );
}

function errorCode(payload) {
  return String(
    payload?.error?.code || payload?.code || payload?.output?.code || "",
  ).trim();
}

function assertHttpOk(res, action) {
  const text = res.body.toString("utf8");
  const payload = parsePayload(text);
  if (res.statusCode >= 200 && res.statusCode < 300) {
    if (payload && errorCode(payload) && !payload.output && !payload.data) {
      throw new ImageGenError(
        `DashScope ${action}失败：${errorCode(payload)} ${errorMessage(payload, text)}`,
        { status: res.statusCode },
      );
    }
    if (!payload) {
      throw new ImageGenError(`DashScope ${action}返回非 JSON（HTTP ${res.statusCode}）`, {
        status: res.statusCode,
      });
    }
    return payload;
  }
  if (!payload) {
    throw new ImageGenError(
      `DashScope ${action}返回非 JSON（HTTP ${res.statusCode}）：${text.slice(0, 200)}`,
      { status: res.statusCode },
    );
  }
  const code = errorCode(payload);
  const message = errorMessage(payload, text);
  if (res.statusCode === 401 || res.statusCode === 403) {
    throw new ImageGenError(
      `鉴权失败（HTTP ${res.statusCode}）：${message}\n提示：请检查 API Key 是否正确，以及 Key、模型与地域是否匹配。`,
      { status: res.statusCode },
    );
  }
  throw new ImageGenError(
    `DashScope ${action}失败（HTTP ${res.statusCode}${code ? `，${code}` : ""}）：${message}`,
    { status: res.statusCode },
  );
}

function requestHeaders(opts, extra = {}) {
  const token = normalizeToken(opts.apiKey);
  if (!token && !opts.request) throw new ImageGenError("未配置 API Key");
  const headers = {
    ...(opts.headers || {}),
    ...extra,
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (!headers.Accept) headers.Accept = "application/json";
  return headers;
}

async function requestJson(opts, request) {
  const {
    method = "GET",
    url,
    path,
    body,
    headers = {},
    timeoutMs = 120000,
    maxBytes = MAX_RESPONSE_BYTES,
    signal,
  } = request;
  try {
    if (opts.request) {
      const res = await opts.request({
        method,
        path,
        ...(body === undefined
          ? {}
          : {
              body: Buffer.from(JSON.stringify(body), "utf8"),
              contentType: "application/json",
            }),
        headers,
        timeoutMs,
        maxBytes,
        signal,
      });
      const raw = Buffer.isBuffer(res?.body)
        ? res.body
        : Buffer.from(res?.body || "");
      return {
        statusCode: Number(res?.statusCode) || 0,
        headers: res?.headers || {},
        body: raw,
      };
    }
    if (method === "GET") {
      return await http.getPublicUrl(url, {
        headers,
        timeoutMs,
        maxBytes,
        signal,
      });
    }
    return await http.postPublicJson(url, {
      headers,
      body,
      timeoutMs,
      maxBytes,
      signal,
    });
  } catch (error) {
    if (error instanceof ImageGenError) throw error;
    if (error instanceof http.HttpError) {
      throw new ImageGenError(`请求 DashScope 接口失败：${error.message}`);
    }
    throw error;
  }
}

function toSource(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  const dataMatch = /^data:([^;,]+)?(;base64)?,(.*)$/is.exec(text);
  if (dataMatch && dataMatch[2]) {
    const base64 = dataMatch[3].replace(/\s+/g, "");
    return base64 ? { kind: "b64", value: base64 } : null;
  }
  if (/^https?:\/\//i.test(text)) return { kind: "url", value: text };
  return null;
}

function parseOutput(output, fallbackMessage) {
  const sources = [];
  const warnings = [];
  const pushMessage = (item) => {
    const message = String(item?.message || "").trim();
    const code = String(item?.code || "").trim();
    if (code || message) {
      warnings.push({
        index: sources.length + warnings.length,
        message: code && message ? `${code}: ${message}` : code || message,
      });
    }
  };
  const choices = Array.isArray(output?.choices) ? output.choices : [];
  for (const choice of choices) {
    const content = choice?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (!part || typeof part !== "object") continue;
      const candidate =
        typeof part.image === "string"
          ? part.image
          : part.type === "image" && typeof part.url === "string"
            ? part.url
            : "";
      if (candidate) {
        const source = toSource(candidate);
        if (source) {
          sources.push(source);
          continue;
        }
      }
      pushMessage(part);
    }
  }
  if (!sources.length) {
    const results = Array.isArray(output?.results) ? output.results : [];
    for (const item of results) {
      if (!item || typeof item !== "object") continue;
      const candidate =
        typeof item.url === "string"
          ? item.url
          : typeof item.b64_json === "string"
            ? item.b64_json
            : "";
      if (candidate) {
        const source =
          typeof item.b64_json === "string"
            ? { kind: "b64", value: item.b64_json.trim() }
            : toSource(candidate);
        if (source) {
          sources.push(source);
          continue;
        }
      }
      pushMessage(item);
    }
  }
  if (!sources.length) {
    const detail = errorMessage(output, "") || fallbackMessage || "上游没有返回图片";
    throw new ImageGenError(`DashScope 没有返回图片：${detail}`, {
      taskId: output?.task_id || null,
    });
  }
  return { sources, warnings };
}

function parseDashScopeSize(value) {
  const text = String(value || "").trim();
  if (!text || text === "auto") return "";
  const match = /^(\d{2,5})x(\d{2,5})$/i.exec(text);
  if (!match) {
    throw new ImageGenError(`尺寸格式不对：${text}，应为「宽x高」或 auto`);
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (
    !width ||
    !height ||
    width * height < MIN_OUTPUT_AREA ||
    width * height > MAX_OUTPUT_AREA
  ) {
    throw new ImageGenError(
      `阿里云百炼输出总像素需在 512×512 至 2048×2048 之间（当前 ${width}×${height}）`,
    );
  }
  const ratio = Math.max(width, height) / Math.min(width, height);
  if (ratio > 8.001) {
    throw new ImageGenError(`阿里云百炼输出宽高比不能超过 8:1（当前 ${width}×${height}）`);
  }
  return `${width}*${height}`;
}

function buildRequestBody(opts) {
  const model = String(opts.model || "").trim();
  if (!model) throw new ImageGenError("未配置生图模型");
  const profile = modelProfile(model);
  if (!profile.supported) {
    throw new ImageGenError(
      `当前 DashScope 协议仅支持 qwen-image 系列模型（收到：${model}）`,
    );
  }
  const prompt = String(opts.prompt || "").trim();
  if (!prompt) throw new ImageGenError("prompt 不能为空");
  const references = Array.isArray(opts.referenceDataUrls) && opts.referenceDataUrls.length
    ? opts.referenceDataUrls.filter((item) => typeof item === "string" && item)
    : opts.referenceDataUrl
      ? [opts.referenceDataUrl]
      : [];
  if (references.length > profile.maxReferences) {
    throw new ImageGenError(
      `模型 ${model} 最多支持 ${profile.maxReferences} 张参考图`,
    );
  }
  const images = references.slice();
  let finalPrompt = prompt;
  const hasMask = Buffer.isBuffer(opts.maskBuffer) && opts.maskBuffer.length > 0;
  if (hasMask) {
    if (!profile.mask) {
      throw new ImageGenError(`模型 ${model} 不支持局部重绘`);
    }
    if (!images.length) throw new ImageGenError("局部重绘缺少底图");
    images.length = 1;
    images.push(`data:image/png;base64,${opts.maskBuffer.toString("base64")}`);
    finalPrompt =
      "图1是原图，图2是黑白蒙版（白色区域需要修改，黑色区域保持不变）。" +
      `请只在白色区域内编辑：${prompt}`;
  }
  const content = [
    ...images.map((image) => ({ image })),
    { text: finalPrompt },
  ];
  const count = Math.max(1, Math.min(6, Number(opts.count) || 1));
  const parameters = { n: count, watermark: false };
  const size = parseDashScopeSize(opts.size);
  if (size) parameters.size = size;
  if (opts.sendSeed && Number.isFinite(Number(opts.seed))) {
    parameters.seed = Math.trunc(Number(opts.seed));
  }
  if (
    profile.negativePrompt &&
    opts.sendNegative &&
    String(opts.negativePrompt || "").trim()
  ) {
    parameters.negative_prompt = String(opts.negativePrompt).trim();
  }
  return {
    model,
    input: {
      messages: [
        {
          role: "user",
          content,
        },
      ],
    },
    parameters,
  };
}

function abortError() {
  const error = new Error("已取消");
  error.name = "AbortError";
  return error;
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const onAbort = () => finish();
    const timer = setTimeout(finish, ms);
    if (signal) {
      if (signal.aborted) finish();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

function taskFailure(output, payload, taskId) {
  const code =
    String(output?.code || payload?.code || payload?.error?.code || "").trim();
  const message =
    String(
      output?.message ||
        payload?.message ||
        payload?.error?.message ||
        "任务执行失败",
    ).trim();
  return new ImageGenError(
    `DashScope 任务失败${code ? `（${code}）` : ""}：${message}`,
    { taskId },
  );
}

async function createAsyncTask(opts, body, timeoutMs) {
  const headers = requestHeaders(opts, {
    "Content-Type": "application/json",
    "X-DashScope-Async": "enable",
  });
  const res = await requestJson(opts, {
    method: "POST",
    url: asyncEndpoint(opts.baseUrl),
    path: "/api/v1/services/aigc/image-generation/generation",
    body,
    headers,
    timeoutMs,
    signal: opts.signal,
  });
  return assertHttpOk(res, "创建异步任务");
}

async function fetchTask(opts, taskId, timeoutMs) {
  const headers = requestHeaders(opts);
  const res = await requestJson(opts, {
    method: "GET",
    url: taskEndpoint(opts.baseUrl, taskId),
    path: `/api/v1/tasks/${encodeURIComponent(String(taskId))}`,
    headers,
    timeoutMs,
    maxBytes: 4 * 1024 * 1024,
    signal: opts.signal,
  });
  return assertHttpOk(res, "查询任务");
}

async function cancelTask(opts, taskId) {
  try {
    const headers = requestHeaders(opts);
    await requestJson(opts, {
      method: "POST",
      url: cancelEndpoint(opts.baseUrl, taskId),
      path: `/api/v1/tasks/${encodeURIComponent(String(taskId))}/cancel`,
      headers,
      timeoutMs: 5000,
      maxBytes: 1024 * 1024,
    });
  } catch {
    // 取消仅支持 PENDING 状态；失败不阻断本地取消
  }
}

async function requestSync(opts, body, timeoutMs) {
  const headers = requestHeaders(opts, { "Content-Type": "application/json" });
  const res = await requestJson(opts, {
    method: "POST",
    url: syncEndpoint(opts.baseUrl),
    path: "/api/v1/services/aigc/multimodal-generation/generation",
    body,
    headers,
    timeoutMs,
    signal: opts.signal,
  });
  const payload = assertHttpOk(res, "生图");
  return jsonFromTaskPayload(payload);
}

function jsonFromTaskPayload(payload) {
  const output = payload?.output;
  if (!output) {
    throw new ImageGenError("DashScope 响应缺少 output", {
      taskId: payload?.output?.task_id || null,
    });
  }
  const parsed = parseOutput(output, payload?.message || "");
  return {
    ...parsed,
    taskId: output.task_id || null,
  };
}

async function downloadSources(sources, opts, hooks, transport, taskId, initialWarnings = []) {
  const onProgress = typeof hooks.onProgress === "function" ? hooks.onProgress : () => {};
  const images = [];
  const warnings = initialWarnings.slice();
  const timeoutMs = opts.timeoutMs || 120000;
  for (let index = 0; index < sources.length; index += 1) {
    if (opts.signal?.aborted) throw abortError();
    onProgress({
      stage: "downloading",
      index: index + 1,
      total: sources.length,
      message: `正在下载第 ${index + 1}/${sources.length} 张`,
    });
    try {
      const buffer = await fetchImageBytes(sources[index], {
        timeoutMs: Math.min(120000, Math.max(15000, timeoutMs)),
        signal: opts.signal,
      });
      if (opts.signal?.aborted) throw abortError();
      const sniffed = sniffImage(buffer);
      if (!sniffed) throw new ImageGenError("下载到的内容不是图片");
      images.push({
        buffer,
        mediaType: sniffed.mime,
        ext: sniffed.ext,
        revisedPrompt: null,
      });
    } catch (error) {
      if (opts.signal?.aborted || error?.name === "AbortError") throw abortError();
      warnings.push({
        index,
        message: error?.message ? String(error.message) : String(error),
      });
    }
  }
  if (!images.length) {
    throw new ImageGenError(warnings[0]?.message || "生成图下载失败", { taskId });
  }
  return {
    images,
    revisedPrompt: null,
    transport,
    taskId,
    warnings,
  };
}

async function generate(opts, hooks = {}) {
  const onProgress = typeof hooks.onProgress === "function" ? hooks.onProgress : () => {};
  const model = String(opts.model || "").trim();
  if (!String(opts.apiKey || "").trim() && !opts.request) {
    throw new ImageGenError("未配置 API Key");
  }
  const body = buildRequestBody(opts);
  const profile = modelProfile(model);
  const timeoutMs = opts.timeoutMs || 120000;

  if (!profile.async) {
    onProgress({ stage: "requesting", message: "正在请求阿里云百炼生图" });
    const result = await requestSync(opts, body, timeoutMs);
    return downloadSources(
      result.sources,
      opts,
      hooks,
      "dashscope-sync",
      result.taskId,
      result.warnings,
    );
  }

  onProgress({ stage: "requesting", message: "正在提交阿里云百炼异步任务" });
  const created = await createAsyncTask(opts, body, timeoutMs);
  const createdOutput = created?.output || {};
  const createdTaskId = String(createdOutput.task_id || "").trim();
  if (!createdTaskId) {
    // 少数情况下可能直接返回结果
    if (Array.isArray(createdOutput.choices) && createdOutput.choices.length) {
      const result = jsonFromTaskPayload(created);
      return downloadSources(
        result.sources,
        opts,
        hooks,
        "dashscope-async",
        result.taskId,
        result.warnings,
      );
    }
    throw new ImageGenError("DashScope 异步任务没有返回 task_id");
  }

  let lastStatus = String(createdOutput.task_status || "PENDING").toUpperCase();
  onProgress({
    stage: "queued",
    taskId: createdTaskId,
    message: "任务已提交，等待生成",
  });

  const pollIntervalMs = Math.max(
    10,
    Number(opts.pollIntervalMs) || DEFAULT_POLL_INTERVAL_MS,
  );
  const asyncTimeoutMs = Math.max(
    100,
    Number(opts.asyncTimeoutMs) || DEFAULT_ASYNC_TIMEOUT_MS,
  );
  const deadline = Date.now() + asyncTimeoutMs;
  let finalOutput = null;

  while (!finalOutput) {
    if (opts.signal?.aborted) {
      await cancelTask(opts, createdTaskId);
      throw abortError();
    }
    if (Date.now() >= deadline) {
      throw new ImageGenError(
        `DashScope 任务等待超时（task_id：${createdTaskId}）`,
        { taskId: createdTaskId },
      );
    }
    await sleep(pollIntervalMs, opts.signal);
    if (opts.signal?.aborted) {
      await cancelTask(opts, createdTaskId);
      throw abortError();
    }
    let payload;
    try {
      payload = await fetchTask(
        opts,
        createdTaskId,
        Math.min(30000, Math.max(5000, timeoutMs)),
      );
    } catch (error) {
      if (opts.signal?.aborted) {
        await cancelTask(opts, createdTaskId);
        throw abortError();
      }
      const status = Number(error?.detail?.status);
      if (status === 401 || status === 403) throw error;
      if (status >= 400 && status < 500 && status !== 429) throw error;
      // 查询接口的临时网络错误/限流不重建任务，继续轮询直到超时
      onProgress({
        stage: "requesting",
        taskId: createdTaskId,
        message: "查询任务状态暂时失败，继续等待",
      });
      continue;
    }
    const output = payload?.output;
    if (!output) {
      throw new ImageGenError("DashScope 任务查询没有返回 output", {
        taskId: createdTaskId,
      });
    }
    const status = String(output.task_status || "").toUpperCase();
    if (status === "SUCCEEDED") {
      finalOutput = output;
      break;
    }
    if (status === "FAILED") {
      throw taskFailure(output, payload, createdTaskId);
    }
    if (status === "CANCELED") {
      const error = new Error("任务已取消");
      error.name = "AbortError";
      throw error;
    }
    if (status === "UNKNOWN") {
      throw new ImageGenError(
        `DashScope 任务不存在或状态未知（task_id：${createdTaskId}）`,
        { taskId: createdTaskId },
      );
    }
    const nextStatus = status || "PENDING";
    if (nextStatus !== lastStatus) {
      lastStatus = nextStatus;
      onProgress({
        stage: nextStatus === "PENDING" ? "queued" : "requesting",
        taskId: createdTaskId,
        message: nextStatus === "PENDING" ? "任务排队中" : "任务生成中",
      });
    }
  }

  const parsed = parseOutput(finalOutput, "任务执行失败");
  return downloadSources(
    parsed.sources,
    opts,
    hooks,
    "dashscope-async",
    createdTaskId,
    parsed.warnings,
  );
}

async function listModels(opts = {}) {
  const token = normalizeToken(opts.apiKey);
  if (!token && !opts.request) throw new ImageGenError("未配置 API Key");
  const headers = token ? authHeaders(token) : opts.headers || {};
  const res = await requestJson(opts, {
    method: "GET",
    url: modelsEndpoint(opts.baseUrl),
    path: "/compatible-mode/v1/models",
    headers,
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
  const models = Array.from(
    new Set(
      items
        .map((item) => (typeof item === "string" ? item : item?.id || item?.name))
        .filter((item) => typeof item === "string" && item.trim())
        .map((item) => item.trim()),
    ),
  );
  return { models };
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
  modelProfile,
  normalizeRoot,
  syncEndpoint,
  asyncEndpoint,
  taskEndpoint,
  cancelEndpoint,
  modelsEndpoint,
  buildRequestBody,
  generate,
  listModels,
  testConnection,
};
