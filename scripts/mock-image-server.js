"use strict";

/**
 * 本地联调用的 OpenAI 兼容生图 mock。
 *
 * 用法：node scripts/mock-image-server.js [port]
 * 不联网、不消耗额度，返回 1x1 PNG。
 */

const http = require("node:http");

const PORT = Number(process.argv[2] || 18081);
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=",
  "base64",
);

function json(res, status, payload) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(payload));
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    console.log(`[mock] ${req.method} ${req.url} ${body.slice(0, 160)}`);
    if (req.url === "/v1/models") {
      json(res, 200, { data: [{ id: "mock-image" }] });
      return;
    }
    if (req.url === "/v1/images/generations" || req.url === "/v1/images/edits") {
      json(res, 200, {
        data: [{ b64_json: PNG.toString("base64"), revised_prompt: "mock revised prompt" }],
        task_id: "mock-task",
      });
      return;
    }
    json(res, 404, { error: { message: "not found" } });
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[mock] listening on http://127.0.0.1:${PORT}/v1`);
});
