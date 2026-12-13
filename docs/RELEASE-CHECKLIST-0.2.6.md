# dsh-session-mng 0.2.6 发布检查清单

> 记录时间：2026-12-13。0.2.6 = **把 `engines.dsh` 的兼容范围统一放宽到「小于 1.0」**（子龙 2026-12-13 要求），消除 DSH 每发一个 minor（0.4、0.5 …）就被判不兼容、市场索引又要滞后约 24 小时才更新的窗口。
> 本次只做到「工作树分支提交」，tag / push / npm publish / 站点同步均未执行，等子龙验收。
> 0.2.5（`<0.4.0-0`）未发布，由 0.2.6 直接接管；0.2.6 只有元数据与文档改动，运行代码与 0.2.5 / 0.2.4 相同。

## A. 实现

### 元数据（`package.json`）

- [x] `version` 0.2.5 → **0.2.6**。
- [x] `engines.dsh` = `>=0.2.0-rc.1 <1.0.0-0`（下界保持现状，上界由 `<0.4.0-0` 放宽；保留 `engines.node >=20.3`）。
- [x] `dsh.compatibility.dsh` 同步为 `>=0.2.0-rc.1 <1.0.0-0`。
- [x] `dsh.compatibility.dshReleases` 保留 `0.3.0-rc.1: compatible`（已在 0.2.5 标过，按任务要求保留）；其它历史条目不动。

### 含义（写进 README / CHANGELOG / ROADMAP）

- [x] 范围是 `>=0.2.0-rc.1 <1.0.0-0`：**DSH 0.x 全程**（0.2 / 0.3 / 0.4 … 0.9，含预发布）都允许安装与运行，不再因 minor 升级被判不兼容，也不必等市场索引约 24 小时刷新。
- [x] `<1.0.0-0` 的上界：宿主门禁用 `semver.satisfies(version, range, { includePrerelease: true })`，所以它能接住 `0.9.x` 的预发布（如 `0.9.0-rc.1`），同时排除 `1.0.0` 的**所有**预发布（`1.0.0-0`、`1.0.0-alpha.0` …）与正式版；`1.0.0` 起才重新收紧。
- [x] 注意：在 `includePrerelease` 语义下写 `<1.0.0` 反而会放行 `1.0.0-alpha.0` 这类预发布，所以上界必须写成 `<1.0.0-0`。

### 兼容性核查（无代码改动）

- [x] 按 0.3.0 删除/改名清单逐项自查：
  - `ctx.rewind` / rewind Remote：未使用；
  - `sessionActivities`：未使用；
  - `evaluateState`：未使用；
  - `ctx.sessionProjections` 的 `checkpoint` / `restore` / `hydrate`：未使用；`snapshot()` 是主读取路径；
  - `sessionProjections.cachedSnapshot`、`sessionProjectionCache.cachedSnapshot`、`sessionProjectionCache.cachedPredecessorTitle`：**代码里出现，但都只作 `typeof === 'function'` 特性检测后的可选回退**（`lib/catalog.js` 的 `liveBlock` / `coldBlock` / `predecessorTitle`，`lib/worktrees.js` 的 `coldCreations`），接口不存在时自动降级，不是硬依赖，因此**无需迁移**。
- [x] 0.2.5 的 CHANGELOG 自查措辞（「不涉及 … `cachedSnapshot` …」）对「硬依赖」成立、对「代码出现」不精确；本次按实际代码精确记录，不改历史归档。
- [x] 0.2.6 与 0.2.6 之前的运行代码完全相同（只改元数据/文档），因此此前在 DSH `0.3.0-rc.1` 桌面版上的实机结论（设置页、标题生成、归档/恢复、跨工作区移动、归档删除正常）继续沿用。

### 文档

- [x] README：兼容表「兼容声明（`engines.dsh`）」行改为新范围并写清 0.x 全程语义；「版本敏感点」补 `includePrerelease` 与 `<1.0.0-0` 的边界；「当前状态」新增 0.2.6；文档索引新增本清单。
- [x] CHANGELOG：新增 `0.2.6`（Changed / Compatibility）。
- [x] ROADMAP：顶部当前状态 + 新增 `0.2.6` 小节（0.2.5 标注为未发布、已被 0.2.6 接管）。
- [x] 本清单。

## B. 验证

- [x] `npm test`（`node --test`）：**164 / 164 全绿**（pass 164 / fail 0 / cancelled 0 / skipped 0 / todo 0，duration ≈ 1.6 s）。
- [x] `node --check index.js`、`node --check client.js`、`node --check lib/*.js`：全部通过。
- [x] semver 复核（`semver@7.8.5`，按宿主语义 `includePrerelease: true`，范围 `>=0.2.0-rc.1 <1.0.0-0`）：

  | 版本 | 结果 | 说明 |
  |---|---|---|
  | `0.2.0-rc.0` | 拒绝 | 低于下限 |
  | `0.2.0-rc.1` | 通过 | 下限本身 |
  | `0.2.1-rc.5` | 通过 | 历史实测版本 |
  | `0.3.0-rc.1` | 通过 | 当前实测桌面版 |
  | `0.4.0-rc.1` / `0.5.0-rc.1` | 通过 | 本次放宽后新覆盖的 minor 预发布 |
  | `0.9.0-rc.1` / `0.9.9` / `0.9.9-rc.1` | 通过 | 0.x 尾部与预发布 |
  | `1.0.0-0` / `1.0.0-alpha.0` / `1.0.0-rc.1` / `1.0.0` | **全部拒绝** | `<1.0.0-0` 上界 |

  - 同一批版本若**不带** `includePrerelease`，`0.2.1-rc.5`、`0.3.0-rc.1`、`0.4.0-rc.1`、`0.9.0-rc.1` 都会被拒（node-semver 的「预发布只在同 `major.minor.patch` 比较器下放行」规则）；宿主门禁明确传了 `includePrerelease: true`，上面的表格才是宿主实际判定。
- [x] `npm --cache .npm-cache pack --dry-run`：包内包含本清单（`package.json` 的 `files` 已含 `docs`），版本号显示 `0.2.6`。
- [ ] 发布前把 0.2.6 装到 `desktop` profile 并**重启应用**，确认插件条目正常加载、不再出现 `engines.dsh` 不兼容提示（本次未改代码，风险低，但不能用测试代替重启验收）。

## C. 发布（待执行）

- [x] 工作树分支提交：`chore(release): 0.2.6 — engines.dsh 上界放宽到 <1.0.0-0（消除 DSH minor 升级的兼容性窗口）`（**未**打 tag、**未** push、**未** npm publish）。
- [ ] 子龙本机验收通过后：push main、打 annotated tag `v0.2.6`、建 GitHub Release。
- [ ] `npm publish`，回读 `npm view dsh-session-mng version` = `0.2.6`（注意 registry 传播可能延迟）。
- [ ] 站点 `dsh.zlmix.com/session-mng/` 同步 0.2.6：`data-version`、Releases 列表、兼容范围文案改为 `>=0.2.0-rc.1 <1.0.0-0`。
- [ ] 回填：README「当前状态」与 ROADMAP 标记已发布、本清单 C 段补 commit / tag / npm / 站点结果。
- [ ] 市场卡片 YAML 无需改（以插件 `engines.dsh` 为准），npm 发布后随 registry 自动更新。

## D. 已知口径

- `<1.0.0-0` 的上界语义：`1.0.0-0` 是 1.0.0 的最小预发布，所以 `<1.0.0-0` 能一次排除 1.0.0 的**所有**预发布（`1.0.0-alpha.0`、`1.0.0-rc.1` …）与正式版；若写 `<1.0.0`，在 `includePrerelease` 模式下 1.0.0 的预发布反而会落进范围。
- 放宽到 1.0 之前是「每发一个 minor 都要重新发版 + 等市场索引约 24 小时」；现在 DSH 0.x 内的 minor 升级不再触发兼容门禁，只有宿主 1.0.0 发布后才需要重新实测并上调上界。
- `engines.dsh` 只影响安装/加载门禁；本插件运行时行为、API 与 wire 形状在 0.2.6 没有任何变化。
- `dsh.compatibility.dsh` / `dshReleases` **不被宿主运行时读取**，是给自有市场/文档的镜像，必须与 `engines.dsh` 同步维护。
- 0.2.5 的提交（`chore(release): 0.2.5 …`）保留在历史里但不发布；发布版本从 0.2.6 开始，tag 直接打 `v0.2.6`。
