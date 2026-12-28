<template>
  <div class="iw-root">
    <div class="iw-shell">
      <div class="workspace-tabs">
        <GdTabs
          :model-value="view"
          :tabs="tabs"
          aria-label="图片创作导航"
          @update:model-value="setView"
        />
      </div>

      <div v-if="bootstrapError" class="iw-bootstrap-error" role="alert">
        {{ bootstrapError }}
      </div>

      <div class="iw-body">
        <section
          v-if="view === 'create'"
          class="conversation"
          aria-label="创作工作台"
        >
          <div id="timeline" ref="timelineScroller" class="timeline">
            <div class="timeline-inner">
              <div v-if="creationType === 'image' && hasHiddenRounds" class="round-limit-hint">
                <span>仅显示最近 {{ ROUND_RENDER_LIMIT }} 次创作，更多历史请到图库查看</span>
                <GdButton text size="small" class="workbench-link" @click="setView('gallery')">
                  <span class="workbench-button-content">打开图库<ChevronRight16Regular /></span>
                </GdButton>
              </div>

              <div
                v-if="creationType === 'image' && !rounds.length"
                class="empty-state conversation-empty"
              >
                <div class="empty-symbol">
                  <Image24Regular />
                  <span>✧</span>
                </div>
                <h2>让脑海里的画面，出现在这里</h2>
                <p>写下你的灵感，剩下的交给想象力。<br />也可以从示例提示词开始。</p>
                <GdButton plain size="medium" @click="applyTemplate(inspiration)">
                  <span class="workbench-button-content"><Sparkle20Regular />试试「梦中花园」</span>
                </GdButton>
                <span class="empty-note">支持中文描述 · 可调整画幅与风格</span>
              </div>

              <div
                v-else-if="creationType === 'agent' && !agentThread.messages.length"
                class="empty-state conversation-empty"
              >
                <div class="empty-symbol">
                  <Cube20Regular />
                  <span>✧</span>
                </div>
                <h2>把想法交给 Agent</h2>
                <p>Agent 只带一个生图工具，会理解你的描述并直接生成图片。</p>
                <span class="empty-note">支持参考图 · 可以连续调整画面</span>
              </div>

              <TransitionGroup
                v-if="creationType === 'image'"
                name="round-group"
                tag="div"
                class="round-groups"
              >
                <section
                  v-for="group in roundGroups"
                  :key="group.key"
                  class="rounds"
                  aria-label="生成记录"
                >
                  <h2 class="round-group-label">{{ group.label }}</h2>
                  <TransitionGroup name="round-item" tag="div" class="round-list">
                    <RoundCard
                      v-for="round in group.rounds"
                      :key="round.id"
                      :round="round"
                      :copied="copiedRoundId === round.id"
                      :resolve-url="mediaUrl"
                      :resolve-reference-url="referenceUrl"
                      :can-inpaint="effectiveCapabilities?.mask !== false"
                      @reuse="reuseRound"
                      @retry="retryRound"
                      @copy="copyRoundPrompt"
                      @open-image="openRoundImage"
                      @open-reference="openRoundReference"
                      @inpaint="openInpaint"
                      @retry-batch="retryBatch"
                      @download="downloadItem"
                      @cancel="cancelGeneration"
                      @more="showToast('更多操作（UI 演示）', 'info')"
                      @delete-round="deleteRound"
                      @image-load="followAfterImageLoad"
                    />
                  </TransitionGroup>
                </section>
              </TransitionGroup>

              <AgentThread
                v-else-if="agentThread.messages.length"
                :thread="agentThread"
                :active-turn="agentThread.activeTurn"
                :resolve-url="mediaUrl"
                :reference-url="referenceUrl"
                @open-image="openAgentImages"
                @open-reference="openAgentReference"
                @cancel="cancelAgentTurn"
              />
            </div>
          </div>

          <div class="composer-dock">
            <div
              id="composer"
              ref="composerEl"
              class="composer"
              :class="{ 'has-refs': references.length > 0, dragging }"
              @dragenter.prevent="dragging = true"
              @dragover.prevent="dragging = true"
              @dragleave.prevent="onComposerDragLeave"
              @drop.prevent="onDrop"
            >
              <div id="refStrip" class="ref-strip" aria-label="参考图片列表">
                <template v-if="references.length">
                  <div
                    v-for="(item, index) in references"
                    :key="`${item.id || item.galleryId || 'ref'}-${index}`"
                    class="ref-thumb"
                    title="参考图"
                  >
                    <img :src="item.url" :alt="`参考图 ${index + 1}`" />
                    <button
                      type="button"
                      class="ref-remove"
                      :aria-label="`移除参考图 ${index + 1}`"
                      @click="removeReference(index)"
                    >×</button>
                  </div>
                  <span class="ref-count">{{ references.length }}/{{ maxReferences }}</span>
                </template>
              </div>

              <div
                id="prompt"
                ref="promptInput"
                class="prompt"
                contenteditable="true"
                role="textbox"
                data-editor-handler="true"
                aria-label="描述你的想法"
                :data-placeholder="creationType === 'agent' ? '描述你想让 Agent 生成的图片，Agent 会调用生图工具' : '描述你的想法，用 @ 引用图片'"
                @input="onPromptInput"
                @paste="onPromptPaste"
                @dragenter.prevent.stop="dragging = true"
                @dragover.prevent.stop="dragging = true"
                @drop.prevent.stop="onDrop"
              ></div>

              <div class="toolbar">
                <div class="tools">
                  <input id="fileInput" ref="fileInput" type="file" accept="image/*" multiple hidden @change="onFileChange" />
                  <button id="refBtn" type="button" aria-label="添加参考图" @click="pickReference">
                    <svg class="icon14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"></path><path d="M12 5v14"></path></svg>
                    <span id="refBtnLabel">参考</span>
                  </button>
                  <button
                    id="atBtn"
                    ref="atBtnEl"
                    type="button"
                    class="icon-only at-button"
                    :class="{ open: atOpen }"
                    aria-label="引用参考内容"
                    :aria-expanded="atOpen"
                    @click="toggleAtPanel"
                  >
                    <svg class="icon14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"></circle><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"></path></svg>
                  </button>
                  <button
                    id="typeBtn"
                    ref="typeBtnEl"
                    type="button"
                    class="type-chip"
                    :class="{ open: typeOpen }"
                    :aria-expanded="typeOpen"
                    @click="toggleTypePanel"
                  >
                    <svg class="icon14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"></path><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"></path><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"></path></svg>
                    <span id="typeLabel">{{ creationTypeLabel }}</span>
                    <svg class="icon12 chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"></path></svg>
                  </button>
                  <button
                    id="modelBtn"
                    ref="modelBtnEl"
                    type="button"
                    class="model"
                    :class="{ open: creationType === 'agent' ? agentModelOpen : paramsOpen }"
                    :aria-expanded="creationType === 'agent' ? agentModelOpen : paramsOpen"
                    @click="toggleModelPanel"
                  >
                    <svg class="icon14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"></path><path d="m3.3 7 8.7 5 8.7-5"></path><path d="M12 22V12"></path></svg>
                    <span>模型：<span id="modelLabel">{{ creationType === 'agent' ? agentModelLabel : modelChipLabel }}</span></span>
                    <span v-if="creationType === 'image'" class="composer-params">{{ ratio }} {{ resolution }} × {{ count }}</span>
                    <svg class="icon12 chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"></path></svg>
                  </button>
                </div>

                <div class="actions">
                  <button
                    v-if="creationType === 'image' && prompt.trim()"
                    id="clearPromptBtn"
                    type="button"
                    class="optimize clear-prompt"
                    aria-label="清空提示词"
                    title="清空提示词"
                    @click="clearPrompt"
                  >
                    <svg class="icon14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 5.5h13"></path><path d="M7.5 5.5V4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5"></path><path d="m5.5 5.5.7 10a1 1 0 0 0 1 .9h5.6a1 1 0 0 0 1-.9l.7-10"></path></svg>
                    <span>清空</span>
                  </button>
                  <button v-if="creationType === 'image'" id="optBtn" type="button" class="optimize" aria-label="优化提示词" @click="enhancePrompt">
                    <svg class="icon14 sparkle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"></path><path d="M20 3v4"></path><path d="M22 5h-4"></path><path d="M4 17v2"></path><path d="M5 18H3"></path></svg>
                    <span id="optLabel">优化</span>
                  </button>
                  <button
                    id="sendBtn"
                    type="button"
                    class="send"
                    :disabled="!canSubmit"
                    :aria-label="creationType === 'agent' ? '发送给 Agent' : '开始生成'"
                    @click="submitComposer"
                  >
                    <span v-if="starting || agentBusy" class="spinner"></span>
                    <svg v-else class="icon16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 7-7 7 7"></path><path d="M12 19V5"></path></svg>
                  </button>
                </div>
              </div>

              <div
                id="typePanel"
                class="panel type-panel"
                :class="{ open: typeOpen }"
                role="menu"
                aria-label="创作类型"
                :style="{ left: `${typeLeft}px` }"
              >
                <button
                  type="button"
                  class="menu-item"
                  :class="{ selected: creationType === 'image' }"
                  data-type="image"
                  @click="selectType('image')"
                >
                  <span class="menu-copy"><span class="menu-label">图片生成</span><span class="menu-hint">选择图片模型，直接生成图片</span></span>
                  <span v-if="creationType === 'image'" class="check">✓</span>
                </button>
                <button
                  v-if="AGENT_DEV_MODE"
                  type="button"
                  class="menu-item"
                  :class="{ selected: creationType === 'agent' }"
                  data-type="agent"
                  @click="selectType('agent')"
                >
                  <span class="menu-copy"><span class="menu-label">Agent</span><span class="menu-hint">对话式创作</span></span>
                  <span v-if="creationType === 'agent'" class="check">✓</span>
                </button>
              </div>

              <div
                id="agentModelPanel"
                class="panel agent-model-panel"
                :class="{ open: agentModelOpen }"
                role="dialog"
                aria-label="Agent 模型"
                :style="{ left: `${agentModelLeft}px` }"
              >
                <div class="panel-title">Agent 模型</div>
                <button
                  v-for="entry in agentModelRows"
                  :key="entry.id"
                  type="button"
                  class="model-row"
                  :class="{ selected: preferences.agentModelId === entry.id }"
                  :data-agent-model="entry.id"
                  @click="selectAgentModel(entry.id)"
                >
                  <span><span class="menu-label">{{ entry.label }}</span><span class="model-meta" style="display: block">{{ entry.meta }} · tools</span></span>
                  <span v-if="preferences.agentModelId === entry.id" class="check">✓</span>
                </button>
                <div v-if="!agentModelRows.length" class="params-empty">没有支持工具调用的文本模型</div>
              </div>

              <div
                id="modelPanel"
                class="panel model-panel"
                :class="{ open: paramsOpen }"
                role="dialog"
                aria-label="创作参数"
                :style="{ left: `${modelLeft}px` }"
              >
                <div class="model-column">
                  <div
                    v-for="group in modelGroups"
                    :key="group.key"
                    class="model-group"
                  >
                    <div class="model-group-title">{{ group.providerName }}</div>
                    <button
                      v-for="entry in group.models"
                      :key="entry.id"
                      type="button"
                      class="model-row"
                      :class="{ selected: model === entry.id }"
                      :data-model="entry.model"
                      @click="selectImageModel(entry.id)"
                    >
                      <span class="menu-label">{{ entry.model }}</span>
                      <span v-if="model === entry.id" class="check">✓</span>
                    </button>
                  </div>
                  <div v-if="!modelGroups.length" class="params-empty">尚未添加模型</div>
                </div>
                <div class="param-column">
                  <div class="panel-title">画面比例</div>
                  <div class="choice-row">
                    <span class="choice-indicator" :style="segmentIndicatorStyle(ratioIndex, ratioChoices.length)"></span>
                    <button
                      v-for="value in ratioChoices"
                      :key="value"
                      type="button"
                      class="choice ratio-choice"
                      :class="{ selected: ratio === value }"
                      :data-ratio="value"
                      :aria-pressed="ratio === value"
                      @click="setRatio(value)"
                    >
                      <span class="ratio-glyph"><span :style="ratioGlyphStyle(value)"></span></span>
                      <span>{{ value }}</span>
                    </button>
                  </div>
                  <div class="panel-title" style="margin-top: 12px">分辨率</div>
                  <div class="choice-row">
                    <span class="choice-indicator" :style="segmentIndicatorStyle(resolutionIndex, resolutionChoices.length)"></span>
                    <button
                      v-for="value in resolutionChoices"
                      :key="value"
                      type="button"
                      class="choice"
                      :class="{ selected: resolution === value }"
                      :data-resolution="value"
                      :aria-pressed="resolution === value"
                      @click="setResolution(value)"
                    >
                      {{ value }}
                    </button>
                  </div>
                  <div class="panel-title" style="margin-top: 12px">生成数量</div>
                  <div class="choice-row">
                    <span class="choice-indicator" :style="segmentIndicatorStyle(countIndex, countChoices.length)"></span>
                    <button
                      v-for="amount in countChoices"
                      :key="amount"
                      type="button"
                      class="choice"
                      :class="{ selected: count === amount }"
                      :data-count="amount"
                      :aria-pressed="count === amount"
                      @click="setCount(amount)"
                    >
                      {{ amount }} 张
                    </button>
                  </div>
                </div>
              </div>

              <div
                id="atPanel"
                class="panel at-panel"
                :class="{ open: atOpen }"
                role="menu"
                aria-label="引用参考图"
                :style="{ left: `${atLeft}px` }"
              >
                <div class="panel-title">引用参考图</div>
                <div
                  v-for="(item, index) in references"
                  :key="`at-${item.id || item.galleryId || index}`"
                  class="ref-row"
                >
                  <img :src="item.url" :alt="`参考图 ${index + 1}`" />
                  <span>参考图 {{ index + 1 }}</span>
                </div>
                <button id="atUpload" type="button" class="ref-row" @click="chooseReferenceUpload">
                  <span class="ref-add-icon">+</span>
                  <span>上传参考图</span>
                </button>
              </div>

              <div id="optPanel" class="panel optimize-panel" :class="{ open: optPanelOpen }" role="dialog" aria-label="提示词优化">
                <div class="optimize-head">
                  <div class="optimize-title">
                    <svg class="icon14 sparkle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"></path><path d="M20 3v4"></path><path d="M22 5h-4"></path><path d="M4 17v2"></path><path d="M5 18H3"></path></svg>
                    提示词优化
                  </div>
                  <button id="optClose" type="button" class="optimize-close" aria-label="关闭提示词优化" @click="optPanelOpen = false">×</button>
                </div>
                <div id="optBody" class="optimize-body" :class="{ loading: enhancing }">
                  <template v-if="enhancing">
                    <span class="shimmer"></span>
                    <span class="shimmer"></span>
                    <span class="shimmer"></span>
                  </template>
                  <template v-else>{{ optimizedText }}</template>
                </div>
                <div id="optActions" class="optimize-actions">
                  <button id="optApply" type="button" class="opt-btn primary" :disabled="enhancing || !optimizedText" @click="applyOptimizedPrompt">采用优化结果</button>
                  <button id="optRetry" type="button" class="opt-btn" :disabled="enhancing" @click="enhancePrompt">重新优化</button>
                </div>
              </div>
            </div>
          </div>
        </section>

        <GalleryView
          v-else-if="view === 'gallery'"
          :items="gallery"
          :total="galleryTotal"
          :loading="galleryLoading"
          :query="galleryQuery"
          :next-offset="galleryNextOffset"
          :resolve-url="mediaUrl"
          @update:query="setGalleryQuery"
          @open="openGalleryItem"
          @remove="deleteItem"
          @download="downloadItem"
          @use-reference="useAsReference"
          @load-more="loadGallery(false)"
        />

        <TemplateMarketView
          v-else-if="view === 'templates'"
          :api="api"
          :max-references="maxReferences"
          @use="applyMarketTemplate"
        />

        <SettingsView
          v-else-if="view === 'settings'"
          :config="config"
          :build-info="buildInfo"
          :capabilities="effectiveCapabilities"
          :preferences="preferences"
          :agent-dev-mode="AGENT_DEV_MODE"
          :testing="testing"
          :test-result="testResult"
          :refreshing-models="refreshingModels"
          :settings="settings"
          :providers="providers"
          :model-catalog="modelList"
          :model-catalog-target="modelListTarget"
          :image-model-error="modelError"
          :prompt-models="promptModels"
          :prompt-model-error="promptModelError"
          @save="saveSettings"
          @test="runTestConnection"
          @refresh-models="refreshModels"
        />
      </div>
    </div>

    <WorkbenchToast :message="toastState.message" :type="toastState.type" />
    <GdImageViewer v-model:visible="viewerVisible" :urls="viewerUrls" :initial-index="viewerIndex" />
    <InpaintEditor
      :visible="inpaintOpen"
      :image-url="inpaintImage ? mediaUrl(inpaintImage.id) : ''"
      :image-width="inpaintImage?.width ?? null"
      :image-height="inpaintImage?.height ?? null"
      :mask-format="effectiveCapabilities?.maskFormat || 'alpha'"
      :busy="inpaintBusy"
      @update:visible="(value) => (inpaintOpen = value)"
      @submit="submitInpaint"
    />
    <GdDialog
      v-model="confirmOpen"
      :title="confirmTitle"
      size="sm"
      align-center
      :append-to-body="false"
    >
      <p class="iw-confirm-copy">{{ confirmMessage }}</p>
      <GdCheckbox
        v-if="confirmCheckboxLabel"
        class="iw-confirm-check"
        :model-value="confirmCheckbox"
        @change="(checked) => (confirmCheckbox = checked === true)"
      >{{ confirmCheckboxLabel }}</GdCheckbox>
      <template #footer>
        <div class="iw-confirm-actions">
          <GdButton plain :disabled="confirmBusy" @click="closeConfirm">取消</GdButton>
          <GdButton type="danger" :loading="confirmBusy" @click="runConfirm">确定</GdButton>
        </div>
      </template>
    </GdDialog>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  Add20Regular,
  Apps20Regular,
  ArrowDown20Regular,
  ArrowSync20Regular,
  ArrowUp20Regular,
  ChevronDown16Regular,
  ChevronRight16Regular,
  Cube20Regular,
  Dismiss20Regular,
  Image24Regular,
  ImageMultiple20Regular,
  Info20Regular,
  Layer20Regular,
  LockClosed20Regular,
  Mention20Regular,
  Settings20Regular,
  Sparkle20Regular,
  Wand20Regular,
} from "@vicons/fluent";
import GalleryView from "./components/GalleryView.vue";
import RoundCard from "./components/RoundCard.vue";
import InpaintEditor from "./components/InpaintEditor.vue";
import AgentThread from "./components/AgentThread.vue";
import SettingsView from "./components/SettingsView.vue";
import TemplateMarketView from "./components/TemplateMarketView.vue";
import WorkbenchToast from "./components/WorkbenchToast.vue";
import { preparePromptImages } from "./utils/promptImage";
import { getRoundReferences } from "./utils/roundReferences";
import { createApi } from "./api";
import type {
  AgentEvent,
  AgentMessage,
  AgentThread as AgentThreadState,
  AgentTurn,
  BuildInfo,
  Capabilities,
  GalleryItem,
  GenerationRound,
  ImageModelEntry,
  ImageModelTarget,
  PluginHost,
  Preferences,
  PromptModelOption,
  ProviderOption,
  PublicConfig,
  ReferenceImage,
  RoundBatch,
  RoundEvent,
  SaveSettingsPayload,
  SettingsConfig,
} from "./types";

const props = defineProps<{
  pluginId?: string;
  sessionId?: string | null;
  host?: PluginHost | null;
}>();

const api = createApi(props.pluginId || "image-workbench", props.host);

const AGENT_DEV_MODE = (() => {
  if (typeof window === "undefined") return false;
  const shared = window as typeof window & {
    __GuaDaShared__?: { runtime?: { dev?: boolean } };
  };
  return import.meta.env.DEV || shared.__GuaDaShared__?.runtime?.dev === true;
})();

const ROUND_RENDER_LIMIT = 20;
const FOLLOW_THRESHOLD = 280;

type WorkbenchView = "create" | "gallery" | "templates" | "settings";
type CreationType = "image" | "agent";
const viewStorageKey = `${props.pluginId || "image-workbench"}:view`;
const typeStorageKey = `${props.pluginId || "image-workbench"}:type`;
function initialView(): WorkbenchView {
  if (typeof window === "undefined") return "create";
  const stored = window.localStorage.getItem(viewStorageKey);
  return stored === "gallery" || stored === "templates" || stored === "settings" ? stored : "create";
}
function initialCreationType(): CreationType {
  if (typeof window === "undefined" || !AGENT_DEV_MODE) return "image";
  return window.localStorage.getItem(typeStorageKey) === "agent"
    ? "agent"
    : "image";
}
const view = ref<WorkbenchView>(initialView());
const creationType = ref<CreationType>(initialCreationType());
const prompt = ref("");
const negativePrompt = ref("");
const model = ref("");
const modelList = ref<string[]>([]);
const modelListTarget = ref<ImageModelTarget | null>(null);
const ratio = ref("4:3");
const resolution = ref("1K");
const count = ref(1);
const quality = ref("auto");
const background = ref("auto");
const outputFormat = ref("png");
const compression = ref(90);
const moderation = ref("auto");
const seed = ref(0);
const seedLock = ref(false);
const sendSeed = ref(false);
const sendNegative = ref(false);
const references = ref<ReferenceImage[]>([]);
const dragging = ref(false);
const negativeOpen = ref<string[]>([]);
const advancedOpen = ref<string[]>([]);
const paramsOpen = ref(false);
const atOpen = ref(false);
const typeOpen = ref(false);
const optPanelOpen = ref(false);
const optimizedText = ref("");
const copiedRoundId = ref("");
let copyFeedbackTimer: ReturnType<typeof setTimeout> | undefined;
const enhancing = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);
const composerEl = ref<HTMLElement | null>(null);
const promptInput = ref<HTMLElement | null>(null);
const typeBtnEl = ref<HTMLButtonElement | null>(null);
const modelBtnEl = ref<HTMLButtonElement | null>(null);
const atBtnEl = ref<HTMLButtonElement | null>(null);
const typeLeft = ref(0);
const modelLeft = ref(0);
const atLeft = ref(0);

const config = ref<PublicConfig | null>(null);
const settings = ref<SettingsConfig | null>(null);
const providers = ref<ProviderOption[]>([]);
const buildInfo = ref<BuildInfo | null>(null);
const capabilities = ref<Capabilities | null>(null);
const preferences = ref<Preferences>({
  ratio: "4:3",
  resolution: "1K",
  count: 1,
  quality: "auto",
  background: "auto",
  outputFormat: "png",
  compression: 90,
  moderation: "auto",
  randomSeed: true,
  sendSeed: false,
  sendNegative: false,
  promptModelId: "",
  agentModelId: "",
  imageModelId: "",
  lastProviderConfigId: "",
});

const rounds = ref<GenerationRound[]>([]);
const roundsTotal = ref(0);
const timelineScroller = ref<HTMLElement | null>(null);
let initialScrollDone = false;

const agentThread = ref<AgentThreadState>({
  id: "agent-thread",
  messages: [],
  updatedAt: 0,
  activeTurn: null,
});
const agentTurnId = ref("");
const agentStarting = ref(false);
const agentStream = ref<EventSource | null>(null);
const agentPollTimer = ref<ReturnType<typeof setTimeout> | null>(null);
const agentModelOpen = ref(false);
const agentModelLeft = ref(0);

const gallery = ref<GalleryItem[]>([]);
const galleryTotal = ref(0);
const galleryNextOffset = ref<number | null>(null);
const galleryQuery = ref("");
const galleryLoading = ref(false);

const starting = ref(false);
const roundStream = ref<EventSource | null>(null);
const roundPollTimer = ref<ReturnType<typeof setTimeout> | null>(null);
const toastTimer = ref<ReturnType<typeof setTimeout> | null>(null);
const searchTimer = ref<ReturnType<typeof setTimeout> | null>(null);
const toastState = ref<{ message: string; type: "info" | "success" | "error" }>({
  message: "",
  type: "info",
});

const viewerVisible = ref(false);
const viewerIndex = ref(0);
const viewerUrls = ref<string[]>([]);

const inpaintOpen = ref(false);
const inpaintBusy = ref(false);
const inpaintImage = ref<GalleryItem | null>(null);
const retryingBatches = ref<Set<string>>(new Set());

const confirmOpen = ref(false);
const confirmTitle = ref("");
const confirmMessage = ref("");
const confirmCheckboxLabel = ref("");
const confirmCheckbox = ref(false);
const confirmBusy = ref(false);
const confirmAction = ref<null | (() => void | Promise<void>)>(null);

function askConfirm(
  title: string,
  message: string,
  action: () => void | Promise<void>,
  options: { checkboxLabel?: string } = {},
) {
  confirmTitle.value = title;
  confirmMessage.value = message;
  confirmCheckboxLabel.value = options.checkboxLabel || "";
  confirmCheckbox.value = false;
  confirmAction.value = action;
  confirmBusy.value = false;
  confirmOpen.value = true;
}

function closeConfirm() {
  if (confirmBusy.value) return;
  confirmOpen.value = false;
  confirmCheckboxLabel.value = "";
  confirmCheckbox.value = false;
  confirmAction.value = null;
}

async function runConfirm() {
  const action = confirmAction.value;
  if (!action || confirmBusy.value) return;
  confirmBusy.value = true;
  try {
    await action();
  } finally {
    confirmBusy.value = false;
    confirmOpen.value = false;
    confirmCheckboxLabel.value = "";
    confirmCheckbox.value = false;
    confirmAction.value = null;
  }
}

const testing = ref(false);
const testResult = ref("");
const refreshingModels = ref(false);
const modelError = ref("");
const promptModels = ref<PromptModelOption[]>([]);
const promptModelError = ref("");
const promptModelSupportsVision = computed(() => {
  const selected = promptModels.value.find(
    (item) => item.id === preferences.value.promptModelId,
  );
  return selected?.inputCapabilities?.includes("image") === true;
});
const agentModels = computed(() =>
  promptModels.value.filter(
    (item) => Array.isArray(item.features) && item.features.includes("tools"),
  ),
);
const agentModelRows = computed(() =>
  agentModels.value.map((item) => ({
    id: item.id,
    label: item.name || item.id,
    meta: item.providerName || item.providerId || "文本模型",
  })),
);
const selectedAgentModel = computed(() =>
  agentModels.value.find((item) => item.id === preferences.value.agentModelId) || null,
);
const agentModelLabel = computed(
  () => selectedAgentModel.value?.name || "未选择 Agent 模型",
);
const agentBusy = computed(
  () =>
    agentStarting.value ||
    agentThread.value.activeTurn?.status === "running",
);
const creationTypeLabel = computed(() =>
  creationType.value === "agent" ? "Agent" : "图片生成",
);
const bootstrapError = ref("");

const tabs = computed(() => [
  { name: "create", label: "创作工作台", icon: Wand20Regular },
  { name: "gallery", label: "我的图库", icon: ImageMultiple20Regular },
  { name: "templates", label: "模板市场", icon: Apps20Regular },
  { name: "settings", label: "设置", icon: Settings20Regular },
]);

const mode = computed<"text" | "image">(() => (references.value.length ? "image" : "text"));

const imageModels = computed<ImageModelEntry[]>(() => config.value?.imageModels || []);
const imageProviders = computed(() => config.value?.imageProviders || []);
const activeModelEntry = computed(
  () => imageModels.value.find((entry) => entry.id === model.value) || null,
);
const effectiveCapabilities = computed<Capabilities | null>(
  () => activeModelEntry.value?.capabilities || capabilities.value,
);
const maxReferences = computed(() =>
  Math.max(
    1,
    Math.min(
      10,
      Number(activeModelEntry.value?.maxReferences) || 1,
      Number(effectiveCapabilities.value?.maxReferences) || 10,
    ),
  ),
);
const activeProvider = computed(() => {
  const entry = activeModelEntry.value;
  if (!entry) return null;
  return (
    imageProviders.value.find((provider) => provider.id === entry.providerConfigId) ||
    null
  );
});
const activeModelReady = computed(() => activeProvider.value?.hasApiKey === true);
const supportsSeed = computed(
  () => effectiveCapabilities.value?.params?.seed === true,
);
const supportsNegativePrompt = computed(
  () => effectiveCapabilities.value?.params?.negativePrompt === true,
);

function imageModelProviderLabel(entry: ImageModelEntry): string {
  const provider = imageProviders.value.find(
    (item) => item.id === entry.providerConfigId,
  );
  return provider?.name || entry.providerConfigId || "供应商";
}

function roundProviderLabel(round: GenerationRound): string {
  const provider = imageProviders.value.find(
    (item) => item.id === round.providerConfigId,
  );
  return provider?.name ? `${provider.name} · ${round.model}` : round.model;
}

const modelGroups = computed(() => {
  const groups: Array<{
    key: string;
    providerName: string;
    models: Array<{ id: string; model: string }>;
  }> = [];
  const map = new Map<string, (typeof groups)[number]>();
  for (const entry of imageModels.value) {
    const key = entry.providerConfigId || imageModelProviderLabel(entry);
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        providerName: imageModelProviderLabel(entry),
        models: [],
      };
      map.set(key, group);
      groups.push(group);
    }
    group.models.push({ id: entry.id, model: entry.model });
  }
  return groups;
});

const countChoices = computed(() => {
  const max = Math.max(
    1,
    Math.min(8, Number(effectiveCapabilities.value?.maxCount) || 4),
  );
  return [1, 2, 4].filter((value) => value <= max);
});

const countIndex = computed(() => Math.max(0, countChoices.value.indexOf(count.value)));

const modelChipLabel = computed(() => {
  const entry = activeModelEntry.value;
  if (!entry) return "尚未添加模型";
  return entry.model;
});

watch(maxReferences, (limit) => {
  if (references.value.length <= limit) return;
  references.value = references.value.slice(0, limit);
  showToast(`当前模型最多支持 ${limit} 张参考图`, "info");
});

let preferenceSaveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPreferencePatch: Partial<Preferences> = {};

function queuePreferencesSave(patch: Partial<Preferences>) {
  pendingPreferencePatch = { ...pendingPreferencePatch, ...patch };
  if (preferenceSaveTimer) clearTimeout(preferenceSaveTimer);
  preferenceSaveTimer = setTimeout(async () => {
    const payload = pendingPreferencePatch;
    pendingPreferencePatch = {};
    preferenceSaveTimer = null;
    try {
      await api.savePreferences(payload);
    } catch {
      // 偏好保存失败不影响当前操作
    }
  }, 200);
}

function setRatio(value: string) {
  ratio.value = value;
  preferences.value = { ...preferences.value, ratio: value };
  queuePreferencesSave({ ratio: value });
}

function setResolution(value: string) {
  const allowed = effectiveCapabilities.value?.resolutions?.length
    ? effectiveCapabilities.value.resolutions
    : ["1K", "2K", "4K"];
  if (!allowed.includes(value)) return;
  resolution.value = value;
  preferences.value = { ...preferences.value, resolution: value };
  queuePreferencesSave({ resolution: value });
}

function setCount(value: number) {
  count.value = value;
  preferences.value = { ...preferences.value, count: value };
  queuePreferencesSave({ count: value });
}

function selectImageModel(value: string) {
  model.value = value;
  preferences.value = { ...preferences.value, imageModelId: value };
  queuePreferencesSave({ imageModelId: value });
}

watch(effectiveCapabilities, (caps) => {
  if (!caps) return;
  const ratios = Array.isArray(caps.ratios) && caps.ratios.length ? caps.ratios : [];
  if (ratios.length && !ratios.includes(ratio.value)) {
    setRatio(ratios[0]);
  }
  const resolutions =
    Array.isArray(caps.resolutions) && caps.resolutions.length
      ? caps.resolutions
      : ["1K", "2K", "4K"];
  if (!resolutions.includes(resolution.value)) {
    setResolution(resolutions[resolutions.length - 1] || "1K");
  }
  const maxCount = Math.max(1, Math.min(8, Number(caps.maxCount) || 4));
  if (count.value > maxCount) setCount(maxCount);
});

const qualityOptions = computed(() =>
  (effectiveCapabilities.value?.params.quality || ["auto", "low", "medium", "high"]).map((value) => ({
    label: value,
    value,
  })),
);
const backgroundOptions = computed(() =>
  (effectiveCapabilities.value?.params.background || ["auto", "opaque", "transparent"]).map((value) => ({
    label: value,
    value,
  })),
);
const formatOptions = computed(() =>
  (effectiveCapabilities.value?.params.outputFormat || ["png", "jpeg", "webp"]).map((value) => ({
    label: value,
    value,
  })),
);
const moderationOptions = computed(() =>
  (effectiveCapabilities.value?.params.moderation || ["auto", "low"]).map((value) => ({
    label: value,
    value,
  })),
);

const ratioChoices = computed(() => {
  const supported = effectiveCapabilities.value?.ratios || [
    "1:1",
    "4:3",
    "3:4",
    "16:9",
    "9:16",
  ];
  return ["1:1", "4:3", "3:4", "16:9", "9:16"].filter((value) =>
    supported.includes(value),
  );
});

const ratioIndex = computed(() => Math.max(0, ratioChoices.value.indexOf(ratio.value)));

const resolutionChoices = computed(() => {
  const allowed = effectiveCapabilities.value?.resolutions;
  const values = Array.isArray(allowed) && allowed.length ? allowed : ["1K", "2K", "4K"];
  return ["1K", "2K", "4K"].filter((value) => values.includes(value));
});
const resolutionIndex = computed(() => Math.max(0, resolutionChoices.value.indexOf(resolution.value)));

function sizeForResolution(): string {
  const base = effectiveCapabilities.value?.sizes?.[ratio.value] || [1024, 1024];
  if (resolution.value === "1K") return `${base[0]}x${base[1]}`;
  const target = resolution.value === "4K" ? 3840 : 2048;
  const longest = Math.max(base[0], base[1]);
  const scale = target / longest;
  return `${Math.round(base[0] * scale)}x${Math.round(base[1] * scale)}`;
}

function inferResolution(size: string, ratioValue: string): string {
  const match = /(\d+)\s*[xX×]\s*(\d+)/.exec(String(size || ""));
  if (!match) return resolutionChoices.value[0] || "1K";
  const base = effectiveCapabilities.value?.sizes?.[ratioValue] || [1024, 1024];
  const longest = Math.max(Number(match[1]) || 1, Number(match[2]) || 1);
  const baseLongest = Math.max(base[0], base[1]);
  const scale = longest / baseLongest;
  let inferred = "1K";
  if (scale >= 3) inferred = "4K";
  else if (scale >= 1.5) inferred = "2K";
  if (resolutionChoices.value.includes(inferred)) return inferred;
  return resolutionChoices.value[resolutionChoices.value.length - 1] || "1K";
}

function segmentIndicatorStyle(index: number, total: number) {
  return {
    width: `calc((100% - 6px) / ${Math.max(1, total)})`,
    transform: `translateX(${index * 100}%)`,
  };
}

function ratioGlyphStyle(value: string) {
  const [width, height] = value.split(":").map((item) => Number(item) || 1);
  const scale = 18 / Math.max(width, height);
  return {
    width: `${Math.max(8, Math.round(width * scale))}px`,
    height: `${Math.max(8, Math.round(height * scale))}px`,
  };
}
const hasHiddenRounds = computed(() => roundsTotal.value > rounds.value.length);

function dayKey(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function dayLabel(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  if (dayKey(timestamp) === dayKey(now.getTime())) return "今天";
  if (dayKey(timestamp) === dayKey(yesterday.getTime())) return "昨天";
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

const roundGroups = computed(() => {
  const groups: Array<{ key: string; label: string; rounds: GenerationRound[] }> = [];
  const map = new Map<string, (typeof groups)[number]>();
  for (const round of rounds.value) {
    const key = dayKey(round.createdAt);
    let group = map.get(key);
    if (!group) {
      group = { key, label: dayLabel(round.createdAt), rounds: [] };
      map.set(key, group);
      groups.push(group);
    }
    group.rounds.push(round);
  }
  return groups;
});
const canSubmit = computed(() => {
  if (creationType.value === "agent") {
    return (
      !agentBusy.value &&
      !enhancing.value &&
      prompt.value.trim().length > 0 &&
      Boolean(preferences.value.agentModelId)
    );
  }
  return (
    !starting.value &&
    !enhancing.value &&
    prompt.value.trim().length > 0 &&
    Boolean(model.value)
  );
});

const agentContentTick = computed(() =>
  agentThread.value.messages
    .map(
      (message) =>
        `${message.id}:${message.status}:${message.content.length}:${
          message.toolCalls?.length || 0
        }:${message.imageIds?.length || message.images?.length || 0}`,
    )
    .join("|"),
);

const roundContentTick = computed(() =>
  rounds.value
    .map((round) => `${round.id}:${round.status}:${round.images.length}`)
    .join("|"),
);

const inspiration =
  "一座漂浮在湖面上的梦中花园，奶油色的建筑与粉色拱门，柔软的绿植，远处的落日，宁静又充满想象力。微缩景观，柔和光线，细腻的插画质感。";

function setView(value: string) {
  if (value === "gallery" || value === "templates" || value === "settings" || value === "create") {
    view.value = value;
    try {
      window.localStorage.setItem(viewStorageKey, value);
    } catch {
      // 本地存储不可用时仅影响刷新记忆
    }
    if (value === "gallery" && !gallery.value.length) void loadGallery(true);
    if (value === "create") {
      void nextTick(() => scrollToLatest(false));
    }
  }
}

function showToast(message: string, type: "info" | "success" | "error" = "info") {
  if (toastTimer.value) clearTimeout(toastTimer.value);
  toastState.value = { message, type };
  toastTimer.value = setTimeout(() => {
    toastState.value = { ...toastState.value, message: "" };
  }, type === "error" ? 4200 : 2800);
}

function mediaUrl(id: string): string {
  return api.url(`media/${encodeURIComponent(id)}`);
}

function applyPreferences(value: Preferences) {
  ratio.value = value.ratio || "4:3";
  const allowed = resolutionChoices.value.length
    ? resolutionChoices.value
    : ["1K", "2K", "4K"];
  resolution.value = allowed.includes(value.resolution)
    ? value.resolution
    : allowed[0] || "1K";
  count.value = Math.max(
    1,
    Math.min(
      effectiveCapabilities.value?.maxCount || 4,
      Number(value.count) || 1,
    ),
  );
  quality.value = value.quality || "auto";
  background.value = value.background || "auto";
  outputFormat.value = value.outputFormat || "png";
  compression.value = Number(value.compression) || 90;
  moderation.value = value.moderation || "auto";
  sendSeed.value = supportsSeed.value && value.sendSeed === true;
  sendNegative.value =
    supportsNegativePrompt.value && value.sendNegative === true;
  seedLock.value = value.randomSeed === false;
}

function scrollToLatest(smooth = true) {
  const el = timelineScroller.value;
  if (!el) return;
  if (smooth && typeof el.scrollTo === "function") {
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  } else {
    el.scrollTop = el.scrollHeight;
  }
}

function isNearBottom(threshold: number): boolean {
  const el = timelineScroller.value;
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight < threshold;
}

function followAfterImageLoad() {
  if (isNearBottom(FOLLOW_THRESHOLD)) scrollToLatest(false);
}

watch(roundContentTick, async () => {
  if (!initialScrollDone) return;
  await nextTick();
  if (isNearBottom(FOLLOW_THRESHOLD)) scrollToLatest(true);
});

watch(agentContentTick, async () => {
  if (!initialScrollDone) return;
  await nextTick();
  if (isNearBottom(FOLLOW_THRESHOLD)) scrollToLatest(true);
});

async function refreshRounds(initial = false) {
  try {
    const page = await api.listRounds({ limit: ROUND_RENDER_LIMIT });
    rounds.value = page.rounds || [];
    roundsTotal.value = page.total || 0;
    if (initial || !initialScrollDone) {
      await nextTick();
      scrollToLatest(false);
      initialScrollDone = true;
    }
  } catch (error: any) {
    showToast(error?.message || "创作记录加载失败", "error");
  }
}

async function bootstrap() {
  try {
    const data = await api.bootstrap();
    config.value = data.config;
    settings.value = data.settings || null;
    providers.value = data.providers || [];
    buildInfo.value = data.build || null;
    capabilities.value = data.capabilities;
    preferences.value = data.preferences;
    applyPreferences(data.preferences);
    modelList.value = [];
    modelListTarget.value = null;
    const entries = data.config.imageModels || [];
    const preferred = data.preferences.imageModelId;
    model.value = entries.some((entry) => entry.id === preferred)
      ? preferred
      : entries[0]?.id || "";
    galleryTotal.value = data.gallery?.count || 0;
    agentThread.value = data.agent || {
      id: "agent-thread",
      messages: [],
      updatedAt: 0,
      activeTurn: null,
    };
    if (agentThread.value.activeTurn?.status === "running") {
      agentTurnId.value = agentThread.value.activeTurn.id;
      attachAgent(agentThread.value.activeTurn.id);
    }
    void loadPromptModels();
    await Promise.all([loadGallery(true), refreshRounds(true)]);
    if (creationType.value === "agent") {
      await nextTick();
      scrollToLatest(false);
      initialScrollDone = true;
    }
    if (!entries.length) {
      showToast("请先在设置中添加并选择图像模型", "error");
    }
    connectRoundEvents();
  } catch (error: any) {
    bootstrapError.value = error?.message || String(error);
    showToast(bootstrapError.value, "error");
  }
}

async function loadGallery(reset: boolean) {
  if (galleryLoading.value) return;
  galleryLoading.value = true;
  try {
    const page = await api.listGallery({
      offset: reset ? 0 : galleryNextOffset.value ?? 0,
      limit: 24,
      query: galleryQuery.value.trim(),
    });
    if (reset) {
      gallery.value = page.items;
    } else {
      gallery.value = [...gallery.value, ...page.items];
    }
    galleryTotal.value = page.total;
    galleryNextOffset.value = page.nextOffset;
  } catch (error: any) {
    showToast(error?.message || "图库加载失败", "error");
  } finally {
    galleryLoading.value = false;
  }
}

function setGalleryQuery(value: string) {
  galleryQuery.value = value;
  if (searchTimer.value) clearTimeout(searchTimer.value);
  searchTimer.value = setTimeout(() => void loadGallery(true), 250);
}

function randomizeSeed() {
  if (!sendSeed.value || seedLock.value) return;
  seed.value = Math.floor(Math.random() * 2147483647);
}

function updateRound(id: string, patch: Partial<GenerationRound>) {
  rounds.value = rounds.value.map((round) =>
    round.id === id ? { ...round, ...patch } : round,
  );
}

async function submitComposer() {
  if (creationType.value === "agent") {
    if (!agentBusy.value) void submitAgentTurn();
    return;
  }
  if (starting.value) return;
  const text = prompt.value.trim();
  if (!text) {
    showToast("先写下一点画面灵感吧", "error");
    return;
  }
  if (!model.value) {
    showToast("请先在设置中添加并选择图像模型", "error");
    return;
  }
  if (mode.value === "image" && !references.value.length) {
    showToast("请先上传参考图片", "error");
    return;
  }

  const sizeValue = sizeForResolution() || config.value?.defaultSize || "1024x1024";

  await dispatchGeneration({
    mode: mode.value,
    prompt: text,
    negativePrompt: supportsNegativePrompt.value ? negativePrompt.value : "",
    ratio: ratio.value,
    size: sizeValue,
    count: count.value,
    quality: quality.value,
    background: background.value,
    outputFormat: outputFormat.value,
    compression: compression.value,
    moderation: moderation.value,
    seed: supportsSeed.value && sendSeed.value ? seed.value : undefined,
    sendSeed: supportsSeed.value && sendSeed.value,
    sendNegative: supportsNegativePrompt.value && sendNegative.value,
    imageModelId: model.value,
    references: references.value.map((item) => ({
      uploadId: item.id || null,
      galleryId: item.galleryId || null,
    })),
    referenceUploadId: references.value[0]?.id,
    referenceGalleryId: references.value[0]?.galleryId,
  });
}

async function dispatchGeneration(payload: Record<string, unknown>) {
  if (starting.value) return;
  starting.value = true;
  paramsOpen.value = false;
  atOpen.value = false;
  try {
    const result = await api.startGeneration(payload);
    const round: GenerationRound = {
      ...result.round,
      images: result.round.images || [],
    };
    applyRoundSnapshot(round);
    connectRoundEvents();
    void nextTick(() => scrollToLatest(true));
  } catch (error: any) {
    showToast(error?.message || "生成请求失败", "error");
  } finally {
    starting.value = false;
  }
}

async function submitAgentTurn() {
  const text = prompt.value.trim();
  if (!text) {
    showToast("先写下你想让 Agent 做什么", "error");
    return;
  }
  if (!preferences.value.agentModelId) {
    showToast("请先在设置中选择 Agent 模型", "error");
    setView("settings");
    return;
  }
  if (
    agentModels.value.length &&
    !agentModels.value.some((item) => item.id === preferences.value.agentModelId)
  ) {
    showToast("当前 Agent 模型不可用，请到设置中重新选择", "error");
    setView("settings");
    return;
  }

  agentStarting.value = true;
  closePanels();
  try {
    const result = await api.startAgentTurn({
      prompt: text,
      modelId: preferences.value.agentModelId,
      references: references.value.map((item) => ({
        uploadId: item.id || null,
        galleryId: item.galleryId || null,
        mediaType: item.mediaType || null,
      })),
    });
    agentThread.value = result.thread;
    agentTurnId.value = result.turnId;
    prompt.value = "";
    references.value = [];
    attachAgent(result.turnId);
    await nextTick();
    scrollToLatest(true);
  } catch (error: any) {
    showToast(error?.message || "Agent 启动失败", "error");
  } finally {
    agentStarting.value = false;
  }
}

function upsertAgentMessage(message: AgentMessage) {
  const messages = [...agentThread.value.messages];
  const index = messages.findIndex((item) => item.id === message.id);
  if (index >= 0) messages[index] = { ...messages[index], ...message };
  else messages.push(message);
  agentThread.value = { ...agentThread.value, messages };
}

function updateAgentTurn(turn: AgentTurn) {
  agentThread.value = { ...agentThread.value, activeTurn: turn };
}

function handleAgentEvent(event: AgentEvent) {
  if (event.type === "snapshot") {
    agentThread.value = {
      ...agentThread.value,
      messages: event.messages || agentThread.value.messages,
      activeTurn: event.turn || agentThread.value.activeTurn,
    };
    return;
  }
  if (event.type === "turn" && event.turn) {
    updateAgentTurn(event.turn);
    return;
  }
  if (event.type === "message" && event.message) {
    upsertAgentMessage(event.message);
    return;
  }
  if (event.type === "tool-result" && event.message) {
    upsertAgentMessage(event.message);
    return;
  }
  if (event.type === "generation-progress" && event.turn) {
    updateAgentTurn(event.turn);
    return;
  }
  if (event.type === "text-delta" && event.messageId) {
    const messages = agentThread.value.messages.map((message) =>
      message.id === event.messageId
        ? { ...message, content: `${message.content}${event.text || ""}` }
        : message,
    );
    agentThread.value = { ...agentThread.value, messages };
    return;
  }
  if (event.type === "done" || event.type === "error") {
    if (event.turn) updateAgentTurn(event.turn);
    closeAgent();
    agentTurnId.value = "";
    if (event.type === "error") {
      showToast(event.turn?.error || event.turn?.message || "Agent 回合失败", "error");
    }
    void refreshAgentThread();
    void loadGallery(true);
  }
}

async function refreshAgentThread() {
  try {
    const thread = await api.getAgentThread();
    agentThread.value = thread;
    if (thread.activeTurn?.status === "running" && !agentTurnId.value) {
      agentTurnId.value = thread.activeTurn.id;
      attachAgent(thread.activeTurn.id);
    }
    await nextTick();
    if (isNearBottom(FOLLOW_THRESHOLD)) scrollToLatest(false);
  } catch {
    // 刷新失败时保留当前本地状态
  }
}

function attachAgent(turnId: string) {
  closeAgent();
  agentTurnId.value = turnId;
  const stream = new EventSource(api.agentEventsUrl(turnId));
  agentStream.value = stream;
  stream.onmessage = (event) => {
    try {
      handleAgentEvent(JSON.parse(event.data) as AgentEvent);
    } catch {
      // 忽略非 JSON 心跳
    }
  };
  stream.onerror = () => {
    if (agentStream.value !== stream) return;
    stream.close();
    agentStream.value = null;
    startAgentPolling(turnId);
  };
}

function startAgentPolling(turnId: string) {
  if (agentPollTimer.value) clearTimeout(agentPollTimer.value);
  const tick = async () => {
    if (agentTurnId.value && agentTurnId.value !== turnId) return;
    try {
      const thread = await api.getAgentThread();
      agentThread.value = thread;
      if (thread.activeTurn?.status === "running") {
        agentPollTimer.value = setTimeout(tick, 1200);
      } else {
        agentTurnId.value = "";
        await nextTick();
        if (isNearBottom(FOLLOW_THRESHOLD)) scrollToLatest(false);
        void loadGallery(true);
      }
    } catch {
      agentPollTimer.value = setTimeout(tick, 2000);
    }
  };
  agentPollTimer.value = setTimeout(tick, 800);
}

function closeAgent() {
  if (agentStream.value) {
    agentStream.value.close();
    agentStream.value = null;
  }
  if (agentPollTimer.value) {
    clearTimeout(agentPollTimer.value);
    agentPollTimer.value = null;
  }
}

async function cancelAgentTurn() {
  const turn = agentThread.value.activeTurn;
  if (!turn || turn.status !== "running") return;
  try {
    const updated = await api.cancelAgentTurn(turn.id);
    if (updated) updateAgentTurn(updated);
  } catch (error: any) {
    showToast(error?.message || "取消 Agent 失败", "error");
  }
  closeAgent();
  agentTurnId.value = "";
  showToast("已取消本次 Agent 回合", "info");
  void refreshAgentThread();
}

function openAgentImages(ids: string[], index: number) {
  if (!ids.length) return;
  viewerUrls.value = ids.map((id) => mediaUrl(id));
  viewerIndex.value = Math.max(0, Math.min(index, ids.length - 1));
  viewerVisible.value = true;
}

function openAgentReference(url: string) {
  if (!url) return;
  viewerUrls.value = [url];
  viewerIndex.value = 0;
  viewerVisible.value = true;
}

function referenceUrl(reference: {
  galleryId?: string | null;
  uploadId?: string | null;
}): string {
  if (reference.uploadId) return api.url(`upload/${encodeURIComponent(reference.uploadId)}`);
  if (reference.galleryId) return mediaUrl(reference.galleryId);
  return "";
}

async function selectAgentModel(id: string) {
  agentModelOpen.value = false;
  try {
    preferences.value = await api.savePreferences({ agentModelId: id });
    showToast("Agent 模型已切换", "success");
  } catch (error: any) {
    showToast(error?.message || "切换 Agent 模型失败", "error");
  }
}

const TERMINAL_ROUND_STATUSES = new Set([
  "completed",
  "partial",
  "failed",
  "cancelled",
  "interrupted",
]);

function applyRoundSnapshot(round: GenerationRound) {
  const index = rounds.value.findIndex((item) => item.id === round.id);
  if (index >= 0) {
    const next = [...rounds.value];
    next[index] = round;
    rounds.value = next;
    return;
  }
  rounds.value = [...rounds.value, round]
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(-ROUND_RENDER_LIMIT);
  roundsTotal.value = Math.max(roundsTotal.value + 1, rounds.value.length);
}

function applyRoundSnapshotList(list: GenerationRound[]) {
  rounds.value = [...list]
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(-ROUND_RENDER_LIMIT);
  roundsTotal.value = Math.max(roundsTotal.value, rounds.value.length);
}

function announceRoundFinished(round: GenerationRound) {
  const images = round.images || [];
  const failedBatches = (round.batches || []).filter((batch) =>
    ["failed", "interrupted"].includes(batch.status),
  );
  if (images.length) void loadGallery(true);
  if (round.status === "completed") {
    showToast(`已生成 ${images.length} 张图片`, "success");
  } else if (round.status === "partial") {
    // 成功图片和失败占位已经表达结果，不再重复弹提示。
  } else if (round.status === "failed") {
    // 失败批次已有占位显示原因；只有没有任何占位可表达的内部错误才弹窗。
    if (!failedBatches.length) {
      showToast(round.error || round.message || "生成失败", "error");
    }
  } else if (round.status === "cancelled") {
    showToast("已取消本次生成", "info");
  } else {
    showToast(round.message || "任务已中断", "error");
  }
}

function handleRoundEvent(round: GenerationRound) {
  const previous = rounds.value.find((item) => item.id === round.id);
  applyRoundSnapshot(round);
  if (
    previous &&
    !TERMINAL_ROUND_STATUSES.has(previous.status) &&
    TERMINAL_ROUND_STATUSES.has(round.status)
  ) {
    announceRoundFinished(round);
  }
}

function connectRoundEvents() {
  if (roundStream.value || typeof EventSource === "undefined") return;
  const stream = new EventSource(api.roundEventsUrl());
  roundStream.value = stream;

  stream.onopen = () => {
    stopRoundPolling();
  };
  stream.onmessage = (event) => {
    try {
      const payload = JSON.parse(event.data) as RoundEvent;
      if (payload.type === "snapshot") {
        applyRoundSnapshotList(payload.rounds || []);
      } else if (payload.type === "round" && payload.round) {
        handleRoundEvent(payload.round);
      }
    } catch {
      // 忽略非 JSON 心跳
    }
  };
  stream.onerror = () => {
    if (roundStream.value !== stream) return;
    stream.close();
    roundStream.value = null;
    startRoundPolling();
  };
}

function stopRoundPolling() {
  if (roundPollTimer.value) {
    clearTimeout(roundPollTimer.value);
    roundPollTimer.value = null;
  }
}

function startRoundPolling() {
  if (roundPollTimer.value) return;
  const tick = async () => {
    roundPollTimer.value = null;
    if (roundStream.value) return;
    try {
      await refreshRounds();
    } catch {
      // refreshRounds 自己会提示错误
    }
    if (!roundStream.value) {
      roundPollTimer.value = setTimeout(tick, 1500);
    }
  };
  roundPollTimer.value = setTimeout(tick, 800);
}

function closeRoundEvents() {
  if (roundStream.value) {
    roundStream.value.close();
    roundStream.value = null;
  }
  stopRoundPolling();
}

async function cancelGeneration(roundArg?: GenerationRound) {
  const round =
    roundArg ||
    rounds.value.find((item) => !TERMINAL_ROUND_STATUSES.has(item.status)) ||
    null;
  if (!round) return;
  try {
    await api.cancelRound(round.id);
  } catch {
    // 轮次可能已经结束
  }
  const finishedAt = Date.now();
  applyRoundSnapshot({
    ...round,
    status: "cancelled",
    message: "已取消",
    error: null,
    finishedAt,
    batches: (round.batches || []).map((batch) =>
      ["queued", "running"].includes(batch.status)
        ? { ...batch, status: "cancelled", error: null, finishedAt }
        : batch,
    ),
  });
  showToast("已取消本次生成", "info");
}

function openRoundImage(round: GenerationRound, index: number) {
  if (!round.images.length) return;
  viewerUrls.value = round.images.map((item) => mediaUrl(item.id));
  viewerIndex.value = Math.max(0, Math.min(index, round.images.length - 1));
  viewerVisible.value = true;
}

function openRoundReference(round: GenerationRound, index: number) {
  const references = getRoundReferences(round);
  const urls = references.map(referenceUrl);
  const selected = urls[Math.max(0, Math.min(index, urls.length - 1))];
  if (!selected) {
    showToast("这张参考图没有可读取的记录", "info");
    return;
  }
  viewerUrls.value = urls;
  viewerIndex.value = Math.max(0, Math.min(index, urls.length - 1));
  viewerVisible.value = true;
}

function openInpaint(round: GenerationRound, index: number) {
  if (inpaintBusy.value) return;
  const image = round.images[Math.max(0, Math.min(index, round.images.length - 1))];
  if (!image) return;
  inpaintImage.value = image;
  inpaintOpen.value = true;
}

async function retryBatch(round: GenerationRound, batch: RoundBatch) {
  if (!["failed", "interrupted"].includes(batch.status)) return;
  const key = `${round.id}:${batch.index}`;
  if (retryingBatches.value.has(key)) return;
  const pending = new Set(retryingBatches.value);
  pending.add(key);
  retryingBatches.value = pending;
  try {
    const result = await api.retryBatch(round.id, batch.index);
    if (result.round) applyRoundSnapshot(result.round);
    connectRoundEvents();
    void nextTick(() => scrollToLatest(true));
  } catch (error: any) {
    showToast(error?.message || "重试失败", "error");
  } finally {
    const next = new Set(retryingBatches.value);
    next.delete(key);
    retryingBatches.value = next;
  }
}

async function submitInpaint(payload: { maskDataUrl: string; prompt: string }) {
  const image = inpaintImage.value;
  if (!image || inpaintBusy.value) return;
  inpaintBusy.value = true;
  try {
    const result = await api.startInpaint({
      sourceImageId: image.id,
      maskDataUrl: payload.maskDataUrl,
      prompt: payload.prompt,
      imageModelId: model.value || undefined,
    });
    inpaintOpen.value = false;
    applyRoundSnapshot(result.round);
    connectRoundEvents();
    void nextTick(() => scrollToLatest(true));
  } catch (error: any) {
    showToast(error?.message || "局部重绘失败", "error");
  } finally {
    inpaintBusy.value = false;
  }
}

async function deleteRound(round: GenerationRound) {
  if (["queued", "running", "downloading", "saving"].includes(round.status)) {
    showToast("生成中的轮次不能删除", "info");
    return;
  }
  askConfirm(
    "删除轮次",
    "删除这条轮次？图库中的图片默认保留。",
    async () => {
      const deleteImages = confirmCheckbox.value;
      try {
        const result = await api.deleteRound(round.id, deleteImages);
        const removedIds = new Set(result.deletedImageIds || []);
        rounds.value = rounds.value.filter((item) => item.id !== round.id);
        roundsTotal.value = Math.max(0, roundsTotal.value - 1);
        if (deleteImages) {
          if (removedIds.size) {
            gallery.value = gallery.value.filter((item) => !removedIds.has(item.id));
            rounds.value = rounds.value.map((item) => ({
              ...item,
              imageIds: (item.imageIds || []).filter((id) => !removedIds.has(id)),
              images: (item.images || []).filter((image) => !removedIds.has(image.id)),
            }));
            void loadGallery(true);
          }
          showToast(
            `轮次已删除，同时删除 ${removedIds.size} 张图片`,
            "success",
          );
        } else {
          showToast("轮次已删除，图库图片保留", "success");
        }
      } catch (error: any) {
        showToast(error?.message || "删除轮次失败", "error");
      }
    },
    { checkboxLabel: "同时删除本轮次的图片" },
  );
}

async function deleteItem(item: GalleryItem) {
  askConfirm("删除图片", "删除这张图片？此操作不可撤销。", async () => {
    try {
      await api.deleteGalleryItem(item.id);
      gallery.value = gallery.value.filter((entry) => entry.id !== item.id);
      rounds.value = rounds.value.map((round) => ({
        ...round,
        images: round.images.filter((entry) => entry.id !== item.id),
      }));
      agentThread.value = {
        ...agentThread.value,
        messages: agentThread.value.messages.map((message) => ({
          ...message,
          images: (message.images || []).filter((entry) => entry.id !== item.id),
          imageIds: (message.imageIds || []).filter((id) => id !== item.id),
        })),
      };
      galleryTotal.value = Math.max(0, galleryTotal.value - 1);
      showToast("已删除", "success");
    } catch (error: any) {
      showToast(error?.message || "删除失败", "error");
    }
  });
}

function downloadItem(item: GalleryItem) {
  const anchor = document.createElement("a");
  anchor.href = mediaUrl(item.id);
  anchor.download = `image-${item.id}.${String(item.mediaType || "image/png").split("/")[1] || "png"}`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

function openGalleryItem(item: GalleryItem) {
  viewerUrls.value = [mediaUrl(item.id)];
  viewerIndex.value = 0;
  viewerVisible.value = true;
}

function useAsReference(item: GalleryItem) {
  if (references.value.some((entry) => entry.galleryId === item.id)) {
    showToast("这张图已在参考图列表中", "info");
    return;
  }
  if (references.value.length >= maxReferences.value) {
    showToast(`当前模型最多支持 ${maxReferences.value} 张参考图`, "error");
    return;
  }
  references.value = [
    ...references.value,
    {
      galleryId: item.id,
      url: mediaUrl(item.id),
      mediaType: item.mediaType,
      width: item.width,
      height: item.height,
    },
  ];
  setView("create");
  showToast("已加入参考图", "success");
  void nextTick(() => {
    promptInput.value?.focus();
  });
}

function reuseRound(round: GenerationRound) {
  prompt.value = round.prompt || "";
  negativePrompt.value = round.negativePrompt || "";
  ratio.value = round.ratio || ratio.value;
  resolution.value = inferResolution(round.size, ratio.value);
  count.value = Math.max(
    1,
    Math.min(
      effectiveCapabilities.value?.maxCount || 4,
      Number(round.count) || 1,
    ),
  );
  quality.value = round.quality || quality.value;
  background.value = round.background || background.value;
  outputFormat.value = round.outputFormat || outputFormat.value;
  compression.value = Number.isFinite(Number(round.compression))
    ? Number(round.compression)
    : compression.value;
  moderation.value = round.moderation || moderation.value;
  sendSeed.value = supportsSeed.value && round.sendSeed === true;
  sendNegative.value = supportsNegativePrompt.value && round.sendNegative === true;
  if (round.seed !== null && round.seed !== undefined && supportsSeed.value) {
    seed.value = Number(round.seed) || 0;
    seedLock.value = true;
  }

  let missing = false;
  if (round.providerConfigId && round.model) {
    const entry = imageModels.value.find(
      (candidate) =>
        candidate.providerConfigId === round.providerConfigId &&
        candidate.model === round.model,
    );
    if (entry) model.value = entry.id;
    else missing = true;
  }

  const roundReferences = getRoundReferences(round);
  if (round.mode === "image" && !roundReferences.length) missing = true;
  const nextReferences: ReferenceImage[] = roundReferences.map((item) => ({
    ...(item.uploadId ? { id: item.uploadId } : { galleryId: item.galleryId || undefined }),
    url: referenceUrl(item),
    mediaType: item.mediaType || "image/png",
    width: null,
    height: null,
  }));
  references.value = nextReferences.slice(0, maxReferences.value);
  if (nextReferences.length > maxReferences.value) missing = true;

  setView("create");
  paramsOpen.value = false;
  showToast(
    missing ? "已填入提示词和可用参数；原模型或参考图已不存在" : "已复用该轮提示词和参数",
    "success",
  );
  void nextTick(() => {
    promptInput.value?.focus();
  });
}

function pickReference() {
  fileInput.value?.click();
}

function chooseReferenceUpload() {
  atOpen.value = false;
  pickReference();
}

function chooseReferenceGallery() {
  atOpen.value = false;
  setView("gallery");
  showToast("在图库作品中点「作为参考图」即可引用", "info");
}

function onComposerDragLeave(event: DragEvent) {
  const current = event.currentTarget as HTMLElement | null;
  const related = event.relatedTarget as Node | null;
  if (!current || !related || !current.contains(related)) dragging.value = false;
}

async function uploadReference(file: File): Promise<boolean> {
  if (!file) return false;
  if (!file.type.startsWith("image/")) {
    showToast("请选择图片格式的文件", "error");
    return false;
  }
  if (file.size > 10 * 1024 * 1024) {
    showToast("单张参考图上限 10MB", "error");
    return false;
  }
  if (references.value.length >= maxReferences.value) {
    showToast(`当前模型最多支持 ${maxReferences.value} 张参考图`, "info");
    return false;
  }
  try {
    const result = await api.upload(file);
    if (references.value.length >= maxReferences.value) {
      showToast(`当前模型最多支持 ${maxReferences.value} 张参考图`, "info");
      return false;
    }
    references.value = [
      ...references.value,
      {
        id: result.id,
        url: api.url(result.urlPath),
        mediaType: result.mediaType,
        width: result.width,
        height: result.height,
      },
    ];
    showToast("参考图片已添加", "success");
    return true;
  } catch (error: any) {
    showToast(error?.message || "参考图上传失败", "error");
    return false;
  }
}

async function addReferenceFiles(files: File[]) {
  for (const file of files) {
    if (references.value.length >= maxReferences.value) {
      showToast(`当前模型最多支持 ${maxReferences.value} 张参考图`, "info");
      break;
    }
    const added = await uploadReference(file);
    if (!added) break;
  }
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  if (files.length) void addReferenceFiles(files);
  input.value = "";
}

function onDrop(event: DragEvent) {
  dragging.value = false;
  const data = event.dataTransfer;
  const files = Array.from(data?.files || []);
  if (!files.length && data?.items) {
    for (const item of Array.from(data.items)) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  const images = files.filter(
    (file) => !file.type || file.type.startsWith("image/"),
  );
  if (images.length) void addReferenceFiles(images);
}

function removeReference(index: number) {
  references.value = references.value.filter((_item, itemIndex) => itemIndex !== index);
}

async function loadPromptModels() {
  promptModelError.value = "";
  try {
    const result = await api.listPromptModels();
    promptModels.value = result.models || [];
    if (result.error) promptModelError.value = result.error;
  } catch (error: any) {
    promptModelError.value = error?.message || String(error);
  }
}

async function enhancePrompt() {
  if (enhancing.value) return;
  if (!prompt.value.trim()) {
    showToast("请先写下画面描述", "error");
    return;
  }
  if (!preferences.value.promptModelId) {
    showToast("请到「设置 → 创作设置」选择提示词优化模型", "error");
    setView("settings");
    return;
  }
  optPanelOpen.value = true;
  optimizedText.value = "";
  enhancing.value = true;
  try {
    const images = promptModelSupportsVision.value
      ? await preparePromptImages(references.value.map((item) => item.url))
      : [];
    const result = await api.enhancePrompt(
      prompt.value.trim(),
      preferences.value.promptModelId,
      images,
    );
    optimizedText.value = result.text;
  } catch (error: any) {
    optPanelOpen.value = false;
    showToast(error?.message || "润色失败", "error");
  } finally {
    enhancing.value = false;
  }
}

function applyOptimizedPrompt() {
  if (!optimizedText.value) return;
  prompt.value = optimizedText.value;
  optPanelOpen.value = false;
  showToast("已采用优化结果", "success");
  void nextTick(() => {
    promptInput.value?.focus();
  });
}

function clearPrompt() {
  prompt.value = "";
  optPanelOpen.value = false;
  void nextTick(() => {
    promptInput.value?.focus();
  });
}

function readPromptText(el: HTMLElement): string {
  const rendered = typeof el.innerText === "string" ? el.innerText : "";
  const text = rendered.trim() ? rendered : el.textContent || "";
  return text.replace(/\u00a0/g, " ").replace(/\n$/, "");
}

/** 把纯文本写回 contenteditable；innerText 不可用时退回 textContent。 */
function writePromptText(el: HTMLElement, text: string) {
  if ("innerText" in el) el.innerText = text;
  else el.textContent = text;
}

function syncPromptDom() {
  const el = promptInput.value;
  if (!el) return;
  if (readPromptText(el) === prompt.value) return;
  writePromptText(el, prompt.value);
  if (!prompt.value) el.innerHTML = "";
}

function onPromptInput() {
  const el = promptInput.value;
  if (!el) return;
  if (!el.textContent?.trim() && !el.querySelector("img")) {
    el.innerHTML = "";
  }
  let text = readPromptText(el);
  if (text.length > 8000) {
    text = text.slice(0, 8000);
    writePromptText(el, text);
    el.focus();
  }
  prompt.value = text;
}

type PromptEditorHandler = {
  getSelectionText: () => string;
  paste: (text: string) => void;
  pasteFromClipboard: () => Promise<void>;
  deleteSelection: () => void;
  selectAll: () => void;
};

function ensurePromptCaret(el: HTMLElement) {
  el.focus();
  const selection = window.getSelection();
  if (!selection) return;
  if (selection.rangeCount > 0 && el.contains(selection.anchorNode)) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

function insertTextIntoPrompt(text: string) {
  const el = promptInput.value;
  if (!el || !text) return;
  ensurePromptCaret(el);
  let inserted = false;
  try {
    inserted = document.execCommand("insertText", false, text);
  } catch {
    inserted = false;
  }
  if (!inserted) {
    const selection = window.getSelection();
    const range =
      selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    if (!range) return;
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  onPromptInput();
}

function clipboardImageFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const direct = Array.from(data.files || []).filter((file) =>
    file.type.startsWith("image/"),
  );
  if (direct.length) return direct;
  const fromItems: File[] = [];
  for (const item of Array.from(data.items || [])) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (file) fromItems.push(file);
  }
  return fromItems;
}

function attachPromptEditorHandler(el: HTMLElement) {
  const target = el as HTMLElement & {
    __editorHandler?: PromptEditorHandler;
  };
  target.__editorHandler = {
    getSelectionText: () => {
      const selection = window.getSelection();
      if (
        !selection ||
        selection.rangeCount === 0 ||
        !el.contains(selection.anchorNode)
      ) {
        return "";
      }
      return selection.toString();
    },
    paste: (text: string) => {
      insertTextIntoPrompt(text);
    },
    pasteFromClipboard: async () => {
      const host = window as typeof window & {
        electronAPI?: { clipboardIPC?: { paste?: () => Promise<unknown> } };
      };
      ensurePromptCaret(el);
      if (host.electronAPI?.clipboardIPC?.paste) {
        await host.electronAPI.clipboardIPC.paste();
        return;
      }
      try {
        const text = await navigator.clipboard?.readText?.();
        if (text) insertTextIntoPrompt(text);
      } catch {
        // 浏览器不允许读取剪贴板时保持无操作
      }
    },
    deleteSelection: () => {
      const selection = window.getSelection();
      if (
        !selection ||
        selection.rangeCount === 0 ||
        !el.contains(selection.anchorNode)
      ) {
        return;
      }
      selection.deleteFromDocument();
      onPromptInput();
    },
    selectAll: () => {
      el.focus();
      const selection = window.getSelection();
      if (!selection) return;
      const range = document.createRange();
      range.selectNodeContents(el);
      selection.removeAllRanges();
      selection.addRange(range);
    },
  };
  el.setAttribute("data-editor-handler", "true");
}

function onPromptPaste(event: ClipboardEvent) {
  const images = clipboardImageFiles(event.clipboardData);
  if (images.length) {
    event.preventDefault();
    void addReferenceFiles(images);
    return;
  }
  const text = event.clipboardData?.getData("text/plain") || "";
  if (!text) return;
  event.preventDefault();
  insertTextIntoPrompt(text);
}

watch(
  promptInput,
  (el) => {
    if (!el) return;
    attachPromptEditorHandler(el);
    // 切换标签页会把输入框整块卸载，回到创作页时要把已输入文字写回新 DOM。
    void nextTick(syncPromptDom);
  },
  { flush: "post" },
);

watch(prompt, () => {
  void nextTick(syncPromptDom);
});

function panelLeftFor(anchor: HTMLElement | null, width: number): number {
  const composer = composerEl.value;
  if (!composer || !anchor) return 8;
  const composerRect = composer.getBoundingClientRect();
  const anchorRect = anchor.getBoundingClientRect();
  return Math.max(
    8,
    Math.min(anchorRect.left - composerRect.left - 8, composerRect.width - width - 8),
  );
}

function closePanels() {
  paramsOpen.value = false;
  atOpen.value = false;
  typeOpen.value = false;
  agentModelOpen.value = false;
}

function toggleModelPanel() {
  if (creationType.value === "agent") toggleAgentModelPanel();
  else toggleParamsPanel();
}

function toggleAgentModelPanel() {
  const wasOpen = agentModelOpen.value;
  closePanels();
  if (wasOpen) return;
  if (!agentModels.value.length) {
    showToast("没有支持工具调用的文本模型，请到设置中检查", "info");
    return;
  }
  agentModelOpen.value = true;
  void nextTick(() => {
    agentModelLeft.value = panelLeftFor(modelBtnEl.value, 320);
  });
}

function toggleTypePanel() {
  const wasOpen = typeOpen.value;
  closePanels();
  if (wasOpen) return;
  typeOpen.value = true;
  void nextTick(() => {
    typeLeft.value = panelLeftFor(typeBtnEl.value, 264);
  });
}

function toggleParamsPanel() {
  const wasOpen = paramsOpen.value;
  closePanels();
  if (wasOpen) return;
  paramsOpen.value = true;
  void nextTick(() => {
    modelLeft.value = panelLeftFor(modelBtnEl.value, 560);
  });
}

function toggleAtPanel() {
  const wasOpen = atOpen.value;
  closePanels();
  if (wasOpen) return;
  atOpen.value = true;
  void nextTick(() => {
    atLeft.value = panelLeftFor(atBtnEl.value, 240);
  });
}

function selectType(value: string) {
  closePanels();
  if (value === "agent" && !AGENT_DEV_MODE) return;
  const next: CreationType = value === "agent" ? "agent" : "image";
  creationType.value = next;
  try {
    window.localStorage.setItem(typeStorageKey, next);
  } catch {
    // 本地存储不可用时仅影响刷新记忆
  }
  if (next === "agent") {
    if (!agentModels.value.length) {
      showToast("没有支持工具调用的文本模型，请到设置中选择", "info");
    } else if (!preferences.value.agentModelId) {
      showToast("请先选择 Agent 模型", "info");
    }
  }
  void nextTick(() => {
    scrollToLatest(false);
    if (next === "agent") promptInput.value?.focus();
  });
}

function onWindowResize() {
  if (typeOpen.value) typeLeft.value = panelLeftFor(typeBtnEl.value, 264);
  if (paramsOpen.value) modelLeft.value = panelLeftFor(modelBtnEl.value, 560);
  if (atOpen.value) atLeft.value = panelLeftFor(atBtnEl.value, 240);
  if (agentModelOpen.value) agentModelLeft.value = panelLeftFor(modelBtnEl.value, 320);
}

function generationPayloadFromRound(round: GenerationRound): Record<string, unknown> | null {
  const entry = imageModels.value.find(
    (candidate) =>
      candidate.providerConfigId === round.providerConfigId &&
      candidate.model === round.model,
  );
  if (!entry) {
    showToast("原轮模型已不存在，请重新选择模型后再试", "error");
    return null;
  }
  const roundReferences = getRoundReferences(round);
  const references = roundReferences
    .map((item) => ({
      uploadId: item.uploadId || null,
      galleryId: item.galleryId || null,
    }))
    .filter((item) => item.uploadId || item.galleryId);
  if (round.mode === "image" && !references.length) {
    showToast("原轮参考图已不存在，无法再次生成", "error");
    return null;
  }
  return {
    mode: round.mode,
    prompt: round.prompt,
    negativePrompt: round.negativePrompt,
    ratio: round.ratio,
    size: round.size,
    count: round.count,
    quality: round.quality,
    background: round.background,
    outputFormat: round.outputFormat,
    compression: round.compression,
    moderation: round.moderation,
    seed:
      round.sendSeed && round.seed !== null && round.seed !== undefined
        ? round.seed
        : undefined,
    sendSeed: round.sendSeed === true,
    sendNegative: round.sendNegative === true,
    imageModelId: entry.id,
    references,
    referenceUploadId: references[0]?.uploadId || undefined,
    referenceGalleryId: references[0]?.galleryId || undefined,
  };
}

function retryRound(round: GenerationRound) {
  if (starting.value) return;
  const payload = generationPayloadFromRound(round);
  if (!payload) return;
  void dispatchGeneration(payload);
}

function markRoundCopied(round: GenerationRound) {
  copiedRoundId.value = round.id;
  if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer);
  copyFeedbackTimer = setTimeout(() => {
    if (copiedRoundId.value === round.id) copiedRoundId.value = "";
  }, 3000);
}

async function copyRoundPrompt(round: GenerationRound) {
  const text = round.prompt || "";
  if (!text) return;
  const host = window as typeof window & {
    electronAPI?: {
      clipboardIPC?: { writeText?: (value: string) => Promise<{ success?: boolean }> };
      clipboard?: { writeText?: (value: string) => void };
    };
  };
  let copied = false;
  try {
    const result = await host.electronAPI?.clipboardIPC?.writeText?.(text);
    if (result?.success) copied = true;
  } catch {
    copied = false;
  }
  if (!copied && host.electronAPI?.clipboard?.writeText) {
    try {
      host.electronAPI.clipboard.writeText(text);
      copied = true;
    } catch {
      copied = false;
    }
  }
  if (!copied && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      copied = false;
    }
  }
  if (!copied && typeof document.execCommand === "function") {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.top = "-1000px";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    el.setSelectionRange(0, el.value.length);
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    }
    el.remove();
  }
  if (copied) {
    markRoundCopied(round);
    showToast("已复制提示词", "success");
  } else {
    showToast("复制失败", "error");
  }
}

function applyTemplate(value: string) {
  prompt.value = value;
  showToast("已填入示例描述", "success");
}

/** 模板市场「使用此模板」：填 prompt、挂参考图、切回创作工作台 */
function applyMarketTemplate(payload: {
  prompt: string;
  references: ReferenceImage[];
  title: string;
}) {
  const text = String(payload?.prompt || "").trim();
  if (!text) {
    showToast("模板提示词为空", "error");
    return;
  }
  const clipped = text.length > 8000;
  prompt.value = clipped ? text.slice(0, 8000) : text;

  let list = Array.isArray(payload?.references) ? payload.references.filter(Boolean) : [];
  const limit = maxReferences.value || 0;
  if (limit > 0 && list.length > limit) {
    list = list.slice(0, limit);
    showToast(`当前模型最多支持 ${limit} 张参考图，已截断`, "info");
  }
  references.value = list;

  setView("create");
  showToast(
    clipped
      ? `已应用模板「${payload.title}」（提示词超过 8000 字已截断）`
      : `已应用模板「${payload.title}」`,
    "success",
  );
}

function defaultModelTarget(): ImageModelTarget {
  const entry = activeModelEntry.value;
  if (entry?.providerConfigId) {
    return { providerConfigId: entry.providerConfigId };
  }
  const provider = config.value?.imageProviders?.[0];
  return provider ? { providerConfigId: provider.id } : {};
}

async function refreshModels(target: ImageModelTarget = defaultModelTarget()) {
  const next: ImageModelTarget = {
    providerConfigId: String(target.providerConfigId || ""),
    ...(target.providerConfig ? { providerConfig: target.providerConfig } : {}),
  };
  refreshingModels.value = true;
  modelError.value = "";
  try {
    const result = await api.listModels(next);
    modelList.value = result.models || [];
    if (result.error) modelError.value = result.error;
    showToast(
      result.error
        ? `获取模型失败：${result.error}`
        : `已获取 ${modelList.value.length} 个上游模型（可能包含非生图模型）`,
      result.error ? "error" : "success",
    );
  } catch (error: any) {
    modelError.value = error?.message || String(error);
    modelList.value = [];
    showToast(modelError.value, "error");
  } finally {
    modelListTarget.value = next;
    refreshingModels.value = false;
  }
}

async function runTestConnection(target: ImageModelTarget = defaultModelTarget()) {
  testing.value = true;
  testResult.value = "";
  try {
    const result = await api.testConnection(target);
    testResult.value = `模型列表接口正常 · ${result.latencyMs}ms · ${result.modelCount} 个模型（不代表生图接口可用）`;
    showToast("模型列表接口正常；实际生图需模型支持 /images/*", "success");
  } catch (error: any) {
    testResult.value = error?.message || "连接失败";
    showToast(testResult.value, "error");
  } finally {
    testing.value = false;
  }
}

async function saveSettings(payload: SaveSettingsPayload) {
  try {
    const saved = await api.saveSettings(payload);
    config.value = saved.config;
    settings.value = saved.settings;
    providers.value = saved.providers || [];
    preferences.value = saved.preferences;
    applyPreferences(saved.preferences);
    const entries = saved.config.imageModels || [];
    const preferred = saved.preferences.imageModelId;
    model.value = entries.some((entry) => entry.id === preferred)
      ? preferred
      : entries[0]?.id || "";
    await loadGallery(true);
    await refreshRounds(true);
    showToast("设置已保存", "success");
  } catch (error: any) {
    showToast(error?.message || "设置保存失败", "error");
  }
}

function onKeydown(event: KeyboardEvent) {
  if (
    view.value === "create" &&
    event.key === "Escape" &&
    (paramsOpen.value || atOpen.value || typeOpen.value || agentModelOpen.value)
  ) {
    closePanels();
    return;
  }
  if (view.value !== "create") return;
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    if (canSubmit.value) void submitComposer();
  }
}

function onWindowPointerDown(event: MouseEvent) {
  if (!paramsOpen.value && !atOpen.value && !typeOpen.value && !agentModelOpen.value) {
    return;
  }
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.closest(".panel")) return;
  const trigger = paramsOpen.value
    ? modelBtnEl.value
    : agentModelOpen.value
      ? modelBtnEl.value
      : atOpen.value
        ? atBtnEl.value
        : typeBtnEl.value;
  if (trigger?.contains(target)) return;
  closePanels();
}

onMounted(() => {
  void bootstrap();
  window.addEventListener("keydown", onKeydown);
  window.addEventListener("mousedown", onWindowPointerDown, true);
  window.addEventListener("resize", onWindowResize);
});

onBeforeUnmount(() => {
  if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer);
  window.removeEventListener("keydown", onKeydown);
  window.removeEventListener("mousedown", onWindowPointerDown, true);
  window.removeEventListener("resize", onWindowResize);
  closeRoundEvents();
  closeAgent();
  if (toastTimer.value) clearTimeout(toastTimer.value);
  if (searchTimer.value) clearTimeout(searchTimer.value);
  if (preferenceSaveTimer) clearTimeout(preferenceSaveTimer);
});
</script>
