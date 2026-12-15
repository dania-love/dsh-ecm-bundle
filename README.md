# dsh-ecm-bundle

> 中文 | [English](#english)

**ECM（Engineering Context Matrix）· 工程上下文矩阵** — DeepSeek Harness 插件包。

给编码 Agent 用的一条 **append-only 变更账本**：把「改了什么、凭什么、上次断在哪」记下来，投影成六列探针注入任务当前页，并提供一个只读矩阵面板。

---

## 一、功能（四条）

| 能力 | 说明 |
|---|---|
| **记账** | 每次改动记一行（14 列 CSV），只追加、不改旧行。唯一写入口是 `tools/log-cu.py` |
| **六列探针** | 规则 / 任务 / 错误 / 学习 / 账本 / 工程上下文 六列，各给「有多少条 + 用哪条命令探」 |
| **注入** | 每步把六列目录 + 上次压缩头 + 当前层三行注入 `systemPrompt` 的一段（默认 ≤800 字，六列永不静默丢失） |
| **面板** | 只读 `/api/matrix-ui/*.json`：账本、矩阵、会话、探针明细，点开可看每列数据源与量法 |

## 二、技术要点（给接手的人看）

- **单一真源**：`06-数据与记录/结果/change-units.csv`。投影（`units.jsonl`）、探针（`col-probes.json`）、视图都从它派生，可随时重建。
- **三个插件各管一件事**：`ecm-writer` 只写、`ecm-inject` 只读注入、`ecm-panel` 只读面板。任何一个坏了都不拖垮会话（异常降级为空串 / `{ok:false}`）。
- **六列契约**：预算不够时按「砍命令 → 砍摘要 → 砍 live」的顺序退让，**六列的目录永远是最后被牺牲的**；这条有测试钉着（极小预算 400 字仍保留六列）。
- **失败不挡路**：注入/写入/面板所有异常都被吞掉并记日志，最差退化成「没注入」而不是「会话打不开」。
- **工具链**：12 个 Python 工具（Python ≥3.10），根用 `--root` / `ECM_ROOT` / `ecm.config.json` / 默认 `~/.dsh/ecm` 四级解析。

## 三、安装

```text
plugin_manager install_bundle "file:<本仓库绝对路径>"
```

装完在 Plugin Manager 里应看到 **ECM · 工程上下文矩阵**（详情页就是本文件）。

三个插件由 `cordis.patch.yml` 自动插入：

| 插件 | 职责 | 配置键 |
|---|---|---|
| `ecm-inject` | 注入六列目录 | `dataRoot` / `allowCwd` / `denyCwd` / `budgetChars` |
| `ecm-writer` | 写会话增量 | `dataDir` / `excludePath` / `denyCwd` |
| `ecm-panel` | 面板 Host 半 | `root` / `dshSessionsRoot` |

## 四、首次使用（三步）

```bat
:: 1) 初始化数据根（默认 ~/.dsh/ecm）
python "<本仓库>\tools\ecm-scaffold.py"

:: 2)（可选，有车道排除名单时）生成排除索引
python "<本仓库>\tools\ecm-exclude-sync.py"

:: 3) 记第一条变更
python "<本仓库>\tools\log-cu.py" --id CU-1 --phase P1 --module "src/a.js" --scope "做了什么" --result PASS --rollback "怎么撤"

:: 4) 一条命令收尾（构建→探针→视图→基线→审计）
python "<本仓库>\tools\ecm-finish.py"
```

然后在 DSH 里打开矩阵面板即可。账本表头（14 列，**顺序不能改**）：

```
id,date,phase,module,scope,backup,probe_before,probe_after,cross_refs_before,cross_refs_after,shared_writers_before,shared_writers_after,result,rollback
```

## 五、自验

```bat
node plugins/dsh-ecm-inject/test/render.test.mjs
node plugins/dsh-matrix-ui/test/portable.test.mjs
node plugins/dsh-ecm-writer/test/portable.test.mjs
python tools/ecm-scaffold.py --selftest
```

三套 node 测试都是**可移植测试**（自建临时夹具，不读任何机器真实数据）。

## 六、配置示例

```yaml
- insert:
    - id: ecm-inject
      name: 'dsh-ecm-bundle/plugins/ecm-inject'
      config:
        dataRoot: 'D:\ecm-data'   # 空 = ~/.dsh/ecm
        allowCwd: ['D:\work']      # 空 = ['*'] 全放行
```

## 七、许可

Apache-2.0，见 `LICENSE`。Copyright 2026 dania-love。

## 八、维护

见 `MAINTENANCE.md`（结构、升级、备份、排障、发布）。

---

## English

**ECM (Engineering Context Matrix)** is a DeepSeek Harness plugin bundle for coding agents. It provides an **append-only change ledger** that records what was changed, why, and how to roll back; projects it into six-column probes injected into the task's current page; and exposes a read-only matrix panel.

### Features

| Capability | Description |
|---|---|
| **Ledger** | One append-only row per change (14-column CSV); old rows are never rewritten. The single write entry is `tools/log-cu.py`. |
| **Six-column probes** | Rules / Tasks / Errors / Learning / Ledger / Engineering Context. Each column reports how many items it holds and which command probes it. |
| **Injection** | Every step injects the six-column directory, the last compaction header, and the current-layer three lines into `systemPrompt` (default ≤800 characters; no column is silently dropped). |
| **Panel** | Read-only `/api/matrix-ui/*.json`: ledger, matrices, sessions, and probe details, with the data source and counting method for each column. |

### Requirements

- DeepSeek Harness with plugin support (`>=0.2.2-rc.5`, including 0.3.x).
- Python ≥ 3.10 for the tools under `tools/`.
- Node.js for the bundled self-tests.

### Install

```text
plugin_manager install_bundle "file:<absolute path of this repo>"
```

After installation, the Plugin Manager should show **ECM · 工程上下文矩阵**. Three plugins are inserted by `cordis.patch.yml`:

| Plugin | Role | Config keys |
|---|---|---|
| `ecm-inject` | Inject the six-column directory (read-only) | `dataRoot` / `allowCwd` / `denyCwd` / `budgetChars` |
| `ecm-writer` | Append session increments (write-only) | `dataDir` / `excludePath` / `denyCwd` |
| `ecm-panel` | Matrix panel host half (read-only) | `root` / `dshSessionsRoot` |

### Quick start

```bat
:: 1) Initialize the data root (default: ~/.dsh/ecm)
python "<repo>\tools\ecm-scaffold.py"

:: 2) (Optional) Build the exclusion index if you have lane exclusion lists
python "<repo>\tools\ecm-exclude-sync.py"

:: 3) Record the first change
python "<repo>\tools\log-cu.py" --id CU-1 --phase P1 --module "src/a.js" --scope "what changed" --result PASS --rollback "how to roll back"

:: 4) One-command finish (build -> probes -> view -> baseline -> audit)
python "<repo>\tools\ecm-finish.py"
```

Then open the matrix panel in DSH. Ledger header (14 columns; the order must not change):

```
id,date,phase,module,scope,backup,probe_before,probe_after,cross_refs_before,cross_refs_after,shared_writers_before,shared_writers_after,result,rollback
```

### Self-tests

```bat
node plugins/dsh-ecm-inject/test/render.test.mjs
node plugins/dsh-matrix-ui/test/portable.test.mjs
node plugins/dsh-ecm-writer/test/portable.test.mjs
python tools/ecm-scaffold.py --selftest
```

The three Node tests are portable: they create temporary fixtures and do not read any real machine data.

### Configuration example

```yaml
- insert:
    - id: ecm-inject
      name: 'dsh-ecm-bundle/plugins/ecm-inject'
      config:
        dataRoot: 'D:\ecm-data'   # empty = ~/.dsh/ecm
        allowCwd: ['D:\work']      # empty = ['*'] allow all
```

### License

Apache-2.0. See `LICENSE`. Copyright 2026 dania-love.

### Maintenance

See `MAINTENANCE.md` (structure, upgrade, backup, troubleshooting, release).
