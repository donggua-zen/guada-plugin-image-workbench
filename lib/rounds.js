"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { writeJsonAtomic } = require("./store");

const ACTIVE_STATUSES = new Set(["queued", "running", "downloading", "saving"]);
const ALL_STATUSES = new Set([
  "queued",
  "running",
  "downloading",
  "saving",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 50;
const MAX_STORED_ROUNDS = 100;

function cloneRound(round) {
  return {
    ...round,
    reference: round.reference ? { ...round.reference } : null,
    references: Array.isArray(round.references)
      ? round.references.map((item) => ({ ...item }))
      : [],
    imageIds: [...round.imageIds],
  };
}

function normalizeReference(raw) {
  if (!raw || typeof raw !== "object") return null;
  const galleryId = raw.galleryId ? String(raw.galleryId) : null;
  const uploadId = raw.uploadId ? String(raw.uploadId) : null;
  const mediaType = raw.mediaType ? String(raw.mediaType) : null;
  if (!galleryId && !uploadId) return null;
  return { galleryId, uploadId, mediaType };
}

/**
 * 创作轮次存储。
 *
 * 每次提交对应一条 round；图片仍保存在 ImageStore，round 只记录 imageIds。
 * 写入使用原子替换并串行化，避免创建轮次与任务启动同时写文件时互相覆盖。
 */
class RoundStore {
  constructor(dataDir, options = {}) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, "rounds.json");
    this.maxStored = Math.max(1, Number(options.maxStored) || MAX_STORED_ROUNDS);
    this.rounds = [];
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
    return {
      id: String(raw.id || ""),
      jobId: String(raw.jobId || ""),
      prompt: String(raw.prompt || ""),
      negativePrompt: String(raw.negativePrompt || ""),
      mode: raw.mode === "image" ? "image" : "text",
      providerConfigId: String(raw.providerConfigId || ""),
      model: String(raw.model || ""),
      ratio: String(raw.ratio || ""),
      size: String(raw.size || ""),
      count: Number.isFinite(Number(raw.count)) ? Number(raw.count) : 1,
      quality: String(raw.quality || ""),
      background: String(raw.background || ""),
      outputFormat: String(raw.outputFormat || ""),
      compression: Number.isFinite(Number(raw.compression)) ? Number(raw.compression) : 90,
      moderation: String(raw.moderation || ""),
      seed: raw.seed === undefined || raw.seed === null ? null : Number(raw.seed),
      sendSeed: raw.sendSeed === true,
      sendNegative: raw.sendNegative === true,
      reference: normalizeReference(raw.reference),
      references: Array.isArray(raw.references)
        ? raw.references.map(normalizeReference).filter(Boolean)
        : raw.reference
          ? [normalizeReference(raw.reference)].filter(Boolean)
          : [],
      status: ALL_STATUSES.has(raw.status) ? raw.status : "queued",
      error: raw.error ? String(raw.error) : null,
      message: raw.message ? String(raw.message) : "",
      imageIds: Array.isArray(raw.imageIds) ? raw.imageIds.map(String).filter(Boolean) : [],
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
    const index = this.rounds.findIndex((round) => round.id === String(id || ""));
    if (index < 0) return null;
    const current = this.rounds[index];
    const next = this.normalize({
      ...current,
      ...patch,
      id: current.id,
      createdAt: current.createdAt,
    });
    this.rounds[index] = next;
    void this.persist();
    return cloneRound(next);
  }

  get(id) {
    const round = this.rounds.find((item) => item.id === String(id || ""));
    return round ? cloneRound(round) : null;
  }

  findByJobId(jobId) {
    const round = this.rounds.find((item) => item.jobId === String(jobId || ""));
    return round ? cloneRound(round) : null;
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
  MAX_STORED_ROUNDS,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
};
