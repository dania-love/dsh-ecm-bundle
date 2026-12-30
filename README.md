# dsh-ecm-bundle

> 中文 | [English](#english) · [变更记录](CHANGELOG.md) · [维护说明](MAINTENANCE.md)

**ECM（Engineering Context Matrix）· 工程上下文矩阵** — DeepSeek Harness 插件包。

面向 LLM 参与的长线工程维护：以**追加式变更账本为唯一真源**，把每次改动的范围、备份、探针前后值、交叉引用、共享写者、结果与回滚点记录下来；账本投影为矩阵单元，按当前维护问题检索并注入相关条目；审计器检查数据、机制、注入与面板契约。ECM 解决「历史记不住」——使「改过什么、为什么改、回滚点在哪」成为可查询的事实而非回忆。

> ECM 解决的是长线维护中「历史记不住」这一类失效，不依赖模型更聪明。

---

## 三分钟读懂

1. **记账**：每次改动记一条 CU（`change-units.csv`，追加不改旧行）——改了什么、备份在哪、怎么回滚。
2. **投影与探针**：`ecm-build.py` 把账本投成矩阵单元；`col-probe.py` 算出六列计数与新鲜度。
3. **注入**：新会话只注入一页目录（默认 ≤600 字：六列 + 当前阶段 + 上次压缩），正文按需读，不每轮灌全文。
4. **用起来**：在 DSH 打开矩阵面板——看板看规模与新鲜度，明细树按项目钻取；面板上的「人工操作」可一键重建 / 重算探针 / 收尾 / 终审。
5. **健康检查**：`ecm-audit.py` 对照基线；WARN 是提醒，FAIL 才要修。新装空库有 WARN 很正常（0 FAIL 即可）。

---

## 一、ECM 的五个部分

| 部分 | 说明 |
|---|---|
| **账本（唯一真源）** | `change-units.csv` 追加式写入（14 列，不改旧行）；每条记录改动的范围、备份、探针前后值、交叉引用前后值、共享写者前后值、结果与回滚点。唯一写入口 `tools/log-cu.py` |
| **投影** | 账本经 `ecm-build.py` 投影为矩阵单元（`units.jsonl`），供面板与检索使用；投影是派生件、可重建，不作为真源 |
| **探针** | `col-probe.py` 计算六列规模（规则 / 任务 / 错误 / 学习 / 账本 / 工程上下文）与新鲜度，写 `col-probes.json`；注入端按这些列渲染目录，正文按需探 |
| **注入** | 维护请求进入时，按问题从账本与矩阵检索相关条目；每轮只注入压缩后的头部与六列目录（默认 ≤600 字），完整页 / 正文按需读取；预算不足时按「命令 → 摘要 → live 切片」降级，六列最后 |
| **审计 / 面板** | `ecm-audit.py` 检查数据、机制、注入与面板契约并对照基线，结论 PASS/WARN/CHANGED/FAIL；只读 `/api/matrix-ui/*.json` 面板展示账本、矩阵、会话、探针明细 |

## 二、技术要点（给接手的人看）

- **单一真源**：`06-数据与记录/结果/change-units.csv`。投影（`units.jsonl`）、探针（`col-probes.json`）、视图都从它派生，可随时重建。
- **三个插件各管一件事**：`ecm-writer` 只写、`ecm-inject` 只读注入、`ecm-panel` 只读面板。任何一个坏了都不拖垮会话（异常降级为空串 / `{ok:false}`）。面板的客户端由 bundle 根的 `dsh.client` 声明。
- **六列契约**：预算不够时按「砍命令 → 砍摘要 → 砍 live」的顺序退让，**六列的目录永远是最后被牺牲的**；这条有测试钉着（极小预算 400 字仍保留六列）。
- **失败不挡路**：注入/写入/面板所有异常都被吞掉并记日志，最差退化成「没注入」而不是「会话打不开」。
- **泛化**：根、项目名、排除名单、隐私扫描全部可配置；代码里不写死任何用户目录、盘符或个人车道。默认根 = `$DSH_HOME/ecm`（`DSH_HOME` 缺省 `~/.dsh`），三个插件与 Python 工具共用同一套解析：`ECM_ROOT` > 插件配置 > 默认。
- **工具链**：17 个 Python 文件（15 个命令 + 2 个内部模块 `ecm_paths.py` / `ecm_sessions.py`，Python ≥3.10）。

## 三、安装

```text
plugin_manager install_bundle "file:<本仓库绝对路径>"
```

装完在 Plugin Manager 里应看到 **ECM · 工程上下文矩阵**（详情页就是本文件）。

三个插件由 bundle 根的 `cordis.patch.yml` 自动插入：

| 插件 | 职责 | 配置键 |
|---|---|---|
| `ecm-inject` | 注入六列目录 | `dataRoot` / `allowCwd` / `denyCwd` / `budgetChars` / `summaryChars` / `liveCount` / `liveChars` / `enabled` / `order` / `recallHint` / `fallback` / `logDir` / `legacyInjectPath` |
| `ecm-writer` | 写会话增量 | `dataDir` / `excludePath` / `denyCwd` / `flushMs` / `flushRows` |
| `ecm-panel` | 面板 Host 半 | `root` / `staleHours` / `dshSessionsRoot` / `actions` / `python` / `toolsDir` |

> 三个插件的数据根可以各自填；**最省事的是都不填**，用 `ECM_ROOT` 或默认 `$DSH_HOME/ecm` 统一指定。`dataDir` 是 `<root>/10-上下文矩阵/sessions`，另外两个填 `<root>`。

## 四、首次使用

```bash
# 1) 初始化数据根（默认 $DSH_HOME/ecm；Windows 上是 %USERPROFILE%\.dsh\ecm；可用 --root 换位置）
python3 tools/ecm-scaffold.py

# 2) （可选）按 ecm.config.json 的 exclude 段生成排除索引
python3 tools/ecm-exclude-sync.py

# 3) 记第一条变更
python3 tools/log-cu.py --id CU-1 --phase P1 --module "src/a.js" --scope "做了什么" --result PASS --rollback "怎么撤"

# 4) 一条命令收尾（构建→探针→视图→基线→审计）
python3 tools/ecm-finish.py
```

Windows 把 `python3` 换成 `python` / `py -3` 即可。首次 `ecm-finish.py` 的审计应是 **0 FAIL**：空矩阵、未生成的隔离区、未随包的活体量测工具只记 WARN，不是故障。

然后在 DSH 里打开矩阵面板（会话头「矩阵」按钮 / 侧栏底部入口）。账本表头（14 列，**顺序不能改**）：

```
id,date,phase,module,scope,backup,probe_before,probe_after,cross_refs_before,cross_refs_after,shared_writers_before,shared_writers_after,result,rollback
```

## 五、配置（泛化从这里开始）

不写任何配置也能用：默认根 `$DSH_HOME/ecm`，项目 `default`。要定制时，把 `ecm.config.json` 放在仓库根（已在 `.gitignore`，别提交个人配置），或用环境变量 `ECM_CONFIG` 指向它。

```json
{
  "root": "~/ecm-data",
  "project_id": "my-project",
  "project_name": "My project",
  "exclude": {
    "cwdPrefixes": ["~/.dsh/profiles", "~/.dsh/sessions"],
    "lanes": ["deny"],
    "sessionIds": [],
    "anchors": ["~/some/session-map.json", "~/some/memory-dir"]
  },
  "privacy": {
    "tokens": [],
    "tokenSources": [
      {"path": "~/some/config.json", "mode": "numbers"},
      {"path": "~/some/guest-names", "mode": "names"},
      {"path": "~/some/sessions.json", "mode": "session-ids"}
    ]
  }
}
```

| 键 | 默认 | 作用 |
|---|---|---|
| `root` | `$DSH_HOME/ecm` | 数据根；`--root` > `ECM_ROOT` > 配置文件 > 默认 |
| `project_id` / `project_name` | `default` / `工程` | 项目目录 id 与显示名；`ECM_PROJECT` 优先于配置 |
| `exclude.cwdPrefixes` | `$DSH_HOME/profiles`、`$DSH_HOME/sessions` | 会话 cwd 落在这前缀下 → 不写入 ECM |
| `exclude.lanes` | `["deny"]` | 会话 `lane` 命中 → 不写入 ECM |
| `exclude.sessionIds` | `[]` | 直接列出的会话 id |
| `exclude.anchors` | `[]` | 文件或目录：扫出其中所有 `session-<uuid>` 一并排除（只读） |
| `privacy.tokens` | `[]` | 泄漏扫描直接监控的敏感字面量（≥4 字符） |
| `privacy.tokenSources` | `[]` | 泄漏扫描的敏感值来源：`numbers`（6~12 位数字）/ `names`（文件·目录名）/ `session-ids`（扫 session uuid） |

环境变量：

| 变量 | 作用 |
|---|---|
| `ECM_ROOT` | 数据根（三个插件 + 所有工具统一生效，优先级最高） |
| `DSH_HOME` | DSH 用户目录，缺省 `~/.dsh`；默认根 = `$DSH_HOME/ecm` |
| `ECM_PROJECT` | 项目 id（覆盖 `ecm.config.json` 的 `project_id`） |
| `ECM_CONFIG` | 指定配置文件路径（缺省 = 仓库根 `ecm.config.json`） |
| `ECM_ISOLATION` | 隔离区目录，缺省 = 数据根同级 `ecm-isolation`（不参与 ECM 计数） |
| `ECM_DENY_CWD` | `ecm-lane-heal.py` 的内部目录前缀（`os.pathsep` 分隔） |

隔离区（`ecm-isolation`）用于放被排除的会话证据与车道自愈移出的内部会话：在 ECM 数据面之外，不参与任何计数、注入与面板。

> 从 0.1.x 升级：项目目录由 `10-上下文矩阵/projects/ENG-DECOUPLE` 改名为 `projects/default`（或你在 `ecm.config.json` 里设的 `project_id`）；也可以不用改名，把 `project_id` 设为 `ENG-DECOUPLE` 保持旧路径。

## 六、面板人工操作（DIY）

面板头部会多一条「人工操作」栏（`actions.json` 列出白名单）：

| 按钮 | 调用的工具 | 说明 |
|---|---|---|
| 重建投影 | `ecm-build.py` | 账本 → 矩阵单元 |
| 重算探针 | `col-probe.py` | 六列计数与新鲜度 |
| 一键收尾 | `ecm-finish.py` | 自愈→投影→探针→视图→采信基线→终审 |
| 终审 | `ecm-audit.py` | 对照基线做全量核查 |

- 开关与路径：`actions: false` 关闭；`python` 指定解释器（缺省读环境变量 `ECM_PYTHON`，再缺省 Windows 用 `python`、其他系统用 `python3`）；`toolsDir` 缺省 = bundle 自带 `tools/`。
- 安全：只认白名单操作 + 固定参数（不拼接输入）；只允许本机 loopback 的 POST + `Content-Type: application/json` + 进程内随机令牌（防跨站伪造）；同一时刻只跑一个（忙返回 409）；超时自动终止；输出只回尾部。
- 首次在面板点「一键收尾」会把当前状态采信为新基线（等价于命令行跑 `ecm-finish.py`）。

## 七、防 OOM：大会话归档（可选，默认只报告）

ECM 自身数据只有几十 MB；真正的大头是 DSH 自带会话日志（单会话可达上百 MB）。`tools/ecm-session-archive.py` 挑出「大且久未动」的会话目录，`--apply` 时整目录**移动**到归档区（不删除）：

```bash
python3 tools/ecm-session-archive.py                                  # dry-run：只列会动的
python3 tools/ecm-session-archive.py --apply --min-mb 50 --older-days 30
```

- 阈值缺省：≥20 MB 且最后修改距今 ≥14 天；归档区缺省 `$DSH_HOME/session-archive`（`sessionArchive.archiveRoot` 或 `--archive-root` 可指到别的盘）；归档区不得在会话根里面。
- 每移动一个会话追加一行到归档区 `archive-manifest.jsonl`（from/to/大小/文件数）；移回 = 把目录从归档区移回 `<sessions-root>/<workspace>/`。
- 它不挂后台、不改 DSH 内存状态、不删文件；要定期执行请用系统计划任务在空闲时段调它，--older-days 是防「会话还开着」的保护，但别在会话运行中盲目 `--apply`。
- 也可在 `ecm.config.json` 配 `sessionArchive: {"sessionsRoot": "...", "archiveRoot": "...", "minMb": 20, "olderDays": 14}`。

## 八、自验

```bash
node plugins/dsh-ecm-inject/test/render.test.mjs
node plugins/dsh-ecm-inject/test/mount.test.mjs
node plugins/dsh-ecm-writer/test/portable.test.mjs
node plugins/dsh-matrix-ui/test/portable.test.mjs
python3 tools/ecm-scaffold.py --selftest
python3 tools/ecm-exclude-sync.py --selftest
python3 tools/ecm-leak-scan.py --selftest
python3 tools/ecm-lane-heal.py --selftest
python3 tools/ecm-session-archive.py --selftest
python3 tools/check-bundle.py
```

四套 Node 测试都是**可移植测试**（自建临时夹具，不读任何机器真实数据）。`check-bundle.py` 检查每个 `files[]` 条目都真实存在、`engines` 与客户端注册齐全、随包文件无本机路径。

## 九、许可

Apache-2.0，见 `LICENSE`。Copyright 2026 dania-love。

## 十、维护

见 `MAINTENANCE.md`（结构、升级、备份、排障、发布）与 `CHANGELOG.md`。

---

## English

**ECM (Engineering Context Matrix)** is a DeepSeek Harness plugin bundle for long-running engineering maintained with LLM agents. Its **append-only change ledger is the single source of truth**: it records each change's scope, backup, before/after probe values, cross-reference values, shared-writer values, result and rollback point. The ledger is projected into matrix units and queried/injected for the current maintenance question; an auditor checks the data, mechanism, injection and panel contracts. ECM addresses "history is forgotten" — making what was changed, why, and where to roll back queryable facts rather than recollection.

> ECM addresses the failure class of forgotten history in long-running maintenance; it does not rely on a smarter model.

### The five parts of ECM

| Part | Description |
|---|---|
| **Ledger (single source of truth)** | `change-units.csv`, append-only (14 columns, old rows never rewritten); each row records scope, backup, before/after probe values, before/after cross-references, before/after shared writers, result, rollback. Single writer: `tools/log-cu.py`. |
| **Projection** | `ecm-build.py` projects the ledger into matrix units (`units.jsonl`) for the panel and retrieval; the projection is derived and rebuildable, never the source of truth. |
| **Probes** | `col-probe.py` computes the six-column sizes (Rules / Tasks / Errors / Learning / Ledger / Engineering Context) and freshness into `col-probes.json`; injection renders the directory and full text is probed on demand. |
| **Injection** | On a maintenance request, relevant entries are retrieved from the ledger and matrix by question; each turn injects only the compacted header and the six-column directory (default ≤600 chars), with full pages read on demand; when over budget, degrade command → summary → live slice, six columns last. |
| **Audit / panel** | `ecm-audit.py` checks data, mechanism, injection and panel contracts against the baseline and returns PASS / WARN / CHANGED / FAIL; the read-only `/api/matrix-ui/*.json` panel shows ledger, matrices, sessions and probe details. |

### Requirements

- DeepSeek Harness with plugin support, `engines.dsh: ^0.4.0-rc.2` (verified on 0.4.0-rc.2).
- Python ≥ 3.10 for the tools under `tools/`.
- Node.js for the bundled self-tests (the DSH runtime's Node works).

### Install

```text
plugin_manager install_bundle "file:<absolute path of this repo>"
```

After installation, the Plugin Manager should show **ECM · 工程上下文矩阵**. Three plugins are inserted by `cordis.patch.yml`; the panel's client half is declared by the bundle root's `dsh.client` and `./client` export.

| Plugin | Role | Config keys |
|---|---|---|
| `ecm-inject` | Inject the six-column directory (read-only) | `dataRoot` / `allowCwd` / `denyCwd` / `budgetChars` / `summaryChars` / `liveCount` / `liveChars` / `enabled` / `order` / `recallHint` / `fallback` / `logDir` / `legacyInjectPath` |
| `ecm-writer` | Append session increments (write-only) | `dataDir` / `excludePath` / `denyCwd` / `flushMs` / `flushRows` |
| `ecm-panel` | Matrix panel host half (read-only data; optional operator actions) | `root` / `staleHours` / `dshSessionsRoot` / `actions` / `python` / `toolsDir` |

Leave all plugin config fields empty to use one shared root via `ECM_ROOT` or the default `$DSH_HOME/ecm`. `dataDir` is `<root>/10-上下文矩阵/sessions`; the other two take `<root>`.

### Quick start

```bash
# 1) Initialize the data root (default $DSH_HOME/ecm; on Windows: %USERPROFILE%\.dsh\ecm)
python3 tools/ecm-scaffold.py

# 2) (Optional) Build the exclusion index from the exclude section of ecm.config.json
python3 tools/ecm-exclude-sync.py

# 3) Record the first change
python3 tools/log-cu.py --id CU-1 --phase P1 --module "src/a.js" --scope "what changed" --result PASS --rollback "how to roll back"

# 4) One-command finish (build -> probes -> view -> baseline -> audit)
python3 tools/ecm-finish.py
```

The first `ecm-finish.py` run ends with **0 FAIL**; empty matrices, a not-yet-created isolation directory and optional measurement tools that are not shipped only produce WARN. Then open the matrix panel in DSH. Ledger header (14 columns; the order must not change):

```
id,date,phase,module,scope,backup,probe_before,probe_after,cross_refs_before,cross_refs_after,shared_writers_before,shared_writers_after,result,rollback
```

### Configuration (where portability lives)

It works with zero configuration: root = `$DSH_HOME/ecm`, project = `default`. For customization, put `ecm.config.json` at the repository root (ignored by git) or point `ECM_CONFIG` at it.

```json
{
  "root": "~/ecm-data",
  "project_id": "my-project",
  "project_name": "My project",
  "exclude": {
    "cwdPrefixes": ["~/.dsh/profiles", "~/.dsh/sessions"],
    "lanes": ["deny"],
    "sessionIds": [],
    "anchors": ["~/some/session-map.json", "~/some/memory-dir"]
  },
  "privacy": {
    "tokens": [],
    "tokenSources": [
      {"path": "~/some/config.json", "mode": "numbers"},
      {"path": "~/some/guest-names", "mode": "names"},
      {"path": "~/some/sessions.json", "mode": "session-ids"}
    ]
  }
}
```

| Key | Default | Meaning |
|---|---|---|
| `root` | `$DSH_HOME/ecm` | Data root; resolution order: `--root` > `ECM_ROOT` > config file > default |
| `project_id` / `project_name` | `default` / `工程` | Project directory id and display name; `ECM_PROJECT` beats the config |
| `exclude.cwdPrefixes` | `$DSH_HOME/profiles`, `$DSH_HOME/sessions` | Sessions whose cwd is under these prefixes are not written to ECM |
| `exclude.lanes` | `["deny"]` | Session `lane` values to exclude |
| `exclude.sessionIds` | `[]` | Session ids to exclude explicitly |
| `exclude.anchors` | `[]` | Files or directories scanned for `session-<uuid>` to exclude (read-only) |
| `privacy.tokens` | `[]` | Literal sensitive tokens watched by the leak scan (≥4 chars) |
| `privacy.tokenSources` | `[]` | Sources: `numbers` (6–12 digit numeric strings) / `names` (file or directory names) / `session-ids` |

Environment variables: `ECM_ROOT` (shared data root for plugins and tools), `DSH_HOME` (default `~/.dsh`), `ECM_PROJECT`, `ECM_CONFIG`, `ECM_ISOLATION` (default: sibling `ecm-isolation` of the data root) and `ECM_DENY_CWD` (os.pathsep separated, for `ecm-lane-heal.py`).

The isolation directory lives outside the ECM data surface and is never counted, injected or shown in aggregates.

> Upgrading from 0.1.x: the project directory changed from `10-上下文矩阵/projects/ENG-DECOUPLE` to `projects/default` (or your configured `project_id`). To keep the old path, set `project_id` to `ENG-DECOUPLE`.

### Panel operator actions (DIY)

When enabled, the panel header shows an action bar (whitelisted server-side):
`build` (rebuild projection), `probe` (recompute six columns), `finish` (lane-heal → build → probe → view → accept baseline → audit), `audit` (final audit).
Configure with `actions: false` to disable, `python` to choose the interpreter (else `ECM_PYTHON`, then `python` on Windows / `python3` elsewhere), and `toolsDir` to override the bundled tools directory.
Only loopback POST requests with `Content-Type: application/json` and the per-process random token are accepted; actions are single-flight (409 while busy), time out automatically, and never concatenate user input into the command line.

### Session-log archive (optional, avoids runaway DSH logs)

`tools/ecm-session-archive.py` reports DSH session directories that are both large and stale; `--apply` **moves** them (never deletes) to the archive root and appends one line per move to `archive-manifest.jsonl`:

```bash
python3 tools/ecm-session-archive.py                                  # dry-run
python3 tools/ecm-session-archive.py --apply --min-mb 50 --older-days 30
```

Defaults: ≥20 MB and last modified ≥14 days ago; archive root `$DSH_HOME/session-archive` (override with `--archive-root` or `sessionArchive.archiveRoot` in `ecm.config.json`). It schedules nothing itself, never touches DSH runtime state, and never deletes; run it from an OS scheduler if you want periodic archiving.

### Self-tests

```bash
node plugins/dsh-ecm-inject/test/render.test.mjs
node plugins/dsh-ecm-inject/test/mount.test.mjs
node plugins/dsh-ecm-writer/test/portable.test.mjs
node plugins/dsh-matrix-ui/test/portable.test.mjs
python3 tools/ecm-scaffold.py --selftest
python3 tools/ecm-exclude-sync.py --selftest
python3 tools/ecm-leak-scan.py --selftest
python3 tools/ecm-lane-heal.py --selftest
python3 tools/ecm-session-archive.py --selftest
python3 tools/check-bundle.py
```

The four Node test suites are portable: they create temporary fixtures and do not read any real machine data. `check-bundle.py` verifies that every `files[]` entry exists, the `engines` and client manifests are complete, and shipped files contain no hardcoded user-home paths.

### License & maintenance

Apache-2.0. See `LICENSE`. Copyright 2026 dania-love. See `MAINTENANCE.md` and `CHANGELOG.md`.
