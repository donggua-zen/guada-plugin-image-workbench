<template>
  <article class="round-card" :class="{ 'round-generating': isActive }" :data-round-status="round.status" :data-prompt="round.prompt">
    <div class="round-prompt">
      <p>{{ round.prompt }}</p>
      <div class="round-meta">
        <span>{{ round.model || "未知模型" }}</span>
        <span class="sep">|</span>
        <span>{{ sizeLabel }}</span>
        <span class="sep">|</span>
        <span v-if="isActive" class="gen-label"><i></i>生成中</span>
        <span v-else-if="statusLabel">{{ statusLabel }}</span>
        <span v-else>{{ resolutionLabel }}</span>
      </div>
    </div>

    <div v-if="isActive" class="round-images" data-count="1">
      <div class="tile particle-tile">
        <ParticleField />
      </div>
    </div>

    <div v-else-if="round.images.length" class="round-images" :data-count="imageCount">
      <div v-for="(item, index) in round.images" :key="item.id" class="tile">
        <img
          :src="imageSrc(index)"
          :alt="item.prompt || '生成图片'"
          loading="lazy"
          @click="emit('open-image', round, index)"
          @load="advanceLoadQueue(index, true)"
          @error="advanceLoadQueue(index, false)"
        />
        <div class="tile-actions">
          <span class="tile-size">{{ dimensionsLabel(item) }}</span>
          <span class="tile-buttons">
            <button type="button" class="tile-btn" aria-label="查看大图" @click="emit('open-image', round, index)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"></path><path d="M9 21H3v-6"></path><path d="M21 3l-7 7"></path><path d="M3 21l7-7"></path></svg>
            </button>
            <button type="button" class="tile-btn" aria-label="下载" @click="emit('download', item)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><path d="m7 10 5 5 5-5"></path><path d="M12 15V3"></path></svg>
            </button>
          </span>
        </div>
      </div>
    </div>

    <div v-if="statusLabel" class="round-status-line" role="status">
      <span>{{ statusLabel }}</span>
      <span v-if="round.error" class="round-status-error">：{{ round.error }}</span>
    </div>

    <div class="round-actions">
      <button type="button" class="round-action" :aria-label="copied ? '已复制' : '复制提示词'" :title="copied ? '已复制' : '复制提示词'" @click="emit('copy', round)">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
          <path d="M9.5 5.5V3.25a.75.75 0 0 0-.75-.75h-5.5a.75.75 0 0 0-.75.75v6.5a.75.75 0 0 0 .75.75H5.5"></path>
          <rect x="5.5" y="5.5" width="7" height="8" rx="1"></rect>
        </svg>
        <span>{{ copied ? "已复制" : "复制" }}</span>
      </button>
      <template v-if="isActive">
        <button type="button" class="round-action" aria-label="停止生成" title="停止生成" @click="emit('cancel', round)">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <rect x="3.5" y="3.5" width="9" height="9" rx="1.5"></rect>
          </svg>
          <span>停止生成</span>
        </button>
      </template>
      <template v-else>
        <button type="button" class="round-action" aria-label="重新编辑" title="重新编辑" @click="emit('reuse', round)">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <path d="m9.5 3.5 3 3M3 10l7.5-7.5a1.4 1.4 0 0 1 2 0l1 1a1.4 1.4 0 0 1 0 2L6 13l-3.5.5z"></path>
          </svg>
          <span>重新编辑</span>
        </button>
        <button type="button" class="round-action" aria-label="再次生成" title="再次生成" @click="emit('retry', round)">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <path d="M13.1 6A5.25 5.25 0 1 0 13.2 9.5M13.5 2.5v4h-4"></path>
          </svg>
          <span>再次生成</span>
        </button>
      </template>
      <div ref="moreRoot" class="round-more">
        <button type="button" class="round-action" aria-label="更多操作" title="更多操作" @click.stop="menuOpen = !menuOpen">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <g fill="currentColor" stroke="none"><circle cx="3.5" cy="8" r="0.875"></circle><circle cx="8" cy="8" r="0.875"></circle><circle cx="12.5" cy="8" r="0.875"></circle></g>
          </svg>
          <span>更多</span>
        </button>
        <div v-if="menuOpen" class="round-menu" role="menu">
          <button
            type="button"
            class="round-menu-item"
            role="menuitem"
            :disabled="isActive"
            :title="isActive ? '生成中的轮次不能删除' : '只删除轮次记录，不删除图库图片'"
            @click="requestDelete"
          >删除轮次</button>
        </div>
      </div>
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import ParticleField from "./ParticleField.vue";
import type { GalleryItem, GenerationRound } from "../types";

const props = defineProps<{
  round: GenerationRound;
  copied?: boolean;
  resolveUrl: (id: string) => string;
}>();

const emit = defineEmits<{
  reuse: [round: GenerationRound];
  retry: [round: GenerationRound];
  "open-image": [round: GenerationRound, index: number];
  download: [item: GalleryItem];
  cancel: [round: GenerationRound];
  copy: [round: GenerationRound];
  more: [round: GenerationRound];
  "delete-round": [round: GenerationRound];
  "image-load": [];
}>();

const activeStatuses = ["queued", "running", "downloading", "saving"];
const isActive = computed(() => activeStatuses.includes(props.round.status));

const statusLabels: Record<string, string> = {
  failed: "生成失败",
  cancelled: "已取消",
  interrupted: "任务中断",
};
const statusLabel = computed(() => statusLabels[props.round.status] || "");

const imageCount = computed(() => {
  const length = props.round.images.length;
  return length >= 4 ? 4 : length;
});

const menuOpen = ref(false);
const moreRoot = ref<HTMLElement | null>(null);
const TRANSPARENT_PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const loadFrom = ref(0);

const imageKey = computed(() =>
  props.round.images.map((item) => item.id).join("|"),
);

watch(
  imageKey,
  () => {
    loadFrom.value = props.round.images.length - 1;
  },
  { immediate: true },
);

function imageSrc(index: number): string {
  if (index < loadFrom.value) return TRANSPARENT_PIXEL;
  return resolveImage(props.round.images[index]);
}

function resolveImage(item: GalleryItem | undefined): string {
  return item ? props.resolveUrl(item.id) : TRANSPARENT_PIXEL;
}

function advanceLoadQueue(index: number, loaded: boolean) {
  if (index !== loadFrom.value) return;
  if (loaded) emit("image-load");
  loadFrom.value = index > 0 ? index - 1 : -1;
}

const sizeLabel = computed(() => String(props.round.size || "").replace(/[xX]/g, "×"));

const resolutionLabel = computed(() => {
  const match = /(\d+)\s*[xX×]\s*(\d+)/.exec(String(props.round.size || ""));
  if (!match) return "";
  const longest = Math.max(Number(match[1]) || 0, Number(match[2]) || 0);
  if (!longest) return "";
  return `${Math.max(1, Math.round(longest / 1024))}K`;
});

function requestDelete() {
  if (isActive.value) return;
  menuOpen.value = false;
  emit("delete-round", props.round);
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!menuOpen.value) return;
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (moreRoot.value?.contains(target)) return;
  menuOpen.value = false;
}

onMounted(() => {
  document.addEventListener("pointerdown", onDocumentPointerDown, true);
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
});

function dimensionsLabel(item: GalleryItem): string {
  if (item.width && item.height) return `${item.width}×${item.height}`;
  return sizeLabel.value;
}
</script>
