"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ImageWorkbenchPlugin = require("../index.js");

const CAPABILITIES = {
  modes: ["text", "image"],
  maxCount: 4,
  ratios: ["1:1"],
  sizes: { "1:1": [1024, 1024] },
  params: {
    quality: ["auto"],
    background: ["auto"],
    outputFormat: ["png"],
    compression: true,
    moderation: ["auto"],
    seed: false,
    negativePrompt: false,
  },
};

function makePlugin(rawConfig) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "iw-models-"));
  const captured = [];
  const jobs = [];
  const listModelsCalls = [];
  const testConnectionCalls = [];
  const provider = {
    capabilities: () => CAPABILITIES,
    generate: async (params) => {
      captured.push(params);
      return {
        images: [{ buffer: Buffer.from("image") }],
        revisedPrompt: null,
        transport: "test",
      };
    },
    listModels: async (options) => {
      listModelsCalls.push(options);
      return { models: [] };
    },
    testConnection: async (options) => {
      testConnectionCalls.push(options);
      return { ok: true };
    },
  };
  const savedImages = new Map();
  const plugin = new ImageWorkbenchPlugin({
    provider,
    storeFactory: () => ({
      init: async () => {},
      stats: () => ({ count: savedImages.size, bytes: 0 }),
      saveGenerated: async (_buffer, meta) => {
        const item = {
          id: "image-1",
          file: "image-1.png",
          mediaType: "image/png",
          bytes: 5,
          width: 1024,
          height: 1024,
          createdAt: Date.now(),
          parentId: null,
          revisedPrompt: null,
          ...meta,
        };
        savedImages.set(item.id, item);
        return item;
      },
      get: (id) => savedImages.get(id) || null,
    }),
    jobsFactory: () => ({
      init: async () => {},
      listActive: () => [],
      subscribe: () => () => {},
      shutdown: async () => {},
      create: (options) => {
        const job = { id: "job-1", ...options };
        jobs.push(job);
        return job;
      },
      get: () => null,
    }),
  });
  const raw = {
    imageProviders: [
      { id: "host:p1", kind: "host", hostProviderId: "p1", name: "P1", baseUrl: "" },
      {
        id: "host:p2",
        kind: "host",
        hostProviderId: "p2",
        name: "P2",
        baseUrl: "https://relay.test/v1",
      },
      {
        id: "manual:m1",
        kind: "manual",
        name: "M1",
        baseUrl: "https://manual.test/v1",
        apiKey: "sk-manual",
      },
    ],
    imageModels: [
      { id: "host:p1:image-a", providerConfigId: "host:p1", model: "image-a" },
      { id: "host:p2:image-b", providerConfigId: "host:p2", model: "image-b" },
      { id: "manual:m1:image-c", providerConfigId: "manual:m1", model: "image-c" },
    ],
    ...rawConfig,
  };
  plugin.ctx = {
    plugin: { dir: "", dataDir },
    storage: {
      dataDir,
      getData: async () => ({ ...raw }),
      getValue: async () => null,
      setValue: async (key, value) => {
        raw[key] = value;
      },
      deleteValue: async (key) => {
        delete raw[key];
      },
    },
    providerHttp: {
      listProviders: () => [],
      describe: (id) => ({
        id,
        name: id,
        type: "openai",
        protocol: "openai",
        apiUrl: `https://${id}.test`,
        baseUrl: `https://${id}.test/v1`,
        hasCredentials: true,
      }),
      request: async () => ({ statusCode: 200, headers: {}, body: Buffer.from("{}") }),
    },
    llm: { listModels: async () => [], complete: async () => ({ text: "" }) },
  };
  return {
    plugin,
    raw,
    captured,
    jobs,
    dataDir,
    listModelsCalls,
    testConnectionCalls,
  };
}

test("startGeneration 使用选中模型所属供应商", async () => {
  const { plugin, captured, jobs, dataDir } = makePlugin();
  try {
    const started = await plugin.startGeneration({
      prompt: "一只猫",
      imageModelId: "host:p2:image-b",
    });
    assert.equal(started.job.params.model, "image-b");
    assert.ok(started.roundId);
    assert.equal(started.round.model, "image-b");
    assert.equal(started.job.params.roundId, started.roundId);
    await jobs[0].run({ id: "job-1" }, new AbortController().signal, () => {});
    assert.equal(captured[0].model, "image-b");
    assert.equal(captured[0].baseUrl, "https://relay.test/v1");
    assert.equal(typeof captured[0].request, "function");
    assert.equal(captured[0].apiKey, undefined);
    const page = await plugin.listRounds({ limit: 20 });
    assert.equal(page.total, 1);
    assert.equal(page.rounds[0].status, "completed");
    assert.equal(page.rounds[0].imageIds.length, 1);
    assert.equal(page.rounds[0].images[0].id, "image-1");
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("startGeneration 可切换到手动供应商并隔离 Key", async () => {
  const { plugin, captured, jobs, dataDir } = makePlugin();
  try {
    await plugin.startGeneration({
      prompt: "一只猫",
      imageModelId: "manual:m1:image-c",
    });
    await jobs[0].run({ id: "job-1" }, new AbortController().signal, () => {});
    assert.equal(captured[0].model, "image-c");
    assert.equal(captured[0].baseUrl, "https://manual.test/v1");
    assert.equal(captured[0].apiKey, "sk-manual");
    assert.equal(captured[0].request, null);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("显式指定不存在的模型时 fail-loud", async () => {
  const { plugin, jobs, dataDir } = makePlugin();
  try {
    await assert.rejects(
      () => plugin.startGeneration({ prompt: "一只猫", imageModelId: "host:p1:missing" }),
      /所选图像模型已不存在/,
    );
    assert.equal(jobs.length, 0);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("没有添加任何图像模型时给出明确错误", async () => {
  const { plugin, jobs, dataDir } = makePlugin({ imageModels: [] });
  try {
    await assert.rejects(
      () => plugin.startGeneration({ prompt: "一只猫" }),
      /还没有添加生图模型/,
    );
    assert.equal(jobs.length, 0);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("RPC list_models / test_connection 支持供应商草稿", async () => {
  const { plugin, listModelsCalls, testConnectionCalls, dataDir } = makePlugin();
  try {
    const rpc = {};
    plugin.ctx = {
      ...plugin.ctx,
      slots: { register: () => {} },
      rpc: { register: (handlers) => Object.assign(rpc, handlers) },
      routes: { register: () => {} },
    };
    plugin.apply(plugin.ctx);

    await rpc.list_models({
      providerConfigId: "manual:draft",
      providerConfig: {
        id: "manual:draft",
        kind: "manual",
        name: "Draft",
        baseUrl: "https://draft.test/v1",
        apiKey: "sk-draft",
      },
    });
    assert.equal(listModelsCalls[0].baseUrl, "https://draft.test/v1");
    assert.equal(listModelsCalls[0].apiKey, "sk-draft");

    await rpc.test_connection({
      providerConfigId: "host:p2",
      providerConfig: {
        id: "host:p2",
        kind: "host",
        hostProviderId: "p2",
        baseUrl: "https://override.test/v1",
      },
    });
    assert.equal(testConnectionCalls[0].baseUrl, "https://override.test/v1");
    assert.equal(typeof testConnectionCalls[0].request, "function");
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});
