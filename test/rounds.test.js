"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ImageWorkbenchPlugin = require("../index.js");
const { RoundStore } = require("../lib/rounds.js");
const { ImageStore } = require("../lib/store.js");
const { saveUpload, getUpload } = require("../lib/uploads.js");

const UPLOAD_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=",
  "base64",
);
const GALLERY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
  "base64",
);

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

function tempDir() {
  const root = path.join(__dirname, "..", ".tmp");
  fs.mkdirSync(root, { recursive: true });
  return fs.mkdtempSync(path.join(root, "rounds-"));
}

function makePlugin(options = {}) {
  const dataDir = tempDir();
  const raw = {
    imageProviders: [
      { id: "host:p1", kind: "host", hostProviderId: "p1", name: "P1", baseUrl: "" },
    ],
    imageModels: [
      {
        id: "host:p1:image-a",
        providerConfigId: "host:p1",
        model: "image-a",
        maxReferences: options.maxReferences || 1,
      },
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
    storeFactory: options.realStore ? (dir) => new ImageStore(dir) : () => store,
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

async function saveMixedReferences(plugin) {
  await plugin.ensureReady();
  const upload = await saveUpload(plugin.workDir, UPLOAD_PNG, "reference.png");
  const gallery = await plugin.store.saveGenerated(GALLERY_PNG, { prompt: "图库参考图" });
  return {
    upload,
    gallery,
    references: [{ uploadId: upload.id }, { galleryId: gallery.id }],
    expected: [
      { galleryId: null, uploadId: upload.id, mediaType: "image/png" },
      { galleryId: gallery.id, uploadId: null, mediaType: "image/png" },
    ],
  };
}

function assertReferenceBytes(payload, buffers) {
  assert.equal(payload.mode, "image");
  assert.deepEqual(payload.referenceBuffers, buffers);
  assert.deepEqual(
    payload.referenceDataUrls,
    buffers.map((buffer) => `data:image/png;base64,${buffer.toString("base64")}`),
  );
  assert.deepEqual(payload.referenceMediaTypes, buffers.map(() => "image/png"));
  assert.deepEqual(payload.referenceBuffer, buffers[0]);
  assert.equal(payload.referenceDataUrl, payload.referenceDataUrls[0]);
  assert.equal(payload.referenceMediaType, "image/png");
}

function assertRoundReferences(round, expected, dataDir) {
  assert.deepEqual(round.references, expected);
  assert.deepEqual(round.reference, expected[0] || null);
  const referencesJson = JSON.stringify({ reference: round.reference, references: round.references });
  assert.doesNotMatch(referencesJson, /"(?:buffer|dataUrl|file|filePath|path)"\s*:|data:image\//i);
  const json = JSON.stringify(round);
  assert.doesNotMatch(json, /"buffer"\s*:|"dataUrl"\s*:|data:image\//i);
  if (dataDir) {
    assert.ok(!json.includes(JSON.stringify(dataDir).slice(1, -1)), "轮次不应暴露工作目录");
  }
}

async function reloadRounds(plugin) {
  await plugin.rounds.persist();
  const reloaded = new RoundStore(plugin.workDir);
  await reloaded.init();
  plugin.rounds = reloaded;
  return reloaded;
}

test("轮次引用归一化与 publicRound 一致：有效复数优先、空数组回退、上传优先保序去重", () => {
  const dataDir = path.join(__dirname, "..", ".tmp", "reference-private");
  const store = new RoundStore(dataDir);
  const plugin = new ImageWorkbenchPlugin();
  const privateFields = {
    buffer: UPLOAD_PNG,
    dataUrl: `data:image/png;base64,${UPLOAD_PNG.toString("base64")}`,
    file: "reference.png",
    filePath: path.join(dataDir, "reference.png"),
    path: dataDir,
  };
  const legacy = { galleryId: "legacy-gallery", mediaType: "image/png", ...privateFields };
  const legacyExpected = [{ galleryId: "legacy-gallery", uploadId: null, mediaType: "image/png" }];
  const cases = [
    {
      input: {
        reference: legacy,
        references: [
          null,
          {},
          { uploadId: " upload-a ", galleryId: "ignored-gallery", mediaType: "image/png", ...privateFields },
          { uploadId: "upload-a", galleryId: "other-gallery" },
          { galleryId: " gallery-a ", mediaType: "image/png" },
          { galleryId: "gallery-a" },
          { galleryId: "upload-a" },
        ],
      },
      expected: [
        { galleryId: null, uploadId: "upload-a", mediaType: "image/png" },
        { galleryId: "gallery-a", uploadId: null, mediaType: "image/png" },
        { galleryId: "upload-a", uploadId: null, mediaType: null },
      ],
    },
    { input: { references: [], reference: legacy }, expected: legacyExpected },
    {
      input: { references: [null, {}, "invalid", { uploadId: " ", galleryId: " " }], reference: legacy },
      expected: legacyExpected,
    },
    { input: { reference: legacy }, expected: legacyExpected },
    {
      input: { references: [{ uploadId: "upload-only" }] },
      expected: [{ galleryId: null, uploadId: "upload-only", mediaType: null }],
    },
    { input: { references: [], reference: { uploadId: " " } }, expected: [] },
  ];
  for (const { input, expected } of cases) {
    const raw = { imageIds: [], ...input };
    assertRoundReferences(store.normalize(raw), expected, dataDir);
    assertRoundReferences(plugin.publicRound(raw), expected, dataDir);
  }
});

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
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("RoundStore subscribeAll 推送所有轮次更新", async () => {
  const dataDir = tempDir();
  try {
    const store = new RoundStore(dataDir);
    await store.init();
    const seen = [];
    const unsubscribe = store.subscribeAll((round) => seen.push(round));
    const created = store.create({ prompt: "全局事件", status: "queued" });
    store.update(created.id, { status: "running", message: "生成中" });
    assert.equal(seen.length, 2);
    assert.equal(seen[0].id, created.id);
    assert.equal(seen[1].status, "running");
    unsubscribe();
    store.update(created.id, { status: "completed" });
    assert.equal(seen.length, 2);
    await store.persist();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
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
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("startGeneration 创建轮次并在保存图片后写入 imageIds", async () => {
  const { plugin, dataDir, jobs } = makePlugin({
    rawConfig: { batchSize: 2 },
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
    assert.equal(started.round.batchSize, 2);
    assert.equal(started.round.batches.length, 1);
    assert.equal(started.round.batches[0].requested, 2);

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
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("startInpaint 以底图创建局部重绘轮次并透传 mask", async () => {
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=",
    "base64",
  );
  const { plugin, dataDir, jobs, images, generated } = makePlugin();
  const sourceId = "source-1";
  images.set(sourceId, {
    id: sourceId,
    file: "source.png",
    mediaType: "image/png",
    bytes: PNG.length,
    width: 1,
    height: 1,
    prompt: "原提示词",
    ratio: "1:1",
    model: "image-a",
    provider: "host:p1",
    createdAt: Date.now(),
  });
  fs.writeFileSync(path.join(dataDir, "source.png"), PNG);
  try {
    const started = await plugin.startInpaint({
      sourceImageId: sourceId,
      maskDataUrl: `data:image/png;base64,${PNG.toString("base64")}`,
    });
    assert.equal(started.round.operation, "inpaint");
    assert.equal(started.round.sourceImageId, sourceId);
    assert.equal(started.round.prompt, "原提示词");
    assert.equal(started.round.count, 1);
    assert.equal(started.job.params.sourceImageId, sourceId);

    const result = await jobs[0].run(
      { id: started.jobId },
      new AbortController().signal,
      () => {},
    );
    assert.equal(result.images.length, 1);
    assert.equal(generated.length, 1);
    assert.ok(Buffer.isBuffer(generated[0].maskBuffer));
    assert.equal(generated[0].mode, "image");
    assert.equal(generated[0].i2iTransport, "edits");
    assert.equal(generated[0].prompt, "原提示词");

    const round = plugin.rounds.get(started.roundId);
    assert.equal(round.status, "completed");
    assert.equal(round.batches[0].status, "completed");
    assert.equal(round.imageIds.length, 1);
    assert.equal(plugin.store.get(round.imageIds[0]).operation, "inpaint");
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("startInpaint 拒绝与底图尺寸不一致的蒙版", async () => {
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=",
    "base64",
  );
  const { plugin, dataDir, images } = makePlugin();
  const sourceId = "source-1";
  images.set(sourceId, {
    id: sourceId,
    file: "source.png",
    mediaType: "image/png",
    width: 2,
    height: 2,
    prompt: "原提示词",
    createdAt: Date.now(),
  });
  fs.writeFileSync(path.join(dataDir, "source.png"), PNG);
  try {
    await assert.rejects(
      () =>
        plugin.startInpaint({
          sourceImageId: sourceId,
          maskDataUrl: `data:image/png;base64,${PNG.toString("base64")}`,
        }),
      /蒙版尺寸/,
    );
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("retryBatch 复用原轮次并把图片补回失败批次位置", async () => {
  let calls = 0;
  const { plugin, dataDir, jobs } = makePlugin({
    rawConfig: { batchSize: 1 },
    generate: async () => {
      calls += 1;
      if (calls === 1) throw new Error("content policy blocked");
      return {
        images: [{ buffer: Buffer.from("ok") }],
        revisedPrompt: "",
        transport: "test",
      };
    },
  });
  try {
    const started = await plugin.startGeneration({
      prompt: "重试测试",
      imageModelId: "host:p1:image-a",
      count: 2,
    });
    assert.equal(started.round.batches.length, 2);
    await assert.rejects(
      () => jobs[0].run({ id: jobs[0].id }, new AbortController().signal, () => {}),
      /content policy/,
    );
    await jobs[1].run({ id: jobs[1].id }, new AbortController().signal, () => {});
    const partial = plugin.rounds.get(started.roundId);
    assert.equal(partial.status, "partial");
    assert.equal(partial.batches[0].status, "failed");
    assert.equal(partial.batches[1].status, "completed");

    const retried = await plugin.retryBatch({
      roundId: started.roundId,
      batchIndex: 0,
    });
    assert.equal(retried.roundId, started.roundId);
    assert.equal(retried.round.batches[0].status, "queued");
    assert.equal(retried.round.status, "queued");
    assert.equal(retried.round.batches[1].status, "completed");

    const retryJob = jobs.find((job) => job.id === retried.jobId);
    await retryJob.run({ id: retryJob.id }, new AbortController().signal, () => {});

    const after = plugin.rounds.get(started.roundId);
    assert.equal(after.status, "completed");
    assert.equal(after.batches[0].status, "completed");
    assert.equal(after.batches[0].imageIds.length, 1);
    assert.equal(after.batches[1].imageIds.length, 1);
    assert.deepEqual(after.imageIds, [
      after.batches[0].imageIds[0],
      after.batches[1].imageIds[0],
    ]);
    assert.equal((await plugin.listRounds({ limit: 20 })).total, 1);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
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
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("混合上传与图库参考图真实传 provider 字节，重载和 listRounds 保留安全引用", async () => {
  const { plugin, dataDir, jobs, generated } = makePlugin({
    realStore: true,
    maxReferences: 2,
    generate: async () => ({ images: [{ buffer: UPLOAD_PNG }], transport: "test" }),
  });
  try {
    const { references, expected } = await saveMixedReferences(plugin);
    const started = await plugin.startGeneration({ mode: "image", prompt: "融合参考图", references });
    assertRoundReferences(started.round, expected, dataDir);
    await jobs[0].run({ id: started.jobId }, new AbortController().signal, () => {});
    assert.equal(generated.length, 1);
    assertReferenceBytes(generated[0], [UPLOAD_PNG, GALLERY_PNG]);
    assertRoundReferences((await plugin.listRounds()).rounds[0], expected, dataDir);

    const reloaded = await reloadRounds(plugin);
    assertRoundReferences(reloaded.get(started.roundId), expected, dataDir);
    const stored = JSON.parse(await fs.promises.readFile(reloaded.filePath, "utf8"));
    assertRoundReferences(stored[0], expected, dataDir);
    const page = await plugin.listRounds();
    assert.equal(page.total, 1);
    assertRoundReferences(page.rounds[0], expected, dataDir);
    const restored = await plugin.loadReferences(page.rounds[0]);
    assert.deepEqual(restored.map((reference) => reference.buffer), [UPLOAD_PNG, GALLERY_PNG]);
  } finally {
    await plugin.rounds?.persist();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("失败批次重载后重试仍向 provider 传递整组原始参考图", async () => {
  let calls = 0;
  const { plugin, dataDir, jobs, generated } = makePlugin({
    realStore: true,
    maxReferences: 2,
    generate: async () => {
      calls += 1;
      if (calls === 1) throw new Error("content policy blocked");
      return { images: [{ buffer: UPLOAD_PNG }], transport: "test" };
    },
  });
  try {
    const { references, expected } = await saveMixedReferences(plugin);
    const started = await plugin.startGeneration({ mode: "image", prompt: "混合参考图重试", references });
    await assert.rejects(
      () => jobs[0].run({ id: started.jobId }, new AbortController().signal, () => {}),
      /content policy/,
    );
    assertReferenceBytes(generated[0], [UPLOAD_PNG, GALLERY_PNG]);
    await reloadRounds(plugin);
    assert.equal(plugin.rounds.get(started.roundId).status, "failed");
    assertRoundReferences(plugin.rounds.get(started.roundId), expected, dataDir);

    const retried = await plugin.retryBatch({ roundId: started.roundId, batchIndex: 0 });
    assert.equal(retried.roundId, started.roundId);
    assertRoundReferences(retried.round, expected, dataDir);
    const retryJob = jobs.find((job) => job.id === retried.jobId);
    await retryJob.run({ id: retried.jobId }, new AbortController().signal, () => {});
    assert.equal(generated.length, 2);
    assertReferenceBytes(generated[1], [UPLOAD_PNG, GALLERY_PNG]);
    const page = await plugin.listRounds();
    assert.equal(page.total, 1);
    assert.equal(page.rounds[0].status, "completed");
    assertRoundReferences(page.rounds[0], expected, dataDir);
  } finally {
    await plugin.rounds?.persist();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("重试时任一原参考文件缺失都会明确失败，不降级文生图", async (t) => {
  for (const source of ["upload", "gallery"]) {
    await t.test(source, async () => {
      const { plugin, dataDir, jobs, generated } = makePlugin({
        realStore: true,
        maxReferences: 2,
        generate: async () => { throw new Error("content policy blocked"); },
      });
      try {
        const { upload, gallery, references, expected } = await saveMixedReferences(plugin);
        const started = await plugin.startGeneration({ mode: "image", prompt: "缺失参考图", references });
        await assert.rejects(
          () => jobs[0].run({ id: started.jobId }, new AbortController().signal, () => {}),
          /content policy/,
        );
        await reloadRounds(plugin);
        const filePath = source === "upload"
          ? (await getUpload(plugin.workDir, upload.id)).filePath
          : plugin.store.getImagePath(gallery.id);
        await fs.promises.unlink(filePath);
        await assert.rejects(
          () => plugin.retryBatch({ roundId: started.roundId, batchIndex: 0 }),
          { code: "ENOENT" },
        );
        assert.equal(jobs.length, 1, "缺失参考图时不能创建重试任务");
        assert.equal(generated.length, 1, "不能再次调用 provider 或静默降级");
        assertReferenceBytes(generated[0], [UPLOAD_PNG, GALLERY_PNG]);
        const round = plugin.rounds.get(started.roundId);
        assert.equal(round.mode, "image");
        assert.equal(round.batches[0].status, "failed");
        assertRoundReferences(round, expected, dataDir);
      } finally {
        await plugin.rounds?.persist();
        fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
      }
    });
  }
});

test("retryBatch 重载 references=[] 的旧记录后从 legacy reference 恢复原上传图", async () => {
  const { plugin, dataDir, jobs, generated } = makePlugin({
    realStore: true,
    generate: async () => ({ images: [{ buffer: UPLOAD_PNG }], transport: "test" }),
  });
  try {
    await plugin.ensureReady();
    const upload = await saveUpload(plugin.workDir, UPLOAD_PNG, "legacy.png");
    const reference = { galleryId: null, uploadId: upload.id, mediaType: "image/png" };
    const legacyRound = {
      id: "legacy-round",
      prompt: "旧轮次参考图",
      mode: "image",
      providerConfigId: "host:p1",
      model: "image-a",
      ratio: "1:1",
      size: "1024x1024",
      count: 1,
      batchSize: 1,
      status: "failed",
      reference,
      references: [],
      batches: [{ index: 0, requested: 1, status: "failed", jobId: "legacy-job" }],
    };
    await fs.promises.writeFile(plugin.rounds.filePath, JSON.stringify([legacyRound]), "utf8");
    const reloaded = new RoundStore(plugin.workDir);
    await reloaded.init();
    plugin.rounds = reloaded;
    assertRoundReferences((await plugin.listRounds()).rounds[0], [reference], dataDir);
    const onDisk = JSON.parse(await fs.promises.readFile(reloaded.filePath, "utf8"));
    assert.deepEqual(onDisk[0].references, [], "只读重载无需迁移历史文件");

    const retried = await plugin.retryBatch({ roundId: legacyRound.id, batchIndex: 0 });
    assertRoundReferences(retried.round, [reference], dataDir);
    await jobs[0].run({ id: retried.jobId }, new AbortController().signal, () => {});
    assert.equal(generated.length, 1);
    assertReferenceBytes(generated[0], [UPLOAD_PNG]);
    const page = await plugin.listRounds();
    assert.equal(page.rounds[0].status, "completed");
    assertRoundReferences(page.rounds[0], [reference], dataDir);
  } finally {
    await plugin.rounds?.persist();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("有有效 ID 引用但非 image 模式时拒绝，无引用的文生图不变", async () => {
  const { plugin, dataDir, jobs, generated } = makePlugin();
  try {
    const inputs = [
      { references: [{ uploadId: "upload-ref" }] },
      { references: [{ galleryId: "gallery-ref" }] },
      { referenceUploadId: "upload-ref" },
      { referenceGalleryId: "gallery-ref" },
      { references: [], referenceUploadId: "upload-ref" },
      { references: [null, {}], referenceGalleryId: "gallery-ref" },
    ];
    for (const mode of [undefined, "text", "other"]) {
      for (const input of inputs) {
        await assert.rejects(
          () => plugin.startGeneration({ prompt: "不能忽略参考图", mode, ...input }),
          /参考图.*图生图模式/,
        );
      }
    }
    assert.equal(plugin.rounds.list().total, 0);
    assert.equal(jobs.length, 0);
    assert.equal(generated.length, 0);

    const started = await plugin.startGeneration({
      prompt: "无有效引用时仍是文生图",
      references: [null, {}, { uploadId: " ", galleryId: "" }],
      referenceUploadId: " ",
    });
    assert.equal(started.round.mode, "text");
    assertRoundReferences(started.round, [], dataDir);
    await jobs[0].run({ id: started.jobId }, new AbortController().signal, () => {});
    assert.equal(generated.length, 1);
    assert.equal(generated[0].mode, "text");
    assert.deepEqual(generated[0].referenceBuffers, []);
    assert.deepEqual(generated[0].referenceDataUrls, []);
  } finally {
    await plugin.rounds?.persist();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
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
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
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
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("删除轮次时可以选择同时删除本轮图片", async () => {
  const { plugin, dataDir } = makePlugin();
  await plugin.ensureReady();
  try {
    const image = await plugin.store.saveGenerated(Buffer.from("a"), { prompt: "delete" });
    const round = plugin.rounds.create({
      prompt: "to-delete-with-images",
      status: "completed",
      imageIds: [image.id],
    });
    const result = await plugin.deleteRound({ id: round.id, deleteImages: true });
    assert.equal(result.success, true);
    assert.deepEqual(result.deletedImageIds, [image.id]);
    assert.equal(plugin.rounds.get(round.id), null);
    assert.equal(plugin.store.get(image.id), null);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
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
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("取消排队中的任务会把轮次标记为 cancelled", async () => {
  const { plugin, dataDir } = makePlugin();
  try {
    const started = await plugin.startGeneration({ prompt: "一只猫" });
    await plugin.cancelJob({ roundId: started.roundId });
    const round = plugin.rounds.get(started.roundId);
    assert.equal(round.status, "cancelled");
    assert.ok(round.finishedAt);
    assert.equal(round.batches[0].status, "cancelled");
  } finally {
    await plugin.rounds.persist();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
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
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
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
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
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
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("上游临时 503 会重试一次后成功", async () => {
  let calls = 0;
  const { plugin, dataDir, jobs } = makePlugin({
    generate: async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error(
          "生图失败（HTTP 503）：No available image provider for model test-model",
        );
      }
      return {
        images: [{ buffer: Buffer.from("a") }],
        transport: "test",
      };
    },
  });
  try {
    const started = await plugin.startGeneration({
      prompt: "重试",
      imageModelId: "host:p1:image-a",
      ratio: "1:1",
      count: 1,
    });
    await jobs[0].run({ id: jobs[0].id }, new AbortController().signal, () => {});
    assert.equal(calls, 2);
    const round = plugin.publicRound(plugin.rounds.get(started.roundId));
    assert.equal(round.status, "completed");
    assert.equal(round.images.length, 1);
  } finally {
    await plugin.rounds.persist();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("按每批 n 拆分成多个独立批次任务", async () => {
  const { plugin, dataDir, jobs } = makePlugin({
    rawConfig: { batchSize: 1 },
  });
  try {
    const started = await plugin.startGeneration({
      prompt: "四张图",
      imageModelId: "host:p1:image-a",
      ratio: "1:1",
      count: 4,
    });
    assert.equal(started.jobIds.length, 4);
    assert.equal(jobs.length, 4);
    assert.deepEqual(
      started.round.batches.map((batch) => batch.requested),
      [1, 1, 1, 1],
    );
    assert.deepEqual(
      started.round.batches.map((batch) => batch.status),
      ["queued", "queued", "queued", "queued"],
    );
    assert.deepEqual(
      started.round.batches.map((batch) => batch.jobId),
      ["job-1", "job-2", "job-3", "job-4"],
    );
  } finally {
    await plugin.rounds.persist();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});

test("一个批次失败不影响其他批次，实际返回数量不按 n 假设", async () => {
  let calls = 0;
  const { plugin, dataDir, jobs } = makePlugin({
    rawConfig: { batchSize: 2 },
    generate: async () => {
      calls += 1;
      if (calls === 1) throw new Error("上游批次失败");
      return {
        images: [
          { buffer: Buffer.from("a") },
          { buffer: Buffer.from("b") },
          { buffer: Buffer.from("c") },
        ],
        revisedPrompt: "ok",
        transport: "test",
      };
    },
  });
  try {
    const started = await plugin.startGeneration({
      prompt: "两张一批",
      imageModelId: "host:p1:image-a",
      ratio: "1:1",
      count: 4,
    });
    assert.equal(started.jobIds.length, 2);
    assert.deepEqual(
      started.round.batches.map((batch) => batch.requested),
      [2, 2],
    );

    await assert.rejects(
      () => jobs[0].run({ id: jobs[0].id }, new AbortController().signal, () => {}),
      /上游批次失败/,
    );
    const second = await jobs[1].run(
      { id: jobs[1].id },
      new AbortController().signal,
      () => {},
    );
    assert.equal(second.images.length, 3);

    const round = plugin.publicRound(plugin.rounds.get(started.roundId));
    assert.equal(round.status, "partial");
    assert.equal(round.batches[0].status, "failed");
    assert.equal(round.batches[0].requested, 2);
    assert.match(round.batches[0].error, /上游批次失败/);
    assert.equal(round.batches[1].status, "completed");
    assert.equal(round.batches[1].requested, 2);
    assert.equal(round.batches[1].actualCount, 3);
    assert.equal(round.images.length, 3);
    assert.equal(round.imageIds.length, 3);
    assert.match(round.error, /上游批次失败/);
  } finally {
    await plugin.rounds.persist();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});

test("每批实际返回多于 n 时全部保存", async () => {
  const { plugin, dataDir, jobs } = makePlugin({
    rawConfig: { batchSize: 2 },
    generate: async () => ({
      images: [
        { buffer: Buffer.from("a") },
        { buffer: Buffer.from("b") },
        { buffer: Buffer.from("c") },
      ],
      revisedPrompt: "ok",
      transport: "test",
    }),
  });
  try {
    const started = await plugin.startGeneration({
      prompt: "每批三张",
      imageModelId: "host:p1:image-a",
      ratio: "1:1",
      count: 4,
    });
    await jobs[0].run({ id: jobs[0].id }, new AbortController().signal, () => {});
    await jobs[1].run({ id: jobs[1].id }, new AbortController().signal, () => {});
    const round = plugin.publicRound(plugin.rounds.get(started.roundId));
    assert.equal(round.status, "completed");
    assert.equal(round.batches.length, 2);
    assert.equal(round.batches[0].actualCount, 3);
    assert.equal(round.batches[1].actualCount, 3);
    assert.equal(round.images.length, 6);
    assert.equal(round.imageIds.length, 6);
  } finally {
    await plugin.rounds.persist();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});
