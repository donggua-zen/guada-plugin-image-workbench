"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const {
  capabilities,
  generate,
  listModels,
  normalizeRoot,
  buildRequestBody,
  ImageGenError,
} = require("../lib/providers/dashscope-images");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=",
  "base64",
);
const PNG_B64 = PNG.toString("base64");
const DATA_URL = `data:image/png;base64,${PNG_B64}`;

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      try {
        await handler(req, res, {
          port: server.address().port,
          origin: `http://127.0.0.1:${server.address().port}`,
        });
      } catch (error) {
        res.statusCode = 500;
        res.end(String(error?.stack || error));
      }
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function json(res, payload, statusCode = 200) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
}

function successOutput(origin) {
  return {
    output: {
      request_id: "req-1",
      choices: [
        {
          finish_reason: "stop",
          message: {
            role: "assistant",
            content: [{ image: `${origin}/img.png`, type: "image" }],
          },
        },
      ],
    },
  };
}

test("DashScope capabilities 按模型区分参考图、负向提示词、蒙版与分辨率", () => {
  const qwen21 = capabilities({ model: "qwen-image-2.1-pro" });
  assert.equal(qwen21.mask, true);
  assert.equal(qwen21.maskFormat, "binary");
  assert.equal(qwen21.maxReferences, 10);
  assert.equal(qwen21.params.negativePrompt, false);
  assert.equal(qwen21.params.seed, true);
  assert.deepEqual(qwen21.resolutions, ["1K", "2K"]);

  const qwen30 = capabilities({ model: "qwen-image-3.0-pro" });
  assert.equal(qwen30.mask, false);
  assert.equal(qwen30.maxReferences, 3);
  assert.equal(qwen30.params.negativePrompt, true);

  const qwen20 = capabilities({ model: "qwen-image-2.0" });
  assert.equal(qwen20.maxReferences, 3);
  assert.equal(qwen20.params.negativePrompt, true);
  assert.equal(qwen20.mask, false);
});

test("normalizeRoot 兼容根域名、compatible-mode/v1 与 /api/v1", () => {
  assert.equal(
    normalizeRoot("https://dashscope.aliyuncs.com/compatible-mode/v1/"),
    "https://dashscope.aliyuncs.com",
  );
  assert.equal(
    normalizeRoot("https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api/v1"),
    "https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com",
  );
  assert.equal(normalizeRoot("https://dashscope.aliyuncs.com"), "https://dashscope.aliyuncs.com");
});

test("DashScope listModels 走 compatible-mode/v1/models", async () => {
  const calls = [];
  const mock = await startServer(async (req, res, { origin }) => {
    calls.push({ url: req.url, auth: req.headers.authorization });
    if (req.url === "/compatible-mode/v1/models") {
      return json(res, {
        object: "list",
        data: [{ id: "qwen-image-3.0-pro" }, { id: "qwen-image-2.1-pro" }],
      });
    }
    res.statusCode = 404;
    res.end("{}");
  });
  try {
    const result = await listModels({
      baseUrl: `${mock.baseUrl}/compatible-mode/v1`,
      apiKey: "sk-test",
    });
    assert.deepEqual(result.models, ["qwen-image-3.0-pro", "qwen-image-2.1-pro"]);
    assert.equal(calls[0].url, "/compatible-mode/v1/models");
    assert.equal(calls[0].auth, "Bearer sk-test");
  } finally {
    await mock.close();
  }
});

test("qwen-image-2.0 走 DashScope 原生同步接口", async () => {
  const captured = [];
  const mock = await startServer(async (req, res, { origin }) => {
    if (req.method === "POST" && req.url === "/api/v1/services/aigc/multimodal-generation/generation") {
      const raw = await readBody(req);
      captured.push({
        body: JSON.parse(raw.toString("utf8")),
        auth: req.headers.authorization,
        contentType: req.headers["content-type"],
      });
      return json(res, successOutput(origin));
    }
    if (req.url === "/img.png") {
      res.setHeader("Content-Type", "image/png");
      return res.end(PNG);
    }
    res.statusCode = 404;
    res.end("{}");
  });
  try {
    const result = await generate({
      baseUrl: mock.baseUrl,
      apiKey: "sk-test",
      model: "qwen-image-2.0",
      prompt: "一只猫",
      size: "1024x1024",
      count: 2,
      mode: "text",
      sendSeed: true,
      seed: 42,
      sendNegative: true,
      negativePrompt: "低质量",
      timeoutMs: 5000,
    });
    assert.equal(result.transport, "dashscope-sync");
    assert.equal(result.taskId, null);
    assert.equal(result.images.length, 1);
    assert.equal(result.images[0].mediaType, "image/png");
    assert.equal(captured.length, 1);
    assert.equal(captured[0].auth, "Bearer sk-test");
    assert.match(captured[0].contentType, /application\/json/);
    const body = captured[0].body;
    assert.equal(body.model, "qwen-image-2.0");
    assert.deepEqual(body.input.messages[0].content, [{ text: "一只猫" }]);
    assert.deepEqual(body.parameters, {
      n: 2,
      watermark: false,
      size: "1024*1024",
      seed: 42,
      negative_prompt: "低质量",
    });
  } finally {
    await mock.close();
  }
});

test("qwen-image-3.0-pro 走异步任务：提交、轮询、下载", async () => {
  const requests = [];
  let polls = 0;
  const mock = await startServer(async (req, res, { origin }) => {
    if (req.method === "POST" && req.url === "/api/v1/services/aigc/image-generation/generation") {
      const raw = await readBody(req);
      requests.push({
        action: "create",
        asyncHeader: req.headers["x-dashscope-async"],
        body: JSON.parse(raw.toString("utf8")),
      });
      return json(res, { output: { task_id: "task-1", task_status: "PENDING" } });
    }
    if (req.method === "GET" && req.url === "/api/v1/tasks/task-1") {
      polls += 1;
      requests.push({ action: "poll", auth: req.headers.authorization });
      if (polls === 1) {
        return json(res, { output: { task_id: "task-1", task_status: "RUNNING" } });
      }
      return json(res, {
        output: { task_id: "task-1", task_status: "SUCCEEDED", ...successOutput(origin).output },
      });
    }
    if (req.url === "/img.png") {
      res.setHeader("Content-Type", "image/png");
      return res.end(PNG);
    }
    res.statusCode = 404;
    res.end("{}");
  });
  try {
    const progress = [];
    const result = await generate(
      {
        baseUrl: mock.baseUrl,
        apiKey: "sk-test",
        model: "qwen-image-3.0-pro",
        prompt: "海报",
        size: "1280x720",
        count: 1,
        mode: "text",
        sendNegative: true,
        negativePrompt: "模糊",
        timeoutMs: 5000,
        pollIntervalMs: 5,
      },
      { onProgress: (patch) => progress.push(patch) },
    );
    assert.equal(result.transport, "dashscope-async");
    assert.equal(result.taskId, "task-1");
    assert.equal(result.images.length, 1);
    const create = requests.find((item) => item.action === "create");
    assert.equal(create.asyncHeader, "enable");
    assert.equal(create.body.parameters.size, "1280*720");
    assert.equal(create.body.parameters.negative_prompt, "模糊");
    assert.equal(requests.filter((item) => item.action === "poll").length, 2);
    assert.ok(progress.some((item) => item.stage === "queued"));
    assert.ok(progress.some((item) => item.stage === "downloading"));
  } finally {
    await mock.close();
  }
});

test("多参考图编辑：qwen-image-2.1 传 image 数组且不发送 negative_prompt", async () => {
  let capturedBody = null;
  const mock = await startServer(async (req, res, { origin }) => {
    if (req.method === "POST" && req.url === "/api/v1/services/aigc/multimodal-generation/generation") {
      res.statusCode = 404;
      res.end("{}");
      return;
    }
    if (req.method === "POST" && req.url === "/api/v1/services/aigc/image-generation/generation") {
      capturedBody = JSON.parse((await readBody(req)).toString("utf8"));
      return json(res, { output: { task_id: "task-1", task_status: "PENDING" } });
    }
    if (req.method === "GET" && req.url === "/api/v1/tasks/task-1") {
      return json(res, {
        output: { task_id: "task-1", task_status: "SUCCEEDED", ...successOutput(origin).output },
      });
    }
    if (req.url === "/img.png") {
      res.setHeader("Content-Type", "image/png");
      return res.end(PNG);
    }
    res.statusCode = 404;
    res.end("{}");
  });
  try {
    await generate({
      baseUrl: `${mock.baseUrl}/compatible-mode/v1`,
      apiKey: "sk-test",
      model: "qwen-image-2.1-pro",
      prompt: "融合两张图",
      mode: "image",
      referenceDataUrls: [DATA_URL, DATA_URL],
      count: 1,
      sendSeed: true,
      seed: 7,
      sendNegative: true,
      negativePrompt: "不要这个",
      timeoutMs: 5000,
      pollIntervalMs: 5,
    });
    const content = capturedBody.input.messages[0].content;
    assert.equal(content.length, 3);
    assert.equal(content[0].image, DATA_URL);
    assert.equal(content[1].image, DATA_URL);
    assert.equal(content[2].text, "融合两张图");
    assert.equal(capturedBody.parameters.seed, 7);
    assert.equal("negative_prompt" in capturedBody.parameters, false);
  } finally {
    await mock.close();
  }
});

test("qwen-image-2.1 局部重绘：原图 + 黑白蒙版两张图 + 蒙版提示词", async () => {
  let capturedBody = null;
  const mock = await startServer(async (req, res, { origin }) => {
    if (req.method === "POST" && req.url === "/api/v1/services/aigc/image-generation/generation") {
      capturedBody = JSON.parse((await readBody(req)).toString("utf8"));
      return json(res, { output: { task_id: "task-1", task_status: "PENDING" } });
    }
    if (req.method === "GET" && req.url === "/api/v1/tasks/task-1") {
      return json(res, {
        output: { task_id: "task-1", task_status: "SUCCEEDED", ...successOutput(origin).output },
      });
    }
    if (req.url === "/img.png") {
      res.setHeader("Content-Type", "image/png");
      return res.end(PNG);
    }
    res.statusCode = 404;
    res.end("{}");
  });
  try {
    const result = await generate({
      baseUrl: mock.baseUrl,
      apiKey: "sk-test",
      model: "qwen-image-2.1-pro",
      prompt: "把手表去掉",
      mode: "image",
      referenceDataUrls: [DATA_URL],
      maskBuffer: PNG,
      size: "auto",
      count: 1,
      timeoutMs: 5000,
      pollIntervalMs: 5,
    });
    assert.equal(result.images.length, 1);
    const content = capturedBody.input.messages[0].content;
    assert.equal(content.length, 3);
    assert.equal(content[0].image, DATA_URL);
    assert.equal(content[1].image, `data:image/png;base64,${PNG_B64}`);
    assert.match(content[2].text, /图1是原图/);
    assert.match(content[2].text, /黑白蒙版/);
    assert.match(content[2].text, /把手表去掉/);
    assert.equal("size" in capturedBody.parameters, false);
  } finally {
    await mock.close();
  }
});

test("不支持蒙版的 Qwen 3.0 局部重绘在提交前被拒绝", async () => {
  await assert.rejects(
    () =>
      generate({
        baseUrl: "http://127.0.0.1:9",
        apiKey: "sk-test",
        model: "qwen-image-3.0-pro",
        prompt: "改这里",
        mode: "image",
        referenceDataUrls: [DATA_URL],
        maskBuffer: PNG,
        count: 1,
        timeoutMs: 1000,
      }),
    /不支持局部重绘/,
  );
});

test("DashScope 输出尺寸超出 2048×2048 总像素时拒绝", () => {
  assert.throws(
    () =>
      buildRequestBody({
        model: "qwen-image-3.0",
        prompt: "海报",
        size: "3840x2160",
        count: 1,
      }),
    /总像素需在 512×512 至 2048×2048 之间/,
  );
  assert.throws(
    () =>
      buildRequestBody({
        model: "qwen-image-3.0",
        prompt: "海报",
        size: "2048x200",
        count: 1,
      }),
    /宽高比不能超过 8:1/,
  );
  assert.throws(
    () =>
      buildRequestBody({
        model: "wan2.7-image",
        prompt: "海报",
        size: "1024x1024",
        count: 1,
      }),
    /仅支持 qwen-image 系列模型/,
  );
});

test("异步任务 FAILED 返回上游错误", async () => {
  const mock = await startServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/api/v1/services/aigc/image-generation/generation") {
      return json(res, { output: { task_id: "task-fail", task_status: "PENDING" } });
    }
    if (req.method === "GET" && req.url === "/api/v1/tasks/task-fail") {
      return json(res, {
        output: {
          task_id: "task-fail",
          task_status: "FAILED",
          code: "DataInspectionFailed",
          message: "Output data may contain inappropriate content.",
        },
      });
    }
    res.statusCode = 404;
    res.end("{}");
  });
  try {
    await assert.rejects(
      () =>
        generate({
          baseUrl: mock.baseUrl,
          apiKey: "sk-test",
          model: "qwen-image-3.0",
          prompt: "x",
          size: "1024x1024",
          count: 1,
          timeoutMs: 3000,
          pollIntervalMs: 5,
        }),
      (error) =>
        error instanceof ImageGenError &&
        /DataInspectionFailed/.test(error.message) &&
        /inappropriate content/.test(error.message),
    );
  } finally {
    await mock.close();
  }
});

test("取消异步任务时尝试调用 cancel 接口并抛出 AbortError", async () => {
  let cancelCalls = 0;
  const mock = await startServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/api/v1/services/aigc/image-generation/generation") {
      return json(res, { output: { task_id: "task-slow", task_status: "PENDING" } });
    }
    if (req.method === "GET" && req.url === "/api/v1/tasks/task-slow") {
      return json(res, { output: { task_id: "task-slow", task_status: "RUNNING" } });
    }
    if (req.method === "POST" && req.url === "/api/v1/tasks/task-slow/cancel") {
      cancelCalls += 1;
      return json(res, { request_id: "cancel-ok" });
    }
    res.statusCode = 404;
    res.end("{}");
  });
  try {
    const controller = new AbortController();
    const pending = generate({
      baseUrl: mock.baseUrl,
      apiKey: "sk-test",
      model: "qwen-image-3.0",
      prompt: "x",
      size: "1024x1024",
      count: 1,
      timeoutMs: 3000,
      pollIntervalMs: 10,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 35);
    await assert.rejects(
      () => pending,
      (error) => error?.name === "AbortError" && /已取消/.test(error.message),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(cancelCalls, 1);
  } finally {
    await mock.close();
  }
});

test("轮询临时 5xx 不重建任务，恢复后继续拿到结果", async () => {
  let createCalls = 0;
  let polls = 0;
  const mock = await startServer(async (req, res, { origin }) => {
    if (req.method === "POST" && req.url === "/api/v1/services/aigc/image-generation/generation") {
      createCalls += 1;
      return json(res, { output: { task_id: "task-retry", task_status: "PENDING" } });
    }
    if (req.method === "GET" && req.url === "/api/v1/tasks/task-retry") {
      polls += 1;
      if (polls === 1) {
        return json(res, { message: "temporary upstream error" }, 503);
      }
      return json(res, {
        output: { task_id: "task-retry", task_status: "SUCCEEDED", ...successOutput(origin).output },
      });
    }
    if (req.url === "/img.png") {
      res.setHeader("Content-Type", "image/png");
      return res.end(PNG);
    }
    res.statusCode = 404;
    res.end("{}");
  });
  try {
    const result = await generate({
      baseUrl: mock.baseUrl,
      apiKey: "sk-test",
      model: "qwen-image-3.0",
      prompt: "x",
      size: "1024x1024",
      count: 1,
      timeoutMs: 3000,
      pollIntervalMs: 5,
    });
    assert.equal(result.images.length, 1);
    assert.equal(createCalls, 1);
    assert.ok(polls >= 2);
  } finally {
    await mock.close();
  }
});
