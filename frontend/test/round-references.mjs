import assert from "node:assert/strict";

/** 验证构建后的真实工作台组件，不访问实际生图服务。 */
export async function checkRoundReferences({ win, root, roundOne, emitRound, getViewer, getSubmission }) {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const click = async (element) => {
    assert.ok(element, "expected reference control to exist");
    element.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await settle();
  };
  const cardFor = (prompt) => root.querySelector(`.round-card[data-prompt="${prompt}"]`);
  const base = "/api/v1/plugins/image-workbench/http/";
  const references = [
    { uploadId: "upload-ref-1", galleryId: null, mediaType: "image/png" },
    { uploadId: null, galleryId: "gallery-ref-2", mediaType: "image/jpeg" },
    { uploadId: "upload-ref-3", galleryId: null, mediaType: "image/png" },
    { uploadId: null, galleryId: "gallery-ref-4", mediaType: "image/png" },
    { uploadId: "upload-ref-5", galleryId: null, mediaType: "image/webp" },
  ];
  const urls = ["upload/upload-ref-1", "media/gallery-ref-2", "upload/upload-ref-3", "media/gallery-ref-4", "upload/upload-ref-5"].map((part) => base + part);
  const referenceRound = {
    ...roundOne,
    id: "round-with-references",
    prompt: "多参考图轮次测试",
    mode: "image",
    status: "queued",
    references,
    reference: references[0],
    count: 4,
    imageIds: [],
    images: [],
    createdAt: roundOne.createdAt + 20,
  };

  assert.equal(cardFor(roundOne.prompt)?.querySelector(".round-reference"), null, "text-only rounds must not show a reference group");
  emitRound(referenceRound);
  await settle();
  let card = cardFor(referenceRound.prompt);
  assert.ok(card, "reference round must render from SSE");
  assert.equal(card.querySelectorAll(".round-reference-thumb").length, 3, "at most three thumbnails are shown");
  assert.equal(card.querySelector(".round-reference-more")?.textContent, "+2");
  assert.equal(card.querySelector(".round-reference-copy"), null, "reference labels should not occupy prompt space");
  assert.ok(!card.querySelector(".round-reference").textContent.includes("本轮已附带"), "reference usage belongs in tooltips, not visible text");
  const promptLines = card.querySelector(".round-prompt-lines");
  assert.ok(promptLines, "prompt needs a dedicated two-line container");
  assert.equal(promptLines.querySelector(".round-meta")?.previousElementSibling, promptLines.querySelector("p"), "metadata must share the two-line prompt container instead of reducing both line widths");
  assert.equal(promptLines.querySelector("p").title, referenceRound.prompt, "truncated prompts remain available on hover");
  assert.match(card.querySelector(".round-reference")?.getAttribute("aria-label") || "", /本轮请求附带 5 张参考图/);
  assert.match(card.querySelector(".round-reference")?.title || "", /不代表模型参考效果/);
  assert.equal(card.querySelectorAll(".generation-tile").length, 4, "reference headers must not change generation placeholders");
  assert.equal(card.querySelectorAll('.generation-tile[data-tile-status="queued"]').length, 4, "queued references round should use static queued slots");
  const thumbnails = [...card.querySelectorAll(".round-reference-thumb img")];
  assert.deepEqual(thumbnails.map((image) => image.getAttribute("src")), urls.slice(0, 3), "upload and gallery references use their own routes");

  await click(card.querySelectorAll(".round-reference-thumb")[1]);
  assert.deepEqual(getViewer(), { visible: true, urls, initialIndex: 1 }, "viewer must receive all original references, not output images");
  await click(card.querySelector(".round-reference-more"));
  assert.equal(getViewer().initialIndex, 3, "more button starts at the first hidden reference");
  assert.deepEqual(getViewer().urls, urls);

  thumbnails[0].dispatchEvent(new win.Event("error"));
  await settle();
  assert.ok(card.querySelector(".round-reference-thumb.is-missing svg"), "failed image needs an explicit fallback");
  assert.match(card.querySelector(".round-reference-thumb.is-missing")?.title || "", /暂时无法预览/);
  assert.match(card.querySelector(".round-reference")?.getAttribute("aria-label") || "", /本轮请求附带 5 张/);
  await click(card.querySelector(".round-reference-thumb"));
  assert.equal(getViewer().urls[0], urls[0], "failed thumbnails must still allow retrying the original URL in the viewer");

  const completed = { ...referenceRound, status: "completed", images: roundOne.images, imageIds: roundOne.imageIds };
  emitRound(completed);
  await settle();
  card = cardFor(referenceRound.prompt);
  assert.equal(card.querySelectorAll(".round-reference-thumb").length, 3, "completion must preserve input references");
  assert.ok(card.querySelector(".round-reference-thumb.is-missing"), "ordinary SSE progress must not retry missing resources repeatedly");
  emitRound({ ...completed, references: [{ ...references[0], uploadId: "replacement-ref" }, ...references.slice(1)] });
  await settle();
  assert.equal(cardFor(referenceRound.prompt).querySelectorAll(".round-reference-thumb.is-missing").length, 0, "changing references resets old error state");
  emitRound(completed);
  await settle();

  const legacy = {
    ...completed,
    id: "legacy-reference-round",
    prompt: "单参考图旧记录",
    references: [],
    reference: { uploadId: "legacy-upload", galleryId: null, mediaType: "image/png" },
    createdAt: roundOne.createdAt + 21,
  };
  emitRound(legacy);
  await settle();
  assert.equal(cardFor(legacy.prompt).querySelectorAll(".round-reference-thumb").length, 1);
  assert.equal(cardFor(legacy.prompt).querySelector(".round-reference-more"), null);
  await click(cardFor(legacy.prompt).querySelector(".round-reference-thumb"));
  assert.deepEqual(getViewer().urls, [base + "upload/legacy-upload"], "empty references arrays fall back to legacy reference");
  emitRound({ ...legacy, references: [null, {}] });
  await settle();
  assert.equal(cardFor(legacy.prompt).querySelectorAll(".round-reference-thumb").length, 1, "invalid plural references must also fall back to the legacy record");

  const dualReference = { uploadId: "preferred-upload", galleryId: "unused-gallery", mediaType: "image/png" };
  emitRound({ ...legacy, reference: null, references: [dualReference, dualReference] });
  await settle();
  assert.equal(cardFor(legacy.prompt).querySelectorAll(".round-reference-thumb").length, 1, "duplicate references must not inflate counts");
  assert.equal(cardFor(legacy.prompt).querySelector(".round-reference-thumb img").getAttribute("src"), base + "upload/preferred-upload", "URL priority must match the backend's upload-first rule");

  const missing = { ...completed, id: "missing-reference-round", prompt: "缺失参考图记录", reference: null, references: [], createdAt: roundOne.createdAt + 22 };
  emitRound(missing);
  await settle();
  assert.match(cardFor(missing.prompt).querySelector(".round-reference-notice")?.textContent || "", /参考图记录缺失/);
  const inconsistent = { ...legacy, id: "text-reference-round", prompt: "文生图异常参考记录", mode: "text", createdAt: roundOne.createdAt + 23 };
  emitRound(inconsistent);
  await settle();
  assert.match(cardFor(inconsistent.prompt).querySelector(".round-reference")?.getAttribute("aria-label") || "", /参考图未用于请求/);
  assert.match(cardFor(inconsistent.prompt).querySelector(".round-reference-thumb")?.title || "", /未使用这张参考图/);
  assert.equal(cardFor(inconsistent.prompt).querySelector(".round-reference-copy"), null, "unusual reference states should stay compact as well");
  emitRound({ ...legacy, id: "inpaint-reference-round", prompt: "局部重绘来源测试", operation: "inpaint", createdAt: roundOne.createdAt + 24 });
  await settle();
  assert.match(cardFor("局部重绘来源测试").querySelector(".round-reference")?.getAttribute("aria-label") || "", /重绘底图/);

  // Re-edit restores the round's own inputs, not whichever references are in the composer now.
  await click(cardFor(completed.prompt).querySelector('[aria-label="重新编辑"]'));
  assert.equal(root.querySelectorAll("#refStrip .ref-thumb").length, 5);
  assert.deepEqual([...root.querySelectorAll("#refStrip .ref-thumb img")].map((image) => image.getAttribute("src")), urls);
  await click(root.querySelector("#sendBtn"));
  assert.equal(getSubmission().mode, "image");
  assert.deepEqual(getSubmission().references, references.map(({ uploadId, galleryId }) => ({ uploadId, galleryId })), "composer submission must carry all restored reference IDs");
  assert.match(cardFor(completed.prompt).querySelector(".round-reference")?.getAttribute("aria-label") || "", /5 张/);
  await click(root.querySelector('.ref-remove[aria-label="移除参考图 1"]'));
  assert.equal(root.querySelectorAll("#refStrip .ref-thumb").length, 4);
  await click(cardFor(completed.prompt).querySelector('[aria-label="再次生成"]'));
  assert.equal(getSubmission().mode, "image");
  assert.deepEqual(getSubmission().references, references.map(({ uploadId, galleryId }) => ({ uploadId, galleryId })), "retry must use original round references even after composer changes");

  // Old single-reference records follow the same path for another generation.
  emitRound(legacy);
  await settle();
  await click(cardFor(legacy.prompt).querySelector('[aria-label="再次生成"]'));
  assert.deepEqual(getSubmission().references, [{ uploadId: "legacy-upload", galleryId: null }]);
  assert.equal(getSubmission().mode, "image");
}
