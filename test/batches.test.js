"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { buildBatchSizes, createBatchPlan } = require("../lib/batches.js");

test("每批 n 按总数正确拆分", () => {
  assert.deepEqual(buildBatchSizes(4, 1), [1, 1, 1, 1]);
  assert.deepEqual(buildBatchSizes(4, 2), [2, 2]);
  assert.deepEqual(buildBatchSizes(4, 3), [3, 1]);
  assert.deepEqual(buildBatchSizes(4, 4), [4]);
  assert.deepEqual(buildBatchSizes(2, 4), [2]);
  assert.deepEqual(buildBatchSizes(1, 1), [1]);
});

test("非法批次参数回退为单张批次", () => {
  assert.deepEqual(buildBatchSizes(0, 0), [1]);
  assert.deepEqual(buildBatchSizes("x", "y"), [1]);
  assert.deepEqual(buildBatchSizes(3, -2), [1, 1, 1]);
});

test("createBatchPlan 创建排队的独立批次", () => {
  const plan = createBatchPlan(4, 3);
  assert.equal(plan.length, 2);
  assert.deepEqual(plan.map((batch) => batch.requested), [3, 1]);
  assert.equal(plan[0].status, "queued");
  assert.equal(plan[0].actualCount, 0);
  assert.deepEqual(plan[0].imageIds, []);
});
