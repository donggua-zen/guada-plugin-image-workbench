import assert from "node:assert/strict";

/** 通过既有 round-events SSE 验证真实组件；不调用生成、重试或取消 API。 */
export async function checkTileStatuses({ win, root, roundOne, emitRound }) {
  const prompt = "图片级状态回归";
  const roundId = "round-tile-status-regression";
  const createdAt = Number(roundOne.createdAt) + 50;
  const settle = () => new Promise((resolve) => win.setTimeout(resolve, 20));
  const activeStatuses = new Set(["queued", "running", "downloading", "saving"]);
  const labels = {
    queued: "排队中",
    running: "生成中",
    cancelled: "已取消",
    failed: "生成失败",
    interrupted: "任务中断",
  };
  assert.ok(roundOne.images[0], "tile status fixtures need an existing gallery item shape");
  const images = Array.from({ length: 7 }, (_, index) => ({
    ...roundOne.images[0],
    id: `tile-status-image-${index + 1}`,
    file: `tile-status-image-${index + 1}.png`,
    prompt: `${prompt}结果 ${index + 1}`,
    createdAt: createdAt + index,
  }));
  const firstImages = images.slice(0, 3);
  const batch = (index, status, items = [], requested = 2) => ({
    index,
    requested,
    jobId: `job-tile-status-${index}`,
    status,
    imageIds: items.map((item) => item.id),
    actualCount: items.length,
    warnings: [],
    error: status === "failed" ? "上游返回错误" : status === "interrupted" ? "连接提前断开" : null,
    startedAt: status === "queued" ? null : createdAt + 1,
    finishedAt: ["queued", "running"].includes(status) ? null : createdAt + 2,
  });
  const snapshot = (status, batches, items = [], overrides = {}) => ({
    ...roundOne,
    ...overrides,
    id: roundId,
    jobId: "job-tile-status-regression",
    prompt,
    mode: "text",
    operation: "",
    sourceImageId: null,
    reference: null,
    references: [],
    count: overrides.count ?? 4,
    batchSize: 2,
    status,
    message: labels[status] || "",
    error: ["failed", "interrupted"].includes(status) ? "历史任务未能完成" : null,
    batches,
    imageIds: items.map((item) => item.id),
    images: items,
    liveMessage: "",
    liveProgress: null,
    createdAt,
    startedAt: status === "queued" ? null : createdAt + 1,
    finishedAt: activeStatuses.has(status) ? null : createdAt + 2,
  });
  const slots = (status, batchIndex, count = 2) => Array.from({ length: count }, () => ({ status, batchIndex }));
  const cardForTest = () => root.querySelector('.round-card[data-prompt="图片级状态回归"]');
  let originalCard;
  const publish = async (round) => {
    emitRound(round);
    await settle();
    const card = cardForTest();
    assert.ok(card, "tile status regression round must render from SSE");
    assert.equal(root.querySelectorAll('.round-card[data-prompt="图片级状态回归"]').length, 1, "all snapshots must update one regression round");
    if (originalCard) assert.equal(card, originalCard, "SSE updates must reuse the same round card");
    else originalCard = card;
    assert.equal(card.getAttribute("data-round-status"), round.status, "round snapshot must reach the real component");
    const meta = card.querySelector(".round-meta");
    assert.ok(meta, "round header must retain generation parameters");
    assert.doesNotMatch(meta.textContent || "", /排队中|生成中|下载中|保存中|部分完成|已取消|生成失败|任务中断|已完成|生成完成/, "round metadata must not repeat tile statuses");
    assert.ok((meta.textContent || "").includes(round.model), "round metadata must retain the model parameter");
    const grid = card.querySelector(".round-images");
    const renderedImages = grid ? [...grid.querySelectorAll("img")] : [];
    assert.deepEqual(renderedImages.map((image) => image.getAttribute("alt")), round.images.map((image) => image.prompt), "all returned images must appear exactly once, independently of the sequential src load queue");
    return card;
  };
  const tiles = () => {
    const grid = cardForTest().querySelector(".round-images");
    return grid ? [...grid.querySelectorAll(".tile")] : [];
  };
  const batchTiles = (index) => tiles().filter((tile) => tile.getAttribute("data-batch-index") === String(index));
  const expectTiles = (expected, context) => {
    const actual = tiles();
    assert.equal(actual.length, expected.length, `${context}: tile count`);
    const grid = cardForTest().querySelector(".round-images");
    assert.equal(grid?.querySelectorAll("[data-tile-status]").length || 0, expected.length, `${context}: every tile needs one explicit status`);
    actual.forEach((tile, index) => {
      const { status, batchIndex } = expected[index];
      const description = `${context}: tile ${index}`;
      assert.equal(tile.getAttribute("data-tile-status"), status, `${description} status`);
      assert.equal(tile.getAttribute("data-batch-index"), batchIndex === null ? null : String(batchIndex), `${description} batch ownership`);
      assert.equal(tile.classList.contains("aurora-tile"), status === "running", `${description}: only running placeholders animate`);
      assert.equal(tile.querySelectorAll(".aurora-blob").length, status === "running" ? 2 : 0, `${description}: animation blob count`);
      if (status === "completed") {
        assert.ok(tile.querySelector("img"), `${description}: returned result must render an image element`);
        assert.equal(tile.classList.contains("generation-tile"), false, `${description}: results are not placeholders`);
        assert.equal(tile.classList.contains("batch-failed-tile"), false, `${description}: results are not failures`);
      } else {
        assert.equal(tile.querySelector("img"), null, `${description}: placeholders must not masquerade as returned images`);
        const batchFailure = batchIndex !== null && ["failed", "interrupted"].includes(status);
        assert.equal(tile.classList.contains("batch-failed-tile"), batchFailure, `${description}: failed batches retain their existing UI`);
        if (!batchFailure) {
          assert.ok(tile.classList.contains("generation-tile"), `${description}: ordinary placeholders need the generation class`);
          assert.equal(tile.querySelectorAll(".generation-tile-status").length, 1, `${description}: one visible status label`);
          assert.equal(tile.querySelector(".generation-tile-status").textContent.trim(), labels[status], `${description}: localized status label`);
        } else {
          // 批次失败保留原有错误/重试布局；若使用共享状态标签，也不能误标为生成中。
          const label = tile.querySelector(".generation-tile-status");
          if (label) assert.equal(label.textContent.trim(), labels[status], `${description}: failure status label`);
        }
      }
    });
    return actual;
  };
  const assertSameNodes = (actual, previous, context) => {
    assert.equal(actual.length, previous.length, `${context}: node count`);
    previous.forEach((node, index) => assert.equal(actual[index], node, `${context}: node ${index} must be reused`));
  };
  const captureImages = () => tiles().filter((tile) => tile.getAttribute("data-tile-status") === "completed").map((tile) => ({ tile, image: tile.querySelector("img") }));
  const assertImagesPreserved = (saved, context) => {
    saved.forEach(({ tile, image }, index) => {
      assert.ok(cardForTest().contains(tile), `${context}: completed tile ${index} must stay mounted`);
      assert.equal(tile.querySelector("img"), image, `${context}: completed image ${index} must not be replaced`);
      assert.equal(tile.getAttribute("data-tile-status"), "completed", `${context}: completed status must not regress`);
    });
  };

  // 1. 同一轮内按批次共享状态，不能把排队批次也画成动态生成中。
  await publish(snapshot("running", [batch(0, "running"), batch(1, "queued")]));
  expectTiles([...slots("running", 0), ...slots("queued", 1)], "running and queued batches");
  const alreadyRunning = batchTiles(0);
  const formerlyQueued = batchTiles(1);
  for (const [index, text] of [[0, "生成中"], [1, "排队中"]]) {
    assert.deepEqual(batchTiles(index).map((tile) => tile.querySelector(".generation-tile-status").textContent.trim()), [text, text], `batch ${index} must share one status across its slots`);
  }

  // 2. pending key 不随 queued -> running 改变；原先运行中的批次也不能重建。
  await publish(snapshot("running", [batch(0, "running"), batch(1, "running")]));
  expectTiles([...slots("running", 0), ...slots("running", 1)], "queued batch starts running");
  assertSameNodes(batchTiles(0), alreadyRunning, "already running batch");
  assertSameNodes(batchTiles(1), formerlyQueued, "queued to running batch");

  // 3. completed 批次只展示实际返回数，短返回不补位，超额返回也不裁切。
  await publish(snapshot("running", [batch(0, "completed", images.slice(0, 1)), batch(1, "queued")], images.slice(0, 1)));
  expectTiles([...slots("completed", 0, 1), ...slots("queued", 1)], "completed batch returned fewer images");
  const firstResult = captureImages();
  await publish(snapshot("running", [batch(0, "completed", firstImages), batch(1, "queued")], firstImages));
  expectTiles([...slots("completed", 0, 3), ...slots("queued", 1)], "completed batch returned extra images");
  assertImagesPreserved(firstResult, "additional results");
  const completedImages = captureImages();

  // 4. 已完成结果与 failed/interrupted 批次并存；每个失败批次仅 slot 0 有重试入口。
  await publish(snapshot("partial", [batch(0, "completed", firstImages), batch(1, "failed"), batch(2, "interrupted")], firstImages, { count: 6 }));
  expectTiles([...slots("completed", 0, 3), ...slots("failed", 1), ...slots("interrupted", 2)], "failed and interrupted batches");
  assert.equal(cardForTest().querySelectorAll(".batch-failed-tile").length, 4, "each failed/interrupted request slot keeps its failure tile");
  assert.equal(cardForTest().querySelectorAll(".batch-retry").length, 2, "retry entry is per batch, not per round or per slot");
  for (const index of [1, 2]) {
    const failedTiles = batchTiles(index);
    assert.equal(failedTiles[0].querySelectorAll(".batch-retry").length, 1, `batch ${index} slot 0 exposes retry`);
    assert.equal(failedTiles[1].querySelector(".batch-retry"), null, `batch ${index} slot 1 must not duplicate retry`);
  }
  assertImagesPreserved(completedImages, "failure snapshot");
  await publish(snapshot("queued", [batch(0, "completed", firstImages), batch(1, "queued"), batch(2, "queued")], firstImages, { count: 6 }));
  expectTiles([...slots("completed", 0, 3), ...slots("queued", 1), ...slots("queued", 2)], "retry SSE queued");
  assert.equal(cardForTest().querySelector(".batch-retry"), null, "retry SSE must remove obsolete failure controls");
  assertImagesPreserved(completedImages, "retry queued");
  const retryPending = [...batchTiles(1), ...batchTiles(2)];
  await publish(snapshot("running", [batch(0, "completed", firstImages), batch(1, "running"), batch(2, "running")], firstImages, { count: 6 }));
  expectTiles([...slots("completed", 0, 3), ...slots("running", 1), ...slots("running", 2)], "retry SSE running");
  assertSameNodes([...batchTiles(1), ...batchTiles(2)], retryPending, "retry queued to running");
  assertImagesPreserved(completedImages, "retry running");
  await publish(snapshot("completed", [batch(0, "completed", firstImages), batch(1, "completed", images.slice(3, 5)), batch(2, "completed", images.slice(5, 7))], images, { count: 6 }));
  expectTiles([...slots("completed", 0, 3), ...slots("completed", 1), ...slots("completed", 2)], "retry SSE completed");
  assert.equal(cardForTest().querySelector(".generation-tile"), null, "successful retry leaves no generation placeholders");
  assert.equal(cardForTest().querySelector(".batch-retry"), null, "successful retry leaves no retry controls");
  assertImagesPreserved(completedImages, "retry completed");

  // 5. 部分/全部取消均静止；轮次已取消时，即使批次快照滞后也不能继续动画。
  await publish(snapshot("running", [batch(0, "completed", firstImages), batch(1, "running")], firstImages));
  expectTiles([...slots("completed", 0, 3), ...slots("running", 1)], "before partial cancellation");
  await publish(snapshot("partial", [batch(0, "completed", firstImages), batch(1, "cancelled")], firstImages));
  expectTiles([...slots("completed", 0, 3), ...slots("cancelled", 1)], "partial result with cancelled batch");
  assertImagesPreserved(completedImages, "partial result with cancelled batch");
  for (const status of ["cancelled", "queued", "running"]) {
    await publish(snapshot("cancelled", [batch(0, "completed", firstImages), batch(1, status)], firstImages));
    expectTiles([...slots("completed", 0, 3), ...slots("cancelled", 1)], `partial cancellation with ${status} batch snapshot`);
    assertImagesPreserved(completedImages, `partial cancellation with ${status} batch snapshot`);
    assert.equal(cardForTest().querySelector(".batch-retry"), null, "cancelled slots must not expose failure retry");
  }
  for (const statuses of [["cancelled", "cancelled"], ["queued", "running"]]) {
    await publish(snapshot("cancelled", [batch(0, statuses[0]), batch(1, statuses[1])]));
    expectTiles([...slots("cancelled", 0), ...slots("cancelled", 1)], `full cancellation with ${statuses.join("/")} batch snapshot`);
  }

  // 6. 无 batches 的旧记录仍按轮次状态映射，且不伪造 data-batch-index。
  let fallbackPending;
  for (const status of ["queued", "running", "downloading", "saving"]) {
    await publish(snapshot(status, []));
    const expectedStatus = status === "queued" ? "queued" : "running";
    const current = expectTiles(slots(expectedStatus, null, 4), `legacy ${status}`);
    if (fallbackPending) assertSameNodes(current, fallbackPending, `legacy pending transition to ${status}`);
    fallbackPending = current;
  }
  await publish(snapshot("completed", [], images.slice(0, 1)));
  expectTiles(slots("completed", null, 1), "legacy completed short response");
  assert.equal(cardForTest().querySelector(".generation-tile"), null, "legacy completed short response must not be padded to requested count");
  await publish(snapshot("completed", []));
  expectTiles([], "legacy completed empty response");
  for (const status of ["cancelled", "failed", "interrupted"]) {
    await publish(snapshot(status, []));
    expectTiles(slots(status, null, 4), `legacy empty ${status}`);
    assert.equal(cardForTest().querySelector(".batch-retry"), null, "legacy records must not invent batch retry controls");
    await publish(snapshot(status, [], images.slice(0, 1)));
    expectTiles([...slots("completed", null, 1), ...slots(status, null, 3)], `legacy partial ${status}`);
  }
}
