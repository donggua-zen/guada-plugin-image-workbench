<template>
  <div class="agent-thread" aria-label="Agent 对话">
    <article
      v-for="message in thread.messages"
      :key="message.id"
      class="agent-message"
      :class="`agent-${message.role}`"
    >
      <template v-if="message.role === 'user'">
        <div class="agent-user-bubble">{{ message.content }}</div>
        <div v-if="message.references?.length" class="agent-user-refs">
          <button
            v-for="(reference, index) in message.references"
            :key="`${reference.galleryId || reference.uploadId || 'ref'}-${index}`"
            type="button"
            class="agent-user-ref"
            :aria-label="`查看参考图 ${index + 1}`"
            @click="$emit('open-reference', referenceUrl(reference))"
          >
            <img :src="referenceUrl(reference)" :alt="`参考图 ${index + 1}`" />
          </button>
        </div>
      </template>

      <template v-else-if="message.role === 'assistant'">
        <div v-if="message.content" class="agent-assistant-bubble">
          <span class="agent-text">{{ message.content }}</span>
          <span v-if="message.status === 'streaming'" class="agent-cursor"></span>
        </div>
        <div v-else-if="message.status === 'streaming'" class="agent-thinking">
          <span class="agent-dot"></span>
          <span>正在思考</span>
        </div>

        <div v-if="message.toolCalls?.length" class="agent-tool-list">
          <div
            v-for="call in message.toolCalls"
            :key="call.toolCallId"
            class="agent-tool-call"
          >
            <span class="agent-tool-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="4"></rect>
                <circle cx="8.5" cy="8.5" r="1.5"></circle>
                <path d="m21 15-5-5L5 21"></path>
              </svg>
            </span>
            <span class="agent-tool-copy">
              <strong>{{ call.name || 'generate_image' }}</strong>
              <small>{{ toolSummary(call) }}</small>
            </span>
            <span
              class="agent-tool-state"
              :class="{ error: toolResult(call)?.isError === true }"
            >
              {{ toolState(call) }}
            </span>
          </div>
        </div>

        <div
          v-if="message.status === 'failed' || message.status === 'cancelled' || message.status === 'interrupted'"
          class="agent-message-error"
        >
          {{ message.error || statusText(message.status) }}
        </div>
      </template>

      <template v-else-if="message.role === 'tool'">
        <div class="agent-tool-result">
          <div class="agent-tool-result-head">
            <span>{{ message.name || 'generate_image' }}</span>
            <span :class="{ error: message.isError }">{{ message.isError ? '失败' : '完成' }}</span>
          </div>
          <div
            v-if="messageImages(message).length"
            class="round-images"
            :data-count="messageImages(message).length"
          >
            <div
              v-for="(id, index) in messageImages(message)"
              :key="id"
              class="tile"
            >
              <img
                :src="resolveUrl(id)"
                :alt="`生成图片 ${index + 1}`"
                @click="$emit('open-image', messageImages(message), index)"
              />
            </div>
          </div>
          <div v-if="message.isError" class="agent-message-error">
            {{ resultError(message) }}
          </div>
        </div>
      </template>
    </article>

    <div v-if="activeTurn && activeTurn.status === 'running'" class="agent-running">
      <span class="agent-dot"></span>
      <span class="agent-running-text">{{ activeTurn.message || '正在思考' }}</span>
      <button type="button" class="agent-cancel" @click="$emit('cancel')">停止</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { AgentMessage, AgentThread, AgentToolCall } from "../types";

const props = defineProps<{
  thread: AgentThread;
  activeTurn: AgentThread["activeTurn"];
  resolveUrl: (id: string) => string;
  referenceUrl: (reference: NonNullable<AgentMessage["references"]>[number]) => string;
}>();

defineEmits<{
  "open-image": [ids: string[], index: number];
  "open-reference": [url: string];
  cancel: [];
}>();

function toolResult(call: AgentToolCall): AgentMessage | null {
  return (
    props.thread.messages.find(
      (message) =>
        message.role === "tool" && message.toolCallId === call.toolCallId,
    ) || null
  );
}

function toolState(call: AgentToolCall): string {
  const result = toolResult(call);
  if (result) return result.isError ? "失败" : "完成";
  if (props.activeTurn?.status === "running") return "执行中";
  return "待执行";
}

function toolSummary(call: AgentToolCall): string {
  try {
    const args = JSON.parse(String(call.arguments || "{}"));
    const prompt = String(args.prompt || "").trim();
    const ratio = String(args.ratio || "").trim();
    const count = Number(args.count) || 0;
    const detail = [ratio, count ? `${count} 张` : ""].filter(Boolean).join(" · ");
    if (prompt && detail) return `${prompt} · ${detail}`;
    return prompt || detail || "生图";
  } catch {
    return "生图";
  }
}

function messageImages(message: AgentMessage): string[] {
  if (message.images?.length) return message.images.map((item) => item.id);
  return Array.isArray(message.imageIds) ? message.imageIds : [];
}

function resultError(message: AgentMessage): string {
  const error = message.result?.error;
  if (typeof error === "string" && error) return error;
  if (message.content) {
    try {
      const parsed = JSON.parse(message.content);
      if (parsed && typeof parsed.error === "string") return parsed.error;
    } catch {
      // 不是 JSON 时直接显示原文
    }
  }
  return message.error || "工具执行失败";
}

function statusText(status: AgentMessage["status"]): string {
  if (status === "cancelled") return "已取消";
  if (status === "interrupted") return "已中断";
  return "回复失败";
}
</script>

<style scoped>
.agent-thread {
  display: flex;
  flex-direction: column;
  gap: 26px;
  min-width: 0;
}

.agent-message {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.agent-user {
  align-items: flex-end;
}

.agent-user-bubble {
  max-width: min(78%, 680px);
  padding: 10px 14px;
  border-radius: 16px 16px 4px 16px;
  background: var(--c-pill);
  color: var(--c-text);
  font-size: 13.5px;
  line-height: 24px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.agent-user-refs {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
  max-width: min(78%, 680px);
}

.agent-user-ref {
  width: 42px;
  height: 42px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 8px;
  overflow: hidden;
  background: var(--c-pill);
  cursor: zoom-in;
}

.agent-user-ref img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.agent-assistant {
  align-items: flex-start;
}

.agent-assistant-bubble {
  max-width: min(86%, 760px);
  padding: 11px 14px;
  border: 1px solid var(--c-border);
  border-radius: 16px 16px 16px 4px;
  background: var(--c-surface);
  color: var(--c-text);
  font-size: 13.5px;
  line-height: 24px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.agent-thinking {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 7px 12px;
  border-radius: 999px;
  background: var(--c-pill);
  color: var(--c-text-3);
  font-size: 12px;
  line-height: 18px;
}

.agent-cursor {
  display: inline-block;
  width: 2px;
  height: 14px;
  margin-left: 2px;
  vertical-align: -2px;
  background: var(--c-text-2);
  animation: agent-blink 1s steps(2, start) infinite;
}

@keyframes agent-blink {
  50% { opacity: 0; }
}

.agent-tool-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: min(86%, 760px);
}

.agent-tool-call {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--c-border);
  border-radius: 10px;
  background: var(--c-surface);
}

.agent-tool-icon {
  width: 26px;
  height: 26px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 7px;
  background: var(--c-pill);
  color: var(--c-text-2);
}

.agent-tool-icon svg {
  width: 15px;
  height: 15px;
}

.agent-tool-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.agent-tool-copy strong {
  font-size: 12.5px;
  line-height: 18px;
  font-weight: 500;
  color: var(--c-text);
}

.agent-tool-copy small {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  line-height: 16px;
  color: var(--c-text-3);
}

.agent-tool-state {
  margin-left: auto;
  flex: none;
  font-size: 11px;
  line-height: 16px;
  color: var(--c-text-3);
}

.agent-tool-state.error {
  color: var(--gd-color-danger, #c44455);
}

.agent-tool-result {
  width: min(86%, 760px);
  padding: 10px;
  border: 1px solid var(--c-border);
  border-radius: 12px;
  background: var(--c-surface);
}

.agent-tool-result-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
  font-size: 11px;
  line-height: 16px;
  color: var(--c-text-3);
}

.agent-tool-result-head .error {
  color: var(--gd-color-danger, #c44455);
}

.agent-tool-result .round-images {
  margin-top: 0;
}

.agent-message-error {
  max-width: min(86%, 760px);
  color: var(--gd-color-danger, #c44455);
  font-size: 12px;
  line-height: 20px;
  overflow-wrap: anywhere;
}

.agent-running {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  align-self: flex-start;
  padding: 6px 10px;
  border-radius: 999px;
  background: var(--c-pill);
  color: var(--c-text-3);
  font-size: 12px;
  line-height: 18px;
}

.agent-running-text {
  max-width: 360px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agent-cancel {
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
  color: var(--c-text-2);
  font-family: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}

.agent-cancel:hover {
  color: var(--c-text);
}

.agent-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--c-accent);
  animation: agent-pulse 1.4s ease-in-out infinite;
}

@keyframes agent-pulse {
  0%, 100% { opacity: 0.4; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1); }
}

@media (max-width: 640px) {
  .agent-user-bubble,
  .agent-user-refs,
  .agent-assistant-bubble,
  .agent-tool-list,
  .agent-tool-result,
  .agent-message-error {
    max-width: 100%;
    width: 100%;
  }
}
</style>
