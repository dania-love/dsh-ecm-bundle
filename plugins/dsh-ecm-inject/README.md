# dsh-ecm-inject

把 ECM 的「任务当前页」注入 `systemPrompt.section`（默认 `order=10152`）的独立宿主插件。

**从哪来**：2026-12-04 从 `dsh-skill-dispatch` 抽离（P2）。抽离前这份逻辑寄生在一个几千行的多合一插件里，数据根写死成某一台机器的绝对路径，别人装上就跑不了。

## 它做什么

1. 按车道闸门决定这个会话要不要注入（默认 `allowCwd: ['*']` 全放行，可用 `denyCwd` 排除）；
2. 读 `<dataRoot>/06-数据与记录/结果/col-probes.json`，渲染成 ≤`budgetChars`（默认 600）的六列目录；
3. 附上「上次压缩」与「当前层 live」两段，让压缩后的第一步能接上；
4. 六列目录是硬契约：预算不够时先砍命令、再砍摘要、再砍 live，**六列永远最后才动**；
5. 预设把 section 收窄时，用 `agent/pre-step` 补一条消息兜底（每个压缩序号只补一次）。

任何异常（缺文件 / 坏 JSON / 空列表 / 取不到作用域）都不阻塞模型步，最差退化成空串。

## 配置

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `dataRoot` | `$DSH_HOME/ecm` | ECM 数据根（`DSH_HOME` 缺省 `~/.dsh`）；`ECM_ROOT` 环境变量优先于它 |
| `enabled` | `true` | 总开关 |
| `order` | `10152` | section 顺序 |
| `budgetChars` | `600` | 列探针预算（0.2.0 起；0.1.x 为 800） |
| `summaryChars` | `180` | M-ctx 摘要上限（0.1.x 为 300） |
| `liveCount` / `liveChars` | `3` / `160` | 当前层取几条、给多少字（0.1.x 为 220） |
| `allowCwd` | `['*']` | 放行目录；`*` = 全部 |
| `denyCwd` | `[]` | 拒绝目录，优先于 `allowCwd` |
| `legacyInjectPath` | `''` | 旧页兜底；空表示不兜底 |
| `recallHint` | `''` | 「修老问题先召回」提示行，空表示不追加 |
| `fallback` | `true` | 是否用 pre-step 消息兜底 |
| `logDir` | `<dataRoot>/logs/dsh-ecm-inject` | 调试日志 |

## 自验

```bat
node plugins/dsh-ecm-inject/test/render.test.mjs
node plugins/dsh-ecm-inject/test/mount.test.mjs
```

自验覆盖：六列齐全（含极小预算）、缺文件/坏 JSON/空列降级、压缩行、live 段、车道闸门四种边界、随包文件无本机绝对路径。

## 设计取舍（写下来免得后人重复讨论）

- **为什么不带 Config schema**：本机所有自制插件都还没用 `Config`；先保持与现网一致，bundle 化时再补（`dsh-doc/references/host-plugin.md` 要求装之前补上）。
- **为什么默认全放行**：不假定使用者有哪些车道；要排除某些目录，用 `allowCwd` / `denyCwd` 配置。
- **数据根为何不是写死的**：`dataRoot` 缺省走 `shared/ecm-config.js` 的统一解析（`ECM_ROOT` > `dataRoot` > `$DSH_HOME/ecm`），与 writer、面板和 Python 工具同序。
- **为什么不写账本**：写入是 `dsh-ecm-writer` 的事，注入只读。
