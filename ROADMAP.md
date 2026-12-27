# Roadmap

> 当前：`0.2.8` **已实现、子龙已在 DSH 0.4.0-rc.1 验收通过、待发版**（2026-12-27）：DSH 0.4 兼容（Workspace environments API 特性检测，保留 0.3 回退；`lib/workspace-compat.js`）、跨工作区移动修复（0.4 上先 detach 旧工作区再 attach 目标，修掉 `WORKSPACE_SESSION_OWNED`；0.3 保持 attach-then-detach）、详情页归档/恢复成功后回列表、已归档会话按钮「恢复并打开」→「恢复」（只恢复并回列表，不关设置面板、不自动打开会话）；186 测试全绿，见 [docs/RELEASE-CHECKLIST-0.2.8.md](docs/RELEASE-CHECKLIST-0.2.8.md)。`0.2.7` 已发布（2026-12-23）：旧投影缓存缺 `sessionListMetadata` 时的空会话兜底——`catalogFor()` 对 `blankKnown === false` 的行流式读当前日志找首个 `turn/start`，修掉旧空壳显示成「未命名」、不计入空会话、`归档空会话`/`清理空会话` 两个按钮漏掉它们；实测 `归档空会话（25）` + `清理空会话（17）` = 已隐藏 42 个空会话，166 测试全绿，见 [docs/RELEASE-CHECKLIST-0.2.7.md](docs/RELEASE-CHECKLIST-0.2.7.md)。`0.2.6` 已发布（npm / tag `v0.2.6` / GitHub Release，2026-12-13）：`engines.dsh` 上界由 `<0.4.0-0` 放宽到 `<1.0.0-0`（`>=0.2.0-rc.1 <1.0.0-0`，下界不变），**DSH 0.x 全程允许安装与运行**，不再因每个 minor（0.4、0.5 …）被判不兼容、也不用等市场索引约 24 小时刷新，`1.0.0` 起才重新收紧；`dsh.compatibility.dsh` 同步、`dshReleases` 保留 `0.3.0-rc.1: compatible`；仅元数据/文档改动，164 测试全绿，见 [docs/RELEASE-CHECKLIST-0.2.6.md](docs/RELEASE-CHECKLIST-0.2.6.md)。`0.2.5` 已发布（2026-12-13）：补齐并维护 `engines.dsh` 兼容声明（`>=0.2.0-rc.1 <0.4.0-0`，覆盖 `0.3.0-rc.1` 与 `0.3.0`，排除 0.4.0 全系预发布与正式版），`dsh.compatibility` 同步。已在 DSH `0.3.0-rc.1` 桌面版实测正常，164 测试全绿，见 [docs/RELEASE-CHECKLIST-0.2.5.md](docs/RELEASE-CHECKLIST-0.2.5.md)。`0.2.4` 已发布（npm latest / tag `v0.2.4` / GitHub Release，2026-11-15；实机验证：`/preview` 返回 `skipped=7`、`/worktrees` 返回 `supported:true`）：消息口径修复（标题/最近消息只认真实对话）+ 归档 × 工作树安全网（命中工作树才弹确认、恢复与详情页提示、`POST /worktrees`）。164 测试全绿，依据 [docs/COMPAT-2026-11-15-dsh-0.2.2-rc.3.md](docs/COMPAT-2026-11-15-dsh-0.2.2-rc.3.md) 与 [docs/PLAN-2026-11-15.md](docs/PLAN-2026-11-15.md)。`0.2.3` 已发布（npm latest / tag `v0.2.3` / Release，2026-11-06）：工作区归属自检 + 一键归位（左侧栏只渲染工作区账本，账本漏登记时用按钮 attachSession 补回；纯账本写、不改日志）。1 次实机验收：点按钮后左侧栏即时出现、账本 10→12。`0.2.2` 已发布（npm latest / tag `v0.2.2` / Release，2026-11-05）：DSH 0.2.2 的独立 fork 适配 + 投影读取迁移 + 移除「刷新页面」按钮。依据 [docs/COMPAT-2026-11-05-dsh-0.2.2-rc.1.md](docs/COMPAT-2026-11-05-dsh-0.2.2-rc.1.md) 与 [docs/PLAN-2026-11-05-dsh-0.2.2-compat.md](docs/PLAN-2026-11-05-dsh-0.2.2-compat.md)。

## 0.2.8 — implemented (accepted on DSH 0.4.0-rc.1, awaiting publish)

- **DSH 0.4 兼容**：0.4 从 `Workspace` 实体移除 `path` / `status()`，路径改由 `environments.mainDirectory(defaultEnvironmentId)`、可用性改由 `environments.unavailable(resources)` 给出；新增 `lib/workspace-compat.js` 按宿主形状每次调用特性检测，0.3 回退 `workspace.path` / `workspace.status()`；`catalog` / `state` / `service` / `workspace-sync` 全部走兼容层。
- **跨工作区移动修复（`WORKSPACE_SESSION_OWNED`）**：0.4 的 `attachSession` 拒绝仍被旧工作区记账的会话，改为**先 `source.detachSession(id)` 再 `target.attachSession(id)`**；0.3 保持先 attach 后 detach；同一工作区移动只刷新 headers 缓存；0.4 attach 被拒时 re-attach 回源工作区，回滚路径两代都能还原。
- **详情页**：归档/恢复成功后回到列表（失败留详情页显示错误）；已归档会话按钮「恢复并打开」→「恢复」，点击仅恢复并回列表，不关设置面板、不自动打开会话；移除 `restoreAndOpen` 文案键。
- **验收**：子龙在 DSH `0.4.0-rc.1` 桌面版验收通过（工作区列表/路径正常、跨工作区移动成功、详情页归档→回列表、已归档按钮「恢复」→回列表不再关设置面板）；归档/恢复时 App 窗口关闭一次，调查结论为宿主干净 `exit(0)`，非崩溃、与本插件无关。`npm test` 186/186 全绿，`node --check` 全过；未打 tag / 未 push / 未 publish，见 [docs/RELEASE-CHECKLIST-0.2.8.md](docs/RELEASE-CHECKLIST-0.2.8.md)。

## 0.2.7 — delivered (published)

- 旧投影缓存（DSH 升级前写下、缺 `sessionListMetadata`）的行此前只能 `blankKnown: false`：默认列表显示为「未命名」，不计入 `overview` 空会话数，也不进 `/blanks` → 两个空会话按钮漏掉。
- 修复：`catalogFor()` 对 `blankKnown === false` 的行流式扫当前日志（明文/Zstd 多帧），按宿主同口径找首个 `"type":"turn/start"`：命中非空、EOF 空；回填后再过滤/计数。空结论 30 秒重查（可能刚发首条消息），非空结论进程内永久复用；缓存失效时清空；读不到/解不开保持未知可见。
- 实测 DSH 0.3.0-rc.4：`归档空会话（25）` + `清理空会话（17）` = 已隐藏 42 个空会话；全部 305 / 活跃 261 / 已归档 44 与总览 347 / 已归档 61 / 42 自洽；166 测试全绿。发布记录见 [docs/RELEASE-CHECKLIST-0.2.7.md](docs/RELEASE-CHECKLIST-0.2.7.md)。

## 0.2.6 — delivered (published 2026-12-13)

- 元数据：`engines.dsh` 与 `dsh.compatibility.dsh` 同步为 `>=0.2.0-rc.1 <1.0.0-0`（下界不变，上界由 `<0.4.0-0` 放宽）；`dshReleases` 保留 `0.3.0-rc.1: compatible`；版本 0.2.5 → 0.2.6。
- 语义：DSH 0.x 全程（含 0.4、0.5 … 0.9 及其预发布）都可安装运行，消除「每发一个 minor 就被判不兼容、市场索引再滞后约 24 小时」的窗口；`<1.0.0-0` 排除 1.0.0 的全部预发布与正式版（宿主按 `includePrerelease: true` 判定）。
- 仅元数据/文档改动；运行代码与 0.2.5 相同，无需迁移。代码自查未硬依赖 0.3.0 删除/改名的 API（`cachedSnapshot` / `cachedPredecessorTitle` 仅作特性检测后的可选回退）。164 测试全绿；未打 tag / 未 push / 未 publish，见 [docs/RELEASE-CHECKLIST-0.2.6.md](docs/RELEASE-CHECKLIST-0.2.6.md)。

## 0.2.5 — implemented (unpublished, superseded by 0.2.6)

- 元数据：`package.json` 补 `engines.dsh = >=0.2.0-rc.1 <0.4.0-0`（保留 `engines.node >=20.3`）；`dsh.compatibility.dsh` 同步；`dshReleases` 补 `0.3.0-rc.1: compatible`；版本 0.2.5。
- 语义：宿主自 0.2.1-alpha.3 起只看插件自己的 `engines.dsh`（`peerDependencies` 忽略）；`<0.4.0-0` 一次排除 0.4.0 的全部预发布与正式版。
- 实测 DSH 0.3.0-rc.1（桌面）：设置页、标题生成、归档/恢复、跨工作区移动、归档删除正常；164 测试全绿；未打 tag / 未 push / 未 publish，见 [docs/RELEASE-CHECKLIST-0.2.5.md](docs/RELEASE-CHECKLIST-0.2.5.md)。

## 0.2.4 — delivered (published)

- 消息口径：`collectTurns()` 与 `preview()` 只把 `source.kind` 为 `user` / `agent-message`（或无 `source` 的老日志）当用户轮；标题侧过滤后为空则退回旧口径，预览侧显示空态并标注「已隐藏 N 条系统注入」（`/preview` 新增 `skipped`）。
- 归档 × 工作树安全网：`lib/worktrees.js` 三层检测（live 投影 → 持久投影 → 受 `worktreeScanMaxBytes` 限制的日志扫描），只统计 `owned: true`；无法判定诚实返回 `unknown`。
- `POST /worktrees` 只读路由；归档前仅命中时弹确认；`POST /unarchive` 响应加 `worktrees` 并给恢复 toast；已归档详情页常驻提示。
- 兼容矩阵补 `0.2.2-rc.2` / `0.2.2-rc.3`；164 测试全绿；已发 npm / GitHub Release（2026-11-15），见 [docs/RELEASE-CHECKLIST-0.2.4.md](docs/RELEASE-CHECKLIST-0.2.4.md)。

## 0.2.3 — delivered (published)

- 工作区归属自检：行新增 `membership: ledger | cwd | none`，`/overview` 增加 `totals.misplaced` 计数。
- `GET /misplaced` 候选列表（≤`maxBatch`，标注 `truncated`）+ `POST /repair` 一键归位；归位走公开 `workspace.attachSession`，只写账本、不改会话字节，live/archived 均可。
- 会话管理页横幅「一键归位」、行「未归位」徽标、详情页归位按钮；宿主 `session.list` 仍未返回该会话时明确提示需重启，不假装成功。
- 144 个测试全绿；实机验收通过（2026-11-06）；已发 npm / GitHub Release，见 [docs/RELEASE-CHECKLIST-0.2.3.md](docs/RELEASE-CHECKLIST-0.2.3.md)。

## 0.1.0 — delivered

- 统一会话总览（活跃 + 已归档，工作区分组，搜索/筛选/排序，日志大小）。
- 整段会话标题生成（活跃 + 已归档冷会话，确认后写入）。
- 归档 / 恢复（含运行中会话的停止确认）。
- 跨工作区移动（冷会话；header 重写 + 目录迁移 + workspace 对账 + 回滚）。
- 彻底删除已归档会话（范围预览 + 子代理级联 + 事务 + 账本清理）。
- 最近消息预览、失效归档标记清理、中英双语。

## 0.1.1 — delivered

- 工作区优先：会话数 >100 默认折叠，点击展开；每个工作区 50 条分页 + 加载更多。
- 搜索命中自动展开，搜索期间禁止折叠；展开全部 / 收起全部。
- 过滤工具栏 + 批量条合并为 sticky 头部。
- 选择集裁剪到当前筛选与展开可见集；批量操作不触碰隐藏会话。
- 批量移动提示区分 live 与一般不可移动项。

## 0.1.2 — delivered

- 空会话默认隐藏 + 「显示空会话」开关；tab 计数与可见列表一致。
- 「清理空会话（N）」批量清理已归档空会话，复用删除范围预览/确认。
- 删除范围确认改为模态框，内容独立滚动、底部确认区固定，支持遮罩/Esc 取消。

## 0.1.3 — delivered (published)

- 三态会话模型：根 / 分支（fork）/ 子代理；分支不再因 `parentSession` 被误判成子会话隐藏。
- 分支会话默认显示，缩进挂在父行下，父行「N 分支」、分支行「↳ 来自：父标题」；搜索父标题命中分支。
- 子代理仍默认隐藏，总览行提示「已隐藏 N 个子代理会话」；开关改名「显示子代理会话」。
- 删除只级联子代理：历史分支保留（预览提示会失去来源标识），不再静默删除；父会话有历史分支时也能移动。
- 分支的来源父会话被删除后显示「来源父会话已不存在」；移动有分支的会话时提示分支留在原工作区。

## 0.1.4 — delivered (published)

- 详情页标题/操作行吸顶（返回列表、标题、徽标、打开/归档始终可见）。
- 操作结果改为浮动 toast：成功提示 5 秒自动消失，失败/带操作提示保留。
- 头部三个按钮移到会话管理标题右侧；副标题与统计信息独占下方整行。
- 空会话：「归档空会话（N）」一键分批归档；「清理空会话（N）」只要有已归档空会话就显示；删除范围预览与删除按 `maxBatch` 分批，超过 50 条也能一次确认完成。

## 0.2.2 — delivered (published)

适配 DSH 0.2.2-rc.1 的「普通 fork 是独立会话」变化：fork 不再写 `parentSession`。

- 分类器改为「父 id 或 `isSeeded`」双判据：新 fork 仍识别为分支（徽标 + 「来源未记录」，不缩进，可单独移动），历史 fork 行为不变；子代理仍按 `origin`/`delegationDepth` 优先判定。
- Wire 行新增 `forkLineage: 'recorded' | 'none' | null`（纯加法）；`can.move` 对无来源 fork 放开。
- live 投影读取从 `@deprecated` 的 `sessionProjections.cachedSnapshot()` 迁到 `snapshot()`，旧宿主回退原实现。
- 移除会话管理头部的「刷新页面」按钮（整页刷新交给浏览器；一键入口挪到自用 `dsh-zl-tools` 的 zTools 页）。
- 兼容矩阵增加 `0.2.2-rc.1` / `0.2.1-rc.5`；136 测试全绿。
- 计划与发布记录见 [docs/PLAN-2026-11-05-dsh-0.2.2-compat.md](docs/PLAN-2026-11-05-dsh-0.2.2-compat.md)、[docs/RELEASE-CHECKLIST-0.2.2.md](docs/RELEASE-CHECKLIST-0.2.2.md)。

## 0.2.1 — delivered (published)

- 整枝移动：根会话的子代理后代随根迁移，先整体校验、逐个迁移、失败逆序回滚；普通分支（fork）仍不跟随。
- 批量失败 toast 显示每条原因；头部「刷新页面」按钮；带操作按钮的成功提示也会自动消失。

## 0.2.0 — delivered (published)

首要目标：真正支撑 1000–10000 条会话，不再首屏拉全量 `state`。计划与实施记录见 [docs/PLAN-2026-10-29.md](docs/PLAN-2026-10-29.md)。

- **零 IO catalog**：`lib/catalog.js` 从 `workspaceRegistry.headers` + `sessionProjectionCache` 组装行；两个内部 seam 特性检测，缺失回退 `buildState` 慢路径。
- `GET /overview`：工作区计数/归档数/空会话/totals/capabilities/orphans，无会话行；10k 合成约 9.5 ms / 1.3 KB。
- `GET /sessions`：按 `workspaceId/tab/query/sort/offset/limit` 分页（≤50 行），branch-aware 排序 + `id` tie-break + `parentStub`；10k 单页约 8.8 ms / 25 KB，不触发全量扫描。
- `GET /search` / `/session` / `/blanks` / `/sizes`：跨工作区标题搜索、详情单行、空会话 id、按工作区/全局大小（一次 `persistence.list()` + 60 s TTL，只聚合可见行）。
- Client 两段式加载：overview → 展开取页 → 加载更多；搜索防抖走宿主；选择只作用于已加载行；详情独立取数；老 Host 回退 `/state` 并保留每组 50 条本地分页。
- 兼容：`GET /state` 保留；0.1.x 客户端不受影响。
- 验收：129 测试全绿（Host 72 + 客户端 vm 57）；10k 基准不调用 `persistence.list` / `sessionController.list` / 批量 `readTitleSnapshots`。实机验收与发版待执行，见 [docs/RELEASE-CHECKLIST-0.2.0.md](docs/RELEASE-CHECKLIST-0.2.0.md)。

## Later candidates

- 侧栏会话「...」菜单快捷入口（生成标题 / 会话管理详情），复用同一套 Host 操作。
- 内容全文搜索（本部署宿主 FTS 默认关闭且索引不含标题；接入前先确认 composition 与结果模型）。
- `(sortValue,id)` keyset 游标，替换 0.2.0 的裸 offset 分页，进一步抗数据变化。
- 导出所选会话为 Markdown / JSON（删除前的安全网；批量）。
- 置顶 / 取消置顶（`workspaceRegistry.pinSession` / `unpinSession`）。
- ~~整枝移动（父会话 + 子代理后代一起迁移）~~ 已实现（2026-11-02，见 [docs/PLAN-2026-11-02-family-move.md](docs/PLAN-2026-11-02-family-move.md)）；普通分支（fork）仍按独立会话处理，不跟随。
- 会话体检 / 修复：重复目录、幽灵归档、workspace 账本与 header cwd 不一致、损坏日志报告。
- 可选回收站（与「彻底删除」并存，默认关闭）。
- 移动的增量实现（rename 而不是整目录复制），大日志更快。

## Non-goals

- 自动标题 provider / 自动归档规则。
- 修改其他插件的标题、归档或工作区行为。
- 远程 / SSH 会话根目录的跨主机迁移。
- 非 JSONL 后端的移动 / 删除。
