# dsh-session-mng

> 官网 / Website: <https://dsh.zlmix.com/session-mng/>

[![npm package](https://img.shields.io/npm/v/dsh-session-mng.svg?label=npm)](https://www.npmjs.com/package/dsh-session-mng)
[![DSH Web Plugin](https://img.shields.io/badge/DSH%20Web-Plugin-0f766e.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**One Settings page for every DeepSeek Harness session — generate a title from the whole conversation, archive or restore, move a cold session to another workspace, and permanently delete archived sessions.**

一个设置页管理全部 DSH 会话：按整段对话生成标题、归档/恢复、跨工作区移动、彻底删除已归档会话。Host + Web Client 双半插件，无运行时依赖，不注册模型可见工具，不注册标题 provider。

> **Quick start (EN)** — Desktop app: install from the in-app **Plugins** page (the `desktop` profile is app-managed, so `dsh plugin --profile desktop …` refuses). CLI-managed profiles: `dsh plugin --profile <profile> add dsh-session-mng`. Open **Settings → Session Manager**. Nothing is written until you press a confirm button in a dialog.

![Overview](assets/screenshot-1-overview.png)

## 功能

- **统一会话总览**：按工作区分组列出当前 profile 的全部会话（活跃 + 已归档）。显示标题、路径、会话 id、大小、最后活动时间、运行/已打开/已归档/已置顶/分支/子代理标记；支持搜索、工作区筛选、排序、刷新、批量选择。
- **分支会话默认显示**：从某条会话分出来的会话（fork）和主会话一样可见、可管理——有来源记录时缩进挂在父会话下方，父行显示「N 分支」，分支行标注「↳ 来自：父标题」，搜索父标题也能找到它。**DSH 0.2.2 起普通 fork 不再记录来源**，这类分支显示「分支」徽标 + 「来源未记录」，不缩进，但可以像独立会话一样单独移动。由委派产生的**子代理会话**仍默认隐藏（勾选「显示子代理会话」查看），总览行会提示「已隐藏 N 个子代理会话」。
- **按工作区分页（Host 侧）**：首屏只取工作区概览（会话数/归档数/空会话数/大小占位），展开工作区才按 50 条一页向宿主取行，「加载更多」继续追加；会话数 >100 时默认折叠工作区；搜索自动展开命中工作区。过滤工具栏和批量条整体吸顶。
- **万级会话可用**：Host 新增零会话日志 IO 的 catalog（复用宿主的 header 索引与投影缓存），10000 条会话首屏 overview 约 10 ms / 约 1.3 KB，单页 50 行约 9 ms；`GET /state` 保留给 0.1.x 客户端与回退路径。
- **选择跟随可见集**：切换筛选/折叠/搜索/刷新后，隐藏会话自动取消选择；`全选当前列表` 只作用于当前筛选与已展开的工作区。
- **空会话默认隐藏**：`blank` 会话默认不显示；勾选「显示空会话」才出现。提供「归档空会话（N）」把未归档空会话批量归档，「清理空会话（N）」快速清理已归档空会话。**升级后的旧投影缓存可能没有 `sessionListMetadata`**（无法判定空会话）：此时 Host 会流式读该会话日志（遇到首个 `turn/start` 即停），按与宿主相同的规则补齐 `blank`，让这些旧空壳归回空会话类别，而不是显示成普通「未命名」会话。
- **删除范围模态确认**：范围内容在弹窗内独立滚动，底部勾选与确认/取消按钮固定可见；支持遮罩点击/Esc 取消。
- **生成标题**：选中任意会话（**包括已归档的冷会话**），让模型总结整段对话，给出可编辑的标题提案；**确认后才写入**。活跃会话走官方 `sessionTitle.rename`，冷会话按官方 `session/title` 事件形状追加，不需要恢复会话。
- **归档 / 恢复**：调用官方 `workspaceRegistry.archiveSession` / `unarchiveSession`。运行中的会话先提示，用户二次确认后才停止并归档；恢复后回到原工作区原位置。**归档会带上工作树安全网**：DSH 0.2.2-rc.2 起，归档会删除该会话创建且干净的 git 检出目录（分支保留），所以命中工作树时归档前会弹一次确认（列出路径、提示未提交与被忽略文件会丢失），恢复后的 toast 与已归档会话的详情页也会提示「检出目录已被删除、需要时用『恢复工作树』」。没有工作树的会话保持一键归档。
- **跨工作区移动（整枝）**：把冷会话真正迁移到目标工作区——改写会话日志 header 的 `cwd`、把日志目录迁到目标项目目录、同步 workspace 账本。**根会话的子代理会话会一起搬走**（它们的 `parentSession` 血缘保持不变），普通分支（fork）是独立会话，留在原工作区。整枝先整体校验（任一会话已打开/运行中就整体拒绝）、逐个迁移、失败按逆序整体回滚。SessionId、归档状态、pin 状态不变，事件字节不变。
- **DSH 0.4 兼容**：0.4 把工作区路径与目录状态搬到 environments（`environments.mainDirectory(defaultEnvironmentId)` / `environments.unavailable(resources)`），跨工作区移动时 `attachSession` 还会拒绝仍被旧工作区记账的会话（`WORKSPACE_SESSION_OWNED`）。插件按宿主形状自动适配：0.4 上**先 detach 旧工作区再 attach 目标**，0.3 保持原来的 attach-then-detach；路径与状态解析同样两代通用。
- **彻底删除已归档会话**：删除前先预览范围（根会话、子代理会话、目录、字节数）；确认后把日志目录移出 store、清理归档集合与 workspace 账本，再删除。**不可恢复。** 子代理会话随父级联删除；**普通分支会话不会**（它们仍是独立会话，来源父会话删除后保留下来），如需一并删除请把分支也勾选进来。
- **预览最近消息**：不恢复会话即可看最近 10 条用户/助手消息。**只显示真实对话**：宿主注入的运行时提醒、时间上下文、技能目录、记忆快照等（`source.kind` 不是 `user` / `agent-message`）会被隐藏，并在面板底部标注「已隐藏 N 条系统注入」。
- **失效归档标记清理**：归档集合里有、但磁盘上已无日志的 id，会以横幅提示并允许清理。
- **工作区归属自检 + 一键归位**：左侧栏只渲染工作区账本里的会话，所以「右边能看到、左边栏看不到」这种不同步，根因通常是会话的 `cwd` 属于某工作区但账本 `sessionIds` 里漏了它。会话管理页会检测这类会话：横幅提示 + 「一键归位」按钮（行上带「未归位」徽标，详情页也有同样按钮）。归位只写账本、不改会话日志，live/archived 都安全；若宿主自己的会话列表仍不返回它，会明确提示需要重启后再试。
- **中英双语**、浅色/深色主题跟随宿主。

![Expanded workspace](assets/screenshot-4-expanded.png)

![Title proposal](assets/screenshot-2-title.png)

![Deletion scope](assets/screenshot-3-delete.png)

## 安装

### 桌面版（DeepSeek Harness.app）

`desktop` profile 由应用独占，命令行不接管它。请在应用内 **设置 → 插件（Plugins）** 中搜索 `dsh-session-mng` 安装；安装后在 **设置 → 会话管理** 打开。

本地开发 / 未发 npm 时，在应用内插件管理器使用「从本地目录安装」，或在支持 `plugin_manager` 的会话里把本仓库目录作为 bundle 安装。

### 命令行管理的 profile（web / main / 自建）

```sh
# 从 npm 安装（发版后）
dsh plugin --profile <profile> add dsh-session-mng

# 从 GitHub 源码安装
dsh plugin --profile <profile> add github:ZilongYang/dsh-session-mng#main

# 本地开发：把本仓库直接链接进去
dsh plugin --profile <profile> add link:/绝对路径/dsh-session-mng
```

Host 半是进程内模块：装完如果看不到页面，重启一次 dsh/应用再刷新页面；Client 半刷新页面即可。

> 市场状态：awesome-dsh-plugin 收录 PR [#9672](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/9672) 已于 2026-10-27 合并（`check` 与 `Submission gate` 均通过）。dshmarket 读取同一份目录，卡片版本随 npm 自动更新，当前显示 `0.1.3`。

## 使用

1. 打开 **设置 → 会话管理**。
2. 顶部 tab 切换 全部 / 活跃 / 已归档；用工作区下拉、搜索框、排序缩小范围。
3. 点任意会话进入详情：生成标题、打开、归档/恢复（成功后回到列表）、移动到其他工作区、彻底删除（仅已归档）。已归档会话的恢复按钮就是「恢复」——只恢复并回到列表，不会自动打开会话或关闭设置面板。
4. 在列表里勾选多个会话可批量归档、恢复、移动、删除；批量删除也会先显示范围确认。
5. 所有写操作都要在界面里明确点击确认；标题提案本身不写任何数据。

## 它是怎么工作的

```
Settings page (client.js)
      │  GET  /session-mng/api/overview                 ← 首屏：只有计数，没有会话行
      │  GET  /session-mng/api/sessions?...             ← 每个展开的工作区一页（≤50 行）
      │  GET  /session-mng/api/{search,session,blanks,misplaced,sizes}
      │  GET  /session-mng/api/state                    ← 0.1.x 兼容 / 老 Host 回退
      │  POST /session-mng/api/{preview,title/propose,title/apply,archive,unarchive,delete/preview,delete,move,repair}
      ▼
Host route (lib/api.js) ──► service (lib/service.js)
      ├─ catalog      : workspaceRegistry.headers + sessionProjectionCache（零会话日志 IO；seam 缺失回退 buildState 慢路径）
      ├─ state        : buildState 慢路径 / sessionController + sessionQuery + workspaceRegistry + sessionPersistence
      ├─ title        : sessionQuery.readSurface → ctx.llm.stream → 确认后写 session/title 事件
      ├─ archive      : workspaceRegistry.archiveSession / unarchiveSession
      ├─ repair       : 工作区账本自检 + attachSession（纯账本写，不改会话字节；cwd 校验）
      ├─ move         : 日志 header cwd 重写 + 目录迁移 + workspace 缓存对账（失败全回滚）
      └─ delete       : 删除范围预览 → 目录移入临时区 → 清理账本 → 删除（失败回滚）
```

- **首屏是概览、行是分页**：`overview` 只聚合内存索引；`sessions` 每页最多 50 行，排序/分支嵌套在 Host 完成后再切片，`id` tie-break 保证翻页稳定。
- **catalog 不落盘、不缓存会话**：行从宿主已有的 header 索引与投影缓存读取；归档/移动/删除/改标题后只失效大小快照与慢路径缓存，下一次请求自然重建。
- **标题是日志事件**：`session/title` 的 `source` 为 `user`，与官方重命名一致；已归档会话不需要恢复 Agent。
- **工作区归属是派生的**：由会话 header 的 `cwd` 决定。移动必须改写 header，只改账本无效。
- **不碰事件正文**：移动只重写日志第一个 frame（header），其余字节原样保留；移动后重新完整 replay 校验一次。
- **事务式删除/移动**：目录先移出 sessions root 到同文件系统的临时目录，失败可回滚；成功后才删除临时副本。
- **零模型工具**：不注册 agent tool、不注入系统提示词、不注册 title provider，正常对话的 token 开销为 0。

## 兼容性

| 项 | 说明 |
|---|---|
| 实测宿主 | DSH `0.4.0-rc.1`（桌面 App，2026-12-27 子龙验收通过：工作区列表与路径正常、跨工作区移动成功、详情页归档成功回列表、已归档会话按钮「恢复」点击后回到列表且不关闭设置面板）；`0.3.0-rc.4`（桌面 App，2026-12-23 验收：旧缓存空会话归回空会话、「归档空会话（25）」+「清理空会话（17）」= 已隐藏 42 个空会话，tab 计数自洽）；`0.3.0-rc.1`（桌面 App，2026-12-13 复核：设置页、标题生成、归档/恢复、跨工作区移动、归档删除均正常）；此前 `0.2.2-rc.3`（桌面 App 与全局 CLI）、`0.2.2-rc.2`、`0.2.2-rc.1`、`0.2.1-rc.5`、`0.2.1-rc.3`、`0.2.1-rc.2` 也已验证 |
| 兼容声明（`engines.dsh`） | `>=0.2.0-rc.1 <1.0.0-0`（0.2.6 起；0.2.5 为 `<0.4.0-0`）。DSH 自 `0.2.1-alpha.3` 起，插件兼容性**只按插件自己的 `engines.dsh`** 判定，`peerDependencies` 不参与；没写 `engines.dsh` 的包不做兼容性限制。范围覆盖 `0.2.0-rc.1` 起的**整个 0.x**（含 0.4、0.5 … 0.9 及其预发布），所以 DSH 每发一个 minor 不再被判不兼容，也不再需要等市场索引刷新；`<1.0.0-0` 只把 1.0.0 的所有预发布（`1.0.0-0`、`1.0.0-alpha.0` …）与正式版挡在外面，1.0.0 起再重新收紧。`dsh.compatibility.dsh` 与 `dshReleases` 是给自有市场/文档的镜像，宿主运行时不读取 |
| Node | `>=20.3` 可运行总览/标题/归档/删除；**移动** 需要 `node:zlib` 的 Zstandard 支持（Node `>=22.15`，当前 Desktop 运行时为 Node 24.21） |
| 会话后端 | 移动/删除只支持本地 JSONL 后端（`sessionPersistence.locate`）；其他后端仍可用总览/标题/归档/恢复 |
| 官方依赖 | 无 runtime 依赖；只使用 `ctx` 服务 |
| 已知限制 | 跨工作区移动后，宿主侧栏不会自己按新工作区分组，需要在浏览器里刷新整个页面（⌘R）才能看到新分组（0.2.2 起插件不再提供「刷新页面」按钮；自用的 zTools 插件里有同名工具）；已打开（live）会话不能移动或彻底删除，重启 DSH 后重试；移动会连同子代理会话整枝迁移，普通分支不跟随；子代理会话默认隐藏（可勾选「显示子代理会话」查看）；**有来源记录**的分支默认显示但不能单独移动（需与父会话留在同一工作区），DSH 0.2.2 起新建的普通分支不记录来源，显示「来源未记录」并允许单独移动；删除父会话不级联普通分支，旧分支会失去来源标识（显示「来源父会话已不存在」，仅限有来源记录的分支） |
| 规模限制 | 首屏与分页行走 Host catalog，不拉全量行；单页上限 50。**大小**按需异步统计（`/sizes` 复用一次 `sessionPersistence.list()`，10000 条约数秒），首屏/分页不依赖它。依赖宿主的两个内存 seam（`workspaceRegistry.headers`、`sessionProjectionCache`），缺失时自动退回 0.1.x 的 `buildState` 慢路径 |

### 版本敏感点（请读）

移动需要让 workspace registry 的内存 header 缓存先认识新 `cwd`，再走公开的 `attachSession` / `detachSession`。这个 seam 在当前实测版本可用，但属于宿主内部细节：

- 写盘前做特性检测；接口形状变化时直接拒绝移动并返回 `unsupported-registry`，不会留下半移动状态。
- 移动/删除都有回滚；极端情况下返回 `manual-recovery`，并在错误 details 中给出源目录、目标目录和备份目录。
- 兼容性只声明到实测版本；升级 DSH 后请先跑一遍 `npm test` 与本文的实机验收清单。
- 宿主对 `engines.dsh` 的判定用 `semver.satisfies(version, range, { includePrerelease: true })`，所以 `<1.0.0-0` 的上界既能接住 0.9.x 的预发布（如 `0.9.0-rc.1`），又能排除 1.0.0 的所有预发布（`1.0.0-alpha.0` 等；注意在 `includePrerelease` 下写 `<1.0.0` 反而会放行它们）与正式版。宿主版本超出该范围时，插件管理器会直接提示不兼容。

## 配置（可选）

在 profile 的 patch 行里可以覆盖默认值；所有值都会 clamp：

```yaml
- id: session-mng
  name: 'dsh-session-mng'
  config:
    maxBatch: 50            # 归档/恢复/删除单次最多 id 数
    maxMoveBatch: 20        # 移动单次最多 id 数
    titleTimeoutMs: 30000
    titleMaxInputBytes: 32768
    titleMaxOutputTokens: 256
    titleMaxBytes: 120
    allowRemote: false      # 默认只接受 loopback / webRuntime.trustedHosts
    sessionsRoot: ''        # 仅在 sessionPersistence.locate 缺失时作为定位兜底
    pageLimitMax: 50        # /sessions 单页上限（1–200）
    sizesTtlMs: 60000       # /sizes 全量大小快照的进程内 TTL（1s–1h）
    sizeScanMax: 20000      # /sizes 最多统计的会话数，超出返回 sizes-pending 降级
    worktreeScanMaxBytes: 8388608  # 工作树检测回退到日志扫描时的单会话大小上限，超出返回 unknown
```

## 安全边界

- API 路由默认只接受 loopback 或宿主 `webRuntime.trustedHosts`；拒绝 `Sec-Fetch-Site: cross-site` 与不匹配的 `Origin`。
- 请求体上限 64 KiB；只接受 host 已知的 session id 与 workspace id，不接受路径或命令参数。
- 不执行 shell 命令；文件操作只作用于 `sessionPersistence.locate` / 受控扫描推导出的会话目录。
- 日志只记录 action、session id、workspace id 和结果码，不记录标题、消息或路径全文。

## 开发

```sh
npm test                      # node --test，Host 单测 + 客户端 vm 测试
node --check index.js client.js lib/*.js
npm --cache /tmp/dsh-npm-cache pack --dry-run
```

> **改了 `client.js` 之后请重启应用，不要只刷新页面。** 宿主在启动时把每个插件的客户端产物（bundle + `rev`，`rev` 由文件的 mtime/ctime/size 算出）读进内存并组好图；本插件用 `link:` 安装时源文件是活的，运行中被改写后内存里的产物与磁盘不一致，此时页面重载会让 boot 审计把该条目判成「未激活」（桌面版弹「应用无法启动」，日志 `/Users/<you>/Library/Logs/DeepSeek Harness/crash-*-web-boot.log`）。重启应用会重新读盘组图，立刻恢复。这也是应用内插件管理器那条「1 项变更需重启后生效」的同一个道理。

实机验收：安装到 `desktop` profile → 确认 `settings.section` 出现 `session-mng-section` → 用**一次性测试会话**验证标题/归档/恢复/移动/删除 → 清理测试数据。0.1.3 的验收与实机记录见 `docs/RELEASE-CHECKLIST-0.1.3.md`。

## 当前状态与下一步

- `0.2.8`（本版，待验收发布）：**DSH 0.4 兼容**（Workspace environments API 特性检测 + 0.3 回退）、**跨工作区移动修复**（0.4 先 detach 再 attach，修掉 `WORKSPACE_SESSION_OWNED`；0.3 顺序不变）、**详情页归档/恢复成功后回列表**、已归档会话按钮「恢复并打开」→「恢复」（只恢复并回列表，不关设置面板、不自动打开会话）。已在 DSH `0.4.0-rc.1` 桌面版验收通过（工作区列表/路径正常、跨工作区移动成功、详情页归档→回列表、已归档按钮「恢复」→回列表不再关设置面板）。186 测试全绿，见 [发布检查清单](docs/RELEASE-CHECKLIST-0.2.8.md)。
- `0.2.7` 已发布到 npm / GitHub / Release（2026-12-23）：**旧投影缓存缺 `sessionListMetadata` 时的空会话兜底**——流式读会话日志找首个 `turn/start` 判定空/非空，修掉「旧空壳显示成未命名、不计入空会话、两个清理按钮漏掉它们」；实测 `归档空会话（25）` + `清理空会话（17）` = 已隐藏 42 个空会话，166 测试全绿，见 [发布检查清单](docs/RELEASE-CHECKLIST-0.2.7.md)。
- `0.2.6` 已发布到 npm / GitHub / Release（2026-12-13）：**`engines.dsh` 上界放宽到 `<1.0.0-0`**（`>=0.2.0-rc.1 <1.0.0-0`，下界不变），`dsh.compatibility.dsh` 同步、`dshReleases` 保留 `0.3.0-rc.1: compatible`。含义是 **DSH 0.x 全程允许安装与运行**，不再因每个 minor（0.4、0.5 …）被判不兼容，也不必等市场索引约 24 小时刷新；1.0.0 起才重新收紧。仅元数据/文档改动，164 测试全绿，见 [发布检查清单](docs/RELEASE-CHECKLIST-0.2.6.md)。
- `0.2.5`（未发布，直接由 0.2.6 接管）：**补齐并维护 `engines.dsh` 兼容声明** `>=0.2.0-rc.1 <0.4.0-0`（此前只有 `engines.node`，宿主从不做兼容性门禁）；`dsh.compatibility.dsh` 同步、`dshReleases` 补 `0.3.0-rc.1: compatible`。已在 DSH `0.3.0-rc.1` 桌面版实测：设置页、标题生成、归档/恢复、跨工作区移动、归档删除均正常；164 个测试全绿。见 [发布检查清单](docs/RELEASE-CHECKLIST-0.2.5.md)。
- `0.2.4` 已发布到 npm / GitHub / Release（2026-11-15）：**消息口径修复**——「最近消息」与整段标题不再把系统注入（运行时提醒、时间上下文、技能目录、记忆快照、通知）当用户消息（实测 120 个日志里 1005 条 `user/message` 仅 32% 是真人输入）；**归档 × 工作树安全网**——命中工作树时归档前弹一次确认，恢复后与详情页提示检出目录已被删除，新增只读路由 `POST /worktrees`。164 个测试全绿，见 [兼容性核查](docs/COMPAT-2026-11-15-dsh-0.2.2-rc.3.md) 与 [实施计划](docs/PLAN-2026-11-15.md)。
- `0.2.3` 已发布到 npm / GitHub / Release（2026-11-06）：新增**工作区归属自检 + 一键归位**——左侧栏只渲染工作区账本里的会话，账本漏登记时会出现「右边有、左边没有」，现在会话管理页会检测并用一个按钮把会话挂回 `cwd` 对应的账本（纯账本写、不改日志，live/archived 都安全）；宿主列表仍缺时会明确提示需重启。实机验收：点按钮后左侧栏**即时**出现，账本 `sessionIds` 10 → 12。144 个测试全绿，见 [发布检查清单](docs/RELEASE-CHECKLIST-0.2.3.md)。
- `0.2.2` 已发布到 npm / GitHub / Release（2026-11-05）：**移除「刷新页面」按钮**（跨工作区移动后请手动刷新页面；该一键刷新已挪到自用的 zTools 插件的设置页）；**适配 DSH 0.2.2 的「独立 fork」变化**——普通 fork 不再写 `parentSession`，插件改用 `isSeeded` 兜底识别分支：新分支显示「分支」徽标 + 「来源未记录」、允许单独移动，历史分支行为不变；`sessionProjections` 读取从已废弃的 `cachedSnapshot()` 迁到 `snapshot()`；兼容矩阵增加 `0.2.2-rc.1` / `0.2.1-rc.5`。136 个测试全绿。见 [兼容性核查](docs/COMPAT-2026-11-05-dsh-0.2.2-rc.1.md) 与 [实施计划](docs/PLAN-2026-11-05-dsh-0.2.2-compat.md)。
- `0.2.1` 已发布到 npm / GitHub / Release（2026-11-02）：**整枝移动**（根会话的子代理会话随根会话一起迁移，先整体校验、逐个迁移、失败逆序回滚；普通分支仍不跟随）、批量失败 toast 显示每条原因、头部「刷新页面」按钮（整页重载）、带操作按钮的成功提示也会自动消失。131 个测试全绿。
- `0.2.0` 已发布到 npm / GitHub / Release（2026-10-29）：Host 侧新增零会话日志 IO 的会话 catalog 与 7 条只读路由（`/overview`、`/sessions`、`/search`、`/session`、`/blanks`、`/sizes`，`/state` 保留）；首屏只取概览，工作区展开才按 50 条一页取行；搜索改由宿主完成；选择只作用于已加载行；详情独立取数不再被刷新踢出；分支跨页不再误报父会话已删除。10000 条合成基准：overview ≈ 10 ms / 1.3 KB，单页 50 行 ≈ 9 ms。129 个测试全绿（Host 72 + 客户端 vm 57）。
- `0.1.4` 已发布到 npm / GitHub / Release：详情页标题行吸顶；操作结果改为浮动 toast（成功 5 秒自动消失）；头部按钮移到标题右侧；新增「归档空会话（N）」，「清理空会话（N）」只要有已归档空会话就显示，且超过 50 条自动分批预览/删除。
- `0.1.3` 已发布到 npm / GitHub / Release：三态会话模型（根/分支/子代理），分支默认显示并缩进在父会话下；删除父会话不再级联删掉普通分支；父会话有历史分支时也能移动；兼容声明增加 DSH `0.2.1-rc.3`。
- `0.1.2` 已发布：空会话默认隐藏、清理空会话、删除范围模态确认。
- 136 个测试全绿；0.2.1 包内容见 `docs/RELEASE-CHECKLIST-0.2.1.md`。
- 市场条目已收录：PR [#9672](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/9672) 已于 2026-10-27 合并（`check` 与仓库年龄 gate 均通过）；卡片版本随 npm 自动更新，当前 0.2.2。
- 下一项主任务见 [接手说明（0.2.0 之后）](docs/HANDOVER-2026-10-29.md)：先完成 0.2.0 的实机只读验收与发版，再安排全文内容搜索、导出、置顶等候选。

## 文档索引

- [接手说明（2026-10-27）](docs/HANDOVER-2026-10-27.md)
- [0.2.8 发布检查清单（DSH 0.4 兼容、跨工作区移动修复、详情页归档/恢复回列表）](docs/RELEASE-CHECKLIST-0.2.8.md)
- [0.2.7 发布检查清单（旧缓存空会话兜底）](docs/RELEASE-CHECKLIST-0.2.7.md)
- [0.2.6 发布检查清单（engines.dsh 上界放宽到 `<1.0.0-0`）](docs/RELEASE-CHECKLIST-0.2.6.md)
- [0.2.5 发布检查清单（engines.dsh 声明）](docs/RELEASE-CHECKLIST-0.2.5.md)
- [接手说明（0.2.0 之后）](docs/HANDOVER-2026-10-29.md)
- [DSH 0.2.2-rc.3 兼容性核查（0.2.4）](docs/COMPAT-2026-11-15-dsh-0.2.2-rc.3.md)
- [0.2.4 实施计划（消息口径 + 归档工作树安全网）](docs/PLAN-2026-11-15.md)
- [0.2.4 发布检查清单](docs/RELEASE-CHECKLIST-0.2.4.md)
- [DSH 0.2.2-rc.1 兼容性核查](docs/COMPAT-2026-11-05-dsh-0.2.2-rc.1.md)
- [0.2.2 实施计划（DSH 0.2.2 兼容：独立 fork）](docs/PLAN-2026-11-05-dsh-0.2.2-compat.md)
- [0.2.2 发布检查清单](docs/RELEASE-CHECKLIST-0.2.2.md)
- [0.2.3 发布检查清单](docs/RELEASE-CHECKLIST-0.2.3.md)
- [0.2.1 发布检查清单](docs/RELEASE-CHECKLIST-0.2.1.md)
- [整枝移动实施计划（父会话 + 子代理后代）](docs/PLAN-2026-11-02-family-move.md)
- [0.2.0 实施计划（overview + 分页 sessions）](docs/PLAN-2026-10-29.md)
- [0.2.0 发布检查清单](docs/RELEASE-CHECKLIST-0.2.0.md)
- [实施计划（批准时原样归档）](docs/PLAN-2026-10-26.md)
- [0.1.0 发布检查清单](docs/RELEASE-CHECKLIST-0.1.0.md)
- [0.1.1 实施计划](docs/PLAN-2026-10-27.md)
- [0.1.1 发布检查清单](docs/RELEASE-CHECKLIST-0.1.1.md)
- [0.1.2 发布检查清单](docs/RELEASE-CHECKLIST-0.1.2.md)
- [0.1.3 实施计划（分支会话默认可见）](docs/PLAN-2026-10-28-branch-visibility.md)
- [0.1.3 实施计划（历史分支删除/移动安全）](docs/PLAN-2026-10-28-legacy-fork-safety.md)
- [0.1.3 发布检查清单](docs/RELEASE-CHECKLIST-0.1.3.md)
- [0.1.4 发布检查清单](docs/RELEASE-CHECKLIST-0.1.4.md)
- [设计与实现说明](docs/01-design.md)
- [开源、发 npm 与市场收录记录](docs/02-open-source-and-marketplace.md)
- [路线图](ROADMAP.md)
- [变更记录](CHANGELOG.md)

## License

MIT © 2026 ZilongYang
