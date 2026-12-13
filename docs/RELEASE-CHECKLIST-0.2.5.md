# dsh-session-mng 0.2.5 发布检查清单

> 记录时间：2026-12-13。0.2.5 = **补齐并维护 `engines.dsh` 兼容声明**（子龙 2026-12-13 要求「把会话管理这个插件也维护到 engines.dsh」），并复核 DSH 0.3.0-rc.1 兼容。
> 本清单随实施回填；本次只做到「工作树分支提交」，tag / push / npm publish / 站点同步均未执行，等子龙验收。

## A. 实现

### 元数据（`package.json`）

- [x] `version` 0.2.4 → **0.2.5**。
- [x] `engines.dsh` = `>=0.2.0-rc.1 <0.4.0-0`（保留 `engines.node >=20.3`）。
- [x] `dsh.compatibility.dsh` 同步为 `>=0.2.0-rc.1 <0.4.0-0`。
- [x] `dsh.compatibility.dshReleases` 补 `0.3.0-rc.1: compatible`（既有 0.2.1-rc.2 / rc.3 / rc.5、0.2.2-rc.1 / rc.2 / rc.3 不动）。

### 兼容性核查（无代码改动）

- [x] 代码自查：插件用 `export const inject = ['webServer', …]` 与 `ctx.slots.inject('settings.section')`，不涉及 DSH 0.3.0 删除/改名的 API（`ctx.rewind`、`sessionActivities`、`sessionProjections` 的 `checkpoint` / `restore` / `hydrate` / `cachedSnapshot`、`cachedPredecessorTitle`、`evaluateState`）。
- [x] 宿主门禁复查（`@deepseek-ai/dsh-app-boot` 的 `unmetRequirements()`）：插件自带 `engines.dsh` 时**只按它判定**，`peerDependencies` 忽略；判定函数是 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })`。
- [x] 声明范围覆盖当前实测宿主 `0.3.0-rc.1`（预发布），见 B 段 semver 复核。
- [x] 0.2.4 与 0.2.5 的运行代码完全相同（0.2.5 只改元数据与文档），因此 0.2.4 在 DSH 0.3.0-rc.1 上的实机结论沿用。

### 文档

- [x] README：兼容表（实测宿主改为 0.3.0-rc.1，新增「兼容声明（engines.dsh）」行）、版本敏感点补声明语义、「当前状态」、文档索引。
- [x] CHANGELOG 0.2.5（Added / Compatibility）。
- [x] ROADMAP：顶部当前状态 + `0.2.5` 小节。
- [x] 本清单。

## B. 验证

- [x] `npm test`（`node --test`）：**164 / 164 全绿**（fail 0 / cancelled 0 / skipped 0 / todo 0，duration ≈ 1.6 s）。本次未改代码，测试数与 0.2.4 相同。
- [x] `node --check index.js client.js lib/*.js test/*.js`：全部通过。
- [x] semver 复核（`semver@7.8.5`，按宿主语义 `includePrerelease: true`）：

  | 版本 | 结果 | 说明 |
  |---|---|---|
  | `0.2.0-rc.0` | 拒绝 | 低于下限 |
  | `0.2.0-rc.1` | 通过 | 下限本身 |
  | `0.2.1-rc.2` / `rc.3` / `rc.5` | 通过 | 已在 dshReleases |
  | `0.2.2-rc.1` / `rc.2` / `rc.3` | 通过 | 已在 dshReleases |
  | `0.3.0-alpha.1` / `0.3.0-rc.1` | 通过 | 当前桌面版 |
  | `0.3.0` / `0.3.1` | 通过 | 正式版 |
  | `0.4.0-0` / `0.4.0-alpha.0` / `0.4.0-rc.1` / `0.4.0` | **全部拒绝** | `<0.4.0-0` 上界 |

  - 注意：若**不带** `includePrerelease`，node-semver 的「预发布只在同 `major.minor.patch` 的比较器下放行」规则会让 `0.3.0-rc.1`（以及 `0.2.1-rc.5`、`0.2.2-rc.3`）匹配失败；宿主门禁明确传了 `includePrerelease: true`，所以声明按宿主语义有效。
- [x] `npm --cache /tmp/dsh-npm-cache pack --dry-run`：`dsh-session-mng-0.2.5.tgz`，51 个文件 / package 677.5 kB / unpacked 1.1 MB / shasum `ac7f4d9e54b89a05533b4a1737e0f0ad82518b99`。
- [x] 实机（DSH 0.3.0-rc.1 桌面版，同一份运行代码）：设置页、标题生成、归档/恢复、跨工作区移动、归档删除均正常；164 单测全绿。
- [ ] 发布前把 0.2.5 装到 `desktop` profile 并**重启应用**，确认插件条目正常加载、无 `engines.dsh` 不兼容提示（本次未改代码，风险低，但不能用测试代替重启验收）。

## C. 发布（待执行）

- [x] 工作树分支提交：`chore(release): 0.2.5 — 声明 engines.dsh（>=0.2.0-rc.1 <0.4.0-0）并兼容 DSH 0.3.0-rc.1`（**未**打 tag、**未** push、**未** npm publish）。
- [ ] 子龙本机验收通过后：push main、打 annotated tag `v0.2.5`、建 GitHub Release。
- [ ] `npm publish`，回读 `npm view dsh-session-mng version` = `0.2.5`（注意 registry 传播可能延迟）。
- [ ] 站点 `dsh.zlmix.com/session-mng/` 同步 0.2.5：`data-version`、Releases 列表、DSH tested 改为 `0.3.0-rc.1`、兼容范围文案。
- [ ] 回填：README「当前状态」与 ROADMAP 标记已发布、本清单 C 段补 commit / tag / npm / 站点结果。
- [ ] 市场卡片无需改 YAML，npm 发布后随 registry 自动更新；发布后确认卡片版本。

## D. 已知口径

- `<0.4.0-0` 的上界语义：`0.4.0-0` 是 0.4.0 的最小预发布，所以 `<0.4.0-0` 能一次排除 0.4.0 的**所有**预发布（`0.4.0-alpha.0`、`0.4.0-rc.1` …）与正式版；若写 `<0.4.0`，在 `includePrerelease` 模式下 0.4.0 的预发布反而会落进范围。
- `engines.dsh` 只影响安装/加载门禁；本插件运行时行为、API 与 wire 形状在 0.2.5 没有任何变化。
- `dsh.compatibility.dsh` / `dshReleases` **不被宿主运行时读取**，是给自有市场/文档的镜像，必须与 `engines.dsh` 同步维护。
- 0.4.0 发布后需要重新实测再上调上界；只改 `dshReleases` 不会改变门禁结果。
