<template>
  <article class="round-card" :class="{ 'round-generating': isActive }" :data-round-status="round.status" :data-prompt="round.prompt">
    <div class="round-prompt">
      <p>{{ round.prompt }}</p>
      <div class="round-meta">
        <span>{{ round.model || "未知模型" }}</span>
        <template v-if="round.operation === 'inpaint'">
          <span class="sep">|</span>
          <span class="inpaint-meta">局部重绘</span>
        </template>
        <span class="sep">|</span>
        <span>{{ sizeLabel }}</span>
        <span class="sep">|</span>
        <span v-if="isActive" class="gen-label"><i></i>{{ round.status === "queued" ? "排队中" : "生成中" }}</span>
        <span v-else-if="statusLabel">{{ statusLabel }}</span>
        <span v-else>{{ resolutionLabel }}</span>
      </div>
    </div>

    <div v-if="displayTiles.length" class="round-images" :data-count="displayCount" :data-portrait="isPortrait ? 'true' : 'false'">
      <template v-for="tile in displayTiles" :key="tileKey(tile)">
        <div
          v-if="tile.kind === 'image'"
          class="tile"
          :style="imageTileStyle(tile.item)"
        >
          <img
            :src="imageSrc(tile.index)"
            :alt="tile.item.prompt || '生成图片'"
            loading="lazy"
            @click="emit('open-image', round, tile.index)"
            @load="advanceLoadQueue(tile.item.id, true)"
            @error="advanceLoadQueue(tile.item.id, false)"
          />
          <div class="tile-actions">
            <span class="tile-size">{{ dimensionsLabel(tile.item) }}</span>
            <span class="tile-buttons">
              <button
                v-if="canInpaint !== false"
                type="button"
                class="tile-btn"
                aria-label="局部重绘"
                title="局部重绘"
                @click="emit('inpaint', round, tile.index)"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 3.5 6 6L9 21H3v-6L14.5 3.5Z"></path><path d="m13 5 6 6"></path></svg>
              </button>
              <button type="button" class="tile-btn" aria-label="查看大图" @click="emit('open-image', round, tile.index)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"></path><path d="M9 21H3v-6"></path><path d="M21 3l-7 7"></path><path d="M3 21l7-7"></path></svg>
              </button>
              <button type="button" class="tile-btn" aria-label="下载" @click="emit('download', tile.item)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><path d="m7 10 5 5 5-5"></path><path d="M12 15V3"></path></svg>
              </button>
            </span>
          </div>
        </div>
        <div v-else-if="tile.kind === 'failure'" class="tile batch-failed-tile" :style="ratioStyle" :data-batch-index="tile.batch.index">
          <div class="batch-failed-content" :class="{ 'has-retry': tile.slot === 0 }">
            <svg class="batch-failed-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 3 2.8 19a1.4 1.4 0 0 0 1.2 2h16a1.4 1.4 0 0 0 1.2-2z"></path>
              <path d="M12 9v4"></path>
              <path d="M12 17h.01"></path>
            </svg>
            <strong>第 {{ tile.batch.index + 1 }} 批失败</strong>
            <span :title="tile.batch.error || '生成失败'">{{ tile.batch.error || "生成失败" }}</span>
            <small>请求 {{ tile.batch.requested }} 张</small>
            <GdButton
              v-if="tile.slot === 0"
              class="batch-retry"
              type="primary"
              size="tiny"
              plain
              @click.stop="emit('retry-batch', round, tile.batch)"
            >
              <span class="batch-retry-label">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M20 11a8 8 0 1 1-2.3-5.7"></path>
                  <path d="M20 4v7h-7"></path>
                </svg>
                重试
              </span>
            </GdButton>
          </div>
        </div>
        <div v-else class="tile aurora-tile" :style="ratioStyle">
          <div class="aurora-blob aurora-a"></div>
          <div class="aurora-blob aurora-b"></div>
        </div>
      </template>
    </div>

    <div v-if="statusLabel && !displayTiles.length" class="round-status-line" role="status">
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
import type { GalleryItem, GenerationRound, RoundBatch } from "../types";

const props = defineProps<{
  round: GenerationRound;
  copied?: boolean;
  canInpaint?: boolean;
  resolveUrl: (id: string) => string;
}>();

const emit = defineEmits<{
  reuse: [round: GenerationRound];
  retry: [round: GenerationRound];
  "open-image": [round: GenerationRound, index: number];
  inpaint: [round: GenerationRound, index: number];
  "retry-batch": [round: GenerationRound, batch: RoundBatch];
  download: [item: GalleryItem];
  cancel: [round: GenerationRound];
  copy: [round: GenerationRound];
  more: [round: GenerationRound];
  "delete-round": [round: GenerationRound];
  "image-load": [];
}>();

const activeStatuses = ["queued", "running", "downloading", "saving"];
const isActive = computed(() => activeStatuses.includes(props.round.status));

const placeholderCount = computed(() =>
  Math.max(1, Math.min(4, Number(props.round.count) || 1)),
);

const isPortrait = computed(() => {
  const [width, height] = String(props.round.ratio || "")
    .split(":")
    .map((item) => Number(item) || 0);
  if (width > 0 && height > 0) return height > width;
  const first = props.round.images[0];
  return Boolean(first?.width && first?.height && first.height > first.width);
});

const ratioStyle = computed(() => {
  const [width, height] = String(props.round.ratio || "4:3")
    .split(":")
    .map((item) => Number(item) || 0);
  return {
    aspectRatio: width > 0 && height > 0 ? `${width} / ${height}` : "4 / 3",
  };
});

function imageTileStyle(item: GalleryItem): Record<string, string> {
  if (item.width && item.height) {
    return { aspectRatio: `${item.width} / ${item.height}` };
  }
  return ratioStyle.value;
}

const statusLabels: Record<string, string> = {
  partial: "部分完成",
  failed: "生成失败",
  cancelled: "已取消",
  interrupted: "任务中断",
};
const statusLabel = computed(() => statusLabels[props.round.status] || "");

type DisplayTile =
  | { kind: "image"; item: GalleryItem; index: number }
  | { kind: "failure"; batch: RoundBatch; slot: number }
  | { kind: "pending"; key: string };

function tileKey(tile: DisplayTile): string {
  if (tile.kind === "image") return tile.item.id;
  if (tile.kind === "failure") return `failure-${tile.batch.index}-${tile.slot}`;
  return tile.key;
}

const displayTiles = computed<DisplayTile[]>(() => {
  const batches = props.round.batches || [];
  if (!batches.length) {
    const tiles: DisplayTile[] = props.round.images.map((item, index) => ({
      kind: "image" as const,
      item,
      index,
    }));
    if (isActive.value) {
      for (let index = tiles.length; index < placeholderCount.value; index += 1) {
        tiles.push({ kind: "pending", key: `pending-fallback-${index}` });
      }
    }
    return tiles;
  }
  const byId = new Map(props.round.images.map((item, index) => [item.id, { item, index }]));
  const used = new Set<string>();
  const tiles: DisplayTile[] = [];
  for (const batch of batches) {
    for (const id of batch.imageIds || []) {
      const found = byId.get(id);
      if (!found || used.has(id)) continue;
      used.add(id);
      tiles.push({ kind: "image", item: found.item, index: found.index });
    }
    if (["failed", "interrupted"].includes(batch.status)) {
      for (let slot = 0; slot < Math.max(0, batch.requested); slot += 1) {
        tiles.push({ kind: "failure", batch, slot });
      }
    } else if (
      isActive.value &&
      ["queued", "running"].includes(batch.status)
    ) {
      for (let slot = 0; slot < Math.max(0, batch.requested); slot += 1) {
        tiles.push({
          kind: "pending",
          key: `pending-${batch.index}-${slot}`,
        });
      }
    }
  }
  props.round.images.forEach((item, index) => {
    if (used.has(item.id)) return;
    tiles.push({ kind: "image", item, index });
  });
  return tiles;
});

const displayCount = computed(() => {
  if (!displayTiles.value.length) return 0;
  return isPortrait.value ? 4 : Math.min(4, displayTiles.value.length);
});

const menuOpen = ref(false);
const moreRoot = ref<HTMLElement | null>(null);
const TRANSPARENT_PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const loadedImageIds = ref<Set<string>>(new Set());
const loadQueue = ref<string[]>([]);
const currentLoadingId = computed(() => loadQueue.value[0] || "");

const imageKey = computed(() =>
  props.round.images.map((item) => item.id).join("|"),
);

watch(
  imageKey,
  () => {
    const ids = props.round.images.map((item) => item.id);
    const idSet = new Set(ids);
    const loaded = new Set(
      [...loadedImageIds.value].filter((id) => idSet.has(id)),
    );
    loadedImageIds.value = loaded;
    const existingQueue = loadQueue.value.filter(
      (id) => idSet.has(id) && !loaded.has(id),
    );
    const queued = new Set(existingQueue);
    const newIds = ids.filter((id) => !loaded.has(id) && !queued.has(id));
    // 新图片优先加载；已加载图片不因新增批次而重新变回透明占位。
    loadQueue.value = [...newIds.slice().reverse(), ...existingQueue];
  },
  { immediate: true },
);

function imageSrc(index: number): string {
  const item = props.round.images[index];
  if (!item) return TRANSPARENT_PIXEL;
  if (loadedImageIds.value.has(item.id) || currentLoadingId.value === item.id) {
    return resolveImage(item);
  }
  return TRANSPARENT_PIXEL;
}

function resolveImage(item: GalleryItem | undefined): string {
  return item ? props.resolveUrl(item.id) : TRANSPARENT_PIXEL;
}

function advanceLoadQueue(id: string, loaded: boolean) {
  if (loadQueue.value[0] !== id) return;
  if (loaded) {
    const next = new Set(loadedImageIds.value);
    next.add(id);
    loadedImageIds.value = next;
    emit("image-load");
  }
  loadQueue.value = loadQueue.value.slice(1);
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
