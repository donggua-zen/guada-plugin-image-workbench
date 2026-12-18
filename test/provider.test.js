"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { capabilities, generate, requestGeneration, requestEdit, listModels, ImageGenError } = require("../lib/providers/openai-images");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=",
  "base64",
);
const PNG_B64 = PNG.toString("base64");

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}/v1` });
    });
  });
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

test("比例尺寸使用精确宽高比", () => {
  const { sizes } = capabilities();
  for (const [ratio, [width, height]] of Object.entries(sizes)) {
    const [rw, rh] = ratio.split(":").map(Number);
    assert.ok(Math.abs(width / height - rw / rh) < 0.001, `${ratio} is not exact`);
  }
});

test("文生图：解析 b64_json 并下载为 Buffer", async () => {
  const captured = [];
  const { server, baseUrl } = await startServer(async (req, res) => {
    if (req.url === "/v1/images/generations") {
      captured.push(JSON.parse((await readBody(req)).toString("utf8")));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ b64_json: PNG_B64, revised_prompt: "revised" }] }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  const result = await generate({
    baseUrl,
    apiKey: "sk-test",
    model: "m",
    prompt: "cat",
    size: "1024x1024",
    count: 2,
    mode: "text",
    quality: "high",
    outputFormat: "webp",
    compression: 80,
    timeoutMs: 5000,
  });
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].mediaType, "image/png");
  assert.equal(result.transport, "generations");
  assert.equal(result.revisedPrompt, "revised");
  assert.equal(captured.length, 1);
  assert.equal(captured[0].prompt, "cat");
  assert.equal(captured[0].n, 2);
  assert.equal(captured[0].quality, "high");
  assert.equal(captured[0].output_format, "webp");
  assert.equal(captured[0].output_compression, 80);
  server.close();
});

test("部分图片下载失败时保留成功图片", async () => {
  const { server, baseUrl } = await startServer(async (req, res) => {
    if (req.url === "/v1/images/generations") {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          data: [
            { url: `${baseUrl}/missing.png` },
            { b64_json: PNG_B64 },
          ],
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  const result = await generate({
    baseUrl,
    apiKey: "sk-test",
    model: "m",
    prompt: "cat",
    size: "1024x1024",
    count: 2,
    mode: "text",
    timeoutMs: 5000,
  });
  assert.equal(result.images.length, 1);
  assert.equal(result.warnings.length, 1);
  server.close();
});

test("图生图：标准 /images/edits multipart", async () => {
  let body = null;
  const { server, baseUrl } = await startServer(async (req, res) => {
    if (req.url === "/v1/images/edits") {
      body = (await readBody(req)).toString("utf8");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ b64_json: PNG_B64 }] }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  const result = await generate({
    baseUrl,
    apiKey: "sk-test",
    model: "m",
    prompt: "restyle",
    size: "1024x1024",
    count: 1,
    mode: "image",
    i2iTransport: "edits",
    referenceBuffer: PNG,
    referenceDataUrl: `data:image/png;base64,${PNG_B64}`,
    timeoutMs: 5000,
  });
  assert.equal(result.transport, "edits");
  assert.match(body, /name="prompt"/);
  assert.match(body, /filename="reference.png"/);
  assert.match(body, /Content-Type: image\/png/);
  server.close();
});

test("局部重绘：mask 使用 image + mask multipart，强制 edits", async () => {
  let body = null;
  const { server, baseUrl } = await startServer(async (req, res) => {
    if (req.url === "/v1/images/edits") {
      body = (await readBody(req)).toString("utf8");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ b64_json: PNG_B64 }] }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  const result = await generate({
    baseUrl,
    apiKey: "sk-test",
    model: "m",
    prompt: "把猫换成狗",
    size: "auto",
    count: 1,
    mode: "image",
    i2iTransport: "generations-image",
    referenceBuffer: PNG,
    referenceDataUrl: `data:image/png;base64,${PNG_B64}`,
    maskBuffer: PNG,
    timeoutMs: 5000,
  });
  assert.equal(result.transport, "edits");
  assert.match(body, /name="image"/);
  assert.match(body, /filename="reference.png"/);
  assert.match(body, /name="mask"/);
  assert.match(body, /filename="mask.png"/);
  assert.match(body, /name="prompt"/);
  assert.doesNotMatch(body, /name="image\[\]"/);
  server.close();
});

test("图生图：多参考图使用 image[] multipart", async () => {
  let body = null;
  const { server, baseUrl } = await startServer(async (req, res) => {
    if (req.url === "/v1/images/edits") {
      body = (await readBody(req)).toString("utf8");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ b64_json: PNG_B64 }] }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  const result = await generate({
    baseUrl,
    apiKey: "sk-test",
    model: "m",
    prompt: "restyle",
    size: "1024x1024",
    count: 1,
    mode: "image",
    i2iTransport: "edits",
    referenceBuffers: [PNG, PNG],
    referenceDataUrls: [`data:image/png;base64,${PNG_B64}`, `data:image/png;base64,${PNG_B64}`],
    referenceMediaTypes: ["image/png", "image/png"],
    timeoutMs: 5000,
  });
  assert.equal(result.transport, "edits");
  assert.equal((body.match(/name="image\[\]"/g) || []).length, 2);
  assert.match(body, /filename="reference-1.png"/);
  assert.match(body, /filename="reference-2.png"/);
  server.close();
});

test("auto 模式在 edits 404 时回退 generations.image", async () => {
  let generationBody = null;
  const { server, baseUrl } = await startServer(async (req, res) => {
    if (req.url === "/v1/images/edits") {
      res.statusCode = 404;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: { message: "not found" } }));
      return;
    }
    if (req.url === "/v1/images/generations") {
      generationBody = JSON.parse((await readBody(req)).toString("utf8"));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ b64_json: PNG_B64 }] }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  const result = await generate({
    baseUrl,
    apiKey: "sk-test",
    model: "m",
    prompt: "restyle",
    size: "1024x1024",
    count: 1,
    mode: "image",
    i2iTransport: "auto",
    referenceBuffer: PNG,
    referenceDataUrl: `data:image/png;base64,${PNG_B64}`,
    timeoutMs: 5000,
  });
  assert.equal(result.transport, "generations-image");
  assert.match(generationBody.image, /^data:image\/png;base64,/);
  server.close();
});

test("401 返回鉴权提示", async () => {
  const { server, baseUrl } = await startServer(async (req, res) => {
    res.statusCode = 401;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: { message: "invalid token" } }));
  });

  await assert.rejects(
    () =>
      requestGeneration({
        baseUrl,
        apiKey: "sk-bad",
        model: "m",
        prompt: "cat",
        count: 1,
        timeoutMs: 5000,
      }),
    (error) => error instanceof ImageGenError && /鉴权失败/.test(error.message),
  );
  server.close();
});

test("listModels 解析 /models", async () => {
  const { server, baseUrl } = await startServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ id: "m1" }, { id: "m2" }] }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  const result = await listModels({ baseUrl, apiKey: "sk-test", timeoutMs: 5000 });
  assert.deepEqual(result.models, ["m1", "m2"]);
  server.close();
});

test("非 JSON 错误响应不崩溃", async () => {
  const { server, baseUrl } = await startServer(async (req, res) => {
    res.statusCode = 502;
    res.setHeader("content-type", "text/html");
    res.end("<html>bad gateway</html>");
  });
  await assert.rejects(
    () =>
      requestGeneration({
        baseUrl,
        apiKey: "sk-test",
        model: "m",
        prompt: "cat",
        count: 1,
        timeoutMs: 5000,
      }),
    /返回非 JSON/,
  );
  server.close();
});

test("provider 模式通过宿主 request 代理，不接触 apiKey", async () => {
  const calls = [];
  const result = await generate({
    request: async (request) => {
      calls.push(request);
      return {
        statusCode: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify({ data: [{ b64_json: PNG_B64 }] })),
      };
    },
    model: "m",
    prompt: "cat",
    size: "1024x1024",
    count: 1,
    mode: "text",
    timeoutMs: 5000,
  });

  assert.equal(result.images.length, 1);
  assert.equal(calls[0].path, "/images/generations");
  assert.equal(calls[0].contentType, "application/json");
  assert.equal(Buffer.isBuffer(calls[0].body), true);
  assert.equal(JSON.parse(calls[0].body.toString("utf8")).prompt, "cat");
});

test("数量只发一次上游请求，返回不足不补发", async () => {
  const bodies = [];
  const result = await generate({
    request: async (request) => {
      bodies.push(JSON.parse(request.body.toString("utf8")));
      return {
        statusCode: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify({ data: [{ b64_json: PNG_B64 }] })),
      };
    },
    model: "m",
    prompt: "cat",
    size: "1024x1024",
    count: 3,
    mode: "text",
    timeoutMs: 5000,
  });

  assert.equal(result.images.length, 1);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].n, 3);
  assert.equal(bodies[0].size, "1024x1024");
});

test("provider 模式 listModels 通过宿主 request 代理", async () => {
  const calls = [];
  const result = await listModels({
    request: async (request) => {
      calls.push(request);
      return {
        statusCode: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify({ data: [{ id: "image-a" }, { id: "image-b" }] })),
      };
    },
    timeoutMs: 5000,
  });

  assert.deepEqual(result.models, ["image-a", "image-b"]);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].path, "/models");
});
