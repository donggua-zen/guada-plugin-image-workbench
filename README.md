# 图片创作工作台 · Image Workbench

独立插件：通过 `main` slot 在 GuaDa 左侧导航注册「图片创作工作台」全页工作台。

一期范围：

- OpenAI 兼容 `/images/generations` 文生图；
- OpenAI 标准 `/images/edits` 图生图，兼容 Agnes 风格的 `generations.image` 回退；
- 真实图库：本地持久化、搜索、删除、下载、作为参考图；
- 异步任务队列 + SSE 阶段进度 + 取消；
- Agent 模式（仅宿主开发模式显示，内部测试用）：只带一个 `generate_image` 工具、最小系统提示词的对话式生图，支持流式回复；
- 工作台设置页集中管理凭据、供应商、生图模型、提示词模型、Agent 模型和默认参数。

会话生图工具由设置页的「会话生图」开关控制：开启后向宿主主对话注册
`image_workbench_generate`，关闭后注销。Agent 模式不经过宿主工具注册表，
使用插件自己的循环和同一个生图后端。

## 安装 / 本地联调

宿主开发模式：

```bat
mklink /J D:\AI\ai_chat\plugins\image-workbench D:\AI\guada_plugins\guada-plugin-image-workbench
```

然后在宿主插件页点「刷新」，启用「图片创作工作台」。左侧导航会出现入口。

也可以走安装协议：`local:D:\AI\guada_plugins\guada-plugin-image-workbench`。

## 配置

打开 **图片创作工作台 → 设置**，所有配置都在这一页：

- 供应商列表：可添加多个宿主供应商和手动 API；点击某个供应商编辑它。
- 手动供应商：名称、API 地址、API Key；每个手动供应商独立保存，Key 可单独清除。
- 图像模型：每个供应商单独管理；点「获取模型」从该供应商的弹窗中勾选后加入，
  也可以直接输入模型 ID。
- 默认尺寸、超时、图生图通道；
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
  `{ id, kind: "host"|"manual", hostProviderId?, name, baseUrl, apiKey? }`。
- `imageModels`：模型条目列表，条目形如 `{ providerConfigId, model }`。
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
  "version": "0.1.0",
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

- 一期没有局部重绘/蒙版/ControlNet；UI 保留入口但禁用。
- 不做 OpenAI partial image 流式预览，只显示阶段进度。
- OpenAI 标准不包含 `seed` / `negative_prompt`；工作台把它们作为可选扩展，需手动开启。
- 不自动重试，避免重复计费；取消时上游可能仍计费。
- 目录图片暂不做缩略图，图库大时用 `loading="lazy"` 加载原图。
- 侧栏图标当前由宿主统一显示拼图图标（`meta.icon` 尚未被 `GlobalSidebar` 消费）。
- 全页工作台没有会话上下文，图库是插件级全局数据。
