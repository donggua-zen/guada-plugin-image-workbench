"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const templates = require("../lib/templates");
const ImageWorkbenchPlugin = require("../index.js");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=",
  "base64",
);

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "iw-templates-"));
}

test("normalizeMarketUrl：GitHub 仓库页地址转成 jsDelivr index.json", () => {
  assert.equal(
    templates.normalizeMarketUrl("https://github.com/donggua-zen/image-prompt-templates"),
    "https://cdn.jsdelivr.net/gh/donggua-zen/image-prompt-templates@main/index.json",
  );
  const jsd = "https://cdn.jsdelivr.net/gh/o/r@v1/index.json";
  assert.equal(templates.normalizeMarketUrl(jsd), jsd);
});

test("alternateMarketUrl：jsDelivr 与 raw 互转", () => {
  const jsd = "https://cdn.jsdelivr.net/gh/o/r@v1/index.json";
  assert.equal(
    templates.alternateMarketUrl(jsd),
    "https://raw.githubusercontent.com/o/r/v1/index.json",
  );
  const raw = "https://raw.githubusercontent.com/o/r/main/index.json";
  assert.equal(
    templates.alternateMarketUrl(raw),
    "https://cdn.jsdelivr.net/gh/o/r@main/index.json",
  );
  assert.equal(templates.alternateMarketUrl("https://example.com/a.json"), "");
  assert.deepEqual(templates.candidateUrls(jsd), [
    jsd,
    "https://raw.githubusercontent.com/o/r/v1/index.json",
  ]);
});

test("normalizeTemplateIndex：解析相对图片、过滤非法条目", () => {
  const index = templates.normalizeTemplateIndex(
    {
      schema: "image-prompt-templates",
      schemaVersion: 1,
      updatedAt: "2026-12-18T00:00:00Z",
      templates: [
        {
          id: "t1",
          title_zh: "海报",
          title_en: "Poster",
          prompt: "画一张 {@refpic1} 的海报",
          image: "images/t1.webp",
          recommended_model: "GPT Image 2",
          ref_count: 1,
          variables: [{ name: "style", default: "极简" }, { name: "Bad Name", default: "x" }],
          license: "CC0-1.0",
          attribution_required: false,
          source_url: "https://example.com",
        },
        { id: "../evil", prompt: "x" },
        { id: "t2", prompt: "" },
        null,
      ],
    },
    "https://cdn.jsdelivr.net/gh/o/r@v1/index.json",
  );

  assert.equal(index.templates.length, 1);
  const t = index.templates[0];
  assert.equal(t.id, "t1");
  assert.equal(t.image, "https://cdn.jsdelivr.net/gh/o/r@v1/images/t1.webp");
  assert.deepEqual(t.variables, [{ name: "style", default: "极简" }]);
  assert.equal(t.ref_count, 1);
});

test("normalizeTemplateIndex：缺少 templates 抛错", () => {
  assert.throws(() => templates.normalizeTemplateIndex({}, "https://x/y.json"));
});

test("fetchTemplateIndex：从本地 http 服务拉取并转绝对图片地址", async () => {
  const body = JSON.stringify({
    schema: "image-prompt-templates",
    schemaVersion: 1,
    templates: [{ id: "t1", title_zh: "海报", prompt: "画", image: "images/t1.webp", ref_count: 0 }],
  });
  const { server, baseUrl } = await startServer((req, res) => {
    if (req.url === "/repo/index.json") {
      res.setHeader("Content-Type", "application/json");
      res.end(body);
      return;
    }
    res.statusCode = 404;
    res.end("not found");
  });
  try {
    const index = await templates.fetchTemplateIndex(`${baseUrl}/repo/index.json`);
    assert.equal(index.templates.length, 1);
    assert.equal(index.templates[0].image, `${baseUrl}/repo/images/t1.webp`);
    await assert.rejects(
      () => templates.fetchTemplateIndex(`${baseUrl}/missing/index.json`),
      /HTTP 404/,
    );
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("模板缓存：写入/读取/过期判定", async () => {
  const dataDir = tmpDir();
  try {
    const snapshot = {
      templates: [{ id: "t1", prompt: "p", title_zh: "x", title_en: "x", image: "", variables: [] }],
      fetchedAt: Date.now(),
      source: "https://example.com/index.json",
    };
    await templates.writeTemplateCache(dataDir, snapshot);
    const cached = await templates.readTemplateCache(dataDir);
    assert.equal(cached.templates.length, 1);
    assert.equal(templates.isCacheFresh(cached), true);
    assert.equal(templates.isCacheFresh({ ...cached, fetchedAt: Date.now() - 2 * 24 * 3600 * 1000 }), false);
    assert.equal(templates.findTemplate(cached, "t1").id, "t1");
    assert.equal(templates.findTemplate(cached, "nope"), null);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("模板图片缓存：写入后能读回；拒绝路径穿越", async () => {
  const dataDir = tmpDir();
  try {
    const saved = await templates.saveTemplateImage(dataDir, "tpl-1", PNG);
    assert.equal(saved.mime, "image/png");
    const got = await templates.getTemplateImage(dataDir, "tpl-1");
    assert.equal(got.mime, "image/png");
    assert.equal(got.filePath, saved.filePath);

    await assert.rejects(
      () => templates.saveTemplateImage(dataDir, "../evil", PNG),
      /非法模板 ID/,
    );
    await assert.rejects(() => templates.getTemplateImage(dataDir, "..\\evil"), /非法模板 ID/);

    await assert.rejects(
      () => templates.saveTemplateImage(dataDir, "not-image", Buffer.from("hello world")),
      /不是有效图片/,
    );
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("downloadTemplateImage：下载并缓存（镜像地址不重复试）", async () => {
  const { server, baseUrl } = await startServer((req, res) => {
    if (req.url === "/repo/images/t1.webp") {
      res.setHeader("Content-Type", "image/png");
      res.end(PNG);
      return;
    }
    res.statusCode = 404;
    res.end("no");
  });
  const dataDir = tmpDir();
  try {
    const saved = await templates.downloadTemplateImage(dataDir, "t1", `${baseUrl}/repo/images/t1.webp`);
    assert.equal(saved.mime, "image/png");
    const got = await templates.getTemplateImage(dataDir, "t1");
    assert.ok(got);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

function makePlugin(initial = {}) {
  const dataDir = tmpDir();
  const raw = { ...initial };
  const plugin = new ImageWorkbenchPlugin({
    storeFactory: () => ({
      init: async () => {},
      stats: () => ({ count: 0, bytes: 0 }),
    }),
    jobsFactory: () => ({
      init: async () => {},
      listActive: () => [],
      subscribe: () => () => {},
      shutdown: async () => {},
    }),
  });
  plugin.ctx = {
    plugin: { dir: "", dataDir },
    storage: {
      dataDir,
      getData: async () => ({ ...raw }),
      getValue: async (_key, fallback) => fallback,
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
  return { plugin, raw, dataDir };
}

test("listTemplates：拉取成功写缓存；失败回退缓存并标 stale", async () => {
  let fail = false;
  const body = JSON.stringify({
    schema: "image-prompt-templates",
    templates: [{ id: "t1", title_zh: "海报", prompt: "画一张图", image: "images/t1.webp", ref_count: 0 }],
  });
  const { server, baseUrl } = await startServer((req, res) => {
    if (fail) {
      res.statusCode = 503;
      res.end("down");
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.end(body);
  });
  const { plugin, raw, dataDir } = makePlugin({ templateMarketUrl: `${baseUrl}/index.json` });
  try {
    const first = await plugin.listTemplates({});
    assert.equal(first.templates.length, 1);
    assert.equal(first.stale, false);
    assert.equal(first.error, null);
    assert.ok(fs.existsSync(templates.templateCacheFile(dataDir)));

    // 命中缓存（不请求服务器）
    const second = await plugin.listTemplates({});
    assert.equal(second.templates.length, 1);

    // 服务器挂了 + refresh → 使用旧缓存
    fail = true;
    const third = await plugin.listTemplates({ refresh: true });
    assert.equal(third.stale, true);
    assert.match(String(third.error), /拉取失败/);
    assert.equal(third.templates.length, 1);
    assert.equal(raw.templateMarketUrl, `${baseUrl}/index.json`);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("resolveTemplateImageFile：按清单下载并缓存模板图片", async () => {
  const { server, baseUrl } = await startServer((req, res) => {
    if (req.url === "/index.json") {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          schema: "image-prompt-templates",
          templates: [{ id: "t1", prompt: "画", image: "images/t1.webp" }],
        }),
      );
      return;
    }
    if (req.url === "/images/t1.webp") {
      res.setHeader("Content-Type", "image/png");
      res.end(PNG);
      return;
    }
    res.statusCode = 404;
    res.end("no");
  });
  const { plugin, dataDir } = makePlugin({ templateMarketUrl: `${baseUrl}/index.json` });
  try {
    const file = await plugin.resolveTemplateImageFile("t1");
    assert.equal(file.mime, "image/png");
    assert.ok(fs.existsSync(file.filePath));
    await assert.rejects(() => plugin.resolveTemplateImageFile("../evil"), /非法模板 ID/);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});
