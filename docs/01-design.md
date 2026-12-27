# dsh-session-mng 设计与实现说明

> 对应版本 0.2.0，实测宿主 DSH 0.2.1-rc.3（Desktop `desktop` profile；0.2.1-rc.2 亦验证过）。本文面向代码评审与二次开发，记录可观察行为、事务边界、版本敏感点和已知限制。

## 1. 设计约束

1. **会话日志是唯一真源**。插件不维护自己的会话数据库；标题、归档、工作区归属都从日志 / 宿主服务推导。
2. **不注册模型可见工具、不注册 title provider、不注入提示词**。正常对话的提示词与工具开销为 0；所有操作由用户在设置页显式触发。
3. **不修改官方包**。只使用 `ctx` 暴露的服务；移动所需的 workspace 内存缓存对账是唯一内部 seam，已做特性检测与回滚。
4. **零 runtime 依赖**。只用 Node 内置模块与浏览器 React；无 build step。
5. **破坏性操作必须有预览与回滚**。移动/删除先把目录移出 sessions root，失败可恢复；标题提案阶段零写入。

## 2. 宿主事实（决定实现）

| 事实 | 影响 |
|---|---|
| 工作区归属 = 会话 header 的 `cwd` realpath 等于 workspace path | 移动必须改写 header，只改账本无效 |
| `workspaceRegistry.archivedSessionIds` 是全局归档集合 | 归档/恢复用官方 API；恢复保留原位置 |
| JSONL 后端每会话一目录，首个 zstd frame 是 header | 移动只重写第一个 frame，后续事件字节不动 |
| `sessionPersistence.locate({id,cwd})` 是 duck-typed 方法 | 用它推导源/目标目录；缺失则移动/删除降级 |
| 删除无官方 API | 删除 = 文件系统事务 + 归档/workspace 账本清理 |
| `session/title` 是日志事件 | 冷会话可直接 append 官方形状事件；live 会话用 `sessionTitle.rename` |
| `workspaceRegistry` 缓存 header / canonical path | 移动后必须更新缓存再走公开 `attachSession`/`detachSession` |
| `sessionController.list` 读完整语料（含已归档） | 总览主来源；失败回退 `sessionQuery.listSessions` |
| 左侧栏只渲染 `workspace.sessionIds` | 账本漏登记的会话在会话管理里可见、左侧栏不可见（0.2.3 的归属自检据此设计） |
| `workspace.attachSession` 校验 header `cwd` realpath = workspace path | 归位只写账本；`cwd` 不匹配/目录缺失会明确拒绝 |

## 3. 模块地图

| 文件 | 职责 |
|---|---|
| `index.js` | Host 入口：inject、配置归一化、幂等挂载 `/session-mng/api` |
| `lib/api.js` | HTTP 路由、64 KiB body 上限、错误信封、读请求关闭时取消模型调用 |
| `lib/fence.js` | loopback / `webRuntime.trustedHosts` / Origin / cross-site 围栏 |
| `lib/service.js` | 操作层：state、preview、title propose/apply、archive、unarchive、delete preview/remove、move、misplaced/repair |
| `lib/state.js` | 总览组装：摘要 + 持久化快照 + workspace 账本 + 标题回退 + capabilities + orphans |
| `lib/title.js` | transcript 抽取/预算（按 `source.kind` 只认真实对话轮）、路由解析、`llm.stream`、标题清洗与截断 |
| `lib/worktrees.js` | 归档工作树安全网：三层只读检测 `plugin:worktree/created`，区分 owned / unknown |
| `lib/store-jsonl.js` | locate/找目录/找当前 generation/header 解析与重写/目录复制/事务/删除 |
| `lib/workspace-sync.js` | 移动后的 registry 缓存对账与回滚；删除后的账本清理 |
| `client.js` | 单文件 Client bundle：设置页、列表/详情、标题/移动/删除表单、i18n、CSS |

## 4. HTTP API

前缀 `/session-mng/api`。除 state 外全部 POST；成功 `{ok:true,value}`，失败 `{ok:false,error:{code,message,details?}}`。

| 路由 | 说明 |
|---|---|
| `GET /state?subagents=0\|1` | 总览；默认过滤子代理会话（分支会话始终返回） |
| `POST /preview` | 最近消息（最多 10 条，只含真实对话；响应含 `skipped` = 被隐藏的注入条数） |
| `POST /title/propose` | 整段会话标题提案（只读） |
| `POST /title/apply` | 确认写入标题；live 或 cold |
| `POST /archive` | `{sessionIds, stopActivity?}` |
| `POST /unarchive` | `{sessionIds}`；响应含 `worktrees`（恢复的会话曾创建、已在归档时删除的检出目录） |
| `POST /worktrees` | `{sessionIds}`：归档前预览会被删除的 git 检出目录（≤`maxBatch`）；无工作树服务时 `supported:false`，无法判定时 `unknown:true` |
| `POST /delete/preview` | 删除范围预览（根 + 子代理后代 + 分支提示） |
| `POST /delete` | `{sessionIds, confirm:true}` |
| `POST /move` | `{sessionIds, workspaceId}` |
| `POST /repair` | `{sessionIds}`：把 `cwd` 属于某工作区但账本漏登记的会话 `attachSession` 回账本（纯账本写，不改日志） |
| `GET /overview?subagents=0\|1` | 首屏概览：工作区计数/归档/空会话、totals、orphans、capabilities、limits；**无会话行** |
| `GET /sessions?workspaceId=&tab=&query=&sort=&offset=&limit=&subagents=&blank=&sizes=` | 单工作区一页（≤50 行）；branch-aware 排序 + `id` tie-break；`parentStub`/`branchDepth` |
| `GET /search?query=&…` | 跨工作区标题/路径/id/父标题搜索，每命中组一页 + total |
| `GET /session?id=` | 详情单行 |
| `GET /blanks?subagents=` | 空会话三组 id 列表 |
| `GET /misplaced?subagents=` | 归属自检候选：`cwd` 匹配工作区但不在 `sessionIds` 里的行（≤`maxBatch`，标注 `truncated`） |
| `GET /sizes?workspaceId=all\|ungrouped\|<id>&subagents=` | 大小统计（一次 `sessionPersistence.list()` + 60 s TTL，只聚合可见行） |

0.2.0 的读面全部是 GET；`/state` 保留给 0.1.x 客户端与老 Host 回退。参数校验失败/未知 workspace 走既有错误信封（`bad-request` / `workspace-not-found`），大小扫描失败返回 503 `sizes-pending`。

所有 id 必须是 host 当前已知的会话 id；workspaceId 必须来自 `workspaceRegistry.list()`。批量上限：`maxBatch`（默认 50）/ `maxMoveBatch`（默认 20）；级联删除总上限 500。

## 5. 总览（state）

数据来源：

1. `sessionController.list({}, signal)`：摘要、`updatedAt`、`running`、`blank`、projections（含 title）。
2. `sessionPersistence.list()`：header、当前 generation `sizeBytes`、`formatStatus`。
3. `workspaceRegistry.list()`：工作区顺序、path、`status()`、`sessionIds`（权威归属）。
4. `sessionQuery.readTitleSnapshots(ids)`：只为缺失标题的行补读。
5. `archivedSessionIds` / `pinnedSessionIds`。

会话按三类打标（`kind`），这是 0.1.3 修正的核心：**不能用「有 `parentSession`」判定子会话**，因为分支会话（fork）也带 parent。0.2.2 起 DSH 不再给普通 fork 写 `parentSession`，分类器因此改为「父 id 或 `isSeeded`」双判据：

- `root`：无 parent 且非 seeded；
- `fork`：非子代理，且有 parent（历史日志，`forkLineage: 'recorded'`）**或** `isSeeded:true`（DSH ≥ 0.2.2 的普通 fork，`forkLineage: 'none'`）。它是用户会话，默认可见、可改标题/归档/删除；有来源记录的分支要留在父工作区，无来源记录的分支是独立会话、可单独移动；
- `subagent`：`origin:'subagent'` 或 `delegationDepth≥1`（委派产生，优先级高于 seeded 兜底）。`subagents=0` 时过滤，并计入 `totals.hiddenSubagents` 供 UI 提示。

行字段：`kind` / `isFork` / `isSubagent`（兼容）/ `forkLineage` / `parentSessionId` / `parentTitle` / `parentPresent` / `forkCount`；`totals` 附带 `forks` / `hiddenSubagents`。

每个会话行带 `can`：

- `title`：有 `llm`；
- `archive`：未归档；
- `restore`：已归档；
- `move`：JSONL + zstd + workspace 缓存 seam 可用 + 非 live/running +（`kind === 'root'` 或 `kind === 'fork' && forkLineage === 'none'`——后者是 DSH ≥ 0.2.2 的独立 fork，可像根会话一样移动；有来源记录的分支仍要留在父会话工作区）；
- `delete`：JSONL + 已归档 + 非 live；
- `open`：总是 true（客户端再判断 `uiWorkspace` 是否存在）。

`orphans` = 归档集合中 persistence 已无 header 的 id。UI 提供批量 `unarchive` 清理。

## 6. 标题

### 6.1 提案（零写入）

1. `sessionQuery.readSurface(id)` → 抽取 `user/message` 与 `assistant/message` 的 text block。
2. 每条 user ≤2000 字符、assistant ≤3000 字符；整体 JSON ≤32 KiB；超预算先删中间 turn，保留头尾；标记 `truncated`。
3. 路由候选（新→旧）：live `requestHeader()?.config` → 日志中 `request/header` 倒序 → `agentDefaultModel.currentSelection()`；用 `llm.listProviders()` 过滤无 adapter 的 provider。
4. `ctx.llm.stream({purpose:'session-title', sessionId, maxTokens:256, signal})`；无 `stream` 时 `prepareCall` 回退。
5. 清洗：去 OSC/CSI/ESC/控制字符/方向控制符，压缩空白，取首个非空行，UTF-8 截断到 120 字节。

### 6.2 写入

- **live**：`ctx.sessionTitle.rename(liveSession, title)`。这是官方路径，自动 normalize/pin/supersede。
- **cold**：
  1. `sessionPersistence.open(id,'write')` 拿内核写锁；被占用 → `session-writer-held`。
  2. `read()` 取全量事件；若最新 `session/title` 已是目标标题 → no-op。
  3. `append([{type:'session/title', seq:maxSeq+1, time, data:{title, messageSeqs:[], source:{kind:'user'}}}])`。
  4. `flush()` → `close()`。
  5. `readTitleSnapshots([id])` 复核；不一致 → `title-verify-failed`。
- 历史 generation 的写 open 会由后端迁移到当前 generation（官方行为）。

## 7. 归档 / 恢复

- 归档：`workspaceRegistry.archiveSession(id)`；若返回 `WorkspaceActiveSessionError`/activity → `session-active`，UI 提供「停止并归档」重试 `{stopActivity:true}`。
- 恢复：`workspaceRegistry.unarchiveSession(id)`；不改变账本，因此回到原位置。
- 批量顺序执行，逐 id 返回 `{sessionId, ok, error?}`。

## 8. 跨工作区移动（核心事务）

### 8.1 前置校验（写盘前全部完成）

1. `capabilities.move`：JSONL + zstd + `canReconcileMove(registry)`。
2. `stat(id)` 存在，header `cwd` 非空。
3. 非 live（`ctx.sessions.get(id) === undefined`）；非 running。
4. 子代理会话（`origin:'subagent'` 或 `delegationDepth≥1`）不能单独移动；有来源记录的普通分支（历史 fork）要留在父工作区；DSH ≥ 0.2.2 的无来源 fork 是独立会话，不阻止移动。
5. `traceSession(id)` 无**子代理** descendants（普通分支会出现在谱系里，但不再阻止移动）。
6. 目标 workspace 存在且 `status() === 'ok'`；目标目录不存在。
7. 源目录唯一；目标目录由 `locate({id,cwd:target.path})` 推导。
8. `open(id,'write')` 成功后再 close，证明没有其他进程正在写。
9. `readSession(id)` 可完整 replay；记录事件数。
10. `canReconcileMove`：`registry.headers` 是 Map，`registry.host.rememberSessionPath` 是函数，`target` 有 `attachSession`/`detachSession`。

### 8.2 事务步骤

```
root       = dirname(dirname(sourceDir))
tempRoot   = join(dirname(root), '.dsh-session-mng-tmp')   // 必须在 sessions root 外
backupDir  = join(tempRoot, `move-${id}-${time}-${rand}`)
targetDir  = dirname(locate({id, cwd: target.path}))

1. rename(sourceDir, backupDir)          // 源目录原子移出 root；EXDEV 则 cp+rm
2. cp(backupDir, targetDir, recursive)
3. 读 targetDir 当前 generation 日志，扫描 zstd frame magic + 解压验证找到 header 帧；
   header.cwd = target.path；用 checksumFlag 重新压缩该帧；拼回其余原始字节；
   写临时文件 → fsync → rename（mode 0600）
4. 复核 header == {...oldHeader, cwd: target.path}；readSession 成功且事件数 == 原始数
5. registry.headers.set(id, newHeader)
   registry.host.rememberSessionPath(id, target.path)      // 0.3 only；0.4 无此缓存
   registry.invalidSessionPaths.delete(id)
   // 0.4（Workspace v3）：attachSession 拒绝已被其他工作区记账的会话
   //   （WorkspaceSessionOwnedError / WORKSPACE_SESSION_OWNED），先 detach 旧工作区，再 attach 目标
   if (0.4) await source.detachSession(id)   // 0.4 先 detach
   await target.attachSession(id)            // 公开 API
   if (0.3) await source.detachSession(id)   // 0.3 保持原顺序：先 attach 后 detach
6. rm(backupDir)
```

同一工作区移动（source.id === target.id）：只更新 `headers` 缓存，不再调 `attachSession`/`detachSession`。

### 8.3 回滚

步骤 2–5 任一失败：

1. 若 `target.attachSession` 已成功，`target.detachSession(id)`；0.4 先 detach 后 attach 失败时，把会话 re-attach 回 `source`（0.4 下 `source.attachSession` 前目标工作区已不存在该记账，幂等 detach 无影响）。
2. 恢复 registry 缓存：`headers.set(oldHeader)`、`rememberSessionPath(source.path)`。
3. `rm(targetDir)`。
4. `rename(backupDir, sourceDir)`（EXDEV 则 cp+rm）。
5. 回滚本身失败 → `manual-recovery`，details 给出 source/target/backup 三个路径。

### 8.4 为什么只移动冷会话

`workspaceRegistry.readSessionHeader` 优先返回 live Session 的内存 header；live Session 的 header 是不可变的。改写磁盘后，进程内 Session 仍是旧 cwd，继续对话/写日志都会与磁盘不一致。因此 0.1.0 直接拒绝 live 会话，提示重启 DSH 后重试。0.2.0 再评估「重启后生效」的排队方案。

## 9. 彻底删除

### 9.1 预览

- 每个 root 必须已归档。
- `traceSession(root)` 递归收集 descendants，并按 header 拆成两类：**子代理**（`origin:'subagent'` / `delegationDepth≥1`，随 root 级联）与**普通分支**（历史 fork 仍带 `parentSession`）。遇到分支即停止下钻，分支的子代不随 root 删除。
- 每个待删 id：找目录、递归算字节、尝试 `readSession` 标记可读/损坏；分支只读标题，供「不会被删除」提示使用。
- 返回 roots、descendantCount（仅子代理）、sessions、forkChildren、totalBytes、errors。

### 9.2 执行

1. `confirm === true`；重新校验 root 仍已归档（防 TOCTOU）。
2. 重算 roots + **子代理** descendants；普通分支不参与；总 id 数 > 500 拒绝。
3. 任一会话 live 或 running → 拒绝（live 会在内存留下幽灵行）。
4. 每个存在的目录 `rename` 到 `tempRoot/delete-<batch>-<id>-<rand>`；记录映射。
5. 清理 registry：`unarchiveSession`、所属 workspace `detachSession`、可选删除 headers/sessionPaths 缓存。
6. 成功 → `rm` 所有 trash 目录并验证；失败 → 把 trash 移回原位，并尽力 `attachSession` + `archiveSession` 恢复账本，返回错误。
7. 若最终 rm 失败 → `leftover-trash`，details 给出残留路径；不谎报成功。
8. 保留下来的分支 header 仍记录已删除的父 id；宿主 0.2.1-rc.3 把这类历史 fork 当独立会话，插件列表用 `parentPresent:false` 显示「来源父会话已不存在」。

## 10. 安全

- 路由只接受 loopback / `webRuntime.trustedHosts`；拒绝 cross-site 与不匹配 Origin；`allowRemote` 默认 false。
- body 上限 64 KiB；不接受路径或命令参数。
- 不使用 shell；文件操作只针对 `locate` 与受控扫描得到的会话目录。
- 日志只写 action/id/结果码，不写标题、消息、路径全文。
- 不复制用户 cookie/凭据；开发验收用的临时认证 URL 只写 `/tmp` 并在使用后删除。

## 11. 测试

| 文件 | 覆盖 |
|---|---|
| `test/title.test.js` | 清洗、UTF-8 截断、turn 抽取、预算收缩 |
| `test/store-jsonl.test.js` | header 解析、cwd 重写、后续字节不变、generation 选择、stage/rollback、删除 round-trip |
| `test/state.test.js` | 工作区归属、归档/置顶、三态分类（根/分支/子代理）、`parentTitle`/`parentPresent`、orphans、capabilities |
| `test/service.test.js` | 移动成功、workspace seam 失败回滚、删除成功/拒绝、删除保留普通分支、分支不阻止移动、子代理仍阻止移动、冷标题事件形状 |
| `test/api.test.js` | fence、state 信封、未知 action、方法、坏 JSON、超大 body、错误码 |

`node --test` 29 个测试全绿。

## 12. 已知限制与 0.2.0 方向

- live 会话不能移动/删除（重启后重试）。
- 有子代理后代的会话不能单独移动（0.2.0 整枝移动）。
- 普通分支（含历史 fork）不随父会话删除；有来源记录的旧分支会失去来源标识（显示「来源父会话已不存在」）。**DSH 0.2.2-rc.1 起普通 fork 不再写 `parentSession`**（官方升级指南："no replacement source field is written"）：新分支没有来源可显示，插件用 `isSeeded` 兜底识别为分支并标注「来源未记录」，允许单独移动；子代理仍带 `origin:'subagent'`，判定不受影响。
- 移动是整目录复制，大日志会慢；0.2.0 评估 rename/增量。
- 非 JSONL 后端不支持移动/删除。
- workspace 缓存 seam 是版本敏感点；升级 DSH 后先跑测试与实机验收。
- 侧栏标题在冷会话重命名后可能要刷新页面才更新（与宿主投影缓存有关）。
- 0.2.0 候选：侧栏菜单、内容搜索、导出、pin、整枝移动、体检/修复。

## 13. 列表视图与选择语义（0.1.1）

0.1.1 在 Client 内新增纯函数 `computeView`，把“过滤 → 排序 → 分组 → 折叠 → 每组分页 → 可见集”集中到一处，避免选择集与过滤条件各算各的。

- **默认折叠**：`totals.all > 100` 时 `expanded === null` 解释为全部折叠；`<= 100` 解释为全部展开。用户点击后 `expanded` 变成显式 Set。
- **每组分页**：`limits[groupId]` 默认 50，`加载更多` 每次 +50；只影响 `renderedRows`，不影响 `visibleRows`。
- **可见集**：`visibleRows = 过滤结果 ∩ 已展开工作区`；搜索时所有命中工作区强制展开（并禁用折叠按钮）。
- **选择裁剪**：`viewKey` 由 `generatedAt + tab + workspaceFilter + query + includeSubagents + defaultExpanded + expanded` 组成；变化后 `selected = selected ∩ visibleIdSet`，隐藏会话自动取消选择。
- **批量操作**：只使用 `visibleRows` 中的已选行；`全选当前列表` 只选可见集；批量条提示“选择仅作用于当前筛选与展开结果”。
- **吸附**：过滤工具栏与批量条包在同一个 `.dsm-sticky`（`position: sticky; top: 0`）中，滚动时整体吸在设置弹窗内容区顶部；批量条不再是独立 sticky。

0.2.0 已把 `state` 拆成「工作区概览 + 按工作区分页 sessions」：过滤/排序/分页/分支嵌套在 Host 完成，客户端只保留组顺序、展开集合、选择集与渲染；老 Host 回退（`/state`）时仍由客户端 `computeView` 做每组 50 条本地窗口。详见第 14 节。

## 14. 0.2.0 读取面与零 IO catalog

目标：1000–10000 条会话时首屏与翻页都不再拉全量。

### 14.1 数据来源（快路径）

`lib/catalog.js#fromContext` 从两块宿主内存数据组装全部行：

1. `workspaceRegistry.headers`：`Map<id, header>`，宿主启动时由 `sessionPersistence.list()` 一次性建好，含全部已存储会话的 parentSession/origin/delegationDepth/isSeeded/createdAt/cwd/agentPreset。插件**不额外读盘**。
2. `sessionProjectionCache.cachedSnapshot(header)`：零 IO 返回 `title`、`sessionListMetadata{blank,lastPromptAt}`；live 会话用 `sessionProjections.cachedSnapshot(session)`。

在此基础上合并 `ctx.sessions.list()`（live 会话）、`archivedSessionIds` / `pinnedSessionIds`、workspace 账本（`sessionIds` → cwd → ungrouped），计算三态分类与全域 `parentTitle` / `parentPresent` / `forkCount`。行字段与 0.1.x `/state` 兼容。

两个 seam 都是版本敏感点：`headers` 必须是 Map、投影缓存服务可 `ctx.get('sessionProjectionCache')`。任一缺失时 `catalogAvailable()` 为 false，`service.catalogFor()` 走 `createLegacyCatalogCache`（`buildState` + 30 s TTL）；返回结构完全相同，只有 `source: "legacy"` 和成本不同。

**旧缓存缺 `sessionListMetadata` 的兜底（0.2.7）**：DSH 升级前写下的投影缓存没有 `blank` 字段，`fromContext` 只能给出 `blank: false, blankKnown: false`（未知绝不当空会话隐藏，否则可能藏掉真实对话）。但未知行若按普通行显示，旧空壳会变成「未命名」垃圾行，也不进 `/blanks`。`service.catalogFor()` 在 catalog 建好后对 `blankKnown === false` 的行调用 `readLogStartedBatch()`：`persistence.locate()` 定位当前代日志，流式解压（Zstd 多帧）并搜 `"type":"turn/start"`，命中即停；**有 `turn/start` ⇒ 非空、`blank: false`；读完都没有 ⇒ `blank: true`**，与宿主 `sessionListMetadata` 的折叠规则一致。结果写回 catalog row（`blankKnown: true`）后再过滤/计数，因此 `overview`、`sessions`、`search`、`blanks` 的计数与清理按钮全部一致。`blank=false` 的答案在进程内永久复用；`blank=true` 的答案 30 s 后重新扫描（会话可能刚收到第一条提示词）。读不到/解不开日志时保持未知并可见，不猜空。该兜底只发生在缓存缺字段时；正常缓存路径仍是零会话日志 IO。

### 14.2 分页、排序与分支

- 过滤：tab / workspaceId（或 ungrouped）/ query / blank / subagents 全部在 Host 完成；`showBlank=false` 时在分页前剔除空会话。
- 排序：`updated`（`max(createdAt,lastPromptAt)`）/`created`/`title`/`size`，全部追加 `id` 升序 tie-break。
- branch-aware：先排序，再用 `orderBranchRows` 把分支挂到父行之后（父不在过滤集则保持顶层），最后 `slice(offset, offset+limit)`。`total` 是过滤后的总数，`hasMore` 由此得出。
- `parentStub`：fork 行的父不在当前页时下发 `{id,title,present}`，客户端据此区分「来自某父」与「父已不存在」；`forkCount` 始终是全域名额。
- 标题：常规只读投影缓存；本页仍缺标题时，才对本页 ≤50 条做 2 s 预算的 `readTitleSnapshots` 兜底，仍缺失计入 `titlesPending`。

### 14.3 大小

- 页内：`readLogFacts` 用 `sessionPersistence.locate()` 推目录 + `currentLogFile`（readdir 选最高代）+ `stat`，只读本页文件；不用 `findSessionDirs`/`stat(id)`（miss 时会全库扫描）。
- 总量：`GET /sizes` 一次 `sessionPersistence.list()`（并发 3），聚合 **catalog 可见行**（随 `subagents` 开关），进程内 TTL 60 s；归档/恢复/移动/删除/改标题后失效。`sizeScanMax` 超出时返回 `sizes-pending` 降级。
- 客户端首屏不等待大小：先渲染计数，`/sizes` 后台返回后补「总大小/组大小」，失败显示「—」。

### 14.4 进程内存记账

- `deletedIds`：本进程删除后注册表 header 缓存仍可能保留到重启；删除成功后记账并从 catalog 过滤，`/sizes` 对账时清理。
- `titleOverrides`：冷会话 `title/apply` 后宿主投影缓存下次 fold 前可能仍是旧标题；写成功后记账优先使用，5 分钟 TTL + `/sizes` 对账收敛。
- 幽灵行：外部删除由页内 stat（缺日志则不显示大小）与 `/sizes` 对账收敛，不追求跨进程实时一致。

### 14.5 客户端

`overview` 首屏 → 每个展开工作区一页 → 加载更多按 offset 追加；pages 缓存 + rowCache + scopeKey 失效；并发 3。搜索防抖后走 `/search`；选择只允许已加载且展开的行，scope 变化清空；详情用 `/session` 独立取数，不再因刷新清空；`window.focus` 只静默刷 overview。老 Host（`/overview` 404）一次性回退到 `/state`，保留每组 50 条本地窗口与「加载更多」。

## 15. DSH 0.4 兼容与 0.2.8 行为

### 15.1 Workspace environments 兼容层（`lib/workspace-compat.js`）

DSH 0.4 从 `Workspace` 实体移除了 `path` 与 `status()`：工作区主目录改由 `ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)` 给出，目录可用性改由 `environments.unavailable(environment.resources)` 判断。插件不写版本号判断，而是**每次调用按宿主形状特性检测**：

- `workspacePath(registry, workspace)`：`registry.environments.mainDirectory` 是函数且 `workspace.defaultEnvironmentId` 为非空字符串 ⇒ 走 0.4；否则回退 0.3 的 `workspace.path`。环境未知或读取抛错时不崩，继续尝试 `.path`，两者都拿不到才返回 `undefined`（调用方按 `missing-dir` 处理，绝不臆造路径）。
- `workspaceStatus(registry, workspace)`：0.4 下先 `environments.require(envId)` 取 `resources`，空即 `missing-dir`；`environments.unavailable(resources)` 返回空数组 ⇒ `ok`，否则 `missing-dir`；接口缺失 ⇒ `unknown`；抛错 ⇒ `missing-dir`（与 0.3 `status()` rejection 同义）。0.3 回退 `await workspace.status()`。
- 调用点：`lib/catalog.js` / `lib/state.js` 的工作区 `path`/`status` 与 `workspaceByPath` 索引；`lib/service.js` 的移动目标路径/状态、`cwd.to`、移动校验与回滚的 `sourcePath`、repair 的 `workspace-missing` 判定；`lib/workspace-sync.js` 的 `canReconcileMove`（0.4 无 `host.rememberSessionPath`、有 `environments` 也放行）、`reconcileMove`（仅 0.3 写 `rememberSessionPath`）、`findWorkspaceByPath`。

### 15.2 跨工作区移动：0.4 先 detach 再 attach

DSH 0.4 的 `attachSession` 会以 `WorkspaceSessionOwnedError` / `WORKSPACE_SESSION_OWNED` 拒绝仍被**其他工作区**记账的会话，所以 0.3 的「先 attach 后 detach」在 0.4 上必败。`reconcileMove()` 按宿主形状选择顺序（`movingNeedsDetachFirst(registry)` 判 `typeof registry?.environments?.mainDirectory === 'function'`）：

- **0.4**：`await source.detachSession(id)` → `await target.attachSession(id)`；attach 仍被拒（并发 attach 等）时把会话 `re-attach` 回 `source` 再抛错，不会留下「既不属源也不属目标」的会话。
- **0.3**：保持原顺序 `await target.attachSession(id)` → `await source.detachSession(id)`。
- **同一工作区移动**（`source.id === target.id`）：只刷新 `registry.headers`，不调任何实体方法。
- 回滚 `rollbackMoveReconcile()` 统一走 `restoreSourceAccounting()`：先幂等 `target.detachSession(id)`，再 `source.attachSession(id)`；两代顺序都能把会话还原到源工作区。子代理整枝移动时逐个成员先 detach 再 attach。

### 15.3 详情页：归档/恢复成功后回列表

- `archiveFromDetail(id)` / `restoreFromDetail(id)`：调用单条归档/恢复，`totals.succeeded > 0` 才 `backToList()`；失败或部分失败留在详情页显示错误 toast。
- 详情页归档命中工作树安全网时，`archiveScope` 记住 `fromDetail: true`；确认框 `onConfirmed` 在成功（`succeeded > 0`）后同样回列表。
- 已归档会话的按钮文案由「恢复并打开」(restoreAndOpen) 改回「恢复」(restoreAction)；点击仅恢复并回列表，**不关闭设置面板、不自动打开会话**；`restoreAndOpen` 文案键已移除。
