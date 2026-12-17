"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { AgentStore, AGENT_SYSTEM_PROMPT } = require("../lib/agent.js");
const { AgentRunner } = require("../lib/agent-runner.js");

const CAPABILITIES = {
  maxCount: 4,
  ratios: ["1:1"],
  sizes: { "1:1": [1024, 1024] },
  params: {
    quality: ["auto"],
    background: ["auto"],
    outputFormat: ["png"],
    moderation: ["auto"],
  },
};

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "iw-agent-"));
}

async function waitForTurn(runner, turnId, timeoutMs = 2000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const turn = runner.getTurn(turnId);
    if (turn && turn.status !== "running") return turn;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Agent turn did not finish in time");
}

function makeRunner(options = {}) {
  const calls = [];
  const generationArgs = [];
  let step = 0;
  const llm = {
    resolveModelInfo: async () => ({
      id: "p1:agent",
      modelName: "agent-model",
      features: ["tools"],
    }),
    stream: (request) => {
      calls.push(request);
      step += 1;
      if (step === 1) {
        return (async function* () {
          yield {
            type: "block-end",
            index: 0,
            block: {
              type: "tool-call",
              toolCallId: "call_1",
              name: "generate_image",
              arguments: '{"prompt":"一只猫","count":1}',
              argumentsComplete: true,
            },
          };
          yield { type: "finish", reason: "tool_calls" };
        })();
      }
      return (async function* () {
        yield { type: "text-delta", index: 0, text: "已经为你生成。" };
        yield {
          type: "block-end",
          index: 0,
          block: { type: "text", text: "已经为你生成。" },
        };
        yield { type: "finish", reason: "stop" };
      })();
    },
  };

  const runner = new AgentRunner({
    store: options.store,
    llm,
    startGeneration: async (args) => {
      generationArgs.push(args);
      return { jobId: "job-1", roundId: null };
    },
    waitForJob: async (_jobId, _signal, onProgress) => {
      onProgress?.({
        id: "job-1",
        status: "running",
        message: "正在生成图片 1/1",
      });
      return {
        status: "completed",
        result: { images: [{ id: "image-1" }] },
      };
    },
    getPreferences: () => ({
      agentModelId: "p1:agent",
      ratio: "1:1",
      count: 1,
      imageModelId: "host:p1:image-a",
    }),
    getCapabilities: () => CAPABILITIES,
    publicImageUrl: (id) => `/media/${id}`,
  });
  return { runner, calls, generationArgs };
}

test("AgentStore 持久化并把流式消息标记为 interrupted", async () => {
  const dir = tempDir();
  try {
    const store = new AgentStore(dir);
    await store.init();
    const message = store.addMessage({
      role: "assistant",
      content: "partial",
      status: "streaming",
      blocks: [{ type: "text", text: "partial" }],
    });
    await store.persist();

    const reloaded = new AgentStore(dir);
    await reloaded.init();
    const loaded = reloaded.getMessage(message.id);
    assert.equal(loaded.status, "interrupted");
    assert.match(loaded.error, /宿主重启/);
    assert.equal(reloaded.getThread().messages.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("AgentRunner 只带生图工具并完成工具调用回灌", async () => {
  const dir = tempDir();
  try {
    const store = new AgentStore(dir);
    await store.init();
    const { runner, calls, generationArgs } = makeRunner({ store });

    const started = await runner.start({ prompt: "画一只猫" });
    const turn = await waitForTurn(runner, started.turnId);

    assert.equal(turn.status, "completed");
    assert.equal(calls.length, 2);
    assert.equal(calls[0].system, AGENT_SYSTEM_PROMPT);
    assert.equal(calls[0].tools.length, 1);
    assert.equal(calls[0].tools[0].name, "generate_image");
    assert.equal(calls[0].messages[0].role, "user");
    assert.equal(generationArgs.length, 1);
    assert.equal(generationArgs[0].skipRound, true);
    assert.equal(generationArgs[0].prompt, "一只猫");
    assert.equal(generationArgs[0].mode, "text");

    assert.equal(calls[1].messages[0].role, "user");
    assert.equal(calls[1].messages[1].role, "assistant");
    assert.equal(calls[1].messages[1].toolCalls[0].toolCallId, "call_1");
    assert.equal(calls[1].messages[2].role, "tool");
    assert.equal(calls[1].messages[2].toolCallId, "call_1");

    const messages = store.getThread().messages;
    assert.deepEqual(
      messages.map((message) => message.role),
      ["user", "assistant", "tool", "assistant"],
    );
    assert.equal(messages[1].toolCalls[0].name, "generate_image");
    assert.deepEqual(messages[2].imageIds, ["image-1"]);
    assert.equal(messages[3].content, "已经为你生成。");
    assert.equal(messages[3].status, "completed");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("AgentRunner 把生图失败作为工具结果返回给模型", async () => {
  const dir = tempDir();
  try {
    const store = new AgentStore(dir);
    await store.init();
    let step = 0;
    const llm = {
      resolveModelInfo: async () => ({ features: ["tools"] }),
      stream: () => {
        step += 1;
        if (step === 1) {
          return (async function* () {
            yield {
              type: "block-end",
              index: 0,
              block: {
                type: "tool-call",
                toolCallId: "call_1",
                name: "generate_image",
                arguments: '{"prompt":"猫"}',
                argumentsComplete: true,
              },
            };
            yield { type: "finish", reason: "tool_calls" };
          })();
        }
        return (async function* () {
          yield { type: "text-delta", index: 0, text: "生成失败了。" };
          yield { type: "finish", reason: "stop" };
        })();
      },
    };
    const runner = new AgentRunner({
      store,
      llm,
      startGeneration: async () => {
        throw new Error("上游不可用");
      },
      waitForJob: async () => {
        throw new Error("不应等待任务");
      },
      getPreferences: () => ({ agentModelId: "p1:agent" }),
      getCapabilities: () => CAPABILITIES,
      publicImageUrl: (id) => id,
    });

    const started = await runner.start({ prompt: "画一只猫" });
    const turn = await waitForTurn(runner, started.turnId);
    assert.equal(turn.status, "completed");

    const messages = store.getThread().messages;
    const toolMessage = messages.find((message) => message.role === "tool");
    assert.equal(toolMessage.isError, true);
    assert.match(toolMessage.content, /上游不可用/);
    assert.equal(messages[messages.length - 1].content, "生成失败了。");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});

test("AgentRunner 取消运行中的回合", async () => {
  const dir = tempDir();
  try {
    const store = new AgentStore(dir);
    await store.init();
    const llm = {
      resolveModelInfo: async () => ({ features: ["tools"] }),
      stream: (request) =>
        (async function* () {
          await new Promise((resolve) => setTimeout(resolve, 30));
          if (request.signal.aborted) {
            const error = new Error("aborted");
            error.name = "AbortError";
            throw error;
          }
          yield { type: "text-delta", index: 0, text: "late" };
          yield { type: "finish", reason: "stop" };
        })(),
    };
    const runner = new AgentRunner({
      store,
      llm,
      startGeneration: async () => ({ jobId: "job-1" }),
      waitForJob: async () => ({ status: "completed", result: { images: [] } }),
      getPreferences: () => ({ agentModelId: "p1:agent" }),
      getCapabilities: () => CAPABILITIES,
      publicImageUrl: (id) => id,
    });

    const started = await runner.start({ prompt: "画一只猫" });
    runner.cancel(started.turnId);
    const turn = await waitForTurn(runner, started.turnId);
    assert.equal(turn.status, "cancelled");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
});
