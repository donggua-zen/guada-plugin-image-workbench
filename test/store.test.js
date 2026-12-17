"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ImageStore, safeId } = require("../lib/store");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=",
  "base64",
);

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "iw-store-"));
}

test("保存、读取、删除图库条目", async () => {
  const dir = tmpDir();
  const store = new ImageStore(dir);
  await store.init();

  const first = await store.saveGenerated(PNG, {
    prompt: "橘猫",
    model: "m",
    mode: "text",
    size: "1024x1024",
    ratio: "1:1",
    seed: 1,
  });
  const second = await store.saveGenerated(PNG, {
    prompt: "白猫",
    model: "m",
    mode: "image",
    size: "1024x1024",
    ratio: "1:1",
    parentId: first.id,
  });

  assert.equal(first.width, 1);
  assert.equal(first.height, 1);
  assert.ok(fs.existsSync(store.getImagePath(first.id)));

  const page = store.list({ limit: 10 });
  assert.equal(page.total, 2);
  assert.equal(page.items[0].id, second.id);

  await store.remove(first.id);
  assert.equal(store.get(first.id), null);
  assert.equal(store.list().total, 1);

  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
});

test("搜索 prompt/model/negative", async () => {
  const dir = tmpDir();
  const store = new ImageStore(dir);
  await store.init();
  await store.saveGenerated(PNG, { prompt: "雨夜街角", model: "gpt-image" });
  await store.saveGenerated(PNG, { prompt: "森林小屋", model: "agnes" });
  assert.equal(store.list({ query: "雨夜" }).total, 1);
  assert.equal(store.list({ query: "agnes" }).total, 1);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
});

test("ID 路径穿越被拒绝", () => {
  assert.throws(() => safeId("../x"), /非法图片 ID/);
  assert.throws(() => safeId("a/b"), /非法图片 ID/);
  assert.throws(() => safeId(""), /非法图片 ID/);
});

test("重启后重新扫描图库", async () => {
  const dir = tmpDir();
  const store = new ImageStore(dir);
  await store.init();
  const item = await store.saveGenerated(PNG, { prompt: "重启" });
  const reopened = new ImageStore(dir);
  await reopened.init();
  assert.equal(reopened.get(item.id)?.prompt, "重启");
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
});
