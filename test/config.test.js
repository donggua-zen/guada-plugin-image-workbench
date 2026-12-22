"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  readConfig,
  publicProviders,
  publicConfig,
  normalizeProviders,
  clampInt,
} = require("../lib/config");

test("readConfig 空配置返回空供应商/模型与默认生成参数", () => {
  const cfg = readConfig({});
  assert.deepEqual(cfg.imageProviders, []);
  assert.deepEqual(cfg.imageModels, []);
  assert.equal(cfg.defaultSize, "1024x1024");
  assert.equal(cfg.timeoutSec, 120);
  assert.equal(cfg.i2iTransport, "auto");
  assert.equal(cfg.maxConcurrency, 4);
  assert.equal(cfg.batchSize, 1);
  assert.equal(clampInt("999", 120, 30, 600), 600);
  assert.equal(clampInt("x", 120, 30, 600), 120);
});

test("并发与批次配置按范围夹取", () => {
  const cfg = readConfig({ maxConcurrency: 99, batchSize: 0 });
  assert.equal(cfg.maxConcurrency, 16);
  assert.equal(cfg.batchSize, 1);
  const low = readConfig({ maxConcurrency: -3, batchSize: 8 });
  assert.equal(low.maxConcurrency, 1);
  assert.equal(low.batchSize, 4);
  const publicValue = publicConfig(cfg, []);
  assert.equal(publicValue.maxConcurrency, 16);
  assert.equal(publicValue.batchSize, 1);
});

test("同一宿主供应商可添加多次，只按配置 id 去重", () => {
  const cfg = readConfig({
    imageProviders: [
      { id: "host:p1", kind: "host", hostProviderId: "p1", name: "P1", baseUrl: "https://relay.test/v1/" },
      { id: "host:p1", kind: "host", hostProviderId: "p1" },
      { id: "host:p1:second", kind: "host", hostProviderId: "p1", name: "P1 二号" },
      { id: "manual:m1", kind: "manual", name: "M1", baseUrl: "https://manual.test/v1/", apiKey: "sk-m1" },
      { id: "bad", kind: "manual", baseUrl: "https://bad.test" },
      { id: "manual:m2", kind: "manual", name: "M2", baseUrl: "" },
    ],
  });
  assert.deepEqual(cfg.imageProviders, [
    {
      id: "host:p1",
      kind: "host",
      protocol: "openai-images",
      hostProviderId: "p1",
      name: "P1",
      baseUrl: "https://relay.test/v1",
    },
    {
      id: "host:p1:second",
      kind: "host",
      protocol: "openai-images",
      hostProviderId: "p1",
      name: "P1 二号",
      baseUrl: "",
    },
    {
      id: "manual:m1",
      kind: "manual",
      protocol: "openai-images",
      name: "M1",
      baseUrl: "https://manual.test/v1",
      apiKey: "sk-m1",
    },
  ]);
});

test("readConfig 只保留属于现有供应商的模型并去重", () => {
  const cfg = readConfig({
    imageProviders: [
      { id: "host:p1", kind: "host", hostProviderId: "p1" },
      { id: "manual:m1", kind: "manual", baseUrl: "https://m1.test/v1" },
    ],
    imageModels: [
      { providerConfigId: "host:p1", model: " image-a " },
      { providerConfigId: "host:p1", model: "image-a" },
      { providerConfigId: "manual:m1", model: "image-b" },
      { providerConfigId: "missing", model: "image-c" },
      { providerConfigId: "manual:m1", model: "" },
    ],
  });
  assert.deepEqual(cfg.imageModels, [
    { id: "host:p1:image-a", providerConfigId: "host:p1", model: "image-a", maxReferences: 1 },
    { id: "manual:m1:image-b", providerConfigId: "manual:m1", model: "image-b", maxReferences: 1 },
  ]);
});

test("显式空供应商/模型不回填任何默认值", () => {
  const cfg = readConfig({ imageProviders: [], imageModels: [] });
  assert.deepEqual(cfg.imageProviders, []);
  assert.deepEqual(cfg.imageModels, []);
});

test("publicProviders 按宿主凭据计算状态且不泄露手动 Key", () => {
  const cfg = readConfig({
    imageProviders: [
      { id: "host:p1", kind: "host", hostProviderId: "p1", name: "Saved" },
      { id: "host:p2", kind: "host", hostProviderId: "p2" },
      { id: "manual:m1", kind: "manual", name: "M1", baseUrl: "https://m1.test/v1", apiKey: "sk-secret" },
    ],
  });
  const providers = publicProviders(cfg, [
    { id: "p1", name: "Host One", protocol: "openai", hasCredentials: true },
  ]);
  assert.deepEqual(providers, [
    {
      id: "host:p1",
      kind: "host",
      protocol: "openai-images",
      name: "Saved",
      hostProviderId: "p1",
      baseUrl: "",
      hasApiKey: true,
      available: true,
    },
    {
      id: "host:p2",
      kind: "host",
      protocol: "openai-images",
      name: "p2",
      hostProviderId: "p2",
      baseUrl: "",
      hasApiKey: false,
      available: false,
    },
    {
      id: "manual:m1",
      kind: "manual",
      protocol: "openai-images",
      name: "M1",
      hostProviderId: "",
      baseUrl: "https://m1.test/v1",
      hasApiKey: true,
      available: true,
    },
  ]);
  assert.equal(JSON.stringify(providers).includes("sk-secret"), false);
});

test("手动供应商协议归一化、参考图上限与超时上限", () => {
  const cfg = readConfig({
    timeoutSec: 9999,
    imageProviders: [
      {
        id: "manual:ali",
        kind: "manual",
        protocol: "dashscope-images",
        name: "阿里云百炼",
        baseUrl: "https://dashscope.aliyuncs.com/",
        apiKey: "sk-ali",
      },
      {
        id: "manual:unknown",
        kind: "manual",
        protocol: "not-a-protocol",
        baseUrl: "https://x.test/v1",
      },
    ],
    imageModels: [
      { providerConfigId: "manual:ali", model: "qwen-image-2.1-pro", maxReferences: 99 },
      { providerConfigId: "manual:ali", model: "qwen-image-3.0-pro", maxReferences: 0 },
    ],
  });
  assert.equal(cfg.timeoutSec, 600);
  assert.equal(cfg.imageProviders[0].protocol, "dashscope-images");
  assert.equal(cfg.imageProviders[0].baseUrl, "https://dashscope.aliyuncs.com");
  assert.equal(cfg.imageProviders[1].protocol, "openai-images");
  assert.deepEqual(
    cfg.imageModels.map((entry) => entry.maxReferences),
    [10, 1],
  );
  const view = publicProviders(cfg, []);
  assert.equal(view[0].protocol, "dashscope-images");
  assert.equal(JSON.stringify(view).includes("sk-ali"), false);
});

test("publicConfig 不包含任何供应商 Key", () => {
  const cfg = readConfig({
    imageProviders: [
      { id: "manual:m1", kind: "manual", name: "M1", baseUrl: "https://m1.test/v1", apiKey: "sk-secret" },
    ],
    imageModels: [{ providerConfigId: "manual:m1", model: "image-a" }],
  });
  const publicValue = publicConfig(cfg, publicProviders(cfg, []));
  assert.equal(JSON.stringify(publicValue).includes("sk-secret"), false);
  assert.equal(JSON.stringify(publicValue).includes('"apiKey"'), false);
});
