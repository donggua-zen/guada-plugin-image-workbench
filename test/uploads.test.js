"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { saveUpload, getUpload, loadUploadAsDataUrl } = require("../lib/uploads");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=",
  "base64",
);

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "iw-upload-"));
}

test("保存参考图并读取 data URL", async () => {
  const dir = tmpDir();
  const meta = await saveUpload(dir, PNG, "ref.png");
  assert.equal(meta.mediaType, "image/png");
  assert.equal(meta.width, 1);
  assert.equal(meta.height, 1);

  const { meta: loaded, filePath } = await getUpload(dir, meta.id);
  assert.equal(loaded.id, meta.id);
  assert.ok(fs.existsSync(filePath));

  const data = await loadUploadAsDataUrl(dir, meta.id);
  assert.match(data.dataUrl, /^data:image\/png;base64,/);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
});

test("非图片内容被拒绝", async () => {
  const dir = tmpDir();
  await assert.rejects(() => saveUpload(dir, Buffer.from("<html>"), "x.png"), /不是有效图片/);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
});

test("参考图 ID 路径穿越被拒绝", async () => {
  const dir = tmpDir();
  await assert.rejects(() => getUpload(dir, "../x"), /非法参考图 ID/);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
});
