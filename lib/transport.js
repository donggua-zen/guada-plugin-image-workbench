"use strict";

/**
 * 按插件供应商配置解析传输。
 *
 * provider 入参是 readConfig 的 imageProviders 条目，或设置页未保存的草稿：
 * - host：经宿主 ctx.providerHttp 调上游，插件不接触 Key；
 * - manual：使用该供应商自己的 baseUrl + apiKey。
 */
function resolveTransport(ctx, provider) {
  if (!provider || typeof provider !== "object") {
    throw new Error("请先在设置中添加生图供应商。");
  }

  if (provider.kind === "host") {
    const hostProviderId = String(provider.hostProviderId || "").trim();
    if (!hostProviderId) {
      throw new Error("宿主供应商配置不完整，请重新添加。");
    }
    const host = ctx.providerHttp?.describe
      ? ctx.providerHttp.describe(hostProviderId)
      : null;
    if (!host || !host.hasCredentials) {
      throw new Error(
        "所选供应商不可用（未启用或缺少 API 地址/Key）。请到 设置 → 模型服务 检查。",
      );
    }
    const override = String(provider.baseUrl || "").trim();
    return {
      mode: "host",
      providerConfigId: provider.id,
      providerId: hostProviderId,
      provider: host,
      baseUrl: override || host.baseUrl,
      request: (request) =>
        ctx.providerHttp.request(hostProviderId, {
          ...request,
          ...(override ? { baseUrlOverride: override } : {}),
        }),
    };
  }

  if (provider.kind === "manual") {
    const baseUrl = String(provider.baseUrl || "").trim();
    if (!baseUrl) {
      throw new Error("手动供应商缺少 API 地址，请到设置中补充。");
    }
    if (!provider.apiKey) {
      throw new Error("手动供应商缺少 API Key，请到设置中补充。");
    }
    return {
      mode: "manual",
      providerConfigId: provider.id,
      providerId: "",
      provider: null,
      baseUrl,
      apiKey: provider.apiKey,
      headers: undefined,
      request: null,
    };
  }

  throw new Error("供应商类型无效，请重新添加。");
}

module.exports = { resolveTransport };
