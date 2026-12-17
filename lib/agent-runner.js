"use strict";

const crypto = require("node:crypto");
const {
  AGENT_SYSTEM_PROMPT,
  AGENT_IMAGE_TOOL_NAME,
  TERMINAL_TURN_STATUSES,
  imageToolDefinition,
} = require("./agent");
const { clampInt } = require("./config");

const MAX_AGENT_STEPS = 6;

function textOf(error) {
  return error?.message ? String(error.message) : String(error);
}

function abortError() {
  const error = new Error("已取消");
  error.name = "AbortError";
  return error;
}

function pickString(value, allowed, fallback) {
  const text = String(value || "").trim();
  return Array.isArray(allowed) && allowed.includes(text) ? text : fallback;
}

function normalizeReferences(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const galleryId = String(item.galleryId || "").trim();
    const uploadId = String(item.uploadId || "").trim();
    const key = galleryId ? `gallery:${galleryId}` : uploadId ? `upload:${uploadId}` : "";
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      galleryId: galleryId || null,
      uploadId: uploadId || null,
      mediaType: item.mediaType ? String(item.mediaType) : null,
    });
  }
  return out.slice(0, 8);
}

function parseToolArguments(raw) {
  if (raw && typeof raw === "object") return { ok: true, value: raw };
  const text = String(raw || "").trim();
  if (!text) return { ok: true, value: {} };
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, error: "工具参数必须是 JSON 对象" };
    }
    return { ok: true, value };
  } catch {
    return { ok: false, error: "工具参数不是合法 JSON" };
  }
}

class AgentRunner {
  constructor(options = {}) {
    this.store = options.store;
    this.llm = options.llm;
    this.startGeneration = options.startGeneration;
    this.waitForJob = options.waitForJob;
    this.waitForGeneration = options.waitForGeneration || null;
    this.getPreferences = options.getPreferences || (() => ({}));
    this.getCapabilities = options.getCapabilities || (() => ({}));
    this.publicImageUrl = options.publicImageUrl || ((id) => String(id || ""));
    this.getThreadSnapshot = options.getThreadSnapshot || null;
    this.turns = new Map();
    this.controllers = new Map();
    this.listeners = new Map();
  }

  publicTurn(turn) {
    if (!turn) return null;
    return {
      id: turn.id,
      status: turn.status,
      message: turn.message,
      error: turn.error,
      createdAt: turn.createdAt,
      finishedAt: turn.finishedAt,
      assistantMessageId: turn.assistantMessageId || "",
    };
  }

  getTurn(turnId) {
    return this.publicTurn(this.turns.get(String(turnId || "")));
  }

  activeCount() {
    return Array.from(this.turns.values()).filter(
      (turn) => turn.status === "running",
    ).length;
  }

  getActiveTurn() {
    const turns = Array.from(this.turns.values());
    for (let index = turns.length - 1; index >= 0; index -= 1) {
      if (turns[index].status === "running") {
        return this.publicTurn(turns[index]);
      }
    }
    return null;
  }

  subscribe(turnId, listener) {
    const id = String(turnId || "");
    const turn = this.turns.get(id);
    if (!turn) return null;
    let set = this.listeners.get(id);
    if (!set) {
      set = new Set();
      this.listeners.set(id, set);
    }
    set.add(listener);
    const snapshot = {
      type: "snapshot",
      turn: this.publicTurn(turn),
      messages: this.getThreadSnapshot
        ? this.getThreadSnapshot().messages
        : this.store.getThread().messages,
    };
    try {
      listener(snapshot);
    } catch {
      // 订阅方异常不应影响 Agent 回合
    }
    return () => {
      const current = this.listeners.get(id);
      if (!current) return;
      current.delete(listener);
      if (!current.size) this.listeners.delete(id);
    };
  }

  emit(turnId, event) {
    const set = this.listeners.get(String(turnId || ""));
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener(event);
      } catch {
        // 订阅方异常不应影响 Agent 回合
      }
    }
  }

  async start(args = {}) {
    const prompt = String(args.prompt || "").trim();
    if (!prompt) throw new Error("请先写下你的需求");
    if (typeof this.llm?.stream !== "function") {
      throw new Error("宿主未提供流式文本模型能力");
    }

    const prefs = this.getPreferences() || {};
    const modelId = String(args.modelId || prefs.agentModelId || "").trim();
    if (!modelId) {
      throw new Error("请先在设置中选择 Agent 模型");
    }
    if (typeof this.llm.resolveModelInfo === "function") {
      const info = await this.llm.resolveModelInfo(modelId);
      const features = Array.isArray(info?.features) ? info.features : [];
      if (!features.includes("tools")) {
        throw new Error("所选 Agent 模型不支持工具调用，请选择带 tools 能力的文本模型");
      }
    }

    const references = normalizeReferences(args.references);
    const turnId = `agent-turn-${crypto.randomUUID()}`;
    const controller = new AbortController();
    const turn = {
      id: turnId,
      status: "running",
      message: "正在思考",
      error: null,
      createdAt: Date.now(),
      finishedAt: null,
      assistantMessageId: "",
      modelId,
    };
    this.turns.set(turnId, turn);
    this.controllers.set(turnId, controller);

    const userMessage = this.store.addMessage({
      role: "user",
      content: prompt,
      references,
      turnId,
    });
    this.emit(turnId, { type: "turn", turn: this.publicTurn(turn) });
    this.emit(turnId, { type: "message", message: userMessage });

    void this.run(turnId, {
      modelId,
      signal: controller.signal,
      references,
    });

    return {
      turnId,
      turn: this.publicTurn(turn),
      message: userMessage,
    };
  }

  async run(turnId, input) {
    const turn = this.turns.get(turnId);
    if (!turn) return;
    let assistantMessage = null;

    try {
      const messages = this.buildMessages();
      const tools = [
        imageToolDefinition(this.getCapabilities()?.ratios || []),
      ];

      for (let step = 0; step < MAX_AGENT_STEPS; step += 1) {
        if (input.signal.aborted) throw abortError();
        turn.message = step === 0 ? "正在思考" : "正在继续思考";
        this.emit(turnId, { type: "turn", turn: this.publicTurn(turn) });

        const assistant = this.store.addMessage({
          role: "assistant",
          content: "",
          status: "streaming",
          blocks: [],
          toolCalls: [],
          state: null,
          turnId,
        });
        assistantMessage = assistant;
        turn.assistantMessageId = assistant.id;
        this.emit(turnId, { type: "message", message: assistant });

        const result = await this.streamStep(turnId, assistant.id, {
          modelId: input.modelId,
          messages,
          tools,
          signal: input.signal,
        });

        const completed = this.store.updateMessage(assistant.id, {
          content: result.text,
          blocks: result.blocks,
          toolCalls: result.toolCalls,
          state: result.state || null,
          status: "completed",
          error: null,
        });
        this.emit(turnId, { type: "message", message: completed });

        messages.push(this.toAssistantMessage(result));
        if (!result.toolCalls.length) {
          this.finishTurn(turnId, "completed", "回复完成");
          return;
        }

        for (const toolCall of result.toolCalls) {
          if (input.signal.aborted) throw abortError();
          this.emit(turnId, {
            type: "tool-start",
            messageId: assistant.id,
            toolCall,
          });

          let toolResult;
          if (toolCall.argumentsComplete === false) {
            toolResult = { success: false, error: "工具参数未接收完整" };
          } else if (toolCall.name !== AGENT_IMAGE_TOOL_NAME) {
            toolResult = {
              success: false,
              error: `未知工具：${toolCall.name || "(empty)"}`,
            };
          } else {
            const parsed = parseToolArguments(toolCall.arguments);
            if (!parsed.ok) {
              toolResult = { success: false, error: parsed.error };
            } else {
              turn.message = "正在生成图片";
              this.emit(turnId, {
                type: "turn",
                turn: this.publicTurn(turn),
              });
              toolResult = await this.executeTool(
                turnId,
                toolCall,
                parsed.value,
                input,
              );
            }
          }

          const toolMessage = this.store.addMessage({
            role: "tool",
            toolCallId: toolCall.toolCallId,
            name: toolCall.name,
            content: JSON.stringify(toolResult),
            isError: toolResult.success !== true,
            imageIds: Array.isArray(toolResult.imageIds)
              ? toolResult.imageIds
              : [],
            result: toolResult,
            turnId,
          });
          messages.push(this.toToolMessage(toolMessage));
          this.emit(turnId, {
            type: "tool-result",
            message: toolMessage,
            toolCallId: toolCall.toolCallId,
            result: toolResult,
          });
        }
      }

      throw new Error(`Agent 超过最大步数（${MAX_AGENT_STEPS}）`);
    } catch (error) {
      const aborted =
        input.signal.aborted ||
        error?.name === "AbortError" ||
        /cancel|abort|取消/i.test(textOf(error));
      const message = aborted ? "已取消" : textOf(error);
      if (assistantMessage) {
        const current = this.store.getMessage(assistantMessage.id);
        if (current && current.status === "streaming") {
          this.store.updateMessage(assistantMessage.id, {
            status: aborted ? "cancelled" : "failed",
            error: aborted ? null : message,
          });
        }
      }
      this.finishTurn(
        turnId,
        aborted ? "cancelled" : "failed",
        message,
        aborted ? null : message,
      );
    } finally {
      this.controllers.delete(turnId);
    }
  }

  async streamStep(turnId, messageId, input) {
    let text = "";
    const blocks = [];
    const toolCalls = [];
    const pendingToolCalls = new Map();
    let state = null;
    let finishReason = "";
    let streamError = null;

    const stream = this.llm.stream({
      modelId: input.modelId,
      system: AGENT_SYSTEM_PROMPT,
      messages: input.messages,
      tools: input.tools,
      signal: input.signal,
      purpose: "plugin:image-workbench:agent",
    });
    if (!stream || typeof stream[Symbol.asyncIterator] !== "function") {
      throw new Error("宿主 LLM 没有返回流式结果");
    }

    for await (const chunk of stream) {
      if (input.signal.aborted) throw abortError();
      if (!chunk || typeof chunk !== "object") continue;

      if (chunk.type === "text-delta") {
        const delta = String(chunk.text || "");
        text += delta;
        this.store.updateMessage(
          messageId,
          { content: text },
          { persist: false },
        );
        this.emit(turnId, { type: "text-delta", messageId, text: delta });
        continue;
      }

      if (chunk.type === "tool-call-delta") {
        const key = Number(chunk.index ?? 0);
        const prev = pendingToolCalls.get(key) || {
          toolCallId: "",
          name: "",
          argumentsDelta: "",
          thoughtSignature: "",
        };
        if (chunk.id) prev.toolCallId = String(chunk.id);
        if (chunk.name) prev.name = String(chunk.name);
        prev.argumentsDelta += String(chunk.argumentsDelta || "");
        if (chunk.thoughtSignature) {
          prev.thoughtSignature = String(chunk.thoughtSignature);
        }
        pendingToolCalls.set(key, prev);
        continue;
      }

      if (chunk.type === "block-end") {
        const block = chunk.block;
        if (
          block &&
          ["text", "reasoning", "tool-call"].includes(block.type)
        ) {
          blocks.push(block);
          if (block.type === "tool-call") toolCalls.push(block);
        }
        continue;
      }

      if (chunk.type === "finish") {
        finishReason = String(chunk.reason || "");
        if (chunk.error) {
          streamError = new Error(chunk.error.message || "模型调用失败");
        }
        if (chunk.state) state = chunk.state;
      }
    }

    if (streamError) throw streamError;
    if (input.signal.aborted) throw abortError();
    if (finishReason === "aborted") throw abortError();
    if (finishReason === "error") throw new Error("模型调用失败");
    if (!finishReason || finishReason === "incomplete") {
      throw new Error("模型返回不完整");
    }

    if (text && !blocks.some((block) => block.type === "text")) {
      blocks.push({ type: "text", text });
    }
    if (!text) {
      const textBlock = blocks.find((block) => block.type === "text");
      if (textBlock) text = String(textBlock.text || "");
    }

    if (!toolCalls.length && pendingToolCalls.size > 0) {
      for (const item of pendingToolCalls.values()) {
        if (!item.toolCallId) continue;
        toolCalls.push({
          type: "tool-call",
          toolCallId: item.toolCallId,
          name: item.name,
          arguments: item.argumentsDelta || "{}",
          argumentsComplete: false,
          ...(item.thoughtSignature
            ? { thoughtSignature: item.thoughtSignature }
            : {}),
        });
      }
    }

    if (!text && toolCalls.length === 0) {
      throw new Error("模型没有返回文本或工具调用");
    }

    return { text, blocks, toolCalls, state, finishReason };
  }

  async executeTool(turnId, toolCall, args, input) {
    const prompt = String(args.prompt || "").trim();
    if (!prompt) return { success: false, error: "prompt 不能为空" };

    const caps = this.getCapabilities() || {};
    const prefs = this.getPreferences() || {};
    const ratio = pickString(args.ratio, caps.ratios || [], prefs.ratio || "1:1");
    const count = clampInt(
      args.count,
      prefs.count || 1,
      1,
      Math.min(4, Number(caps.maxCount) || 4),
    );

    try {
      const started = await this.startGeneration({
        mode: input.references.length ? "image" : "text",
        prompt,
        ratio,
        count,
        imageModelId: prefs.imageModelId,
        references: input.references,
        skipRound: true,
      });
      const onProgress = (job) => {
        if (input.signal.aborted) return;
        const turn = this.turns.get(turnId);
        if (turn && turn.status === "running") {
          turn.message = job?.message || "正在生成图片";
          this.emit(turnId, {
            type: "turn",
            turn: this.publicTurn(turn),
          });
        }
        this.emit(turnId, {
          type: "generation-progress",
          toolCallId: toolCall.toolCallId,
          job,
        });
      };
      const snapshot = this.waitForGeneration
        ? await this.waitForGeneration(started, input.signal, onProgress)
        : await this.waitForJob(started.jobId, input.signal, onProgress);
      const images = Array.isArray(snapshot?.result?.images)
        ? snapshot.result.images
        : [];
      return {
        success: true,
        prompt,
        ratio,
        count,
        roundId: started.roundId || null,
        jobId: started.jobId,
        images: images.map((item) => ({
          id: item.id,
          url: this.publicImageUrl(item.id),
        })),
        imageIds: images.map((item) => item.id),
      };
    } catch (error) {
      if (input.signal.aborted) throw abortError();
      return { success: false, error: textOf(error) };
    }
  }

  buildMessages() {
    const messages = [];
    for (const message of this.store.getThread().messages) {
      if (message.role === "user") {
        if (message.content) {
          messages.push({ role: "user", content: message.content });
        }
        continue;
      }
      if (message.role === "assistant") {
        if (
          !message.content &&
          !(message.blocks || []).length &&
          !(message.toolCalls || []).length
        ) {
          continue;
        }
        messages.push(this.toAssistantMessage(message));
        continue;
      }
      if (message.role === "tool" && message.toolCallId) {
        messages.push(this.toToolMessage(message));
      }
    }
    return this.ensureToolResults(messages);
  }

  toAssistantMessage(message) {
    return {
      role: "assistant",
      ...(message.content ? { content: message.content } : {}),
      ...(Array.isArray(message.blocks) && message.blocks.length > 0
        ? { blocks: message.blocks }
        : {}),
      ...(Array.isArray(message.toolCalls) && message.toolCalls.length > 0
        ? { toolCalls: message.toolCalls }
        : {}),
      ...(message.state ? { state: message.state } : {}),
    };
  }

  toToolMessage(message) {
    return {
      role: "tool",
      toolCallId: message.toolCallId,
      name: message.name,
      content: message.content,
      ...(message.isError ? { isError: true } : {}),
    };
  }

  ensureToolResults(messages) {
    const out = [];
    for (const message of messages) {
      out.push(message);
      if (message.role !== "assistant" || !message.toolCalls?.length) continue;
      for (const call of message.toolCalls) {
        const hasResult = messages.some(
          (item) =>
            item.role === "tool" && item.toolCallId === call.toolCallId,
        );
        if (hasResult) continue;
        out.push({
          role: "tool",
          toolCallId: call.toolCallId,
          name: call.name,
          content: JSON.stringify({
            success: false,
            error: "工具未执行",
          }),
          isError: true,
        });
      }
    }
    return out;
  }

  finishTurn(turnId, status, message, error = null) {
    const turn = this.turns.get(turnId);
    if (!turn || turn.status !== "running") return this.publicTurn(turn);
    turn.status = status;
    turn.message = message;
    turn.error = error;
    turn.finishedAt = Date.now();
    this.emit(turnId, {
      type: status === "completed" ? "done" : "error",
      turn: this.publicTurn(turn),
    });
    return this.publicTurn(turn);
  }

  cancel(turnId) {
    const turn = this.turns.get(String(turnId || ""));
    if (!turn) throw new Error("Agent 回合不存在");
    if (TERMINAL_TURN_STATUSES.has(turn.status)) {
      return this.publicTurn(turn);
    }
    turn.status = "cancelled";
    turn.message = "已取消";
    turn.error = null;
    turn.finishedAt = Date.now();
    const controller = this.controllers.get(turn.id);
    try {
      controller?.abort();
    } catch {
      // ignore
    }
    this.emit(turn.id, {
      type: "done",
      turn: this.publicTurn(turn),
    });
    return this.publicTurn(turn);
  }

  async shutdown() {
    for (const turn of this.turns.values()) {
      if (turn.status !== "running") continue;
      turn.status = "cancelled";
      turn.message = "插件已停止";
      turn.error = null;
      turn.finishedAt = Date.now();
      try {
        this.controllers.get(turn.id)?.abort();
      } catch {
        // ignore
      }
    }
    this.controllers.clear();
    this.listeners.clear();
  }
}

module.exports = {
  AgentRunner,
  MAX_AGENT_STEPS,
  normalizeReferences,
};
