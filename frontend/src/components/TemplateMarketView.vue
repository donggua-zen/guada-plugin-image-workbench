<template>
  <section class="gallery-view iw-tpl-view">
    <div class="iw-tpl-inner">
    <header>
      <div>
        <h2>
          模板市场
          <span v-if="templates.length" class="gallery-heading-count">· {{ templates.length }}</span>
        </h2>
        <p>挑一个提示词模板，填好变量、传参考图即可开始创作。</p>
      </div>
      <div class="gallery-tools">
        <label class="iw-tpl-search">
          <GdInput
            :model-value="query"
            placeholder="搜索模板…"
            clearable
            size="small"
            aria-label="搜索模板"
            @update:model-value="(value: string) => (query = String(value || ''))"
          >
            <template #prefix>
              <Search20Regular class="iw-tpl-search-icon" />
            </template>
          </GdInput>
        </label>
        <GdButton size="small" :loading="loading" @click="load(true)">
          <span class="iw-tpl-btn-content"><ArrowSync20Regular /> 刷新</span>
        </GdButton>
      </div>
    </header>

    <!-- 标签筛选 chips（单选；一张图可带多个标签，但一次只按一个标签筛；
         再点一次取消回到「全部」）：与宿主插件页 .plugins-chip 同款简约样式 -->
    <div v-if="tagChips.length" class="iw-tpl-chips" role="group" aria-label="按标签筛选">
      <button
        type="button"
        class="iw-tpl-chip"
        :class="{ 'is-active': activeTag === '' }"
        :aria-pressed="activeTag === ''"
        @click="activeTag = ''"
      >
        {{ lang === "en" ? "All" : "全部" }}<span class="iw-tpl-chip__count">{{ templates.length }}</span>
      </button>
      <button
        v-for="chip in tagChips"
        :key="chip.key"
        type="button"
        class="iw-tpl-chip"
        :class="{ 'is-active': activeTag === chip.key }"
        :aria-pressed="activeTag === chip.key"
        @click="toggleTag(chip.key)"
      >
        {{ chip.label }}<span class="iw-tpl-chip__count">{{ chip.count }}</span>
      </button>
    </div>

    <p v-if="notice" class="iw-tpl-notice">{{ notice }}</p>

    <div v-if="loading && !templates.length" class="gallery-empty">正在读取模板市场…</div>

    <div v-else-if="!templates.length" class="gallery-empty">
      {{ error ? `模板市场暂时不可用：${error}` : '模板市场里还没有模板。' }}
    </div>

    <div v-else-if="!filtered.length" class="gallery-empty">没有匹配的模板。</div>

    <div v-else class="tpl-grid">
      <article
        v-for="tpl in filtered"
        :key="tpl.id"
        class="tpl-card"
        role="button"
        tabindex="0"
        :aria-label="`查看模板：${titleOf(tpl)}`"
        @click="openDetail(tpl)"
        @keydown.enter="openDetail(tpl)"
      >
        <div class="tpl-thumb">
          <img
            :src="api.templateImageUrl(tpl.id)"
            :alt="titleOf(tpl)"
            loading="lazy"
          />
          <div class="tpl-top">
            <span class="tpl-pill">{{ lang === "en" ? "Template" : "模板" }}</span>
            <span v-if="tpl.recommended_model" class="tpl-pill tpl-pill-model">
              {{ tpl.recommended_model }}
            </span>
            <span v-if="tpl.license" class="tpl-badge" :title="`授权：${tpl.license}`">
              {{ tpl.license === "CC0-1.0" ? "CC0" : tpl.license }}
            </span>
          </div>
          <div class="tpl-bottom">
            <span class="tpl-author">
              <span class="tpl-avatar">{{ authorInitial(tpl) }}</span>
              <span class="tpl-author-name">{{ authorOf(tpl) }}</span>
            </span>
            <span class="tpl-stats">
              <span v-if="tpl.ref_count">{{ lang === "en" ? `Ref ${tpl.ref_count}` : `参考图 ${tpl.ref_count}` }}</span>
              <span v-if="tpl.variables.length">{{ lang === "en" ? `Var ${tpl.variables.length}` : `变量 ${tpl.variables.length}` }}</span>
            </span>
          </div>
        </div>
        <div class="tpl-title" :title="titleOf(tpl)">
          {{ titleOf(tpl) }}
        </div>
        <div
          v-if="subtitleOf(tpl)"
          class="tpl-sub"
          :title="subtitleOf(tpl)"
        >
          {{ subtitleOf(tpl) }}
        </div>
      </article>
    </div>

    <div v-if="templates.length" class="gallery-note iw-tpl-footer">
      <span v-if="fetchedAtText">更新于 {{ fetchedAtText }}</span>
      <span v-else>&nbsp;</span>
      <span>共 {{ filtered.length }} / {{ templates.length }} 条</span>
    </div>
    </div>

    <!-- 模板详情（大图弹窗）：Teleport 到 body，避免被滚动容器/层叠上下文裁剪或遮挡 -->
    <Teleport to="body">
    <div
      v-if="detailOpen && activeTemplate"
      class="tpl-modal"
      role="dialog"
      aria-modal="true"
      :aria-label="detailTitle"
    >
      <div class="tpl-modal-backdrop" @click="closeDetail"></div>
      <div class="tpl-modal-panel">
        <div class="tpl-modal-media">
          <ZoomableImage
            :key="activeTemplate.id"
            :src="api.templateImageUrl(activeTemplate.id)"
            :alt="activeTemplate.title_zh || activeTemplate.title_en || '模板示例图'"
          />
        </div>
        <div class="tpl-modal-side">
          <button type="button" class="tpl-modal-close" aria-label="关闭" @click="closeDetail">
            ×
          </button>
          <div class="tpl-modal-body">
            <h2 class="tpl-modal-title">
              {{ activeTemplate.title_zh || activeTemplate.title_en || activeTemplate.id }}
            </h2>
            <div
              v-if="activeTemplate.title_en && activeTemplate.title_en !== activeTemplate.title_zh"
              class="tpl-modal-en"
            >
              {{ activeTemplate.title_en }}
            </div>
            <div class="tpl-modal-meta">
              <span v-if="activeTemplate.recommended_model" class="tpl-modal-tag">
                {{ activeTemplate.recommended_model }}
              </span>
              <span v-if="activeTemplate.license" class="tpl-modal-tag">
                {{ activeTemplate.license }}
              </span>
            </div>

            <div class="tpl-modal-label">提示词</div>
            <template v-if="!editing">
              <div
                class="tpl-modal-prompt"
                :class="{ 'is-open': promptExpanded }"
                v-html="highlightedPrompt"
              ></div>
              <button
                v-if="promptLong && !promptExpanded"
                type="button"
                class="tpl-modal-more"
                @click="promptExpanded = true"
              >
                展开更多
              </button>
              <button
                v-if="promptLong && promptExpanded"
                type="button"
                class="tpl-modal-more"
                @click="promptExpanded = false"
              >
                收起
              </button>
            </template>
            <textarea
              v-else
              v-model="editedPrompt"
              class="tpl-modal-textarea"
              rows="12"
              aria-label="编辑提示词"
            ></textarea>

            <template v-if="activeTemplate.variables.length">
              <div class="tpl-modal-label">文本变量</div>
              <div class="tpl-modal-vars">
                <label v-for="v in activeTemplate.variables" :key="v.name" class="tpl-modal-var">
                  <span class="tpl-modal-var-name">{{ '{' + '@' + v.name + '}' }}</span>
                  <input
                    class="tpl-modal-input"
                    :value="varValues[v.name] ?? ''"
                    :placeholder="v.default || v.name"
                    @input="onVarInput(v.name, $event)"
                  />
                </label>
              </div>
            </template>

            <template v-if="activeTemplate.ref_count > 0">
              <div class="tpl-modal-label">
                推荐参考图
                <span v-if="maxReferences > 0 && activeTemplate.ref_count > maxReferences" class="tpl-modal-warn">
                  当前模型最多支持 {{ maxReferences }} 张
                </span>
              </div>
              <div class="tpl-ref-grid">
                <div
                  v-for="slot in activeTemplate.ref_count"
                  :key="slot"
                  class="tpl-ref-tile"
                  :class="{ 'is-filled': Boolean(refs[slot - 1]) }"
                >
                  <template v-if="refs[slot - 1]">
                    <img :src="refs[slot - 1].url" :alt="`参考图 ${slot}`" />
                    <button
                      type="button"
                      class="tpl-ref-remove"
                      :aria-label="`移除参考图 ${slot}`"
                      @click="removeRef(slot - 1)"
                    >
                      ×
                    </button>
                    <span class="tpl-ref-tag">参考图{{ slot }}</span>
                  </template>
                  <button
                    v-else
                    type="button"
                    class="tpl-ref-add"
                    :disabled="uploading"
                    :aria-label="`上传参考图 ${slot}`"
                    @click="pickRef(slot - 1)"
                  >
                    ＋
                  </button>
                </div>
              </div>
            </template>

            <p v-if="detailError" class="tpl-modal-error">{{ detailError }}</p>
          </div>
          <div class="tpl-modal-foot">
            <button
              type="button"
              class="tpl-btn tpl-btn-primary"
              :disabled="uploading"
              @click="useActiveTemplate"
            >
              {{ uploading ? '上传中…' : '使用此风格' }}
            </button>
            <button type="button" class="tpl-btn tpl-btn-plain" @click="toggleEdit">
              {{ editing ? '完成编辑' : '编辑' }}
            </button>
          </div>
        </div>
      </div>
    </div>
    </Teleport>

    <input
      ref="fileInput"
      type="file"
      accept="image/*"
      class="iw-tpl-file"
      @change="onFilePicked"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { ArrowSync20Regular, Search20Regular } from "@vicons/fluent";
import ZoomableImage from "./ZoomableImage.vue";
import type { WorkbenchApi } from "../api";
import type { ReferenceImage, TemplateItem, TemplateLabels } from "../types";

const props = defineProps<{
  api: WorkbenchApi;
  /** 当前选中模型能接受的最大参考图数量（0 = 未知/不限制） */
  maxReferences?: number;
}>();

const emit = defineEmits<{
  use: [payload: { prompt: string; references: ReferenceImage[]; title: string }];
}>();

const templates = ref<TemplateItem[]>([]);
/** index.json 顶部的标签文案表（category / style 的 zh/en） */
const templateLabels = ref<TemplateLabels | null>(null);
const loading = ref(false);
const error = ref("");
const stale = ref(false);
const fetchedAt = ref<number | null>(null);
const query = ref("");
/** 当前选中的标签（单选，`组:key`）；空串 = 全部 */
const activeTag = ref("");
/** 界面语言：优先跟随宿主 locale（zh-CN / en-US…），取不到时按中文 */
const lang = ref<"zh" | "en">("zh");

const detailOpen = ref(false);
const activeTemplate = ref<TemplateItem | null>(null);
const varValues = ref<Record<string, string>>({});
const refs = ref<ReferenceImage[]>([]);
const refSlot = ref(-1);
const uploading = ref(false);
const detailError = ref("");
const fileInput = ref<HTMLInputElement | null>(null);
/** 详情弹窗里的「展开更多」与「编辑」状态 */
const promptExpanded = ref(false);
const editing = ref(false);
const editedPrompt = ref<string | null>(null);

const maxReferences = computed(() => Number(props.maxReferences) || 0);

const notice = computed(() => {
  if (error.value && templates.value.length) {
    return stale.value
      ? `模板市场拉取失败，当前显示的是本地缓存：${error.value}`
      : `模板市场拉取失败：${error.value}`;
  }
  if (error.value && !templates.value.length) return "";
  if (stale.value) return "当前显示的是本地缓存（网络拉取失败）。";
  return "";
});

/** 界面语言：优先跟随宿主（localStorage 的 app-language / <html lang>），取不到时按中文 */
function detectLang(): "zh" | "en" {
  try {
    const saved = typeof localStorage !== "undefined" ? localStorage.getItem("app-language") : "";
    if (saved) return saved.toLowerCase().startsWith("en") ? "en" : "zh";
    const html = typeof document !== "undefined" ? document.documentElement.lang : "";
    if (html && html.toLowerCase().startsWith("en")) return "en";
  } catch {
    /* ignore */
  }
  return "zh";
}

/** 标签文案：模板上只存 key，按界面语言从 index.json 的 labels 取 zh/en；取不到回退到 key */
function labelOf(group: "category" | "style", key: string): string {
  const entry = templateLabels.value?.[group]?.[key];
  if (!entry) return key;
  return lang.value === "en" ? entry.en || entry.zh || key : entry.zh || entry.en || key;
}

/** 当前语言的标题 / 另一种语言的副标题 */
function titleOf(tpl: TemplateItem): string {
  return lang.value === "en" ? tpl.title_en || tpl.title_zh || tpl.id : tpl.title_zh || tpl.title_en || tpl.id;
}
function subtitleOf(tpl: TemplateItem): string {
  const other = lang.value === "en" ? tpl.title_zh : tpl.title_en;
  return other && other !== titleOf(tpl) ? other : "";
}

/** 一条模板身上的全部标签（category + styles），用 `组:key` 形式保证两组之间不撞名 */
function tagsOf(tpl: TemplateItem): string[] {
  const out: string[] = [];
  if (tpl.category) out.push(`category:${tpl.category}`);
  for (const s of tpl.styles || []) out.push(`style:${s}`);
  return out;
}

/**
 * 标签 chips：类型和风格不区分，合并成一组，按数量降序。
 * 一张图可以同时命中多个标签，所以各标签计数之和会大于总数——这是预期行为。
 * 「其他」是兜底类，不论数量多少都排在最后，不参与排序。
 */
const OTHER_TAG = "category:other";

const tagChips = computed(() => {
  const counts = new Map<string, number>();
  for (const tpl of templates.value) {
    for (const tag of tagsOf(tpl)) counts.set(tag, (counts.get(tag) || 0) + 1);
  }
  const entries = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const main = entries.filter(([key]) => key !== OTHER_TAG);
  const other = entries.filter(([key]) => key === OTHER_TAG);
  return [...main, ...other].map(([key, count]) => {
    const [group, name] = key.split(":");
    return { key, count, label: labelOf(group as "category" | "style", name) };
  });
});

/** 当前选中的标签（单选）；空串 = 全部 */
function toggleTag(key: string) {
  activeTag.value = activeTag.value === key ? "" : key;
}

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  const active = activeTag.value;
  return templates.value.filter((tpl) => {
    if (active && !tagsOf(tpl).includes(active)) return false;
    if (!q) return true;
    const tagLabels = tagsOf(tpl)
      .map((t) => {
        const [group, name] = t.split(":");
        return labelOf(group as "category" | "style", name);
      })
      .join(" ");
    return (
      titleOf(tpl).toLowerCase().includes(q) ||
      subtitleOf(tpl).toLowerCase().includes(q) ||
      tpl.prompt.toLowerCase().includes(q) ||
      tpl.id.toLowerCase().includes(q) ||
      tagLabels.toLowerCase().includes(q)
    );
  });
});

const detailTitle = computed(() => {
  const tpl = activeTemplate.value;
  if (!tpl) return "模板详情";
  return tpl.title_zh || tpl.title_en || tpl.id;
});

/** 从 source_url 里取出作者（github owner），没有就显示「模板库」 */
function authorOf(tpl: TemplateItem): string {
  const m = /^https?:\/\/(?:www\.)?github\.com\/([^/]+)/i.exec(tpl.source_url || "");
  return m ? `@${m[1]}` : "模板库";
}

function authorInitial(tpl: TemplateItem): string {
  const name = authorOf(tpl);
  return name === "模板库" ? "模" : name.replace(/^@/, "").slice(0, 1).toUpperCase() || "?";
}

/** 当前生效的原始提示词（编辑后取 editedPrompt） */
const effectivePrompt = computed(() => {
  const tpl = activeTemplate.value;
  if (!tpl) return "";
  return editedPrompt.value !== null ? editedPrompt.value : tpl.prompt || "";
});

const promptLong = computed(() => effectivePrompt.value.length > 90);

const highlightedPrompt = computed(() => {
  const text = effectivePrompt.value;
  const escaped = text.replace(/[&<>"']/g, (ch) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] as string,
  );
  return escaped.replace(/\{@([a-z0-9_]+)\}/g, (whole, name: string) => {
    const cls = /^refpic\d+$/.test(name) ? "iw-tpl-ph-ref" : "iw-tpl-ph-var";
    return `<mark class="${cls}">${whole}</mark>`;
  });
});

const fetchedAtText = computed(() => {
  if (!fetchedAt.value) return "";
  const d = new Date(fetchedAt.value);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes(),
  ).padStart(2, "0")}`;
});

async function load(refresh = false) {
  if (loading.value) return;
  loading.value = true;
  try {
    const data = await props.api.listTemplates({ refresh });
    templates.value = Array.isArray(data?.templates) ? data.templates : [];
    templateLabels.value = data?.labels ?? null;
    error.value = data?.error ? String(data.error) : "";
    stale.value = data?.stale === true;
    fetchedAt.value = data?.fetchedAt ?? null;
  } catch (err: any) {
    error.value = err?.message ? String(err.message) : String(err);
  } finally {
    loading.value = false;
  }
}

function openDetail(tpl: TemplateItem) {
  activeTemplate.value = tpl;
  varValues.value = {};
  for (const v of tpl.variables) varValues.value[v.name] = v.default || "";
  refs.value = [];
  detailError.value = "";
  promptExpanded.value = false;
  editing.value = false;
  editedPrompt.value = null;
  detailOpen.value = true;
}

function closeDetail() {
  detailOpen.value = false;
  activeTemplate.value = null;
  refs.value = [];
  detailError.value = "";
  promptExpanded.value = false;
  editing.value = false;
  editedPrompt.value = null;
}

function toggleEdit() {
  if (!activeTemplate.value) return;
  if (!editing.value) {
    editedPrompt.value = effectivePrompt.value;
    editing.value = true;
  } else {
    editing.value = false;
  }
}

function onVarInput(name: string, event: Event) {
  const value = (event.target as HTMLInputElement).value;
  varValues.value = { ...varValues.value, [name]: value };
}

function pickRef(slot: number) {
  refSlot.value = slot;
  fileInput.value?.click();
}

function removeRef(index: number) {
  refs.value = refs.value.filter((_, i) => i !== index);
}

async function onFilePicked(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  uploading.value = true;
  detailError.value = "";
  try {
    const uploaded = await props.api.upload(file);
    const next: ReferenceImage = {
      id: uploaded.id,
      url: props.api.url(uploaded.urlPath),
      mediaType: uploaded.mediaType,
      width: uploaded.width,
      height: uploaded.height,
    };
    const slot = refSlot.value >= 0 ? refSlot.value : refs.value.length;
    const list = [...refs.value];
    list[slot] = next;
    refs.value = list;
  } catch (err: any) {
    detailError.value = err?.message ? String(err.message) : "参考图上传失败";
  } finally {
    uploading.value = false;
    refSlot.value = -1;
  }
}

/** 把 prompt 里的占位替换成最终文本：{@refpicN} → 参考图N；{@name} → 变量值 */
function composePrompt(tpl: TemplateItem, source: string): string {
  const values = varValues.value || {};
  return String(source || "")
    .replace(/\{@refpic(\d+)\}/g, (_whole, n: string) => `参考图${n}`)
    .replace(/\{@([a-z0-9_]+)\}/g, (whole, name: string) => {
      if (/^refpic\d+$/.test(name)) return whole;
      const v = values[name];
      const variable = (tpl.variables || []).find((x) => x.name === name);
      const value = v !== undefined && String(v).trim() !== "" ? String(v) : variable?.default || "";
      return value || whole;
    });
}

function useActiveTemplate() {
  const tpl = activeTemplate.value;
  if (!tpl) return;
  if (uploading.value) return;
  const prompt = composePrompt(tpl, effectivePrompt.value);
  const references = refs.value.filter(Boolean).slice(0, Math.max(0, tpl.ref_count));
  closeDetail();
  emit("use", { prompt, references, title: tpl.title_zh || tpl.title_en || tpl.id });
}

function onModalKeydown(event: KeyboardEvent) {
  if (!detailOpen.value) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeDetail();
  }
}

onMounted(() => {
  lang.value = detectLang();
  void load(false);
  window.addEventListener("keydown", onModalKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onModalKeydown);
});
</script>

<style scoped>
/* 滚动容器（.gallery-view）保持满宽，滚动条贴在面板最右侧；只把内容区限宽居中。
   上下内边距挪到内层 .iw-tpl-inner：否则 sticky 的 top:0 只能贴到 padding 下沿，
   想贴到容器顶边就得用负 top + 大 padding 的 hack（会多出一条空白）。 */
.gallery-view.iw-tpl-view {
  display: block;
  padding-top: 0;
  padding-bottom: 0;
}

.iw-tpl-inner {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 1400px;
  margin: 0 auto;
  padding: 28px 0;
  box-sizing: border-box;
}

.iw-tpl-inner > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 15px;
  margin-bottom: 0;
}

@media (max-width: 980px) {
  .iw-tpl-inner > header {
    align-items: flex-start;
    flex-direction: column;
  }
}

/* ── 卡片网格（参考图库/模型站风格）── */
.tpl-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(196px, 1fr));
  gap: 18px 14px;
  /* chips 的下边距收到与上边距一致（13px），剩下的 9px 由网格上边距补足，总间距维持 22px */
  margin-top: 9px;
}

.tpl-card {
  cursor: pointer;
  outline: none;
  min-width: 0;
}

.tpl-card:focus-visible .tpl-thumb {
  box-shadow: 0 0 0 2px var(--gd-color-primary, #4c6ef5);
}

.tpl-thumb {
  position: relative;
  border-radius: 12px;
  overflow: hidden;
  aspect-ratio: 4 / 5;
  background: var(--gd-color-surface-subtle, #f2f2f5);
  box-shadow: 0 2px 10px rgba(15, 20, 35, 0.08);
}

.tpl-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: transform 0.25s ease;
}

.tpl-card:hover .tpl-thumb img {
  transform: scale(1.03);
}

.tpl-top {
  position: absolute;
  left: 8px;
  right: 8px;
  top: 8px;
  display: flex;
  align-items: center;
  gap: 4px;
  pointer-events: none;
}

.tpl-pill {
  font-size: 10px;
  line-height: 16px;
  padding: 1px 6px;
  border-radius: 5px;
  /* 不用 backdrop-filter：滚动时浏览器要逐帧重新采样下方图片做模糊，
     和图片层的重绘节奏对不上，标签会「慢半拍」/闪烁。半透明底已足够保证可读性。 */
  background: rgba(17, 17, 22, 0.72);
  color: #fff;
  max-width: 55%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tpl-pill-model {
  background: rgba(17, 17, 22, 0.5);
}

.tpl-badge {
  margin-left: auto;
  font-size: 10px;
  line-height: 16px;
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(255, 255, 255, 0.92);
  color: #333;
  white-space: nowrap;
}

.tpl-bottom {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 26px 8px 7px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 10.5px;
  color: #fff;
  background: linear-gradient(to top, rgba(0, 0, 0, 0.55), rgba(0, 0, 0, 0));
}

.tpl-author {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.tpl-avatar {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.92);
  color: #333;
  display: grid;
  place-items: center;
  font-size: 9px;
  flex: none;
}

.tpl-author-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tpl-stats {
  display: flex;
  gap: 8px;
  flex: none;
  opacity: 0.92;
}

.tpl-title {
  margin-top: 8px;
  font-size: 12px;
  font-weight: 600;
  color: var(--gd-color-text-1, #2b2b33);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tpl-sub {
  margin-top: 2px;
  font-size: 10.5px;
  color: var(--gd-color-text-3, #9a9aa8);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

@media (max-width: 700px) {
  .tpl-grid {
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 14px 10px;
  }
}

.iw-tpl-btn-content {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.iw-tpl-btn-content > svg {
  width: 14px;
  height: 14px;
}

/* 搜索框：图标走 GdInput 的 prefix 插槽放进输入框内部，不再外挂 */
.iw-tpl-search {
  display: block;
  width: 220px;
}

.iw-tpl-search :deep(.gd-input__prefix) {
  color: var(--gd-color-text-gray, #8a8a95);
}

.iw-tpl-search-icon {
  width: 14px;
  height: 14px;
}

/* 类型筛选 chips：与宿主插件页 .plugins-chip 同款简约样式（无边框、透明底、选中浅灰底） */
.iw-tpl-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  /* 吸顶：top:0 贴滚动容器顶边（容器上下 padding 已挪到 .iw-tpl-inner）；
     底色与内容区一致（--gd-color-bg）。与下方卡片的 22px 间距用 padding-bottom
     而不是 margin-bottom：margin 是透明的，卡片滚到吸顶条下面时会从那条缝里露出来。 */
  position: sticky;
  top: 0;
  z-index: 5;
  /* 左右各外扩 16px（负 margin + 等量 padding，内容位置不变）：
     卡片的 box-shadow 会向左右溢出约 10px，不外扩的话阴影会从吸顶条两侧露出来。
     与标题的间距由本条的 padding-top 承担（标题 margin-bottom 已归零），尺寸减半：26px → 13px；
     下边距与上边距取同一尺寸（13px），剩下的间距由下方 .tpl-grid 的 margin-top 补足（维持总间距 22px）。 */
  margin: 0 -16px;
  padding: 13px 16px;
  background: var(--gd-color-bg, #fff);
}

.iw-tpl-chip {
  padding: 4px 12px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  font-size: 13px;
  line-height: 18px;
  color: var(--gd-color-text-gray, #8a8a95);
  cursor: pointer;
  transition: background-color 0.15s, color 0.15s;
}

.iw-tpl-chip:hover {
  background: var(--gd-color-surface-subtle-hover, #f2f2f5);
  color: var(--gd-color-text, #333);
}

.iw-tpl-chip.is-active {
  background: var(--gd-color-sidebar-bg-active, #ececf0);
  color: var(--gd-color-text, #333);
}

.iw-tpl-chip__count {
  margin-left: 4px;
  font-size: 11px;
  color: var(--gd-color-text-disabled, #b5b5c0);
}

.iw-tpl-notice {
  margin: 0 0 14px;
  padding: 8px 10px;
  border-radius: 7px;
  background: #fdf3e4;
  color: #97610a;
  font-size: 11px;
}

.iw-tpl-footer {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}

/* ── 详情大图弹窗（左图右文）── */
.tpl-modal {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
}

.tpl-modal-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(15, 18, 28, 0.55);
  backdrop-filter: blur(2px);
}

.tpl-modal-panel {
  position: relative;
  display: flex;
  width: min(1180px, 94vw);
  height: min(820px, 90vh);
  background: #fff;
  border-radius: 16px;
  overflow: hidden;
  box-shadow: 0 30px 80px rgba(0, 0, 0, 0.35);
}

.tpl-modal-media {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  background: #f1f1f4;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.tpl-modal-side {
  position: relative;
  flex: none;
  width: 380px;
  display: flex;
  flex-direction: column;
  border-left: 1px solid #eee;
  background: #fff;
}

.tpl-modal-close {
  position: absolute;
  right: 10px;
  top: 10px;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 0;
  background: rgba(0, 0, 0, 0.06);
  color: #555;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

.tpl-modal-close:hover {
  background: rgba(0, 0, 0, 0.12);
}

.tpl-modal-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 22px 22px 8px;
}

.tpl-modal-title {
  margin: 0 34px 6px 0;
  font-size: 18px;
  font-weight: 700;
  color: #111;
  line-height: 1.4;
}

.tpl-modal-en {
  font-size: 11.5px;
  color: #9a9aa8;
  margin-bottom: 8px;
}

.tpl-modal-meta {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 4px;
}

.tpl-modal-tag {
  font-size: 10.5px;
  padding: 1px 7px;
  border-radius: 999px;
  background: #f3f4f6;
  color: #6b7280;
}

.tpl-modal-label {
  margin-top: 14px;
  font-size: 12px;
  color: #8b8b96;
  margin-bottom: 6px;
}

.tpl-modal-prompt {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 13px;
  line-height: 1.75;
  color: #2b2b33;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 5;
  overflow: hidden;
}

.tpl-modal-prompt.is-open {
  display: block;
  overflow: auto;
}

.tpl-modal-prompt :deep(mark) {
  padding: 0 3px;
  border-radius: 4px;
}

.tpl-modal-prompt :deep(.iw-tpl-ph-ref) {
  background: #e8f0ff;
  color: #1a5bd7;
}

.tpl-modal-prompt :deep(.iw-tpl-ph-var) {
  background: #f1e9ff;
  color: #6f3bd1;
}

.tpl-modal-more {
  border: 0;
  background: transparent;
  padding: 2px 0;
  color: #8b8b96;
  font-size: 12px;
  cursor: pointer;
}

.tpl-modal-more:hover {
  color: #333;
}

.tpl-modal-textarea {
  width: 100%;
  box-sizing: border-box;
  font: inherit;
  font-size: 12.5px;
  line-height: 1.7;
  border: 1px solid #e2e2e8;
  border-radius: 8px;
  padding: 8px 10px;
  resize: vertical;
  color: #2b2b33;
  outline: none;
}

.tpl-modal-textarea:focus {
  border-color: #b9b9c6;
}

.tpl-modal-vars {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.tpl-modal-var {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
}

.tpl-modal-var-name {
  flex: none;
  width: 116px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  color: #6f3bd1;
}

.tpl-modal-input {
  flex: 1;
  min-width: 0;
  font: inherit;
  font-size: 12px;
  padding: 4px 8px;
  border: 1px solid #e2e2e8;
  border-radius: 6px;
  outline: none;
  color: #333;
}

.tpl-modal-input:focus {
  border-color: #b9b9c6;
}

.tpl-ref-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}

.tpl-ref-tile {
  position: relative;
  aspect-ratio: 1 / 1;
  border-radius: 10px;
  background: #f2f2f4;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.tpl-ref-tile.is-filled {
  background: #e9e9ee;
}

.tpl-ref-add {
  width: 100%;
  height: 100%;
  border: 0;
  background: transparent;
  font-size: 22px;
  color: #8a8a95;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}

.tpl-ref-add:hover {
  background: #e9e9ef;
  color: #555;
}

.tpl-ref-tile img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.tpl-ref-remove {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 0;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

.tpl-ref-tag {
  position: absolute;
  left: 4px;
  bottom: 4px;
  font-size: 9px;
  color: #fff;
  background: rgba(0, 0, 0, 0.5);
  border-radius: 3px;
  padding: 0 3px;
}

.tpl-modal-foot {
  flex: none;
  padding: 14px 22px 20px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tpl-btn {
  width: 100%;
  height: 42px;
  border-radius: 999px;
  border: 0;
  font-size: 13px !important;
  font-weight: 600 !important;
  cursor: pointer;
}

.tpl-btn-primary {
  /* 宿主对 .iw-root button 有 color:inherit / background:transparent 的高特异性规则，这里必须 !important 才压得住 */
  background: #111 !important;
  color: #fff !important;
}

.tpl-btn-primary:hover {
  background: #000 !important;
}

.tpl-btn-primary:disabled {
  opacity: 0.6;
  cursor: default;
}

.tpl-btn-plain {
  background: #f2f2f4 !important;
  color: #222 !important;
}

.tpl-btn-plain:hover {
  background: #e9e9ee !important;
}

.tpl-modal-warn {
  margin-left: 8px;
  color: #b45309;
}

.tpl-modal-error {
  margin: 8px 0 0;
  font-size: 11px;
  color: #c0392b;
}

.iw-tpl-file {
  display: none;
}

@media (max-width: 900px) {
  .tpl-modal-panel {
    flex-direction: column;
    width: 94vw;
    height: 92vh;
  }

  .tpl-modal-media {
    flex: 0 0 42%;
    min-height: 0;
  }

  .tpl-modal-side {
    width: auto;
    border-left: 0;
    border-top: 1px solid #eee;
    flex: 1;
    min-height: 0;
  }
}
</style>
