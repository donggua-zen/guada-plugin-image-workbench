"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ImageWorkbenchPlugin = require("../index.js");

const HOSTS = [
  {
    id: "p1",
    name: "Host One",
    type: "openai",
    protocol: "openai",
    apiUrl: "https://p1.test/v1",
    baseUrl: "https://p1.test/v1",
    hasCredentials: true,
  },
  {
    id: "p2",
    name: "Host Two",
    type: "openai",
    protocol: "openai",
    apiUrl: "https://p2.test/v1",
    baseUrl: "https://p2.test/v1",
    hasCredentials: false,
  },
];

function makePlugin(initial = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "iw-settings-"));
  const raw = { ...initial };
  const plugin = new ImageWorkbenchPlugin({
    storeFactory: () => ({
      init: async () => {},
      stats: () => ({ count: 0, bytes: 0 }),
    }),
    jobsFactory: () => ({
      init: async () => {},
      listActive: () => [],
      subscribe: () => () => {},
      shutdown: async () => {},
    }),
  });
  plugin.ctx = {
    plugin: { dir: "", dataDir },
    storage: {
      dataDir,
      getData: async () => ({ ...raw }),
      getValue: async (_key, fallback) => fallback,
      setValue: async (key, value) => {
        raw[key] = value;
      },
      deleteValue: async (key) => {
        delete raw[key];
      },
    },
    providerHttp: {
      listProviders: () => HOSTS,
      describe: (id) => HOSTS.find((host) => host.id === id) || null,
      request: async () => ({ statusCode: 200, headers: {}, body: Buffer.from("{}") }),
    },
    llm: { listModels: async () => [], complete: async () => ({ text: "" }) },
  };
  return { plugin, raw, dataDir };
}

test("saveSettings 保存供应商与模型，公共视图不泄露 Key", async () => {
  const { plugin, raw, dataDir } = makePlugin();
  try {
    const saved = await plugin.saveSettings({
      config: {
        imageProviders: [
          { id: "host:p1", kind: "host", hostProviderId: "p1" },
          {
            id: "manual:m1",
            kind: "manual",
            name: "Manual One",
            baseUrl: "https://m1.test/v1",
            apiKey: "sk-secret",
          },
        ],
        imageModels: [
          { providerConfigId: "host:p1", model: "image-a" },
          { providerConfigId: "manual:m1", model: "manual-a" },
        ],
        maxConcurrency: 3,
        batchSize: 2,
      },
      preferences: {
        imageModelId: "manual:m1:manual-a",
        lastProviderConfigId: "manual:m1",
      },
    });

    assert.deepEqual(raw.imageProviders, [
      {
        id: "host:p1",
        kind: "host",
        protocol: "openai-images",
        hostProviderId: "p1",
        name: "Host One",
        baseUrl: "",
      },
      {
        id: "manual:m1",
        kind: "manual",
        protocol: "openai-images",
        name: "Manual One",
        baseUrl: "https://m1.test/v1",
        apiKey: "sk-secret",
      },
    ]);
    assert.deepEqual(
      raw.imageModels.map((entry) => entry.id),
      ["host:p1:image-a", "manual:m1:manual-a"],
    );
    assert.equal(JSON.stringify(saved.config).includes("sk-secret"), false);
    assert.equal(JSON.stringify(saved.settings).includes("sk-secret"), false);
    assert.equal(saved.preferences.imageModelId, "manual:m1:manual-a");
    assert.equal(saved.preferences.lastProviderConfigId, "manual:m1");
    assert.equal(raw.maxConcurrency, 3);
    assert.equal(raw.batchSize, 2);
    assert.equal(saved.config.maxConcurrency, 3);
    assert.equal(saved.settings.batchSize, 2);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("同一宿主供应商可以保存多次，只要求配置 id 唯一", async () => {
  const { plugin, raw, dataDir } = makePlugin();
  try {
    const saved = await plugin.saveSettings({
      config: {
        imageProviders: [
          { id: "host:p1", kind: "host", hostProviderId: "p1", name: "P1 A" },
          { id: "host:p1:second", kind: "host", hostProviderId: "p1", name: "P1 B" },
        ],
        imageModels: [],
      },
    });
    assert.equal(raw.imageProviders.length, 2);
    assert.deepEqual(
      raw.imageProviders.map((provider) => ({
        id: provider.id,
        hostProviderId: provider.hostProviderId,
        name: provider.name,
      })),
      [
        { id: "host:p1", hostProviderId: "p1", name: "P1 A" },
        { id: "host:p1:second", hostProviderId: "p1", name: "P1 B" },
      ],
    );
    assert.equal(saved.config.imageProviders.length, 2);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("已有手动供应商 Key 留空保持，新 Key 覆盖，clearApiKey 清除", async () => {
  const { plugin, raw, dataDir } = makePlugin({
    imageProviders: [
      {
        id: "manual:m1",
        kind: "manual",
        name: "M1",
        baseUrl: "https://m1.test/v1",
        apiKey: "sk-old",
      },
    ],
    imageModels: [{ id: "manual:m1:image-a", providerConfigId: "manual:m1", model: "image-a" }],
  });
  try {
    await plugin.saveSettings({
      config: {
        imageProviders: [
          { id: "manual:m1", kind: "manual", name: "M1", baseUrl: "https://m1.test/v1" },
        ],
        imageModels: [{ providerConfigId: "manual:m1", model: "image-a" }],
      },
    });
    assert.equal(raw.imageProviders[0].apiKey, "sk-old");

    await plugin.saveSettings({
      config: {
        imageProviders: [
          {
            id: "manual:m1",
            kind: "manual",
            name: "M1",
            baseUrl: "https://m1.test/v1",
            apiKey: "sk-new",
          },
        ],
        imageModels: [{ providerConfigId: "manual:m1", model: "image-a" }],
      },
    });
    assert.equal(raw.imageProviders[0].apiKey, "sk-new");

    await plugin.saveSettings({
      config: {
        imageProviders: [
          {
            id: "manual:m1",
            kind: "manual",
            name: "M1",
            baseUrl: "https://m1.test/v1",
            clearApiKey: true,
          },
        ],
        imageModels: [{ providerConfigId: "manual:m1", model: "image-a" }],
      },
    });
    assert.equal(raw.imageProviders[0].apiKey, undefined);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("删除供应商同时删除其模型并回退偏好", async () => {
  const { plugin, raw, dataDir } = makePlugin();
  try {
    await plugin.saveSettings({
      config: {
        imageProviders: [
          { id: "host:p1", kind: "host", hostProviderId: "p1" },
          { id: "manual:m1", kind: "manual", name: "M1", baseUrl: "https://m1.test/v1" },
        ],
        imageModels: [
          { providerConfigId: "host:p1", model: "image-a" },
          { providerConfigId: "manual:m1", model: "manual-a" },
        ],
      },
      preferences: {
        imageModelId: "manual:m1:manual-a",
        lastProviderConfigId: "manual:m1",
      },
    });

    const saved = await plugin.saveSettings({
      config: {
        imageProviders: [{ id: "host:p1", kind: "host", hostProviderId: "p1" }],
        imageModels: [
          { providerConfigId: "host:p1", model: "image-a" },
          { providerConfigId: "manual:m1", model: "manual-a" },
        ],
      },
      preferences: {
        imageModelId: "manual:m1:manual-a",
        lastProviderConfigId: "manual:m1",
      },
    });

    assert.deepEqual(
      saved.config.imageModels.map((entry) => entry.id),
      ["host:p1:image-a"],
    );
    assert.equal(saved.preferences.imageModelId, "host:p1:image-a");
    assert.equal(saved.preferences.lastProviderConfigId, "host:p1");
    assert.equal(raw.imageProviders.length, 1);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("公共供应商状态区分宿主凭据与手动 Key", async () => {
  const { plugin, dataDir } = makePlugin({
    imageProviders: [
      { id: "host:p1", kind: "host", hostProviderId: "p1", name: "P1", baseUrl: "" },
      { id: "host:p2", kind: "host", hostProviderId: "p2", name: "P2", baseUrl: "" },
      {
        id: "manual:m1",
        kind: "manual",
        name: "M1",
        baseUrl: "https://m1.test/v1",
        apiKey: "sk-m1",
      },
    ],
  });
  try {
    const settings = await plugin.getSettings();
    assert.deepEqual(
      settings.settings.imageProviders.map((provider) => ({
        id: provider.id,
        hasApiKey: provider.hasApiKey,
        available: provider.available,
      })),
      [
        { id: "host:p1", hasApiKey: true, available: true },
        { id: "host:p2", hasApiKey: false, available: true },
        { id: "manual:m1", hasApiKey: true, available: true },
      ],
    );
    assert.equal(JSON.stringify(settings).includes("sk-m1"), false);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});
