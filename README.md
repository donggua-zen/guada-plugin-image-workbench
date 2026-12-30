# 图片创作工作台 · Image Workbench

独立插件：通过 `main` slot 在 GuaDa 左侧导航注册「图片创作」全页工作台。

一期范围：

- OpenAI 兼容 `/images/generations` 文生图；
- OpenAI 标准 `/images/edits` 图生图，兼容 Agnes 风格的 `generations.image` 回退；
- 阿里云百炼 DashScope 原生协议（手动供应商可显式选择）：支持 Qwen-Image 系列文生图/图像编辑、多参考图、异步任务轮询与取消；`qwen-image-2.1` 支持黑白蒙版局部重绘；
- 真实图库：本地持久化、搜索、删除、下载、作为参考图；
- 异步任务队列 + SSE 阶段进度 + 取消；
- Agent 模式（仅宿主开发模式显示，内部测试用）：只带一个 `generate_image` 工具、最小系统提示词的对话式生图，支持流式回复；
- 工作台设置页集中管理凭据、供应商、生图模型、提示词模型、Agent 模型和默认参数。

会话生图工具由设置页的「会话生图」开关控制：开启后向宿主主对话注册
`image_workbench_generate`，关闭后注销。会话调用固定使用设置页选定的生图模型，
工具参数不暴露模型、注入给 AI 的描述里也不提模型；模型被删除时工具直接报错，
不会回退到列表里的其它模型。

工具参数：`prompt`（必填）、`ratio`、`count`、`reference_image`（可选）。
传 `reference_image` 时按图生图跑：插件按路径读文件（只允许当前会话目录与会话工作区内的文件），
再复制进自己的 `uploads/` 拿到 `uploadId`，复用工作台的图生图链路。
支持的写法：会话工作区相对路径、会话目录/工作区内绝对路径、`sessions/<id>/images/...`。
宿主没有把对话消息里的图片附件传给插件工具，因此**会话里直接粘贴的图片无法作为参考图**，
需要让模型拿到一个可读路径（例如先保存到工作区）。

Agent 模式不经过宿主工具注册表，
使用插件自己的循环和同一个生图后端。

## 安装 / 本地联调

宿主开发模式：

```bat
mklink /J D:\AI\ai_chat\plugins\image-workbench D:\AI\guada_plugins\guada-plugin-image-workbench
```

然后在宿主插件页点「刷新」，启用「图片创作工作台」。左侧导航会出现入口。

也可以走安装协议：`local:D:\AI\guada_plugins\guada-plugin-image-workbench`。

## 配置

打开 **图片创作 → 设置**，所有配置都在这一页：

- 供应商列表：可添加多个宿主供应商和手动 API；点击某个供应商编辑它。
- 「添加供应商」默认停在第一项**宿主供应商**；宿主没有可用供应商时会给出引导，也可以切到手动供应商。
- 手动供应商按**服务商预设**添加（预设即协议 + 默认地址 + 品牌图标）：
  - **OpenAI 官方**：`openai-images`，地址预填 `https://api.openai.com/v1`；
  - **阿里云百炼**：`dashscope-images`，地址预填 `https://dashscope.aliyuncs.com`（可改成业务空间域名）；
  - **自定义 OpenAI 兼容**：`openai-images`，只给占位符 `https://api.example.com/v1`，地址自己填。
  每个预设各自保存一份「名称 + 地址」：在自定义里改过的内容切走再切回仍然在，
  切到 OpenAI / 阿里云时看到的是它们自己的默认值。已建供应商也按预设记住各自改过的地址。
- 手动供应商：服务商、名称、API 地址、API Key；每个手动供应商独立保存，Key 可单独清除。
  - **OpenAI 图像兼容**：`/images/generations` 与 `/images/edits`，API 地址通常以 `/v1` 结尾。
  - **阿里云百炼 · DashScope**：API 地址填 `https://dashscope.aliyuncs.com` 或业务空间域名
    `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com`（不要带 `/api/v1` 或 `/compatible-mode/v1`）。
    模型列表通过 `/compatible-mode/v1/models` 获取；生图按模型自动选择原生同步（`qwen-image-2.0`）
    或异步任务（`qwen-image-3.0` / `2.1`）。当前该协议仅接入 `qwen-image` 系列，Wan 2.7 等其他模型暂不支持。
- 图像模型：每个供应商单独管理；点「获取模型」从该供应商的弹窗中勾选后加入，
  也可以直接输入模型 ID。DashScope 协议下新增模型会按型号给出参考图默认值
  （2.1 为 10，3.0/2.0 为 3），实际仍按模型能力上限校验。
- 默认尺寸、超时、图生图通道；超时上限 600 秒；阿里云异步任务会轮询到完成（最长约 10 分钟）。
- 提示词优化模型；
- Agent 模式文本模型（仅宿主开发模式显示；只列出支持 `tools` 的文本模型，系统提示词固定，不加载宿主技能/MCP/其他工具）。

API Key 只写入插件数据目录；已保存的 Key 不会回显到前端，留空保存表示保持原值。
manifest 不再提供宿主 `configSchema`，因此插件列表里没有单独的“配置”入口。

后端使用 **Plugin API v6**：入口是 `apply(ctx)`，不依赖 v5 的 `onLoad(api)`。
- 宿主供应商：通过 `ctx.providerHttp` 调上游，插件不接触 `apiKey`；
- 手动供应商：插件自己保存 `baseUrl + apiKey`；
- 提示词优化：通过 `ctx.llm.complete({ modelId, messages, ... })`，不读取会话。
- Agent：通过 `ctx.llm.stream({ modelId, messages, tools: [generate_image] })`，
  由插件执行工具并回灌 `tool` 结果；协议、鉴权和流式解析都在宿主完成。

生图模型与提示词优化模型都在 **设置 → 创作设置** 中管理：

- `imageProviders`：供应商配置列表，条目形如
  `{ id, kind: "host"|"manual", protocol?: "openai-images"|"dashscope-images", hostProviderId?, name, baseUrl, apiKey? }`。
  缺省 `protocol` 为 `openai-images`；宿主供应商固定走 OpenAI 图像协议。
- `imageModels`：模型条目列表，条目形如 `{ providerConfigId, model, maxReferences }`；
  前端公共视图会附带按协议与模型推导出的 `capabilities`，保存时忽略该字段。
- 工作台右侧「生成模型」下拉汇总所有供应商的模型，并显示 `供应商 · 模型`；
  切换后写入 `preferences.imageModelId`，刷新页面仍保持。
- 生成时按选中模型所属供应商解析凭据：宿主供应商走 `ctx.providerHttp`，
  手动供应商走自己的 `baseUrl + apiKey`，因此可以直接跨供应商切换。
- `promptModelId`：提示词优化用的文本模型。
- 工作台没有会话，所以不会读取会话模型；未选择提示词模型时 `enhance_prompt` 会明确报错，
  不会静默使用宿主第一个模型。

## 后端接口

RPC：

```text
bootstrap
list_gallery
get_gallery_item
delete_gallery_item
start_generation
list_rounds
delete_round
get_agent_thread
start_agent_turn
cancel_agent_turn
clear_agent_thread
get_job
cancel_job
list_models
list_prompt_models
list_providers
get_settings
save_settings
test_connection
enhance_prompt
get_preferences
save_preferences
list_templates
```

自定义 HTTP 路由：

```text
GET  /api/v1/plugins/image-workbench/http/media/:id
GET  /api/v1/plugins/image-workbench/http/upload/:id
POST /api/v1/plugins/image-workbench/http/upload
GET  /api/v1/plugins/image-workbench/http/events/:jobId
GET  /api/v1/plugins/image-workbench/http/agent/events/:turnId
GET  /api/v1/plugins/image-workbench/http/template-media/:id
```

### 模板市场

- `templateMarketUrl`（设置 → 图像生成默认参数 → 模板市场地址）：模板清单 `index.json` 的地址；
  支持 jsDelivr / raw.githubusercontent / GitHub 仓库页 URL（会自动转成 jsDelivr 地址）。
  默认 `https://cdn.jsdelivr.net/gh/donggua-zen/image-prompt-templates@main/index.json`。
- `list_templates({ refresh })`：拉取清单（1 天缓存；`refresh` 强制刷新；拉取失败回退旧缓存并带 `stale`/`error`），
  返回 `{ templates, source, fetchedAt, stale, error }`。
- `template-media/:id`：模板示例图（本地缓存优先，缺失时按清单里的 `image` 地址下载并缓存）。
- 占位 DSL：`{@refpicN}` 参考图槽位（使用时替换成「参考图N」），`{@name}` 文本变量（用输入值替换）。

`start_generation` 立即返回 jobId，避免宿主 `host.call` 的 60 秒 axios 超时；进度通过 SSE 推送，前端同时保留轮询兜底。

## 数据目录

```text
<USERDATA>/plugins-data/image-workbench/
  library/YYYY-MM/<id>.png
  library/YYYY-MM/<id>.json
  uploads/<hash>.png
  uploads/<hash>.json
  preferences.json
  jobs.json
  rounds.json
  agent.json
  template-market/index.json           模板清单缓存
  template-market/images/<id>.webp     模板示例图缓存
```

图库图片通过带鉴权的自定义路由提供，`<img>` 同源请求自动携带宿主会话 Cookie。

## 前端构建

前端源码在 `frontend/src`，产物 `frontend/dist/ImageWorkbench.js` / `ImageWorkbench.css` 已提交，安装时不需要构建。

修改 UI 后：

```bash
cd frontend
npm install
npm run build
npm test
```

构建会把 Vite 的 CJS 产物包装成经典 IIFE，并通过 `window.__GuaDaShared__.vue` 复用宿主 Vue runtime，不打包 Vue。

每次构建最后会生成 `frontend/dist/build.json`：

```json
{
  "version": "0.4.4",
  "buildId": "20261213-163639-941",
  "builtAt": "2026-12-13T08:36:39.941Z",
  "hash": "f19628d3b893b2fc"
}
```

- 开发模式下宿主用 `version-buildId` 作为前端 slot 的 `rev`，每次构建自动刷新；
- 非开发模式只用 `manifest.version`；
- `hash` 存作后续完整性校验，不参与 rev 判断。

`frontend/node_modules` 只用于构建，已在 `.gitignore` 中忽略；宿主不再递归扫描整个插件目录，保留它不会再拖慢 `/plugins/slots`。

## 测试

```bash
npm test          # 后端单测
npm run verify    # 宿主真实 PluginApi / PluginRegistry 契约
cd frontend && npm test   # 构建产物 jsdom 冒烟测试
```

本地联调可用 mock 生图服务（不联网、不消耗额度）：

```bash
node scripts/mock-image-server.js 18081
```

然后把插件配置的 API 地址设为 `http://127.0.0.1:18081/v1`，Key 任意，模型 `mock-image`。

## 已知限制

- 局部重绘：OpenAI 图像协议走 `/images/edits` 的 image+mask；阿里云 DashScope 仅
  `qwen-image-2.1` 系列支持，按“原图 + 黑白蒙版（白色=重绘区域）”两张图提交，
  `qwen-image-3.0` / `2.0` 会隐藏入口并在后端拒绝。暂不支持 ControlNet。
- 阿里云 DashScope 当前只接入 `qwen-image` 系列，未接入 Wan 2.7 / Z-Image / 2.1-turbo；
  输出最高 2K（2048×2048 总像素），前端会隐藏 4K；`qwen-image-2.1` 的透明背景通过提示词控制，
  不映射工作台的“背景”选项；`prompt_extend` / `enable_thinking` 暂未暴露开关，沿用服务端默认值。
- 不做 OpenAI partial image 流式预览，只显示阶段进度。
- OpenAI 标准不包含 `seed` / `negative_prompt`；工作台把它们作为可选扩展，需手动开启；
  阿里云按模型能力发送（3.0/2.0 支持 negative_prompt，2.1 不支持）。
- 不自动重试，避免重复计费；阿里云异步任务查询遇到临时 5xx 会继续轮询同一 task_id，
  不会重建任务；取消时上游可能仍计费。
- 目录图片暂不做缩略图，图库大时用 `loading="lazy"` 加载原图。
- 侧栏图标当前由宿主统一显示拼图图标（`meta.icon` 尚未被 `GlobalSidebar` 消费）。
- 界面里的 OpenAI / 阿里云品牌图形取自 simple-icons（CC0）官方字形，
  分别内联在 `frontend/src/assets/brand/*.svg`，仅用于标识对应服务商；商标归各自厂商。
- 全页工作台没有会话上下文，图库是插件级全局数据。
