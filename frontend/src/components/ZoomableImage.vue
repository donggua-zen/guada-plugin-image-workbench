<template>
  <div class="tpl-zoom">
    <div
      ref="stageEl"
      class="tpl-zoom-stage"
      :class="{ 'can-pan': canPan, 'is-grabbing': dragging }"
      @wheel.prevent="onWheel"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerCancel"
      @dblclick="onDoubleClick"
    >
      <img
        v-show="ready"
        ref="imageEl"
        class="tpl-zoom-img"
        :src="src"
        :alt="alt"
        :style="imageStyle"
        draggable="false"
        @load="onImageLoad"
        @error="onImageError"
      />
      <div v-if="!ready && !failed" class="tpl-zoom-state" role="status">正在载入图片…</div>
      <div v-else-if="failed" class="tpl-zoom-state" role="alert">图片加载失败</div>
    </div>

    <div class="tpl-zoom-toolbar" @pointerdown.stop @dblclick.stop>
      <div class="tpl-zoom-tools">
        <button
          type="button"
          class="tpl-zoom-btn"
          aria-label="缩小"
          title="缩小 (-)"
          :disabled="!ready || view.scale <= minScale + 0.0001"
          @click="zoomBy(0.8)"
        >
          <ZoomOut20Regular />
        </button>
        <button
          type="button"
          class="tpl-zoom-percent"
          aria-label="当前缩放"
          title="原始大小 (1)"
          :disabled="!ready"
          @click="zoomTo(1)"
        >
          {{ percent }}
        </button>
        <button
          type="button"
          class="tpl-zoom-btn"
          aria-label="放大"
          title="放大 (+)"
          :disabled="!ready || view.scale >= MAX_SCALE"
          @click="zoomBy(1.25)"
        >
          <ZoomIn20Regular />
        </button>
        <span class="tpl-zoom-divider"></span>
        <button
          type="button"
          class="tpl-zoom-tool"
          :class="{ active: view.fitted }"
          aria-label="适应窗口"
          title="适应窗口 (0)"
          :disabled="!ready"
          @click="fit"
        >
          <FullScreenMaximize20Regular />
          <span>适应</span>
        </button>
        <button
          type="button"
          class="tpl-zoom-tool"
          :class="{ active: !view.fitted && Math.abs(view.scale - 1) < 0.001 }"
          aria-label="原始大小"
          title="原始大小 (1)"
          :disabled="!ready"
          @click="zoomTo(1)"
        >
          <span class="tpl-zoom-one">1:1</span>
          <span>原始</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue";
import {
  FullScreenMaximize20Regular,
  ZoomIn20Regular,
  ZoomOut20Regular,
} from "@vicons/fluent";

const props = withDefaults(
  defineProps<{
    src: string;
    alt?: string;
  }>(),
  { alt: "" },
);

type Point = { x: number; y: number };
type PointerPoint = Point & { cx: number; cy: number };
type PanStart = {
  cx: number;
  cy: number;
  x: number;
  y: number;
  canPan: boolean;
};
type PinchState = {
  distance: number;
  center: Point;
  scale: number;
  x: number;
  y: number;
};

const FIT_PADDING = 24;
const MAX_SCALE = 8;

const stageEl = ref<HTMLElement | null>(null);
const imageEl = ref<HTMLImageElement | null>(null);
const failed = ref(false);
const dragging = ref(false);
const natural = reactive<{ width: number; height: number }>({ width: 0, height: 0 });
const viewport = reactive<{ width: number; height: number }>({ width: 1, height: 1 });
const view = reactive({ scale: 1, x: 0, y: 0, fitted: true });

const pointers = new Map<number, PointerPoint>();
let panStart: PanStart | null = null;
let pinch: PinchState | null = null;
let moved = false;
let suppressDoubleClickUntil = 0;
let resizeObserver: ResizeObserver | null = null;

const ready = computed(() => natural.width > 0 && natural.height > 0);

const fitScale = computed(() => {
  if (!natural.width || !natural.height) return 1;
  const width = Math.max(1, viewport.width - FIT_PADDING);
  const height = Math.max(1, viewport.height - FIT_PADDING);
  return Math.max(
    Number.MIN_VALUE,
    Math.min(1, width / natural.width, height / natural.height),
  );
});
const minScale = computed(() => Math.min(0.1, fitScale.value));
const canPan = computed(
  () =>
    natural.width * view.scale > viewport.width + 1 ||
    natural.height * view.scale > viewport.height + 1,
);
const percent = computed(() => `${Math.round(view.scale * 100)}%`);
const doubleTarget = computed(() => (fitScale.value < 0.99 ? 1 : 2));
const doubleWillFit = computed(() => view.scale >= doubleTarget.value - 0.01);
const imageStyle = computed(() => {
  if (!ready.value) return {};
  return {
    width: `${natural.width}px`,
    height: `${natural.height}px`,
    marginLeft: `${-natural.width / 2}px`,
    marginTop: `${-natural.height / 2}px`,
    transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})`,
  };
});

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function constrain() {
  const maxX = Math.max(0, (natural.width * view.scale - viewport.width) / 2);
  const maxY = Math.max(0, (natural.height * view.scale - viewport.height) / 2);
  view.x = maxX > 0 ? clamp(view.x, -maxX, maxX) : 0;
  view.y = maxY > 0 ? clamp(view.y, -maxY, maxY) : 0;
}

function fit() {
  if (!ready.value) return;
  view.scale = fitScale.value;
  view.x = 0;
  view.y = 0;
  view.fitted = true;
}

function measure() {
  const stage = stageEl.value;
  if (!stage) return;
  const oldWidth = viewport.width;
  const oldHeight = viewport.height;
  viewport.width = Math.max(1, stage.clientWidth);
  viewport.height = Math.max(1, stage.clientHeight);
  if (view.fitted) {
    fit();
  } else {
    if (oldWidth > 0) view.x *= viewport.width / oldWidth;
    if (oldHeight > 0) view.y *= viewport.height / oldHeight;
    constrain();
  }
}

function stagePoint(event: { clientX: number; clientY: number }): Point {
  const stage = stageEl.value;
  if (!stage) return { x: 0, y: 0 };
  const rect = stage.getBoundingClientRect();
  return {
    x: event.clientX - rect.left - rect.width / 2,
    y: event.clientY - rect.top - rect.height / 2,
  };
}

function zoomImageAt(
  offset: Point,
  anchor: Point,
  oldScale: number,
  newScale: number,
): Point {
  if (
    !Number.isFinite(oldScale) ||
    !Number.isFinite(newScale) ||
    oldScale <= 0 ||
    newScale <= 0
  ) {
    return { ...offset };
  }
  const ratio = newScale / oldScale;
  return {
    x: anchor.x - (anchor.x - offset.x) * ratio,
    y: anchor.y - (anchor.y - offset.y) * ratio,
  };
}

function zoomTo(value: number, anchor: Point = { x: 0, y: 0 }) {
  if (!ready.value) return;
  const scale = clamp(value, minScale.value, MAX_SCALE);
  const offset = zoomImageAt({ x: view.x, y: view.y }, anchor, view.scale, scale);
  view.x = offset.x;
  view.y = offset.y;
  view.scale = scale;
  view.fitted = false;
  constrain();
}

function zoomBy(factor: number) {
  zoomTo(view.scale * factor);
}

function panBy(x: number, y: number) {
  if (!ready.value) return;
  view.x += x;
  view.y += y;
  constrain();
}

function onWheel(event: WheelEvent) {
  if (!ready.value) return;
  const delta =
    event.deltaY *
    (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.height : 1);
  zoomTo(
    view.scale * Math.exp(-clamp(delta, -240, 240) * 0.0025),
    stagePoint(event),
  );
}

function onDoubleClick(event: MouseEvent) {
  if (Date.now() < suppressDoubleClickUntil) return;
  if (doubleWillFit.value) {
    fit();
  } else {
    zoomTo(doubleTarget.value, stagePoint(event));
  }
}

function pointerPoint(event: PointerEvent): PointerPoint {
  const point = stagePoint(event);
  return { ...point, cx: event.clientX, cy: event.clientY };
}

function capturePointer(pointerId: number) {
  try {
    stageEl.value?.setPointerCapture?.(pointerId);
  } catch {
    // 合成事件或已释放的 pointerId
  }
}

function releasePointer(pointerId: number) {
  try {
    stageEl.value?.releasePointerCapture?.(pointerId);
  } catch {
    // 同上
  }
}

function onPointerDown(event: PointerEvent) {
  if (event.pointerType === "mouse" && event.button !== 0) return;
  if ((event.target as HTMLElement | null)?.closest?.("button")) return;
  if (!ready.value || pointers.size >= 2) return;
  pointers.set(event.pointerId, pointerPoint(event));
  capturePointer(event.pointerId);
  if (pointers.size === 1) {
    panStart = {
      cx: event.clientX,
      cy: event.clientY,
      x: view.x,
      y: view.y,
      canPan: canPan.value,
    };
    pinch = null;
    moved = false;
    dragging.value = true;
  } else {
    const points = [...pointers.values()];
    const a = points[0]!;
    const b = points[1]!;
    pinch = {
      distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
      center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      scale: view.scale,
      x: view.x,
      y: view.y,
    };
    panStart = null;
    moved = true;
  }
  event.preventDefault();
}

function onPointerMove(event: PointerEvent) {
  if (!pointers.has(event.pointerId)) return;
  pointers.set(event.pointerId, pointerPoint(event));
  if (pointers.size === 2 && pinch && ready.value) {
    const points = [...pointers.values()];
    const a = points[0]!;
    const b = points[1]!;
    const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const scale = clamp(
      (pinch.scale * Math.hypot(b.x - a.x, b.y - a.y)) / pinch.distance,
      minScale.value,
      MAX_SCALE,
    );
    const offset = zoomImageAt(
      { x: pinch.x, y: pinch.y },
      pinch.center,
      pinch.scale,
      scale,
    );
    view.scale = scale;
    view.x = offset.x + center.x - pinch.center.x;
    view.y = offset.y + center.y - pinch.center.y;
    view.fitted = false;
    constrain();
    event.preventDefault();
    return;
  }
  if (panStart && pointers.size === 1) {
    const dx = event.clientX - panStart.cx;
    const dy = event.clientY - panStart.cy;
    if (Math.hypot(dx, dy) > 4) moved = true;
    if (panStart.canPan) {
      view.x = panStart.x + dx;
      view.y = panStart.y + dy;
      constrain();
    }
    event.preventDefault();
  }
}

function finishPointer(event: PointerEvent) {
  if (!pointers.has(event.pointerId)) return;
  pointers.delete(event.pointerId);
  releasePointer(event.pointerId);
  if (pointers.size === 1) {
    const remaining = [...pointers.values()][0]!;
    panStart = {
      cx: remaining.cx,
      cy: remaining.cy,
      x: view.x,
      y: view.y,
      canPan: canPan.value,
    };
    pinch = null;
    return;
  }
  dragging.value = false;
  panStart = null;
  pinch = null;
  if (moved) suppressDoubleClickUntil = Date.now() + 350;
}

function onPointerUp(event: PointerEvent) {
  finishPointer(event);
}

function onPointerCancel(event: PointerEvent) {
  finishPointer(event);
}

function onImageLoad(event: Event) {
  const image = event.currentTarget as HTMLImageElement;
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  if (!width || !height) {
    failed.value = true;
    return;
  }
  failed.value = false;
  natural.width = width;
  natural.height = height;
  void nextTick(() => {
    measure();
    fit();
  });
}

function onImageError() {
  failed.value = true;
}

function onKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === "TEXTAREA" ||
      target.tagName === "INPUT" ||
      target.isContentEditable)
  ) {
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  let handled = true;
  if (event.shiftKey && event.key.startsWith("Arrow")) {
    if (event.key === "ArrowLeft") panBy(60, 0);
    if (event.key === "ArrowRight") panBy(-60, 0);
    if (event.key === "ArrowUp") panBy(0, 60);
    if (event.key === "ArrowDown") panBy(0, -60);
  } else if (event.key === "+" || event.key === "=") zoomBy(1.25);
  else if (event.key === "-" || event.key === "_") zoomBy(0.8);
  else if (event.key === "0") fit();
  else if (event.key === "1") zoomTo(1);
  else handled = false;
  if (handled) event.preventDefault();
}

watch(
  () => props.src,
  () => {
    natural.width = 0;
    natural.height = 0;
    failed.value = false;
    pointers.clear();
    panStart = null;
    pinch = null;
    dragging.value = false;
    view.scale = 1;
    view.x = 0;
    view.y = 0;
    view.fitted = true;
    void nextTick(measure);
  },
);

onMounted(() => {
  window.addEventListener("keydown", onKeydown);
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(measure);
    if (stageEl.value) resizeObserver.observe(stageEl.value);
  }
  measure();
  if (imageEl.value?.complete && imageEl.value.naturalWidth) {
    onImageLoad({ currentTarget: imageEl.value } as unknown as Event);
  }
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
  resizeObserver?.disconnect();
  resizeObserver = null;
  pointers.clear();
});
</script>

<style scoped>
.tpl-zoom,
.tpl-zoom * {
  box-sizing: border-box;
}

.tpl-zoom {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: #f1f1f4;
}

.tpl-zoom-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  cursor: zoom-in;
}

.tpl-zoom-stage.can-pan {
  cursor: grab;
}

.tpl-zoom-stage.is-grabbing {
  cursor: grabbing;
}

.tpl-zoom-img {
  position: absolute;
  top: 50%;
  left: 50%;
  max-width: none;
  max-height: none;
  transform-origin: 50% 50%;
  pointer-events: none;
  user-select: none;
  -webkit-user-drag: none;
  will-change: transform;
}

.tpl-zoom-state {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #8a8a95;
  font-size: 12px;
  pointer-events: none;
}

.tpl-zoom-toolbar {
  position: absolute;
  left: 50%;
  bottom: 12px;
  z-index: 3;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity 0.16s ease, visibility 0.16s ease;
}

.tpl-zoom:hover .tpl-zoom-toolbar {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
}

.tpl-zoom-tools {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 3px 5px;
  border-radius: 11px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(30, 34, 36, 0.62);
  -webkit-backdrop-filter: blur(10px) saturate(1.2);
  backdrop-filter: blur(10px) saturate(1.2);
  color: #edf0e9;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22);
}

.tpl-zoom-btn {
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  color: #c0c6bd;
  cursor: pointer;
}

.tpl-zoom-btn svg {
  width: 17px;
  height: 17px;
}

.tpl-zoom-percent {
  min-width: 52px;
  height: 30px;
  padding: 0 6px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #edf0e9;
  font-size: 12px;
  line-height: 20px;
  font-variant-numeric: tabular-nums;
  font-weight: 500;
  cursor: pointer;
}

.tpl-zoom-btn:hover:not(:disabled),
.tpl-zoom-percent:hover:not(:disabled),
.tpl-zoom-tool:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
}

.tpl-zoom-btn:disabled,
.tpl-zoom-percent:disabled,
.tpl-zoom-tool:disabled {
  opacity: 0.3;
  cursor: default;
}

.tpl-zoom-btn:focus-visible,
.tpl-zoom-percent:focus-visible,
.tpl-zoom-tool:focus-visible {
  outline: 2px solid var(--gd-color-primary, #fb7299);
  outline-offset: 2px;
}

.tpl-zoom-divider {
  width: 1px;
  height: 18px;
  margin: 0 4px;
  background: rgba(255, 255, 255, 0.14);
  flex: none;
}

.tpl-zoom-tool {
  height: 30px;
  padding: 0 8px;
  border: 0;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  background: transparent;
  color: #c0c6bd;
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
}

.tpl-zoom-tool svg {
  width: 16px;
  height: 16px;
}

.tpl-zoom-tool.active {
  color: var(--gd-color-primary, #fb7299);
  background: color-mix(in srgb, var(--gd-color-primary, #fb7299) 14%, transparent);
}

.tpl-zoom-one {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px;
  letter-spacing: -0.5px;
}
</style>
