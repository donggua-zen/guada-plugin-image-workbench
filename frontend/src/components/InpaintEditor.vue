<template>
  <GdDialog
    :model-value="visible"
    title="局部重绘"
    width="800px"
    class="iw-inpaint-dialog"
    :append-to-body="false"
    :close-on-click-modal="false"
    :show-close="!busy"
    @update:model-value="(value) => emit('update:visible', value)"
  >
    <div class="inpaint-shell">
      <div ref="stageEl" class="inpaint-stage">
        <div
          v-if="ready"
          ref="wrapEl"
          class="inpaint-wrap"
          :class="{ 'is-moving': tool === 'move' && zoom > 1 }"
          :style="wrapStyle"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
          @pointerleave="onPointerLeave"
        >
          <img
            class="inpaint-image"
            :src="imageUrl"
            alt="待重绘图片"
            draggable="false"
            @load="onImageLoad"
          />
          <canvas ref="canvasEl" class="inpaint-mask" aria-hidden="true"></canvas>
          <div
            v-if="cursor.visible && tool !== 'move'"
            class="inpaint-cursor"
            :style="cursorStyle"
          ></div>
        </div>
        <div v-else class="inpaint-loading">正在载入图片…</div>

        <div class="inpaint-tools" @pointerdown.stop>
          <div class="inpaint-size">
            <svg class="inpaint-size-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 20 14 10"></path>
              <path d="M14 10 20 4"></path>
              <path d="M4 20c0-3 1.5-4.5 4.5-4.5"></path>
            </svg>
            <input
              v-model.number="brushSize"
              class="inpaint-range"
              type="range"
              min="1"
              max="20"
              step="1"
              aria-label="画笔尺寸"
            />
            <svg class="inpaint-size-icon is-large" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 20 14 10"></path>
              <path d="M14 10 20 4"></path>
              <path d="M4 20c0-3 1.5-4.5 4.5-4.5"></path>
            </svg>
          </div>
          <div class="inpaint-tool-row">
            <button type="button" class="inpaint-tool" :class="{ active: tool === 'brush' }" aria-label="画笔" title="画笔" @click="setTool('brush')">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 3.5 6 6L9 21H3v-6L14.5 3.5Z"></path><path d="m13 5 6 6"></path></svg>
            </button>
            <button type="button" class="inpaint-tool" :class="{ active: tool === 'eraser' }" aria-label="橡皮擦" title="橡皮擦" @click="setTool('eraser')">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16.5 3.5 4 4a2 2 0 0 1 0 2.8L10.2 20.6a2 2 0 0 1-2.8 0l-3.9-3.9a2 2 0 0 1 0-2.8L13.7 3.5a2 2 0 0 1 2.8 0Z"></path><path d="m7.5 12.5 4.5 4.5"></path></svg>
            </button>
            <button type="button" class="inpaint-tool" :class="{ active: tool === 'move' }" aria-label="移动" title="移动" @click="setTool('move')">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 11V7.5a1.5 1.5 0 0 1 3 0V11"></path><path d="M11 10.5V5.5a1.5 1.5 0 0 1 3 0v5"></path><path d="M14 10.5V7a1.5 1.5 0 0 1 3 0v6.5"></path><path d="M17 10.5a1.5 1.5 0 0 1 3 0v4a7 7 0 0 1-7 7h-1.2a5 5 0 0 1-3.8-1.8L4.2 15a1.6 1.6 0 0 1 2.4-2.1L8 14.5"></path></svg>
            </button>
            <span class="inpaint-tool-divider"></span>
            <button type="button" class="inpaint-tool" aria-label="撤销" title="撤销 (Ctrl+Z)" :disabled="!canUndo" @click="undo">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 7 4 12l5 5"></path><path d="M4 12h9a6 6 0 0 1 6 6v1"></path></svg>
            </button>
            <button type="button" class="inpaint-tool" aria-label="重做" title="重做 (Ctrl+Shift+Z)" :disabled="!canRedo" @click="redo">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 7 5 5-5 5"></path><path d="M20 12h-9a6 6 0 0 0-6 6v1"></path></svg>
            </button>
          </div>
        </div>

        <div class="inpaint-zoom" @pointerdown.stop>
          <button type="button" class="inpaint-zoom-btn" aria-label="缩小" title="缩小" :disabled="zoom <= 1" @click="zoomOut">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"></path></svg>
          </button>
          <button type="button" class="inpaint-zoom-value" aria-label="放大到原始大小" title="适应窗口" @click="resetZoom">{{ zoomLabel }}</button>
          <button type="button" class="inpaint-zoom-btn" aria-label="放大" title="放大" :disabled="zoom >= 4" @click="zoomIn">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>
          </button>
        </div>
      </div>

      <div class="inpaint-compose">
        <textarea
          v-model="prompt"
          class="inpaint-prompt"
          rows="2"
          maxlength="2000"
          placeholder="描述想要重新绘制的内容，不填将基于原图生成"
          :disabled="busy"
        ></textarea>
        <div class="inpaint-actions">
          <span class="inpaint-hint">{{ hasMask ? "涂抹区域将被重绘，其余区域保持原样" : "先用画笔涂抹需要修改的区域" }}</span>
          <GdButton
            class="inpaint-apply"
            type="primary"
            :disabled="!hasMask || busy"
            :loading="busy"
            @click="submit"
          >应用</GdButton>
        </div>
      </div>
    </div>
  </GdDialog>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

const props = withDefaults(defineProps<{
  visible: boolean;
  imageUrl: string;
  imageWidth?: number | null;
  imageHeight?: number | null;
  maskFormat?: "alpha" | "binary";
  busy?: boolean;
}>(), {
  imageWidth: null,
  imageHeight: null,
  maskFormat: "alpha",
  busy: false,
});

const emit = defineEmits<{
  "update:visible": [value: boolean];
  submit: [payload: { maskDataUrl: string; prompt: string }];
}>();

type Tool = "brush" | "eraser" | "move";
type Point = { x: number; y: number };
type Stroke = { mode: "brush" | "eraser"; size: number; points: Point[] };

const stageEl = ref<HTMLElement | null>(null);
const wrapEl = ref<HTMLElement | null>(null);
const canvasEl = ref<HTMLCanvasElement | null>(null);
const natural = ref({ width: 0, height: 0 });
const stageSize = ref({ width: 0, height: 0 });
const ready = computed(() => natural.value.width > 0 && natural.value.height > 0);
const tool = ref<Tool>("brush");
const brushSize = ref(3);
const zoom = ref(1);
const offset = ref({ x: 0, y: 0 });
const prompt = ref("");
const strokes = ref<Stroke[]>([]);
const redoStack = ref<Stroke[]>([]);
const hasMask = ref(false);
const cursor = ref({ visible: false, x: 0, y: 0, size: 12 });
let activeStroke: Stroke | null = null;
let panning: { x: number; y: number; originX: number; originY: number } | null = null;
let resizeObserver: ResizeObserver | null = null;

const fitScale = computed(() => {
  const { width, height } = natural.value;
  const stage = stageSize.value;
  if (!width || !height || !stage.width || !stage.height) return 0;
  return Math.min(stage.width / width, stage.height / height);
});
const displayWidth = computed(() => natural.value.width * fitScale.value * zoom.value);
const displayHeight = computed(() => natural.value.height * fitScale.value * zoom.value);
const wrapStyle = computed(() => ({
  width: `${Math.max(1, displayWidth.value)}px`,
  height: `${Math.max(1, displayHeight.value)}px`,
  transform: `translate(${offset.value.x}px, ${offset.value.y}px)`,
}));
const zoomLabel = computed(() => `${Math.round(zoom.value * 100)}%`);
const canUndo = computed(() => strokes.value.length > 0);
const canRedo = computed(() => redoStack.value.length > 0);
const brushPixels = computed(() => {
  const width = natural.value.width || 720;
  return Math.max(2, Math.round(width * (0.012 + (brushSize.value - 1) * 0.005)));
});
const cursorStyle = computed(() => ({
  left: `${cursor.value.x}px`,
  top: `${cursor.value.y}px`,
  width: `${cursor.value.size}px`,
  height: `${cursor.value.size}px`,
}));

function setTool(next: Tool) {
  if (props.busy) return;
  tool.value = next;
  cursor.value.visible = false;
}

function onImageLoad(event: Event) {
  const image = event.currentTarget as HTMLImageElement;
  const width = image.naturalWidth || Number(props.imageWidth) || 0;
  const height = image.naturalHeight || Number(props.imageHeight) || 0;
  if (!width || !height) return;
  if (natural.value.width === width && natural.value.height === height) return;
  natural.value = { width, height };
  void nextTick(() => {
    resetCanvas();
    measureStage();
  });
}

function resetCanvas() {
  const canvas = canvasEl.value;
  if (!canvas) return;
  canvas.width = natural.value.width;
  canvas.height = natural.value.height;
  strokes.value = [];
  redoStack.value = [];
  activeStroke = null;
  hasMask.value = false;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
  }
}

function measureStage() {
  const stage = stageEl.value;
  if (!stage) return;
  stageSize.value = { width: stage.clientWidth, height: stage.clientHeight };
  clampOffset();
}

function observeStage() {
  if (!resizeObserver || !stageEl.value) return;
  resizeObserver.disconnect();
  resizeObserver.observe(stageEl.value);
  measureStage();
}

function clampOffset() {
  const stage = stageSize.value;
  const maxX = Math.max(0, (displayWidth.value - stage.width) / 2);
  const maxY = Math.max(0, (displayHeight.value - stage.height) / 2);
  offset.value = {
    x: Math.max(-maxX, Math.min(maxX, offset.value.x)),
    y: Math.max(-maxY, Math.min(maxY, offset.value.y)),
  };
}

function zoomIn() {
  zoom.value = Math.min(4, Math.round((zoom.value + 0.25) * 100) / 100);
  clampOffset();
}

function zoomOut() {
  zoom.value = Math.max(1, Math.round((zoom.value - 0.25) * 100) / 100);
  if (zoom.value === 1) offset.value = { x: 0, y: 0 };
  clampOffset();
}

function resetZoom() {
  zoom.value = 1;
  offset.value = { x: 0, y: 0 };
}

function canvasPoint(event: PointerEvent): Point | null {
  const canvas = canvasEl.value;
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  return {
    x: ((event.clientX - rect.left) / rect.width) * canvas.width,
    y: ((event.clientY - rect.top) / rect.height) * canvas.height,
  };
}

function pointerInside(event: PointerEvent): boolean {
  const canvas = canvasEl.value;
  if (!canvas) return false;
  const rect = canvas.getBoundingClientRect();
  return (
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom
  );
}

function paintStroke(stroke: Stroke) {
  const canvas = canvasEl.value;
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  ctx.save();
  ctx.globalCompositeOperation = stroke.mode === "eraser" ? "destination-out" : "source-over";
  ctx.strokeStyle = "#a78bfa";
  ctx.fillStyle = "#a78bfa";
  ctx.lineWidth = stroke.size;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (stroke.points.length === 1) {
    ctx.beginPath();
    ctx.arc(stroke.points[0].x, stroke.points[0].y, stroke.size / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
    for (let index = 1; index < stroke.points.length; index += 1) {
      ctx.lineTo(stroke.points[index].x, stroke.points[index].y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function paintSegment(stroke: Stroke, from: Point, to: Point) {
  const canvas = canvasEl.value;
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  ctx.save();
  ctx.globalCompositeOperation = stroke.mode === "eraser" ? "destination-out" : "source-over";
  ctx.strokeStyle = "#a78bfa";
  ctx.lineWidth = stroke.size;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (from.x === to.x && from.y === to.y) {
    ctx.fillStyle = "#a78bfa";
    ctx.beginPath();
    ctx.arc(from.x, from.y, stroke.size / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
  }
  ctx.restore();
}

function redraw() {
  const canvas = canvasEl.value;
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (const stroke of strokes.value) paintStroke(stroke);
  refreshMaskState();
}

function refreshMaskState() {
  const canvas = canvasEl.value;
  if (!canvas || !canvas.width || !canvas.height) {
    hasMask.value = false;
    return;
  }
  const sampler = document.createElement("canvas");
  sampler.width = 256;
  sampler.height = 256;
  const ctx = sampler.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, 256, 256);
  ctx.drawImage(canvas, 0, 0, 256, 256);
  const data = ctx.getImageData(0, 0, 256, 256).data;
  for (let index = 3; index < data.length; index += 4) {
    if (data[index] > 0) {
      hasMask.value = true;
      return;
    }
  }
  hasMask.value = false;
}

function onPointerDown(event: PointerEvent) {
  if (props.busy || !ready.value) return;
  if (event.button !== 0 && event.pointerType === "mouse") return;
  if (tool.value === "move") {
    if (zoom.value <= 1) return;
    panning = {
      x: event.clientX,
      y: event.clientY,
      originX: offset.value.x,
      originY: offset.value.y,
    };
    capturePointer(event.pointerId);
    event.preventDefault();
    return;
  }
  const point = canvasPoint(event);
  if (!point) return;
  activeStroke = {
    mode: tool.value === "eraser" ? "eraser" : "brush",
    size: brushPixels.value,
    points: [point],
  };
  paintSegment(activeStroke, point, point);
  redoStack.value = [];
  capturePointer(event.pointerId);
  event.preventDefault();
}

function capturePointer(pointerId: number) {
  try {
    wrapEl.value?.setPointerCapture?.(pointerId);
  } catch {
    // 合成事件或已释放的 pointerId：不影响绘制
  }
}

function releasePointer(pointerId: number) {
  try {
    wrapEl.value?.releasePointerCapture?.(pointerId);
  } catch {
    // 同上
  }
}

function onPointerMove(event: PointerEvent) {
  if (props.busy) return;
  if (panning) {
    offset.value = clampPan(
      panning.originX + event.clientX - panning.x,
      panning.originY + event.clientY - panning.y,
    );
    return;
  }
  if (activeStroke) {
    const point = canvasPoint(event);
    if (!point) return;
    const previous = activeStroke.points[activeStroke.points.length - 1];
    if (previous.x === point.x && previous.y === point.y) return;
    activeStroke.points.push(point);
    paintSegment(activeStroke, previous, point);
    event.preventDefault();
    return;
  }
  updateCursor(event);
}

function clampPan(x: number, y: number) {
  const stage = stageSize.value;
  const maxX = Math.max(0, (displayWidth.value - stage.width) / 2);
  const maxY = Math.max(0, (displayHeight.value - stage.height) / 2);
  return {
    x: Math.max(-maxX, Math.min(maxX, x)),
    y: Math.max(-maxY, Math.min(maxY, y)),
  };
}

function updateCursor(event: PointerEvent) {
  if (tool.value === "move" || !pointerInside(event)) {
    cursor.value.visible = false;
    return;
  }
  const canvas = canvasEl.value;
  const wrap = wrapEl.value;
  if (!canvas || !wrap) return;
  const canvasRect = canvas.getBoundingClientRect();
  const wrapRect = wrap.getBoundingClientRect();
  const scale = canvasRect.width / (canvas.width || 1);
  cursor.value = {
    visible: true,
    x: event.clientX - wrapRect.left,
    y: event.clientY - wrapRect.top,
    size: Math.max(4, brushPixels.value * scale),
  };
}

function onPointerUp(event: PointerEvent) {
  if (panning) {
    panning = null;
    releasePointer(event.pointerId);
    return;
  }
  if (!activeStroke) return;
  const stroke = activeStroke;
  activeStroke = null;
  releasePointer(event.pointerId);
  strokes.value = [...strokes.value, stroke];
  refreshMaskState();
}

function onPointerLeave() {
  cursor.value.visible = false;
}

function undo() {
  if (props.busy || !strokes.value.length) return;
  const next = [...strokes.value];
  const last = next.pop();
  if (!last) return;
  strokes.value = next;
  redoStack.value = [...redoStack.value, last];
  redraw();
}

function redo() {
  if (props.busy || !redoStack.value.length) return;
  const next = [...redoStack.value];
  const last = next.pop();
  if (!last) return;
  redoStack.value = next;
  strokes.value = [...strokes.value, last];
  redraw();
}

function exportBinaryMaskDataUrl(): string {
  const canvas = canvasEl.value;
  if (!canvas) return "";
  const output = document.createElement("canvas");
  output.width = canvas.width;
  output.height = canvas.height;
  const ctx = output.getContext("2d");
  if (!ctx) return canvas.toDataURL("image/png");
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, output.width, output.height);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const stroke of strokes.value) {
    const color = stroke.mode === "eraser" ? "#000000" : "#ffffff";
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = stroke.size;
    if (stroke.points.length === 1) {
      ctx.beginPath();
      ctx.arc(stroke.points[0].x, stroke.points[0].y, stroke.size / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
      for (let index = 1; index < stroke.points.length; index += 1) {
        ctx.lineTo(stroke.points[index].x, stroke.points[index].y);
      }
      ctx.stroke();
    }
  }
  return output.toDataURL("image/png");
}

function submit() {
  if (!hasMask.value || props.busy) return;
  const canvas = canvasEl.value;
  if (!canvas) return;
  emit("submit", {
    maskDataUrl:
      props.maskFormat === "binary"
        ? exportBinaryMaskDataUrl()
        : canvas.toDataURL("image/png"),
    prompt: prompt.value.trim(),
  });
}

function onKeydown(event: KeyboardEvent) {
  if (!props.visible) return;
  const target = event.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === "TEXTAREA" ||
      target.tagName === "INPUT" ||
      target.isContentEditable)
  ) {
    return;
  }
  const mod = event.ctrlKey || event.metaKey;
  if (!mod) return;
  if (event.key.toLowerCase() === "z") {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
  } else if (event.key.toLowerCase() === "y") {
    event.preventDefault();
    redo();
  }
}

watch(
  () => props.visible,
  (value) => {
    if (!value) {
      cursor.value.visible = false;
      return;
    }
    prompt.value = "";
    tool.value = "brush";
    zoom.value = 1;
    offset.value = { x: 0, y: 0 };
    const width = Number(props.imageWidth) || 0;
    const height = Number(props.imageHeight) || 0;
    natural.value = width > 0 && height > 0 ? { width, height } : { width: 0, height: 0 };
    strokes.value = [];
    redoStack.value = [];
    hasMask.value = false;
    void nextTick(() => {
      if (natural.value.width) resetCanvas();
      observeStage();
    });
  },
);

watch(
  () => [props.imageWidth, props.imageHeight],
  ([width, height]) => {
    if (!props.visible || natural.value.width) return;
    if (Number(width) > 0 && Number(height) > 0) {
      natural.value = { width: Number(width), height: Number(height) };
      void nextTick(() => {
        resetCanvas();
        measureStage();
      });
    }
  },
);

onMounted(() => {
  document.addEventListener("keydown", onKeydown);
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(measureStage);
  }
  observeStage();
});

onBeforeUnmount(() => {
  document.removeEventListener("keydown", onKeydown);
  resizeObserver?.disconnect();
  resizeObserver = null;
});
</script>

<style scoped>
.iw-inpaint-dialog :deep(.l-dialog__body) {
  padding: 0;
}

.iw-inpaint-dialog :deep(.l-dialog) {
  overflow: hidden;
}

.inpaint-shell {
  display: flex;
  flex-direction: column;
  height: min(72vh, 720px);
  min-height: 420px;
  background: var(--gd-color-surface, #fff);
}

.inpaint-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: #141517;
  touch-action: none;
  user-select: none;
}

.inpaint-wrap {
  position: relative;
  flex: none;
  cursor: crosshair;
  touch-action: none;
}

.inpaint-wrap.is-moving {
  cursor: grab;
}

.inpaint-wrap.is-moving:active {
  cursor: grabbing;
}

.inpaint-image {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: fill;
  user-select: none;
  -webkit-user-drag: none;
  pointer-events: none;
}

.inpaint-mask {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0.62;
  pointer-events: none;
}

.inpaint-cursor {
  position: absolute;
  border: 1.5px solid rgba(255, 255, 255, 0.92);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.5);
  border-radius: 50%;
  transform: translate(-50%, -50%);
  pointer-events: none;
}

.inpaint-loading {
  color: rgba(255, 255, 255, 0.62);
  font-size: 13px;
}

.inpaint-tools {
  position: absolute;
  left: 16px;
  bottom: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: rgba(255, 255, 255, 0.92);
}

.inpaint-size {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 34px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  background: rgba(30, 31, 34, 0.92);
  backdrop-filter: blur(10px);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
}

.inpaint-size-icon {
  width: 14px;
  height: 14px;
  opacity: 0.72;
  flex: none;
}

.inpaint-size-icon.is-large {
  width: 20px;
  height: 20px;
}

.inpaint-range {
  width: 168px;
  accent-color: #a78bfa;
  cursor: pointer;
}

.inpaint-tool-row {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  background: rgba(30, 31, 34, 0.92);
  backdrop-filter: blur(10px);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
}

.inpaint-tool {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: rgba(255, 255, 255, 0.78);
  cursor: pointer;
}

.inpaint-tool svg {
  width: 17px;
  height: 17px;
}

.inpaint-tool:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
}

.inpaint-tool.active {
  background: rgba(255, 255, 255, 0.16);
  color: #fff;
}

.inpaint-tool:disabled {
  opacity: 0.32;
  cursor: not-allowed;
}

.inpaint-tool-divider {
  width: 1px;
  height: 18px;
  margin: 0 3px;
  background: rgba(255, 255, 255, 0.12);
}

.inpaint-zoom {
  position: absolute;
  right: 16px;
  bottom: 16px;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  background: rgba(30, 31, 34, 0.92);
  backdrop-filter: blur(10px);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
}

.inpaint-zoom-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: rgba(255, 255, 255, 0.78);
  cursor: pointer;
}

.inpaint-zoom-btn svg {
  width: 15px;
  height: 15px;
}

.inpaint-zoom-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
}

.inpaint-zoom-btn:disabled {
  opacity: 0.32;
  cursor: not-allowed;
}

.inpaint-zoom-value {
  min-width: 52px;
  height: 30px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: rgba(255, 255, 255, 0.9);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.inpaint-zoom-value:hover {
  background: rgba(255, 255, 255, 0.08);
}

.inpaint-compose {
  flex: none;
  padding: 12px 16px 14px;
  border-top: 1px solid var(--gd-color-border, #e8e8e8);
  background: var(--gd-color-surface, #fff);
}

.inpaint-prompt {
  display: block;
  width: 100%;
  min-height: 58px;
  max-height: 120px;
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px solid var(--gd-color-border, #e8e8e8);
  background: var(--gd-color-surface-subtle, #f7f7f8);
  color: var(--gd-color-text, #242424);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  resize: vertical;
  outline: none;
}

.inpaint-prompt:focus {
  border-color: var(--gd-color-primary, #e45c91);
}

.inpaint-prompt:disabled {
  opacity: 0.6;
}

.inpaint-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 10px;
}

.inpaint-hint {
  color: var(--gd-color-text-gray, #888);
  font-size: 12px;
}

.inpaint-apply {
  min-width: 76px;
}
</style>
