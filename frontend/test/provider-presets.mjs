import assert from "node:assert/strict";

/**
 * 供应商预设回归：默认宿主供应商、带 LOGO 的服务商预设、每个预设各自的输入状态。
 * 依赖 smoke 中注册的 Gd* 桩（GdViewSwitch/GdInput/GdButton 渲染为可交互元素）。
 */
export async function checkProviderPresets({ win, root }) {
  const settle = () => new Promise((resolve) => win.setTimeout(resolve, 20));
  const q = (selector) => root.querySelector(selector);
  const qa = (selector) => Array.from(root.querySelectorAll(selector));
  const click = async (element, label) => {
    assert.ok(element, `missing clickable element: ${label}`);
    element.dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await settle();
  };
  const typeInto = async (input, value) => {
    assert.ok(input, "missing input");
    input.value = value;
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
    await settle();
  };
  const dialog = () => q(".wb-provider-dialog");
  const dialogInputs = () => qa('.wb-provider-dialog input[data-stub="GdInput"]');
  const urlInput = () =>
    dialogInputs().find((el) => String(el.placeholder || "").startsWith("https://"));
  const nameInput = () =>
    dialogInputs().find(
      (el) => !String(el.placeholder || "").startsWith("https://") && el.type !== "password",
    );
  const addButton = () =>
    qa(".wb-dialog-actions button").find((el) => (el.textContent || "").trim() === "添加");
  const presetButton = (id) => q(`.wb-provider-dialog .wb-preset[data-preset="${id}"]`);
  const detailPreset = (id) => q(`.wb-settings-field .wb-preset[data-preset="${id}"]`);

  await click(q(".wb-provider-add"), "add provider button");
  assert.ok(dialog(), "provider dialog should render");

  // 1. 默认类型是第一项「宿主供应商」，即使宿主列表为空也不偷偷切到手动。
  assert.equal(
    q('[data-switch="host"]')?.getAttribute("aria-pressed"),
    "true",
    "host provider should be the default type",
  );
  assert.equal(
    q('[data-switch="manual"]')?.getAttribute("aria-pressed"),
    "false",
    "manual type must not be preselected",
  );
  const hint = q(".wb-provider-dialog-hint");
  assert.ok(hint, "empty host list should show a guidance hint");
  assert.match(hint.textContent || "", /模型供应商/);
  assert.equal(addButton()?.disabled, true, "add must stay disabled without a host provider");

  // 2. 切到手动供应商：三张预设卡，默认 OpenAI 且地址已预填。
  await click(q('[data-switch="manual"]'), "manual switch");
  assert.equal(qa(".wb-provider-dialog .wb-preset").length, 3, "three provider presets");
  assert.equal(presetButton("openai")?.getAttribute("aria-pressed"), "true");
  assert.equal(urlInput()?.value, "https://api.openai.com/v1", "OpenAI base url prefilled");
  assert.equal(nameInput()?.value, "OpenAI", "OpenAI name prefilled");

  // 3. 阿里云百炼：官方地址直接预填。
  await click(presetButton("aliyun"), "aliyun preset");
  assert.equal(presetButton("aliyun")?.getAttribute("aria-pressed"), "true");
  assert.equal(urlInput()?.value, "https://dashscope.aliyuncs.com", "DashScope url prefilled");
  assert.equal(urlInput()?.placeholder, "https://dashscope.aliyuncs.com");
  assert.equal(nameInput()?.value, "阿里云百炼");

  // 4. 自定义 OpenAI 兼容：只给占位符，不预填。
  await click(presetButton("custom"), "custom preset");
  assert.equal(urlInput()?.value, "", "custom preset must not prefill");
  assert.equal(urlInput()?.placeholder, "https://api.example.com/v1");

  // 5. 每个预设各自保存输入：在自定义里改完，切走再切回仍在，别的预设不受影响。
  await typeInto(urlInput(), "https://relay.example.test/v1");
  await typeInto(nameInput(), "我的中转");
  await click(presetButton("openai"), "openai preset after custom edits");
  assert.equal(urlInput()?.value, "https://api.openai.com/v1", "OpenAI keeps its own default");
  assert.equal(nameInput()?.value, "OpenAI", "OpenAI keeps its own name");
  await click(presetButton("aliyun"), "aliyun preset");
  assert.equal(urlInput()?.value, "https://dashscope.aliyuncs.com", "DashScope unaffected by custom edits");
  await click(presetButton("custom"), "custom preset again");
  assert.equal(urlInput()?.value, "https://relay.example.test/v1", "custom edits restored");
  assert.equal(nameInput()?.value, "我的中转", "custom name restored");

  // 6. 添加阿里云供应商：列表行出现品牌 LOGO，详情区默认选中阿里云预设。
  await click(presetButton("aliyun"), "aliyun preset before add");
  await click(addButton(), "add provider");
  const addedRow = qa(".wb-provider").find((el) => (el.textContent || "").includes("阿里云百炼"));
  assert.ok(addedRow, "added provider should appear in the sidebar");
  assert.equal(addedRow.getAttribute("aria-pressed"), "true", "added provider becomes selected");
  assert.ok(addedRow.querySelector('.wb-brand-mark[data-brand="aliyun"] svg'), "aliyun row shows brand mark");
  assert.equal(detailPreset("aliyun")?.getAttribute("aria-pressed"), "true", "detail view selects aliyun preset");
  const detailUrl = () =>
    qa('.wb-settings-field input[data-stub="GdInput"]').find((el) =>
      String(el.placeholder || "").startsWith("https://"),
    );
  assert.equal(detailUrl()?.value, "https://dashscope.aliyuncs.com", "saved provider keeps DashScope url");

  // 7. 已建供应商同样按预设记住地址：切到阿里云看得到默认值，切回自定义恢复手填值。
  const relayRow = qa(".wb-provider").find((el) => (el.textContent || "").includes("Manual One"));
  assert.ok(relayRow, "existing manual provider row");
  await click(relayRow, "manual provider row");
  assert.equal(detailPreset("custom")?.getAttribute("aria-pressed"), "true", "custom relay maps to custom preset");
  await click(detailPreset("aliyun"), "aliyun preset in detail");
  assert.equal(detailPreset("aliyun")?.getAttribute("aria-pressed"), "true");
  assert.equal(detailUrl()?.value, "https://dashscope.aliyuncs.com", "switching preset shows DashScope default");
  await click(detailPreset("custom"), "custom preset in detail");
  assert.equal(detailUrl()?.value, "https://manual.example.test/v1", "custom address restored after switching back");
}
