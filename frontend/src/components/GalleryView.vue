<template>
  <section class="gallery-view">
    <header>
      <div>
        <h2>我的图库 <span v-if="total" class="gallery-heading-count">· {{ total }}</span></h2>
        <p>每一次想象，都留在这里。</p>
      </div>
      <div class="gallery-tools">
        <label class="gallery-search">
          <Search20Regular />
          <div class="ui-field-mount">
            <GdInput
              :model-value="query"
              placeholder="搜索作品…"
              clearable
              size="small"
              aria-label="搜索作品"
              @update:model-value="emit('update:query', $event)"
            />
          </div>
        </label>
      </div>
    </header>

    <div v-if="loading && !items.length" class="gallery-empty">正在读取图库…</div>

    <div v-else-if="!items.length" class="gallery-empty">这里还没有作品，去记录一个新灵感吧。</div>

    <div v-else class="gallery-grid">
      <div
        v-for="item in items"
        :key="item.id"
        class="gallery-card"
        role="button"
        tabindex="0"
        :aria-label="`打开作品：${item.prompt || '未命名'}`"
        @click="emit('open', item)"
        @keydown.enter="emit('open', item)"
      >
        <img :src="resolveUrl(item.id)" :alt="item.prompt || '生成图片'" loading="lazy" />
        <div class="gallery-card-content">
          <strong>{{ shortPrompt(item.prompt) }}</strong>
          <p>{{ item.model }} · {{ formatTime(item.createdAt) }}</p>
        </div>
        <div class="iw-gallery-actions" @click.stop>
          <GdButton text circle size="small" class="workbench-icon" title="作为参考图" @click="emit('use-reference', item)">
            <span class="workbench-button-content"><Image20Regular /></span>
          </GdButton>
          <GdButton text circle size="small" class="workbench-icon" title="下载" @click="emit('download', item)">
            <span class="workbench-button-content"><ArrowDownload20Regular /></span>
          </GdButton>
          <GdButton text circle size="small" class="workbench-icon" title="删除" @click="emit('remove', item)">
            <span class="workbench-button-content"><Delete20Regular /></span>
          </GdButton>
        </div>
      </div>
    </div>

    <div v-if="items.length" class="gallery-note iw-gallery-footer">
      <span>共 {{ total }} 张作品 · 图片保存在当前设备</span>
      <GdButton v-if="nextOffset !== null" size="small" :loading="loading" @click="emit('load-more')">
        加载更多
      </GdButton>
    </div>
  </section>
</template>

<script setup lang="ts">
import {
  ArrowDownload20Regular,
  Delete20Regular,
  Image20Regular,
  Search20Regular,
} from "@vicons/fluent";
import type { GalleryItem } from "../types";

const props = defineProps<{
  items: GalleryItem[];
  total: number;
  loading: boolean;
  query: string;
  nextOffset: number | null;
  resolveUrl: (id: string) => string;
}>();

const emit = defineEmits<{
  "update:query": [value: string];
  open: [item: GalleryItem];
  remove: [item: GalleryItem];
  download: [item: GalleryItem];
  "use-reference": [item: GalleryItem];
  "load-more": [];
}>();

function shortPrompt(prompt: string): string {
  const text = String(prompt || "").replace(/\s+/g, " ").trim();
  if (!text) return "未命名作品";
  return text.length > 26 ? `${text.slice(0, 26)}…` : text;
}

function formatTime(ts: number): string {
  if (!ts) return "";
  const date = new Date(ts);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}
</script>

<style scoped>
.iw-gallery-actions {
  position: absolute;
  right: 8px;
  top: 8px;
  display: flex;
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--gd-color-surface, #fff) 88%, transparent);
  opacity: 0;
  transition: opacity 0.15s ease;
}

.gallery-card:hover .iw-gallery-actions,
.gallery-card:focus-within .iw-gallery-actions {
  opacity: 1;
}

@media (hover: none) {
  .iw-gallery-actions {
    opacity: 1;
  }
}

.iw-gallery-actions :deep(.gd-button) {
  width: 26px;
  height: 26px;
}

.iw-gallery-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.gallery-search {
  display: flex;
  align-items: center;
  gap: 6px;
}

.gallery-search > svg {
  width: 16px;
  height: 16px;
  flex: none;
  color: var(--gd-color-text-gray, #888);
}

.gallery-heading-count {
  font-size: 12px;
  font-weight: 400;
  color: var(--gd-color-text-gray, #888);
}
</style>
