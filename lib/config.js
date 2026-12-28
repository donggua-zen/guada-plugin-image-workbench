"use strict";

/**
 * 插件配置归一化。
 *
 * 供应商是独立实体：
 * - host：引用宿主供应商凭据，插件只保存可选地址覆盖；
 * - manual：插件保存独立名称、地址和 Key。
 *
 * 图像模型条目只引用供应商配置 id，不再重复保存 mode/providerId。
 */

const MIN_TIMEOUT_SEC = 30;
const MAX_TIMEOUT_SEC = 600;
const DEFAULT_MAX_CONCURRENCY = 4;
const MAX_REFERENCES = 10;
const IMAGE_PROTOCOLS = ["openai-images", "dashscope-images"];
const DEFAULT_IMAGE_PROTOCOL = "openai-images";
const MIN_MAX_CONCURRENCY = 1;
const MAX_MAX_CONCURRENCY = 16;
const DEFAULT_BATCH_SIZE = 1;
const MIN_BATCH_SIZE = 1;
const MAX_BATCH_SIZE = 4;
const DEFAULT_CHAT_TOOL_PROMPT =
  "Generate an image for the user when they ask for one. Keep the image prompt faithful to the user's intent and do not add unrelated elements.";
/** 模板市场 index.json 的默认地址（jsDelivr；拉取失败会自动试 raw.githubusercontent 镜像） */
const DEFAULT_TEMPLATE_MARKET_URL =
  "https://cdn.jsdelivr.net/gh/donggua-zen/image-prompt-templates@main/index.json";

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function normalizeBaseUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function normalizeImageProtocol(value) {
  const text = String(value || "").trim();
  return IMAGE_PROTOCOLS.includes(text) ? text : DEFAULT_IMAGE_PROTOCOL;
}

function normalizeProvider(raw) {
  if (!raw || typeof raw !== "object") return null;
  const kind = raw.kind === "host" ? "host" : raw.kind === "manual" ? "manual" : "";
  if (!kind) return null;

  if (kind === "host") {
    const hostProviderId = String(raw.hostProviderId || "").trim();
    const id = String(raw.id || "").trim();
    if (!hostProviderId || !id.startsWith("host:")) return null;
    return {
      id,
      kind,
      protocol: DEFAULT_IMAGE_PROTOCOL,
      hostProviderId,
      name: String(raw.name || "").trim(),
      baseUrl: normalizeBaseUrl(raw.baseUrl),
    };
  }

  const id = String(raw.id || "").trim();
  if (!id.startsWith("manual:")) return null;
  const baseUrl = normalizeBaseUrl(raw.baseUrl);
  if (!baseUrl) return null;
  const apiKey = String(raw.apiKey || "").trim();
  return {
    id,
    kind,
    protocol: normalizeImageProtocol(raw.protocol),
    name: String(raw.name || "").trim() || "手动供应商",
    baseUrl,
    ...(apiKey ? { apiKey } : {}),
  };
}

function normalizeProviders(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const list = [];
  for (const item of raw) {
    const provider = normalizeProvider(item);
    if (!provider || seen.has(provider.id)) continue;
    seen.add(provider.id);
    list.push(provider);
  }
  return list;
}

function normalizeModelEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const providerConfigId = String(raw.providerConfigId || "").trim();
  const model = String(raw.model || "").trim();
  if (!providerConfigId || !model) return null;
  return {
    id: `${providerConfigId}:${model}`,
    providerConfigId,
    model,
    maxReferences: clampInt(raw.maxReferences, 1, 1, MAX_REFERENCES),
  };
}

function normalizeImageModels(raw, providers) {
  if (!Array.isArray(raw)) return [];
  const filtered = Array.isArray(providers);
  const allowed = new Set(
    (filtered ? providers : []).map((provider) => provider.id),
  );
  const seen = new Set();
  const list = [];
  for (const item of raw) {
    const entry = normalizeModelEntry(item);
    if (!entry || seen.has(entry.id)) continue;
    if (filtered && !allowed.has(entry.providerConfigId)) continue;
    seen.add(entry.id);
    list.push(entry);
  }
  return list;
}

/**
 * 会话生图工具描述里不保留任何模型信息：
 * 模型由设置页固定，AI 既不能选择也不该知道是哪一个。
 */
function stripModelSentences(value) {
  const sentences = String(value || "")
    .split(/\n+/)
    .flatMap((line) => line.match(/[^。！？!?.;；]+[。！？!?.;；]*/g) || []);
  return sentences
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && !/模型/.test(sentence) && !/\bmodels?\b/i.test(sentence))
    .join(" ")
    .trim();
}

function normalizeChatToolPrompt(value) {
  return stripModelSentences(value) || DEFAULT_CHAT_TOOL_PROMPT;
}

function readConfig(raw) {
  const data = raw && typeof raw === "object" ? raw : {};
  const imageProviders = normalizeProviders(data.imageProviders);
  return {
    imageProviders,
    imageModels: normalizeImageModels(data.imageModels, imageProviders),
    defaultSize: String(data.defaultSize || "1024x1024").trim(),
    storageDir: String(data.storageDir || "").trim(),
    chatToolEnabled: data.chatToolEnabled === true,
    chatToolModelId: String(data.chatToolModelId || "").trim(),
    chatToolPrompt: normalizeChatToolPrompt(data.chatToolPrompt),
    timeoutSec: clampInt(data.timeoutSec, 120, MIN_TIMEOUT_SEC, MAX_TIMEOUT_SEC),
    i2iTransport: ["auto", "edits", "generations-image"].includes(data.i2iTransport)
      ? data.i2iTransport
      : "auto",
    maxConcurrency: clampInt(
      data.maxConcurrency,
      DEFAULT_MAX_CONCURRENCY,
      MIN_MAX_CONCURRENCY,
      MAX_MAX_CONCURRENCY,
    ),
    batchSize: clampInt(
      data.batchSize,
      DEFAULT_BATCH_SIZE,
      MIN_BATCH_SIZE,
      MAX_BATCH_SIZE,
    ),
    templateMarketUrl:
      String(data.templateMarketUrl || "").trim() || DEFAULT_TEMPLATE_MARKET_URL,
  };
}

/** 前端可读的供应商视图，绝不包含 apiKey。 */
function publicProviders(cfg, hostProviders = []) {
  const hostMap = new Map(
    (Array.isArray(hostProviders) ? hostProviders : []).map((provider) => [
      String(provider.id || ""),
      provider,
    ]),
  );
  return (cfg.imageProviders || []).map((provider) => {
    if (provider.kind === "host") {
      const host = hostMap.get(provider.hostProviderId);
      return {
        id: provider.id,
        kind: "host",
        protocol: DEFAULT_IMAGE_PROTOCOL,
        name: provider.name || host?.name || provider.hostProviderId,
        hostProviderId: provider.hostProviderId,
        baseUrl: provider.baseUrl || "",
        hasApiKey: Boolean(host?.hasCredentials),
        available: Boolean(host),
      };
    }
    return {
      id: provider.id,
      kind: "manual",
      protocol: normalizeImageProtocol(provider.protocol),
      name: provider.name,
      hostProviderId: "",
      baseUrl: provider.baseUrl,
      hasApiKey: Boolean(provider.apiKey),
      available: true,
    };
  });
}

/** 前端可读配置摘要：不包含任何供应商 Key。 */
function publicConfig(cfg, providersView) {
  return {
    imageProviders: Array.isArray(providersView) ? providersView : [],
    imageModels: cfg.imageModels,
    defaultSize: cfg.defaultSize,
    storageDir: cfg.storageDir,
    chatToolEnabled: cfg.chatToolEnabled,
    chatToolModelId: cfg.chatToolModelId,
    chatToolPrompt: cfg.chatToolPrompt,
    timeoutSec: cfg.timeoutSec,
    i2iTransport: cfg.i2iTransport,
    maxConcurrency: cfg.maxConcurrency,
    batchSize: cfg.batchSize,
    templateMarketUrl: cfg.templateMarketUrl,
  };
}

module.exports = {
  MIN_TIMEOUT_SEC,
  MAX_TIMEOUT_SEC,
  MAX_REFERENCES,
  IMAGE_PROTOCOLS,
  DEFAULT_IMAGE_PROTOCOL,
  DEFAULT_MAX_CONCURRENCY,
  MIN_MAX_CONCURRENCY,
  MAX_MAX_CONCURRENCY,
  DEFAULT_BATCH_SIZE,
  MIN_BATCH_SIZE,
  MAX_BATCH_SIZE,
  DEFAULT_CHAT_TOOL_PROMPT,
  DEFAULT_TEMPLATE_MARKET_URL,
  clampInt,
  normalizeChatToolPrompt,
  normalizeBaseUrl,
  normalizeImageProtocol,
  normalizeProvider,
  normalizeProviders,
  normalizeImageModels,
  readConfig,
  publicProviders,
  publicConfig,
};
