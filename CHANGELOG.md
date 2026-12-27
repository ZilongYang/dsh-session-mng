# Changelog

## 0.2.8 — 2026-12-27

### Fixed

- **适配 DSH 0.4 的 Workspace environments API，同时兼容 0.3**。DSH 0.4 从 `Workspace` 实体上移除了 `path` 与 `status()`：路径改由 `ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)` 给出，目录可用性改由 `environments.unavailable(environment.resources)` 判断。
  - 新增 `lib/workspace-compat.js`：每次调用按宿主形状特性检测（存在 `environments.mainDirectory` 且有 `defaultEnvironmentId` 走 0.4，否则回退到 0.3 的 `workspace.path` / `workspace.status()`）；未知环境或检测失败报 `missing-dir`，不崩溃也不返回 `undefined` 路径。
  - `lib/catalog.js`、`lib/state.js`：工作区列表的 `path`/`status` 改由兼容层解析；`workspaceByPath` 只用解析后的路径建索引。
  - `lib/service.js`：跨工作区移动的目标路径/状态检查、移动结果 `cwd.to`、移动校验与回滚的 `sourcePath`、repair 的 `workspace-missing` 判定与错误详情，全部改走兼容层。
  - `lib/workspace-sync.js`：`canReconcileMove` 在 0.4（无 `host.rememberSessionPath`、有 `environments`）同样放行并为真；`reconcileMove` 仅在 0.3 才写 `rememberSessionPath`，0.4 走 headers 缓存 + 实体 `attachSession/detachSession`；`findWorkspaceByPath` 用兼容路径匹配。
- **DSH 0.4 跨工作区移动报 `WORKSPACE_SESSION_OWNED`**：0.4 的 `attachSession` 会以 `WorkspaceSessionOwnedError`/`WORKSPACE_SESSION_OWNED` 拒绝仍被旧工作区记账的会话，先 attach 后 detach 的顺序直接失败。现在 0.4 上改为**先 `source.detachSession(id)` 再 `target.attachSession(id)`**；0.3 保持原「先 attach 后 detach」顺序；同一工作区移动只刷新 headers 缓存，不调实体方法；0.4 先 detach 后 attach 被拒时把会话 re-attach 回源工作区，回滚路径在两代上都能把会话还原到源工作区。子代理整枝移动时逐个成员先 detach 再 attach。
  - 新增测试：detach-first 顺序、目标已记账时 `WORKSPACE_SESSION_OWNED` 负例、attach 被拒后源工作区账本还原、0.3 attach-then-detach 不回归、子代理整枝移动逐个成员先 detach 再 attach、同工作区不动账本。
- **详情页归档/恢复成功后回到会话列表**：归档（成功项 `totals.succeeded > 0`）或恢复成功后回到列表页；失败或部分失败（该条没成功）留在详情页显示错误 toast。归档经由工作树确认框时保留「来自详情页」标记，确认后同样回列表。
- **详情页已归档会话的按钮由「恢复并打开」改回「恢复」**：点击仅恢复并回到列表，**不关闭设置面板、不自动打开会话**。文案键 `restoreAndOpen` 一并移除。

### Compatibility

- 实测宿主 DSH `0.4.0-rc.1` 桌面版（子龙验收通过）：工作区列表与路径正常、跨工作区移动成功、详情页归档成功回列表、已归档会话按钮「恢复」点击后回到列表且不再关闭设置面板。
- 宿主兼容声明不变（`engines.dsh` `>=0.2.0-rc.1 <1.0.0-0`）；`dsh.compatibility.dshReleases` 补 `0.4.0-rc.1: compatible`。
- `npm test`（`node --test`）**186 / 186 全绿**（0.4 兼容 + detach-first + 详情页归档/恢复回列表共新增 20 条）；`node --check` 入口与 `lib` 全部通过。
- 调查记录：验收期间观察到**归档/恢复时 App 窗口关闭一次**，排查结论是宿主发出的**干净 `exit(0)`**（非插件崩溃、无未捕获异常）；与本插件写操作无关，未在 0.2.8 改动。
- 相关文档：[docs/RELEASE-CHECKLIST-0.2.8.md](docs/RELEASE-CHECKLIST-0.2.8.md)。

## 0.2.7 — 2026-12-23

### Fixed

- **旧投影缓存缺 `sessionListMetadata` 时，空会话被当成普通「未命名」会话**。DSH 升级前写下的持久投影缓存没有 `blank` 字段，catalog 对这种行只能报告 `blank: false, blankKnown: false`：它们出现在会话管理默认列表（显示为「未命名」），却不计入 `overview` 的空会话数，也不进 `blanks` 的 id 列表 —— 「归档空会话（N）」「清理空会话（N）」都漏掉它们。
  - 修复：`catalogFor()` 对 `blankKnown === false` 的行流式读当前会话日志（明文 JSONL 与 Zstd 多帧），按与宿主相同的规则找第一个 `"type":"turn/start"`：命中 → 非空（`blank: false`）；读到 EOF 未命中 → 空会话（`blank: true`）。回填后再进入过滤/计数/按钮，`overview`、`sessions`、`search`、`blanks` 口径一致。
  - 空会话结论 30 秒后重查（会话可能刚收到第一条提示词）；非空结论进程内永久复用；归档/恢复/移动/删除等使读缓存失效时一并清空。读不到或解不开日志保持未知并可见，不猜空。正常缓存路径仍是零会话日志 IO。
  - 实测 DSH 0.3.0-rc.4 桌面版：`归档空会话（25）` + `清理空会话（17）` = 已隐藏的 42 个空会话；全部 305 / 活跃 261 / 已归档 44 与总览 347 / 已归档 61 / 已隐藏 42 自洽。
  - 相关文档：[docs/RELEASE-CHECKLIST-0.2.7.md](docs/RELEASE-CHECKLIST-0.2.7.md)。

### Compatibility

- `npm test`（`node --test`）166 / 166 全绿；新增空日志扫描（明文、Zstd 多帧、长消息跨块、消息文本里转义引号不误判）与「旧缓存缺字段 → 日志兜底 → 分类/按钮一致」两条测试。
- 宿主兼容声明不变（`engines.dsh` `>=0.2.0-rc.1 <1.0.0-0`）；`dsh.compatibility.dshReleases` 补 `0.3.0-rc.4: compatible`。

## 0.2.6 — 2026-12-13

### Changed

- **`engines.dsh` 上界从 `<0.4.0-0` 放宽到 `<1.0.0-0`**：`engines.dsh` 与 `dsh.compatibility.dsh` 同步为 `>=0.2.0-rc.1 <1.0.0-0`（下界不变），`dshReleases` 保留 `0.3.0-rc.1: compatible`（此前已标过），版本 0.2.5 → 0.2.6。
  - 语义：**DSH 0.x 全程**（0.2 / 0.3 / 0.4 … 0.9，含预发布）都允许安装与运行，不再因 DSH 每发一个 minor（0.4、0.5 …）就被判不兼容，也不必再等市场索引约 24 小时刷新；`1.0.0` 起才重新收紧。
  - 宿主门禁是 `semver.satisfies(version, range, { includePrerelease: true })`：`<1.0.0-0` 能接住 `0.9.x` 的预发布（如 `0.9.0-rc.1`），并排除 `1.0.0` 的所有预发布（`1.0.0-alpha.0` 等）与正式版；注意在 `includePrerelease` 下写 `<1.0.0` 反而会把 1.0.0 的预发布放进来。
  - 仅元数据与文档改动，运行代码与 0.2.5 完全相同，无需迁移。

### Compatibility

- 代码自查（按 0.3.0 删除/改名清单逐项）：未使用 `ctx.rewind` / rewind Remote、`sessionActivities`、`evaluateState`；`sessionProjections.snapshot` 是主路径，`sessionProjections.cachedSnapshot`、`sessionProjectionCache.cachedSnapshot`、`cachedPredecessorTitle` 只作为 `typeof === 'function'` 特性检测后的**可选回退**出现（`lib/catalog.js`、`lib/worktrees.js`），接口不存在时自动降级，不是硬依赖，因此无需迁移。
- 宿主门禁复核：`semver@7.8.5` 按宿主语义 `includePrerelease: true` 验证 `>=0.2.0-rc.1 <1.0.0-0`：`0.2.1-rc.5`、`0.3.0-rc.1`、`0.9.0-rc.1`、`0.9.9` 全部通过；`1.0.0-alpha.0`、`1.0.0` 被拒。
- `npm test`（`node --test`）164/164 全绿；`node --check` 入口与 `lib` 全部通过。
- 相关文档：[docs/RELEASE-CHECKLIST-0.2.6.md](docs/RELEASE-CHECKLIST-0.2.6.md)。

## 0.2.5 — 2026-12-13

### Added

- **补齐并维护 `engines.dsh` 兼容声明**。DSH 自 `0.2.1-alpha.3` 起，插件兼容性**只按插件自己的 `engines.dsh`** 判定（`peerDependencies` 不参与），没写 `engines.dsh` 的包不做兼容性限制；本插件此前只有 `engines.node`，所以从不告警，但也没有任何兼容性声明。现在声明：
  - `engines.dsh` = `>=0.2.0-rc.1 <0.4.0-0`（保留 `engines.node >=20.3`）；
  - `dsh.compatibility.dsh` 同步为同一范围；
  - `dsh.compatibility.dshReleases` 补 `0.3.0-rc.1: compatible`。
  范围覆盖 `0.2.0-rc.1` 起的 0.2.x / 0.3.x（含 `0.3.0-rc.1` 与 `0.3.0`）；`<0.4.0-0` 的上界能一次排除 0.4.0 的所有预发布（`0.4.0-0`、`0.4.0-alpha.0` …）与正式版。

### Compatibility

- 实测宿主 DSH `0.3.0-rc.1`（桌面 App，2026-12-13）：设置页、整段标题生成、归档/恢复、跨工作区移动、归档删除均正常；**164 个测试全绿**。
- 代码自查：插件用 `export const inject = ['webServer', …]` 与 `ctx.slots.inject('settings.section')`，不涉及 DSH 0.3.0 删除/改名的 API（`ctx.rewind`、`sessionActivities`、`sessionProjections` 的 `checkpoint`/`restore`/`hydrate`/`cachedSnapshot`、`cachedPredecessorTitle`、`evaluateState`），无需改代码。
- 宿主门禁按 `semver.satisfies(version, range, { includePrerelease: true })` 判定，所以 `0.3.0-rc.1` 这类预发布能被该范围接住；若按默认（不带 `includePrerelease`）的 node-semver 语义，预发布只在同 `major.minor.patch` 的比较器下放行，会误判为不兼容。
- 相关文档：[docs/RELEASE-CHECKLIST-0.2.5.md](docs/RELEASE-CHECKLIST-0.2.5.md)。

## 0.2.4 — 2026-11-15

### Changed

- **「最近消息」与整段标题不再把系统注入当用户消息**。DSH 0.2.x 会在会话里写入大量 `source.kind` 不是 `user` 的 `user/message`（每轮的运行时提醒、时间上下文、技能目录、MNEMON 记忆快照、工具/子代理通知、审批策略通知）。插件此前只看 `event.type`，于是：
  - 详情页「最近消息」几乎永远显示 5 条 `<system-reminder>` / 记忆快照，看不到用户自己说的话；
  - 整段标题生成的输入被噪音淹没，`shrinkToBudget` 还会从中间删掉真实轮次、把技能目录留下。

  实测 120 个会话日志：**1005 条 `user/message` 里只有 324 条（32%）是真人输入**（`user`）+ 真实 agent 消息（`agent-message`）。现在是白名单：`user`、`agent-message`（form `relay`）、以及没有 `source` 字段的老日志；其余（含未知新 kind）一律视为注入。
  - 标题侧：过滤后若一个用户轮都不剩，**退回旧口径**，任何会话仍能出标题；
  - 预览侧：**不兜底**，显示空态；`POST /preview` 响应新增 `skipped`（本次窗口内被隐藏的注入条数，纯加法），客户端显示「已隐藏 N 条系统注入」。
  - 未改变 wire 形状：既有字段不变，只新增 `skipped`。

### Added

- **归档 × 工作树安全网（适配 DSH 0.2.2-rc.2 起的工作树回收）**。宿主自 rc.2 起会在**归档**时删除该会话创建且干净的检出目录（分支保留；未提交改动、被忽略文件会丢失）。插件归档走 `workspaceRegistry.archiveSession()`，同样触发，但此前没有任何提示。
  - 新只读路由 `POST /worktrees`（`{sessionIds}` ≤ `maxBatch`）：三层检测（`sessionProjections.snapshot` → `sessionProjectionCache.cachedSnapshot` → 受 `worktreeScanMaxBytes` 限制的日志扫描），只统计 `owned: true` 的创建；无法判定（日志超限、fork 继承边界不可知、宿主没挂工作树服务）**诚实返回 `unknown` / `supported:false`，绝不假装「没有」**。
  - 归档前**仅在命中工作树时**弹确认框（列路径 +「分支保留，检出目录与未提交/被忽略文件会丢失」+ 指向 `retainOnArchive`），其余情况保持今天的一键归档。
  - 恢复后 toast 追加「曾创建 N 个工作树，检出目录已在归档时删除（分支保留），需要时用「恢复工作树」」；`POST /unarchive` 响应新增 `worktrees`（纯加法）。
  - 已归档会话的详情页常驻一行同义提示。
  - 新配置 `worktreeScanMaxBytes`（默认 8 MB，范围 64 KB–512 MB）。
- **兼容矩阵补 `0.2.2-rc.2` / `0.2.2-rc.3`**（此前只到 `0.2.2-rc.1`）。

### Compatibility

- 实测宿主 DSH `0.2.2-rc.3`（桌面 App 与全局 CLI，均为 rc.3）：`/overview` 200 且 `source: "catalog"`（零 IO 快路径生效）、`/sessions` 200、`/misplaced` 200；`dsh-workspace` 的 `archiveSession` / `unarchiveSession` / `attachSession` / `archivedSessionIds` / `pinnedSessionIds` 签名未变。
- 官方升级指南 rc.1 → rc.2 共 19 条，与本插件使用面相交的只有 `archive-worktrees` 一条；rc.2 → rc.3 无新指南目录。
- **164 个测试全绿**（新增 20 条：注入过滤/兜底/老日志/`agent-message`、预览 `skipped`、工作树记录解析、投影 owned 过滤、三层检测、超限 unknown、fork 继承 unknown、`/worktrees` 路由、`unarchive` 附带工作树）。
- 相关文档：[docs/COMPAT-2026-11-15-dsh-0.2.2-rc.3.md](docs/COMPAT-2026-11-15-dsh-0.2.2-rc.3.md)、[docs/PLAN-2026-11-15.md](docs/PLAN-2026-11-15.md)、[docs/RELEASE-CHECKLIST-0.2.4.md](docs/RELEASE-CHECKLIST-0.2.4.md)。

## 0.2.3 — 2026-11-06

### Added

- **工作区归属自检 + 「一键归位」**：左侧栏只渲染工作区账本（`workspaceRegistry` 的 `sessionIds`）里的会话；当某会话的 header `cwd` 明明属于某个工作区、但账本里没有它时（典型症状：**右边会话管理能看到、左边栏看不到**），会话管理页会显示横幅并给出「一键归位」按钮；这类行带「未归位」徽标，详情页也有「一键归位」按钮。
  - 归位是**纯账本写操作**：`attachSession` 先校验 header `cwd`（realpath）与工作区目录一致、目录存在，再把这个 id 加回 `sessionIds`；**不改会话日志一个字节**，live / archived 会话都安全；
  - 归位后宿主会把新的 Workspace 快照推给所有已连接客户端，侧栏通常即时出现；若宿主自己的 `session.list` 仍不返回该会话，提示会明确写「需重启后再试」，不假装成功；
  - 新只读路由 `GET /misplaced`（候选 id 列表，受 `maxBatch` 限制并标注 `truncated`）与新写路由 `POST /repair`；`/overview` 的 `totals` 新增 `misplaced` 计数；行新增 `membership: 'ledger' | 'cwd' | 'none'` 与 `can.repair`（纯加法）。
  - 子代理会话从不作为归位候选（它们由父会话的 catalog 管辖）；`cwd` 不匹配任何工作区、工作区目录不存在、未知 id、子代理分别返回 `no-workspace-match` / `workspace-missing` / `not-found` / `session-subagent`。

### Compatibility

- 144 个测试全绿（新增 8 条：membership 分类、overview `misplaced` 计数、repair 幂等、宿主列表缺失诚实上报、无匹配、子代理、目录缺失、未知 id，以及 `/misplaced` 与 `POST /repair` 路由）。
- 未改变既有 wire 形状：新增字段全部是加法，旧 Client 不受影响。
- 实机验收（子龙，2026-11-06，桌面 App）：重启后横幅出现 → 点「一键归位」→ **左侧栏当场出现该会话（无需重启）**；账本 `sessionIds` 10 → 12，见 [0.2.3 发布检查清单](docs/RELEASE-CHECKLIST-0.2.3.md)。

## 0.2.2 — 2026-11-05

### Changed

- **适配 DSH 0.2.2：普通 fork 不再写 `parentSession`，插件仍能认出「分支」**。DSH 0.2.2 起 `SessionStore.fork()` / `sessionController.fork()` 不再记录普通 fork 的来源（官方升级指南："no replacement source field is written"），历史 fork 仍保留父 id。插件此前只靠 `parentSession` 判分支，于是 0.2.2 上新建的 fork 会被当成根会话。现在分类器在「非子代理」前提下把 `isSeeded: true` 也认作普通分支：
  - 新 fork 显示「分支」徽标，来源行标注「来源未记录」（不再误报「来源父会话已不存在」），不缩进，**允许单独移动**（0.2.2 里它本来就是独立会话）；
  - 历史 fork（有父 id）行为完全不变：缩进、`↳ 来自：父标题`、`N 分支` 计数、父已删除时「来源父会话已不存在」、不可单独移动；
  - 子代理仍按 `origin: 'subagent'` / `delegationDepth >= 1` 判定，默认隐藏、整枝移动、级联删除均不受影响。
  - Wire 行新增 `forkLineage: 'recorded' | 'none' | null`（纯加法）。
- **投影读取改用 `sessionProjections.snapshot()`**：DSH 0.2.2 给 `sessionProjections.cachedSnapshot()` 标了 `@deprecated`（"never use it to decide behavior"），live 会话的快路径改为 `snapshot(session, keys)`（0.2.1 也有该方法），旧宿主没有时回退 `cachedSnapshot`；冷会话继续用未废弃的 `sessionProjectionCache.cachedSnapshot()`。

### Removed

- **「刷新页面」按钮**：会话管理页头部的整页刷新按钮移除（它是浏览器/宿主层面的操作，放在会话管理页里属于产品错位；跨工作区移动后侧栏分组仍需要整页刷新才会更新，请用浏览器刷新 ⌘R）。这个一键刷新入口已挪到自用的 `dsh-zl-tools`（zTools）设置页。

### Compatibility

- 实测宿主 DSH `0.2.2-rc.1`（桌面 App）与 `0.2.1-rc.5`（全局 CLI）；`dsh.compatibility.dshReleases` 增加这两个版本。`dsh.compatibility.dsh` 维持 `>=0.2.0-rc.1 <0.3.0-0`。
- 136 个测试全绿（新增 6 条：分类器、移动口径、`forkLineage`、投影读取面优先 `snapshot`、客户端「来源未记录」渲染；移除 1 条刷新按钮用例）。
- 相关核查：[docs/COMPAT-2026-11-05-dsh-0.2.2-rc.1.md](docs/COMPAT-2026-11-05-dsh-0.2.2-rc.1.md)；实施计划：[docs/PLAN-2026-11-05-dsh-0.2.2-compat.md](docs/PLAN-2026-11-05-dsh-0.2.2-compat.md)。

## 0.2.1 — 2026-11-02

### Added

- **整枝移动（移动会话时连同子代理会话）**：根会话的子代理会话此前会阻止移动（`has-descendants`），现在它们跟随根会话一起迁移——先整体校验（任一会话已打开/运行中就整体拒绝，不留半移动状态），再逐个改写 header `cwd`、迁移目录、对账账本，任一步失败按逆序整体回滚；普通分支（fork）仍是独立会话，不跟随。移动成功的提示会写明「连同 N 个子代理会话一起移动」。
- **批量失败显示原因**：批量操作返回 200 但有条目失败时，toast 直接列出每个失败会话的 `code` 与消息（此前只显示「成功 0，失败 1」，看不出原因）。
- **「刷新页面」按钮**：设置页头部新增按钮，点击执行 `location.reload()` 重新加载整个 DSH 页面（与插件市场刷新同一个调用）。宿主侧栏的会话列表只在页面加载时拉取并按工作区分组，所以跨工作区移动会话后侧栏仍显示旧分组；点这个按钮即可让侧栏按最新归属重新分组。只重载客户端，不改变宿主进程里已打开的会话状态。
- **成功提示自动消失**：带操作按钮的成功提示（tone `ok`）现在也会自动隐藏（8 秒；不带按钮 5 秒），此前只要挂了按钮就永不消失；错误/警告提示仍保留到用户手动关闭。

## 0.2.0 — 2026-10-29

### Added

- **Host 侧会话 catalog（零会话日志 IO）**：新增 `lib/catalog.js`，从宿主的 `workspaceRegistry.headers`（启动时已建好的全量 header 索引）与 `sessionProjectionCache`（title / `sessionListMetadata`）组装会话行，不再为总览调用 `sessionController.list()`、`sessionPersistence.list()` 或批量 `readTitleSnapshots()`。内部 seam 全部特性检测；缺失时自动回退到 0.1.x 的 `buildState` 慢路径（30 s TTL），接口形状不变。
- **`GET /overview`**：首屏只返回工作区计数/归档计数/空会话计数、totals、orphans、capabilities、limits，**不含任何会话行**；10000 条会话的合成基准约 10 ms、payload 约 1.3 KB。
- **`GET /sessions`**：按 `workspaceId` + `tab` + `query` + `sort` + `offset/limit`（≤50）分页；Host 端 branch-aware 排序（父行优先）+ `id` tie-break 保证分页稳定；对不在本页的分支返回 `parentStub`；页内只对 ≤50 条日志做一次 readdir+stat 取大小。
- **`GET /search`**：跨工作区的标题/路径/id/父标题搜索（与 0.1.3 的搜索口径一致），一次请求返回每个命中工作区的 `total` 与首屏一页，供客户端自动展开。
- **`GET /session` / `GET /blanks` / `GET /sizes`**：详情单行、空会话 id 列表、按工作区/全局大小统计；大小统计复用一次 `sessionPersistence.list()` 并做 60 s 进程内缓存。
- **客户端两段式加载**：首屏 `overview` → 展开工作区时取第一页 → 「加载更多」按 offset 追加；每工作区页缓存 + 行缓存，请求并发上限 3，切换筛选/排序/搜索时按 scope 失效。
- **老 Host 回退**：`GET /overview` 404 时一次性探测并回退到 `GET /state`（0.1.4 行为），旧 Host + 新 Client 仍可用；`GET /state` 本身保持不变。
- **配置项**：`sizesTtlMs`（默认 60000）、`sizeScanMax`（默认 20000）、`pageLimitMax`（默认 50）。

### Changed

- **列表默认每工作区 50 条改由 Host 分页**：客户端不再持有全量行；组头计数与「剩余 N 条」来自 Host 的 `total`，组大小异步取自 `/sizes`（未到达时显示「—」）。
- **搜索改为宿主搜索**：输入防抖 250 ms 后请求 `/search`，命中工作区自动展开；搜索期间仍锁定折叠与「展开全部/收起全部」。
- **选择语义收紧**：只允许选择已加载且已展开的行；切换 tab/工作区/搜索/排序/开关会清空选择；「全选当前列表」只作用于已加载可见行，并提示另有 N 条未加载；批量提交前再次过滤未加载 id（数据安全）。
- **分支跨页展示**：父会话不在本页时不再误报「来源父会话已不存在」——有 `parentStub` 时显示「↳ 来自：父标题」，仅 Host 确认父不存在时才显示原提示；`forkCount` 始终是全域名额。
- **详情页独立取数**：进入详情先用行缓存立即渲染，再由 `GET /session` 补齐；刷新不会再因为「不在当前列表数据里」把详情踢回列表。
- **刷新策略**：写操作与「刷新」按钮改为刷新 overview + 按已加载深度重取当前展开工作区的页，保留选择与滚动位置；窗口重新获得焦点时只静默刷新 overview，不再全量重取。

### Fixed

- **排序键相同时行序不稳定**：`updated/created/size/title` 四种排序全部补 `id` 升序 tie-break，分页切片不再重复/漏行。
- **切换排序不重置分页与选择裁剪**：`sort` 纳入分页 limit 重置与选择裁剪的依赖键，修掉 0.1.x 遗留的失效漏项。
- **空会话 / orphan / 计数在分页后失真**：tabs 计数、hiddenBlankCount、hiddenSubagents、orphan 横幅与两个空会话按钮全部改为读 overview / `/blanks`，不再由「已加载行」推算。
- **老 Host 回退丢失每工作区分页**：回退 `/state` 时仍按每组 50 条渲染 + 「加载更多」，不一次性铺满整组。

### Compatibility

- 实测宿主 DSH `0.2.1-rc.2` / `0.2.1-rc.3`；`GET /state` 保留，0.1.x 客户端不受影响。
- 快速路径依赖的两个宿主内存 seam（`workspaceRegistry.headers`、`sessionProjectionCache`）仍属版本敏感点，已全部特性检测并保留慢路径兜底。

## 0.1.4 — 2026-10-28

### Fixed

- **会话详情页标题行不随页面滚动**：详情页顶部（「← 返回列表」、标题、运行/分支等徽标、「打开 / 归档」按钮）改为吸顶（`position: sticky`），滚动摘要、生成标题、最近消息等内容时始终可见，与列表页的筛选工具栏行为一致。
- **操作结果提示不再常驻**：提示改为浮动 toast（固定在右下角，不随列表滚动消失），纯成功提示 5 秒后自动隐藏；失败提示与带操作按钮的提示保留到手动关闭，避免错过失败原因。
- **一键清理空会话超过 50 条时预览报错**：删除范围预览与彻底删除改为按 `maxBatch`（默认 50）分批请求并汇总结果，一次确认可清理任意数量（如「清理空会话（80）」）。

### Added

- **「归档空会话（N）」**：有未归档空会话时显示，一键分批（每批 50）归档，归档后即可用「清理空会话」删除。

### Changed

- **「清理空会话（N）」显示条件**：只要存在已归档空会话就显示（不再要求其中必须有可删除项）；数量按全部已归档空会话计算，若其中有在 DSH 中打开、暂时无法删除的，按钮禁用并在悬停提示「重启后才能清理」。
- **页面头部布局**：「归档空会话 / 清理空会话 / 刷新」三个按钮移到「会话管理」标题同一行的右侧（顶部右对齐），副标题与统计信息在下方独占整行。

## 0.1.3 — 2026-10-28

### Fixed

- **分支会话被误判成子会话并默认隐藏**：只要会话 header 带 `parentSession` 就被当成子代理会话，导致侧栏有 2 条、设置页「会话管理」只有 1 条。现在按三态分类——根会话 / 分支会话（`isSeeded:true`、无委派深度）/ 子代理会话（`origin:'subagent'` 或 `delegationDepth≥1`）。
- **删除父会话会连带删掉历史分支**：宿主 `traceSession` 仍按 `parentSession` 把历史分支算作后代，插件原先按该谱系级联删除，且分支不需归档、也没有单独确认。现在只级联子代理；历史分支保留（父链接悬空无害，父被删后宿主会把它降级为顶层会话），预览单独提示，勾选后才删除。
- **父会话有历史分支时不能移动**：`has-descendants` 误拦。现在只有子代理后代阻止移动。

### Added

- 分支会话默认显示，并在所属工作区内缩进挂在父会话下方；父行显示「N 分支」计数，分支行副行显示「↳ 来自：父标题」。
- 搜索父标题时，其分支会话也会命中。
- 总览行显示「已隐藏 N 个子代理会话」；开关文案改为「显示子代理会话」。
- 删除范围预览提示：被删会话名下的 `N` 个分支不会被删除，但会失去来源标识；如需一起删除请勾选。
- 分支的来源父会话已被删除时，行/详情显示「来源父会话已不存在」。
- 移动有分支的父会话时，详情提示「移动只迁移本会话，分支留在原工作区并继续独立使用」。

### Changed

- 「子会话」文案统一改为「子代理」/「子代理会话」，与分支会话区分。
- 分支会话暂不支持跨工作区移动（保持父子同工作区），移动不可用提示按 live / 分支 / 子代理 / 有后代分别给出原因。
- `GET /state` 的行新增 `kind` / `isFork` / `parentTitle` / `parentPresent` / `forkCount`，`totals` 新增 `forks` / `hiddenSubagents`；`isSubagent` 保留用于兼容。
- 兼容声明增加 `0.2.1-rc.3: compatible`（保留 `0.2.1-rc.2`）。注意：当前安装的 rc.3 构建里普通 fork **仍会写** `parentSession`（DSH 源码中的「独立 fork」变更尚未进入该构建），所以「历史分支」形态短期仍会持续出现；插件对两种形态一视同仁。

## 0.1.2 — 2026-10-27

### Added

- 默认隐藏空会话（`blank: true`）：这类会话本来就不出现在侧栏会话列表；现在「会话管理」默认也不显示，可用「显示空会话」临时查看。
- 「清理空会话（N）」：批量清理**已归档且可删除**的空会话，仍先弹出删除范围确认；未归档空会话会提示先归档。
- 全部/活跃/已归档 tab 计数与隐藏空会话后的可见列表一致；总览行显示「已隐藏 N 个空会话」。

### Changed

- 删除范围确认改为**模态对话框**：内容区独立滚动，底部「我已了解」勾选与「确认彻底删除 / 取消」固定可见，不再随列表滚走。
- 删除范围弹窗支持点击遮罩取消、Esc 取消；加载/错误状态仍显示取消按钮。

## 0.1.1 — 2026-10-27

### Changed

- 会话列表改为**工作区优先**：会话总数 >100 时默认折叠所有工作区，点击展开；≤100 保持展开。折叠时只渲染工作区头，不渲染行。
- 每个工作区默认渲染 50 条，支持「加载更多（剩余 N 条）」；搜索/筛选后自动回到前 50 条。
- 搜索命中时自动展开命中的工作区，并禁用折叠/展开全部/收起全部，提示“搜索时自动展开命中工作区”。
- 过滤工具栏 + 批量操作条合并为同一个 sticky 头部，滚动时筛选条件与批量操作始终可见。
- 选择集裁剪到当前筛选与已展开工作区的可见集：切换 tab、工作区、搜索、折叠工作区、刷新后，隐藏会话自动取消选择；`全选当前列表` 只作用于可见集。
- 批量条增加“选择仅作用于当前筛选与展开结果”提示；批量移动不可用时区分 live 会话与一般不可移动项。
- 新增「展开全部 / 收起全部」。

### Compatibility

- 与 0.1.0 相同：DSH `0.2.1-rc.2` 实测；移动需要 Node `>=22.15`；移动/删除仅支持本地 JSONL 后端。

## 0.1.0 — 2026-10-27

首个公开版本。

### Added

- 设置页「会话管理」：按工作区分组列出活跃与已归档会话，支持搜索、工作区筛选、排序、刷新、批量选择。
- 整段会话标题生成：活跃会话走官方 `sessionTitle.rename`；已归档的冷会话按官方 `session/title` 事件形状追加，不需要恢复 Agent。提案可编辑，确认前零写入。
- 归档 / 恢复：基于官方 `workspaceRegistry`，运行中会话有「停止并归档」二次确认，恢复后回到原工作区原位置。
- 跨工作区移动：改写会话日志 header 的 `cwd`，迁移日志目录，并对账 workspace 账本；SessionId、归档状态、事件字节不变。失败全回滚。
- 彻底删除已归档会话：删除范围预览（根会话 / 子代理会话 / 目录 / 字节数），目录事务 + 账本清理；不可恢复。未归档或已打开会话拒绝删除。
- 最近消息预览、日志大小统计、失效归档标记清理、中英双语、浅色/深色主题。
- 零 runtime 依赖；不注册模型工具、不注册 title provider、不注入提示词。

### Compatibility

- DSH `0.2.1-rc.2` 实测；
- Node `>=20.3`（移动需要 `>=22.15` 的 Zstandard 支持）；
- 移动/删除仅支持本地 JSONL 会话后端。
