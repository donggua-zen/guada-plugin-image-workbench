"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { writeJsonAtomic } = require("./store");

const ACTIVE_STATUSES = new Set(["queued", "running", "downloading", "saving"]);
const BATCH_ACTIVE_STATUSES = new Set(["queued", "running"]);
const BATCH_STATUSES = new Set([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
const ALL_STATUSES = new Set([
  "queued",
  "running",
  "downloading",
  "saving",
  "completed",
  "partial",
  "failed",
  "cancelled",
  "interrupted",
]);
const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 50;
const MAX_STORED_ROUNDS = 100;

function normalizeWarning(raw) {
  if (!raw) return null;
  if (typeof raw === "string") return { index: null, message: raw };
  if (typeof raw !== "object") return null;
  const message = String(raw.message || raw.error || "").trim();
  if (!message) return null;
  const index = Number.isFinite(Number(raw.index)) ? Number(raw.index) : null;
  return { index, message };
}

function normalizeBatch(raw, fallbackIndex = 0) {
  const data = raw && typeof raw === "object" ? raw : {};
  const imageIds = Array.isArray(data.imageIds)
    ? data.imageIds.map(String).filter(Boolean)
    : [];
  const requested = Number.isFinite(Number(data.requested))
    ? Math.max(1, Math.trunc(Number(data.requested)))
    : 1;
  return {
    index: Number.isFinite(Number(data.index))
      ? Math.max(0, Math.trunc(Number(data.index)))
      : fallbackIndex,
    requested,
    jobId: String(data.jobId || ""),
    status: BATCH_STATUSES.has(data.status) ? data.status : "queued",
    imageIds,
    actualCount: Number.isFinite(Number(data.actualCount))
      ? Math.max(0, Math.trunc(Number(data.actualCount)))
      : imageIds.length,
    warnings: Array.isArray(data.warnings)
      ? data.warnings.map(normalizeWarning).filter(Boolean)
      : [],
    error: data.error ? String(data.error) : null,
    startedAt: data.startedAt ? Number(data.startedAt) : null,
    finishedAt: data.finishedAt ? Number(data.finishedAt) : null,
  };
}

function cloneBatch(batch) {
  return {
    ...batch,
    imageIds: [...batch.imageIds],
    warnings: batch.warnings.map((warning) => ({ ...warning })),
  };
}

function cloneRound(round) {
  return {
    ...round,
    reference: round.reference ? { ...round.reference } : null,
    references: Array.isArray(round.references)
      ? round.references.map((item) => ({ ...item }))
      : [],
    imageIds: [...round.imageIds],
    batches: Array.isArray(round.batches)
      ? round.batches.map(cloneBatch)
      : [],
  };
}

function normalizeReference(raw) {
  if (!raw || typeof raw !== "object") return null;
  const uploadId = String(raw.uploadId || "").trim() || null;
  const galleryId = uploadId ? null : String(raw.galleryId || "").trim() || null;
  const mediaType = raw.mediaType ? String(raw.mediaType) : null;
  if (!galleryId && !uploadId) return null;
  return { galleryId, uploadId, mediaType };
}

function normalizeRoundReferences(raw, legacyReference) {
  const references = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    const reference = normalizeReference(item);
    if (!reference) continue;
    // 与 loadReferences 一致：双 ID 条目优先使用上传图，按实际来源保序去重。
    const key = reference.uploadId
      ? `upload:${reference.uploadId}`
      : `gallery:${reference.galleryId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    references.push(reference);
  }
  if (!references.length) {
    const legacy = normalizeReference(legacyReference);
    if (legacy) references.push(legacy);
  }
  return references;
}

function imageIdsFromBatches(batches, fallback = []) {
  if (!Array.isArray(batches) || !batches.length) return fallback;
  const ids = [];
  for (const batch of batches) {
    for (const id of batch.imageIds || []) {
      if (id) ids.push(String(id));
    }
  }
  return ids;
}

/**
 * 创作轮次存储。
 *
 * 每次提交对应一条 round；图片仍保存在 ImageStore，round 只记录 imageIds。
 * 一个 round 可以拆成多个批次，每个批次对应一个独立生成 job。
 * 写入使用原子替换并串行化，避免创建轮次与任务启动同时写文件时互相覆盖。
 */
class RoundStore {
  constructor(dataDir, options = {}) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, "rounds.json");
    this.maxStored = Math.max(1, Number(options.maxStored) || MAX_STORED_ROUNDS);
    this.rounds = [];
    this.listeners = new Map();
    this.allListeners = new Set();
    this.writeChain = Promise.resolve();
    this.ready = false;
  }

  async init() {
    await fs.promises.mkdir(this.dataDir, { recursive: true });
    await this.load();
    this.ready = true;
  }

  async load() {
    let stored = [];
    try {
      const raw = JSON.parse(await fs.promises.readFile(this.filePath, "utf8"));
      stored = Array.isArray(raw) ? raw : [];
    } catch {
      stored = [];
    }
    let changed = false;
    const now = Date.now();
    const rounds = [];
    for (const item of stored) {
      if (!item || !item.id) continue;
      const round = this.normalize(item);
      if (ACTIVE_STATUSES.has(round.status)) {
        round.status = "interrupted";
        round.message = "宿主重启，任务已中断";
        round.error = round.message;
        round.finishedAt = now;
        round.batches = round.batches.map((batch) =>
          BATCH_ACTIVE_STATUSES.has(batch.status)
            ? {
                ...batch,
                status: "interrupted",
                error: round.message,
                finishedAt: now,
              }
            : batch,
        );
        changed = true;
      }
      rounds.push(round);
    }
    rounds.sort((a, b) => a.createdAt - b.createdAt);
    if (rounds.length > this.maxStored) {
      rounds.splice(0, rounds.length - this.maxStored);
      changed = true;
    }
    this.rounds = rounds;
    if (changed) await this.persist();
  }

  normalize(raw = {}) {
    const batches = Array.isArray(raw.batches)
      ? raw.batches.map((batch, index) => normalizeBatch(batch, index))
      : [];
    const fallbackImageIds = Array.isArray(raw.imageIds)
      ? raw.imageIds.map(String).filter(Boolean)
      : [];
    const references = normalizeRoundReferences(raw.references, raw.reference);
    return {
      id: String(raw.id || ""),
      jobId: String(raw.jobId || ""),
      prompt: String(raw.prompt || ""),
      negativePrompt: String(raw.negativePrompt || ""),
      mode: raw.mode === "image" ? "image" : "text",
      operation: raw.operation === "inpaint" ? "inpaint" : "",
      sourceImageId: raw.sourceImageId ? String(raw.sourceImageId) : null,
      maskFile: raw.maskFile ? String(raw.maskFile) : null,
      providerConfigId: String(raw.providerConfigId || ""),
      model: String(raw.model || ""),
      ratio: String(raw.ratio || ""),
      size: String(raw.size || ""),
      count: Number.isFinite(Number(raw.count)) ? Number(raw.count) : 1,
      batchSize: Number.isFinite(Number(raw.batchSize))
        ? Math.max(1, Math.trunc(Number(raw.batchSize)))
        : 1,
      batches,
      quality: String(raw.quality || ""),
      background: String(raw.background || ""),
      outputFormat: String(raw.outputFormat || ""),
      compression: Number.isFinite(Number(raw.compression)) ? Number(raw.compression) : 90,
      moderation: String(raw.moderation || ""),
      seed: raw.seed === undefined || raw.seed === null ? null : Number(raw.seed),
      sendSeed: raw.sendSeed === true,
      sendNegative: raw.sendNegative === true,
      reference: references[0] || null,
      references,
      status: ALL_STATUSES.has(raw.status) ? raw.status : "queued",
      error: raw.error ? String(raw.error) : null,
      message: raw.message ? String(raw.message) : "",
      imageIds: imageIdsFromBatches(batches, fallbackImageIds),
      revisedPrompt: raw.revisedPrompt ? String(raw.revisedPrompt) : null,
      createdAt: Number(raw.createdAt) || Date.now(),
      startedAt: raw.startedAt ? Number(raw.startedAt) : null,
      finishedAt: raw.finishedAt ? Number(raw.finishedAt) : null,
    };
  }

  create(input = {}) {
    const now = Date.now();
    const round = this.normalize({
      ...input,
      id: `round-${crypto.randomUUID()}`,
      status: input.status || "queued",
      createdAt: now,
    });
    this.rounds.push(round);
    if (this.rounds.length > this.maxStored) {
      this.rounds.splice(0, this.rounds.length - this.maxStored);
    }
    this.emit(round);
    void this.persist();
    return cloneRound(round);
  }

  async remove(id) {
    const index = this.rounds.findIndex((round) => round.id === String(id || ""));
    if (index < 0) return false;
    this.rounds.splice(index, 1);
    await this.persist();
    return true;
  }

  update(id, patch = {}) {
    return this.mutate(id, (current) => ({ ...current, ...patch }));
  }

  /**
   * 原子读改写。updater 内同步修改，避免多个批次并发完成时互相覆盖。
   */
  mutate(id, updater) {
    const index = this.rounds.findIndex((round) => round.id === String(id || ""));
    if (index < 0) return null;
    const current = this.rounds[index];
    const draft = cloneRound(current);
    const patch = typeof updater === "function" ? updater(draft) : updater;
    const next = this.normalize({
      ...current,
      ...(patch && typeof patch === "object" ? patch : {}),
      id: current.id,
      createdAt: current.createdAt,
    });
    this.rounds[index] = next;
    this.emit(next);
    void this.persist();
    return cloneRound(next);
  }

  updateBatch(id, batchIndex, patch = {}) {
    return this.mutate(id, (round) => {
      const index = Number(batchIndex);
      if (!Number.isInteger(index) || index < 0) return round;
      const batches = round.batches.map((batch, itemIndex) =>
        itemIndex === index ? { ...batch, ...patch } : batch,
      );
      return {
        ...round,
        batches,
        imageIds: imageIdsFromBatches(batches, round.imageIds),
      };
    });
  }

  get(id) {
    const round = this.rounds.find((item) => item.id === String(id || ""));
    return round ? cloneRound(round) : null;
  }

  listActive() {
    return this.rounds
      .filter((round) => ACTIVE_STATUSES.has(round.status))
      .map(cloneRound);
  }

  findByJobId(jobId) {
    const id = String(jobId || "");
    const round = this.rounds.find(
      (item) =>
        item.jobId === id ||
        (Array.isArray(item.batches) && item.batches.some((batch) => batch.jobId === id)),
    );
    return round ? cloneRound(round) : null;
  }

  subscribe(id, listener) {
    const roundId = String(id || "");
    if (!this.rounds.some((round) => round.id === roundId)) return () => {};
    let set = this.listeners.get(roundId);
    if (!set) {
      set = new Set();
      this.listeners.set(roundId, set);
    }
    set.add(listener);
    const snapshot = this.get(roundId);
    if (snapshot) listener(snapshot);
    return () => {
      const current = this.listeners.get(roundId);
      if (!current) return;
      current.delete(listener);
      if (!current.size) this.listeners.delete(roundId);
    };
  }

  subscribeAll(listener) {
    this.allListeners.add(listener);
    return () => {
      this.allListeners.delete(listener);
    };
  }

  emit(round) {
    const snapshot = cloneRound(round);
    const set = this.listeners.get(round.id);
    if (set) {
      for (const listener of [...set]) {
        try {
          listener(snapshot);
        } catch {
          // 订阅方异常不应影响轮次更新
        }
      }
    }
    for (const listener of [...this.allListeners]) {
      try {
        listener(snapshot);
      } catch {
        // 订阅方异常不应影响轮次更新
      }
    }
  }

  list(options = {}) {
    const total = this.rounds.length;
    const requested = Number(options.limit);
    const limit = Number.isFinite(requested) && requested > 0
      ? Math.min(Math.floor(requested), MAX_LIST_LIMIT)
      : DEFAULT_LIST_LIMIT;
    const rounds = this.rounds.slice(Math.max(0, total - limit)).map(cloneRound);
    return { rounds, total, limit };
  }

  persist() {
    const snapshot = this.rounds.map(cloneRound);
    this.writeChain = this.writeChain
      .then(() => writeJsonAtomic(this.filePath, snapshot))
      .catch(() => {
        // 磁盘写入失败不应打断生成流程；下一次写入会覆盖为最新状态
      });
    return this.writeChain;
  }
}

module.exports = {
  RoundStore,
  normalizeRoundReferences,
  ACTIVE_STATUSES,
  BATCH_STATUSES,
  MAX_STORED_ROUNDS,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
};
