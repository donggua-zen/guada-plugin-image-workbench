"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { JobManager } = require("../lib/jobs");

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "iw-jobs-"));
}

function waitFor(manager, id, predicate, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let unsubscribe = () => {};
    const timer = setTimeout(() => reject(new Error("job timeout")), timeoutMs);
    const check = (snapshot) => {
      if (settled || !predicate(snapshot)) return;
      settled = true;
      clearTimeout(timer);
      resolve(snapshot);
      // subscribe() 会同步回调一次；此时 unsubscribe 还没赋值
      queueMicrotask(() => unsubscribe());
    };
    unsubscribe = manager.subscribe(id, check);
  });
}

test("任务完成后状态为 completed，并保留结果", async () => {
  const dir = tmpDir();
  const manager = new JobManager(dir);
  await manager.init();
  const job = manager.create({
    type: "generate",
    total: 1,
    run: async (_job, _signal, progress) => {
      progress({ stage: "downloading", index: 1, total: 1, message: "下载中" });
      return { images: [{ id: "a" }] };
    },
  });
  const done = await waitFor(manager, job.id, (snapshot) => snapshot.status === "completed");
  assert.equal(done.result.images.length, 1);
  await manager.shutdown();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("取消运行中的任务", async () => {
  const dir = tmpDir();
  const manager = new JobManager(dir);
  await manager.init();
  const job = manager.create({
    type: "generate",
    total: 1,
    run: async (_job, signal) => {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 1000);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
      return { images: [] };
    },
  });
  manager.cancel(job.id);
  const done = await waitFor(manager, job.id, (snapshot) => snapshot.status === "cancelled");
  assert.equal(done.status, "cancelled");
  await manager.shutdown();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("重启后把未完成任务标记为 interrupted", async () => {
  const dir = tmpDir();
  const manager = new JobManager(dir);
  await manager.init();
  const job = manager.create({
    type: "generate",
    total: 1,
    run: async (_job, signal) => {
      await new Promise((resolve) => signal.addEventListener("abort", resolve));
      return {};
    },
  });
  await manager.persist();
  const reopened = new JobManager(dir);
  await reopened.init();
  assert.equal(reopened.get(job.id)?.status, "interrupted");
  await manager.shutdown();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("并发上限 1：第二个任务排队", async () => {
  const dir = tmpDir();
  const manager = new JobManager(dir, { concurrency: 1 });
  await manager.init();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const first = manager.create({
    type: "generate",
    total: 1,
    run: async () => {
      await gate;
      return {};
    },
  });
  const second = manager.create({
    type: "generate",
    total: 1,
    run: async () => ({}),
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(manager.get(second.id)?.status, "queued");
  release();
  await waitFor(manager, first.id, (snapshot) => snapshot.status === "completed");
  await waitFor(manager, second.id, (snapshot) => snapshot.status === "completed");
  await manager.shutdown();
  fs.rmSync(dir, { recursive: true, force: true });
});
