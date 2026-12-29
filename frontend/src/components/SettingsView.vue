<template>
  <section class="settings-view">
    <div class="wb-settings">
      <header class="wb-settings-heading">
        <div>
          <h2>创作设置</h2>
          <p>供应商、模型与默认参数都在这一页配置。</p>
        </div>
        <span class="wb-settings-badge" :title="buildInfo?.hash || ''">build {{ buildInfo?.buildId || 'dev' }}</span>
      </header>

      <div class="wb-settings-layout">
        <aside class="wb-provider-list" aria-label="设置导航">
          <button
            type="button"
            class="wb-provider wb-general-item"
            :class="{ selected: isGeneral }"
            :aria-pressed="isGeneral"
            @click="showGeneral"
          >
            <span class="wb-provider-icon"><Settings20Regular /></span>
            <span class="wb-provider-copy"><strong>通用设置</strong></span>
          </button>

          <button
            type="button"
            class="wb-provider wb-chat-item"
            :class="{ selected: isChat }"
            :aria-pressed="isChat"
            @click="showChat"
          >
            <span class="wb-provider-icon"><Image20Regular /></span>
            <span class="wb-provider-copy"><strong>会话生图</strong></span>
          </button>

          <div class="wb-sidebar-divider"></div>
          <div class="wb-settings-eyebrow">供应商</div>
          <button
            v-for="provider in providers"
            :key="provider.id"
            type="button"
            class="wb-provider"
            :class="{ selected: activeSection === 'provider' && provider.id === selectedProviderId }"
            :aria-pressed="activeSection === 'provider' && provider.id === selectedProviderId"
            @click="selectProvider(provider.id)"
          >
            <span class="wb-provider-icon">
              <span
                v-if="providerLogo(provider)"
                class="wb-brand-mark"
                :data-brand="providerLogo(provider)?.preset"
                v-html="providerLogo(provider)?.markup"
              ></span>
              <Cloud20Regular v-else-if="provider.kind === 'host'" />
              <Key20Regular v-else />
            </span>
            <span class="wb-provider-copy"><strong>{{ providerName(provider) }}</strong></span>
            <span
              v-if="!providerHasKey(provider)"
              class="wb-provider-warn"
              title="缺少 API Key"
            >!</span>
            <span class="wb-provider-count">{{ modelsOf(provider.id).length }}</span>
          </button>

          <p v-if="!providers.length" class="wb-provider-note">
            还没有供应商。
          </p>

          <GdButton plain block class="wb-provider-add" @click="openAddProvider">
            <template #icon><Add16Regular /></template>
            添加供应商
          </GdButton>

          <div class="wb-settings-security">
            <Settings20Regular />
            <p>手动供应商的 API Key 只写入插件数据目录，已保存的 Key 不会回显。</p>
          </div>
        </aside>

        <div class="wb-settings-content">
          <template v-if="isGeneral">
            <section class="wb-settings-card" aria-labelledby="prompt-title">
              <header>
                <div>
                  <h3 id="prompt-title">提示词优化</h3>
                </div>
              </header>
              <div class="wb-settings-fields">
                <div class="wb-settings-field wb-settings-wide">
                  <div class="wb-settings-inline">
                    <div class="wb-settings-field">
                      <label>提示词供应商</label>
                      <GdSelect
                        v-model="promptProviderId"
                        :options="promptProviderOptions"
                        placeholder="选择供应商"
                        aria-label="提示词供应商"
                      />
                    </div>
                    <div class="wb-settings-field">
                      <label>提示词优化模型</label>
                      <GdSelect
                        v-model="draft.promptModelId"
                        :options="promptModelOptions"
                        :disabled="!promptProviderId"
                        placeholder="选择文本模型"
                        aria-label="提示词优化模型"
                      />
                    </div>
                  </div>
                  <small>
                    工作台没有会话，未选择时不会静默调用。
                    <template v-if="promptModelError">（{{ promptModelError }}）</template>
                  </small>
                </div>
              </div>
            </section>

            <section v-if="agentDevMode" class="wb-settings-card" aria-labelledby="agent-mode-title">
              <header>
                <div>
                  <h3 id="agent-mode-title">Agent 模式</h3>
                  <p>Agent 只带一个生图工具，不加载宿主技能、MCP 或其他工具。</p>
                </div>
              </header>
              <div class="wb-settings-fields">
                <div class="wb-settings-field wb-settings-wide">
                  <label>Agent 文本模型</label>
                  <GdSelect
                    v-model="draft.agentModelId"
                    :options="agentModelOptions"
                    placeholder="选择支持工具调用的文本模型"
                    aria-label="Agent 文本模型"
                  />
                  <small>
                    只列出声明了 tools 能力的文本模型；未选择时 Agent 模式不可用。
                    <template v-if="promptModelError">（{{ promptModelError }}）</template>
                  </small>
                </div>
              </div>
            </section>

            <section class="wb-settings-card" aria-labelledby="defaults-title">
              <header>
                <div>
                  <h3 id="defaults-title">图像生成默认参数</h3>
                  <p>保存时同步到工作台；每次生成前仍可单独调整。</p>
                </div>
              </header>
              <div class="wb-settings-fields wb-settings-grid">
                <div class="wb-settings-field">
                  <label>默认尺寸</label>
                  <GdSelect v-model="workflow.defaultSize" :options="sizeOptions" aria-label="默认尺寸" />
                </div>
                <div class="wb-settings-field">
                  <label>请求超时（秒）</label>
                  <GdInputNumber v-model="workflow.timeoutSec" :min="30" :max="600" />
                  <small>同步请求等待上限；阿里云异步任务会轮询到完成，最长约 10 分钟。</small>
                </div>
                <div class="wb-settings-field">
                  <label>最大并发请求数</label>
                  <GdInputNumber v-model="workflow.maxConcurrency" :min="1" :max="16" aria-label="最大并发请求数" />
                  <small>同时向上游发起的批次请求上限，默认 4。</small>
                </div>
                <div class="wb-settings-field">
                  <label>每批最大数量 n</label>
                  <GdInputNumber v-model="workflow.batchSize" :min="1" :max="maxCount" aria-label="每批最大数量" />
                  <small>每次上游请求携带的 n，默认 1；生成总数会按 n 拆成多批。</small>
                </div>
                <div class="wb-settings-field">
                  <label>图生图通道</label>
                  <GdSelect
                    v-model="workflow.i2iTransport"
                    :options="transportOptions"
                    aria-label="图生图通道"
                  />
                </div>
                <div class="wb-settings-field">
                  <label>默认画幅</label>
                  <GdSelect v-model="draft.ratio" :options="ratioOptions" aria-label="默认画幅" />
                </div>
                <div class="wb-settings-field">
                  <label>每次生成数量</label>
                  <GdInputNumber v-model="draft.count" :min="1" :max="maxCount" aria-label="默认生成数量" />
                </div>
                <div class="wb-settings-field">
                  <label>质量</label>
                  <GdSelect v-model="draft.quality" :options="qualityOptions" aria-label="默认质量" />
                </div>
                <div class="wb-settings-field">
                  <label>背景</label>
                  <GdSelect v-model="draft.background" :options="backgroundOptions" aria-label="默认背景" />
                </div>
                <div class="wb-settings-field">
                  <label>输出格式</label>
                  <GdSelect v-model="draft.outputFormat" :options="formatOptions" aria-label="默认输出格式" />
                </div>
                <div class="wb-settings-field">
                  <label>压缩率</label>
                  <GdInputNumber v-model="draft.compression" :min="0" :max="100" aria-label="默认压缩率" />
                  <small>仅 jpeg / webp 生效。</small>
                </div>
                <div class="wb-settings-field wb-settings-wide">
                  <label>模板市场地址</label>
                  <GdInput
                    v-model="workflow.templateMarketUrl"
                    placeholder="https://cdn.jsdelivr.net/gh/<owner>/<repo>@main/index.json"
                    aria-label="模板市场地址"
                  />
                  <small>
                    模板清单（index.json）的地址：支持 jsDelivr / raw.githubusercontent / GitHub 仓库页地址；留空恢复默认。
                  </small>
                </div>
              </div>
              <div v-if="supportsSeed" class="wb-settings-toggle">
                <div>
                  <strong>默认随机种子</strong>
                  <small>关闭后可锁定当前种子，便于复现。</small>
                </div>
                <GdSwitch v-model="draft.randomSeed" aria-label="默认随机种子" />
              </div>
              <div v-if="supportsSeed" class="wb-settings-toggle">
                <div>
                  <strong>发送 seed 扩展参数</strong>
                  <small>向上游发送 seed 扩展参数。</small>
                </div>
                <GdSwitch v-model="draft.sendSeed" aria-label="发送 seed 扩展参数" />
              </div>
              <div v-if="supportsNegativePrompt" class="wb-settings-toggle">
                <div>
                  <strong>发送 negative_prompt 扩展参数</strong>
                  <small>向上游发送负面提示词扩展参数。</small>
                </div>
                <GdSwitch v-model="draft.sendNegative" aria-label="发送负面提示词扩展参数" />
              </div>
            </section>
          </template>

          <template v-else-if="isChat">
            <section class="wb-settings-card" aria-labelledby="chat-title">
              <header>
                <div>
                  <h3 id="chat-title">会话生图</h3>
                  <p>启用后向对话 AI 注册一个图片生成工具；未启用时 AI 不可见。</p>
                </div>
              </header>
              <div class="wb-settings-fields">
                <div class="wb-settings-field wb-settings-wide wb-chat-enable">
                  <div class="wb-chat-enable-copy">
                    <label>注册生图工具</label>
                    <small>勾选后，对话中的 AI 可以调用该工具生成图片。关闭后立即从工具列表移除。</small>
                  </div>
                  <GdSwitch v-model="chatTool.enabled" aria-label="注册生图工具" />
                </div>
                <template v-if="chatTool.enabled">
                  <div class="wb-settings-field wb-settings-wide wb-chat-model-field">
                    <div class="wb-chat-model-copy">
                      <label>生图模型</label>
                      <small>对话里生图固定使用该模型；模型被删除后需要在这里重新选择，否则工具会报错。</small>
                    </div>
                    <div class="wb-chat-model-control">
                      <GdSelect
                        v-model="chatTool.modelId"
                        :options="chatModelOptions"
                        placeholder="选择生图模型"
                        aria-label="会话生图默认模型"
                      />
                    </div>
                  </div>
                  <div class="wb-settings-field wb-settings-wide">
                    <label>指导提示词</label>
                    <GdInput
                      v-model="chatTool.prompt"
                      type="textarea"
                      :rows="8"
                      aria-label="会话生图指导提示词"
                    />
                    <small>直接作为工具描述注入给 AI；提到模型/模型名的句子会自动移除。</small>
                  </div>
                </template>
              </div>
            </section>
          </template>

          <template v-else-if="currentProvider">
            <section class="wb-settings-card" aria-labelledby="providers-title">
              <header>
                <div>
                  <h3 id="providers-title">供应商与模型</h3>
                </div>
                <span class="wb-settings-badge">{{ currentModels.length }} 个模型</span>
              </header>

              <div class="wb-settings-fields">
                <template v-if="currentProvider.kind === 'host'">
                  <div class="wb-settings-field">
                    <label>供应商名称</label>
                    <GdInput v-model="currentProvider.name" placeholder="供应商名称" />
                  </div>
                  <div class="wb-settings-field">
                    <label>宿主供应商</label>
                    <GdInput :model-value="currentHostName" disabled />
                  </div>
                  <div class="wb-settings-field">
                    <label>API 地址覆盖 <span>可选</span></label>
                    <GdInput v-model="currentProvider.baseUrl" placeholder="留空使用宿主供应商的地址" />
                  </div>
                </template>
                <template v-else>
                  <div class="wb-settings-field">
                    <label>供应商名称</label>
                    <GdInput v-model="currentProvider.name" placeholder="例如 Agnes 中转" />
                  </div>
                  <div class="wb-settings-field wb-settings-wide">
                    <label>服务商</label>
                    <div class="wb-preset-grid" role="group" aria-label="供应商服务商">
                      <button
                        v-for="preset in PROVIDER_PRESETS"
                        :key="preset.id"
                        type="button"
                        class="wb-preset"
                        :class="{ selected: currentPresetId === preset.id }"
                        :data-preset="preset.id"
                        :aria-pressed="currentPresetId === preset.id"
                        @click="chooseCurrentPreset(preset.id)"
                      >
                        <span class="wb-preset-logo" :data-brand="preset.id">
                          <span v-if="preset.icon" class="wb-brand-mark" v-html="preset.icon"></span>
                          <Key20Regular v-else />
                        </span>
                        <span class="wb-preset-copy">
                          <strong>{{ preset.label }}</strong>
                          <small>{{ preset.hint }}</small>
                        </span>
                      </button>
                    </div>
                    <small>{{ presetHint(currentPresetId) }}</small>
                  </div>
                  <div class="wb-settings-field">
                    <label>API 地址</label>
                    <GdInput
                      v-model="currentProvider.baseUrl"
                      :placeholder="presetById(currentPresetId).placeholder"
                    />
                  </div>
                  <div class="wb-settings-field">
                    <label>API Key</label>
                    <GdInput
                      v-model="currentProvider.apiKey"
                      type="password"
                      show-password
                      :placeholder="
                        currentProvider.hasApiKey && !currentProvider.clearApiKey
                          ? '已配置，留空保持原值'
                          : 'sk-...'
                      "
                    />
                    <GdButton
                      v-if="currentProvider.hasApiKey && !currentProvider.clearApiKey"
                      link
                      type="danger"
                      class="wb-key-clear"
                      @click="clearProviderKey"
                    >
                      清除已保存 Key
                    </GdButton>
                  </div>
                </template>

                <div class="wb-settings-field wb-settings-wide">
                  <div class="wb-provider-actions">
                    <span>
                      {{ providerHasKey(currentProvider) ? "凭据已配置" : "凭据未配置" }}
                      <template v-if="!currentProvider.available"> · 宿主供应商不可用</template>
                    </span>
                    <GdButton plain type="danger" @click="askDeleteProvider">删除供应商</GdButton>
                  </div>
                </div>

                <div class="wb-settings-field wb-settings-wide">
                  <label>
                    图像模型
                    <span>{{ currentModels.length }} 个</span>
                  </label>
                  <div class="wb-model-toolbar">
                    <GdInput v-model="modelFilter" placeholder="筛选已添加模型…" clearable />
                  </div>
                  <div class="wb-model-list" role="list">
                    <div
                      v-for="entry in filteredCurrentModels"
                      :key="entry.id"
                      class="wb-model-row"
                      role="listitem"
                    >
                      <span class="wb-model-name" :title="entry.model">{{ entry.model }}</span>
                      <label class="wb-model-refs" title="该模型最多支持的参考图数量">
                        <span>参考图</span>
                        <GdInputNumber
                          v-model="entry.maxReferences"
                          :min="1"
                          :max="10"
                          size="small"
                          aria-label="最多参考图数量"
                        />
                      </label>
                      <button
                        type="button"
                        class="wb-model-remove"
                        :aria-label="`移除模型 ${entry.model}`"
                        title="移除模型（保存后生效）"
                        @click="removeModelEntry(entry)"
                      >
                        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="M3 5h14"></path>
                          <path d="M7.5 3h5"></path>
                          <path d="M5 5l.7 11a1 1 0 0 0 1 .9h6.6a1 1 0 0 0 1-.9L15 5"></path>
                          <path d="M8.5 8v6M11.5 8v6"></path>
                        </svg>
                        <span>移除</span>
                      </button>
                    </div>
                    <p v-if="!filteredCurrentModels.length" class="wb-model-empty">
                      {{
                        modelFilter
                          ? "没有匹配的模型"
                          : "当前供应商还没有模型；点「获取模型」选择，或直接输入模型 ID。"
                      }}
                    </p>
                  </div>
                  <div class="wb-model-add">
                    <GdInput
                      v-model="newModelId"
                      placeholder="添加模型 ID，例如 Qwen/Qwen-Image"
                      @keydown.enter="addModelById"
                    />
                    <GdButton plain :disabled="!newModelId.trim()" @click="addModelById">
                      添加模型
                    </GdButton>
                    <GdButton plain :loading="refreshingModels" @click="openModelPicker">
                      获取模型
                    </GdButton>
                  </div>
                </div>
              </div>

              <footer>
                <span>{{ testResult || "尚未验证真实连接" }}</span>
                <div class="wb-settings-footer-actions">
                  <GdButton
                    plain
                    :loading="testing"
                    :disabled="!currentProvider"
                    @click="emit('test', currentTarget())"
                  >
                    测试连接
                  </GdButton>
                </div>
              </footer>
            </section>
          </template>

          <div v-else class="wb-settings-card">
            <div class="wb-provider-empty">
              <p>还没有供应商。先添加一个宿主供应商或手动 API。</p>
              <GdButton type="primary" @click="openAddProvider">
                <template #icon><Add16Regular /></template>
                添加供应商
              </GdButton>
            </div>
          </div>

          <p v-if="feedback" class="wb-settings-feedback" :class="{ error: invalid }" role="status">{{ feedback }}</p>
          <section v-if="isGeneral" class="wb-settings-card" aria-labelledby="storage-title">
            <header>
              <div>
                <h3 id="storage-title">工作目录</h3>
                <p>轮次数据和图片保存位置；插件设置始终保存在插件数据目录。</p>
              </div>
            </header>
            <div class="wb-settings-fields">
              <div class="wb-settings-field wb-settings-wide">
                <label>工作目录</label>
                <GdInput
                  v-model="workflow.storageDir"
                  placeholder="留空使用插件数据目录，例如 D:\AI\image-workbench"
                  aria-label="工作目录"
                />
                <small>必须是绝对路径。切换目录后，旧目录中的轮次和图片不会自动迁移。</small>
              </div>
            </div>
          </section>

          <div class="wb-settings-save">
            <span>{{ dirty ? "有未保存的修改" : "配置已同步" }}</span>
            <div>
              <GdButton plain @click="resetDraft">
                <ArrowClockwise20Regular class="wb-settings-button-icon" />
                还原修改
              </GdButton>
              <GdButton type="primary" @click="save">保存并应用</GdButton>
            </div>
          </div>
        </div>
      </div>
    </div>

    <GdDialog
      v-model="addProviderOpen"
      title="添加供应商"
      size="md"
      align-center
      :append-to-body="false"
    >
      <div class="wb-provider-dialog">
        <div class="wb-provider-dialog-field">
          <label>供应商类型</label>
          <GdViewSwitch v-model="newProviderKind" :items="providerKindOptions" />
        </div>
        <template v-if="newProviderKind === 'host'">
          <div class="wb-provider-dialog-field">
            <label>宿主供应商</label>
            <GdSelect
              v-model="newHostProviderId"
              :options="hostProviderOptions"
              placeholder="选择宿主供应商"
              aria-label="宿主供应商"
            />
            <small v-if="!props.providers.length" class="wb-provider-dialog-hint">
              宿主还没有可用的模型供应商。请先在「设置 → 模型供应商」添加并启用一个，再回到这里选择；
              也可以改用「手动供应商」直接填地址与 Key。
            </small>
          </div>
          <div class="wb-provider-dialog-field">
            <label>供应商名称</label>
            <GdInput v-model="newHostProviderName" placeholder="供应商名称" />
          </div>
        </template>
        <template v-else>
          <div class="wb-provider-dialog-field">
            <label>服务商</label>
            <div class="wb-preset-grid" role="group" aria-label="服务商预设">
              <button
                v-for="preset in PROVIDER_PRESETS"
                :key="preset.id"
                type="button"
                class="wb-preset"
                :class="{ selected: newPresetId === preset.id }"
                :data-preset="preset.id"
                :aria-pressed="newPresetId === preset.id"
                @click="choosePreset(preset.id)"
              >
                <span class="wb-preset-logo" :data-brand="preset.id">
                  <span v-if="preset.icon" class="wb-brand-mark" v-html="preset.icon"></span>
                  <Key20Regular v-else />
                </span>
                <span class="wb-preset-copy">
                  <strong>{{ preset.label }}</strong>
                  <small>{{ preset.hint }}</small>
                </span>
              </button>
            </div>
            <small>{{ presetHint(newPresetId) }}</small>
          </div>
          <div class="wb-provider-dialog-field">
            <label>供应商名称</label>
            <GdInput v-model="activePresetDraft.name" placeholder="例如 Agnes 中转" />
          </div>
          <div class="wb-provider-dialog-field">
            <label>API 地址</label>
            <GdInput v-model="activePresetDraft.baseUrl" :placeholder="activePreset.placeholder" />
          </div>
          <div class="wb-provider-dialog-field">
            <label>API Key</label>
            <GdInput v-model="newApiKey" type="password" show-password placeholder="sk-..." />
          </div>
        </template>
      </div>
      <template #footer>
        <div class="wb-dialog-actions">
          <GdButton plain @click="addProviderOpen = false">取消</GdButton>
          <GdButton type="primary" :disabled="!canAddProvider" @click="addProvider">
            添加
          </GdButton>
        </div>
      </template>
    </GdDialog>

    <GdDialog
      v-model="deleteProviderOpen"
      title="删除供应商"
      size="sm"
      align-center
      :append-to-body="false"
    >
      <p class="wb-confirm-copy">
        确定删除「{{ providerToDelete ? providerName(providerToDelete) : "" }}」及其
        {{ providerToDelete ? modelsOf(providerToDelete.id).length : 0 }} 个模型？
      </p>
      <template #footer>
        <div class="wb-dialog-actions">
          <GdButton plain @click="deleteProviderOpen = false">取消</GdButton>
          <GdButton type="danger" @click="deleteProvider">删除</GdButton>
        </div>
      </template>
    </GdDialog>

    <GdDialog
      v-model="modelPickerOpen"
      title="获取图像模型"
      size="md"
      align-center
      :append-to-body="false"
    >
      <div class="wb-model-picker">
        <div class="wb-model-picker-head">
          <div class="wb-model-picker-meta">
            <strong>{{ pickerProviderLabel }}</strong>
            <span>{{ pickerTotalCount }} 个模型 · 已添加 {{ pickerAddedCount }} 个</span>
          </div>
          <GdButton plain size="small" :loading="modelPickerLoading" @click="reloadModelPicker">
            重新获取
          </GdButton>
        </div>
        <GdInput v-model="modelPickerFilter" placeholder="筛选模型…" clearable />
        <p class="wb-model-picker-hint">
          {{
            currentProvider?.protocol === "dashscope-images"
              ? "上游会混有聊天等模型；当前协议已接入 qwen-image 系列（3.0 / 2.1 / 2.0），只勾选这些图像模型。"
              : "上游通常混有聊天、嵌入等模型，只勾选支持 /images/* 的生图模型。"
          }}
        </p>
        <p v-if="imageModelError" class="wb-model-picker-error" role="alert">{{ imageModelError }}</p>
        <div class="wb-model-picker-list">
          <p v-if="modelPickerLoading && !pickerRows.length" class="wb-model-picker-state">
            正在获取模型…
          </p>
          <p v-else-if="!pickerRows.length" class="wb-model-picker-state">
            {{ modelPickerFilter ? "没有匹配的模型" : "上游没有返回模型，或当前供应商不可用。" }}
          </p>
          <div v-for="row in pickerRows" :key="row.model" class="wb-model-row">
            <GdCheckbox
              :model-value="row.added || pickerSelected.includes(row.model)"
              :disabled="row.added"
              @change="(checked) => togglePickerModel(row.model, checked)"
            >
              <span class="wb-model-name" :title="row.model">{{ row.model }}</span>
            </GdCheckbox>
            <span v-if="row.added" class="wb-model-added">已添加</span>
          </div>
        </div>
      </div>
      <template #footer>
        <div class="wb-dialog-actions">
          <GdButton plain @click="modelPickerOpen = false">取消</GdButton>
          <GdButton type="primary" :disabled="!pickerSelected.length" @click="confirmModelPicker">
            添加所选{{ pickerSelected.length ? ` (${pickerSelected.length})` : "" }}
          </GdButton>
        </div>
      </template>
    </GdDialog>
  </section>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import {
  Add16Regular,
  ArrowClockwise20Regular,
  Cloud20Regular,
  Image20Regular,
  Key20Regular,
  Settings20Regular,
} from "@vicons/fluent";
import {
  DEFAULT_PRESET_ID,
  PROVIDER_PRESETS,
  brandIconFor,
  matchPresetId,
  presetById,
} from "../brands";
import type { ProviderPresetId } from "../brands";
import type {
  BuildInfo,
  Capabilities,
  ImageModelEntry,
  ImageModelTarget,
  ImageProviderConfig,
  ImageProviderDraft,
  Preferences,
  PromptModelOption,
  ProviderOption,
  PublicConfig,
  SaveSettingsPayload,
  SettingsConfig,
} from "../types";

interface ProviderDraftView extends ImageProviderConfig {
  apiKey: string;
  clearApiKey: boolean;
}

const props = defineProps<{
  config: PublicConfig | null;
  settings: SettingsConfig | null;
  providers: ProviderOption[];
  buildInfo: BuildInfo | null;
  capabilities: Capabilities | null;
  preferences: Preferences;
  agentDevMode?: boolean;
  testing: boolean;
  testResult: string;
  refreshingModels: boolean;
  modelCatalog: string[];
  modelCatalogTarget: ImageModelTarget | null;
  imageModelError: string;
  promptModels: PromptModelOption[];
  promptModelError: string;
}>();

const emit = defineEmits<{
  save: [payload: SaveSettingsPayload];
  test: [target: ImageModelTarget | null];
  "refresh-models": [target: ImageModelTarget];
}>();

const draft = reactive<Preferences>({ ...props.preferences });
const DEFAULT_CHAT_TOOL_PROMPT =
  "Generate an image for the user when they ask for one. Keep the image prompt faithful to the user's intent and do not add unrelated elements.";
const workflow = reactive({
  defaultSize: props.settings?.defaultSize || "1024x1024",
  storageDir: props.settings?.storageDir || "",
  timeoutSec: Number(props.settings?.timeoutSec) || 120,
  i2iTransport: props.settings?.i2iTransport || "auto",
  maxConcurrency: Number(props.settings?.maxConcurrency) || 4,
  batchSize: Number(props.settings?.batchSize) || 1,
  templateMarketUrl: props.settings?.templateMarketUrl || "",
});
const chatTool = reactive({
  enabled: props.settings?.chatToolEnabled === true,
  modelId: props.settings?.chatToolModelId || "",
  prompt: props.settings?.chatToolPrompt || DEFAULT_CHAT_TOOL_PROMPT,
});
const providers = reactive<ProviderDraftView[]>([]);
const models = reactive<ImageModelEntry[]>([]);
const selectedProviderId = ref("");
const activeSection = ref<"general" | "chat" | "provider">("general");
const modelFilter = ref("");
const newModelId = ref("");
const feedback = ref("");
const invalid = ref(false);

/** 预设卡片的补充说明：保留阿里云的协议细节。 */
function presetHint(id: ProviderPresetId): string {
  if (id === "aliyun") {
    return "阿里云百炼：模型列表走 compatible-mode，生图走 DashScope 原生协议。地址填百炼根域名或业务空间域名，不要带 /api/v1。";
  }
  if (id === "openai") {
    return "OpenAI 官方接口：/images/generations 与 /images/edits，官方地址已预填。";
  }
  return "OpenAI 图像兼容：/images/generations 与 /images/edits；地址需包含 /v1，可指向任意中转。";
}

function defaultMaxReferences(protocol: string | undefined, model: string): number {
  if (protocol === "dashscope-images") {
    if (/^qwen-image-2\.1/i.test(model)) return 10;
    if (/^qwen-image-(3\.0|2\.0)/i.test(model)) return 3;
  }
  return 1;
}

function toProviderView(provider: ImageProviderConfig): ProviderDraftView {
  return {
    ...provider,
    protocol: provider.protocol || "openai-images",
    hostProviderId: provider.hostProviderId || "",
    baseUrl: provider.baseUrl || "",
    apiKey: "",
    clearApiKey: false,
  };
}

function syncFromSettings() {
  providers.splice(
    0,
    providers.length,
    ...(props.settings?.imageProviders || []).map(toProviderView),
  );
  models.splice(
    0,
    models.length,
    ...(props.settings?.imageModels || []).map((entry) => ({
      ...entry,
      maxReferences: Math.max(1, Math.min(10, Number(entry.maxReferences) || 1)),
    })),
  );
  workflow.defaultSize = props.settings?.defaultSize || "1024x1024";
  workflow.storageDir = props.settings?.storageDir || "";
  workflow.timeoutSec = Number(props.settings?.timeoutSec) || 120;
  workflow.i2iTransport = props.settings?.i2iTransport || "auto";
  workflow.maxConcurrency = Number(props.settings?.maxConcurrency) || 4;
  workflow.batchSize = Number(props.settings?.batchSize) || 1;
  workflow.templateMarketUrl = props.settings?.templateMarketUrl || "";
  chatTool.enabled = props.settings?.chatToolEnabled === true;
  chatTool.modelId = props.settings?.chatToolModelId || "";
  chatTool.prompt = props.settings?.chatToolPrompt || DEFAULT_CHAT_TOOL_PROMPT;
  const wanted = props.preferences.lastProviderConfigId;
  selectedProviderId.value =
    (wanted && providers.some((provider) => provider.id === wanted)
      ? wanted
      : providers[0]?.id) || "";
  if (!providers.length) {
    activeSection.value = "general";
  } else if (
    activeSection.value === "provider" &&
    !providers.some((provider) => provider.id === selectedProviderId.value)
  ) {
    selectedProviderId.value = providers[0].id;
  }
}

syncFromSettings();

const isGeneral = computed(() => activeSection.value === "general");
const isChat = computed(() => activeSection.value === "chat");
const supportsSeed = computed(
  () =>
    props.capabilities?.params.seed === true ||
    models.some((entry) => entry.capabilities?.params?.seed === true),
);
const supportsNegativePrompt = computed(
  () =>
    props.capabilities?.params.negativePrompt === true ||
    models.some((entry) => entry.capabilities?.params?.negativePrompt === true),
);

function showGeneral() {
  activeSection.value = "general";
  if (modelPickerOpen.value) modelPickerOpen.value = false;
}

function showChat() {
  activeSection.value = "chat";
  if (modelPickerOpen.value) modelPickerOpen.value = false;
}

watch(
  () => chatTool.enabled,
  (enabled) => {
    if (enabled && !chatTool.modelId) {
      chatTool.modelId = models[0]?.id || "";
    }
  },
);

function selectProvider(providerId: string) {
  selectedProviderId.value = providerId;
  activeSection.value = "provider";
}

const maxCount = computed(() => props.capabilities?.maxCount || 4);

const currentProvider = computed(() =>
  activeSection.value === "provider"
    ? providers.find((provider) => provider.id === selectedProviderId.value) || null
    : null,
);
const currentModels = computed(() =>
  models.filter((entry) => entry.providerConfigId === selectedProviderId.value),
);
const chatModelOptions = computed(() =>
  models.map((entry) => {
    const provider = providers.find((item) => item.id === entry.providerConfigId);
    return {
      label: provider ? `${entry.model} · ${providerName(provider)}` : entry.model,
      value: entry.id,
    };
  }),
);
const filteredCurrentModels = computed(() => {
  const query = modelFilter.value.trim().toLowerCase();
  if (!query) return currentModels.value;
  return currentModels.value.filter((entry) => entry.model.toLowerCase().includes(query));
});
const currentHostName = computed(() => {
  const provider = currentProvider.value;
  if (!provider || provider.kind !== "host") return "";
  return hostProviderMap.value.get(provider.hostProviderId)?.name || "宿主供应商";
});

const hostProviderMap = computed(
  () => new Map(props.providers.map((provider) => [provider.id, provider])),
);

/** 供应商行左侧的品牌图标；查不到品牌时由模板回退到通用图标。 */
const providerLogoMap = computed(() => {
  const map: Record<string, { preset: ProviderPresetId; markup: string } | null> = {};
  for (const provider of providers) {
    const host =
      provider.kind === "host" ? hostProviderMap.value.get(provider.hostProviderId) : null;
    map[provider.id] = brandIconFor({
      kind: provider.kind,
      protocol: provider.protocol,
      baseUrl: provider.baseUrl,
      label:
        provider.kind === "host"
          ? `${host?.name || ""} ${host?.type || ""}`.trim() || provider.name
          : provider.name,
    });
  }
  return map;
});

function providerLogo(provider: ProviderDraftView) {
  return providerLogoMap.value[provider.id] || null;
}

function providerName(provider: ProviderDraftView): string {
  if (provider.kind === "host") {
    return provider.name || hostProviderMap.value.get(provider.hostProviderId)?.name || "宿主供应商";
  }
  return provider.name || "手动供应商";
}

function providerHasKey(provider: ProviderDraftView): boolean {
  if (provider.kind === "host") {
    return hostProviderMap.value.get(provider.hostProviderId)?.hasCredentials === true;
  }
  return (
    (!provider.clearApiKey && provider.hasApiKey) || provider.apiKey.trim().length > 0
  );
}

function modelsOf(providerId: string): ImageModelEntry[] {
  return models.filter((entry) => entry.providerConfigId === providerId);
}

function toDraftProvider(provider: ProviderDraftView): ImageProviderDraft {
  if (provider.kind === "host") {
    return {
      id: provider.id,
      kind: "host",
      name: provider.name,
      hostProviderId: provider.hostProviderId,
      baseUrl: provider.baseUrl.trim(),
    };
  }
  return {
    id: provider.id,
    kind: "manual",
    protocol: provider.protocol || "openai-images",
    name: provider.name,
    baseUrl: provider.baseUrl.trim(),
    ...(provider.apiKey.trim() ? { apiKey: provider.apiKey.trim() } : {}),
    ...(provider.clearApiKey ? { clearApiKey: true } : {}),
  };
}

function currentTarget(): ImageModelTarget | null {
  const provider = currentProvider.value;
  if (!provider) return null;
  return {
    providerConfigId: provider.id,
    providerConfig: toDraftProvider(provider),
  };
}

const catalogMatchesTarget = computed(() => {
  const target = props.modelCatalogTarget;
  const provider = currentProvider.value;
  if (!target || !provider) return false;
  const config = target.providerConfig;
  return (
    target.providerConfigId === provider.id &&
    String(config?.baseUrl || "") === provider.baseUrl.trim() &&
    String(config?.protocol || "openai-images") ===
      String(provider.protocol || "openai-images") &&
    String(config?.hostProviderId || "") === String(provider.hostProviderId || "")
  );
});

function snapshot(): string {
  return JSON.stringify({
    preferences: { ...draft },
    providers: providers.map((provider) => ({
      ...provider,
      apiKey: "",
      clearApiKey: provider.clearApiKey === true,
    })),
    models: models.map((entry) => ({ ...entry })),
    workflow: { ...workflow },
    chatTool: { ...chatTool },
  });
}
const saved = ref(snapshot());

watch(
  () => props.preferences,
  (value) => {
    Object.assign(draft, value);
    saved.value = snapshot();
    feedback.value = "";
    invalid.value = false;
  },
  { deep: true },
);

watch(
  () => props.settings,
  () => {
    syncFromSettings();
    saved.value = snapshot();
    feedback.value = "";
    invalid.value = false;
  },
  { deep: true },
);

watch(
  () => props.providers,
  () => {
    for (const provider of providers) {
      if (provider.kind !== "host") continue;
      const host = hostProviderMap.value.get(provider.hostProviderId);
      provider.hasApiKey = host?.hasCredentials === true;
      provider.available = Boolean(host);
      if (host?.name) provider.name = host.name;
    }
  },
  { deep: true },
);

watch(selectedProviderId, () => {
  modelFilter.value = "";
  if (modelPickerOpen.value) modelPickerOpen.value = false;
});

watch(
  () => currentProvider.value?.apiKey,
  (value) => {
    if (value?.trim() && currentProvider.value) {
      currentProvider.value.clearApiKey = false;
    }
  },
);

const dirty = computed(() => snapshot() !== saved.value);

function clearProviderKey() {
  const provider = currentProvider.value;
  if (!provider) return;
  provider.apiKey = "";
  provider.clearApiKey = true;
  provider.hasApiKey = false;
}

function removeModelEntry(entry: ImageModelEntry) {
  const index = models.findIndex(
    (item) =>
      item.id === entry.id ||
      (item.providerConfigId === entry.providerConfigId &&
        item.model === entry.model),
  );
  if (index >= 0) models.splice(index, 1);
}

function addModelEntry(model: string): boolean {
  const providerId = selectedProviderId.value;
  const value = String(model || "").trim();
  if (!providerId || !value) return false;
  const id = `${providerId}:${value}`;
  if (models.some((entry) => entry.id === id)) return false;
  models.push({
    id,
    providerConfigId: providerId,
    model: value,
    maxReferences: defaultMaxReferences(currentProvider.value?.protocol, value),
  });
  return true;
}

function addModelById() {
  const value = newModelId.value.trim();
  if (!value) return;
  if (addModelEntry(value)) newModelId.value = "";
}

const modelPickerOpen = ref(false);
const modelPickerLoading = ref(false);
const modelPickerFilter = ref("");
const pickerSelected = ref<string[]>([]);

const pickerProviderLabel = computed(() =>
  currentProvider.value ? providerName(currentProvider.value) : "",
);
const pickerTotalCount = computed(() => props.modelCatalog.length);
const pickerAddedCount = computed(() => {
  const added = new Set(currentModels.value.map((entry) => entry.model));
  return props.modelCatalog.filter((model) => added.has(model)).length;
});
const pickerRows = computed(() => {
  if (!catalogMatchesTarget.value) return [];
  const query = modelPickerFilter.value.trim().toLowerCase();
  const added = new Set(currentModels.value.map((entry) => entry.model));
  return props.modelCatalog
    .filter((model) => model && (!query || model.toLowerCase().includes(query)))
    .map((model) => ({ model, added: added.has(model) }))
    .sort(
      (a, b) => Number(a.added) - Number(b.added) || a.model.localeCompare(b.model),
    );
});

function openModelPicker() {
  if (!currentProvider.value) return;
  modelPickerFilter.value = "";
  pickerSelected.value = [];
  modelPickerOpen.value = true;
  modelPickerLoading.value = !catalogMatchesTarget.value;
  const target = currentTarget();
  if (target) emit("refresh-models", target);
}

function reloadModelPicker() {
  const target = currentTarget();
  if (!target) return;
  modelPickerLoading.value = true;
  emit("refresh-models", target);
}

function togglePickerModel(model: string, checked: boolean) {
  if (checked) {
    if (!pickerSelected.value.includes(model)) {
      pickerSelected.value = [...pickerSelected.value, model];
    }
    return;
  }
  pickerSelected.value = pickerSelected.value.filter((item) => item !== model);
}

function confirmModelPicker() {
  for (const model of pickerSelected.value) addModelEntry(model);
  modelPickerOpen.value = false;
}

watch(modelPickerOpen, (open) => {
  if (open) return;
  pickerSelected.value = [];
  modelPickerFilter.value = "";
  modelPickerLoading.value = false;
});

watch([() => props.refreshingModels, catalogMatchesTarget], ([busy, matches]) => {
  if (!modelPickerOpen.value) return;
  if (busy) {
    modelPickerLoading.value = true;
    return;
  }
  if (matches) modelPickerLoading.value = false;
});

watch(
  () => props.imageModelError,
  (value) => {
    if (modelPickerOpen.value && value) modelPickerLoading.value = false;
  },
);

const addProviderOpen = ref(false);
const newProviderKind = ref<"host" | "manual">("host");
const newHostProviderId = ref("");
/** 宿主供应商分支的名称。 */
const newHostProviderName = ref("");
const newPresetId = ref<ProviderPresetId>(DEFAULT_PRESET_ID);
const newApiKey = ref("");
/** 每个预设各自保存一份输入，切换预设时互不覆盖。 */
const newPresetDrafts = reactive<Record<ProviderPresetId, { baseUrl: string; name: string }>>({
  openai: { baseUrl: "", name: "" },
  aliyun: { baseUrl: "", name: "" },
  custom: { baseUrl: "", name: "" },
});
const providerKindOptions = [
  { label: "宿主供应商", value: "host" },
  { label: "手动供应商", value: "manual" },
];
const hostProviderOptions = computed(() =>
  props.providers.map((provider) => ({
    label: `${provider.name || provider.id}${provider.hasCredentials ? "" : "（缺少 Key）"}`,
    value: provider.id,
  })),
);
const activePreset = computed(() => presetById(newPresetId.value));
const activePresetDraft = computed(() => newPresetDrafts[newPresetId.value]);
const canAddProvider = computed(() => {
  if (newProviderKind.value === "host") {
    return Boolean(newHostProviderId.value);
  }
  return Boolean(activePresetDraft.value.baseUrl.trim());
});

function uniqueHostName(host: ProviderOption): string {
  const base = host.name || host.id;
  let name = base;
  let index = 2;
  while (
    providers.some(
      (provider) =>
        provider.kind === "host" &&
        provider.hostProviderId === host.id &&
        provider.name === name,
    )
  ) {
    name = `${base} ${index}`;
    index += 1;
  }
  return name;
}

/** 手动供应商的默认名称：预设名优先，重名时加序号。 */
function uniqueManualName(base: string): string {
  const fallback =
    base || `手动供应商 ${providers.filter((provider) => provider.kind === "manual").length + 1}`;
  let name = fallback;
  let index = 2;
  while (providers.some((provider) => provider.name === name)) {
    name = `${fallback} ${index}`;
    index += 1;
  }
  return name;
}

/** 打开弹窗时把每个预设恢复成「预设默认值」，各自互不影响。 */
function resetPresetDrafts() {
  for (const preset of PROVIDER_PRESETS) {
    newPresetDrafts[preset.id] = {
      baseUrl: preset.prefillBaseUrl,
      name: uniqueManualName(preset.defaultName),
    };
  }
}

function openAddProvider() {
  addProviderOpen.value = true;
  newApiKey.value = "";
  newPresetId.value = DEFAULT_PRESET_ID;
  resetPresetDrafts();
  // 类型固定从第一项「宿主供应商」开始；没有宿主时给出引导而不是偷偷切到手动。
  newProviderKind.value = "host";
  const host = props.providers[0];
  newHostProviderId.value = host?.id || "";
  newHostProviderName.value = host ? uniqueHostName(host) : "";
}

watch(
  () => [newProviderKind.value, newHostProviderId.value] as const,
  ([kind, hostId]) => {
    if (kind !== "host") return;
    const host = props.providers.find((provider) => provider.id === hostId);
    if (host) newHostProviderName.value = uniqueHostName(host);
  },
);

function choosePreset(id: ProviderPresetId) {
  // 切预设只切换当前编辑对象，各自的输入状态都留在 newPresetDrafts 里。
  newPresetId.value = id;
}

const currentPresetId = computed<ProviderPresetId>(() =>
  matchPresetId({
    protocol: currentProvider.value?.protocol,
    baseUrl: currentProvider.value?.baseUrl,
  }),
);

/** 已建供应商按「供应商 + 预设」记住各自改过的地址。 */
const providerPresetDrafts = reactive<
  Record<string, Partial<Record<ProviderPresetId, string>>>
>({});

function chooseCurrentPreset(id: ProviderPresetId) {
  const provider = currentProvider.value;
  if (!provider || provider.kind !== "manual") return;
  const from = currentPresetId.value;
  if (from === id) return;
  const drafts = (providerPresetDrafts[provider.id] ||= {});
  drafts[from] = provider.baseUrl;
  provider.protocol = presetById(id).protocol;
  provider.baseUrl = drafts[id] ?? presetById(id).prefillBaseUrl;
}

function addProvider() {
  if (newProviderKind.value === "host") {
    const host = props.providers.find((provider) => provider.id === newHostProviderId.value);
    if (!host) return;
    const id = `host:${host.id}:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const name = newHostProviderName.value.trim() || uniqueHostName(host);
    providers.push({
      id,
      kind: "host",
      protocol: "openai-images",
      name,
      hostProviderId: host.id,
      baseUrl: "",
      hasApiKey: host.hasCredentials,
      available: true,
      apiKey: "",
      clearApiKey: false,
    });
    selectedProviderId.value = id;
  } else {
    const baseUrl = activePresetDraft.value.baseUrl.trim().replace(/\/+$/, "");
    if (!baseUrl) return;
    const id = `manual:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const name = activePresetDraft.value.name.trim() || "手动供应商";
    providers.push({
      id,
      kind: "manual",
      protocol: activePreset.value.protocol,
      name,
      hostProviderId: "",
      baseUrl,
      hasApiKey: Boolean(newApiKey.value.trim()),
      available: true,
      apiKey: newApiKey.value.trim(),
      clearApiKey: false,
    });
    selectedProviderId.value = id;
  }
  activeSection.value = "provider";
  addProviderOpen.value = false;
}

const deleteProviderOpen = ref(false);
const providerToDeleteId = ref("");
const providerToDelete = computed(
  () => providers.find((provider) => provider.id === providerToDeleteId.value) || null,
);

function askDeleteProvider() {
  const provider = currentProvider.value;
  if (!provider) return;
  providerToDeleteId.value = provider.id;
  deleteProviderOpen.value = true;
}

function deleteProvider() {
  const id = providerToDeleteId.value;
  const index = providers.findIndex((provider) => provider.id === id);
  if (index < 0) return;
  providers.splice(index, 1);
  for (let i = models.length - 1; i >= 0; i -= 1) {
    if (models[i].providerConfigId === id) models.splice(i, 1);
  }
  if (selectedProviderId.value === id) {
    selectedProviderId.value = providers[Math.min(index, providers.length - 1)]?.id || "";
  }
  activeSection.value = providers.length ? "provider" : "general";
  deleteProviderOpen.value = false;
  providerToDeleteId.value = "";
}

function resetDraft() {
  const previous = JSON.parse(saved.value) as {
    preferences: Preferences;
    providers: ProviderDraftView[];
    models: ImageModelEntry[];
    workflow: {
      defaultSize: string;
      storageDir: string;
      timeoutSec: number;
      i2iTransport: string;
      maxConcurrency: number;
      batchSize: number;
      templateMarketUrl: string;
    };
    chatTool: { enabled: boolean; modelId: string; prompt: string };
  };
  Object.assign(draft, previous.preferences);
  providers.splice(0, providers.length, ...previous.providers.map((provider) => ({ ...provider })));
  models.splice(0, models.length, ...previous.models.map((entry) => ({ ...entry })));
  Object.assign(workflow, previous.workflow);
  Object.assign(chatTool, previous.chatTool);
  if (!providers.some((provider) => provider.id === selectedProviderId.value)) {
    selectedProviderId.value = providers[0]?.id || "";
  }
  feedback.value = "已还原到上次保存的配置。";
  invalid.value = false;
}

function save() {
  if (!draft.ratio || !Number.isFinite(Number(draft.count))) {
    invalid.value = true;
    feedback.value = "请填写有效的默认画幅与生成数量。";
    return;
  }
  if (!providers.length) {
    invalid.value = true;
    feedback.value = "请至少添加一个供应商。";
    return;
  }
  for (const provider of providers) {
    if (provider.kind === "host" && !provider.hostProviderId) {
      invalid.value = true;
      feedback.value = "宿主供应商配置不完整。";
      return;
    }
    if (provider.kind === "manual" && !provider.baseUrl.trim()) {
      invalid.value = true;
      feedback.value = `请填写「${providerName(provider)}」的 API 地址。`;
      return;
    }
  }

  if (chatTool.enabled && !models.length) {
    invalid.value = true;
    feedback.value = "启用会话生图前请先添加生图模型。";
    return;
  }
  if (chatTool.enabled && !chatTool.modelId) {
    invalid.value = true;
    feedback.value = "请为会话生图选择生图模型。";
    return;
  }
  if (chatTool.enabled && !models.some((entry) => entry.id === chatTool.modelId)) {
    invalid.value = true;
    feedback.value = "会话生图所选模型已不存在，请重新选择。";
    return;
  }
  invalid.value = false;
  const payload: SaveSettingsPayload = {
    preferences: {
      ...draft,
      ...(supportsSeed.value ? {} : { sendSeed: false, randomSeed: true }),
      ...(supportsNegativePrompt.value ? {} : { sendNegative: false }),
      lastProviderConfigId: selectedProviderId.value,
    },
    config: {
      imageProviders: providers.map((provider) => toDraftProvider(provider)),
      imageModels: models.map((entry) => ({
        providerConfigId: entry.providerConfigId,
        model: entry.model,
        maxReferences: Math.max(1, Math.min(10, Number(entry.maxReferences) || 1)),
      })),
      defaultSize: workflow.defaultSize,
      storageDir: workflow.storageDir.trim(),
      chatToolEnabled: chatTool.enabled,
      chatToolModelId: chatTool.modelId,
      chatToolPrompt: chatTool.prompt.trim() || DEFAULT_CHAT_TOOL_PROMPT,
      timeoutSec: Math.max(30, Math.min(600, Number(workflow.timeoutSec) || 120)),
      i2iTransport: workflow.i2iTransport as SettingsConfig["i2iTransport"],
      maxConcurrency: Math.max(1, Math.min(16, Number(workflow.maxConcurrency) || 4)),
      batchSize: Math.max(1, Math.min(maxCount.value, Number(workflow.batchSize) || 1)),
      templateMarketUrl: workflow.templateMarketUrl.trim(),
    },
  };
  saved.value = snapshot();
  feedback.value = "已保存并应用到工作台。";
  emit("save", payload);
}

/* ---------- 提示词优化模型 ---------- */

const promptProviderId = ref("");

function promptModelName(modelId: string): string {
  const index = modelId.indexOf(":");
  return index >= 0 ? modelId.slice(index + 1) : modelId;
}

const promptProviderOptions = computed(() => {
  const options = new Map<string, string>();
  for (const model of props.promptModels) {
    if (model.providerId && !options.has(model.providerId)) {
      options.set(model.providerId, model.providerName || model.providerId);
    }
  }
  if (promptProviderId.value && !options.has(promptProviderId.value)) {
    options.set(promptProviderId.value, "已保存的供应商");
  }
  return Array.from(options, ([value, label]) => ({ label, value }));
});

const promptModelOptions = computed(() => {
  const options = props.promptModels
    .filter((model) => model.providerId === promptProviderId.value)
    .map((model) => ({ label: model.name, value: model.id }));
  if (draft.promptModelId && !options.some((option) => option.value === draft.promptModelId)) {
    options.push({ label: promptModelName(draft.promptModelId), value: draft.promptModelId });
  }
  return [{ label: "未选择（提示词优化不可用）", value: "" }, ...options];
});

const agentModelOptions = computed(() => {
  const options = props.promptModels
    .filter(
      (model) =>
        Array.isArray(model.features) && model.features.includes("tools"),
    )
    .map((model) => ({
      label: `${model.name} · ${model.providerName || model.providerId || "文本模型"}`,
      value: model.id,
    }));
  if (
    draft.agentModelId &&
    !options.some((option) => option.value === draft.agentModelId)
  ) {
    options.push({
      label: promptModelName(draft.agentModelId),
      value: draft.agentModelId,
    });
  }
  return [{ label: "未选择（Agent 模式不可用）", value: "" }, ...options];
});

function syncPromptProvider() {
  if (draft.promptModelId) {
    const selected = props.promptModels.find((model) => model.id === draft.promptModelId);
    promptProviderId.value = selected?.providerId || draft.promptModelId.split(":")[0] || "";
    return;
  }
  if (
    promptProviderId.value &&
    props.promptModels.length &&
    !props.promptModels.some((model) => model.providerId === promptProviderId.value)
  ) {
    promptProviderId.value = "";
  }
  if (!promptProviderId.value) {
    const first = props.promptModels.find((model) => model.providerId);
    if (first) promptProviderId.value = first.providerId;
  }
}

watch(() => props.promptModels, syncPromptProvider, { immediate: true });
watch(() => draft.promptModelId, syncPromptProvider);
watch(promptProviderId, (value) => {
  if (!draft.promptModelId) return;
  const selected = props.promptModels.find((model) => model.id === draft.promptModelId);
  if (selected && selected.providerId !== value) draft.promptModelId = "";
});

/* ---------- 选项 ---------- */

const sizeOptions = computed(() => {
  const values = new Set([
    "1024x1024",
    "1536x1024",
    "1024x1536",
    "1152x896",
    "896x1152",
  ]);
  if (workflow.defaultSize) values.add(workflow.defaultSize);
  if (props.settings?.defaultSize) values.add(props.settings.defaultSize);
  return Array.from(values).map((value) => ({ label: value, value }));
});

const transportOptions = [
  { label: "自动（优先 edits）", value: "auto" },
  { label: "标准 /images/edits", value: "edits" },
  { label: "generations.image 扩展", value: "generations-image" },
];

const ratioOptions = computed(() =>
  (props.capabilities?.ratios || ["1:1", "4:3", "16:9", "3:4", "9:16"]).map((value) => ({
    label: value,
    value,
  })),
);
const qualityOptions = computed(() =>
  (props.capabilities?.params.quality || ["auto", "low", "medium", "high"]).map((value) => ({
    label: value,
    value,
  })),
);
const backgroundOptions = computed(() =>
  (props.capabilities?.params.background || ["auto", "opaque", "transparent"]).map((value) => ({
    label: value,
    value,
  })),
);
const formatOptions = computed(() =>
  (props.capabilities?.params.outputFormat || ["png", "jpeg", "webp"]).map((value) => ({
    label: value,
    value,
  })),
);
</script>

<style scoped>
.wb-settings{max-width:1100px;margin:0 auto;padding:28px 28px 28px 16px;color:var(--gd-color-text)}
.wb-settings-heading,.wb-settings-card>header,.wb-settings-card>footer,.wb-settings-toggle,.wb-settings-save{display:flex;align-items:center;justify-content:space-between;gap:16px}
.wb-settings-heading{margin-bottom:26px}.wb-settings h2{font-size:20px;font-weight:600;line-height:28px;margin:0}.wb-settings p{margin:6px 0 0;color:var(--gd-color-text-gray);font-size:13px;line-height:21px}
.wb-settings-badge{font-size:11px;white-space:nowrap;color:var(--gd-color-text-gray);background:var(--gd-color-bg-hover);padding:3px 9px;border-radius:6px}
.wb-settings-layout{display:grid;grid-template-columns:238px minmax(0,1fr);gap:26px;align-items:start}.wb-provider-list{position:sticky;top:0}.wb-settings-eyebrow{color:var(--gd-color-text-gray);font-size:12px;margin-bottom:12px}
.wb-provider{width:100%;height:32px;display:flex;align-items:center;text-align:left;gap:6px;padding:0 8px;margin-bottom:2px;border:1px solid transparent;border-radius:8px;color:var(--gd-color-text);background:transparent;cursor:pointer;white-space:normal}.wb-provider:hover{background:var(--gd-color-sidebar-bg-hover)!important;color:var(--gd-color-sidebar-text-hover)}.wb-provider.selected,.wb-provider.selected:hover{background:var(--gd-color-sidebar-bg-active)!important;color:var(--gd-color-sidebar-text-active)}.wb-provider:focus-visible{outline:2px solid var(--gd-color-primary);outline-offset:2px}
.wb-provider-icon{display:flex;align-items:center;justify-content:center;width:24px;height:24px;flex-shrink:0;background:var(--gd-color-bg-hover);border-radius:6px;color:var(--gd-color-text-gray)}.wb-provider-icon svg{width:16px;height:16px}.wb-provider-copy{flex:1;min-width:0}.wb-provider-copy strong{font-size:13px;font-weight:500;display:block;line-height:19px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wb-provider-copy small{display:block;font-size:11px;color:var(--gd-color-text-gray);line-height:18px;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wb-provider-count{flex:none;font-size:11px;color:var(--gd-color-text-gray);font-variant-numeric:tabular-nums}.wb-general-item{margin-bottom:2px}.wb-sidebar-divider{height:1px;background:var(--gd-color-border);margin:4px 10px 10px}.wb-provider-warn{flex:none;width:16px;height:16px;border-radius:50%;background:var(--gd-color-danger,#c44455);color:#fff;font-size:11px;line-height:16px;text-align:center}.wb-provider-note{padding:6px 10px}.wb-provider-add{margin-top:6px}.wb-settings-security{display:flex;gap:8px;border-top:1px solid var(--gd-color-border);margin:20px 10px 0;padding-top:16px;color:var(--gd-color-text-gray)}.wb-settings-security>svg{width:16px;height:16px;flex-shrink:0;margin-top:4px}.wb-settings-security p{font-size:11px;margin:0;line-height:19px}
.wb-settings-content{min-width:0}.wb-settings-card{border:1px solid var(--gd-color-border);border-radius:10px;margin-bottom:18px;background:var(--gd-color-surface,#fff);overflow:hidden}.wb-settings-card>header{padding:19px 22px 0}.wb-settings h3{margin:0;font-size:15px;line-height:22px;font-weight:600}.wb-settings-card>header p{font-size:12px;margin-top:3px}.wb-settings-fields{padding:20px 22px;display:grid;gap:18px}.wb-settings-field{min-width:0;display:flex;flex-direction:column;gap:7px}.wb-settings-field :deep(.gd-view-switch){align-self:flex-start}.wb-settings-field :deep(.gd-input){background-color:var(--gd-color-input-bg,var(--gd-color-surface,#fff))}.wb-settings-field :deep(input:-webkit-autofill){-webkit-box-shadow:0 0 0 1000px var(--gd-color-input-bg,#fff) inset;-webkit-text-fill-color:var(--gd-color-text)}.wb-settings-field>label{font-size:13px;line-height:20px;height:20px;display:flex;align-items:center;gap:5px}.wb-settings-field label>span{font-size:11px;line-height:20px;color:var(--gd-color-text-gray);flex:none}.wb-settings-field>small{color:var(--gd-color-text-gray);font-size:11px;line-height:18px}.wb-settings-field :deep(.gd-input-number){width:100%}.wb-model-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.wb-model-toolbar :deep(.gd-input){flex:1;min-width:160px}.wb-model-list{max-height:280px;overflow:auto;border:1px solid var(--gd-color-border);border-radius:8px;background:var(--gd-color-surface,#fff)}.wb-model-row{display:flex;align-items:center;min-width:0;gap:10px;padding:5px 8px;border-radius:6px}.wb-model-row:hover{background:var(--gd-color-bg-hover)}.wb-model-row :deep(.gd-checkbox){flex:1;min-width:0}.wb-model-refs{display:flex;align-items:center;gap:6px;flex:none;color:var(--gd-color-text-gray);font-size:11px;line-height:16px}.wb-model-refs :deep(.gd-input){width:76px}.wb-model-remove{width:auto;height:24px;flex:none;padding:0 6px;border:0;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;gap:4px;background:transparent;color:var(--gd-color-text-gray);font-size:11px;line-height:16px;cursor:pointer}.wb-model-remove:hover{background:var(--gd-color-bg-hover);color:var(--gd-color-danger,#c44455)}.wb-model-remove svg{width:14px;height:14px}.wb-model-row :deep(.gd-checkbox__label){flex:1;min-width:0}.wb-model-name{flex:1;min-width:0;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}.wb-model-empty{margin:0;padding:18px 12px;text-align:center;font-size:12px;color:var(--gd-color-text-gray)}.wb-model-add{display:flex;align-items:center;gap:8px}.wb-model-add :deep(.gd-input){flex:1;min-width:0}.wb-provider-actions{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:12px;color:var(--gd-color-text-gray)}.wb-provider-empty{padding:28px 12px;border:1px dashed var(--gd-color-border);border-radius:8px;text-align:center}.wb-provider-empty p{margin:0 0 14px;color:var(--gd-color-text-gray);font-size:12px}.wb-key-clear{align-self:flex-start}
.wb-settings-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.wb-settings-inline{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}.wb-settings-wide{grid-column:1/-1}.wb-settings-card>footer{padding:12px 22px;border-top:1px solid var(--gd-color-border);font-size:11px;color:var(--gd-color-text-gray)}.wb-settings-footer-actions{display:flex;gap:8px}.wb-settings-toggle{margin:0 22px;padding:16px 0;border-top:1px solid var(--gd-color-border)}.wb-settings-toggle strong{font-size:13px;font-weight:400;display:block}.wb-settings-toggle small{color:var(--gd-color-text-gray);font-size:11px;line-height:18px;display:block;margin-top:4px}.wb-settings-toggle :deep(.gd-switch){flex-shrink:0}
.wb-settings-save{padding:4px 0 12px;font-size:12px;color:var(--gd-color-text-gray)}.wb-settings-save>div{display:flex;gap:10px}.wb-settings-button-icon{width:16px;height:16px}.wb-settings-feedback{border:1px solid var(--gd-color-border);padding:12px 14px;border-radius:8px;margin-bottom:16px!important}.wb-settings-feedback.error{color:var(--gd-color-danger,#c44455);border-color:currentColor}
.wb-provider-dialog{display:flex;flex-direction:column;gap:14px}.wb-provider-dialog-field{display:flex;flex-direction:column;gap:7px}.wb-provider-dialog-field :deep(.gd-view-switch){align-self:flex-start}.wb-provider-dialog-field>label{font-size:13px;line-height:20px}.wb-provider-dialog-field>small{font-size:11px;line-height:18px;color:var(--gd-color-text-gray)}.wb-dialog-actions{display:flex;justify-content:flex-end;gap:8px}.wb-confirm-copy{margin:0;font-size:13px;line-height:21px;color:var(--gd-color-text)}
.wb-model-picker{display:flex;flex-direction:column;gap:12px}.wb-model-picker-head{display:flex;align-items:center;justify-content:space-between;gap:12px}.wb-model-picker-meta{display:flex;flex-direction:column;gap:2px;min-width:0}.wb-model-picker-meta strong{font-size:13px;line-height:20px;font-weight:500}.wb-model-picker-meta span{font-size:11px;line-height:18px;color:var(--gd-color-text-gray)}.wb-model-picker-hint{margin:0;font-size:11px;line-height:18px;color:var(--gd-color-text-gray)}.wb-model-picker-list{max-height:360px;overflow:auto;border:1px solid var(--gd-color-border);border-radius:8px;padding:4px}.wb-model-picker-state{margin:0;padding:24px 12px;text-align:center;font-size:12px;color:var(--gd-color-text-gray)}.wb-model-picker-error{margin:0;font-size:12px;line-height:18px;color:var(--gd-color-danger,#c44455)}.wb-model-added{flex:none;padding:0 6px;border-radius:4px;background:var(--gd-color-bg-hover);font-size:10px;line-height:16px;color:var(--gd-color-text-gray)}
@media(max-width:1000px){.wb-settings{padding:24px 20px 24px 16px}.wb-settings-layout{grid-template-columns:205px minmax(0,1fr);gap:18px}.wb-settings-heading{align-items:flex-start}}
@media(max-width:780px){.wb-settings{padding:18px 16px}.wb-settings-layout{grid-template-columns:minmax(0,1fr)}.wb-provider-list{position:static}.wb-provider-list .wb-provider{margin-bottom:5px}.wb-settings-security{display:none}.wb-settings-heading{margin-bottom:18px}.wb-settings-card>header{padding:16px 16px 0}.wb-settings-fields{padding:18px 16px}.wb-settings-toggle{margin:0 16px}.wb-settings-card>footer{padding:12px 16px}.wb-settings-save{flex-wrap:wrap}.wb-settings-save>div{margin-left:auto}}
@media(max-width:420px){.wb-settings-grid,.wb-settings-inline{grid-template-columns:minmax(0,1fr)}.wb-model-add{flex-direction:column;align-items:stretch}.wb-settings{padding:22px 16px}.wb-settings-card>footer{align-items:flex-start;flex-direction:column}}
.wb-chat-enable{flex-direction:row;align-items:center;justify-content:space-between;gap:16px}
.wb-chat-enable-copy{display:flex;flex-direction:column;gap:7px;min-width:0}
.wb-chat-model-field{flex-direction:row;align-items:center;justify-content:space-between;gap:24px;padding-top:16px;border-top:1px solid var(--gd-color-border)}
.wb-chat-model-copy{display:flex;flex-direction:column;gap:4px;min-width:0}
.wb-chat-model-copy label{display:flex;height:20px;align-items:center;font-size:13px;line-height:20px}
.wb-chat-model-copy small{color:var(--gd-color-text-gray);font-size:11px;line-height:18px}
.wb-chat-model-control{display:flex;flex:none;width:360px;max-width:100%;min-width:0;flex-direction:column;gap:7px}
@media(max-width:1000px){.wb-chat-model-field{flex-direction:column;align-items:stretch;gap:12px}.wb-chat-model-control{width:100%}}
/* 品牌图标与「服务商」预设卡片 */
.wb-brand-mark{display:block;width:16px;height:16px;color:var(--gd-color-text,#242424)}
.wb-brand-mark :deep(svg){display:block;width:100%;height:100%}
.wb-provider-icon .wb-brand-mark{width:18px;height:18px}
.wb-brand-mark[data-brand="aliyun"]{color:#ff6a00}
.wb-preset-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.wb-preset{display:flex;align-items:center;gap:10px;min-width:0;padding:9px 11px;border:1px solid var(--gd-color-border);border-radius:9px;background:var(--gd-color-surface,#fff);color:var(--gd-color-text);text-align:left;cursor:pointer;transition:border-color .15s ease,background-color .15s ease}
/* 宿主 preview.css 的 button:hover 规则特异性很高，这里用 !important 保证
   已选中态在悬停时依然显示选中底色，而不是等鼠标移开才变色。 */
.wb-preset:hover{background:var(--gd-color-bg-hover)!important}
.wb-preset.selected,
.wb-preset.selected:hover,
.wb-preset.selected:focus-visible{border-color:var(--gd-color-primary)!important;background:color-mix(in srgb,var(--gd-color-primary) 12%,var(--gd-color-surface,#fff))!important}
.wb-preset:focus-visible{outline:2px solid var(--gd-color-primary);outline-offset:2px}
.wb-preset-logo{flex:none;display:grid;place-items:center;width:28px;height:28px;border-radius:7px;background:var(--gd-color-bg-hover);color:var(--gd-color-text-gray)}
.wb-preset-logo :deep(svg){display:block;width:18px;height:18px}
.wb-preset-logo[data-brand="aliyun"] :deep(svg){fill:#ff6a00}
.wb-preset-copy{min-width:0;display:flex;flex-direction:column;gap:2px}
.wb-preset-copy strong{font-size:12.5px;font-weight:500;line-height:17px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-preset-copy small{font-size:10.5px;line-height:15px;color:var(--gd-color-text-gray);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-provider-dialog-hint{display:block;padding:8px 10px;border-radius:7px;background:var(--gd-color-bg-hover);color:var(--gd-color-text-gray);font-size:11px;line-height:18px}
@media(max-width:720px){.wb-preset-grid{grid-template-columns:minmax(0,1fr)}}
</style>
