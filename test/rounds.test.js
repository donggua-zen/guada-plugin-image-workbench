"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ImageWorkbenchPlugin = require("../index.js");
const { RoundStore } = require("../lib/rounds.js");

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

function tempDir(prefix = "iw-rounds-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makePlugin(options = {}) {
  const dataDir = tempDir();
  const raw = {
    imageProviders: [
      { id: "host:p1", kind: "host", hostProviderId: "p1", name: "P1", baseUrl: "" },
    ],
    imageModels: [
      { id: "host:p1:image-a", providerConfigId: "host:p1", model: "image-a" },
    ],
    ...(options.rawConfig || {}),
  };
  const images = new Map();
  const imageList = [];
  const jobs = [];
  let imageSeq = 0;
  let jobSeq = 0;
  const generated = [];

  const provider = {
    capabilities: () => CAPABILITIES,
    generate: async (params) => {
      generated.push(params);
      if (options.generate) return options.generate(params);
      return {
        images: [{ buffer: Buffer.from("image") }],
        revisedPrompt: "revised",
        transport: "test",
      };
    },
    listModels: async () => ({ models: [] }),
    testConnection: async () => ({ ok: true }),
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
        bytes: 5,
        width: 1024,
        height: 1024,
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
    list: ({ offset = 0, limit = 24 } = {}) => {
      const items = imageList.slice().reverse();
      return {
        items: items.slice(offset, offset + limit),
        total: items.length,
        offset,
        limit,
        nextOffset: null,
      };
    },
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
    provider,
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
  return { plugin, dataDir, jobs, images, generated };
}

test("RoundStore 持久化、limit/total、findByJobId 与裁剪", async () => {
  const dataDir = tempDir();
  try {
    const store = new RoundStore(dataDir, { maxStored: 3 });
    await store.init();
    for (let i = 0; i < 5; i += 1) {
      store.create({ prompt: `p${i}`, jobId: `j${i}`, status: "completed" });
    }
    await store.persist();
    assert.equal(store.list({ limit: 2 }).rounds.map((r) => r.prompt).join(","), "p3,p4");
    assert.equal(store.list({ limit: 2 }).total, 3);
    assert.equal(store.findByJobId("j4").prompt, "p4");

    const reloaded = new RoundStore(dataDir, { maxStored: 3 });
    await reloaded.init();
    assert.deepEqual(reloaded.list({ limit: 10 }).rounds.map((r) => r.prompt), ["p2", "p3", "p4"]);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("RoundStore 重启把未完成轮次标记为 interrupted", async () => {
  const dataDir = tempDir();
  try {
    const store = new RoundStore(dataDir);
    await store.init();
    store.create({ prompt: "done", status: "completed" });
    store.create({ prompt: "running", status: "running" });
    await store.persist();

    const reloaded = new RoundStore(dataDir);
    await reloaded.init();
    const rounds = reloaded.list({ limit: 10 }).rounds;
    assert.equal(rounds[0].status, "completed");
    assert.equal(rounds[1].status, "interrupted");
    assert.match(rounds[1].error, /宿主重启/);
    assert.ok(rounds[1].finishedAt);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("startGeneration 创建轮次并在保存图片后写入 imageIds", async () => {
  const { plugin, dataDir, jobs } = makePlugin({
    generate: async () => ({
      images: [{ buffer: Buffer.from("a") }, { buffer: Buffer.from("b") }],
      revisedPrompt: "ok",
      transport: "test",
    }),
  });
  try {
    const started = await plugin.startGeneration({
      prompt: "一只猫",
      imageModelId: "host:p1:image-a",
      ratio: "1:1",
      count: 2,
    });
    assert.ok(started.roundId);
    assert.equal(started.round.status, "queued");
    assert.equal(started.job.params.roundId, started.roundId);
    assert.equal(started.round.jobId, "job-1");

    const result = await jobs[0].run({ id: "job-1" }, new AbortController().signal, () => {});
    assert.equal(result.images.length, 2);

    const page = await plugin.listRounds({ limit: 20 });
    assert.equal(page.total, 1);
    const round = page.rounds[0];
    assert.equal(round.status, "completed");
    assert.equal(round.prompt, "一只猫");
    assert.equal(round.model, "image-a");
    assert.equal(round.providerConfigId, "host:p1");
    assert.equal(round.ratio, "1:1");
    assert.equal(round.count, 2);
    assert.equal(round.revisedPrompt, "ok");
    assert.deepEqual(round.imageIds, ["image-1", "image-2"]);
    assert.deepEqual(round.images.map((item) => item.id), ["image-1", "image-2"]);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("多参考图：按模型上限写入轮次", async () => {
  const { plugin, dataDir } = makePlugin({
    rawConfig: {
      imageModels: [
        {
          id: "host:p1:image-a",
          providerConfigId: "host:p1",
          model: "image-a",
          maxReferences: 2,
        },
      ],
    },
  });
  await plugin.ensureReady();
  const first = await plugin.store.saveGenerated(Buffer.from("a"), { prompt: "ref-a" });
  const second = await plugin.store.saveGenerated(Buffer.from("b"), { prompt: "ref-b" });
  const third = await plugin.store.saveGenerated(Buffer.from("c"), { prompt: "ref-c" });
  fs.writeFileSync(path.join(dataDir, first.file), Buffer.from("a"));
  fs.writeFileSync(path.join(dataDir, second.file), Buffer.from("b"));
  fs.writeFileSync(path.join(dataDir, third.file), Buffer.from("c"));
  try {
    const result = await plugin.startGeneration({
      mode: "image",
      prompt: "multi ref",
      imageModelId: "host:p1:image-a",
      references: [{ galleryId: first.id }, { galleryId: second.id }],
    });
    const round = plugin.rounds.get(result.roundId);
    assert.equal(round.references.length, 2);
    assert.equal(round.reference.galleryId, first.id);
    assert.equal(round.references[1].galleryId, second.id);
    await assert.rejects(
      () =>
        plugin.startGeneration({
          mode: "image",
          prompt: "too many",
          imageModelId: "host:p1:image-a",
          references: [
            { galleryId: first.id },
            { galleryId: second.id },
            { galleryId: third.id },
          ],
        }),
      /最多支持 2 张参考图/,
    );
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("Agent 生图跳过轮次，只保存图库图片", async () => {
  const { plugin, dataDir, jobs } = makePlugin();
  try {
    const started = await plugin.startGeneration({
      prompt: "Agent 生图",
      skipRound: true,
    });
    assert.equal(started.roundId, null);
    assert.equal(plugin.rounds.list({ limit: 20 }).total, 0);

    await jobs[0].run({ id: "job-1" }, new AbortController().signal, () => {});
    assert.equal(plugin.store.list().total, 1);
    assert.equal(plugin.rounds.list({ limit: 20 }).total, 0);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("删除轮次只移除轮次记录，不删除图库图片", async () => {
  const { plugin, dataDir } = makePlugin();
  await plugin.ensureReady();
  try {
    const image = await plugin.store.saveGenerated(Buffer.from("a"), { prompt: "keep" });
    const round = plugin.rounds.create({
      prompt: "to-delete",
      status: "completed",
      imageIds: [image.id],
    });
    const result = await plugin.deleteRound({ id: round.id });
    assert.equal(result.success, true);
    assert.equal(plugin.rounds.get(round.id), null);
    assert.ok(plugin.store.get(image.id));
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("生成失败时轮次记录 failed 与错误信息", async () => {
  const { plugin, dataDir, jobs } = makePlugin({
    generate: async () => {
      throw new Error("上游挂了");
    },
  });
  try {
    const started = await plugin.startGeneration({ prompt: "一只猫" });
    await assert.rejects(
      () => jobs[0].run({ id: "job-1" }, new AbortController().signal, () => {}),
      /上游挂了/,
    );
    const round = plugin.rounds.get(started.roundId);
    assert.equal(round.status, "failed");
    assert.equal(round.error, "上游挂了");
    assert.ok(round.finishedAt);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("取消排队中的任务会把轮次标记为 cancelled", async () => {
  const { plugin, dataDir } = makePlugin();
  try {
    const started = await plugin.startGeneration({ prompt: "一只猫" });
    await plugin.cancelJob({ jobId: "job-1" });
    const round = plugin.rounds.get(started.roundId);
    assert.equal(round.status, "cancelled");
    assert.ok(round.finishedAt);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("生成被中止时轮次记录 cancelled", async () => {
  const controller = new AbortController();
  const { plugin, dataDir, jobs } = makePlugin({
    generate: async ({ signal }) => {
      await new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("已取消")));
      });
    },
  });
  try {
    const started = await plugin.startGeneration({ prompt: "一只猫" });
    const pending = jobs[0].run({ id: "job-1" }, controller.signal, () => {});
    controller.abort();
    await assert.rejects(() => pending, /已取消/);
    const round = plugin.rounds.get(started.roundId);
    assert.equal(round.status, "cancelled");
    assert.equal(round.error, null);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("list_rounds 只返回最近 limit 轮、升序、过滤已删除图片", async () => {
  const { plugin, dataDir, images } = makePlugin();
  try {
    await plugin.ensureReady();
    for (let i = 0; i < 25; i += 1) {
      plugin.rounds.create({ prompt: `round-${i}`, status: "completed", imageIds: ["image-1"] });
    }
    images.set("image-1", { id: "image-1", prompt: "x" });

    const page = await plugin.listRounds({ limit: 20 });
    assert.equal(page.total, 25);
    assert.equal(page.rounds.length, 20);
    assert.equal(page.rounds[0].prompt, "round-5");
    assert.equal(page.rounds[19].prompt, "round-24");
    assert.equal(page.rounds[19].images.length, 1);

    images.delete("image-1");
    const afterDelete = await plugin.listRounds({ limit: 20 });
    assert.equal(afterDelete.rounds[19].images.length, 0);
    assert.deepEqual(afterDelete.rounds[19].imageIds, ["image-1"]);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("无效输入不会创建轮次；图生图轮次保存参考图 id", async () => {
  const { plugin, dataDir, jobs, images } = makePlugin();
  try {
    await plugin.ensureReady();
    await assert.rejects(() => plugin.startGeneration({ prompt: "  " }), /请先写下画面描述/);
    assert.equal(plugin.rounds.list({ limit: 20 }).total, 0);

    fs.writeFileSync(path.join(dataDir, "ref.png"), Buffer.from("fake-png"));
    images.set("gallery-ref", {
      id: "gallery-ref",
      file: "ref.png",
      mediaType: "image/png",
    });
    const started = await plugin.startGeneration({
      prompt: "参考图改造",
      mode: "image",
      referenceGalleryId: "gallery-ref",
    });
    const round = plugin.rounds.get(started.roundId);
    assert.equal(round.mode, "image");
    assert.deepEqual(round.reference, {
      galleryId: "gallery-ref",
      uploadId: null,
      mediaType: "image/png",
    });
    assert.equal(jobs.length, 1);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
