<template>
  <canvas ref="canvas" class="particle-field" aria-hidden="true"></canvas>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

const canvas = ref<HTMLCanvasElement | null>(null);
const COLS = 26;
const ROWS = 18;
const SPAN = COLS + ROWS - 2;

let ctx: CanvasRenderingContext2D | null = null;
let width = 0;
let height = 0;
let raf = 0;
let running = false;
let visible = true;
let stopped = false;
let observer: ResizeObserver | null = null;
let intersection: IntersectionObserver | null = null;
let color = "rgb(247, 127, 160)";

const reduced =
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const start = performance.now() - 900;

function resolveColor(): string {
  const probe = document.createElement("span");
  probe.style.color = "var(--gd-color-primary, #f77fa0)";
  probe.style.display = "none";
  document.body.appendChild(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return value || "rgb(247, 127, 160)";
}

function resize() {
  const el = canvas.value;
  if (!el || !ctx) return;
  const rect = el.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  width = Math.max(1, rect.width);
  height = Math.max(1, rect.height);
  el.width = Math.round(width * dpr);
  el.height = Math.round(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function draw(now: number) {
  if (!ctx) return;
  ctx.clearRect(0, 0, width, height);
  const time = stopped ? 0 : (now - start) / 1000;
  const padX = 8;
  const padY = 6;
  const stepX = (width - padX * 2) / (COLS - 1);
  const stepY = (height - padY * 2) / (ROWS - 1);
  ctx.fillStyle = color;
  for (let y = 0; y < ROWS; y += 1) {
    for (let x = 0; x < COLS; x += 1) {
      const diagonal = (x + y) / SPAN;
      const wave = Math.pow(
        Math.max(0, Math.sin(diagonal * Math.PI * 2 - time * 2.1)),
        10,
      );
      ctx.globalAlpha = 0.13 + wave * 0.78;
      ctx.beginPath();
      ctx.arc(padX + x * stepX, padY + y * stepY, 1.05 + wave * 0.55, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

function frame(now: number) {
  raf = 0;
  draw(now);
  if (!stopped && visible && !reduced) raf = requestAnimationFrame(frame);
}

function startLoop() {
  if (running || stopped || !visible || reduced) return;
  running = true;
  raf = requestAnimationFrame((now) => {
    running = false;
    frame(now);
  });
}

function stopLoop() {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  running = false;
}

onMounted(() => {
  const el = canvas.value;
  if (!el) return;
  ctx = el.getContext("2d");
  if (!ctx) return;
  color = resolveColor();
  resize();
  draw(performance.now());
  startLoop();

  if ("ResizeObserver" in window) {
    observer = new ResizeObserver(() => {
      resize();
      if (!raf) draw(performance.now());
    });
    observer.observe(el);
  }
  if ("IntersectionObserver" in window) {
    intersection = new IntersectionObserver(
      (entries) => {
        visible = entries[0]?.isIntersecting ?? true;
        if (visible) startLoop();
        else stopLoop();
      },
      { threshold: 0.01 },
    );
    intersection.observe(el);
  }
});

onBeforeUnmount(() => {
  stopped = true;
  stopLoop();
  observer?.disconnect();
  intersection?.disconnect();
  observer = null;
  intersection = null;
  ctx = null;
});
</script>

<style scoped>
.particle-field {
  position: absolute;
  left: 20px;
  top: 20px;
  width: calc(100% - 40px);
  height: calc(100% - 68px);
  display: block;
}
</style>
