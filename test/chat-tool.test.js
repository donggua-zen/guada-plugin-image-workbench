"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ImageWorkbenchPlugin = require("../index.js");

function makePlugin(rawData) {
  const plugin = new ImageWorkbenchPlugin();
  const registrations = [];
  let disposed = 0;
  plugin.ctx = {
    storage: {
      dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "iw-chat-tool-")),
      getData: async () => rawData,
      getValue: async () => null,
      setValue: async () => {},
      deleteValue: async () => {},
    },
    tools: {
      register(definition) {
        registrations.push(definition);
        return () => {
          disposed += 1;
        };
      },
    },
  };
  return { plugin, registrations, disposed: () => disposed };
}

test("会话生图关闭时不注册工具", async () => {
  const { plugin, registrations } = makePlugin({
    chatToolEnabled: false,
    imageModels: [{ providerConfigId: "host:p1", model: "image-a" }],
  });
  await plugin.syncChatToolRegistration();
  assert.equal(registrations.length, 0);
});

test("会话生图开启时注册工具，关闭后注销", async () => {
  let data = {
    chatToolEnabled: true,
    imageModels: [{ providerConfigId: "host:p1", model: "image-a" }],
  };
  const plugin = new ImageWorkbenchPlugin();
  const registrations = [];
  let disposed = 0;
  plugin.ctx = {
    storage: {
      dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "iw-chat-tool-")),
      getData: async () => data,
    },
    tools: {
      register(definition) {
        registrations.push(definition);
        return () => {
          disposed += 1;
        };
      },
    },
  };
  await plugin.syncChatToolRegistration();
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].name, "image_workbench_generate");
  assert.match(registrations[0].description, /If the user does not specify, use the default prompt\./);
  assert.ok(registrations[0].parameters.prompt);

  data = { ...data, chatToolEnabled: false };
  await plugin.syncChatToolRegistration();
  assert.equal(disposed, 1);
});
