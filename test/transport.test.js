"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveTransport } = require("../lib/transport");

function hostCtx() {
  const calls = [];
  return {
    calls,
    ctx: {
      providerHttp: {
        describe: (id) => ({
          id,
          name: id,
          type: "openai",
          protocol: "openai",
          apiUrl: `https://${id}.test`,
          baseUrl: `https://${id}.test/v1`,
          hasCredentials: true,
        }),
        request: async (id, request) => {
          calls.push({ id, request });
          return { statusCode: 200, headers: {}, body: Buffer.from("{}") };
        },
      },
    },
  };
}

test("宿主供应商走 providerHttp，插件不接触 Key", async () => {
  const { ctx, calls } = hostCtx();
  const transport = resolveTransport(ctx, {
    id: "host:p1",
    kind: "host",
    hostProviderId: "p1",
    name: "P1",
    baseUrl: "https://relay.test/v1",
  });
  assert.equal(transport.mode, "host");
  assert.equal(transport.providerConfigId, "host:p1");
  assert.equal(transport.baseUrl, "https://relay.test/v1");
  assert.equal(transport.apiKey, undefined);
  await transport.request({ method: "GET", path: "/models" });
  assert.equal(calls[0].id, "p1");
  assert.equal(calls[0].request.baseUrlOverride, "https://relay.test/v1");
});

test("宿主供应商未设置覆盖时使用宿主地址", () => {
  const { ctx } = hostCtx();
  const transport = resolveTransport(ctx, {
    id: "host:p1",
    kind: "host",
    hostProviderId: "p1",
    baseUrl: "",
  });
  assert.equal(transport.baseUrl, "https://p1.test/v1");
});

test("宿主供应商不可用时 fail-loud", () => {
  const ctx = { providerHttp: { describe: () => null } };
  assert.throws(
    () =>
      resolveTransport(ctx, {
        id: "host:p1",
        kind: "host",
        hostProviderId: "p1",
        baseUrl: "",
      }),
    /所选供应商不可用/,
  );
});

test("手动供应商使用自己的地址与 Key", () => {
  const transport = resolveTransport(
    {},
    {
      id: "manual:m1",
      kind: "manual",
      name: "M1",
      baseUrl: "https://m1.test/v1",
      apiKey: "sk-m1",
    },
  );
  assert.equal(transport.mode, "manual");
  assert.equal(transport.providerConfigId, "manual:m1");
  assert.equal(transport.baseUrl, "https://m1.test/v1");
  assert.equal(transport.apiKey, "sk-m1");
  assert.equal(transport.request, null);
});

test("两个手动供应商的地址与 Key 相互隔离", () => {
  const first = resolveTransport(
    {},
    { id: "manual:m1", kind: "manual", baseUrl: "https://m1.test/v1", apiKey: "sk-m1" },
  );
  const second = resolveTransport(
    {},
    { id: "manual:m2", kind: "manual", baseUrl: "https://m2.test/v1", apiKey: "sk-m2" },
  );
  assert.equal(first.baseUrl, "https://m1.test/v1");
  assert.equal(first.apiKey, "sk-m1");
  assert.equal(second.baseUrl, "https://m2.test/v1");
  assert.equal(second.apiKey, "sk-m2");
});

test("手动供应商缺 Key 或地址时 fail-loud", () => {
  assert.throws(
    () =>
      resolveTransport(
        {},
        { id: "manual:m1", kind: "manual", baseUrl: "https://m1.test/v1" },
      ),
    /缺少 API Key/,
  );
  assert.throws(
    () =>
      resolveTransport(
        {},
        { id: "manual:m1", kind: "manual", baseUrl: "", apiKey: "sk-m1" },
      ),
    /缺少 API 地址/,
  );
});
