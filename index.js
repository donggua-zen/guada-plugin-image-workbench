"use strict";

const fs = require("fs");
const path = require("path");
const { randomUUID } = require("node:crypto");
const { ImageStore, writeJsonAtomic } = require("./lib/store");
const { readImageSize } = require("./lib/image-meta");
const { JobManager } = require("./lib/jobs");
const { RoundStore, normalizeRoundReferences } = require("./lib/rounds");
const { AgentStore } = require("./lib/agent");
const { AgentRunner } = require("./lib/agent-runner");
const { ImageGenError, capabilities, generate, listModels, testConnection } = require("./lib/providers/openai-images");
const dashscopeImages = require("./lib/providers/dashscope-images");
const { getUpload, saveUpload } = require("./lib/uploads");
const { readReferenceImage } = require("./lib/ref-image");
const { registerRoutes } = require("./lib/routes");
const templatesLib = require("./lib/templates");
const { createBatchPlan } = require("./lib/batches");
const {
  clampInt,
  normalizeBaseUrl,
  normalizeImageProtocol,
  normalizeProvider,
  normalizeProviders,
  normalizeImageModels,
  readConfig,
  DEFAULT_CHAT_TOOL_PROMPT,
  normalizeChatToolPrompt,
  DEFAULT_IMAGE_PROTOCOL,
  MAX_TIMEOUT_SEC,
  MAX_REFERENCES,
  MIN_MAX_CONCURRENCY,
  MAX_MAX_CONCURRENCY,
  DEFAULT_BATCH_SIZE,
  MIN_BATCH_SIZE,
  MAX_BATCH_SIZE,
  publicProviders,
  publicConfig,
} = require("./lib/config");
const { resolveTransport } = require("./lib/transport");

const PLUGIN_ID = "image-workbench";
const MAX_COUNT = 4;
const MAX_PROMPT = 8000;
const SIZE_PATTERN = /^(?:\d{2,5}x\d{2,5}|auto)$/;

const NAV_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="100%" height="100%" aria-hidden="true" focusable="false">' +
  '<path fill="currentColor" d="M14 7.5a1.5 1.5 0 1 1-3 0a1.5 1.5 0 0 1 3 0zm-1 0a.5.5 0 1 0-1 0a.5.5 0 0 0 1 0zM3 6a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6zm3-2a2 2 0 0 0-2 2v8c0 .373.102.722.28 1.02l4.669-4.588a1.5 1.5 0 0 1 2.102 0l4.67 4.588A1.99 1.99 0 0 0 16 14V6a2 2 0 0 0-2-2H6zm0 12h8c.37 0 .715-.1 1.012-.274l-4.662-4.58a.5.5 0 0 0-.7 0l-4.662 4.58A1.99 1.99 0 0 0 6 16z"/>' +
  '</svg>';

const DEFAULT_PREFERENCES = {
  ratio: "4:3",
  resolution: "1K",
  count: 1,
  quality: "auto",
  background: "auto",
  outputFormat: "png",
  compression: 90,
  moderation: "auto",
  randomSeed: true,
  sendSeed: false,
  sendNegative: false,
  /** 提示词优化使用的文本模型；空字符串 = 未选择，enhance_prompt 会明确报错。 */
  promptModelId: "",
  /** Agent 模式使用的、支持 tools 的文本模型。 */
  agentModelId: "",
  /** 工作台当前选中的图像模型条目；空字符串 = 未选择。 */
  imageModelId: "",
  /** 设置页上次选中的供应商配置；仅编辑体验。 */
  lastProviderConfigId: "",
};

function clampNumber(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function pickString(value, allowed, fallback) {
  const text = String(value || "").trim();
  return allowed.includes(text) ? text : fallback;
}

/** 只对明确的上游临时故障重试一次；鉴权、参数、取消等错误不重试。 */
function isTransientProviderError(error) {
  const message = String(error?.message || "");
  return (
    /HTTP\s+(?:429|5\d\d)\b/i.test(message) ||
    /temporarily unavailable/i.test(message) ||
    /no available image provider/i.test(message)
  );
}

function abortError() {
  const error = new Error("已取消");
  error.name = "AbortError";
  return error;
}

const MAX_MASK_BYTES = 16 * 1024 * 1024;

/** 解析前端 canvas 导出的 PNG 蒙版（data:image/png;base64,...）。 */
function parseMaskDataUrl(value) {
  const text = String(value || "").trim();
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(text);
  if (!match) throw new Error("蒙版数据格式不正确");
  const mediaType = match[1].toLowerCase();
  if (mediaType !== "image/png") {
    throw new Error("蒙版必须是 PNG 图片");
  }
  const buffer = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
  if (!buffer.length) throw new Error("蒙版数据为空");
  if (buffer.length > MAX_MASK_BYTES) {
    throw new Error(`蒙版过大（上限 ${Math.round(MAX_MASK_BYTES / 1024 / 1024)}MB）`);
  }
  return { buffer, mediaType };
}

/**
 * 图片创作工作台插件。
 *
 * 只负责 UI 与图库，不注册聊天工具；聊天生图仍由 image-gen 的 image_generate 提供。
 */
class ImageWorkbenchPlugin {
  static inject = ["llm", "providerHttp"];

  constructor(deps = {}) {
    this._provider = deps.provider || null;
    this._dashscopeProvider = deps.dashscopeProvider || null;
    this._storeFactory = deps.storeFactory || ((dir) => new ImageStore(dir));
    this._jobsFactory = deps.jobsFactory || ((dir) => new JobManager(dir));
    this._roundsFactory = deps.roundsFactory || ((dir) => new RoundStore(dir));
    this._agentFactory = deps.agentFactory || ((dir) => new AgentStore(dir));
    this.ctx = null;
    this.dataDir = "";
    this.workDir = "";
    this.chatToolDisposer = null;
    this.store = null;
    this.jobs = null;
    this.rounds = null;
    this.agentStore = null;
    this.agentRunner = null;
    this.preferences = { ...DEFAULT_PREFERENCES };
    this._readyPromise = null;
    this._modelCache = null;
    this.manifest = {
      id: PLUGIN_ID,
      name: "图片创作工作台",
      version: "0.4.5",
      description: "OpenAI 兼容 / 阿里云百炼生图工作台：文生图、图生图、局部重绘、参数面板与本地图库",
      author: "donggua-zen",
      category: "user",
      main: "index.js",
      apiVersion: 6,
      icon: "assets/icon.svg",
      permissions: ["net", "fs", "llm"],
      entries: { backend: "index.js", frontend: "frontend/dist" },
    };
  }

  apply(ctx) {
    this.ctx = ctx;

    ctx.slots.register({
      name: "main",
      component: "ImageWorkbench",
      mode: "single",
      order: 200,
      loadMode: "lazy",
      meta: { label: "图片创作", icon: "image", iconSvg: NAV_ICON_SVG },
    });

    ctx.rpc.register({
      bootstrap: () => this.bootstrap(),
      list_gallery: (args) => this.listGallery(args),
      get_gallery_item: (args) => this.getGalleryItem(args),
      delete_gallery_item: (args) => this.deleteGalleryItem(args),
      start_generation: (args) => this.startGeneration(args),
      start_inpaint: (args) => this.startInpaint(args),
      retry_batch: (args) => this.retryBatch(args),
      list_rounds: (args) => this.listRounds(args),
      delete_round: (args) => this.deleteRound(args),
      get_agent_thread: () => this.getAgentThread(),
      start_agent_turn: (args) => this.startAgentTurn(args),
      cancel_agent_turn: (args) => this.cancelAgentTurn(args),
      clear_agent_thread: () => this.clearAgentThread(),
      get_job: (args) => this.getJob(args),
      cancel_job: (args) => this.cancelJob(args),
      list_models: (args) => this.listModels(args),
      list_prompt_models: () => this.listPromptModels(),
      list_providers: () => this.listProviders(),
      get_settings: () => this.getSettings(),
      save_settings: (args) => this.saveSettings(args),
      test_connection: (args) => this.testConnection(args),
      enhance_prompt: (args) => this.enhancePrompt(args),
      get_preferences: () => this.getPreferences(),
      save_preferences: (args) => this.savePreferences(args),
      list_templates: (args) => this.listTemplates(args),
    });

    registerRoutes(
      { registerRoute: (def) => ctx.routes.register(def) },
      this,
    );
  }

  async onStart() {
    try {
      await this.ensureReady();
      await this.syncChatToolRegistration();
    } catch (error) {
      // 不阻断宿主启动；工作台打开时会再次报出可执行错误
      console.error(`[${PLUGIN_ID}] init failed:`, error.message);
    }
  }

  async onStop() {
    this.disposeChatTool();
    if (this.agentRunner) {
      await this.agentRunner.shutdown();
      this.agentRunner = null;
    }
    if (this.jobs) {
      await this.jobs.shutdown();
      this.jobs = null;
    }
    this._readyPromise = null;
  }

  async onUnload() {
    await this.onStop();
    this.store = null;
    this.agentStore = null;
  }

  disposeChatTool() {
    if (typeof this.chatToolDisposer === "function") {
      try {
        this.chatToolDisposer();
      } catch {
        // 忽略卸载时的注册器异常
      }
    }
    this.chatToolDisposer = null;
  }

  async syncChatToolRegistration() {
    this.disposeChatTool();
    if (!this.ctx?.tools?.register) return;
    const cfg = await this.readConfig();
    if (!cfg.chatToolEnabled) return;
    try {
      this.chatToolDisposer = this.ctx.tools.register({
        name: "image_workbench_generate",
        description: cfg.chatToolPrompt || DEFAULT_CHAT_TOOL_PROMPT,
        parameters: {
          prompt: {
            type: "string",
            description: "The image prompt. Preserve the user's intent and details.",
          },
          ratio: {
            type: "string",
            description: "Optional aspect ratio: 1:1, 4:3, or 16:9.",
            required: false,
          },
          count: {
            type: "number",
            description: "Optional number of images, 1 to 4.",
            required: false,
          },
          reference_image: {
            type: "string",
            description:
              "Optional path to an existing image to edit (image-to-image). " +
              "Accepts a path relative to the session workspace, an absolute path inside the " +
              "session directory or workspace, or a 'sessions/<id>/images/...' reference. " +
              "Omit for plain text-to-image.",
            required: false,
          },
        },
        execute: (args, call, signal) => this.runChatTool(args, signal, call),
      });
    } catch (error) {
      console.error(`[${PLUGIN_ID}] register chat tool failed:`, error?.message || error);
      this.chatToolDisposer = null;
    }
  }

  async runChatTool(args = {}, signal, call = null) {
    await this.ensureReady();
    const cfg = await this.readConfig();
    if (!cfg.chatToolEnabled) throw new Error("会话生图未启用");
    // 会话生图固定使用设置页选定的模型：不读取调用参数，也不回退到列表里的其它模型。
    const entries = cfg.imageModels || [];
    const model = entries.find((entry) => entry.id === cfg.chatToolModelId);
    if (!model) {
      throw new Error("会话生图暂不可用，请到 图片创作 → 设置 → 会话生图 检查配置");
    }
    const prompt = String(args.prompt || "").trim();
    if (!prompt) throw new Error("prompt 不能为空");

    // 传入 reference_image 时按图生图跑：先读文件，再入库成 uploadId 复用既有链路。
    const referenceInput = String(args.reference_image || "").trim();
    let mode = "text";
    let references = [];
    if (referenceInput) {
      const session = call?.session || null;
      const image = await readReferenceImage(referenceInput, {
        workspacePath: session?.workspacePath,
        sessionId: session?.sessionId,
      });
      const meta = await saveUpload(this.workDir, image.buffer, image.name);
      references = [{ uploadId: meta.id }];
      mode = "image";
    }

    const modelProvider = (cfg.imageProviders || []).find(
      (provider) => provider.id === model.providerConfigId,
    );
    const caps = modelProvider
      ? this.capabilitiesFor(modelProvider, model)
      : this.provider.capabilities();
    const prefs = this.getPreferencesSync();
    const ratio = pickString(args.ratio, caps.ratios, prefs.ratio || "1:1");
    const count = clampInt(args.count, prefs.count, 1, caps.maxCount || 4);
    const size = caps.sizes[ratio] ? caps.sizes[ratio].join("x") : cfg.defaultSize;
    const started = await this.startGeneration({
      mode,
      prompt,
      ratio,
      size,
      count,
      quality: prefs.quality,
      background: prefs.background,
      outputFormat: prefs.outputFormat,
      compression: prefs.compression,
      moderation: prefs.moderation,
      imageModelId: model.id,
      references,
    });
    const snapshot = await this.waitForGeneration(started, signal);
    const images = Array.isArray(snapshot?.result?.images) ? snapshot.result.images : [];
    if (!images.length) throw new Error("生图任务没有返回图片");
    return {
      success: true,
      roundId: started.roundId,
      jobId: started.jobId,
      jobIds: started.jobIds || [],
      prompt,
      images: images.map((item) => ({
        id: item.id,
        url: `/api/v1/plugins/${PLUGIN_ID}/http/media/${item.id}`,
      })),
    };
  }

  waitForChatJob(jobId, signal) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let unsubscribe = () => {};
      const cleanup = () => {
        unsubscribe();
        if (signal) signal.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          this.jobs.cancel(jobId, "用户取消");
        } catch {
          // 任务可能已经结束
        }
        reject(new Error("已取消"));
      };
      unsubscribe = this.jobs.subscribe(jobId, (snapshot) => {
        if (settled || !snapshot) return;
        if (snapshot.status === "completed") {
          settled = true;
          cleanup();
          resolve(snapshot);
        } else if (["failed", "cancelled", "interrupted"].includes(snapshot.status)) {
          settled = true;
          cleanup();
          reject(new Error(snapshot.error || snapshot.message || "生图失败"));
        }
      });
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  waitForAgentJob(jobId, signal, onProgress) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let unsubscribe = () => {};
      const cleanup = () => {
        unsubscribe();
        if (signal) signal.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          this.jobs.cancel(jobId, "用户取消");
        } catch {
          // 任务可能已经结束
        }
        reject(new Error("已取消"));
      };
      unsubscribe = this.jobs.subscribe(jobId, (snapshot) => {
        if (settled || !snapshot) return;
        try {
          onProgress?.(snapshot);
        } catch {
          // 进度回调异常不应影响任务
        }
        if (snapshot.status === "completed") {
          settled = true;
          cleanup();
          resolve(snapshot);
        } else if (["failed", "cancelled", "interrupted"].includes(snapshot.status)) {
          settled = true;
          cleanup();
          reject(new Error(snapshot.error || snapshot.message || "生图失败"));
        }
      });
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  async ensureReady() {
    if (!this._readyPromise) {
      this._readyPromise = this._init().catch((error) => {
        this._readyPromise = null;
        throw error;
      });
    }
    return this._readyPromise;
  }

  async _init() {
    if (!this.ctx) throw new Error("插件尚未初始化");
    const dataDir = String(this.ctx.storage?.dataDir || "").trim();
    if (!dataDir) {
      throw new Error("插件数据目录不可用，请检查宿主插件数据目录配置");
    }
    this.dataDir = dataDir;
    const cfg = await this.readConfig();
    const workDir = this.resolveWorkDir(cfg.storageDir);
    await fs.promises.mkdir(workDir, { recursive: true });
    await this.openStorage(workDir);
    this.jobs?.setConcurrency?.(cfg.maxConcurrency);
    const loaded = await this.loadPreferences();
    const next = this.reconcilePreferences(loaded, cfg);
    this.preferences = next;
    if (JSON.stringify(next) !== JSON.stringify(loaded)) {
      await writeJsonAtomic(path.join(dataDir, "preferences.json"), next);
    }
  }

  resolveWorkDir(value) {
    const raw = String(value || "").trim();
    if (!raw) return this.dataDir;
    if (!path.isAbsolute(raw)) {
      throw new Error("工作目录必须是绝对路径");
    }
    return path.resolve(raw);
  }

  async openStorage(workDir) {
    const store = this._storeFactory(workDir);
    await store.init();
    const jobs = this._jobsFactory(workDir);
    await jobs.init();
    const rounds = this._roundsFactory(workDir);
    await rounds.init();
    const agentStore = this._agentFactory(workDir);
    await agentStore.init();
    this.workDir = workDir;
    this.store = store;
    this.jobs = jobs;
    this.rounds = rounds;
    this.agentStore = agentStore;
    this.agentRunner = this.createAgentRunner();
  }

  createAgentRunner() {
    return new AgentRunner({
      store: this.agentStore,
      llm: this.ctx?.llm,
      startGeneration: (args) => this.startGeneration(args),
      waitForJob: (jobId, signal, onProgress) =>
        this.waitForAgentJob(jobId, signal, onProgress),
      waitForGeneration: (started, signal, onProgress) =>
        this.waitForGeneration(started, signal, onProgress),
      getPreferences: () => this.getPreferencesSync(),
      getCapabilities: () => this.provider.capabilities(),
      publicImageUrl: (id) =>
        `/api/v1/plugins/${PLUGIN_ID}/http/media/${id}`,
      getThreadSnapshot: () => this.publicAgentThread(),
    });
  }

  async switchStorage(workDir) {
    if (workDir === this.workDir) return;
    if (this.agentRunner?.activeCount?.()) {
      throw new Error("有 Agent 回合运行中，暂不能切换工作目录");
    }
    const probe = path.join(workDir, `.iw-write-${randomUUID()}.tmp`);
    await fs.promises.writeFile(probe, "");
    await fs.promises.unlink(probe);
    const previousJobs = this.jobs;
    const previousAgentRunner = this.agentRunner;
    const store = this._storeFactory(workDir);
    await store.init();
    const jobs = this._jobsFactory(workDir);
    await jobs.init();
    const rounds = this._roundsFactory(workDir);
    await rounds.init();
    const agentStore = this._agentFactory(workDir);
    await agentStore.init();
    if (previousAgentRunner) await previousAgentRunner.shutdown();
    if (previousJobs) await previousJobs.shutdown();
    this.workDir = workDir;
    this.store = store;
    this.jobs = jobs;
    this.rounds = rounds;
    this.agentStore = agentStore;
    this.agentRunner = this.createAgentRunner();
    const cfg = await this.readConfig();
    this.jobs?.setConcurrency?.(cfg.maxConcurrency);
  }

  get provider() {
    if (!this._provider) {
      this._provider = { capabilities, generate, listModels, testConnection };
    }
    return this._provider;
  }

  get dashscopeProvider() {
    if (!this._dashscopeProvider) {
      this._dashscopeProvider = dashscopeImages;
    }
    return this._dashscopeProvider;
  }

  providerFor(providerConfig) {
    const protocol = normalizeImageProtocol(providerConfig?.protocol);
    if (protocol === "dashscope-images") return this.dashscopeProvider;
    return this.provider;
  }

  capabilitiesFor(providerConfig, modelEntry) {
    const adapter = this.providerFor(providerConfig);
    const model =
      typeof modelEntry === "string" ? modelEntry : modelEntry?.model || "";
    // 兼容测试注入的 provider.capabilities() 不接受参数
    return adapter.capabilities({ model });
  }

  activeCapabilities(cfg, prefs = null) {
    const entries = Array.isArray(cfg?.imageModels) ? cfg.imageModels : [];
    if (!entries.length) return this.provider.capabilities();
    const preferredId = String(prefs?.imageModelId || "").trim();
    const selected =
      entries.find((entry) => entry.id === preferredId) || entries[0];
    const provider = (cfg.imageProviders || []).find(
      (item) => item.id === selected.providerConfigId,
    );
    if (!provider) return this.provider.capabilities();
    return this.capabilitiesFor(provider, selected);
  }

  imageModelsView(cfg) {
    const providers = new Map(
      (cfg.imageProviders || []).map((provider) => [provider.id, provider]),
    );
    return (cfg.imageModels || []).map((entry) => {
      const provider = providers.get(entry.providerConfigId);
      return provider
        ? { ...entry, capabilities: this.capabilitiesFor(provider, entry) }
        : { ...entry };
    });
  }

  async readConfig() {
    const raw = (await this.ctx.storage.getData()) || {};
    return readConfig(raw);
  }

  /** 把设置页草稿供应商归一化为可解析的配置。 */
  normalizeProviderDraft(raw, cfg) {
    if (!raw || typeof raw !== "object") return null;
    const rawId = String(raw.id || "").trim();
    const saved = rawId
      ? (cfg?.imageProviders || []).find((provider) => provider.id === rawId)
      : null;
    if (raw.kind === "host") {
      const hostProviderId = String(raw.hostProviderId || "").trim();
      const id = rawId;
      return normalizeProvider({
        id: id.startsWith("host:")
          ? id
          : `host:${hostProviderId}:${randomUUID()}`,
        kind: "host",
        hostProviderId,
        name: raw.name,
        baseUrl: raw.baseUrl,
      });
    }
    if (raw.kind === "manual") {
      const id = rawId;
      return normalizeProvider({
        kind: "manual",
        id: id.startsWith("manual:") ? id : `manual:${randomUUID()}`,
        protocol: raw.protocol || saved?.protocol,
        name: raw.name,
        baseUrl: raw.baseUrl,
        apiKey: raw.apiKey,
      });
    }
    return null;
  }

  /**
   * 解析设置页/模型列表/测试连接的目标供应商。
   * 草稿优先；草稿未填 Key 时回退到同 id 已保存供应商的 Key。
   */
  resolveProvider(cfg, args = {}) {
    const draft = this.normalizeProviderDraft(args?.providerConfig, cfg);
    const id = String(args?.providerConfigId || draft?.id || "").trim();
    const saved = id
      ? (cfg.imageProviders || []).find((provider) => provider.id === id)
      : null;
    if (draft) {
      if (draft.kind === "manual" && !draft.apiKey && saved?.apiKey) {
        draft.apiKey = saved.apiKey;
      }
      return draft;
    }
    if (saved) return saved;
    if (id) throw new Error("所选供应商不存在，请重新选择。");
    throw new Error("请先在设置中添加生图供应商。");
  }

  /** 生成时解析选中的图像模型；显式 id 不存在时 fail-loud。 */
  resolveImageModel(cfg, requestedId) {
    const entries = Array.isArray(cfg.imageModels) ? cfg.imageModels : [];
    const id = String(requestedId || "").trim();
    if (id) {
      const found = entries.find((entry) => entry.id === id);
      if (!found) {
        throw new Error("所选图像模型已不存在，请到设置中重新选择。");
      }
      return found;
    }
    return entries[0] || null;
  }

  reconcilePreferences(preferences, cfg) {
    const next = { ...preferences };
    const models = cfg.imageModels || [];
    if (!models.some((entry) => entry.id === next.imageModelId)) {
      next.imageModelId = models[0]?.id || "";
    }
    const providers = cfg.imageProviders || [];
    if (!providers.some((provider) => provider.id === next.lastProviderConfigId)) {
      const selected = models.find((entry) => entry.id === next.imageModelId);
      next.lastProviderConfigId =
        selected?.providerConfigId || providers[0]?.id || "";
    }
    return next;
  }

  readBuildInfo() {
    try {
      const dir = String(this.ctx.plugin?.dir || "").trim();
      if (!dir) return null;
      const raw = JSON.parse(
        fs.readFileSync(path.join(dir, "frontend", "dist", "build.json"), "utf8"),
      );
      return {
        version: String(raw.version || ""),
        buildId: String(raw.buildId || ""),
        builtAt: String(raw.builtAt || ""),
        hash: String(raw.hash || ""),
      };
    } catch {
      return null;
    }
  }

  buildSettingsView(cfg, providersView, imageModelsView = cfg.imageModels) {
    return {
      imageProviders: providersView,
      imageModels: imageModelsView,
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

  async listProviders() {
    try {
      return Array.isArray(this.ctx.providerHttp?.listProviders?.())
        ? this.ctx.providerHttp.listProviders()
        : [];
    } catch {
      return [];
    }
  }

  async publicState(cfg) {
    const hostProviders = await this.listProviders();
    const providersView = publicProviders(cfg, hostProviders);
    const imageModels = this.imageModelsView(cfg);
    return {
      config: { ...publicConfig(cfg, providersView), imageModels },
      settings: this.buildSettingsView(cfg, providersView, imageModels),
      providers: hostProviders,
    };
  }

  async getSettings() {
    await this.ensureReady();
    const cfg = await this.readConfig();
    const state = await this.publicState(cfg);
    return {
      settings: state.settings,
      providers: state.providers,
    };
  }

  normalizeProvidersForSave(rawProviders, existingProviders) {
    const existing = new Map(
      (existingProviders || []).map((provider) => [provider.id, provider]),
    );
    const list = [];
    const ids = new Set();

    rawProviders.forEach((raw, index) => {
      if (!raw || typeof raw !== "object") {
        throw new Error(`第 ${index + 1} 个供应商配置无效。`);
      }
      if (raw.kind === "host") {
        const hostProviderId = String(raw.hostProviderId || "").trim();
        if (!hostProviderId) {
          throw new Error(`第 ${index + 1} 个宿主供应商缺少 providerId。`);
        }
        const requestedId = String(raw.id || "").trim();
        const id = requestedId.startsWith("host:")
          ? requestedId
          : `host:${hostProviderId}:${randomUUID()}`;
        if (ids.has(id)) return;
        const host = this.ctx.providerHttp?.describe?.(hostProviderId) || null;
        const previous = existing.get(id);
        const provider = {
          id,
          kind: "host",
          protocol: DEFAULT_IMAGE_PROTOCOL,
          hostProviderId,
          name: String(raw.name || previous?.name || host?.name || hostProviderId).trim(),
          baseUrl: normalizeBaseUrl(raw.baseUrl),
        };
        ids.add(id);
        list.push(provider);
        return;
      }

      if (raw.kind === "manual") {
        const id = String(raw.id || "").trim().startsWith("manual:")
          ? String(raw.id).trim()
          : `manual:${randomUUID()}`;
        if (ids.has(id)) return;
        const baseUrl = normalizeBaseUrl(raw.baseUrl);
        if (!baseUrl) {
          throw new Error(`第 ${index + 1} 个手动供应商缺少 API 地址。`);
        }
        const previous = existing.get(id);
        const apiKey =
          raw.clearApiKey === true
            ? ""
            : String(raw.apiKey || "").trim() || previous?.apiKey || "";
        const provider = {
          id,
          kind: "manual",
          protocol: normalizeImageProtocol(raw.protocol || previous?.protocol),
          name: String(raw.name || previous?.name || "手动供应商").trim(),
          baseUrl,
          ...(apiKey ? { apiKey } : {}),
        };
        ids.add(id);
        list.push(provider);
        return;
      }

      throw new Error(`第 ${index + 1} 个供应商类型无效。`);
    });

    return list;
  }

  async saveSettings(args = {}) {
    await this.ensureReady();

    const source =
      args.config && typeof args.config === "object" ? args.config : args;
    const before = await this.readConfig();

    const imageProviders = Array.isArray(source.imageProviders)
      ? this.normalizeProvidersForSave(source.imageProviders, before.imageProviders)
      : before.imageProviders;
    const rawModels = Array.isArray(source.imageModels)
      ? source.imageModels
      : before.imageModels;
    const imageModels = normalizeImageModels(rawModels, imageProviders);
    const defaultSize =
      source.defaultSize !== undefined
        ? String(source.defaultSize || "1024x1024").trim()
        : before.defaultSize;
    const timeoutSec =
      source.timeoutSec !== undefined
        ? clampInt(source.timeoutSec, 120, 30, MAX_TIMEOUT_SEC)
        : before.timeoutSec;
    const i2iTransport =
      source.i2iTransport !== undefined &&
      ["auto", "edits", "generations-image"].includes(source.i2iTransport)
        ? source.i2iTransport
        : before.i2iTransport;
    const maxConcurrency =
      source.maxConcurrency !== undefined
        ? clampInt(
            source.maxConcurrency,
            before.maxConcurrency,
            MIN_MAX_CONCURRENCY,
            MAX_MAX_CONCURRENCY,
          )
        : before.maxConcurrency;
    const batchSize =
      source.batchSize !== undefined
        ? clampInt(source.batchSize, before.batchSize, MIN_BATCH_SIZE, MAX_BATCH_SIZE)
        : before.batchSize;
    const templateMarketUrl =
      source.templateMarketUrl !== undefined
        ? String(source.templateMarketUrl || "").trim()
        : before.templateMarketUrl;
    const chatToolEnabled =
      source.chatToolEnabled !== undefined
        ? source.chatToolEnabled === true
        : before.chatToolEnabled;
    const chatToolModelId =
      source.chatToolModelId !== undefined
        ? String(source.chatToolModelId || "").trim()
        : before.chatToolModelId;
    const chatToolPrompt =
      source.chatToolPrompt !== undefined
        ? normalizeChatToolPrompt(source.chatToolPrompt)
        : normalizeChatToolPrompt(before.chatToolPrompt);
    if (chatToolEnabled) {
      if (!imageModels.length) {
        throw new Error("启用会话生图前请先添加生图模型");
      }
      if (!chatToolModelId) {
        throw new Error("请为会话生图设置默认模型");
      }
      if (!imageModels.some((entry) => entry.id === chatToolModelId)) {
        throw new Error("会话生图的默认模型已不存在，请重新选择");
      }
    }
    const requestedStorageDir =
      source.storageDir !== undefined
        ? String(source.storageDir || "").trim()
        : before.storageDir;
    const nextWorkDir = this.resolveWorkDir(requestedStorageDir);
    const storageChanged = nextWorkDir !== this.workDir;
    if (
      storageChanged &&
      (this.jobs?.listActive?.().length || this.agentRunner?.activeCount?.())
    ) {
      throw new Error("有生成任务或 Agent 回合运行中，暂不能切换工作目录");
    }
    if (storageChanged) {
      await fs.promises.mkdir(nextWorkDir, { recursive: true });
    }
    const storageDir = requestedStorageDir ? nextWorkDir : "";

    const values = {
      imageProviders,
      imageModels,
      defaultSize,
      storageDir,
      chatToolEnabled,
      chatToolModelId,
      chatToolPrompt,
      timeoutSec,
      i2iTransport,
      maxConcurrency,
      batchSize,
      templateMarketUrl,
    };
    for (const [key, value] of Object.entries(values)) {
      await this.ctx.storage.setValue(key, value);
    }

    const cfg = await this.readConfig();
    const nextPreferences = this.reconcilePreferences(
      this.normalizePreferences(
        {
          ...this.getPreferencesSync(),
          ...(args.preferences && typeof args.preferences === "object"
            ? args.preferences
            : {}),
        },
        this.activeCapabilities(cfg, args.preferences || this.getPreferencesSync()),
      ),
      cfg,
    );
    this.preferences = nextPreferences;
    await writeJsonAtomic(
      path.join(this.dataDir, "preferences.json"),
      nextPreferences,
    );
    if (storageChanged) await this.switchStorage(nextWorkDir);
    await this.syncChatToolRegistration();
    this.jobs?.setConcurrency?.(maxConcurrency);

    const state = await this.publicState(cfg);
    return {
      ...state,
      preferences: this.getPreferencesSync(),
    };
  }

  async bootstrap() {
    await this.ensureReady();
    const cfg = await this.readConfig();
    const state = await this.publicState(cfg);
    const prefs = this.getPreferencesSync();
    return {
      ...state,
      capabilities: this.activeCapabilities(cfg, prefs),
      preferences: prefs,
      gallery: this.store.stats(),
      jobs: this.jobs.listActive(),
      agent: this.publicAgentThread(),
      modelOptions: (cfg.imageModels || []).map((entry) => entry.model),
      build: this.readBuildInfo(),
    };
  }

  async listGallery(args = {}) {
    await this.ensureReady();
    return this.store.list({
      offset: args.offset,
      limit: args.limit,
      query: args.query,
    });
  }

  /**
   * 模板市场清单：优先本地缓存（1 天内），refresh=true 强制拉取；
   * 拉取失败回退旧缓存并带 stale/error 标识。
   */
  async listTemplates(args = {}) {
    await this.ensureReady();
    const cfg = await this.readConfig();
    const requestedUrl = cfg.templateMarketUrl;
    const refresh = args && args.refresh === true;
    const cached = await templatesLib.readTemplateCache(this.dataDir);
    const cachedSameSource =
      cached && (cached.requestedUrl || cached.source) === requestedUrl;

    if (!refresh && cached && cachedSameSource && templatesLib.isCacheFresh(cached)) {
      return { ...cached, stale: false, error: null };
    }

    try {
      const fresh = await templatesLib.fetchTemplateIndex(requestedUrl);
      const snapshot = {
        ...fresh,
        requestedUrl,
        fetchedAt: Date.now(),
      };
      await templatesLib.writeTemplateCache(this.dataDir, snapshot);
      return { ...snapshot, stale: false, error: null };
    } catch (error) {
      const message = error?.message ? String(error.message) : String(error);
      if (cached) {
        return {
          ...cached,
          stale: true,
          error: `拉取失败，使用本地缓存（${message}）`,
        };
      }
      return {
        templates: [],
        source: requestedUrl,
        fetchedAt: null,
        stale: true,
        error: `拉取模板市场失败：${message}`,
      };
    }
  }

  /**
   * 模板图片：先本地缓存，没有就按清单里的 image 地址下载并缓存。
   * @returns {Promise<{filePath:string, mime:string, size?:number}>}
   */
  async resolveTemplateImageFile(id) {
    await this.ensureReady();
    const safeId = String(id || "");
    if (!templatesLib.ID_PATTERN.test(safeId)) {
      throw new templatesLib.TemplateError("非法模板 ID");
    }
    const local = await templatesLib.getTemplateImage(this.dataDir, safeId);
    if (local) return local;

    let snapshot = await templatesLib.readTemplateCache(this.dataDir);
    let tpl = templatesLib.findTemplate(snapshot, safeId);
    if (!tpl) {
      const listed = await this.listTemplates({});
      snapshot = listed;
      tpl = templatesLib.findTemplate(listed, safeId);
    }
    if (!tpl || !tpl.image) {
      throw new templatesLib.TemplateError("模板不存在或没有图片");
    }
    const saved = await templatesLib.downloadTemplateImage(
      this.dataDir,
      safeId,
      tpl.image,
    );
    return { filePath: saved.filePath, mime: saved.mime, size: saved.bytes };
  }

  async getGalleryItem(args = {}) {
    await this.ensureReady();
    const item = this.store.get(args.id);
    if (!item) throw new Error("图片不存在");
    return item;
  }

  async deleteGalleryItem(args = {}) {
    await this.ensureReady();
    await this.store.remove(args.id);
    return { success: true, id: String(args.id || "") };
  }

  async getJob(args = {}) {
    await this.ensureReady();
    const job = this.jobs.get(args.jobId);
    if (!job) throw new Error("任务不存在");
    return job;
  }

  publicRound(round) {
    if (!round) return null;
    const images = (round.imageIds || [])
      .map((id) => this.store.get(id))
      .filter(Boolean);
    const references = normalizeRoundReferences(round.references, round.reference);
    return { ...round, reference: references[0] || null, references, images };
  }

  async listRounds(args = {}) {
    await this.ensureReady();
    const limit = clampInt(args.limit, 20, 1, 50);
    const page = this.rounds.list({ limit });
    return {
      rounds: page.rounds.map((round) => this.publicRound(round)),
      total: page.total,
      limit: page.limit,
    };
  }

  async deleteRound(args = {}) {
    await this.ensureReady();
    const round = this.rounds.get(args.id);
    if (!round) throw new Error("轮次不存在");
    if (["queued", "running", "downloading", "saving"].includes(round.status)) {
      throw new Error("生成中的轮次不能删除");
    }
    const deleteImages = args.deleteImages === true;
    const imageIds = Array.isArray(round.imageIds) ? [...new Set(round.imageIds)] : [];
    await this.rounds.remove(round.id);
    if (round.maskFile) {
      try {
        await fs.promises.unlink(
          path.join(this.dataDir, "inpaint-masks", path.basename(round.maskFile)),
        );
      } catch {
        // 蒙版文件可能已不存在，不阻断轮次删除
      }
    }
    const deletedImageIds = [];
    if (deleteImages) {
      for (const imageId of imageIds) {
        try {
          const removed = await this.store.remove(imageId);
          if (removed !== false) deletedImageIds.push(imageId);
        } catch {
          // 图片可能已被手动删除；不阻断轮次删除
        }
      }
    }
    return {
      success: true,
      id: round.id,
      deleteImages,
      deletedImageIds,
    };
  }

  publicAgentMessage(message) {
    if (!message) return null;
    const images = (message.imageIds || [])
      .map((id) => this.store.get(id))
      .filter(Boolean);
    return { ...message, images };
  }

  publicAgentThread() {
    if (!this.agentStore) {
      return { id: "agent-thread", messages: [], updatedAt: 0, activeTurn: null };
    }
    const thread = this.agentStore.getThread();
    return {
      ...thread,
      messages: thread.messages.map((message) => this.publicAgentMessage(message)),
      activeTurn: this.agentRunner?.getActiveTurn?.() || null,
    };
  }

  async getAgentThread() {
    await this.ensureReady();
    return this.publicAgentThread();
  }

  async startAgentTurn(args = {}) {
    await this.ensureReady();
    const started = await this.agentRunner.start(args);
    return {
      ...started,
      thread: this.publicAgentThread(),
    };
  }

  async cancelAgentTurn(args = {}) {
    await this.ensureReady();
    return this.agentRunner.cancel(args.turnId);
  }

  async clearAgentThread() {
    await this.ensureReady();
    if (this.agentRunner?.activeCount?.()) {
      throw new Error("Agent 回合运行中，暂不能清空");
    }
    await this.agentStore.clear();
    return this.publicAgentThread();
  }

  async cancelJob(args = {}) {
    await this.ensureReady();
    const roundId = String(args.roundId || "").trim();
    const round = roundId
      ? this.rounds.get(roundId)
      : args.jobId
        ? this.rounds.findByJobId(args.jobId)
        : null;
    if (round) {
      const jobIds = (round.batches || [])
        .map((batch) => batch.jobId)
        .filter(Boolean);
      if (args.jobId && !jobIds.includes(String(args.jobId))) {
        jobIds.push(String(args.jobId));
      }
      for (const jobId of jobIds) {
        try {
          this.jobs.cancel(jobId, "用户取消");
        } catch {
          /* 任务可能已经结束 */
        }
      }
      const now = Date.now();
      this.rounds.update(round.id, {
        status: "cancelled",
        message: "已取消",
        error: null,
        finishedAt: now,
        batches: (round.batches || []).map((batch) =>
          ["queued", "running"].includes(batch.status)
            ? {
                ...batch,
                status: "cancelled",
                error: null,
                finishedAt: now,
              }
            : batch,
        ),
      });
      return {
        success: true,
        roundId: round.id,
        round: this.publicRound(this.rounds.get(round.id)),
        jobId: jobIds[0] || "",
      };
    }
    return this.jobs.cancel(args.jobId, "用户取消");
  }

  async resolveImageTarget(requestedId = "") {
    const cfg = await this.readConfig();
    const prefs = this.getPreferencesSync();
    const imageModel = requestedId
      ? this.resolveImageModel(cfg, requestedId)
      : (cfg.imageModels || []).find((entry) => entry.id === prefs.imageModelId) ||
        (cfg.imageModels || [])[0] ||
        null;
    if (!imageModel) {
      throw new Error("还没有添加生图模型。请到 图片创作 → 设置 添加供应商和模型。");
    }
    const imageProvider = (cfg.imageProviders || []).find(
      (provider) => provider.id === imageModel.providerConfigId,
    );
    if (!imageProvider) {
      throw new Error("所选模型所属供应商已不存在，请到设置中重新选择。");
    }
    return {
      cfg,
      prefs,
      imageModel,
      imageProvider,
      provider: this.providerFor(imageProvider),
      transport: resolveTransport(this.ctx, imageProvider),
      caps: this.capabilitiesFor(imageProvider, imageModel),
    };
  }

  async startGeneration(args = {}) {
    await this.ensureReady();
    const { cfg, prefs, imageModel, transport, provider, caps } =
      await this.resolveImageTarget(String(args.imageModelId || "").trim());

    const mode = args.mode === "image" ? "image" : "text";
    const prompt = String(args.prompt || "").trim();
    if (!prompt) throw new Error("请先写下画面描述");
    if (prompt.length > MAX_PROMPT) throw new Error(`画面描述过长（上限 ${MAX_PROMPT} 字）`);
    if (
      mode !== "image" &&
      normalizeRoundReferences(args.references, {
        uploadId: args.referenceUploadId,
        galleryId: args.referenceGalleryId,
      }).length
    ) {
      throw new Error("已添加参考图，请使用图生图模式");
    }

    const ratio = pickString(args.ratio, caps.ratios, prefs.ratio);
    const defaultSize = caps.sizes[ratio] ? caps.sizes[ratio].join("x") : cfg.defaultSize;
    const size = String(args.size || defaultSize || "1024x1024").trim();
    if (!SIZE_PATTERN.test(size)) throw new Error(`尺寸格式不对：${size}`);

    const count = clampInt(
      args.count,
      prefs.count,
      1,
      Math.min(MAX_COUNT, Number(caps.maxCount) || MAX_COUNT),
    );
    const effectiveBatchSize = Math.min(
      MAX_BATCH_SIZE,
      Math.max(1, Number(cfg.batchSize) || DEFAULT_BATCH_SIZE),
      Math.max(1, Number(caps.maxCount) || MAX_COUNT),
    );
    const plannedBatches = createBatchPlan(count, effectiveBatchSize);
    const quality = pickString(args.quality, caps.params.quality, prefs.quality);
    const background = pickString(args.background, caps.params.background, prefs.background);
    const outputFormat = pickString(args.outputFormat, caps.params.outputFormat, prefs.outputFormat);
    const moderation = pickString(args.moderation, caps.params.moderation, prefs.moderation);
    const compression = Math.round(
      clampNumber(args.compression, prefs.compression, 0, 100),
    );

    const maxReferences = Math.min(
      MAX_REFERENCES,
      clampInt(imageModel.maxReferences, 1, 1, MAX_REFERENCES),
      clampInt(caps.maxReferences, MAX_REFERENCES, 1, MAX_REFERENCES),
    );
    let references = [];
    if (mode === "image") {
      references = await this.loadReferences(args);
      if (!references.length) throw new Error("图生图需要先上传参考图片");
      if (references.length > maxReferences) {
        throw new Error(`当前模型最多支持 ${maxReferences} 张参考图`);
      }
    }

    const sendSeed =
      caps.params?.seed === true &&
      (args.sendSeed === true || prefs.sendSeed === true);
    const sendNegative =
      caps.params?.negativePrompt === true &&
      (args.sendNegative === true || prefs.sendNegative === true);
    let seed = null;
    if (sendSeed) {
      const parsed = Number(args.seed);
      seed = Number.isFinite(parsed)
        ? Math.trunc(parsed)
        : Math.floor(Math.random() * 2147483647);
    }

    const model = imageModel.model;
    const negativePrompt = String(args.negativePrompt || "").trim();
    const timeoutMs = Math.max(
      30000,
      Math.min(MAX_TIMEOUT_SEC * 1000, cfg.timeoutSec * 1000),
    );
    const parentId = references[0]?.galleryId || null;
    const skipRound = args.skipRound === true;

    const round = skipRound
      ? null
      : this.rounds.create({
          prompt,
          negativePrompt: sendNegative ? negativePrompt : "",
          mode,
          providerConfigId: imageModel.providerConfigId,
          model,
          ratio,
          size,
          count,
          batchSize: effectiveBatchSize,
          batches: plannedBatches,
          quality,
          background,
          outputFormat,
          compression,
          moderation,
          seed,
          sendSeed,
          sendNegative,
          reference: references[0]
            ? {
                galleryId: references[0].galleryId || null,
                uploadId: references[0].uploadId || null,
                mediaType: references[0].mediaType || null,
              }
            : null,
          references: references.map((item) => ({
            galleryId: item.galleryId || null,
            uploadId: item.uploadId || null,
            mediaType: item.mediaType || null,
          })),
          status: "queued",
          message: "排队中",
        });
    const roundId = round?.id || "";
    const batchTotal = plannedBatches.length;
    const jobIds = [];
    const jobSnapshots = [];
    const common = {
      prompt,
      negativePrompt: sendNegative ? negativePrompt : "",
      mode,
      model,
      providerConfigId: imageModel.providerConfigId,
      transport,
      provider,
      size,
      ratio,
      quality,
      background,
      outputFormat,
      compression,
      moderation,
      seed,
      sendSeed,
      sendNegative,
      references,
      parentId,
      timeoutMs,
      i2iTransport: cfg.i2iTransport,
    };

    try {
      for (let batchIndex = 0; batchIndex < plannedBatches.length; batchIndex += 1) {
        const requested = plannedBatches[batchIndex].requested;
        const batch = this.jobs.create({
          type: "generate",
          label: mode === "image" ? "图生图" : "文生图",
          total: requested,
          params: {
            mode,
            model,
            size,
            count,
            batchSize: effectiveBatchSize,
            batchIndex,
            batchTotal,
            ratio,
            quality,
            background,
            outputFormat,
            moderation,
            roundId,
          },
          run: (jobInfo, signal, progress) =>
            this.runGenerationBatch(
              {
                ...common,
                roundId,
                batchIndex,
                batchTotal,
                requested,
              },
              jobInfo,
              signal,
              progress,
            ),
        });
        jobIds.push(batch.id);
        jobSnapshots.push(batch);
        if (roundId) {
          this.rounds.updateBatch(roundId, batchIndex, { jobId: batch.id });
        }
      }
    } catch (error) {
      for (const jobId of jobIds) {
        try {
          this.jobs.cancel(jobId, "批次创建失败");
        } catch {
          /* ignore */
        }
      }
      const message = error?.message ? String(error.message) : String(error);
      if (roundId) {
        this.rounds.update(roundId, {
          status: "failed",
          message,
          error: message,
          finishedAt: Date.now(),
          batches: (this.rounds.get(roundId)?.batches || []).map((batch) =>
            ["queued", "running"].includes(batch.status)
              ? { ...batch, status: "failed", error: message, finishedAt: Date.now() }
              : batch,
          ),
        });
      }
      throw error;
    }

    if (roundId) {
      this.rounds.update(roundId, { jobId: jobIds[0] || "" });
    }
    return {
      jobId: jobIds[0] || "",
      job: jobSnapshots[0] || null,
      jobIds,
      jobs: jobSnapshots,
      roundId: roundId || null,
      round: roundId ? this.publicRound(this.rounds.get(roundId)) : null,
    };
  }

  /**
   * 局部重绘：以图库中一张图为底图，mask 的透明区域交给上游重绘。
   * 结果作为新轮次落盘，原图保持不变。
   */
  async startInpaint(args = {}) {
    await this.ensureReady();
    const sourceImageId = String(args.sourceImageId || "").trim();
    if (!sourceImageId) throw new Error("缺少底图");
    const source = this.store.get(sourceImageId);
    if (!source) throw new Error("底图不存在或已被删除");
    const sourcePath = this.store.getImagePath(sourceImageId);
    const sourceBuffer = await fs.promises.readFile(sourcePath);
    const sourceSize =
      source.width && source.height
        ? { width: source.width, height: source.height }
        : readImageSize(sourceBuffer, source.mediaType);
    const mask = parseMaskDataUrl(args.maskDataUrl);
    const maskSize = readImageSize(mask.buffer, "image/png");
    if (!maskSize?.width || !maskSize?.height) {
      throw new Error("蒙版不是有效的 PNG 图片");
    }
    if (
      sourceSize?.width &&
      sourceSize?.height &&
      (maskSize.width !== sourceSize.width || maskSize.height !== sourceSize.height)
    ) {
      throw new Error(
        `蒙版尺寸 ${maskSize.width}×${maskSize.height} 与底图 ${sourceSize.width}×${sourceSize.height} 不一致`,
      );
    }

    const { cfg, prefs, imageModel, transport, provider, caps } =
      await this.resolveImageTarget(String(args.imageModelId || "").trim());
    if (caps.mask === false) throw new Error("当前模型或协议不支持局部重绘");
    const prompt =
      String(args.prompt || "").trim() ||
      String(source.prompt || "").trim() ||
      "保持原图内容、光线与风格，重绘涂抹区域";
    if (prompt.length > MAX_PROMPT) throw new Error(`重绘描述过长（上限 ${MAX_PROMPT} 字）`);

    const quality = pickString(args.quality, caps.params.quality, prefs.quality);
    const background = pickString(args.background, caps.params.background, prefs.background);
    const outputFormat = pickString(args.outputFormat, caps.params.outputFormat, prefs.outputFormat);
    const moderation = pickString(args.moderation, caps.params.moderation, prefs.moderation);
    const compression = Math.round(clampNumber(args.compression, prefs.compression, 0, 100));
    // 请求端用 auto 让上游沿用底图比例；轮次展示沿用底图尺寸。
    const requestSize = "auto";
    const displaySize = String(source.size || "").trim() || "auto";
    const timeoutMs = Math.max(
      30000,
      Math.min(MAX_TIMEOUT_SEC * 1000, cfg.timeoutSec * 1000),
    );

    // 保留蒙版供失败批次重试；写盘失败不阻断首次生成，只是重试入口不可用。
    let maskFile = null;
    try {
      const maskDir = path.join(this.dataDir, "inpaint-masks");
      await fs.promises.mkdir(maskDir, { recursive: true });
      const filename = `${randomUUID()}.png`;
      await fs.promises.writeFile(path.join(maskDir, filename), mask.buffer);
      maskFile = filename;
    } catch (error) {
      console.error(`[${PLUGIN_ID}] save inpaint mask failed:`, error?.message || error);
    }

    const round = this.rounds.create({
      prompt,
      mode: "image",
      operation: "inpaint",
      sourceImageId,
      maskFile,
      providerConfigId: imageModel.providerConfigId,
      model: imageModel.model,
      ratio: source.ratio || prefs.ratio,
      size: displaySize,
      count: 1,
      batchSize: 1,
      batches: createBatchPlan(1, 1),
      quality,
      background,
      outputFormat,
      compression,
      moderation,
      reference: {
        galleryId: sourceImageId,
        uploadId: null,
        mediaType: source.mediaType || null,
      },
      references: [
        {
          galleryId: sourceImageId,
          uploadId: null,
          mediaType: source.mediaType || null,
        },
      ],
      status: "queued",
      message: "排队中",
    });
    const roundId = round.id;
    const reference = {
      buffer: sourceBuffer,
      dataUrl: `data:${source.mediaType};base64,${sourceBuffer.toString("base64")}`,
      mediaType: source.mediaType,
      galleryId: sourceImageId,
    };
    const job = this.jobs.create({
      type: "inpaint",
      label: "局部重绘",
      total: 1,
      params: {
        mode: "image",
        model: imageModel.model,
        size: displaySize,
        count: 1,
        batchSize: 1,
        roundId,
        sourceImageId,
      },
      run: (jobInfo, signal, progress) =>
        this.runGenerationBatch(
          {
            roundId,
            batchIndex: 0,
            batchTotal: 1,
            requested: 1,
            prompt,
            negativePrompt: "",
            mode: "image",
            operation: "inpaint",
            model: imageModel.model,
            providerConfigId: imageModel.providerConfigId,
            transport,
            provider,
            size: requestSize,
            ratio: round.ratio,
            quality,
            background,
            outputFormat,
            compression,
            moderation,
            seed: null,
            sendSeed: false,
            sendNegative: false,
            references: [reference],
            parentId: sourceImageId,
            timeoutMs,
            i2iTransport: "edits",
            maskBuffer: mask.buffer,
          },
          jobInfo,
          signal,
          progress,
        ),
    });
    this.rounds.updateBatch(roundId, 0, { jobId: job.id });
    this.rounds.update(roundId, { jobId: job.id });
    return {
      jobId: job.id,
      job,
      jobIds: [job.id],
      jobs: [job],
      roundId,
      round: this.publicRound(this.rounds.get(roundId)),
    };
  }

  /**
   * 重试失败/中断的批次：沿用原轮次参数，完成后图片补回原批次位置。
   */
  async retryBatch(args = {}) {
    await this.ensureReady();
    const roundId = String(args.roundId || "").trim();
    const batchIndex = Number(args.batchIndex);
    const round = this.rounds.get(roundId);
    if (!round) throw new Error("轮次不存在");
    if (!Number.isInteger(batchIndex) || batchIndex < 0) throw new Error("批次序号不正确");
    const batch = round.batches[batchIndex];
    if (!batch) throw new Error("批次不存在");
    if (!["failed", "interrupted"].includes(batch.status)) {
      throw new Error("该批次当前不可重试");
    }
    if (round.operation === "inpaint" && !round.maskFile) {
      throw new Error("蒙版文件已丢失，请重新局部重绘");
    }

    const cfg = await this.readConfig();
    const imageProvider = (cfg.imageProviders || []).find(
      (provider) => provider.id === round.providerConfigId,
    );
    if (!imageProvider) throw new Error("供应商配置已不存在，无法重试");
    const transport = resolveTransport(this.ctx, imageProvider);
    const provider = this.providerFor(imageProvider);
    const references =
      round.mode === "image" ? await this.loadReferences({ references: round.references }) : [];
    if (round.mode === "image" && !references.length) {
      throw new Error("参考图已不存在，无法重试");
    }

    let maskBuffer = null;
    if (round.operation === "inpaint") {
      try {
        maskBuffer = await fs.promises.readFile(
          path.join(this.dataDir, "inpaint-masks", path.basename(round.maskFile)),
        );
      } catch {
        throw new Error("蒙版文件已丢失，请重新局部重绘");
      }
    }

    // 加载参数期间可能已被另一次重试启动，重新读取确认。
    const currentBatch = this.rounds.get(roundId)?.batches?.[batchIndex];
    if (!currentBatch || !["failed", "interrupted"].includes(currentBatch.status)) {
      throw new Error("该批次已开始重试");
    }

    const timeoutMs = Math.max(
      30000,
      Math.min(MAX_TIMEOUT_SEC * 1000, cfg.timeoutSec * 1000),
    );
    const requestSize = round.operation === "inpaint" ? "auto" : round.size;
    this.rounds.updateBatch(roundId, batchIndex, {
      status: "queued",
      imageIds: [],
      actualCount: 0,
      warnings: [],
      error: null,
      startedAt: null,
      finishedAt: null,
    });
    const activeNow = (this.rounds.get(roundId)?.batches || []).some(
      (item) => item.status === "running",
    );
    this.rounds.update(roundId, {
      status: activeNow ? "running" : "queued",
      message: activeNow ? "重试排队中" : "排队中",
      error: null,
      finishedAt: null,
    });

    let job;
    try {
      job = this.jobs.create({
        type: "generate",
        label:
          round.operation === "inpaint"
            ? "局部重绘"
            : round.mode === "image"
              ? "图生图"
              : "文生图",
        total: batch.requested,
        params: {
          mode: round.mode,
          model: round.model,
          size: round.size,
          count: round.count,
          batchSize: round.batchSize,
          batchIndex,
          batchTotal: round.batches.length,
          roundId,
          retry: true,
        },
        run: (jobInfo, signal, progress) =>
          this.runGenerationBatch(
            {
              roundId,
              batchIndex,
              batchTotal: round.batches.length,
              requested: batch.requested,
              prompt: round.prompt,
              negativePrompt: round.negativePrompt,
              mode: round.mode,
              operation: round.operation,
              model: round.model,
              providerConfigId: round.providerConfigId,
              transport,
              provider,
              size: requestSize,
              ratio: round.ratio,
              quality: round.quality,
              background: round.background,
              outputFormat: round.outputFormat,
              compression: round.compression,
              moderation: round.moderation,
              seed: round.seed,
              sendSeed: round.sendSeed,
              sendNegative: round.sendNegative,
              references,
              parentId: round.reference?.galleryId || null,
              timeoutMs,
              i2iTransport: round.operation === "inpaint" ? "edits" : cfg.i2iTransport,
              maskBuffer,
            },
            jobInfo,
            signal,
            progress,
          ),
      });
    } catch (error) {
      const message = error?.message ? String(error.message) : String(error);
      this.rounds.updateBatch(roundId, batchIndex, {
        status: "failed",
        error: message,
        finishedAt: Date.now(),
      });
      this.maybeFinalizeRound(roundId);
      throw error;
    }
    this.rounds.updateBatch(roundId, batchIndex, { jobId: job.id });
    return {
      jobId: job.id,
      job,
      jobIds: [job.id],
      jobs: [job],
      roundId,
      round: this.publicRound(this.rounds.get(roundId)),
    };
  }

  /**
   * 执行单个批次：一次 provider.generate、逐张保存、独立失败。
   * 同一轮的多个批次由 JobManager 按全局并发/FIFO 调度。
   */
  async runGenerationBatch(context, jobInfo, signal, progress) {
    const {
      roundId,
      batchIndex,
      batchTotal,
      requested,
      prompt,
      negativePrompt,
      mode,
      model,
      providerConfigId,
      transport,
      provider: batchProvider,
      size,
      ratio,
      quality,
      background,
      outputFormat,
      compression,
      moderation,
      seed,
      sendSeed,
      sendNegative,
      references,
      parentId,
      timeoutMs,
      i2iTransport,
      operation,
      maskBuffer,
    } = context;
    const provider = batchProvider || this.provider;
    const batchLabel = `第 ${batchIndex + 1}/${batchTotal} 批`;
    const startedAt = Date.now();
    const roundBefore = roundId ? this.rounds.get(roundId) : null;
    if (roundId && roundBefore?.status === "cancelled") {
      const error = new Error("已取消");
      error.name = "AbortError";
      throw error;
    }
    if (signal?.aborted) {
      const error = new Error("已取消");
      error.name = "AbortError";
      if (roundId) {
        this.rounds.updateBatch(roundId, batchIndex, {
          status: "cancelled",
          finishedAt: Date.now(),
        });
        this.maybeFinalizeRound(roundId);
      }
      throw error;
    }

    let savedImages = [];
    let warnings = [];
    try {
      if (roundId) {
        this.rounds.updateBatch(roundId, batchIndex, {
          status: "running",
          startedAt,
          error: null,
        });
        const current = this.rounds.get(roundId);
        if (current) {
          const running = current.batches.filter((batch) => batch.status === "running").length;
          const queued = current.batches.filter((batch) => batch.status === "queued").length;
          this.rounds.update(roundId, {
            status: "running",
            message: `${running} 批生成中${queued ? `，${queued} 批排队` : ""}`,
            error: null,
            startedAt: current.startedAt || startedAt,
          });
        }
      }

      progress({
        stage: "requesting",
        message: `${batchLabel} 正在请求生图服务`,
      });
      const requestPayload = {
        baseUrl: transport.baseUrl,
        apiKey: transport.apiKey,
        headers: transport.headers,
        request: transport.request,
        model,
        prompt,
        negativePrompt,
        size,
        count: requested,
        quality,
        background,
        outputFormat,
        compression,
        moderation,
        seed,
        sendSeed,
        sendNegative,
        mode,
        i2iTransport,
        referenceBuffers: references.map((item) => item.buffer),
        referenceDataUrls: references.map((item) => item.dataUrl),
        referenceMediaTypes: references.map((item) => item.mediaType),
        referenceBuffer: references[0]?.buffer,
        referenceDataUrl: references[0]?.dataUrl,
        referenceMediaType: references[0]?.mediaType,
        maskBuffer: maskBuffer || null,
        timeoutMs,
        signal,
      };
      let result = null;
      for (let attempt = 1; ; attempt += 1) {
        try {
          result = await provider.generate(requestPayload, {
            onProgress: (patch) =>
              progress({
                ...patch,
                message: patch?.message
                  ? `${batchLabel} ${patch.message}`
                  : `${batchLabel} 正在请求生图服务`,
              }),
          });
          break;
        } catch (error) {
          if (
            signal?.aborted ||
            attempt >= 2 ||
            !isTransientProviderError(error)
          ) {
            throw error;
          }
          progress({
            stage: "requesting",
            message: `${batchLabel} 遇到上游临时错误，正在重试`,
          });
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, 700 + batchIndex * 250);
            signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true },
            );
          });
          if (signal?.aborted) throw abortError();
        }
      }

      warnings = Array.isArray(result.warnings)
        ? result.warnings
            .map((warning) => ({
              index: Number.isFinite(Number(warning?.index)) ? Number(warning.index) : null,
              message: String(warning?.message || warning || "").trim(),
            }))
            .filter((warning) => warning.message)
        : [];

      for (let index = 0; index < result.images.length; index += 1) {
        if (signal?.aborted) {
          const error = new Error("已取消");
          error.name = "AbortError";
          throw error;
        }
        progress({
          stage: "saving",
          message: `${batchLabel} 正在保存第 ${index + 1}/${result.images.length} 张`,
        });
        const image = result.images[index];
        try {
          const meta = await this.store.saveGenerated(image.buffer, {
            prompt,
            negativePrompt,
            model,
            provider: providerConfigId,
            mode,
            operation: operation || "",
            size,
            ratio,
            seed,
            quality,
            background,
            outputFormat,
            parentId,
            revisedPrompt: result.revisedPrompt,
          });
          savedImages.push(meta);
        } catch (error) {
          warnings.push({
            index,
            message: `保存失败：${error?.message ? String(error.message) : String(error)}`,
          });
        }
      }

      if (!savedImages.length) {
        throw new Error(warnings[0]?.message || "该批次未返回可保存的图片");
      }

      if (roundId) {
        this.rounds.updateBatch(roundId, batchIndex, {
          status: "completed",
          imageIds: savedImages.map((item) => item.id),
          actualCount: savedImages.length,
          warnings,
          error: null,
          finishedAt: Date.now(),
        });
        if (result.revisedPrompt) {
          this.rounds.update(roundId, {
            revisedPrompt: result.revisedPrompt || null,
          });
        }
        this.maybeFinalizeRound(roundId);
      }

      return {
        images: savedImages,
        warnings,
        revisedPrompt: result.revisedPrompt || null,
        transport: result.transport,
        taskId: result.taskId || null,
        batchIndex,
        requested,
        actualCount: savedImages.length,
      };
    } catch (error) {
      const aborted = signal?.aborted || error?.name === "AbortError";
      const message = aborted
        ? "已取消"
        : error?.message
          ? String(error.message)
          : String(error);
      if (roundId) {
        this.rounds.updateBatch(roundId, batchIndex, {
          status: aborted ? "cancelled" : "failed",
          imageIds: savedImages.map((item) => item.id),
          actualCount: savedImages.length,
          warnings,
          error: aborted ? null : message,
          finishedAt: Date.now(),
        });
        this.maybeFinalizeRound(roundId);
      }
      throw error;
    }
  }

  maybeFinalizeRound(roundId) {
    const round = this.rounds.get(roundId);
    if (!round || !round.batches.length) return;
    if (round.batches.some((batch) => ["queued", "running"].includes(batch.status))) {
      return;
    }
    const failed = round.batches.filter((batch) =>
      ["failed", "interrupted"].includes(batch.status),
    );
    const imagesCount = round.imageIds.length;
    let status = "completed";
    if (round.status === "cancelled") {
      status = "cancelled";
    } else if (!imagesCount && failed.length) {
      status = "failed";
    } else if (!imagesCount) {
      status = "cancelled";
    } else if (failed.length) {
      status = "partial";
    }
    const error = failed.length
      ? failed.length === 1
        ? failed[0].error || "未知错误"
        : failed
            .map(
              (batch) =>
                `第 ${batch.index + 1} 批失败：${batch.error || "未知错误"}`,
            )
            .join("；")
      : null;
    const message =
      status === "cancelled"
        ? "已取消"
        : status === "failed"
          ? "生成失败"
          : status === "partial"
            ? `部分完成：成功 ${imagesCount} 张，失败 ${failed.length} 批`
            : `生成完成：${imagesCount} 张`;
    this.rounds.update(roundId, {
      status,
      message,
      error,
      finishedAt: Date.now(),
    });
  }

  waitForGeneration(started, signal, onProgress) {
    const ids =
      Array.isArray(started?.jobIds) && started.jobIds.length
        ? started.jobIds
        : [started?.jobId].filter(Boolean);
    return this.waitForJobs(ids, signal, onProgress);
  }

  waitForJobs(jobIds, signal, onProgress) {
    const ids = [...new Set((jobIds || []).map(String).filter(Boolean))];
    if (!ids.length) return Promise.reject(new Error("生图任务不存在"));
    const terminal = new Set(["completed", "failed", "cancelled", "interrupted"]);
    return new Promise((resolve, reject) => {
      let settled = false;
      const snapshots = new Map();
      const unsubs = [];
      const cleanup = () => {
        for (const unsubscribe of unsubs) unsubscribe();
        unsubs.length = 0;
        if (signal) signal.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        for (const id of ids) {
          try {
            this.jobs.cancel(id, "用户取消");
          } catch {
            /* ignore */
          }
        }
        reject(new Error("已取消"));
      };
      const finish = () => {
        if (settled) return;
        const list = ids.map((id) => snapshots.get(id)).filter(Boolean);
        if (list.length !== ids.length || !list.every((item) => terminal.has(item.status))) {
          return;
        }
        settled = true;
        cleanup();
        const images = [];
        const failures = [];
        let revisedPrompt = null;
        let transport = null;
        let taskId = null;
        for (const snapshot of list) {
          if (!snapshot) continue;
          if (snapshot.status === "completed") {
            const result = snapshot.result || {};
            if (Array.isArray(result.images)) images.push(...result.images);
            if (!revisedPrompt && result.revisedPrompt) revisedPrompt = result.revisedPrompt;
            if (!transport && result.transport) transport = result.transport;
            if (!taskId && result.taskId) taskId = result.taskId;
          } else {
            failures.push({
              jobId: snapshot.id,
              status: snapshot.status,
              error: snapshot.error || snapshot.message || "生成失败",
            });
          }
        }
        if (!images.length) {
          const message = failures[0]?.error || "生图失败";
          reject(new Error(message));
          return;
        }
        resolve({
          status: failures.length ? "partial" : "completed",
          id: ids[0],
          result: { images, revisedPrompt, transport, taskId },
          failures,
          jobs: list,
        });
      };
      for (const id of ids) {
        const unsubscribe = this.jobs.subscribe(id, (snapshot) => {
          if (settled) return;
          snapshots.set(id, snapshot);
          try {
            onProgress?.(snapshot);
          } catch {
            /* ignore */
          }
          finish();
        });
        unsubs.push(unsubscribe);
        if (settled) unsubscribe();
      }
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  async loadReference(args = {}) {
    if (args.referenceUploadId) {
      const { meta, filePath } = await getUpload(this.workDir, args.referenceUploadId);
      const buffer = await fs.promises.readFile(filePath);
      return {
        buffer,
        dataUrl: `data:${meta.mediaType};base64,${buffer.toString("base64")}`,
        mediaType: meta.mediaType,
        galleryId: null,
        uploadId: String(args.referenceUploadId),
      };
    }
    if (args.referenceGalleryId) {
      const meta = this.store.get(args.referenceGalleryId);
      if (!meta) throw new Error("参考图不存在");
      const filePath = this.store.getImagePath(meta.id);
      const buffer = await fs.promises.readFile(filePath);
      return {
        buffer,
        dataUrl: `data:${meta.mediaType};base64,${buffer.toString("base64")}`,
        mediaType: meta.mediaType,
        galleryId: meta.id,
      };
    }
    return null;
  }

  async loadReferences(args = {}) {
    const raw = Array.isArray(args.references) ? args.references : [];
    const items = raw.length
      ? raw
      : args.referenceUploadId || args.referenceGalleryId
        ? [{ uploadId: args.referenceUploadId, galleryId: args.referenceGalleryId }]
        : [];
    const seen = new Set();
    const references = [];
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const uploadId = String(item.uploadId || "").trim();
      const galleryId = String(item.galleryId || "").trim();
      const key = uploadId ? `upload:${uploadId}` : galleryId ? `gallery:${galleryId}` : "";
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const reference = await this.loadReference({
        referenceUploadId: uploadId,
        referenceGalleryId: galleryId,
      });
      if (reference) references.push(reference);
    }
    return references;
  }

  async listModels(args = {}) {
    await this.ensureReady();
    const cfg = await this.readConfig();
    const target = this.resolveProvider(cfg, args);
    const fallback = Array.from(
      new Set(
        (cfg.imageModels || [])
          .filter((entry) => entry.providerConfigId === target.id)
          .map((entry) => entry.model),
      ),
    );
    try {
      const transport = resolveTransport(this.ctx, target);
      const adapter = this.providerFor(target);
      const cacheKey = `${target.id}|${target.protocol || DEFAULT_IMAGE_PROTOCOL}|${transport.baseUrl}`;
      if (this._modelCache && this._modelCache.key === cacheKey && Date.now() - this._modelCache.at < 5 * 60 * 1000) {
        return { ...this._modelCache.value, cached: true };
      }
      const result = await adapter.listModels({
        baseUrl: transport.baseUrl,
        apiKey: transport.apiKey,
        headers: transport.headers,
        request: transport.request,
        timeoutMs: Math.min(15000, cfg.timeoutSec * 1000),
      });
      const value = { models: result.models, error: null };
      this._modelCache = { key: cacheKey, at: Date.now(), value };
      return { ...value, cached: false };
    } catch (error) {
      return {
        models: fallback,
        error: error.message || String(error),
        cached: false,
      };
    }
  }

  async testConnection(args = {}) {
    await this.ensureReady();
    const cfg = await this.readConfig();
    const target = this.resolveProvider(cfg, args);
    const transport = resolveTransport(this.ctx, target);
    const adapter = this.providerFor(target);
    return adapter.testConnection({
      baseUrl: transport.baseUrl,
      apiKey: transport.apiKey,
      headers: transport.headers,
      request: transport.request,
      timeoutMs: Math.min(15000, cfg.timeoutSec * 1000),
    });
  }

  async listPromptModels() {
    if (typeof this.ctx.llm?.listModels !== "function") {
      return { models: [], error: "宿主未提供文本模型列表能力" };
    }
    try {
      const models = await this.ctx.llm.listModels();
      return {
        models: (Array.isArray(models) ? models : [])
          .filter((model) => !model?.modelType || model.modelType === "text")
          .map((model) => ({
            id: String(model?.id || ""),
            name: String(model?.name || model?.id || ""),
            providerId: String(model?.providerId || ""),
            providerName: String(model?.providerName || ""),
            features: Array.isArray(model?.features)
              ? model.features.map((feature) => String(feature))
              : [],
            inputCapabilities: Array.isArray(model?.inputCapabilities)
              ? model.inputCapabilities.map((capability) => String(capability))
              : [],
          }))
          .filter((model) => model.id),
        error: null,
      };
    } catch (error) {
      return { models: [], error: error?.message || String(error) };
    }
  }

  async enhancePrompt(args = {}) {
    const prompt = String(args.prompt || "").trim();
    if (!prompt) throw new Error("请先写下画面描述");
    if (typeof this.ctx.llm?.complete !== "function") {
      throw new Error("宿主未提供文本模型能力，无法润色提示词");
    }

    const prefs = this.getPreferencesSync();
    const modelId = String(args.modelId || prefs.promptModelId || "").trim();
    if (!modelId) {
      throw new Error("请到「图片创作 → 设置 → 创作设置」选择提示词优化模型");
    }
    const images = (Array.isArray(args.images) ? args.images : [])
      .filter((item) => typeof item === "string" && item.startsWith("data:image/"))
      .slice(0, 8);
    let modelInfo = null;
    try {
      modelInfo =
        typeof this.ctx.llm.resolveModelInfo === "function"
          ? await this.ctx.llm.resolveModelInfo(modelId)
          : null;
    } catch {
      modelInfo = null;
    }
    const supportsVision =
      images.length > 0 &&
      Array.isArray(modelInfo?.inputCapabilities) &&
      modelInfo.inputCapabilities.includes("image");
    const systemPrompt =
      "你是图片生成提示词编辑。把用户的中文或英文描述改写成更适合图像模型的提示词，" +
      "保留主体、构图、光线、风格和关键细节，不要添加解释，只输出提示词本身。" +
      (supportsVision ? "参考图会随消息提供，请结合参考图中的主体、构图、光线和风格。" : "");

    if (supportsVision) {
      const text = await this.completePromptWithImages({
        modelInfo,
        prompt,
        images,
        system: systemPrompt,
      });
      return {
        text,
        model: modelInfo?.modelName || "",
        modelId,
        imagesUsed: true,
      };
    }

    const result = await this.ctx.llm.complete({
      modelId,
      messages: [{ role: "user", content: prompt }],
      system: systemPrompt,
      maxTokens: 500,
      purpose: "plugin:image-workbench:prompt-enhance",
    });
    const text = String(result?.text || "").trim();
    if (!text) throw new Error("提示词润色没有返回内容");
    return {
      text,
      model: result?.model || "",
      modelId,
      imagesUsed: false,
    };
  }

  async completePromptWithImages({ modelInfo, prompt, images, system }) {
    const provider =
      typeof this.ctx.providerHttp?.describe === "function"
        ? this.ctx.providerHttp.describe(modelInfo?.providerId || "")
        : null;
    if (!provider) throw new Error("提示词优化模型所属供应商不可用");
    const protocol = String(provider.protocol || "openai");
    let path;
    let body;
    if (protocol === "openai") {
      path = "/chat/completions";
      body = {
        model: modelInfo.modelName,
        messages: [
          { role: "system", content: system },
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              ...images.map((url) => ({ type: "image_url", image_url: { url } })),
            ],
          },
        ],
        max_tokens: 500,
      };
    } else if (protocol === "openai-response") {
      path = "/responses";
      body = {
        model: modelInfo.modelName,
        instructions: system,
        input: [
          {
            role: "user",
            content: [
              { type: "input_text", text: prompt },
              ...images.map((url) => ({ type: "input_image", image_url: url })),
            ],
          },
        ],
        max_output_tokens: 500,
      };
    } else {
      throw new Error(`提示词模型协议 ${protocol} 暂不支持参考图输入`);
    }

    const response = await this.ctx.providerHttp.request(provider.id, {
      method: "POST",
      path,
      headers: { "Content-Type": "application/json" },
      body: Buffer.from(JSON.stringify(body), "utf8"),
      timeoutMs: 120000,
    });
    const raw = response.body.toString("utf8");
    let payload = null;
    try {
      payload = raw ? JSON.parse(raw) : null;
    } catch {
      payload = null;
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new Error(
        payload?.error?.message ||
          payload?.message ||
          `提示词模型请求失败（HTTP ${response.statusCode}）`,
      );
    }
    let text = "";
    if (protocol === "openai") {
      const content = payload?.choices?.[0]?.message?.content;
      if (typeof content === "string") text = content;
      else if (Array.isArray(content)) {
        text = content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("");
      }
    } else {
      text =
        typeof payload?.output_text === "string"
          ? payload.output_text
          : Array.isArray(payload?.output)
            ? payload.output
                .flatMap((item) => (Array.isArray(item?.content) ? item.content : []))
                .map((part) => (typeof part?.text === "string" ? part.text : ""))
                .join("")
            : "";
    }
    const trimmed = String(text || "").trim();
    if (!trimmed) throw new Error("提示词润色没有返回内容");
    return trimmed;
  }

  getPreferencesSync() {
    return { ...DEFAULT_PREFERENCES, ...(this.preferences || {}) };
  }

  async getPreferences() {
    await this.ensureReady();
    return this.getPreferencesSync();
  }

  async loadPreferences() {
    const filePath = path.join(this.dataDir, "preferences.json");
    try {
      const raw = JSON.parse(await fs.promises.readFile(filePath, "utf8"));
      return this.normalizePreferences(raw);
    } catch {
      return { ...DEFAULT_PREFERENCES };
    }
  }

  async savePreferences(args = {}) {
    await this.ensureReady();
    const cfg = await this.readConfig();
    const merged = { ...this.getPreferencesSync(), ...(args || {}) };
    const next = this.reconcilePreferences(
      this.normalizePreferences(merged, this.activeCapabilities(cfg, merged)),
      cfg,
    );
    this.preferences = next;
    await writeJsonAtomic(path.join(this.dataDir, "preferences.json"), next);
    return next;
  }

  normalizePreferences(raw = {}, capsOverride = null) {
    const caps = capsOverride || this.provider.capabilities();
    const resolutions = Array.isArray(caps.resolutions) && caps.resolutions.length
      ? caps.resolutions
      : ["1K", "2K", "4K"];
    const maxCount = Math.min(MAX_COUNT, Number(caps.maxCount) || MAX_COUNT);
    return {
      ratio: pickString(raw.ratio, caps.ratios, DEFAULT_PREFERENCES.ratio),
      resolution: pickString(
        raw.resolution,
        resolutions,
        DEFAULT_PREFERENCES.resolution,
      ),
      count: clampInt(raw.count, DEFAULT_PREFERENCES.count, 1, maxCount),
      quality: pickString(raw.quality, caps.params.quality, DEFAULT_PREFERENCES.quality),
      background: pickString(raw.background, caps.params.background, DEFAULT_PREFERENCES.background),
      outputFormat: pickString(raw.outputFormat, caps.params.outputFormat, DEFAULT_PREFERENCES.outputFormat),
      compression: Math.round(clampNumber(raw.compression, DEFAULT_PREFERENCES.compression, 0, 100)),
      moderation: pickString(raw.moderation, caps.params.moderation, DEFAULT_PREFERENCES.moderation),
      randomSeed: raw.randomSeed !== false,
      sendSeed: raw.sendSeed === true,
      sendNegative: raw.sendNegative === true,
      promptModelId: String(raw.promptModelId || "").trim(),
      agentModelId: String(raw.agentModelId || "").trim(),
      imageModelId: String(raw.imageModelId || "").trim(),
      lastProviderConfigId: String(raw.lastProviderConfigId || "").trim(),
    };
  }
}

module.exports = ImageWorkbenchPlugin;
module.exports.default = ImageWorkbenchPlugin;
module.exports.ImageGenError = ImageGenError;
module.exports.PLUGIN_ID = PLUGIN_ID;
