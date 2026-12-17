"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { writeJsonAtomic } = require("./store");

/**
 * 插件级异步任务队列。
 *
 * 工作台是全页 slot（sessionId=null），宿主的 startWork 需要会话上下文，
 * 因此这里自建一个最小任务管理器：
 * - 并发默认 1，其余排队；
 * - 每个任务独立 AbortController；
 * - 进度通过内存事件 + SSE 路由推给前端；
 * - jobs.json 只保存可序列化快照，宿主重启后把未完成任务标为 interrupted。
 */
class JobManager {
  constructor(dataDir, options = {}) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, "jobs.json");
    this.concurrency = Math.max(1, Number(options.concurrency) || 1);
    this.jobs = new Map();
    this.queue = [];
    this.active = 0;
    this.listeners = new Map();
    this.ready = false;
    this.closed = false;
    this.writeChain = Promise.resolve();
  }

  async init() {
    await fs.promises.mkdir(this.dataDir, { recursive: true });
    await this.load();
    this.ready = true;
  }

  /** 更新全局并发上限；调高后立即补位，调低不打断已在运行的任务。 */
  setConcurrency(value) {
    this.concurrency = Math.max(1, Math.trunc(Number(value)) || 1);
    this.pump();
  }

  async load() {
    let stored = [];
    try {
      const raw = JSON.parse(await fs.promises.readFile(this.filePath, "utf8"));
      stored = Array.isArray(raw) ? raw : [];
    } catch {
      stored = [];
    }
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const item of stored) {
      if (!item || !item.id) continue;
      if (item.status === "queued" || item.status === "running") {
        item.status = "interrupted";
        item.error = "宿主重启，任务已中断";
        item.finishedAt = Date.now();
      }
      if (item.finishedAt && item.finishedAt < cutoff) continue;
      this.jobs.set(item.id, {
        ...item,
        controller: null,
        run: null,
        queue: undefined,
      });
    }
    await this.persist();
  }

  create(def = {}) {
    if (this.closed) throw new Error("插件已停止，无法创建任务");
    const id = `job-${crypto.randomUUID()}`;
    const job = {
      id,
      type: String(def.type || "generate"),
      label: String(def.label || "图片生成"),
      status: "queued",
      stage: "queued",
      message: "排队中",
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      progress: { index: 0, total: Number(def.total) || 1 },
      result: null,
      error: null,
      params: def.params || {},
      controller: new AbortController(),
      run: def.run,
    };
    this.jobs.set(id, job);
    this.queue.push(id);
    this.emit(job);
    void this.persist();
    this.pump();
    return this.publicJob(job);
  }

  get(id) {
    const job = this.jobs.get(String(id || ""));
    return job ? this.publicJob(job) : null;
  }

  listActive() {
    return Array.from(this.jobs.values())
      .filter((job) => ["queued", "running"].includes(job.status))
      .map((job) => this.publicJob(job));
  }

  subscribe(id, listener) {
    const jobId = String(id || "");
    if (!this.jobs.has(jobId)) return () => {};
    let set = this.listeners.get(jobId);
    if (!set) {
      set = new Set();
      this.listeners.set(jobId, set);
    }
    set.add(listener);
    const snapshot = this.get(jobId);
    if (snapshot) listener(snapshot);
    return () => {
      const current = this.listeners.get(jobId);
      if (!current) return;
      current.delete(listener);
      if (!current.size) this.listeners.delete(jobId);
    };
  }

  progress(id, patch = {}) {
    const job = this.jobs.get(String(id || ""));
    if (!job || ["completed", "failed", "cancelled", "interrupted"].includes(job.status)) {
      return;
    }
    if (patch.status) job.status = patch.status;
    if (patch.stage) job.stage = patch.stage;
    if (patch.message) job.message = patch.message;
    if (patch.progress && typeof patch.progress === "object") {
      job.progress = { ...job.progress, ...patch.progress };
    }
    this.emit(job);
  }

  cancel(id, reason = "用户取消") {
    const job = this.jobs.get(String(id || ""));
    if (!job) throw new Error("任务不存在");
    if (["completed", "failed", "cancelled", "interrupted"].includes(job.status)) {
      return this.publicJob(job);
    }
    job.status = "cancelled";
    job.stage = "cancelled";
    job.message = reason;
    job.finishedAt = Date.now();
    job.error = null;
    const queueIndex = this.queue.indexOf(job.id);
    if (queueIndex >= 0) this.queue.splice(queueIndex, 1);
    try {
      job.controller.abort();
    } catch {
      /* ignore */
    }
    this.emit(job);
    void this.persist();
    return this.publicJob(job);
  }

  async shutdown() {
    this.closed = true;
    for (const job of this.jobs.values()) {
      if (["queued", "running"].includes(job.status)) {
        job.status = "interrupted";
        job.stage = "interrupted";
        job.message = "插件已停止";
        job.finishedAt = Date.now();
        try {
          job.controller.abort();
        } catch {
          /* ignore */
        }
      }
    }
    this.queue = [];
    this.listeners.clear();
    await this.persist();
  }

  pump() {
    if (this.closed) return;
    while (this.active < this.concurrency && this.queue.length) {
      const id = this.queue.shift();
      const job = this.jobs.get(id);
      if (!job || job.status !== "queued") continue;
      this.active += 1;
      void this.runJob(job);
    }
  }

  async runJob(job) {
    job.status = "running";
    job.stage = "requesting";
    job.message = "正在请求生图服务";
    job.startedAt = Date.now();
    this.emit(job);
    void this.persist();

    try {
      if (typeof job.run !== "function") throw new Error("任务缺少执行函数");
      const result = await job.run(job, job.controller.signal, (patch) => this.progress(job.id, patch));
      if (job.status === "cancelled") {
        job.result = result || null;
      } else {
        job.status = "completed";
        job.stage = "completed";
        job.message = "生成完成";
        job.result = result || null;
        job.finishedAt = Date.now();
      }
    } catch (error) {
      if (job.status === "cancelled" || error?.name === "AbortError" || /cancel|abort/i.test(String(error?.message || ""))) {
        job.status = "cancelled";
        job.stage = "cancelled";
        job.message = "已取消";
      } else {
        job.status = "failed";
        job.stage = "failed";
        job.message = error?.message ? String(error.message) : String(error);
        job.error = job.message;
      }
      job.finishedAt = Date.now();
    } finally {
      this.active = Math.max(0, this.active - 1);
      this.emit(job);
      void this.persist();
      this.pump();
    }
  }

  publicJob(job) {
    return {
      id: job.id,
      type: job.type,
      label: job.label,
      status: job.status,
      stage: job.stage,
      message: job.message,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      progress: job.progress,
      result: job.result,
      error: job.error,
    };
  }

  emit(job) {
    const set = this.listeners.get(job.id);
    if (!set) return;
    const snapshot = this.publicJob(job);
    for (const listener of [...set]) {
      try {
        listener(snapshot);
      } catch {
        // 订阅方异常不应影响任务
      }
    }
  }

  async persist() {
    if (!this.dataDir) return;
    const items = Array.from(this.jobs.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 80)
      .map((job) => ({
        id: job.id,
        type: job.type,
        label: job.label,
        status: job.status,
        stage: job.stage,
        message: job.message,
        createdAt: job.createdAt,
        startedAt: job.startedAt,
        finishedAt: job.finishedAt,
        progress: job.progress,
        result: job.result,
        error: job.error,
      }));
    this.writeChain = this.writeChain
      .then(() => writeJsonAtomic(this.filePath, items))
      .catch(() => {
        // 任务持久化失败不阻断生成；下一次写入会覆盖为最新状态
      });
    await this.writeChain;
  }
}

module.exports = { JobManager };
