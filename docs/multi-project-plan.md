# 生图多项目支持方案（暂缓）

> 状态：**未实施**。2026-12-17 曾开始改造，随后按用户要求撤回；当前代码仍是单项目。
> 本文只保留设计，后续再评估。
>
> 已确认的产品决策：
> - 项目模型：**插件内自建项目**（不跟随宿主 project_groups）
> - 数据隔离，偏好共享：轮次、图库、Agent 会话、参考图上传按项目隔离；模型/供应商、并发、批大小、生成参数偏好保持全局
> - 旧数据：**不保留**，不做迁移

---

## 1. 背景

当前插件只有一套全局数据：

- 一个 `ImageStore` 图库
- 一个 `rounds.json`
- 一个 `agent.json` Agent 会话
- 一套 `uploads/` 参考图
- 一套 `inpaint-masks/` 局部重绘蒙版
- 一个 `JobManager` 队列

宿主侧约束：

- 插件全页 slot 是全局的，`sessionId = null`
- RPC 虽然带 `workspaceId` 字段，但宿主实际没有填充
- HTTP 路由没有项目/会话上下文
- 因此项目必须由插件自己管理，并通过显式 `projectId` 传递

---

## 2. 目标存储布局

以现有 `storageDir` 作为项目根目录（为空时用插件 dataDir）：

```text
<storageRoot>/
  projects.json                 # 项目列表 + activeProjectId
  scheduler/jobs.json           # 全局任务队列（避开旧版 jobs.json）
  projects/<projectId>/
    library/                    # 独立图库
    rounds.json                 # 独立轮次
    agent.json                  # 独立 Agent 会话
    uploads/                    # 独立参考图
    inpaint-masks/              # 独立局部重绘蒙版
<dataDir>/preferences.json      # 全局偏好，保持共享
```

规则：

- 项目 ID：`project-<uuid>`
- 项目名称唯一（不区分大小写），最长 40 字
- 首次启动自动创建空的“默认项目”
- 至少保留一个项目；删除最后一个项目后自动创建新的空默认项目
- 旧版根目录的 `library/`、`rounds.json`、`jobs.json`、`agent.json`、`uploads/`、`inpaint-masks/` 不再读取
- 不写自动迁移/自动删除逻辑；如需清理旧数据，作为一次性手工操作

---

## 3. 核心架构

### 3.1 项目注册表

新增 `lib/projects.js`：

- `init/list/get/create/rename/remove/setActive`
- 原子写入 `projects.json`
- 校验项目名、唯一性、active 兜底
- `projectDir(id)` 返回 `<storageRoot>/projects/<id>`

### 3.2 全局任务调度

- `JobManager` 改为插件级单例，放在 `<storageRoot>/scheduler/jobs.json`
- 任务记录增加 `projectId`
- 保留一个队列和一套 `maxConcurrency`，跨项目 FIFO
- 项目上下文（ImageStore / RoundStore / AgentStore / AgentRunner）按项目懒加载，保留在 `Map`
- 切换项目不关闭旧上下文：旧项目的生成任务和 Agent 回合可以在后台继续，切回后从各自存储恢复
- 项目删除前检查该项目是否有 active job 或 Agent 回合

### 3.3 后端上下文

`index.js`：

- 用 `ProjectContext` 替代单例字段：
  `{ id, dir, store, rounds, agentStore, agentRunner, uploadsDir, inpaintDir }`
- 保留 `this.store / this.rounds / this.agentStore` 作为 active 项目的兼容 getter
- 生成任务内部必须使用显式传入的项目上下文，不能依赖 active
- 新增 `resolveProject(args)`：显式 `args.projectId`，否则 active
- 项目 CRUD RPC：
  - `list_projects`
  - `create_project`
  - `rename_project`
  - `delete_project`
  - `set_active_project`
- 项目数据 RPC 统一接收 `projectId`：
  - `list_gallery / delete_gallery_item`
  - `start_generation / start_inpaint / retry_batch`
  - `list_rounds / delete_round`
  - `cancel_job(roundId)`
  - Agent 相关 RPC
- 重构生成链路：
  - `startGeneration`
  - `runGenerationBatch`
  - `maybeFinalizeRound`
  - `startInpaint`
  - `retryBatch`
- `bootstrap` 返回 `projects`、`activeProjectId`，以及 active 项目的图库统计、active jobs、Agent 线程
- `publicRound(round, project)`、`publicAgentThread(project)` 从对应项目图库取图片
- 局部重绘蒙版从 `dataDir/inpaint-masks` 移到项目目录
- Chat 工具 `image_workbench_generate` 的归属见第 5 节

### 3.4 路由

`lib/routes.js`：

- `GET media/:projectId/:id`
- `GET upload/:projectId/:id`
- `POST upload?projectId=...`
- `GET round-events?projectId=...`：订阅对应项目的 RoundStore
- `GET agent/events/:turnId?projectId=...`：使用对应项目的 AgentRunner
- `GET events/:jobId`：保持全局
- 所有路由通过 `resolveProject` 取项目；项目不存在返回 404

### 3.5 设置

- `storageDir` 继续作为项目根目录
- 切换根目录时要求无 active job / Agent 回合
- 重建项目注册表和全局队列，并返回新的 `projects/activeProjectId`
- 设置页提示改为“切换后项目列表随目录切换，旧项目仍保留在原目录”

---

## 4. 前端方案

### 4.1 项目入口

顶部 `.workspace-tabs` 右侧：

- `GdSelect` 项目切换器
- `GdButton`（Add 图标）新建项目
- `GdButton`“管理”打开项目管理弹窗

新增 `ProjectManagerDialog.vue`（GdDialog + GdInput + GdButton）：

- 新建项目（默认名可编辑）
- 重命名
- 删除（提示会删除项目内所有轮次、图片、参考图，不可恢复；有任务时后端拒绝）

### 4.2 切换项目流程

1. 关闭 round SSE、Agent SSE/轮询、查看器、局部重绘弹窗
2. 清空 composer 参考图（参考图按项目隔离）
3. 清空：
   `rounds/roundsTotal/initialScrollDone/gallery/galleryTotal/galleryNextOffset/galleryQuery/agentThread/agentTurnId`
4. 保留输入框文字和全局偏好
5. 调用 `set_active_project`，更新 `activeProjectId`
6. 并行加载新项目的 rounds、gallery、Agent 线程
7. 重连带 `projectId` 的 SSE
8. 用 `projectEpoch` 忽略切换期间旧请求/旧事件的返回

### 4.3 API 与状态

`frontend/src/types.ts`：

- 新增 `Project { id, name, createdAt, updatedAt }`
- `BootstrapPayload` 增加 `projects`、`activeProjectId`
- `GenerationRound` / `JobSnapshot` 增加 `projectId`

`frontend/src/api.ts`：

- 项目 CRUD 与 `setActiveProject`
- 项目数据方法统一增加 `projectId`
- `roundEventsUrl(projectId)`
- `agentEventsUrl(turnId, projectId)`
- `upload(file, projectId)`
- 媒体/上传 URL 带 projectId

需要加 `projectId` 的调用：

- `bootstrap`（返回项目列表）
- `listGallery / deleteGalleryItem`
- `startGeneration / startInpaint / retryBatch`
- `listRounds / deleteRound / cancelRound`
- `getAgentThread / startAgentTurn / cancelAgentTurn / clearAgentThread`
- `upload`
- `mediaUrl / referenceUrl`

保持全局：

- `getPreferences / savePreferences`
- `getSettings / saveSettings`
- `listModels / listPromptModels / testConnection`
- `enhancePrompt`

### 4.4 竞态保护

- `loadGallery/refreshRounds` 增加 projectId 参数和 epoch 校验
- SSE 事件中的 `round.projectId` 不匹配当前项目则忽略
- `connectRoundEvents` 切换前必须 `closeRoundEvents()` 并把流置空
- 切换时清理搜索 debounce、查看器、局部重绘、参考图
- 旧项目的慢请求返回不能覆盖新项目状态

---

## 5. 待定问题：会话生图归属

这是当初暂停实施的原因，实施前必须先定。

`image_workbench_generate` 在聊天会话里执行，但插件项目是工作台内自建概念，聊天窗口看不到“当前项目”。可选规则：

| 方案 | 行为 | 优点 | 风险 |
|---|---|---|---|
| A. 当前激活项目（原方案默认） | 落到工作台顶部当前选中的项目；从未选过则默认项目 | 与手动生图一致，改动最小 | 聊天用户看不见当前项目，可能不知道图片去了哪 |
| B. 独立“会话生图”项目 | 自动创建一个专用项目，所有聊天生图集中在这里 | 不污染手动项目，归属明确 | 聊天图片和正在创作的项目分离，需要切换查看 |
| C. 每个会话自动建项目 | 按聊天会话创建项目，名称取会话名/工作区 | 同一会话的图片集中 | 项目列表可能随会话增多 |
| D. 跟随宿主工作区 | 按会话的 workspace/project group 映射到插件项目 | 与宿主项目一致 | 与“插件内自建项目”的决策混在一起，可能出现重复项目 |

倾向：实施前与用户确认；如果要求“不混入手动项目”，选 B；如果要“聊天和工作台同一项目”，选 A。

---

## 6. 实施顺序

1. 新增 ProjectStore + 项目目录布局 + 默认项目
2. 全局 JobManager（projectId、全局并发）+ 项目上下文 Map
3. 重构生成/局部重绘/重试/轮次/图库/Agent 到项目上下文
4. 路由增加 projectId（media/upload/SSE）
5. 更新 chat tool 与 Agent 图片 URL
6. 前端 API/类型 + 项目切换器/管理弹窗 + 切换重置与竞态保护
7. 更新测试、构建、清理旧版开发数据

---

## 7. 验证方案

### 自动化

- `npm run check`
- `npm test`（新增 `test/projects.test.js`；更新 settings/agent/rounds 相关断言）
- `cd frontend && npm run build`
- `cd frontend && npm test`
  - bootstrap fixture 增加 projects
  - GdSelect stub 支持切换
  - 断言切换后 rounds/gallery 清空、旧 SSE 关闭、新 SSE URL 带 projectId、旧项目事件被忽略

### 手工验收

使用本地 mock 生图服务，不触发真实供应商：

1. 默认项目为空；新建项目 B 后自动切换，rounds/gallery/Agent 都为空
2. 项目 A 生成中的任务切到 B 后继续；切回 A 能看到完成结果
3. A、B 各提交任务，`maxConcurrency=1` 时严格按全局 FIFO
4. A 的轮次、图库、参考图、局部重绘源图/蒙版不出现在 B
5. `round-events?projectId=`、`media/:projectId/:id`、`upload?projectId=` 只访问对应项目
6. 删除项目会删除其目录；有 active job/Agent 时拒绝；删除最后一个项目后自动生成新的空默认项目
7. 切换项目时查看器/局部重绘关闭，参考图清空，输入框文字保留；慢请求返回不会污染新项目

---

## 8. 风险与备注

- 这是一次较大的存储/调度重构：后端生成链路都要从“当前全局 store”改为“显式项目上下文”，前端要处理切换竞态和 SSE 重连
- 旧数据不迁移；当前开发数据目录的旧版文件在实施完成后手动清理，插件代码不会在升级时自动删除用户文件
- 偏好、模型、供应商、并发、批大小保持全局；只有 `activeProjectId` 存在 `projects.json`
- 2026-12-17 的改造已全部撤回，本文是唯一保留产物
