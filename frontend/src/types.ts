export interface GalleryItem {
  id: string;
  file: string;
  mediaType: string;
  bytes: number;
  width: number | null;
  height: number | null;
  prompt: string;
  negativePrompt: string;
  model: string;
  provider: string;
  mode: "text" | "image";
  operation?: "inpaint" | "";
  size: string;
  ratio: string;
  seed: number | null;
  quality: string;
  background: string;
  outputFormat: string;
  createdAt: number;
  parentId: string | null;
  revisedPrompt: string | null;
}

export interface GalleryPage {
  items: GalleryItem[];
  total: number;
  offset: number;
  limit: number;
  nextOffset: number | null;
}

export type ImageProtocol = "openai-images" | "dashscope-images";

/** 插件供应商配置（公共视图，不含 Key）。 */
export interface ImageProviderConfig {
  id: string;
  kind: "host" | "manual";
  protocol?: ImageProtocol;
  name: string;
  hostProviderId: string;
  baseUrl: string;
  hasApiKey: boolean;
  available: boolean;
}

/** 保存时提交的供应商草稿；已有手动供应商 Key 留空表示保持。 */
export interface ImageProviderDraft {
  id?: string;
  kind: "host" | "manual";
  protocol?: ImageProtocol;
  name?: string;
  hostProviderId?: string;
  baseUrl?: string;
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface ImageModelEntry {
  id: string;
  providerConfigId: string;
  model: string;
  /** 该模型允许附加的参考图上限。 */
  maxReferences: number;
  /** 后端按协议与该模型推导出的能力；保存配置时忽略。 */
  capabilities?: Capabilities;
}

/** 设置页按供应商拉模型 / 测试连接。 */
export interface ImageModelTarget {
  providerConfigId?: string;
  providerConfig?: ImageProviderDraft;
}

export interface PublicConfig {
  imageProviders: ImageProviderConfig[];
  imageModels: ImageModelEntry[];
  defaultSize: string;
  storageDir: string;
  chatToolEnabled: boolean;
  chatToolModelId: string;
  chatToolPrompt: string;
  timeoutSec: number;
  i2iTransport: "auto" | "edits" | "generations-image";
  maxConcurrency: number;
  batchSize: number;
  templateMarketUrl: string;
}

export interface Capabilities {
  modes: string[];
  mask?: boolean;
  maskFormat?: "alpha" | "binary";
  maxCount: number;
  maxReferences?: number;
  resolutions?: string[];
  ratios: string[];
  sizes: Record<string, [number, number]>;
  params: {
    quality: string[];
    background: string[];
    outputFormat: string[];
    compression: boolean;
    moderation: string[];
    seed: boolean;
    negativePrompt: boolean;
  };
}

export interface Preferences {
  ratio: string;
  resolution: string;
  count: number;
  quality: string;
  background: string;
  outputFormat: string;
  compression: number;
  moderation: string;
  randomSeed: boolean;
  sendSeed: boolean;
  sendNegative: boolean;
  /** 提示词优化使用的文本模型；空字符串表示未选择。 */
  promptModelId: string;
  /** Agent 模式使用的、支持 tools 的文本模型；空字符串表示未选择。 */
  agentModelId: string;
  /** 工作台当前选中的图像模型条目；空字符串表示未选择。 */
  imageModelId: string;
  /** 设置页上次选中的供应商配置；只影响编辑体验。 */
  lastProviderConfigId: string;
}

export interface PromptModelOption {
  id: string;
  name: string;
  providerId: string;
  providerName: string;
  features?: string[];
  inputCapabilities?: string[];
}

export interface ProviderOption {
  id: string;
  name: string;
  type: string;
  protocol: string;
  apiUrl: string;
  baseUrl: string;
  hasCredentials: boolean;
}

export interface SettingsConfig {
  imageProviders: ImageProviderConfig[];
  imageModels: ImageModelEntry[];
  defaultSize: string;
  storageDir: string;
  chatToolEnabled: boolean;
  chatToolModelId: string;
  chatToolPrompt: string;
  timeoutSec: number;
  i2iTransport: "auto" | "edits" | "generations-image";
  maxConcurrency: number;
  batchSize: number;
  templateMarketUrl: string;
}

export interface SaveSettingsPayload {
  preferences: Preferences;
  config: {
    imageProviders: ImageProviderDraft[];
    imageModels: ImageModelEntry[];
    defaultSize: string;
    storageDir: string;
    chatToolEnabled: boolean;
    chatToolModelId: string;
    chatToolPrompt: string;
    timeoutSec: number;
    i2iTransport: "auto" | "edits" | "generations-image";
    maxConcurrency: number;
    batchSize: number;
    templateMarketUrl: string;
  };
}

export type RoundStatus =
  | "queued"
  | "running"
  | "downloading"
  | "saving"
  | "completed"
  | "partial"
  | "failed"
  | "cancelled"
  | "interrupted";

export type BatchStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export interface RoundBatch {
  index: number;
  requested: number;
  jobId: string;
  status: BatchStatus;
  imageIds: string[];
  actualCount: number;
  warnings: { index: number | null; message: string }[];
  error: string | null;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface RoundReference {
  galleryId: string | null;
  uploadId: string | null;
  mediaType: string | null;
}

export interface GenerationRound {
  id: string;
  jobId: string;
  prompt: string;
  negativePrompt: string;
  mode: "text" | "image";
  operation?: "inpaint" | "";
  sourceImageId?: string | null;
  providerConfigId: string;
  model: string;
  ratio: string;
  size: string;
  count: number;
  batchSize: number;
  batches: RoundBatch[];
  quality: string;
  background: string;
  outputFormat: string;
  compression: number;
  moderation: string;
  seed: number | null;
  sendSeed: boolean;
  sendNegative: boolean;
  reference: RoundReference | null;
  references?: RoundReference[];
  status: RoundStatus;
  error: string | null;
  message: string;
  imageIds: string[];
  images: GalleryItem[];
  revisedPrompt: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  /** 仅前端本地使用：活动任务的实时进度。 */
  liveMessage?: string;
  liveProgress?: { index: number; total: number } | null;
}

export interface RoundPage {
  rounds: GenerationRound[];
  total: number;
  limit: number;
}

export interface RoundEventsSnapshot {
  type: "snapshot";
  rounds: GenerationRound[];
}

export interface RoundEventUpdate {
  type: "round";
  round: GenerationRound;
}

export type RoundEvent = RoundEventsSnapshot | RoundEventUpdate;

export interface AgentToolCall {
  toolCallId: string;
  name: string;
  arguments: string;
  argumentsComplete?: boolean;
  thoughtSignature?: string;
}

export type AgentContentBlock =
  | { type: "text"; text: string }
  | { type: "reasoning"; summary: string }
  | ({ type: "tool-call" } & AgentToolCall);

export type AgentMessageStatus =
  | "streaming"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export interface AgentMessage {
  id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  status: AgentMessageStatus;
  createdAt: number;
  turnId?: string;
  error?: string | null;
  references?: RoundReference[];
  blocks?: AgentContentBlock[];
  toolCalls?: AgentToolCall[];
  state?: { blocks?: AgentContentBlock[]; metadata?: Record<string, unknown> } | null;
  toolCallId?: string;
  name?: string;
  isError?: boolean;
  imageIds?: string[];
  images?: GalleryItem[];
  result?: Record<string, unknown> | null;
}

export interface AgentTurn {
  id: string;
  status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
  message: string;
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
  assistantMessageId: string;
}

export interface AgentThread {
  id: string;
  messages: AgentMessage[];
  updatedAt: number;
  activeTurn: AgentTurn | null;
}

export interface AgentEvent {
  type:
    | "snapshot"
    | "turn"
    | "message"
    | "text-delta"
    | "tool-start"
    | "tool-result"
    | "generation-progress"
    | "done"
    | "error"
    | string;
  turn?: AgentTurn;
  messages?: AgentMessage[];
  message?: AgentMessage;
  messageId?: string;
  text?: string;
  toolCall?: AgentToolCall;
  toolCallId?: string;
  result?: Record<string, unknown>;
  job?: JobSnapshot;
}

export interface AgentStartResult {
  turnId: string;
  turn: AgentTurn;
  message: AgentMessage;
  thread: AgentThread;
}

export interface JobSnapshot {
  id: string;
  type: string;
  label: string;
  status: "queued" | "running" | "downloading" | "saving" | "completed" | "failed" | "cancelled" | "interrupted";
  stage: string;
  message: string;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  progress: { index: number; total: number };
  result: {
    images?: GalleryItem[];
    revisedPrompt?: string | null;
    transport?: string;
    taskId?: string | null;
  } | null;
  error: string | null;
}

export interface BuildInfo {
  version: string;
  buildId: string;
  builtAt: string;
  hash: string;
}

export interface BootstrapPayload {
  config: PublicConfig;
  settings: SettingsConfig;
  providers: ProviderOption[];
  capabilities: Capabilities;
  preferences: Preferences;
  gallery: { count: number; bytes: number };
  jobs: JobSnapshot[];
  agent: AgentThread;
  modelOptions: string[];
  build: BuildInfo | null;
}

export interface UploadResult {
  id: string;
  mediaType: string;
  bytes: number;
  width: number | null;
  height: number | null;
  urlPath: string;
}

export interface ReferenceImage {
  id?: string;
  galleryId?: string;
  url: string;
  mediaType?: string;
  width?: number | null;
  height?: number | null;
}

/** 模板市场（来自远程 index.json） */
export interface TemplateVariable {
  name: string;
  default: string;
}

export interface TemplateItem {
  id: string;
  title_zh: string;
  title_en: string;
  prompt: string;
  image: string;
  recommended_model: string;
  ref_count: number;
  variables: TemplateVariable[];
  license: string;
  attribution_required: boolean;
  source_url: string;
  /** 类型（单选 key，文案见 TemplateIndex.labels.category）；旧清单没有时为空 */
  category?: string;
  /** 风格（多选 key，文案见 TemplateIndex.labels.style） */
  styles?: string[];
}

/** 标签文案：模板上只存 key，界面按语言取 zh/en */
export interface TemplateLabels {
  category: Record<string, { zh: string; en: string }>;
  style: Record<string, { zh: string; en: string }>;
}

export interface TemplateIndex {
  templates: TemplateItem[];
  source: string;
  fetchedAt: number | null;
  stale: boolean;
  error: string | null;
  updatedAt?: string;
  requestedUrl?: string;
  labels?: TemplateLabels;
}

export interface PluginHost {
  call?: <T = unknown>(pluginId: string, method: string, args?: unknown) => Promise<T>;
  getData?: (pluginId: string) => Promise<Record<string, unknown>>;
  setValue?: (pluginId: string, key: string, value: unknown) => Promise<void>;
  url?: (pluginId: string, path: string) => string;
  openPage?: (pluginId: string, slotKey?: string) => void;
}
