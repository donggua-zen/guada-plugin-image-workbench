"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { writeJsonAtomic } = require("./store");

const AGENT_SYSTEM_PROMPT =
  "You are an image creation assistant inside an image workbench. " +
  "You have exactly one tool: generate_image. Call it whenever the user asks you to create or modify an image. " +
  "Use the user's language in your reply. Do not claim an image was generated unless the tool succeeded. " +
  "Keep replies concise and focused on the image request.";

const MAX_AGENT_MESSAGES = 200;
const TERMINAL_TURN_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

function cloneJson(value) {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

function normalizeToolCall(raw) {
  if (!raw || typeof raw !== "object") return null;
  const toolCallId = String(raw.toolCallId || "").trim();
  if (!toolCallId) return null;
  return {
    toolCallId,
    name: String(raw.name || ""),
    arguments:
      typeof raw.arguments === "string"
        ? raw.arguments
        : JSON.stringify(raw.arguments ?? {}),
    ...(typeof raw.argumentsComplete === "boolean"
      ? { argumentsComplete: raw.argumentsComplete }
      : {}),
    ...(raw.thoughtSignature
      ? { thoughtSignature: String(raw.thoughtSignature) }
      : {}),
  };
}

function normalizeMessage(raw = {}) {
  const role = ["user", "assistant", "tool"].includes(raw.role)
    ? raw.role
    : "user";
  const status = [
    "streaming",
    "completed",
    "failed",
    "cancelled",
    "interrupted",
  ].includes(raw.status)
    ? raw.status
    : "completed";
  const message = {
    id: String(raw.id || `agent-msg-${crypto.randomUUID()}`),
    role,
    content: String(raw.content || ""),
    status,
    createdAt: Number(raw.createdAt) || Date.now(),
    ...(raw.turnId ? { turnId: String(raw.turnId) } : {}),
  };

  if (role === "user") {
    message.references = Array.isArray(raw.references)
      ? raw.references
          .map((item) => {
            if (!item || typeof item !== "object") return null;
            const galleryId = item.galleryId ? String(item.galleryId) : null;
            const uploadId = item.uploadId ? String(item.uploadId) : null;
            if (!galleryId && !uploadId) return null;
            return {
              galleryId,
              uploadId,
              mediaType: item.mediaType ? String(item.mediaType) : null,
            };
          })
          .filter(Boolean)
      : [];
  }

  if (role === "assistant") {
    message.blocks = Array.isArray(raw.blocks)
      ? raw.blocks.map((block) => cloneJson(block)).filter(Boolean)
      : [];
    message.toolCalls = Array.isArray(raw.toolCalls)
      ? raw.toolCalls.map(normalizeToolCall).filter(Boolean)
      : [];
    message.state =
      raw.state && typeof raw.state === "object" ? cloneJson(raw.state) : null;
  }

  if (role === "tool") {
    message.toolCallId = String(raw.toolCallId || "");
    message.name = String(raw.name || "");
    message.isError = raw.isError === true;
    message.imageIds = Array.isArray(raw.imageIds)
      ? raw.imageIds.map(String).filter(Boolean)
      : [];
    message.result =
      raw.result && typeof raw.result === "object" ? cloneJson(raw.result) : null;
  }

  return message;
}

function cloneMessage(message) {
  return cloneJson(message);
}

/**
 * Agent 线程存储。
 *
 * 只保存 Agent 对话本身；生成图片仍由 ImageStore 保存，消息里只记录 imageIds。
 */
class AgentStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, "agent.json");
    this.thread = {
      id: "agent-thread",
      messages: [],
      updatedAt: Date.now(),
    };
    this.writeChain = Promise.resolve();
  }

  async init() {
    await fs.promises.mkdir(this.dataDir, { recursive: true });
    await this.load();
  }

  async load() {
    let stored = null;
    try {
      stored = JSON.parse(await fs.promises.readFile(this.filePath, "utf8"));
    } catch {
      stored = null;
    }
    const messages = Array.isArray(stored?.messages) ? stored.messages : [];
    let changed = false;
    const normalized = messages
      .map((item) => normalizeMessage(item))
      .filter((item) => item && item.role)
      .map((item) => {
        if (item.status !== "streaming") return item;
        changed = true;
        return {
          ...item,
          status: "interrupted",
          error: "宿主重启，Agent 回合已中断",
        };
      });
    if (normalized.length > MAX_AGENT_MESSAGES) {
      normalized.splice(0, normalized.length - MAX_AGENT_MESSAGES);
      changed = true;
    }
    this.thread = {
      id: "agent-thread",
      messages: normalized,
      updatedAt: Number(stored?.updatedAt) || Date.now(),
    };
    if (changed) await this.persist();
  }

  getThread() {
    return {
      id: this.thread.id,
      messages: this.thread.messages.map(cloneMessage),
      updatedAt: this.thread.updatedAt,
    };
  }

  addMessage(input = {}) {
    const message = normalizeMessage({
      ...input,
      id: input.id || `agent-msg-${crypto.randomUUID()}`,
      createdAt: input.createdAt || Date.now(),
    });
    this.thread.messages.push(message);
    if (this.thread.messages.length > MAX_AGENT_MESSAGES) {
      this.thread.messages.splice(
        0,
        this.thread.messages.length - MAX_AGENT_MESSAGES,
      );
    }
    this.touch();
    void this.persist();
    return cloneMessage(message);
  }

  updateMessage(id, patch = {}, options = {}) {
    const index = this.thread.messages.findIndex(
      (item) => item.id === String(id || ""),
    );
    if (index < 0) return null;
    const next = normalizeMessage({
      ...this.thread.messages[index],
      ...patch,
      id: this.thread.messages[index].id,
      createdAt: this.thread.messages[index].createdAt,
    });
    this.thread.messages[index] = next;
    this.touch();
    if (options.persist !== false) void this.persist();
    return cloneMessage(next);
  }

  getMessage(id) {
    const message = this.thread.messages.find(
      (item) => item.id === String(id || ""),
    );
    return message ? cloneMessage(message) : null;
  }

  clear() {
    this.thread.messages = [];
    this.touch();
    return this.persist();
  }

  touch() {
    this.thread.updatedAt = Date.now();
  }

  persist() {
    const snapshot = {
      id: this.thread.id,
      messages: this.thread.messages.map(cloneMessage),
      updatedAt: this.thread.updatedAt,
    };
    this.writeChain = this.writeChain
      .then(() => writeJsonAtomic(this.filePath, snapshot))
      .catch(() => {
        // 磁盘写入失败不应中断 Agent 回合
      });
    return this.writeChain;
  }
}

function imageToolDefinition(ratios = []) {
  const allowed = Array.isArray(ratios) && ratios.length
    ? ratios
    : ["1:1", "4:3", "16:9"];
  return {
    name: "generate_image",
    description:
      "Generate one or more images from a text prompt. Use this for every image creation request.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description:
            "The image prompt. Preserve the user's intent and important details.",
        },
        ratio: {
          type: "string",
          enum: allowed,
          description: "Optional aspect ratio.",
        },
        count: {
          type: "number",
          description: "Optional number of images, from 1 to 4.",
        },
      },
      required: ["prompt"],
    },
  };
}

module.exports = {
  AgentStore,
  AGENT_SYSTEM_PROMPT,
  AGENT_IMAGE_TOOL_NAME: "generate_image",
  MAX_AGENT_MESSAGES,
  TERMINAL_TURN_STATUSES,
  imageToolDefinition,
};
