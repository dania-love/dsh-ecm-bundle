# dsh-ecm-bundle

> 中文 | [English](#english)

**ECM（Engineering Context Matrix）· 工程上下文矩阵** — DeepSeek Harness 插件包。

面向 LLM 参与的长线工程维护：以**追加式变更账本为唯一真源**，把每次改动的范围、备份、探针前后值、交叉引用、共享写者、结果与回滚点记录下来；账本投影为矩阵单元，按当前维护问题检索并注入相关条目；审计器检查数据、机制、注入与面板契约。ECM 解决「历史记不住」——使「改过什么、为什么改、回滚点在哪」成为可查询的事实而非回忆。

> 表述对齐论文《LLM Agent 长线工程维护与解耦方法》§0.2(1)、§2.2、§5.1：ECM 解决的是长线维护中「历史记不住」这一类失效，不依赖模型更聪明。

---

## 一、ECM 的五个部分（对齐论文 §2.2）

| 部分 | 说明 |
|---|---|
| **账本（唯一真源）** | `change-units.csv` 追加式写入（14 列，不改旧行）；每条记录改动的范围、备份、探针前后值、交叉引用前后值、共享写者前后值、结果与回滚点。唯一写入口 `tools/log-cu.py` |
| **投影** | 账本经 `ecm-build.py` 投影为矩阵单元（`units.jsonl`），供面板与检索使用；投影是派生件、可重建，不作为真源 |
| **探针** | `col-probe.py` 计算六列规模（规则 / 任务 / 错误 / 学习 / 账本 / 工程上下文）与新鲜度，写 `col-probes.json`；注入端按这些列渲染目录，正文按需探 |
| **注入** | 维护请求进入时，按问题从账本与矩阵检索相关条目；每轮只注入压缩后的头部（≤260 字）与六列目录（默认 ≤800 字），完整页 / 正文按需读取；预算不足时按「命令 → 摘要 → live 切片」降级，六列最后 |
| **审计 / 面板** | `ecm-audit.py` 分四层检查（数据、机制、注入、面板契约）并对照基线，结论 PASS/WARN/CHANGED/FAIL；只读 `/api/matrix-ui/*.json` 面板展示账本、矩阵、会话、探针明细 |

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

**ECM (Engineering Context Matrix)** is a DeepSeek Harness plugin bundle for long-running engineering maintained with LLM agents. Its **append-only change ledger is the single source of truth**: it records each change's scope, backup, before/after probe values, cross-reference values, shared-writer values, result and rollback point. The ledger is projected into matrix units and queried/injected for the current maintenance question; an auditor checks the data, mechanism, injection and panel contracts. ECM addresses "history is forgotten" — making what was changed, why, and where to roll back queryable facts rather than recollection.

> Wording follows the paper "LLM Agent Long-Horizon Engineering Maintenance and Decoupling Method" (§0.2(1), §2.2, §5.1): ECM addresses the failure class of forgotten history in long-running maintenance; it does not rely on a smarter model.

### The five parts of ECM (aligned with the paper §2.2)

| Part | Description |
|---|---|
| **Ledger (single source of truth)** | `change-units.csv`, append-only (14 columns, old rows never rewritten); each row records scope, backup, before/after probe values, before/after cross-references, before/after shared writers, result, rollback. Single writer: `tools/log-cu.py`. |
| **Projection** | `ecm-build.py` projects the ledger into matrix units (`units.jsonl`) for the panel and retrieval; the projection is derived and rebuildable, never the source of truth. |
| **Probes** | `col-probe.py` computes the six-column sizes (Rules / Tasks / Errors / Learning / Ledger / Engineering Context) and freshness into `col-probes.json`; injection renders the directory and full text is probed on demand. |
| **Injection** | On a maintenance request, relevant entries are retrieved from the ledger and matrix by question; each turn injects only the compacted header (≤260 chars) and the six-column directory (default ≤800 chars), with full pages read on demand; when over budget, degrade command → summary → live slice, six columns last. |
| **Audit / panel** | `ecm-audit.py` checks four layers (data, mechanism, injection, panel contracts) against the baseline and returns PASS / WARN / CHANGED / FAIL; the read-only `/api/matrix-ui/*.json` panel shows ledger, matrices, sessions and probe details. |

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
