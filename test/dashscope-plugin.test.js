"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ImageWorkbenchPlugin = require("../index.js");
const dashscopeImages = require("../lib/providers/dashscope-images.js");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=",
  "base64",
);

const OPENAI_CAPS = {
  modes: ["text", "image"],
  mask: true,
  maskFormat: "alpha",
  maxCount: 4,
  maxReferences: 8,
  resolutions: ["1K", "2K", "4K"],
  ratios: ["1:1"],
  sizes: { "1:1": [1024, 1024] },
  params: {
    quality: ["auto"],
    background: ["auto"],
    outputFormat: ["png"],
    compression: false,
    moderation: ["auto"],
    seed: false,
    negativePrompt: false,
  },
};

function tempDir(prefix = "iw-dashscope-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makePlugin(rawConfig = {}) {
  const dataDir = tempDir();
  const raw = {
    imageProviders: [
      {
        id: "manual:ali",
        kind: "manual",
        protocol: "dashscope-images",
        name: "阿里云百炼",
        baseUrl: "https://dashscope.aliyuncs.com",
        apiKey: "sk-ali-secret",
      },
    ],
    imageModels: [
      {
        id: "manual:ali:qwen-image-2.1-pro",
        providerConfigId: "manual:ali",
        model: "qwen-image-2.1-pro",
        maxReferences: 10,
      },
      {
        id: "manual:ali:qwen-image-3.0-pro",
        providerConfigId: "manual:ali",
        model: "qwen-image-3.0-pro",
        maxReferences: 5,
      },
    ],
    ...rawConfig,
  };
  const images = new Map();
  const imageList = [];
  const jobs = [];
  let imageSeq = 0;
  let jobSeq = 0;
  const openaiCalls = [];
  const dashscopeCalls = [];
  const dashListCalls = [];
  const dashTestCalls = [];

  const openaiProvider = {
    capabilities: () => OPENAI_CAPS,
    generate: async (params) => {
      openaiCalls.push(params);
      return { images: [{ buffer: PNG }], revisedPrompt: null, transport: "openai" };
    },
    listModels: async () => ({ models: ["openai-model"] }),
    testConnection: async () => ({ ok: true, modelCount: 1 }),
  };
  const dashscopeProvider = {
    capabilities: (options) => dashscopeImages.capabilities(options),
    generate: async (params) => {
      dashscopeCalls.push(params);
      return {
        images: [{ buffer: PNG }],
        revisedPrompt: null,
        transport: "dashscope-async",
        taskId: "task-test",
      };
    },
    listModels: async (options) => {
      dashListCalls.push(options);
      return { models: ["qwen-image-2.1-pro", "qwen-image-3.0-pro"] };
    },
    testConnection: async (options) => {
      dashTestCalls.push(options);
      return { ok: true, latencyMs: 1, modelCount: 2 };
    },
  };

  const store = {
    init: async () => {},
    stats: () => ({ count: images.size, bytes: 0 }),
    saveGenerated: async (_buffer, meta) => {
      imageSeq += 1;
      const item = {
        id: `image-${imageSeq}`,
        file: `image-${imageSeq}.png`,
        mediaType: "image/png",
        bytes: PNG.length,
        width: 1,
        height: 1,
        parentId: null,
        revisedPrompt: null,
        createdAt: Date.now(),
        ...meta,
      };
      images.set(item.id, item);
      imageList.push(item);
      return item;
    },
    get: (id) => images.get(id) || null,
    getImagePath: (id) => {
      const item = images.get(id);
      if (!item) return null;
      return path.join(dataDir, item.file);
    },
    list: () => ({ items: imageList.slice().reverse(), total: imageList.length, offset: 0, limit: 24, nextOffset: null }),
    remove: async (id) => {
      images.delete(id);
    },
  };

  const jobsManager = {
    init: async () => {},
    listActive: () => [],
    subscribe: () => () => {},
    shutdown: async () => {},
    create: (def) => {
      jobSeq += 1;
      const id = `job-${jobSeq}`;
      const job = {
        id,
        status: "queued",
        params: def.params,
        run: def.run,
      };
      jobs.push(job);
      return { id, params: def.params, status: "queued" };
    },
    get: () => null,
    cancel: (id) => {
      const job = jobs.find((item) => item.id === id);
      if (!job) throw new Error("任务不存在");
      job.status = "cancelled";
      return { id, status: "cancelled" };
    },
  };

  const plugin = new ImageWorkbenchPlugin({
    provider: openaiProvider,
    dashscopeProvider,
    storeFactory: () => store,
    jobsFactory: () => jobsManager,
  });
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
      describe: () => null,
      request: async () => ({ statusCode: 200, headers: {}, body: Buffer.from("{}") }),
    },
    llm: { listModels: async () => [], complete: async () => ({ text: "" }) },
  };
  return {
    plugin,
    raw,
    dataDir,
    jobs,
    images,
    openaiCalls,
    dashscopeCalls,
    dashListCalls,
    dashTestCalls,
  };
}

async function addImage(plugin, dataDir, meta = {}) {
  const item = await plugin.store.saveGenerated(PNG, { prompt: "ref", ...meta });
  fs.writeFileSync(path.join(dataDir, item.file), PNG);
  return item;
}

test("bootstrap 暴露供应商协议、模型能力与当前模型能力，且不泄露 Key", async () => {
  const { plugin, dataDir } = makePlugin();
  try {
    await plugin.savePreferences({ imageModelId: "manual:ali:qwen-image-2.1-pro" });
    const data = await plugin.bootstrap();
    const provider = data.config.imageProviders[0];
    assert.equal(provider.protocol, "dashscope-images");
    assert.equal(JSON.stringify(data).includes("sk-ali-secret"), false);

    const model21 = data.config.imageModels.find((entry) => entry.model === "qwen-image-2.1-pro");
    const model30 = data.config.imageModels.find((entry) => entry.model === "qwen-image-3.0-pro");
    assert.equal(model21.capabilities.mask, true);
    assert.equal(model21.capabilities.maxReferences, 10);
    assert.equal(model30.capabilities.mask, false);
    assert.equal(model30.capabilities.maxReferences, 3);
    assert.equal(model30.capabilities.params.negativePrompt, true);
    assert.deepEqual(model30.capabilities.resolutions, ["1K", "2K"]);

    assert.equal(data.capabilities.mask, true);
    assert.equal(data.capabilities.params.negativePrompt, false);
    assert.deepEqual(data.capabilities.resolutions, ["1K", "2K"]);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("startGeneration 按供应商协议分发并执行模型能力约束", async () => {
  const { plugin, dataDir, jobs, dashscopeCalls, openaiCalls } = makePlugin();
  try {
    await plugin.savePreferences({ imageModelId: "manual:ali:qwen-image-2.1-pro" });
    const first = await addImage(plugin, dataDir, { prompt: "a" });
    const second = await addImage(plugin, dataDir, { prompt: "b" });

    const started = await plugin.startGeneration({
      mode: "image",
      prompt: "融合",
      imageModelId: "manual:ali:qwen-image-2.1-pro",
      references: [{ galleryId: first.id }, { galleryId: second.id }],
      sendSeed: true,
      seed: 123,
      sendNegative: true,
      negativePrompt: "不要模糊",
    });
    const round = plugin.rounds.get(started.roundId);
    assert.equal(round.sendSeed, true);
    assert.equal(round.seed, 123);
    assert.equal(round.sendNegative, false);
    assert.equal(round.negativePrompt, "");

    await jobs[0].run({ id: started.jobId }, new AbortController().signal, () => {});
    assert.equal(openaiCalls.length, 0);
    assert.equal(dashscopeCalls.length, 1);
    assert.equal(dashscopeCalls[0].model, "qwen-image-2.1-pro");
    assert.equal(dashscopeCalls[0].sendSeed, true);
    assert.equal(dashscopeCalls[0].sendNegative, false);
    assert.equal(dashscopeCalls[0].maskBuffer, null);
    assert.equal(plugin.rounds.get(started.roundId).status, "completed");

    // qwen-image-3.0-pro 虽配置 5 张参考图，但接口能力上限为 3
    const refs = [];
    for (let i = 0; i < 4; i += 1) refs.push({ galleryId: (await addImage(plugin, dataDir)).id });
    await assert.rejects(
      () =>
        plugin.startGeneration({
          mode: "image",
          prompt: "四张图",
          imageModelId: "manual:ali:qwen-image-3.0-pro",
          references: refs,
        }),
      /最多支持 3 张参考图/,
    );
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("startInpaint 仅对支持蒙版的模型放行并传给 DashScope 适配器", async () => {
  const { plugin, dataDir, jobs, dashscopeCalls } = makePlugin();
  try {
    await plugin.savePreferences({ imageModelId: "manual:ali:qwen-image-2.1-pro" });
    const source = await addImage(plugin, dataDir, { prompt: "原图", ratio: "1:1", size: "1024x1024" });
    const maskDataUrl = `data:image/png;base64,${PNG.toString("base64")}`;

    await assert.rejects(
      () =>
        plugin.startInpaint({
          sourceImageId: source.id,
          maskDataUrl,
          imageModelId: "manual:ali:qwen-image-3.0-pro",
        }),
      /不支持局部重绘/,
    );

    const started = await plugin.startInpaint({
      sourceImageId: source.id,
      maskDataUrl,
      prompt: "把区域改成红色",
      imageModelId: "manual:ali:qwen-image-2.1-pro",
    });
    assert.equal(started.round.operation, "inpaint");
    const job = jobs.find((item) => item.id === started.jobId);
    await job.run({ id: job.id }, new AbortController().signal, () => {});
    assert.equal(dashscopeCalls.length, 1);
    assert.ok(Buffer.isBuffer(dashscopeCalls[0].maskBuffer));
    assert.equal(dashscopeCalls[0].model, "qwen-image-2.1-pro");
    assert.equal(dashscopeCalls[0].mode, "image");
    const round = plugin.rounds.get(started.roundId);
    assert.equal(round.status, "completed");
    assert.equal(round.batches[0].status, "completed");
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("listModels / testConnection 按协议分发到 DashScope 适配器", async () => {
  const { plugin, dataDir, dashListCalls, dashTestCalls } = makePlugin();
  try {
    const target = {
      providerConfigId: "manual:ali",
      providerConfig: {
        id: "manual:ali",
        kind: "manual",
        protocol: "dashscope-images",
        name: "阿里云百炼",
        baseUrl: "https://dashscope.aliyuncs.com",
        apiKey: "sk-ali-secret",
      },
    };
    const listed = await plugin.listModels(target);
    assert.deepEqual(listed.models, ["qwen-image-2.1-pro", "qwen-image-3.0-pro"]);
    assert.equal(dashListCalls.length, 1);
    assert.equal(dashListCalls[0].baseUrl, "https://dashscope.aliyuncs.com");
    assert.equal(dashListCalls[0].apiKey, "sk-ali-secret");

    const tested = await plugin.testConnection(target);
    assert.equal(tested.ok, true);
    assert.equal(dashTestCalls.length, 1);
    assert.equal(dashTestCalls[0].baseUrl, "https://dashscope.aliyuncs.com");
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("saveSettings 保留手动供应商协议并按模型返回能力", async () => {
  const { plugin, raw, dataDir } = makePlugin();
  try {
    const saved = await plugin.saveSettings({
      config: {
        imageProviders: [
          {
            id: "manual:ali",
            kind: "manual",
            protocol: "dashscope-images",
            name: "阿里云百炼",
            baseUrl: "https://dashscope.aliyuncs.com",
          },
        ],
        imageModels: [
          { providerConfigId: "manual:ali", model: "qwen-image-3.0-pro", maxReferences: 5 },
        ],
        timeoutSec: 600,
      },
    });
    assert.equal(raw.imageProviders[0].protocol, "dashscope-images");
    assert.equal(raw.imageProviders[0].apiKey, "sk-ali-secret");
    assert.equal(raw.timeoutSec, 600);
    assert.equal(saved.config.imageModels[0].capabilities.maxReferences, 3);
    assert.equal(saved.settings.imageModels[0].capabilities.maxReferences, 3);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});
