"use strict";

function clampBatchValue(value, fallback = 1) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.trunc(n));
}

/**
 * 按每批最大数量拆分请求。
 * 例：buildBatchSizes(4, 2) => [2, 2]；buildBatchSizes(4, 3) => [3, 1]。
 * 返回的是每批请求的 n，不假设上游实际返回数量。
 */
function buildBatchSizes(count, batchSize) {
  const total = clampBatchValue(count);
  const size = clampBatchValue(batchSize);
  const result = [];
  for (let remaining = total; remaining > 0; remaining -= size) {
    result.push(Math.min(size, remaining));
  }
  return result;
}

function createBatchPlan(count, batchSize) {
  return buildBatchSizes(count, batchSize).map((requested, index) => ({
    index,
    requested,
    jobId: "",
    status: "queued",
    imageIds: [],
    actualCount: 0,
    warnings: [],
    error: null,
    startedAt: null,
    finishedAt: null,
  }));
}

module.exports = { buildBatchSizes, createBatchPlan };
