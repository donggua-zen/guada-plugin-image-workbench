"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ImageWorkbenchPlugin = require("../index.js");

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=",
  "base64",
);

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "iw-agent-plugin-"));
}

async function waitForTurn(plugin, turnId, timeoutMs = 3000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const turn = plugin.agentRunner.getTurn(turnId);
    if (turn && turn.status !== "running") return turn;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Agent turn did not finish in time");
}

test("start_agent_turn 走 AgentRunner、跳过轮次并把图片写入图库", async () => {
  const dataDir = tempDir();
  const raw = {
    imageProviders: [
      { id: "host:p1", kind: "host", hostProviderId: "p1", name: "P1" },
    ],
    imageModels: [
      { providerConfigId: "host:p1", model: "image-a" },
    ],
  };
  let step = 0;
  const llmCalls = [];
  const plugin = new ImageWorkbenchPlugin({
    provider: {
      capabilities: () => ({
        modes: ["text"],
        maxCount: 4,
        ratios: ["1:1"],
        sizes: { "1:1": [1024, 1024] },
        params: {
          quality: ["auto"],
          background: ["auto"],
          outputFormat: ["png"],
          moderation: ["auto"],
          seed: false,
          negativePrompt: false,
        },
      }),
      generate: async () => ({
        images: [{ buffer: TINY_PNG }],
        revisedPrompt: "revised",
        transport: "test",
      }),
      listModels: async () => ({ models: [] }),
      testConnection: async () => ({ ok: true }),
    },
  });
  plugin.ctx = {
    plugin: { dir: "", dataDir },
    storage: {
      dataDir,
      getData: async () => ({ ...raw }),
      getValue: async () => null,
      setValue: async () => {},
      deleteValue: async () => {},
    },
    providerHttp: {
      listProviders: () => [],
      describe: (id) => ({
        id,
        name: id,
        type: "openai",
        protocol: "openai",
        apiUrl: "https://p1.test",
        baseUrl: "https://p1.test/v1",
        hasCredentials: true,
      }),
      request: async () => ({ statusCode: 200, headers: {}, body: Buffer.from("{}") }),
    },
    llm: {
      resolveModelInfo: async () => ({
        id: "p1:agent",
        modelName: "agent-model",
        providerId: "p1",
        features: ["text", "tools"],
      }),
      stream: (request) => {
        llmCalls.push(request);
        step += 1;
        if (step === 1) {
          return (async function* () {
            yield {
              type: "block-end",
              index: 0,
              block: {
                type: "tool-call",
                toolCallId: "call-1",
                name: "generate_image",
                arguments: '{"prompt":"Agent 猫"}',
                argumentsComplete: true,
              },
            };
            yield { type: "finish", reason: "tool_calls" };
          })();
        }
        return (async function* () {
          yield { type: "text-delta", index: 0, text: "完成。" };
          yield { type: "finish", reason: "stop" };
        })();
      },
    },
  };

  try {
    await plugin.ensureReady();
    plugin.preferences.agentModelId = "p1:agent";

    const started = await plugin.startAgentTurn({ prompt: "画一只猫" });
    assert.ok(started.turnId);
    assert.equal(started.turn.status, "running");
    const turn = await waitForTurn(plugin, started.turnId);
    assert.equal(turn.status, "completed");

    assert.equal(llmCalls.length, 2);
    assert.equal(llmCalls[0].tools.length, 1);
    assert.equal(llmCalls[0].tools[0].name, "generate_image");
    assert.equal(llmCalls[0].messages[0].content, "画一只猫");

    const thread = plugin.publicAgentThread();
    assert.deepEqual(
      thread.messages.map((message) => message.role),
      ["user", "assistant", "tool", "assistant"],
    );
    const toolMessage = thread.messages.find((message) => message.role === "tool");
    assert.equal(toolMessage.images.length, 1);
    assert.ok(toolMessage.images[0].id);
    assert.equal(plugin.rounds.list({ limit: 20 }).total, 0);
    assert.equal(plugin.store.stats().count, 1);
    assert.equal(plugin.jobs.listActive().length, 0);
  } finally {
    await plugin.onStop();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});
