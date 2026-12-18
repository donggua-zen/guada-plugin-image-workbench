"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const ImageWorkbenchPlugin = require("../index.js");

function makePlugin(overrides = {}) {
  const plugin = new ImageWorkbenchPlugin();
  const calls = [];
  plugin.ctx = {
    llm: {
      complete: async (options) => {
        calls.push(options);
        return { text: "optimized prompt", model: "text-model" };
      },
      listModels: async () => [
        { id: "p1:text-a", name: "Text A", modelType: "text", providerId: "p1", providerName: "P1" },
        { id: "p1:text-b", name: "Text B", modelType: "text", providerId: "p1", providerName: "P1" },
        { id: "p1:image", name: "Image", modelType: "image", providerId: "p1", providerName: "P1" },
      ],
      ...overrides,
    },
  };
  return { plugin, calls };
}

test("enhancePrompt 使用设置里的 promptModelId，且不依赖会话", async () => {
  const { plugin, calls } = makePlugin();
  plugin.preferences = { promptModelId: "p1:text-a" };

  const result = await plugin.enhancePrompt({ prompt: "一只猫" });

  assert.equal(result.text, "optimized prompt");
  assert.equal(result.modelId, "p1:text-a");
  assert.equal(calls[0].modelId, "p1:text-a");
  assert.equal(calls[0].purpose, "plugin:image-workbench:prompt-enhance");
  assert.equal(calls[0].messages[0].content, "一只猫");
  assert.equal(Object.prototype.hasOwnProperty.call(calls[0], "sessionId"), false);
});

test("enhancePrompt 允许请求级 modelId 覆盖设置", async () => {
  const { plugin, calls } = makePlugin();
  plugin.preferences = { promptModelId: "p1:text-a" };

  await plugin.enhancePrompt({ prompt: "一只猫", modelId: "p1:text-b" });

  assert.equal(calls[0].modelId, "p1:text-b");
});

test("enhancePrompt 未选择模型时 fail-loud，不调用宿主模型", async () => {
  const { plugin, calls } = makePlugin();
  plugin.preferences = { promptModelId: "" };

  await assert.rejects(
    () => plugin.enhancePrompt({ prompt: "一只猫" }),
    /请到「图片创作工作台 → 设置 → 创作设置」选择提示词优化模型/,
  );
  assert.equal(calls.length, 0);
});

test("listPromptModels 映射宿主文本模型且不带凭据", async () => {
  const { plugin } = makePlugin();
  const result = await plugin.listPromptModels();

  assert.deepEqual(result.models, [
    { id: "p1:text-a", name: "Text A", providerId: "p1", providerName: "P1", features: [], inputCapabilities: [] },
    { id: "p1:text-b", name: "Text B", providerId: "p1", providerName: "P1", features: [], inputCapabilities: [] },
  ]);
  assert.equal(JSON.stringify(result).includes("apiKey"), false);
});

test("vision 提示词模型会收到缩放后的参考图", async () => {
  const requests = [];
  const llmCalls = [];
  const plugin = new ImageWorkbenchPlugin();
  plugin.ctx = {
    llm: {
      resolveModelInfo: async () => ({
        id: "p1:vision",
        modelName: "vision-model",
        providerId: "p1",
        features: ["vision"],
        inputCapabilities: ["text", "image"],
      }),
      complete: async (options) => {
        llmCalls.push(options);
        return { text: "text fallback", model: "vision-model" };
      },
    },
    providerHttp: {
      describe: () => ({ id: "p1", protocol: "openai" }),
      request: async (providerId, request) => {
        requests.push({ providerId, request });
        return {
          statusCode: 200,
          headers: {},
          body: Buffer.from(
            JSON.stringify({ choices: [{ message: { content: "vision optimized" } }] }),
          ),
        };
      },
    },
  };
  plugin.preferences = { promptModelId: "p1:vision" };

  const image = "data:image/jpeg;base64,AAAA";
  const result = await plugin.enhancePrompt({ prompt: "一只猫", images: [image] });

  assert.equal(result.text, "vision optimized");
  assert.equal(result.imagesUsed, true);
  assert.equal(llmCalls.length, 0);
  assert.equal(requests.length, 1);
  const body = JSON.parse(requests[0].request.body.toString("utf8"));
  const content = body.messages[1].content;
  assert.equal(content[0].text, "一只猫");
  assert.equal(content[1].image_url.url, image);
});

test("非 vision 模型会忽略参考图并走文本调用", async () => {
  const { plugin, calls } = makePlugin({
    resolveModelInfo: async () => ({
      id: "p1:text-a",
      modelName: "text-model",
      providerId: "p1",
      features: [],
      inputCapabilities: ["text"],
    }),
  });
  plugin.preferences = { promptModelId: "p1:text-a" };

  const result = await plugin.enhancePrompt({
    prompt: "一只猫",
    images: ["data:image/jpeg;base64,AAAA"],
  });

  assert.equal(result.imagesUsed, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].messages[0].content, "一只猫");
});
