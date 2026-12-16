import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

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

const Vue = await import("vue");

const now = Date.now();

const bootstrapPayload = {
  config: {
    imageProviders: [
      {
        id: "host:p1",
        kind: "host",
        name: "Provider One",
        hostProviderId: "p1",
        baseUrl: "",
        hasApiKey: true,
        available: true,
      },
      {
        id: "manual:m1",
        kind: "manual",
        name: "Manual One",
        hostProviderId: "",
        baseUrl: "https://manual.example.test/v1",
        hasApiKey: true,
        available: true,
      },
    ],
    imageModels: [
      {
        id: "host:p1:gpt-image-test",
        providerConfigId: "host:p1",
        model: "gpt-image-test",
      },
      {
        id: "manual:m1:manual-image",
        providerConfigId: "manual:m1",
        model: "manual-image",
      },
    ],
    defaultSize: "1024x1024",
    timeoutSec: 120,
    i2iTransport: "auto",
  },
  capabilities: {
    modes: ["text", "image"],
    maxCount: 4,
    ratios: ["1:1", "4:3", "16:9", "3:4", "9:16"],
    sizes: {
      "1:1": [1024, 1024],
      "4:3": [1152, 896],
      "16:9": [1344, 768],
      "3:4": [896, 1152],
      "9:16": [768, 1344],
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
    call: async (_pluginId, method) => {
      if (method === "bootstrap") return bootstrapPayload;
      if (method === "list_rounds") {
        return { rounds: [roundOne], total: 25, limit: 20 };
      }
      if (method === "list_gallery") {
        return { items: [], total: 0, offset: 0, limit: 24, nextOffset: null };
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
      if (method === "get_preferences") return bootstrapPayload.preferences;
      return {};
    },
  },
};

let registered = null;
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
function registerStubs(targetApp) {
  for (const name of stubNames) {
    targetApp.component(name, {
      name,
      props: ["modelValue", "options", "items", "tabs", "title", "name", "visible", "urls", "initialIndex"],
      emits: ["update:modelValue", "update:visible"],
      render() {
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
if (JSON.stringify(modelGroupTitles) !== JSON.stringify(["Provider One", "Manual One"])) {
  throw new Error(`model groups did not render by provider: ${modelGroupTitles.join(",")}`);
}
const modelGroupRows = Array.from(root.querySelectorAll(".model-group .model-row"));
if (modelGroupRows.length !== 2) throw new Error("model rows did not render inside groups");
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

console.log("frontend smoke OK");
