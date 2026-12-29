import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { checkProviderPresets } from "./provider-presets.mjs";
import { checkRoundReferences } from "./round-references.mjs";
import { checkTileStatuses } from "./tile-status.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const bundlePath = path.resolve(here, "..", "dist", "ImageWorkbench.js");
const cssPath = path.resolve(here, "..", "dist", "ImageWorkbench.css");
if (!fs.existsSync(bundlePath)) {
  throw new Error("missing dist/ImageWorkbench.js; run npm run build first");
}
if (!fs.existsSync(cssPath)) {
  throw new Error("missing dist/ImageWorkbench.css; run npm run build first");
}
const css = fs.readFileSync(cssPath, "utf8");
for (const selector of ["input:focus-visible", "textarea:focus-visible", "select:focus-visible"]) {
  const pattern = new RegExp(`(^|})${selector.replace(/:/g, "\\:")}`);
  if (pattern.test(css)) {
    throw new Error(`unscoped ${selector} leaked into build CSS`);
  }
}

const dom = new JSDOM("<!doctype html><html><body><div id=\"app\"></div></body></html>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
});

const win = dom.window;
win.matchMedia =
  win.matchMedia ||
  ((query) => ({
    matches: false,
    media: String(query || ""),
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent() {
      return false;
    },
  }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "SVGElement",
  "Node",
  "Event",
  "CustomEvent",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "MutationObserver",
  "ResizeObserver",
]) {
  if (win[key] === undefined) continue;
  try {
    Object.defineProperty(globalThis, key, {
      value: win[key],
      configurable: true,
      writable: true,
    });
  } catch {
    // Node 已提供只读全局（如 navigator）时保留原值
  }
}
try {
  Object.defineProperty(globalThis, "window", {
    value: win,
    configurable: true,
    writable: true,
  });
} catch {
  globalThis.window = win;
}

const eventSources = [];
class SmokeEventSource {
  constructor(url) {
    this.url = url;
    this.onmessage = null;
    this.onerror = null;
    this.onopen = null;
    this.closed = false;
    eventSources.push(this);
  }
  emit(payload) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
  close() {
    this.closed = true;
  }
}
globalThis.EventSource = SmokeEventSource;
win.EventSource = SmokeEventSource;

const Vue = await import("vue");

const now = Date.now();

const bootstrapPayload = {
  config: {
    imageProviders: [
      {
        id: "host:p1",
        kind: "host",
        protocol: "openai-images",
        name: "Provider One",
        hostProviderId: "p1",
        baseUrl: "",
        hasApiKey: true,
        available: true,
      },
      {
        id: "manual:m1",
        kind: "manual",
        protocol: "openai-images",
        name: "Manual One",
        hostProviderId: "",
        baseUrl: "https://manual.example.test/v1",
        hasApiKey: true,
        available: true,
      },
      {
        id: "manual:ali",
        kind: "manual",
        protocol: "dashscope-images",
        name: "Aliyun",
        hostProviderId: "",
        baseUrl: "https://dashscope.aliyuncs.com",
        hasApiKey: true,
        available: true,
      },
    ],
    imageModels: [
      {
        id: "host:p1:gpt-image-test",
        providerConfigId: "host:p1",
        model: "gpt-image-test",
        maxReferences: 5,
      },
      {
        id: "manual:m1:manual-image",
        providerConfigId: "manual:m1",
        model: "manual-image",
      },
      {
        id: "manual:ali:qwen-image-2.1-pro",
        providerConfigId: "manual:ali",
        model: "qwen-image-2.1-pro",
        maxReferences: 10,
        capabilities: {
          modes: ["text", "image"],
          mask: true,
          maskFormat: "binary",
          maxCount: 4,
          maxReferences: 10,
          resolutions: ["1K", "2K"],
          ratios: ["1:1", "4:3", "16:9", "3:4", "9:16"],
          sizes: {
            "1:1": [1024, 1024],
            "4:3": [1152, 864],
            "16:9": [1280, 720],
            "3:4": [864, 1152],
            "9:16": [720, 1280],
          },
          params: {
            quality: ["auto"],
            background: ["auto"],
            outputFormat: ["png"],
            compression: false,
            moderation: ["auto"],
            seed: true,
            negativePrompt: false,
          },
        },
      },
      {
        id: "manual:ali:qwen-image-3.0-pro",
        providerConfigId: "manual:ali",
        model: "qwen-image-3.0-pro",
        maxReferences: 3,
        capabilities: {
          modes: ["text", "image"],
          mask: false,
          maskFormat: "alpha",
          maxCount: 4,
          maxReferences: 3,
          resolutions: ["1K", "2K"],
          ratios: ["1:1", "4:3", "16:9", "3:4", "9:16"],
          sizes: {
            "1:1": [1024, 1024],
            "4:3": [1152, 864],
            "16:9": [1280, 720],
            "3:4": [864, 1152],
            "9:16": [720, 1280],
          },
          params: {
            quality: ["auto"],
            background: ["auto"],
            outputFormat: ["png"],
            compression: false,
            moderation: ["auto"],
            seed: true,
            negativePrompt: true,
          },
        },
      },
    ],
    defaultSize: "1024x1024",
    timeoutSec: 120,
    i2iTransport: "auto",
    maxConcurrency: 4,
    batchSize: 1,
    templateMarketUrl: "https://cdn.jsdelivr.net/gh/test/image-prompt-templates@main/index.json",
  },
  capabilities: {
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
    params: {
      quality: ["auto", "low", "medium", "high"],
      background: ["auto", "opaque", "transparent"],
      outputFormat: ["png", "jpeg", "webp"],
      compression: true,
      moderation: ["auto", "low"],
      seed: false,
      negativePrompt: false,
    },
  },
  preferences: {
    ratio: "4:3",
    count: 1,
    quality: "auto",
    background: "auto",
    outputFormat: "png",
    compression: 90,
    moderation: "auto",
    randomSeed: true,
    sendSeed: false,
    sendNegative: false,
    promptModelId: "",
    agentModelId: "p1:agent",
    imageModelId: "host:p1:gpt-image-test",
    lastProviderConfigId: "host:p1",
  },
  gallery: { count: 0, bytes: 0 },
  jobs: [],
  agent: {
    id: "agent-thread",
    updatedAt: now,
    activeTurn: null,
    messages: [
      {
        id: "agent-user-1",
        role: "user",
        content: "画一只猫",
        status: "completed",
        createdAt: now,
        references: [],
      },
      {
        id: "agent-assistant-1",
        role: "assistant",
        content: "我来生成。",
        status: "completed",
        createdAt: now,
        blocks: [{ type: "text", text: "我来生成。" }],
        toolCalls: [
          {
            toolCallId: "call-1",
            name: "generate_image",
            arguments: '{"prompt":"一只猫"}',
            argumentsComplete: true,
          },
        ],
      },
      {
        id: "agent-tool-1",
        role: "tool",
        toolCallId: "call-1",
        name: "generate_image",
        content: '{"success":true}',
        status: "completed",
        isError: false,
        createdAt: now,
        imageIds: ["img-3"],
        images: [
          {
            id: "img-3",
            file: "img-3.png",
            mediaType: "image/png",
            bytes: 5,
            width: 1024,
            height: 1024,
            prompt: "一只猫",
            negativePrompt: "",
            model: "gpt-image-test",
            provider: "host:p1",
            mode: "text",
            size: "1024x1024",
            ratio: "1:1",
            seed: null,
            quality: "auto",
            background: "auto",
            outputFormat: "png",
            createdAt: now,
            parentId: null,
            revisedPrompt: null,
          },
        ],
      },
    ],
  },
  modelOptions: ["gpt-image-test"],
};

const roundOne = {
  id: "round-1",
  jobId: "job-a",
  prompt: "第一轮提示词",
  negativePrompt: "",
  mode: "text",
  providerConfigId: "host:p1",
  model: "gpt-image-test",
  ratio: "4:3",
  size: "1152x896",
  count: 1,
  batchSize: 1,
  batches: [],
  quality: "auto",
  background: "auto",
  outputFormat: "png",
  compression: 90,
  moderation: "auto",
  seed: null,
  sendSeed: false,
  sendNegative: false,
  reference: null,
  status: "completed",
  error: null,
  message: "生成完成",
  imageIds: ["img-1", "img-2"],
  images: [
    {
      id: "img-1",
      file: "img-1.png",
      mediaType: "image/png",
      bytes: 5,
      width: 1152,
      height: 896,
      prompt: "第一轮提示词",
      negativePrompt: "",
      model: "gpt-image-test",
      provider: "host:p1",
      mode: "text",
      size: "1152x896",
      ratio: "4:3",
      seed: null,
      quality: "auto",
      background: "auto",
      outputFormat: "png",
      favorite: false,
      createdAt: now,
      parentId: null,
      revisedPrompt: null,
    },
    {
      id: "img-2",
      file: "img-2.png",
      mediaType: "image/png",
      bytes: 5,
      width: 1152,
      height: 896,
      prompt: "第一轮提示词",
      negativePrompt: "",
      model: "gpt-image-test",
      provider: "host:p1",
      mode: "text",
      size: "1152x896",
      ratio: "4:3",
      seed: null,
      quality: "auto",
      background: "auto",
      outputFormat: "png",
      favorite: false,
      createdAt: now,
      parentId: null,
      revisedPrompt: null,
    },
  ],
  revisedPrompt: null,
  createdAt: now,
  startedAt: now,
  finishedAt: now,
};

win.__GuaDaShared__ = {
  vue: Vue,
  runtime: { dev: true },
  pluginApi: {
    baseURL: "/api/v1",
    call: async (_pluginId, method, _args) => {
      if (method === "bootstrap") {
        return { ...bootstrapPayload, settings: bootstrapPayload.settings || bootstrapPayload.config };
      }
      if (method === "list_rounds") {
        return { rounds: [roundOne], total: 25, limit: 20 };
      }
      if (method === "list_gallery") {
        return { items: [], total: 0, offset: 0, limit: 24, nextOffset: null };
      }
      if (method === "list_templates") {
        return {
          templates: [
            {
              id: "tpl-smoke-1",
              title_zh: "示例模板",
              title_en: "Smoke Template",
              prompt: "画一张 {@refpic1} 的海报，主题是 {@topic}",
              image: "images/tpl-smoke-1.webp",
              recommended_model: "GPT Image 2",
              ref_count: 1,
              variables: [{ name: "topic", default: "极简风" }],
              license: "CC0-1.0",
              attribution_required: false,
              source_url: "",
            },
          ],
          source: bootstrapPayload.config.templateMarketUrl,
          fetchedAt: Date.now(),
          stale: false,
          error: null,
        };
      }
      if (method === "retry_batch") {
        retryCalls.push(_args);
        return retryResponse;
      }
      if (method === "list_prompt_models") {
        return {
          models: [
            {
              id: "p1:agent",
              name: "Agent Model",
              providerId: "p1",
              providerName: "Provider One",
              features: ["text", "tools"],
              inputCapabilities: ["text"],
            },
          ],
          error: null,
        };
      }
      if (method === "start_generation") {
        submittedGeneration = _args;
        startCallCount += 1;
        const roundId = `round-test-${startCallCount}`;
        const batchCount = Math.max(1, Number(_args.count) || 1);
        return {
          jobId: "job-test",
          job: {
            id: "job-test",
            type: "generate",
            label: "文生图",
            status: "queued",
            stage: "queued",
            message: "排队中",
            createdAt: Date.now(),
            startedAt: null,
            finishedAt: null,
            progress: { index: 0, total: _args.count },
            result: null,
            error: null,
          },
          jobIds: Array.from({ length: batchCount }, (_item, index) => `job-test-${index + 1}`),
          jobs: [],
          roundId,
          round: {
            ...roundOne,
            id: roundId,            jobId: "job-test",
            prompt: _args.prompt,
            mode: _args.mode || "text",
            reference: _args.references?.[0] || null,
            references: _args.references || [],
            providerConfigId: bootstrapPayload.config.imageModels.find((item) => item.id === _args.imageModelId)?.providerConfigId || roundOne.providerConfigId,
            model: bootstrapPayload.config.imageModels.find((item) => item.id === _args.imageModelId)?.model || roundOne.model,
            status: "queued",
            message: "排队中",
            imageIds: [],
            images: [],
            ratio: _args.ratio,
            count: _args.count,
            batchSize: 1,
            batches: Array.from({ length: batchCount }, (_item, index) => ({
              index,
              requested: 1,
              jobId: `job-test-${index + 1}`,
              status: "queued",
              imageIds: [],
              actualCount: 0,
              warnings: [],
              error: null,
              startedAt: null,
              finishedAt: null,
            })),
            size: _args.size,
            createdAt: Date.now(),
            startedAt: null,
            finishedAt: null,
          },
        };
      }
      if (method === "get_preferences") return bootstrapPayload.preferences;
      return {};
    },
  },
};

let registered = null;
let submittedGeneration = null;
let startCallCount = 0;
let retryResponse = null;
const retryCalls = [];
win.__GuaDaModuleLoader__ = {
  register(id, exports) {
    if (id !== "image-workbench:ImageWorkbench") throw new Error(`unexpected id ${id}`);
    registered = exports;
  },
};

const code = fs.readFileSync(bundlePath, "utf8");
vm.runInThisContext(code, { filename: bundlePath });

if (!registered?.default) throw new Error("component was not registered");

const app = Vue.createApp(registered.default);
const errors = [];
app.config.warnHandler = (message) => errors.push(message);

const stubNames = [
  "GdTabs",
  "GdViewSwitch",
  "GdButton",
  "GdInput",
  "GdSelect",
  "GdInputNumber",
  "GdSlider",
  "GdCollapse",
  "GdDialog",
  "GdImageViewer",
  "GdEmpty",
  "GdTag",
  "GdAlert",
  "GdProgress",
  "GdSwitch",
  "GdTooltip",
  "GdCheckbox",
];
let imageViewerState = null;
function registerStubs(targetApp) {
  for (const name of stubNames) {
    targetApp.component(name, {
      name,
      props: ["modelValue", "options", "items", "tabs", "title", "name", "visible", "urls", "initialIndex", "placeholder", "type", "disabled", "loading", "plain", "block", "size"],
      emits: ["update:modelValue", "update:visible"],
      render() {
        if (name === "GdImageViewer") {
          imageViewerState = {
            visible: this.visible === true,
            urls: [...(this.urls || [])],
            initialIndex: this.initialIndex,
          };
        }
        // 让标签页可点击，便于验证切换视图后输入框状态
        if (name === "GdTabs") {
          const buttons = (this.tabs || []).map((tab) =>
            Vue.h(
              "button",
              {
                type: "button",
                "data-tab": tab.name,
                onClick: () => this.$emit("update:modelValue", tab.name),
              },
              tab.label,
            ),
          );
          return Vue.h("div", { "data-stub": name }, buttons);
        }
        // 二选一切换（供应商类型）：渲染成可点击按钮
        if (name === "GdViewSwitch") {
          const items = (this.items || []).map((item) =>
            Vue.h(
              "button",
              {
                type: "button",
                "data-switch": item.value,
                "aria-pressed": this.modelValue === item.value,
                onClick: () => this.$emit("update:modelValue", item.value),
              },
              item.label,
            ),
          );
          return Vue.h("div", { "data-stub": name }, items);
        }
        // 输入框：渲染真实 input，便于测试赋值与占位符
        if (name === "GdInput") {
          return Vue.h("input", {
            "data-stub": name,
            type: this.type === "password" ? "password" : "text",
            value: this.modelValue ?? "",
            placeholder: this.placeholder ?? "",
            onInput: (event) => this.$emit("update:modelValue", event.target.value),
          });
        }
        if (name === "GdButton") {
          return Vue.h(
            "button",
            {
              ...this.$attrs,
              "data-stub": name,
              type: "button",
              disabled: this.disabled === true,
            },
            this.$slots?.default?.(),
          );
        }
        if (name === "GdDialog") {
          return Vue.h("div", { "data-stub": name, "data-visible": this.modelValue === true }, [
            this.$slots?.default?.(),
            this.$slots?.footer?.(),
          ]);
        }
        return Vue.h("div", { "data-stub": name }, this.$slots?.default?.() || []);
      },
    });
  }
}
registerStubs(app);

app.mount(win.document.getElementById("app"));
await new Promise((resolve) => setTimeout(resolve, 120));

const root = win.document.getElementById("app");
const text = root.textContent || "";
if (!root.querySelector(".conversation")) throw new Error("conversation view did not render");
if (!root.querySelector(".composer")) throw new Error("composer did not render");
if (!root.querySelector(".round-card")) throw new Error("round card did not render");
if (!text.includes("第一轮提示词")) throw new Error("round prompt did not render");
if (!text.includes("gpt-image-test")) throw new Error("round model label did not render");
if (!text.includes("仅显示最近 20 次创作，更多历史请到图库查看")) {
  throw new Error("round limit hint did not render");
}
if (!text.includes("模型：gpt-image-test")) throw new Error("model chip did not render");
const ratioValues = Array.from(root.querySelectorAll(".ratio-choice")).map((el) =>
  el.getAttribute("data-ratio"),
);
for (const expected of ["1:1", "4:3", "3:4", "16:9", "9:16"]) {
  if (!ratioValues.includes(expected)) {
    throw new Error(`ratio ${expected} did not render`);
  }
}
if (ratioValues.length !== 5) throw new Error("expected 5 ratio choices");
const modelGroupTitles = Array.from(root.querySelectorAll(".model-group-title")).map(
  (el) => (el.textContent || "").trim(),
);
if (
  JSON.stringify(modelGroupTitles) !==
  JSON.stringify(["Provider One", "Manual One", "Aliyun"])
) {
  throw new Error(`model groups did not render by provider: ${modelGroupTitles.join(",")}`);
}
const modelGroupRows = Array.from(root.querySelectorAll(".model-group .model-row"));
if (modelGroupRows.length !== 4) throw new Error("model rows did not render inside groups");
if ((modelGroupRows[0].querySelector(".menu-label")?.textContent || "").trim() !== "gpt-image-test") {
  throw new Error("model group row should only show the model name");
}
const roundImages = Array.from(root.querySelectorAll(".round-images .tile img"));
if (roundImages.length !== 2) throw new Error("round images did not render");
if (!String(roundImages[1].getAttribute("src")).includes("img-2")) {
  throw new Error("last image should load first");
}
if (!String(roundImages[0].getAttribute("src")).startsWith("data:image/gif")) {
  throw new Error("earlier images should stay deferred");
}
if (!root.querySelector('[aria-label="开始生成"]')) throw new Error("send button did not render");
if (errors.length) throw new Error(`Vue warnings: ${errors.slice(0, 3).join(" | ")}`);

const promptEl = root.querySelector("#prompt");
if (!promptEl) throw new Error("prompt editor did not render");
if (promptEl.getAttribute("data-editor-handler") !== "true") {
  throw new Error("prompt editor handler attribute missing");
}
const editorHandler = promptEl.__editorHandler;
if (!editorHandler || typeof editorHandler.paste !== "function") {
  throw new Error("prompt editor handler missing");
}
editorHandler.paste("比例数量测试");
await new Promise((resolve) => setTimeout(resolve, 0));
if ((promptEl.textContent || "").trim() !== "比例数量测试") {
  throw new Error("editor handler paste did not reach the prompt");
}
const ratioButton = root.querySelector('[data-ratio="16:9"]');
if (!ratioButton) throw new Error("16:9 ratio button did not render");
ratioButton.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
const countButton = root.querySelector('[data-count="4"]');
if (!countButton) throw new Error("4-count button did not render");
countButton.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
await new Promise((resolve) => setTimeout(resolve, 0));
const sendButton = root.querySelector("#sendBtn");
sendButton.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
await new Promise((resolve) => setTimeout(resolve, 30));
if (!submittedGeneration) throw new Error("start_generation was not called");
if (submittedGeneration.ratio !== "16:9") {
  throw new Error(`submitted ratio mismatch: ${submittedGeneration.ratio}`);
}
if (Number(submittedGeneration.count) !== 4) {
  throw new Error(`submitted count mismatch: ${submittedGeneration.count}`);
}
if (submittedGeneration.size !== "1280x720") {
  throw new Error(`submitted size mismatch: ${submittedGeneration.size}`);
}
if ((promptEl.textContent || "").trim() !== "比例数量测试") {
  throw new Error("prompt should stay after generation submission");
}
const clearPromptButton = root.querySelector("#clearPromptBtn");
if (!clearPromptButton) throw new Error("clear prompt button did not render");
clearPromptButton.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
await new Promise((resolve) => setTimeout(resolve, 0));
if ((promptEl.textContent || "").trim() !== "") {
  throw new Error("clear prompt button did not clear the prompt");
}
if (root.querySelector("#clearPromptBtn")) {
  throw new Error("clear prompt button should hide after prompt is cleared");
}

// 切换标签页会卸载再重建输入框，已输入的文字必须保留
const tabButton = (name) => root.querySelector(`[data-stub="GdTabs"] [data-tab="${name}"]`);
const promptTextBeforeSwitch = "切换标签也要保留的文字";
const livePrompt = root.querySelector("#prompt");
livePrompt.textContent = promptTextBeforeSwitch;
livePrompt.dispatchEvent(new win.Event("input", { bubbles: true }));
await new Promise((resolve) => setTimeout(resolve, 0));
const galleryTab = tabButton("gallery");
if (!galleryTab) throw new Error("gallery tab did not render");
galleryTab.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
await new Promise((resolve) => setTimeout(resolve, 10));
if (root.querySelector(".composer")) {
  throw new Error("composer should unmount when leaving the create view");
}
const createTab = tabButton("create");
if (!createTab) throw new Error("create tab did not render");
createTab.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
await new Promise((resolve) => setTimeout(resolve, 20));
const restoredPrompt = root.querySelector("#prompt");
if (!restoredPrompt) throw new Error("prompt editor did not remount after returning to create");
if ((restoredPrompt.textContent || "").trim() !== promptTextBeforeSwitch) {
  throw new Error(
    `prompt text lost after tab switch: ${JSON.stringify(restoredPrompt.textContent || "")}`,
  );
}

const roundEventSources = eventSources.filter((source) =>
  String(source.url).includes("round-events"),
);
if (roundEventSources.length !== 1) {
  throw new Error(`expected one global round event source, got ${roundEventSources.length}`);
}
const partialRound = {
  ...roundOne,
  id: "round-partial",
  jobId: "job-partial-1",
  prompt: "批次失败占位",
  status: "partial",
  message: "部分完成：成功 2 张，失败 1 批",
  error: "上游批次失败",
  ratio: "9:16",
  count: 4,
  batchSize: 2,
  imageIds: ["img-1", "img-2"],
  images: roundOne.images,
  batches: [
    {
      index: 0,
      requested: 2,
      jobId: "job-partial-1",
      status: "completed",
      imageIds: ["img-1", "img-2"],
      actualCount: 2,
      warnings: [],
      error: null,
      startedAt: now,
      finishedAt: now,
    },
    {
      index: 1,
      requested: 2,
      jobId: "job-partial-2",
      status: "failed",
      imageIds: [],
      actualCount: 0,
      warnings: [],
      error: "上游批次失败",
      startedAt: now,
      finishedAt: now,
    },
  ],
  createdAt: now + 1,
  startedAt: now,
  finishedAt: now,
};
roundEventSources[0].emit({ type: "round", round: partialRound });
await new Promise((resolve) => setTimeout(resolve, 10));
const partialCard = root.querySelector('[data-round-status="partial"]');
if (!partialCard) throw new Error("partial round did not render from global SSE");
const partialGrid = partialCard.querySelector(".round-images");
if (partialGrid?.getAttribute("data-count") !== "4") {
  throw new Error("partial round grid should bucket to four columns");
}
if (partialGrid?.getAttribute("data-portrait") !== "true") {
  throw new Error("partial round should keep portrait layout");
}
if (partialCard.querySelectorAll(".batch-failed-tile").length !== 2) {
  throw new Error("failed batch should render one placeholder per requested image");
}
if (partialCard.querySelector(".round-batches")) {
  throw new Error("terminal partial round should not render batch text chips");
}
if (partialCard.querySelector(".round-status-line")) {
  throw new Error("terminal partial round with placeholders should not render status text");
}
if (!(partialCard.textContent || "").includes("第 2 批失败")) {
  throw new Error("failed batch placeholder did not render");
}
if (!(partialCard.textContent || "").includes("上游批次失败")) {
  throw new Error("failed batch reason did not render");
}
const retryButton = partialCard.querySelector(".batch-retry");
if (!retryButton || (retryButton.textContent || "").trim() !== "重试") {
  throw new Error("failed batch should render a retry button");
}
if (partialCard.querySelectorAll(".batch-retry").length !== 1) {
  throw new Error("retry button should render once per failed batch");
}
const retriedRound = {
  ...partialRound,
  status: "queued",
  message: "排队中",
  error: null,
  finishedAt: null,
  batches: partialRound.batches.map((batch) =>
    batch.index === 1
      ? { ...batch, status: "queued", imageIds: [], error: null, startedAt: null, finishedAt: null }
      : batch,
  ),
};
retryResponse = {
  jobId: "job-retry",
  job: null,
  jobIds: ["job-retry"],
  jobs: [],
  roundId: partialRound.id,
  round: retriedRound,
};
retryButton.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
await new Promise((resolve) => setTimeout(resolve, 30));
if (retryCalls.length !== 1) {
  throw new Error(`retry button should call retry_batch once, got ${retryCalls.length}`);
}
if (retryCalls[0]?.roundId !== partialRound.id || retryCalls[0]?.batchIndex !== 1) {
  throw new Error(`retry_batch args mismatch: ${JSON.stringify(retryCalls[0])}`);
}
const retryCard = root.querySelector('[data-round-status="queued"]');
if (!retryCard) throw new Error("retried round should switch back to queued");
if (retryCard.querySelector(".batch-failed-tile")) {
  throw new Error("retried batch should replace failure placeholders with pending tiles");
}
if (retryCard.querySelectorAll('.generation-tile[data-tile-status="queued"]').length !== 2) {
  throw new Error("retried batch should show requested static queued tiles in place");
}
if (retryCard.querySelector(".aurora-tile")) {
  throw new Error("queued retry must not look like it is already running");
}
if (retryCard.querySelectorAll(".round-images .tile").length !== 4) {
  throw new Error("completed images should stay while retried batch is pending");
}

editorHandler.paste("第二次并发提交");
await new Promise((resolve) => setTimeout(resolve, 0));
root.querySelector("#sendBtn").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
await new Promise((resolve) => setTimeout(resolve, 30));
if (startCallCount !== 2) {
  throw new Error(
    `should allow a second submission while another round is active (prompt=${JSON.stringify(
      promptEl.textContent || "",
    )}, disabled=${root.querySelector("#sendBtn")?.disabled}, calls=${startCallCount}, type=${root.querySelector("#typeLabel")?.textContent}, model=${root.querySelector("#modelLabel")?.textContent})`,
  );
}
if (!(root.textContent || "").includes("第二次并发提交")) {
  throw new Error("second active round did not render");
}
if (eventSources.filter((source) => String(source.url).includes("round-events")).length !== 1) {
  throw new Error("multiple active rounds should still share one global event source");
}

const aliyun21 = root.querySelector('[data-model="qwen-image-2.1-pro"]');
if (!aliyun21) throw new Error("Aliyun qwen-image-2.1-pro model row did not render");
aliyun21.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
await new Promise((resolve) => setTimeout(resolve, 20));
let resolutionValues = Array.from(root.querySelectorAll("[data-resolution]")).map((el) =>
  el.getAttribute("data-resolution"),
);
if (JSON.stringify(resolutionValues) !== JSON.stringify(["1K", "2K"])) {
  throw new Error(`DashScope resolutions should hide 4K, got ${resolutionValues.join(",")}`);
}
if (!root.querySelector('.tile-btn[aria-label="局部重绘"]')) {
  throw new Error("qwen-image-2.1-pro should show local repaint button");
}
if (!(root.querySelector("#modelLabel")?.textContent || "").includes("qwen-image-2.1-pro")) {
  throw new Error("model label should switch to qwen-image-2.1-pro");
}

const aliyun30 = root.querySelector('[data-model="qwen-image-3.0-pro"]');
if (!aliyun30) throw new Error("Aliyun qwen-image-3.0-pro model row did not render");
aliyun30.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
await new Promise((resolve) => setTimeout(resolve, 20));
resolutionValues = Array.from(root.querySelectorAll("[data-resolution]")).map((el) =>
  el.getAttribute("data-resolution"),
);
if (JSON.stringify(resolutionValues) !== JSON.stringify(["1K", "2K"])) {
  throw new Error(`qwen-image-3.0-pro resolutions mismatch: ${resolutionValues.join(",")}`);
}
if (root.querySelector('.tile-btn[aria-label="局部重绘"]')) {
  throw new Error("qwen-image-3.0-pro should hide local repaint button");
}

const gptModelRow = root.querySelector('[data-model="gpt-image-test"]');
gptModelRow.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
await new Promise((resolve) => setTimeout(resolve, 20));
resolutionValues = Array.from(root.querySelectorAll("[data-resolution]")).map((el) =>
  el.getAttribute("data-resolution"),
);
if (JSON.stringify(resolutionValues) !== JSON.stringify(["1K", "2K", "4K"])) {
  throw new Error(`OpenAI model should expose 4K resolution, got ${resolutionValues.join(",")}`);
}

await checkRoundReferences({
  win,
  root,
  roundOne,
  emitRound: (round) => roundEventSources[0].emit({ type: "round", round }),
  getViewer: () => imageViewerState,
  getSubmission: () => submittedGeneration,
});
if (errors.length) throw new Error(`Vue warnings after reference checks: ${errors.slice(0, 3).join(" | ")}`);
await checkTileStatuses({
  win,
  root,
  roundOne,
  emitRound: (round) => roundEventSources[0].emit({ type: "round", round }),
});
if (errors.length) throw new Error(`Vue warnings after tile status checks: ${errors.slice(0, 3).join(" | ")}`);

const typeButton = root.querySelector("#typeBtn");
if (!typeButton) throw new Error("type button did not render");
typeButton.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
await new Promise((resolve) => setTimeout(resolve, 0));
const agentMenuItem = root.querySelector('[data-type="agent"]');
if (!agentMenuItem) throw new Error("agent menu item did not render");
agentMenuItem.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
await new Promise((resolve) => setTimeout(resolve, 20));

if (!root.querySelector(".agent-thread")) throw new Error("agent thread did not render");
const agentText = root.textContent || "";
if (!agentText.includes("画一只猫") || !agentText.includes("我来生成。")) {
  throw new Error("agent messages did not render");
}
if (!agentText.includes("generate_image")) throw new Error("agent tool call did not render");
if (!agentText.includes("模型：Agent Model")) throw new Error("agent model chip did not render");
const agentImages = root.querySelectorAll(".agent-tool-result .tile img");
if (agentImages.length !== 1) throw new Error("agent generated image did not render");
if (!String(agentImages[0].getAttribute("src")).includes("img-3")) {
  throw new Error("agent generated image src is wrong");
}
if (errors.length) throw new Error(`Vue warnings after agent switch: ${errors.slice(0, 3).join(" | ")}`);

app.unmount();

win.__GuaDaShared__.runtime.dev = false;
const prodApp = Vue.createApp(registered.default);
const prodErrors = [];
prodApp.config.warnHandler = (message) => prodErrors.push(message);
registerStubs(prodApp);
prodApp.mount(win.document.getElementById("app"));
await new Promise((resolve) => setTimeout(resolve, 120));
const prodRoot = win.document.getElementById("app");
if (!prodRoot.querySelector("#typeBtn")) throw new Error("type button missing in production");
if (prodRoot.querySelector('[data-type="agent"]')) {
  throw new Error("agent entry should be hidden outside dev mode");
}
if (prodErrors.length) {
  throw new Error(`Vue warnings in production mode: ${prodErrors.slice(0, 3).join(" | ")}`);
}
prodApp.unmount();

win.localStorage.setItem("image-workbench:view", "settings");
const settingsApp = Vue.createApp(registered.default);
const settingsErrors = [];
settingsApp.config.warnHandler = (message) => settingsErrors.push(message);
registerStubs(settingsApp);
settingsApp.mount(win.document.getElementById("app"));
await new Promise((resolve) => setTimeout(resolve, 300));
const settingsRoot = win.document.getElementById("app");
const aliyunNav = Array.from(settingsRoot.querySelectorAll(".wb-provider")).find((el) =>
  (el.textContent || "").includes("Aliyun"),
);
if (!aliyunNav) {
  throw new Error(
    `Aliyun provider did not render in settings sidebar: ${(settingsRoot.textContent || "").slice(0, 300)}`,
  );
}
aliyunNav.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
await new Promise((resolve) => setTimeout(resolve, 20));
const settingsText = settingsRoot.textContent || "";
if (!settingsText.includes("服务商")) {
  throw new Error("settings provider form should render service preset field");
}
if (!settingsText.includes("DashScope 原生协议")) {
  throw new Error("DashScope provider form should render DashScope protocol hint");
}
await checkProviderPresets({ win, root: settingsRoot });
if (settingsErrors.length) {
  throw new Error(`Vue warnings in settings view: ${settingsErrors.slice(0, 3).join(" | ")}`);
}
settingsApp.unmount();

console.log("frontend smoke OK");
