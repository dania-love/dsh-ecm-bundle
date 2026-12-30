# 维护方法（简明）

## 一、目录职责

```
package.json / cordis.patch.yml   打包与加载入口（bundle 根；dsh.bundle + dsh.client 都在根）
shared/ecm-config.js              三个插件共用的根解析（ECM_ROOT > 配置 > $DSH_HOME/ecm）
locale/                            中英元信息（标题、描述、详情页指向）
icon.svg                           插件图标
README.md / CHANGELOG.md           安装使用 / 版本变更
MAINTENANCE.md                     本文件
LICENSE                            Apache-2.0
plugins/dsh-ecm-inject/            注入（只读）—— lib/render.js 是渲染核心
plugins/dsh-ecm-writer/            写入（只写）—— lib/index.js 是唯一写盘处
plugins/dsh-matrix-ui/             面板（只读）—— index.js Host 半，client.js 前端
tools/                             17 个 Python 文件（15 个命令 + ecm_paths.py / ecm_sessions.py）
```

`_docs-reference/`、`_sandbox-ecm/`、`_manifest.json`、`README-克隆说明.md` **不随包**（它们是设计历史与沙盘，已被 `.gitignore` 排除）。

## 二、日常改动的正确顺序

1. **先记账**：`tools/log-cu.py` 追加一行 → 说明改了什么、为什么、怎么回滚；
2. **改代码**（改完先语法检查：`node --check` / `python -m py_compile`）；
3. **跑自验**：Node 测试 + 各工具 `--selftest` + `tools/check-bundle.py`（见 README 第六节）；
4. **收尾一条命令**：`tools/ecm-finish.py`（构建→探针→视图→基线→审计）；
5. **审计绿了再交付**（`ecm-audit.py`：FAIL 必须 0；WARN 记录即可）。

## 三、升级与兼容

- 账本**只追加**：升级不迁移旧行；新版本要读旧账本（列顺序不许变）。
- `col-probes.json`、`units.jsonl`、视图都是派生件：删了用 `ecm-finish.py` 重建，别手工补。
- 0.2.0 起默认项目目录是 `10-上下文矩阵/projects/default`；旧的 `ENG-DECOUPLE` 可用 `ecm.config.json` 设 `project_id: "ENG-DECOUPLE"` 保留，或把目录改名。
- `engines.dsh` 在根包与三个子包统一声明；升级 DSH 后先核对运行版本是否落在声明范围内，再改这条声明与 README 的 Requirements。
- 版本号在 `package.json` 的 `version`；破坏性改动升 minor 并写进 `CHANGELOG.md`。
- 改完 `package.json` 的 `files[]` 后跑 `tools/check-bundle.py`，确认每条都真实存在。

## 四、备份与恢复

- 备份 **数据根**（默认 `$DSH_HOME/ecm`，缺省 `~/.dsh/ecm`）即可，代码可重新安装；`change-units.csv` 是唯一不可再生文件。
- 恢复：把数据根放回原位 → 跑一次 `ecm-finish.py` 重建派生件 → 审计确认。
- 面板只读，不需要单独备份。

## 五、排障速查

| 现象 | 先查 |
| --- | --- |
| 注入段没出现 | 插件是否启用；`allowCwd` 是否命中会话 cwd；`col-probes.json` 是否存在；`dataRoot` / `ECM_ROOT` 是否指向对的数据根 |
| 面板 404 / 不显示入口 | bundle 根是否有 `dsh.client` 与 `./client` 导出；`client.js` 的 `__ModuleLoader__.load` id 是否等于包名；`root` 是否指向数据根 |
| 面板没有「人工操作」栏 | 插件配置是否 `actions: false`；`actions.json` 能否取到；宿主是否注册了 `action.json` 路由 |
| 点了「人工操作」失败 | 失败信息里的 exit / stderr：多为 `python` 找不到（配 `python` 或 `ECM_PYTHON`）或 `toolsDir` 下无工具；`tool-missing` / `spawn` 报错会直说 |
| 面板有数据但为空 | 数据根下 `06-数据与记录/结果` 与 `10-上下文矩阵/projects/<project_id>` 是否存在 |
| 账本数对不上 | 跑 `ecm-build.py` 重建投影；再看 CSV 最后一行 id |
| 审计 FAIL | 先看是否为「漂移但账本没有新 CU」；是就先记账再采信基线，不许改回去变绿 |
| 首次审计全是 WARN | 正常：空数据、未生成的隔离区、未随包的两个可选量测工具都是 WARN；只要 FAIL=0 |
| 工具找不到根 | `--root` / `ECM_ROOT` / `ecm.config.json` 的 root / `$DSH_HOME/ecm` 四级，先确认命中的是哪一级 |
| 排除索引 STALE | 跑 `python3 tools/ecm-exclude-sync.py` 重新生成；它只读 `exclude` 配置里列出的锚点 |

## 六、打包发布

- **只按 `package.json` 的 `files[]` 打包**，不要整目录 zip。
- 发布前：`python3 tools/check-bundle.py` 全过（`files[]` 逐条存在 + engines + 客户端注册 id + 无本机路径字面量），`LICENSE` 正文是 Apache-2.0 原文，`locale` 两个文件都能解析，全部自验通过。
- 不随包的敏感内容（沙盘、克隆说明、设计文档、个人 `ecm.config.json`）不要带进发行物。
- 在干净环境实测一次「新装沙盘」：`ecm-scaffold.py --root <tmp>` → `log-cu.py --root <tmp>` → `ecm-finish.py --root <tmp>`，期望 0 FAIL。

## 七、已知坑（维护者必看）

1. **六列不能丢**：`lib/render.js` 的任何压缩改动都要跑「极小预算 400 字」那条测试，它会抓「目录被砍光」。
2. **写入器只写摘要与长度**，绝不写对话正文。
3. **Windows 中文文件只用 Python 或 edit 工具读写**，别用 PowerShell 的 `Get-Content`/`Set-Content` 往返（会乱码）。
4. **JS 与 Python 的根解析必须同序**：`shared/ecm-config.js` 与 `tools/ecm_paths.py` 都是 `ECM_ROOT` > 配置 > `$DSH_HOME/ecm`；改一处要同步另一处与文档。
5. **改默认根**只改这两个文件；writer 的 `DEFAULT_DATA_DIR` / 面板的 `DEFAULT_ROOT` / 注入的 `dataRoot` 都调用它们，别再各写一份。
6. **面板操作是白名单写入口**：`ACTIONS` 里只有 4 个固定工具与固定 argv；不要为了「方便」接受前端传来的脚本名/参数/路径 —— 那会把本机写权限暴露给网页。令牌、`Content-Type: application/json`、loopback 三重检查都保留。
7. **会话归档是移动不是删除**：`ecm-session-archive.py` 默认 dry-run；`--apply` 前确认 `archive-root` 不在 `sessions-root` 里，且目标磁盘有足够空间（跨盘移动会复制）。不要把它做成自动后台任务而不加 `--older-days` 保护。
8. **车道自愈**：`tools/ecm-lane-heal.py` 会把 `cwd` 落在 DSH 内部目录（`$DSH_HOME/profiles`、`$DSH_HOME/sessions`）的会话整目录移入隔离区 `<数据根父目录>/ecm-isolation/quarantine/<时间戳>/`，**不删、可移回**。它已接进 `ecm-finish.py` 的第一步；要预先看会动哪些，用 `--check`。隔离区路径可用 `ECM_ISOLATION` 覆盖，证据目录（`ecm-exclude-check.py --purge`）也放在那里。
9. **分体安装**（插件在包里、数据在别处）时：工具目录必须按**脚本自身位置**解析（`os.path.dirname(__file__)`），不能按数据根推；`ecm-audit` / `ecm-finish` 调子进程时必须把当前根通过 `ECM_ROOT` 传下去，否则子工具会回落到默认根；面板操作执行器已默认用 `--root <root>` 明确传根。
10. **argparse 工具要显式声明 `--root`**：根解析器会消费这个参数，但 argparse 不认识会直接报错退出。
11. **新装实例的审计**：账本 0 行时矩阵类检查判 WARN（「尚无数据」不是坏）；`guided-recall.py --selftest` 在空库时跳过缺样本项，不再报 FAIL；样本不足时审计仍只记 WARN。
12. **面板客户端注册 id** 必须等于 bundle 包名（现在 `dsh-ecm-bundle`）；从独立插件 `dsh-matrix-ui` 搬进来时最容易忘，`check-bundle.py` 会抓。
