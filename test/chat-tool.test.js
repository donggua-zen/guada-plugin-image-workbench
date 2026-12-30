"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ImageWorkbenchPlugin = require("../index.js");

function makePlugin(rawData) {
  const plugin = new ImageWorkbenchPlugin();
  const registrations = [];
  let disposed = 0;
  plugin.ctx = {
    storage: {
      dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "iw-chat-tool-")),
      getData: async () => rawData,
      getValue: async () => null,
      setValue: async () => {},
      deleteValue: async () => {},
    },
    tools: {
      register(definition) {
        registrations.push(definition);
        return () => {
          disposed += 1;
        };
      },
    },
  };
  return { plugin, registrations, disposed: () => disposed };
}

test("会话生图关闭时不注册工具", async () => {
  const { plugin, registrations } = makePlugin({
    chatToolEnabled: false,
    imageModels: [{ providerConfigId: "host:p1", model: "image-a" }],
  });
  await plugin.syncChatToolRegistration();
  assert.equal(registrations.length, 0);
});

test("会话生图开启时注册工具，关闭后注销", async () => {
  let data = {
    chatToolEnabled: true,
    imageModels: [{ providerConfigId: "host:p1", model: "image-a" }],
  };
  const plugin = new ImageWorkbenchPlugin();
  const registrations = [];
  let disposed = 0;
  plugin.ctx = {
    storage: {
      dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "iw-chat-tool-")),
      getData: async () => data,
    },
    tools: {
      register(definition) {
        registrations.push(definition);
        return () => {
          disposed += 1;
        };
      },
    },
  };
  await plugin.syncChatToolRegistration();
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].name, "image_workbench_generate");
  assert.match(registrations[0].description, /Keep the image prompt faithful to the user's intent/);
  assert.doesNotMatch(registrations[0].description, /model/i);
  assert.ok(registrations[0].parameters.prompt);
  assert.equal(registrations[0].parameters.model, undefined);

  data = { ...data, chatToolEnabled: false };
  await plugin.syncChatToolRegistration();
  assert.equal(disposed, 1);
});

test("会话生图注入的描述里不带任何模型信息", async () => {
  const { plugin, registrations } = makePlugin({
    chatToolEnabled: true,
    imageModels: [{ providerConfigId: "host:p1", model: "image-a" }],
    chatToolModelId: "host:p1:image-a",
    chatToolPrompt:
      "Generate an image for the user. The image model is configured by the user in plugin settings, do not choose a model. 模型由设置决定，不要询问。Keep prompts faithful to the user's intent.",
  });
  await plugin.syncChatToolRegistration();
  const description = registrations[0].description;
  assert.doesNotMatch(description, /model/i);
  assert.doesNotMatch(description, /模型/);
  assert.match(description, /faithful to the user's intent/);
  assert.match(description, /Generate an image for the user\./);
});

function stubGeneration(plugin, calls) {
  plugin.ensureReady = async () => {};
  plugin.capabilitiesFor = () => ({
    ratios: ["1:1"],
    maxCount: 4,
    sizes: { "1:1": [1024, 1024] },
  });
  plugin.getPreferencesSync = () => ({
    ratio: "1:1",
    count: 1,
    quality: "auto",
    background: "auto",
    outputFormat: "png",
    compression: 90,
    moderation: "auto",
  });
  plugin.startGeneration = async (args) => {
    calls.push(args);
    return { roundId: "round-1", jobId: "job-1", jobIds: ["job-1"] };
  };
  plugin.waitForGeneration = async () => ({ result: { images: [{ id: "image-1" }] } });
}

test("会话生图固定使用设置里的模型，不回退到列表第一个", async () => {
  const { plugin } = makePlugin({
    chatToolEnabled: true,
    imageProviders: [
      { id: "host:p1", kind: "host", hostProviderId: "p1", name: "P1" },
    ],
    imageModels: [
      { providerConfigId: "host:p1", model: "image-a" },
      { providerConfigId: "host:p1", model: "image-b" },
    ],
    chatToolModelId: "host:p1:image-b",
  });
  const calls = [];
  stubGeneration(plugin, calls);
  const result = await plugin.runChatTool({ prompt: "画一只猫" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].imageModelId, "host:p1:image-b");
  assert.equal(result.success, true);
  assert.equal(result.model, undefined, "工具结果不应把模型名回传给 AI");
  assert.deepEqual(Object.keys(result).sort(), ["images", "jobId", "jobIds", "prompt", "roundId", "success"]);
});

test("会话生图的模型被删掉时直接报错，不静默改用其它模型", async () => {
  const { plugin } = makePlugin({
    chatToolEnabled: true,
    imageProviders: [
      { id: "host:p1", kind: "host", hostProviderId: "p1", name: "P1" },
    ],
    imageModels: [{ providerConfigId: "host:p1", model: "image-a" }],
    chatToolModelId: "host:p1:missing",
  });
  const calls = [];
  stubGeneration(plugin, calls);
  await assert.rejects(
    () => plugin.runChatTool({ prompt: "画一只猫" }),
    /会话生图暂不可用/,
  );
  assert.equal(calls.length, 0, "模型不可用时不应发起生成");
});

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function makeReferenceFixture() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "iw-chat-ref-"));
  const workspace = path.join(workDir, "workspace");
  fs.mkdirSync(path.join(workspace, "img"), { recursive: true });
  const imagePath = path.join(workspace, "img", "ref.png");
  fs.writeFileSync(imagePath, ONE_PIXEL_PNG);
  const textPath = path.join(workspace, "img", "note.txt");
  fs.writeFileSync(textPath, "not an image");
  return { workDir, workspace, imagePath, textPath };
}

test("会话生图工具对外提供 reference_image 参数", async () => {
  const { plugin, registrations } = makePlugin({
    chatToolEnabled: true,
    imageProviders: [
      { id: "host:p1", kind: "host", hostProviderId: "p1", name: "P1" },
    ],
    imageModels: [{ providerConfigId: "host:p1", model: "image-a" }],
    chatToolModelId: "host:p1:image-a",
  });
  await plugin.syncChatToolRegistration();
  const params = registrations[0].parameters;
  assert.ok(params.reference_image, "tool should expose reference_image");
  assert.equal(params.reference_image.type, "string");
  assert.equal(params.reference_image.required, false);
  assert.doesNotMatch(registrations[0].description, /model/i);
});

test("传 reference_image 时按图生图跑，并把文件入库成 uploadId", async () => {
  const fixture = makeReferenceFixture();
  const { plugin } = makePlugin({
    chatToolEnabled: true,
    imageProviders: [
      { id: "host:p1", kind: "host", hostProviderId: "p1", name: "P1" },
    ],
    imageModels: [{ providerConfigId: "host:p1", model: "image-a" }],
    chatToolModelId: "host:p1:image-a",
  });
  const calls = [];
  stubGeneration(plugin, calls);
  plugin.workDir = fixture.workDir;
  try {
    const result = await plugin.runChatTool(
      { prompt: "改成水彩风", reference_image: "img/ref.png" },
      undefined,
      { session: { workspacePath: fixture.workspace, sessionId: "s1" } },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].mode, "image", "参考图存在时应走图生图");
    assert.equal(calls[0].references.length, 1);
    const uploadId = calls[0].references[0].uploadId;
    assert.ok(uploadId, "reference should be stored as uploadId");
    const stored = path.join(fixture.workDir, "uploads", `${uploadId}.png`);
    assert.ok(fs.existsSync(stored), "reference image should be copied into uploads");
    assert.equal(result.success, true);
  } finally {
    fs.rmSync(fixture.workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("reference_image 只允许会话目录或工作区内的文件", async () => {
  const fixture = makeReferenceFixture();
  const { plugin } = makePlugin({
    chatToolEnabled: true,
    imageProviders: [
      { id: "host:p1", kind: "host", hostProviderId: "p1", name: "P1" },
    ],
    imageModels: [{ providerConfigId: "host:p1", model: "image-a" }],
    chatToolModelId: "host:p1:image-a",
  });
  const calls = [];
  stubGeneration(plugin, calls);
  plugin.workDir = fixture.workDir;
  try {
    const outside = path.join(os.tmpdir(), "iw-outside-ref.png");
    fs.writeFileSync(outside, ONE_PIXEL_PNG);
    try {
      await assert.rejects(
        () =>
          plugin.runChatTool(
            { prompt: "改图", reference_image: outside },
            undefined,
            { session: { workspacePath: fixture.workspace, sessionId: "s1" } },
          ),
        /可读范围/,
      );
    } finally {
      fs.rmSync(outside, { force: true });
    }
    await assert.rejects(
      () =>
        plugin.runChatTool(
          { prompt: "改图", reference_image: "img/note.txt" },
          undefined,
          { session: { workspacePath: fixture.workspace, sessionId: "s1" } },
        ),
      /不是有效图片/,
    );
    assert.equal(calls.length, 0, "非法参考图不应发起生成");
  } finally {
    fs.rmSync(fixture.workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});
