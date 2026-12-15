# 维护方法（简明）

## 一、目录职责

```
package.json / cordis.patch.yml   打包与加载入口（改插件名或配置改这里）
locale/                            中英元信息（标题、描述、详情页指向）
README.md                          安装使用
MAINTENANCE.md                     本文件
LICENSE                            Apache-2.0
plugins/dsh-ecm-inject/            注入（只读）—— lib/render.js 是渲染核心
plugins/dsh-ecm-writer/            写入（只写）—— lib/index.js 是唯一写盘处
plugins/dsh-matrix-ui/             面板（只读）—— index.js Host 半，client.js 前端
tools/                             12 个 Python 工具（记账/投影/探针/审计/收尾/scaffold）
```

`_docs-reference/`、`_sandbox-ecm/`、`_manifest.json`、`README-克隆说明.md` **不随包**（它们是设计历史与沙盘）。

## 二、日常改动的正确顺序

1. **先记账**：`tools/log-cu.py` 追加一行 → 说明改了什么、为什么、怎么回滚；
2. **改代码**（改完先语法检查：`node --check` / `python -m ast`）；
3. **跑自验**：三套 node 测试 + `ecm-scaffold.py --selftest`；
4. **收尾一条命令**：`tools/ecm-finish.py`（构建→探针→视图→基线→审计）；
5. **审计绿了再交付**（`ecm-audit.py`：FAIL 必须 0；WARN 记录即可）。

## 三、升级与兼容

- 账本**只追加**：升级不迁移旧行；新版本要读旧账本（列顺序不许变）。
- `col-probes.json`、`units.jsonl`、视图都是派生件：删了用 `ecm-finish.py` 重建，别手工补。
- 若要改 `files[]`：改完必须验证「列出的文件都存在」（`package.json` 里每条都是打包真源）。
- 版本号在 `package.json` 的 `version`；破坏性改动升 minor 并在本文件记一行。

## 四、备份与恢复

- 备份 **数据根**（默认 `~/.dsh/ecm`）即可，代码可重新安装；`change-units.csv` 是唯一不可再生文件。
- 恢复：把数据根放回原位 → 跑一次 `ecm-finish.py` 重建派生件 → 审计确认。
- 面板只读，不需要单独备份。

## 五、排障速查

| 现象 | 先查 |
| --- | --- |
| 注入段没出现 | 插件是否启用；`allowCwd` 是否命中会话 cwd；`col-probes.json` 是否存在 |
| 面板 404/空 | `root` 配置是否指向数据根；数据根下 `06-数据与记录/结果` 是否存在 |
| 账本数对不上 | 跑 `ecm-build.py` 重建投影；再看 CSV 最后一行 id |
| 审计 FAIL | 先看是否为「漂移但账本没有新 CU」；是就先记账再采信基线，不许改回去变绿 |
| 工具找不到根 | `--root` / `ECM_ROOT` / `ecm.config.json` / 默认 `~/.dsh/ecm` 四级，先确认命中的是哪一级 |

## 六、打包发布

- **只按 `package.json` 的 `files[]` 打包**，不要整目录 zip（非随包文件含本机路径）。
- 发布前：`files[]` 逐条存在、`LICENSE` 正文是 Apache-2.0 原文、`locale` 两个文件都能解析、三套测试全绿。
- 不随包的敏感内容（沙盘、克隆说明、设计文档）不要带进发行物。

## 七、已知坑（维护者必看）

1. **六列不能丢**：`lib/render.js` 的任何压缩改动都要跑「极小预算 400 字」那条测试，它会抓「目录被砍光」。
2. **写入器只写摘要与长度**，绝不写对话正文（测试里有一条 SECRET 不落盘的断言）。
3. **Windows 中文文件只用 Python 或 edit 工具读写**，别用 PowerShell 的 `Get-Content`/`Set-Content` 往返（会乱码）。
4. **克隆/临时脚本不放被保护目录**：一律放 `%TEMP%` 或包内临时位置。
5. **改默认根**要同步三处：writer 的 `DEFAULT_DATA_DIR`、面板的 `DEFAULT_ROOT`、注入的 `dataRoot` 解析；漏一处就会出现「面板看得到、注入读不到」。
6. **车道自愈**：`tools/ecm-lane-heal.py` 会把 `cwd` 落在 DSH 内部目录（`~/.dsh/profiles`、`~/.dsh/sessions`）的会话整目录移入隔离区 `<数据根父目录>/ECM隔离证据/quarantine/<时间戳>/`，**不删、可移回**。它已接进 `ecm-finish.py` 的第一步；DSH 重启会产生一个这样的引导会话，跑一次 `ecm-finish.py` 即可自动处理，不需要手工 purge。要预先看会动哪些，用 `--check`。
6. **分体安装**（插件在包里、数据在别处）时：工具目录必须按**脚本自身位置**解析（`os.path.dirname(__file__)`），不能按数据根推；`ecm-audit` / `ecm-finish` 调子进程时必须把当前根通过 `ECM_ROOT` 传下去，否则子工具会回落到默认根（2026-12-05 在干净 profile 上实测抓到这两类）。
7. **argparse 工具要显式声明 `--root`**：根解析器会消费这个参数，但 argparse 不认识会直接报错退出。
8. **新装实例的审计**：账本 0 行时矩阵类检查判 WARN（「尚无数据」不是坏）；记满 3 条后召回自验才真正生效。
