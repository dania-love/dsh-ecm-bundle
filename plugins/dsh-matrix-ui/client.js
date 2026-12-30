/**
 * dsh-matrix-ui — Client half（只读面板）
 *
 * 两个注册点（48 号文 §10 / 23 号文 §五）：
 *   ① `sidebar.footer.action`（list / root）—— 侧栏底部「矩阵」按钮，只做开关
 *   ② `shell.overlay`（list / root，order 901）—— 面板本体，避开 skill-dispatch 的 900
 *
 * 不碰的东西：
 *   ✗ `sidebar` 本体（注册它 = 把整个导航栏换掉）
 *   ✗ `conversation.session.header.utilities`（那是端粒 UI 的座位）
 *
 * 纪律：
 *   · 只读：面板只发 GET，不向宿主提交任何写操作
 *   · 每个数字都带实测时点；时点超阈值 → 置灰 + 「过期」
 *   · 数据缺 → 显示「数据未覆盖 / 读不到」，绝不空白糊过去
 *   · 渲染异常只坏本面板（ErrorBoundary），不抛到会话
 */
if (typeof window !== 'undefined' && window.__ModuleLoader__ && typeof window.__ModuleLoader__.load === 'function') {
  window.__ModuleLoader__.load({
    id: 'dsh-ecm-bundle',
    factory: (require) => {
      var module = { exports: {} }
      var exports = module.exports

      let React = null
      try {
        const seed = require('react')
        React = seed && seed.default ? seed.default : seed
      } catch (err) {
        React = null
      }

      const STYLE_ID = 'dsh-matrix-ui-style'
      const NS = 'matrix-ui'
      const API_BASE = 'api/matrix-ui/'
      const LIST_LIMIT = 200

      const CSS = `
.mx-foot{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:28px;min-width:28px;padding:0 8px;margin:2px 6px 6px;border:none;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary,#9aa0a6);font-size:12px;line-height:1;font-family:inherit;cursor:pointer}
.mx-foot:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14));color:var(--dsw-alias-label-primary,#eaeaea)}
.mx-foot[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.18));color:var(--dsw-alias-label-primary,#eaeaea)}
.mx-foot:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,#4c8dff);outline-offset:1px}
.mx-foot-wide{width:calc(100% - 12px);justify-content:flex-start}
/* 会话头右上角的按钮：与「提示词」「错误库」同款药丸形（2026-12-02 主人要求挪到此时加） */
.mx-head{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border:1px solid var(--dsw-alias-border-l3,#3a3a3a);border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary,#9aa0a6);font-size:12px;line-height:1;font-family:inherit;cursor:pointer;white-space:nowrap}
.mx-head:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14));color:var(--dsw-alias-label-primary,#eaeaea)}
.mx-head[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.18));color:var(--dsw-alias-label-primary,#eaeaea)}
.mx-head:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,#4c8dff);outline-offset:1px}
.mx-mask{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.45));padding:24px}
.mx-panel {
        display: flex;
        flex-direction: column;
        width: min(1080px,96vw);
        max-height: 84vh;
        overflow: hidden;
        border: 1px solid var(--dsw-alias-border-l3,#3a3a3a);
        border-radius: var(--dsw-radius-md,12px);
        color: var(--dsw-alias-label-primary,#eaeaea);
        font-size: 13px;
        line-height: 1.55;
        box-shadow: 0 20px 60px rgba(0,0,0,.45);
        background-color: #101114;
        background-image: linear-gradient(var(--dsw-alias-bg-base,rgba(27,28,32,1)),var(--dsw-alias-bg-base,rgba(27,28,32,1)));
      }
/* 面板头的容器。**不能叫 .mx-head**：那是上面的入口药丸按钮类名，
   同名会让后定义的这条把按钮的 padding/border/display 全盖掉（2026-12-02 修）。 */
.mx-phead{flex:none;display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid var(--dsw-alias-border-l3,#3a3a3a)}
.mx-title{font-size:14px;font-weight:600}
.mx-sub{font-size:11.5px;color:var(--dsw-alias-label-caption,#8b9096)}
.mx-grow{flex:1;min-width:0}
.mx-btn{height:26px;padding:0 10px;border-radius:var(--dsw-radius-sm,8px);border:1px solid var(--dsw-alias-border-l3,#3a3a3a);background:transparent;color:inherit;font-size:12px;font-family:inherit;cursor:pointer}
.mx-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14))}
.mx-actbar{flex:none;display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:8px 14px;border-bottom:1px solid var(--dsw-alias-border-l3,#3a3a3a);background:rgba(255,255,255,.02)}
.mx-actbar .mx-btn{height:24px;padding:0 9px;font-size:11.5px}
.mx-actbar .mx-btn:disabled{opacity:.5;cursor:default}
.mx-actk{font-size:11.5px;color:var(--dsw-alias-label-caption,#8b9096);margin-right:2px}
.mx-actmsg{flex-basis:100%;margin:2px 0 0;font-size:11.5px;color:var(--dsw-alias-label-caption,#8b9096);white-space:pre-wrap;word-break:break-word;max-height:86px;overflow:auto}
.mx-actmsg.err{color:#ff7b72}
.mx-x{width:28px;height:28px;border:none;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:inherit;font-size:16px;line-height:1;cursor:pointer;opacity:.75}
.mx-x:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14));opacity:1}
.mx-body {
        flex: 1;
        min-height: 0;
        overflow: auto;
        padding: 12px 14px 8px;
      }
.mx-summary{display:flex;flex-direction:column;gap:5px;padding:9px 11px;margin-bottom:10px;border:1px solid var(--dsw-alias-border-l3,#3a3a3a);border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-specific-sidebar-fill,rgba(128,128,128,.06))}
.mx-sumrow{display:flex;gap:8px;align-items:baseline;font-size:12px}
.mx-sumk{flex:none;min-width:52px;color:var(--dsw-alias-label-caption,#8b9096)}
.mx-sumv{flex:1;min-width:0;word-break:break-word}
.mx-sec {
        margin: 14px 0 6px;
        font-size: 12px;
        font-weight: 600;
        color: var(--dsw-alias-label-caption,#8b9096);
        letter-spacing: .4px;
        padding: 0 0 0 9px;
        position: relative;
        opacity: .92;
      }
.mx-row {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 5px 10px;
        border-radius: 8px;
        font-size: 12.5px;
        flex-wrap: wrap;
        border: 1px solid rgba(255,255,255,.07);
        background: rgba(255,255,255,.015);
        margin: 3px 0;
      }
.mx-row-click {
        cursor: pointer;
      }
.mx-row-click:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12))}
.mx-row-click:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,#4c8dff);outline-offset:-1px}
.mx-glyph{flex:none;width:14px;text-align:center;font-size:11px;opacity:.9}
.mx-dot {
        flex: none;
        width: 8px;
        height: 8px;
        border-radius: 2px;
        margin-top: 5px;
        background: var(--c,#8fc2ff);
      }
.mx-label{flex:none;font-weight:500}
.mx-num{flex:none;font-family:ui-monospace,Consolas,monospace;font-size:12px;padding:0 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l3,#3a3a3a)}
.mx-meta{flex:1;min-width:0;font-size:11.5px;color:var(--dsw-alias-label-caption,#8b9096);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mx-stamp{flex:none;font-size:11px;color:var(--dsw-alias-label-caption,#8b9096);font-family:ui-monospace,Consolas,monospace}
.mx-stale{color:var(--dsw-alias-label-caption,#8b9096);opacity:.55}
.mx-expired{text-decoration:line-through}
.mx-ok{color:#3fb950}
.mx-warn{color:#d29922}
.mx-bad{color:#f85149}
.mx-badge {
        flex: none;
        font-size: 10.5px;
        padding: 0 6px;
        border-radius: 5px;
        border: 1px solid rgba(255,255,255,.16);
        color: var(--dsw-alias-label-caption,#8b9096);
        display: inline-block;
        line-height: 1.5;
        background: rgba(255,255,255,.05);
        opacity: .9;
      }
.mx-badge-cur {
        border-color: rgba(90,170,255,.75);
        color: #bcd8ff;
        background: rgba(60,130,255,.16);
        cursor: pointer;
      }
.mx-badge-sub{border-color:#8957e5;color:#b18cff}
.mx-badge-ex{border-color:#8b9096;color:#8b9096}
.mx-badge-nm{border-color:#bb8009;color:#d29922}
.mx-desc{font-size:11.5px;color:var(--dsw-alias-label-caption,#8b9096);padding:0 8px 4px 30px}
.mx-empty {
        padding: 6px 2px;
        text-align: center;
        font-size: 12px;
        color: var(--dsw-alias-label-caption,#8b9096);
        opacity: .55;
      }
.mx-err {
        padding: 5px 9px;
        border: 1px solid rgba(240,110,110,.5);
        border-radius: 7px;
        background: rgba(200,60,60,.12);
        font-size: 12px;
        color: #ffb4b4;
      }
.mx-list{display:flex;flex-direction:column;gap:2px}
.mx-item {
        display: flex;
        gap: 8px;
        align-items: baseline;
        padding: 3px 0;
        border-bottom: 1px solid var(--dsw-alias-border-l3,rgba(128,128,128,.18));
        font-size: 12.5px;
        flex-wrap: wrap;
      }
.mx-item:last-child{border-bottom:none}
/* 二级线的折叠指示（2026-12-03）：summary 用 display:flex 会吃掉原生 marker，
   所以自己画一个 ▸，展开时转 90°。不然用户不知道哪条能点、哪条已展开。 */
.mx-trk>summary{list-style:none}
.mx-trk>summary::-webkit-details-marker{display:none}
.mx-caret{display:inline-block;width:10px;flex:none;opacity:.55;transition:transform .12s}
.mx-trk[open]>summary .mx-caret{transform:rotate(90deg)}
.mx-trk-body {
        padding-left: 12px;
        margin-top: 4px;
        border-top: 1px dashed rgba(255,255,255,.07);
        padding-top: 5px;
      }
.mx-dash{display:flex;flex-direction:column;gap:10px;padding:2px 2px 6px}
.mx-kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
.mx-kpi{position:relative;border:1px solid var(--dsw-alias-border-l3,#3a3a3a);border-radius:9px;padding:8px 10px 10px;overflow:hidden;background:rgba(255,255,255,.02)}
.mx-kpi-t{font-size:11px;opacity:.62;letter-spacing:.4px}
.mx-kpi-v{font:700 22px/1.15 ui-monospace,Consolas,monospace;margin:3px 0 1px;color:var(--k,#8fc2ff)}
.mx-kpi-s{font-size:10.5px;opacity:.58}
.mx-kpi-bar{position:absolute;left:0;bottom:0;height:2px;width:100%;background:var(--k,#8fc2ff);opacity:.5}
.mx-2col{display:grid;grid-template-columns:1fr 250px;gap:10px;align-items:start}
.mx-card{border:1px solid var(--dsw-alias-border-l3,#3a3a3a);border-radius:9px;padding:8px 10px;background:rgba(255,255,255,.02)}
.mx-card-h{display:flex;align-items:center;justify-content:space-between;font-size:12px;margin-bottom:6px}
.mx-card-h b{font-size:12.5px}.mx-card-h span{font-size:10.5px;opacity:.55}
.mx-trk2{padding:6px 0;border-bottom:1px dashed rgba(255,255,255,.07);cursor:pointer}
.mx-trk2:last-child{border-bottom:0}
.mx-trk2:hover{background:rgba(255,255,255,.03)}
.mx-trk2-h{display:flex;align-items:center;gap:7px;font-size:12.5px;margin-bottom:5px}
.mx-trk2-n{margin-left:auto;font:11.5px ui-monospace,Consolas,monospace;opacity:.65}
.mx-trk2-n b{font-size:13px;opacity:1}
.mx-l3b{font-size:10px;border:1px solid rgba(160,120,255,.5);background:rgba(120,80,220,.16);border-radius:4px;padding:0 5px;opacity:.95}
.mx-grid{display:flex;flex-wrap:wrap;gap:3px;align-items:center}
.mx-sq{width:12px;height:9px;border-radius:2px;background:var(--c,#8fc2ff);opacity:.85}
.mx-sq:nth-child(3n){opacity:.5}
.mx-more{font-size:10.5px;opacity:.5;margin-left:3px}
.mx-cols{display:flex;flex-direction:column;gap:6px}
.mx-col2{border:1px solid var(--dsw-alias-border-l3,#3a3a3a);border-radius:7px;padding:6px 8px;cursor:pointer;background:rgba(255,255,255,.02)}
.mx-col2:hover{background:rgba(255,255,255,.05)}
.mx-col2-h{display:flex;justify-content:space-between;font-size:11px;opacity:.7}
.mx-lamp{width:7px;height:7px;border-radius:50%;background:#10b981;box-shadow:0 0 6px #10b981;flex:none}
.mx-lamp.empty{background:#5b6b83;box-shadow:none}
.mx-lamp.missing{background:#f59e0b;box-shadow:0 0 6px #f59e0b}
.mx-lamp.error{background:#ef4444;box-shadow:0 0 6px #ef4444}
.mx-col2-v{font:700 17px/1.2 ui-monospace,Consolas,monospace;margin:2px 0 0}
.mx-col2-s{font-size:10.5px;opacity:.55}
.mx-relay{border:1px solid rgba(60,110,180,.55);border-radius:9px;padding:8px 10px;background:rgba(30,60,110,.16)}
.mx-relay-h{font-size:12px;margin-bottom:6px}
.mx-tag{font-size:10px;border:1px solid rgba(60,110,180,.7);border-radius:4px;padding:0 5px;margin-left:5px;opacity:.9}
.mx-relay-b{display:flex;gap:14px;align-items:baseline;flex-wrap:wrap;font-size:12px}
.mx-relay-l{font-size:12px;padding:1px 0;opacity:.92}
.mx-k2{opacity:.5;font-size:11px;margin-right:5px}
.mx-vw{display:flex;gap:6px}
.mx-vw .mx-btn.active{opacity:1;border-color:rgba(120,170,255,.8);background:rgba(80,130,255,.16)}
/* ── 三期统一视觉（2026-12-04）：看板 / 明细树 / 三个详情页共用一套 ── */
.mx-sec::before{content:'';position:absolute;left:0;top:2px;bottom:2px;width:3px;border-radius:2px;background:rgba(140,180,255,.75)}
.mx-sec:first-child{margin-top:2px}
.mx-trk{border:1px solid var(--dsw-alias-border-l3,#3a3a3a);border-radius:9px;padding:7px 10px 8px 12px;
        position:relative;background:rgba(255,255,255,.02);transition:background .12s}
.mx-trk:hover{background:rgba(255,255,255,.045)}
.mx-trk::before{content:'';position:absolute;left:0;top:7px;bottom:7px;width:3px;border-radius:3px;
                background:var(--c,#8fc2ff);box-shadow:0 0 8px var(--c,#8fc2ff)}
.mx-trk[open]{background:rgba(255,255,255,.035)}
.mx-trk>summary{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12.5px}
.mx-item .mx-k{opacity:.55;font-size:11px;min-width:1.8em}
.mx-item .mx-v{flex:1 1 auto;min-width:6em}
.mx-badge-cur:hover{background:rgba(60,130,255,.3)}
.mx-chip {
        display: inline-block;
        font-size: 10.5px;
        padding: 0 6px;
        border-radius: 999px;
        border: 1px solid var(--dsw-alias-border-l3,#3a3a3a);
        background: rgba(90,140,255,.1);
        opacity: .95;
        margin-right: 6px;
      }
.mx-note {
        font-size: 11px;
        opacity: .62;
        border-left: 2px solid rgba(255,255,255,.12);
        padding: 2px 0 2px 8px;
        margin: 3px 0;
        margin-top: 10px;
        padding-top: 8px;
        border-top: 1px solid var(--dsw-alias-border-l3,rgba(128,128,128,.2));
        color: var(--dsw-alias-label-caption,#8b9096);
      }
.mx-row+.mx-row{margin-top:3px}
.mx-row:hover{background:rgba(255,255,255,.045)}
.mx-row-click:hover{border-color:rgba(120,170,255,.45);background:rgba(80,130,255,.08)}
.mx-mono {
        font-family: ui-monospace,Consolas,monospace;
        font-size: 11.5px;
        opacity: .85;
        word-break: break-all;
      }
.mx-body::-webkit-scrollbar{width:9px}
.mx-body::-webkit-scrollbar-thumb{background:rgba(255,255,255,.16);border-radius:5px}
.mx-body::-webkit-scrollbar-track{background:transparent}


.mx-k{flex:none;min-width:104px;font-family:ui-monospace,Consolas,monospace;font-size:11.5px;color:var(--dsw-alias-label-caption,#8b9096);word-break:break-all}
.mx-v{flex:1;min-width:0;word-break:break-word}
.mx-path{font-family:ui-monospace,Consolas,monospace;font-size:11.5px;word-break:break-all;color:var(--dsw-alias-state-business-primary,#4c8dff)}
.mx-delta{display:flex;align-items:baseline;gap:8px;padding:6px 10px;margin-bottom:8px;border-radius:var(--dsw-radius-sm,8px);border:1px dashed var(--dsw-alias-border-l3,#3a3a3a);font-size:12px;background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.06))}
.mx-delta-click{cursor:pointer}
.mx-delta-click:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14))}
.mx-st{font-size:11px;font-family:ui-monospace,Consolas,monospace;white-space:nowrap}
`.trim()

      // ── 文案：默认中文；locale 服务可用时优先走它（不可用就退回中文，不报错） ──
      const ZH = {
        'entry.label': '矩阵',
        'entry.title': 'ECM 矩阵（只读）',
        'panel.title': 'ECM 矩阵',
        'panel.sub': '六列目录 / 四矩阵 / 账本 / 会话流 · 可人工操作',
        'panel.refresh': '重读',
        'panel.close': '关闭',
        'panel.back': '返回',
        'panel.footnote': '看板只读；人工操作仅走白名单与本机令牌；每个数字都带实测时点，过期置灰。',
        'state.loading': '读取中…',
        'state.empty': '暂无数据',
        'state.notcovered': '数据未覆盖',
        'state.unreadable': '读不到',
        'state.stale': '过期',
        'state.fresh': '新鲜',
        'sec.sessions': '会话矩阵组',
        'sec.project': '工程矩阵组',
        'sec.columns': '六列目录（探针）',
        'sec.stream': '会话流·非矩阵',
        'sec.ledger': '账本',
        'ledger.snapshot': '快照',
        'ledger.fromSnapshot': '取自快照',
        'ledger.capturedAt': '截取自',
        'ledger.capturedUnknown': '截取时点未知',
        'ledger.addedSince': '此后已新增',
        'ledger.addedUnknown': '新增数未知',
        'sec.units': 'ECM 投影 units',
        'col.R': 'R 规则（深）',
        'col.T': 'T 任务（中）',
        'col.L': 'L 学习（浅）',
        'col.B': 'B 错误（红橙）',
        'hint.readonly': '本期只读；不跑门禁、不改状态。',
        'sec.scoped': '会话级 R/B/L（跨工程共享）',
        'state.noowner': '无会话归属',
        'state.shared': '共享',
        'comp.label': '上次压缩',
        'comp.none': '（_current.json 里没有压缩记录 —— 不是错误）',
        'delta.title': '自上次打开',
        'delta.first': '首次打开，已记下基线',
        'delta.none': '新增 0 条',
        'delta.added': '新增',
        'delta.baseline': '基线',
        'delta.unit': '条',
        'delta.click': '点开看新增',
        'delta.unsupported': '浏览器不让存基线（隐私模式/配额），delta 本次不可用',
        'lazy.more': '还有 %n 个工程（点开加载）',
        'lazy.all': '已显示全部工程',
        'overview.missing': '缺概述',
        'overview.field': '概述',
        'st.planned': '计划中',
        'st.active': '进行中',
        'st.verified': '已验收',
        'st.blocked': '受阻',
        'st.closed': '已关闭',
        'st.unknown': '未知状态',
      }
      const EN = {
        'entry.label': 'Matrix',
        'entry.title': 'ECM matrix (read-only)',
        'panel.title': 'ECM matrix',
        'panel.sub': 'Columns / matrices / ledger / session stream',
        'panel.refresh': 'Reload',
        'panel.close': 'Close',
        'panel.back': 'Back',
        'panel.footnote': 'Views are read-only; operator actions are whitelisted and token-gated locally. Every number carries its measurement time; stale ones are dimmed.',
        'state.loading': 'Loading…',
        'state.empty': 'No data',
        'state.notcovered': 'Not covered',
        'state.unreadable': 'Unreadable',
        'state.stale': 'stale',
        'state.fresh': 'fresh',
        'sec.sessions': 'Session matrix group',
        'sec.project': 'Project matrix group',
        'sec.columns': 'Column probes',
        'sec.stream': 'Session stream · not a matrix',
        'sec.ledger': 'Ledger',
        'ledger.snapshot': 'snapshot',
        'ledger.fromSnapshot': 'from snapshot',
        'ledger.capturedAt': 'captured',
        'ledger.capturedUnknown': 'capture time unknown',
        'ledger.addedSince': 'added since',
        'ledger.addedUnknown': 'added count unknown',
        'sec.units': 'ECM projection units',
        'col.R': 'R rules (deep)',
        'col.T': 'T tasks (mid)',
        'col.L': 'L learning (light)',
        'col.B': 'B errors (red/orange)',
        'hint.readonly': 'Read-only: no gate runs, no state changes.',
        'sec.scoped': 'Session-level R/B/L (shared across projects)',
        'state.noowner': 'No session owner',
        'state.shared': 'shared',
        'comp.label': 'Last compaction',
        'comp.none': '(no compaction record in _current.json — not an error)',
        'delta.title': 'Since last open',
        'delta.first': 'First open — baseline recorded',
        'delta.none': '0 new',
        'delta.added': 'new',
        'delta.baseline': 'baseline',
        'delta.unit': 'items',
        'delta.click': 'show the new ones',
        'delta.unsupported': 'Browser refused storage (private mode/quota); delta unavailable this session',
        'lazy.more': '%n more project(s) — click to load',
        'lazy.all': 'All projects shown',
        'overview.missing': 'no overview',
        'overview.field': 'overview',
        'st.planned': 'planned',
        'st.active': 'active',
        'st.verified': 'verified',
        'st.blocked': 'blocked',
        'st.closed': 'closed',
        'st.unknown': 'unknown status',
      }
      let dict = ZH
      const t = (key) => (dict && dict[key]) || ZH[key] || key

      // ── 极小 store：面板开关 + 数据 + 展开状态 ──
      const state = {
        open: false,
        loading: false,
        error: '',
        data: null,
        view: 'dash',
        detail: null,
        expanded: {},
        loadedAt: 0,
        // §12 #7：delta 结果（added = 上次打开之后新增的 unit 条目）
        delta: null,
        // 面板人工操作（0.2.0）：白名单列表 + 是否正在执行 + 最近一次结果
        actions: null,
        acting: false,
        actionMsg: '',
      }
      const listeners = new Set()
      function set(patch) {
        Object.assign(state, patch)
        for (const fn of listeners) {
          try { fn() } catch (e) { /* 单个订阅者出错不连累其它 */ }
        }
      }
      function useStore() {
        const pair = React.useState(0)
        const bump = pair[1]
        React.useEffect(() => {
          const fn = () => bump((n) => n + 1)
          listeners.add(fn)
          return () => { listeners.delete(fn) }
        }, [])
        return state
      }

      // ── 工具 ──
      const h = (React && typeof React.createElement === 'function')
        ? function (tag, props) { return React.createElement.apply(React, arguments) }
        : null

      function pad2(n) { return n < 10 ? '0' + n : String(n) }

      function fmtClock(iso) {
        if (!iso) return '—'
        const d = new Date(iso)
        if (Number.isNaN(d.getTime())) return String(iso)
        return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
      }

      function fmtAge(hours) {
        if (!Number.isFinite(hours)) return ''
        if (hours < 1) return '<1h'
        if (hours < 100) return (Math.round(hours * 10) / 10) + 'h'
        return Math.round(hours) + 'h'
      }

      function fmtNum(n) {
        return (n === null || n === undefined || Number.isNaN(n)) ? '—' : String(n)
      }

      function shortId(id) {
        const s = String(id || '')
        if (s.length <= 14) return s
        return s.slice(0, 6) + '…' + s.slice(-4)
      }

      /** ISO 时刻 → 本地 "MM-DD HH:mm"（full=true 带年份）；解析不出就原样返回 */
      function stampText(v, full) {
        const s = String(v || '')
        if (!s) return ''
        const d = new Date(s)
        if (Number.isNaN(d.getTime())) return s
        const p = (n) => String(n).padStart(2, '0')
        const day = p(d.getMonth() + 1) + '-' + p(d.getDate())
        return (full ? d.getFullYear() + '-' + day : day) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
      }

      /** 由工程 id 稳定取一个主色相（同 id 永远同色）。 */
      function hueOf(id) {
        const s = String(id || '')
        let acc = 0
        for (let i = 0; i < s.length; i += 1) acc = (acc * 31 + s.charCodeAt(i)) % 360
        return acc
      }

      /** 四列用同一主色的深浅；B 例外走红橙（23 号文 §五）。 */
      function colColor(hue, kind) {
        if (kind === 'B') return 'hsl(18, 78%, 55%)'
        if (kind === 'R') return 'hsl(' + hue + ', 62%, 46%)'
        if (kind === 'T') return 'hsl(' + hue + ', 58%, 56%)'
        return 'hsl(' + hue + ', 52%, 68%)'
      }

      function stateOf(rec) {
        if (!rec) return { glyph: '?', text: t('state.notcovered'), cls: 'mx-badge' }
        if (!rec.ok) return { glyph: '✖', text: t('state.unreadable'), cls: 'mx-bad' }
        if (rec.stale) return { glyph: '◐', text: t('state.stale'), cls: 'mx-warn' }
        return { glyph: '✓', text: t('state.fresh'), cls: 'mx-ok' }
      }

      // ── §12 #3 五态：图标 + 文字，任何一处都不许只靠颜色区分 ──
      const STATUS_GLYPH = { planned: '◇', active: '▶', verified: '✓', blocked: '✖', closed: '■' }
      const STATUS_ORDER = ['planned', 'active', 'verified', 'blocked', 'closed']

      /**
       * 把一个原始状态串变成「图标 + 中文态名」。
       * 五态之外的取值不丢，原样回显并标 unknown（新状态哪天出现也不会被吞掉）。
       * @param {string} raw - planned/active/verified/blocked/closed 或任意历史值。
       * @returns {{key: string, glyph: string, text: string, known: boolean}}
       */
      function statusOf(raw) {
        const key = String(raw === null || raw === undefined ? '' : raw).trim()
        if (STATUS_GLYPH[key]) return { key, glyph: STATUS_GLYPH[key], text: t('st.' + key), known: true }
        return { key, glyph: '·', text: key || t('st.unknown'), known: false }
      }

      /** 把 by_status 这类 {closed:1, verified:74} 渲染成「图标 文字 数字」串。 */
      function statusCounts(byStatus, limit) {
        const obj = byStatus && typeof byStatus === 'object' ? byStatus : {}
        const known = STATUS_ORDER.filter((k) => obj[k] !== undefined)
        const unknown = Object.keys(obj).filter((k) => STATUS_GLYPH[k] === undefined)
        const all = known.map((k) => {
          const s = statusOf(k)
          return s.glyph + ' ' + s.text + ' ' + obj[k]
        }).concat(unknown.map((k) => '· ' + k + ' ' + obj[k]))
        const n = Number.isFinite(limit) ? limit : all.length
        return { shown: all.slice(0, n).join(' · '), rest: all.slice(n).join(' · '), total: all.length }
      }

      // ── §12 #7 delta：与「上次打开」的 unit id 集合做差 ──
      const SEEN_KEY = 'dsh-matrix-ui.lastSeen.v1'

      /**
       * 纯函数：当前 id 列表里，哪些没在上次记录的集合里。
       * lastSeen 不是数组（首次打开 / 存储被清）→ 返回空数组：**没有基线就不许说"全是新增"**。
       * @param {string[]} ids - 本次的 unit id。
       * @param {string[]|null} lastSeen - 上次记录的 id；null = 没有基线。
       * @returns {string[]} 新增 id（保持原顺序）。
       */
      function computeDelta(ids, lastSeen) {
        if (!Array.isArray(lastSeen)) return []
        const seen = new Set(lastSeen.map(String))
        return (Array.isArray(ids) ? ids : []).map(String).filter((id) => id && !seen.has(id))
      }

      function readSeen() {
        try {
          const raw = window.localStorage.getItem(SEEN_KEY)
          if (!raw) return null
          const obj = JSON.parse(raw)
          return obj && Array.isArray(obj.ids) ? obj.ids : null
        } catch (e) {
          return null // 读不到就当没基线（不能因此不显示数据）
        }
      }

      function writeSeen(ids) {
        try {
          window.localStorage.setItem(SEEN_KEY, JSON.stringify({ at: new Date().toISOString(), ids }))
          return true
        } catch (e) {
          return false // 隐私模式/配额满：delta 降级为不可用，绝不抛
        }
      }

      async function fetchJson(url) {
        const res = await fetch(url, { cache: 'no-store' })
        if (!res.ok) throw new Error('HTTP ' + res.status)
        const data = await res.json()
        if (data && data.ok === false && data.error) {
          // 把整个错误载荷挂在异常上：报错页面要能显示「可用列名 / 路径 / 底层原因」，
          // 只扔一个错误码等于让用户自己猜（2026-12-04 验证师指出的自修缺口）
          const err = new Error(String(data.error))
          err.payload = data
          throw err
        }
        return data
      }

      /**
       * 取总览。overview 只带「unit id + 一句话概述」，不带 unit 正文（§12 #5 懒加载）。
       * @param {{all?: boolean}} [opts] - all=true 取全部工程（默认只取最近 3 个）。
       */
      async function loadOverview(opts) {
        const all = Boolean(opts && opts.all)
        set({ loading: true, error: '' })
        try {
          const data = await fetchJson(API_BASE + 'overview.json' + (all ? '?projects=all' : ''))
          // §12 #7：拿账本 id 集合与上次打开做差
          const units = (data.ledger && Array.isArray(data.ledger.units)) ? data.ledger.units : []
          const ids = units.map((u) => u.id)
          const prevIds = readSeen()
          const addedIds = prevIds === null ? [] : computeDelta(ids, prevIds)
          const byId = new Map(units.map((u) => [u.id, u]))
          const added = addedIds.map((id) => byId.get(id)).filter(Boolean)
          const mustSave = prevIds !== null || ids.length > 0
          const saved = mustSave ? writeSeen(ids) : false
          set({
            data,
            loading: false,
            error: '',
            loadedAt: Date.now(),
            delta: {
              supported: prevIds !== null,
              stored: saved,
              added,
              total: ids.length,
              baseline: prevIds === null ? 0 : prevIds.length,
            },
          })
        } catch (e) {
          set({ loading: false, error: '取不到数据：' + String((e && e.message) || e) })
        }
      }

      /** 取「人工操作」白名单与本次令牌（GET，只读）。 */
      async function loadActions() {
        try {
          const data = await fetchJson(API_BASE + 'actions.json')
          set({ actions: data })
        } catch (e) {
          set({ actions: { ok: false, enabled: false, error: String((e && e.message) || e) } })
        }
      }

      /** 执行一个白名单操作（POST JSON + 令牌；同一时刻只允许一个）。 */
      async function runAction(id) {
        const a = state.actions
        if (!a || !a.enabled || state.acting) return
        const def = (a.actions || []).find((x) => x.id === id)
        set({ acting: true, actionMsg: '正在执行：' + ((def && def.label) || id) + '…' })
        try {
          const res = await fetch(API_BASE + 'action.json', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: id, token: a.token }),
          })
          let data = null
          try { data = await res.json() } catch (e) { data = null }
          if (!data || !data.ok) {
            const detail = data && (data.stdoutTail || data.stderrTail)
            const tail = detail ? '\n' + String(detail).trim().split('\n').slice(-3).join('\n') : ''
            set({
              acting: false,
              actionMsg: '失败：' + ((data && (data.message || data.error)) || ('HTTP ' + res.status)) + tail,
            })
            return
          }
          const lines = String(data.stdoutTail || '').trim().split('\n').filter(Boolean)
          const last = lines.length ? lines[lines.length - 1].trim() : ''
          set({
            acting: false,
            actionMsg: '✓ ' + (data.message || '完成') + '（' + Math.round((data.durationMs || 0) / 100) / 10 + 's）' + (last ? '\n' + last : ''),
          })
          await loadOverview()
        } catch (e) {
          set({ acting: false, actionMsg: '失败：' + String((e && e.message) || e) })
        }
      }

      async function openList(col, projectId) {
        const title = t('col.' + col) || col
        set({ view: 'detail', detail: { kind: 'list', col, title: col === 'LEDGER' ? t('sec.ledger') : (col === 'UNITS' ? t('sec.units') : title), loading: true, error: '', payload: null } })
        try {
          let url = API_BASE + 'list.json?col=' + encodeURIComponent(col) + '&limit=' + LIST_LIMIT
          if (projectId) url += '&project=' + encodeURIComponent(projectId)
          const payload = await fetchJson(url)
          set({ detail: { kind: 'list', col, title: payload.title || title, loading: false, error: '', payload } })
        } catch (e) {
          set({ detail: { kind: 'list', col, title, loading: false, error: String((e && e.message) || e), errorPayload: (e && e.payload) || null, payload: null } })
        }
      }

      async function openSession(sid) {
        set({ view: 'detail', detail: { kind: 'session', sid, title: '会话流 · ' + shortId(sid), loading: true, error: '', payload: null } })
        try {
          const payload = await fetchJson(API_BASE + 'session.json?sid=' + encodeURIComponent(sid) + '&limit=12')
          set({ detail: { kind: 'session', sid, title: '会话流 · ' + shortId(sid), loading: false, error: '', payload } })
        } catch (e) {
          set({ detail: { kind: 'session', sid, title: '会话流 · ' + shortId(sid), loading: false, error: String((e && e.message) || e), payload: null } })
        }
      }

      /** §12 #7：点开「新增 N 条」，列出上次打开之后新增的 unit（数据来自 overview，不再请求）。 */
      function openDelta() {
        const d = state.delta || { added: [] }
        set({
          view: 'detail',
          detail: {
            kind: 'delta',
            title: t('delta.title') + ' · ' + String((d.added || []).length) + ' ' + t('delta.unit'),
            loading: false,
            error: '',
            items: d.added || [],
          },
        })
      }

      // ── 小组件 ──
      function Stamp(props) {
        const at = props && props.at
        const age = props && props.age
        const stale = Boolean(props && props.stale)
        if (!at) return h('span', { className: 'mx-stamp mx-stale' }, '无时点')
        return h('span', { className: 'mx-stamp' + (stale ? ' mx-stale' : '') },
          '实测 ' + fmtClock(at) + (Number.isFinite(age) ? ' · ' + fmtAge(age) + ' 前' : '') + (stale ? ' · 过期' : ''))
      }

      function Row(props) {
        const p = props || {}
        const clickable = typeof p.onClick === 'function'
        const depth = Number(p.depth) || 0
        const style = { paddingLeft: (8 + depth * 16) + 'px' }
        const nodes = []
        if (p.dot) nodes.push(h('span', { key: 'dot', className: 'mx-dot', style: { background: p.dot } }))
        if (p.glyph) nodes.push(h('span', { key: 'g', className: 'mx-glyph', 'aria-hidden': 'true' }, p.glyph))
        nodes.push(h('span', { key: 'l', className: 'mx-label' }, p.label))
        if (p.num !== undefined && p.num !== null) nodes.push(h('span', { key: 'n', className: 'mx-num' }, fmtNum(p.num)))
        if (p.meta) nodes.push(h('span', { key: 'm', className: 'mx-meta', title: String(p.meta) }, p.meta))
        if (p.stamp) nodes.push(h('span', { key: 's' }, p.stamp))
        if (p.tail) nodes.push(h('span', { key: 't', className: 'mx-badge' }, p.tail))
        const attrs = {
          key: p.rowKey,
          className: 'mx-row' + (clickable ? ' mx-row-click' : ''),
          style,
          role: clickable ? 'button' : undefined,
          tabIndex: clickable ? 0 : undefined,
          title: p.title || undefined,
          onClick: clickable ? p.onClick : undefined,
        }
        if (clickable) {
          attrs.onKeyDown = (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); p.onClick() }
          }
        }
        return h('div', attrs, nodes)
      }

      function Section(props) {
        return h('div', { className: 'mx-sec' }, props.children)
      }

      function Note(props) {
        return h('div', { className: 'mx-desc' }, props.children)
      }

      function Empty(props) {
        return h('div', { className: 'mx-empty' }, props.children)
      }

      // ── 树 ──
      function buildSessionTree(sessions) {
        const byId = new Map()
        for (const s of sessions) byId.set(s.session_id, s)
        const childrenOf = new Map()
        const roots = []
        for (const s of sessions) {
          const parent = s.parent_session
          if (parent && parent !== s.session_id && byId.has(parent)) {
            if (!childrenOf.has(parent)) childrenOf.set(parent, [])
            childrenOf.get(parent).push(s)
          } else {
            roots.push(s)
          }
        }
        return { roots, childrenOf }
      }

      function sessionBadges(s) {
        const out = []
        if (s.current) out.push(h('span', { key: 'cur', className: 'mx-badge mx-badge-cur' }, '当前'))
        if (s.origin === 'subagent') out.push(h('span', { key: 'sub', className: 'mx-badge mx-badge-sub' }, '子会话'))
        if (s.excluded) out.push(h('span', { key: 'ex', className: 'mx-badge mx-badge-ex' }, '已排除'))
        return out
      }

      function MatrixRows(project, data, depth) {
        const hue = hueOf(project.project_id)
        const order = [['R', 'R'], ['T', 'T'], ['L', 'L'], ['B', 'B']]
        return order.map((pair) => {
          const kind = pair[0]
          const m = (data.matrices || {})[kind] || null
          const st = stateOf(m)
          const extra = []
          if (kind === 'R' && m && Number.isFinite(m.hard)) extra.push('硬 ' + m.hard)
          if (kind === 'B' && m && Number.isFinite(m.recurring_groups)) extra.push('发行 ' + m.recurring_groups + ' 组')
          if (kind === 'L' && m && m.ok && m.count === 0) extra.push('空')
          const meta = st.text + (extra.length ? ' · ' + extra.join(' · ') : '')
          return h(Row, {
            rowKey: 'col-' + kind,
            depth,
            dot: colColor(hue, kind),
            label: t('col.' + kind),
            num: m ? m.count : null,
            meta,
            title: (m && m.path) || '',
            stamp: h(Stamp, { at: (m && m.measured_at) || null, age: m && m.age_hours, stale: m ? m.stale : true }),
            onClick: () => openList(kind),
          })
        })
      }

      function ProbeRows(data, depth) {
        const cols = Array.isArray(data.columns) ? data.columns : []
        if (cols.length === 0) {
          return Empty({ children: t('state.notcovered') + '：col-probes.json 里没有 columns' })
        }
        return cols.map((c) => {
          const stale = Boolean(c.stale)
          const statusText = c.status === 'empty' ? '空' : (c.status === 'ok' ? '正常' : String(c.status || '未知'))
          const extra = []
          if (Number.isFinite(c.hard)) extra.push('硬 ' + c.hard)
          if (Number.isFinite(c.recurring_groups)) extra.push('复发组 ' + c.recurring_groups)
          if (c.detail) extra.push(String(c.detail))
          return h(Row, {
            rowKey: 'probe-' + c.col,
            depth,
            glyph: c.status === 'empty' ? '○' : (stale ? '◐' : '✓'),
            label: String(c.col || '?'),
            num: c.count,
            meta: statusText + (c.name ? ' · ' + c.name : '') + (extra.length ? ' · ' + extra.join(' · ') : '') + (stale ? '' : ''),
            stamp: h(Stamp, { at: c.measured_at, age: c.age_hours, stale }),
          })
        })
      }

      function ProjectBlock(project, data, depth) {
        const nodes = []
        const byStatus = project.by_status && typeof project.by_status === 'object' ? project.by_status : {}
        // §12 #3：状态一律「图标 + 文字」，不只靠颜色
        const sc = statusCounts(byStatus, 3)
        const statusText = sc.shown || (project.kind || '')
        nodes.push(h(Row, {
          rowKey: 'proj-head',
          depth,
          dot: 'hsl(' + hueOf(project.project_id) + ', 62%, 46%)',
          label: project.name + '（' + project.project_id + '）',
          num: project.units,
          meta: statusText + (sc.total > 3 ? ' · +' + (sc.total - 3) : ''),
          tail: project.ok ? undefined : t('state.unreadable'),
          title: (project.scope || '') + (sc.rest ? '\n状态：' + sc.rest : ''),
          stamp: h(Stamp, { at: project.measured_at, age: project.age_hours, stale: project.stale }),
          onClick: () => openList('UNITS', project.project_id),
        }))
        // 工程概述必填（23 号文 §五）；缺了就明说缺，不留空
        nodes.push(Note({ children: project.scope || '（project.json 未给 scope —— 概述缺失）' }))
        nodes.push.apply(nodes, MatrixRows(project, data, depth + 1))
        nodes.push(Section({ children: t('sec.columns') }))
        nodes.push.apply(nodes, ProbeRows(data, depth + 1))
        return nodes
      }

      function SessionBlock(session, data, depth, tree) {
        const key = session.session_id
        const explicit = Object.prototype.hasOwnProperty.call(state.expanded, key)
        const open = explicit ? Boolean(state.expanded[key]) : Boolean(session.current)
        const nodes = []
        const meta = session.turns + ' 轮 · ' + session.tool_calls + ' 工具 · ' + session.compactions + ' 压缩'
        const badges = sessionBadges(session)
        // 2026-12-02：会话行改显示会话标题（Host 已从 index.json 透出 title；此前只渲染 shortId，
        // 所以矩阵明明有中文标题，面板还是一串 id）。取不到标题（老会话/空会话）照旧回退 id 截断；
        // 长标题按 28 字截断，完整标题放悬停，不和布局打架。
        const title = session.title && String(session.title).trim() ? String(session.title).trim() : ''
        const label = title
          ? (title.length > 28 ? title.slice(0, 28) + '…' : title)
          : shortId(key)
        nodes.push(h(Row, {
          rowKey: 'sess-' + key,
          depth,
          glyph: open ? '▾' : '▸',
          label,
          // 2026-12-04 修：徽标原来另起一行（h('div.mx-desc')），和看板视觉不一体，
          // 还会把每行撑成两行高。改成塞进 meta 里同行显示。
          meta: h('span', { style: { display: 'inline-flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
            h('span', { style: { opacity: 0.62, fontSize: '11px' } }, meta),
            badges),
          tail: undefined,
          title: (title ? title + '\n' : '') + key + (session.cwd ? '\ncwd: ' + session.cwd : '\ncwd: （空）'),
          stamp: h(Stamp, { at: session.measured_at, age: session.age_hours, stale: session.stale }),
          onClick: () => set({ expanded: Object.assign({}, state.expanded, { [key]: !open }) }),
        }))
        if (!session.cwd) nodes.push(Note({ children: 'cwd 为空 → 无法归属工程（cwd_source=' + (session.cwd_source || '未知') + '）' }))
        if (!open) return nodes

        // 工程矩阵组
        const projects = Array.isArray(data.projects) ? data.projects : []
        nodes.push(Section({ children: t('sec.project') + '（' + projects.length + '）' }))
        if (projects.length === 0) nodes.push(Empty({ children: t('state.notcovered') + '：projects/ 下没有工程目录' }))
        for (const project of projects) {
          nodes.push.apply(nodes, ProjectBlock(project, data, depth + 1))
        }
        // §12 #5 懒加载：默认只渲染最近 3 个工程，剩下的点开才拉（?projects=all）
        if (Number(data.projects_hidden) > 0) {
          nodes.push(h(Row, {
            rowKey: 'proj-more',
            depth: depth + 1,
            glyph: '＋',
            label: String(t('lazy.more')).replace('%n', String(data.projects_hidden)),
            meta: '已显示 ' + fmtNum(data.projects_shown) + ' / ' + fmtNum(data.projects_total) + ' 个工程（初始不拉全部 unit）',
            onClick: () => loadOverview({ all: true }),
          }))
        } else if (projects.length) {
          nodes.push(Note({ children: t('lazy.all') + '（' + projects.length + '）' }))
        }

        // 会话级 R/B/L（跨工程共享）—— 与工程内四列分开计数（§12 #1）
        const scoped = session.scoped && typeof session.scoped === 'object' ? session.scoped : null
        nodes.push(Section({ children: t('sec.scoped') }))
        if (!scoped) {
          nodes.push(Empty({ children: t('state.notcovered') + '：index.json 没带 scoped 字段' }))
        } else {
          const hue = hueOf((projects[0] && projects[0].project_id) || 'session')
          for (const kind of ['R', 'B', 'L']) {
            const one = scoped[kind] || null
            const shared = one && Number.isFinite(one.shared_count) ? one.shared_count : null
            const meta = one
              ? (one.ok ? String(one.note) : String(one.note) + ' · ' + t('state.shared') + ' ' + fmtNum(shared))
              : t('state.notcovered')
            nodes.push(h(Row, {
              rowKey: 'scoped-' + kind,
              depth: depth + 1,
              dot: colColor(hue, kind),
              glyph: one && one.ok ? '✓' : '◌',
              label: t('col.' + kind),
              num: one ? one.count : null,
              meta,
              tail: one && one.ok ? t('state.fresh') : t('state.noowner'),
              title: (one && one.rel) ? one.rel : '',
              onClick: () => openList(kind),
            }))
          }
          // T 是唯一能按 session_id 真实归属的矩阵，单独一行作证据（不计入上面三项）
          const tsc = scoped.T || null
          if (tsc) {
            nodes.push(h(Row, {
              rowKey: 'scoped-T',
              depth: depth + 1,
              dot: colColor(hue, 'T'),
              glyph: '✓',
              label: t('col.T'),
              num: tsc.count,
              meta: String(tsc.note || '') + ' · ' + t('state.shared') + ' ' + fmtNum(tsc.shared_count),
              tail: '额外',
              onClick: () => openList('T'),
            }))
          }
          if (projects.length === 0) {
            nodes.push(Note({ children: '会话级三项与工程内四列分开计数；当前无工程，只有上面的会话级三项。' }))
          }
        }

        // 会话流（非矩阵，独立分支，不参与任何计数）
        nodes.push(Section({ children: t('sec.stream') }))
        nodes.push(h(Row, {
          rowKey: 'stream-' + key,
          depth: depth + 1,
          glyph: '⋯',
          label: 'turns / compactions',
          num: session.turns,
          meta: '压缩 ' + session.compactions + ' 次 · 不属于矩阵，不参与计数',
          tail: '非矩阵',
          onClick: () => openSession(key),
        }))

        // 子会话挂父会话下面，不平铺（48 号文验收 3）
        const children = tree.childrenOf.get(key) || []
        if (children.length) {
          nodes.push(Section({ children: '子会话（' + children.length + '）' }))
          for (const child of children) {
            nodes.push.apply(nodes, SessionBlock(child, data, depth + 1, tree))
          }
        }
        return nodes
      }

      // ── E6b（2026-12-03）：三级矩阵列（按二级线分组）────────────────────
      // 抗极度不均的七条对策在这里落地（48 号文 §5.1）：
      //   ① 面积/高度不编码数量 —— 固定行高，数量只进 badge
      //   ② 空分支显式画 —— count=0 标「（空）」，不隐藏（后端已保证每条都返回）
      //   ③ 2px 权重条 —— pct 决定长度，只做「重心在哪」的辅助感知
      //   ④ 固定业务顺序 —— 后端按 TRACK_ORDER 排，前端不 sort
      //   ⑤ 折叠 —— <details> 原生折叠，无需额外 state
      //   ⑥ 大数据量 —— 后端只给最近 8 条（units_shown/units_total 都显示出来）
      // ── 探针标签（2026-12-03）──────────────────────────────────────────
      // 主人要求：三级矩阵列要带探针标签，点标签能指到对应会话；
      // 而「历史对话元矩阵」的很多会话没入 ECM（ecm-writer 12-02 才装），
      // 所以这里分两种如实显示，绝不把「没入 ECM」画成「不存在」：
      //   已入 ECM  → 可点，打开会话详情（sessions/<sid>/index.json）
      //   未入 ECM  → 显示「指针 · 车道 · 体积」，title 里给完整 session id
      //   未绑会话  → 历史 unit 的 unassigned 占位符，单独说明
      function ProbeTag(u, ecmSet, globalMap) {
        const sid = String((u && u.session_id) || '')
        if (!sid) {
          return h('span', {
            className: 'mx-badge mx-badge-ex',
            title: '历史 unit 未绑定会话（ecm-build 写的 unassigned 占位符）',
          }, '未绑会话')
        }
        const g = globalMap.get(sid)
        const short = sid.replace(/^session-/, '').slice(0, 8)
        if (ecmSet.has(sid)) {
          return h('span', {
            className: 'mx-badge mx-badge-cur',
            role: 'button',
            title: '打开会话详情：' + sid,
            onClick: (e) => {
              if (e && e.stopPropagation) e.stopPropagation()
              openSession(sid)
            },
          }, '会话 ' + short)
        }
        const lane = g ? String(g.lane) : '不在全局索引'
        const mb = g ? (Math.round(g.bytes / 1048576) + ' MB') : ''
        const when = g ? fmtClock(g.mtime) : ''
        return h('span', {
          className: 'mx-badge',
          title: '未入 ECM 矩阵（只给指针）\n' + sid + '\n车道 ' + lane + (mb ? ' · ' + mb : '') + (when ? ' · 最后活动 ' + when : ''),
        }, '指针 ' + lane + (mb ? ' · ' + mb : ''))
      }

      /** 一条 unit 行：编号 + 状态 + 目标 + 日期 + 探针。 */
      function UnitLine(u, ecmSet, globalMap, keyPrefix) {
        return h('div', {
          key: String(keyPrefix || 'u-') + String((u && u.unit_id) || ''),
          className: 'mx-note',
          style: {
            border: 'none', padding: '2px 0', display: 'flex',
            gap: '6px', alignItems: 'baseline', flexWrap: 'wrap',
          },
        },
          h('span', { className: 'mx-mono' }, String((u && u.unit_id) || '?')),
          h('span', { style: { opacity: 0.65 } }, '[' + String((u && u.status) || '?') + ']'),
          h('span', { style: { flex: '1 1 auto', minWidth: '8em' } }, String((u && u.goal) || '')),
          h('span', { style: { opacity: 0.55, fontSize: '11px' } }, String((u && u.created_at) || '')),
          ProbeTag(u, ecmSet, globalMap))
      }

      /** 三期统一色：五条轨道各一色（色盲可辨），明细树与看板共用同一份，避免两处各写一套。 */
      const TRACK_COLOR = {
        'L3-agent-memory': '#3b82f6',
        'L2-agent-eng': '#06b6d4',
        'P2-func-func': '#8b5cf6',
        'L1-eng-internal': '#f59e0b',
        foundation: '#10b981',
      }
      function trackColor(t) { return TRACK_COLOR[String(t || '')] || '#8fc2ff' }

      /** 一条二级线的节点：summary 里是数量/占比/权重条，展开是三级 + 条目。 */
      function TrackNode(t, ecmSet, globalMap) {
        const pct = Number.isFinite(t.pct) ? t.pct : 0
        const barW = Math.max(0, Math.min(100, pct))
        const empty = !t.count
        const head = h('summary', {
          style: { cursor: 'pointer', display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' },
        },
          h('span', { className: 'mx-caret', 'aria-hidden': 'true' }, '▸'),
          h('span', { className: 'mx-k' }, 'L2'),
          h('span', { style: { fontWeight: 600 } }, String(t.name || t.track)),
          h('span', { className: 'mx-badge' }, fmtNum(t.count) + ' 条'),
          h('span', { style: { opacity: 0.6, fontSize: '11px' } }, pct + '%'),
          h('span', { style: { opacity: 0.5, fontSize: '11px' } }, '三级 ' + fmtNum(t.level3_total || 0)),
          empty ? h('span', { style: { opacity: 0.45, fontSize: '11px' } }, '（空）') : null)
        const body = []
        body.push(h('div', {
          key: 'bar',
          style: { marginTop: '2px', height: '2px', borderRadius: '1px', background: 'var(--dsw-alias-border-l3,#3a3a3a)' },
        }, h('div', {
          style: {
            height: '2px', width: barW + '%', borderRadius: '1px',
            background: empty ? 'transparent' : '#3fb950',
          },
        })))
        if (empty) {
          body.push(h('div', {
            key: 'empty',
            className: 'mx-note',
            style: { border: 'none', padding: '2px 0' },
          }, '这条线还没有 unit（结构上存在，只是为空）'))
        } else {
          body.push(h('div', {
            key: 'l3h',
            className: 'mx-note',
            style: { border: 'none', padding: '3px 0 1px', opacity: 0.75 },
          }, '三级矩阵列（子功能模块）· ' + fmtNum(t.level3_total || 0)))
          if (!t.level3_total) {
            body.push(h('div', {
              key: 'l3e',
              className: 'mx-note',
              style: { border: 'none', padding: '1px 0', opacity: 0.5 },
            }, '（无三级：这条线还没有子功能模块级改动）'))
          } else {
            const l3 = Array.isArray(t.level3) ? t.level3 : []
            for (const u of l3) body.push(UnitLine(u, ecmSet, globalMap, 'l3-'))
          }
          const us = Array.isArray(t.units) ? t.units : []
          body.push(h('details', { key: 'units', style: { marginTop: '3px' } },
            h('summary', { style: { cursor: 'pointer', opacity: 0.75, fontSize: '11px' } },
              '条目（最近 ' + fmtNum(t.units_shown) + ' / 共 ' + fmtNum(t.units_total) + ' 条）'),
            us.map((u) => UnitLine(u, ecmSet, globalMap, 'u-'))))
        }
        return h('details', {
          key: 'trk-' + t.track,
          className: 'mx-trk',
          style: { marginTop: '5px', '--c': trackColor(t.track) },
        },
          head,
          h('div', { className: 'mx-trk-body' }, body))
      }

      function TrackView(s) {
        // 2026-12-03 修：loadOverview 把载荷存在 state.data（不是 state.overview）。
        // E6 时这里写成了 s.overview → 永远 undefined → TrackView 静默返回 null，
        // 面板上根本看不到三级块。两个都接，以后改名也不会再哑掉。
        const d = s.overview || s.data
        if (!d) return null
        if (d.tracks_ok === false) {
          // 读不到 ≠ 空：这条纪律与 48 号文 §5 硬约束 3 同源
          return h('div', { className: 'mx-err' }, '矩阵列读不到：' + String(d.tracks_error || ''))
        }
        const tracks = Array.isArray(d.tracks) ? d.tracks : []
        if (!tracks.length) return null
        const ecmSet = new Set(((d.sessions || [])).map((x) => String((x && x.session_id) || '')))
        const globalMap = new Map()
        const gi = (d.global && Array.isArray(d.global.items)) ? d.global.items : []
        for (const it of gi) globalMap.set(String(it.session_id || ''), it)
        const nodes = []
        nodes.push(Section({ key: 'h-trk', children: '矩阵列 · 一级 → 二级 → 三级（点开钻取，再点收起＝返回上一级）' }))
        // ── 一级：工程矩阵 ──
        nodes.push(h('div', { key: 'l1', className: 'mx-item' },
          h('span', { className: 'mx-k' }, 'L1'),
          h('span', { className: 'mx-v', style: { fontWeight: 600 } }, '工程矩阵'),
          h('span', { className: 'mx-badge' }, fmtNum(d.tracks_total || 0)),
          h('span', { style: { opacity: 0.6, fontSize: '11px', marginLeft: '6px' } },
            tracks.length + ' 条二级线')))
        // ── 二级：五条线（固定顺序，空也画）──
        for (const t of tracks) nodes.push(TrackNode(t, ecmSet, globalMap))
        nodes.push(h('div', { key: 'trk-foot', className: 'mx-note' },
          '共 ' + fmtNum(d.tracks_total) + ' 条 · 顺序固定（L3→L2→L1→P2→foundation），不随数量变'))
        // ── 全局会话覆盖（不只 ECM 收录的）──
        const g = d.global || null
        if (g) {
          nodes.push(Section({ key: 'h-g', children: '全局会话（DSH 全部工程会话；不只 ECM 收录）' }))
          if (!g.ok) {
            nodes.push(h('div', { key: 'g-err', className: 'mx-err' }, '全局会话读不到：' + String(g.error || '')))
          } else {
            const mb = Math.round((Number(g.total_bytes) || 0) / 1048576)
            nodes.push(h('div', { key: 'g-sum', className: 'mx-item' },
              h('span', { className: 'mx-k' }, '合计'),
              h('span', { className: 'mx-v' },
                '工程会话 ' + fmtNum(g.total) + ' 个 · 已入 ECM ' + fmtNum(g.in_ecm) + ' · 仅指针 ' + fmtNum(g.not_in_ecm),
                h('span', { style: { opacity: 0.55, fontSize: '11px', marginLeft: '6px' } },
                  '（已排除 ' + fmtNum(g.excluded) + ' 个 · 合计 ' + mb + ' MB）'))))
            for (const lane of (g.by_lane || [])) {
              nodes.push(h('div', {
                key: 'lane-' + lane.lane,
                className: 'mx-note',
                style: { border: 'none', padding: '1px 0', opacity: 0.85 },
              }, h('span', { className: 'mx-mono' }, String(lane.lane)), ' · ' + fmtNum(lane.count) + ' 个会话'))
            }
            const items = Array.isArray(g.items) ? g.items : []
            nodes.push(h('details', { key: 'g-list', style: { marginTop: '4px' } },
              h('summary', { style: { cursor: 'pointer', opacity: 0.75, fontSize: '11px' } },
                '最近 ' + fmtNum(g.shown) + ' / 共 ' + fmtNum(g.total) + ' 个（按最后活动倒序）'),
              items.map((it) => h('div', {
                key: 'gi-' + String(it.session_id),
                className: 'mx-note',
                style: { border: 'none', padding: '1px 0', display: 'flex', gap: '6px', alignItems: 'baseline', flexWrap: 'wrap' },
              },
                h('span', { className: 'mx-mono', style: { fontSize: '11px' } },
                  String(it.session_id || '').replace(/^session-/, '').slice(0, 12)),
                h('span', { style: { opacity: 0.6, fontSize: '11px' } },
                  String(it.lane || '?') + ' · ' + Math.round((Number(it.bytes) || 0) / 1048576) + ' MB'),
                h('span', { style: { opacity: 0.55, fontSize: '11px' } }, fmtClock(it.mtime)),
                it.in_ecm
                  ? h('span', {
                    className: 'mx-badge mx-badge-cur',
                    role: 'button',
                    title: '打开会话详情：' + String(it.session_id),
                    onClick: () => openSession(String(it.session_id)),
                  }, '入 ECM · 详情')
                  : h('span', {
                    className: 'mx-badge',
                    title: '未入 ECM 矩阵（只给指针）\n' + String(it.session_id),
                  }, '仅指针')))))
          }
        }
        return h.apply(null, ['div', null].concat(nodes))
      }

      function TreeView(s) {
        const data = s.data
        if (!data) {
          return h('div', null,
            s.loading ? Empty({ children: t('state.loading') }) : null,
            s.error ? h('div', { className: 'mx-err' }, s.error) : null,
            !s.loading && !s.error ? Empty({ children: t('state.empty') }) : null)
        }
        const health = data.health || {}
        const cover = data.coverage || {}
        const head = data.header || {}
        const nodes = []

        // 顶部固定信息：时点 / 覆盖率 / 阶段
        nodes.push(h('div', { key: 'summary', className: 'mx-summary' },
          h('div', { className: 'mx-sumrow' },
            h('span', { className: 'mx-sumk' }, '实测时点'),
            h('span', { className: 'mx-sumv' },
              '读于 ' + fmtClock(data.read_at) + ' · 数据根 ' + String(data.root || ''),
              h('span', { className: 'mx-chip', style: { marginLeft: '8px' } },
                health.level === 'fresh' ? '✓ ' + t('state.fresh') : (health.level === 'broken' ? '✖ ' + t('state.unreadable') : '◐ ' + t('state.stale')))),
          ),
          h('div', { className: 'mx-sumrow' },
            h('span', { className: 'mx-sumk' }, '覆盖率'),
            h('span', { className: 'mx-sumv' },
              String(cover.text || '—')
                + '；子会话 ' + fmtNum(cover.sessions_child)
                + '；已排除 ' + fmtNum(cover.sessions_excluded)
                + '；cwd 缺失 ' + fmtNum(cover.sessions_unknown_cwd))),
          // §12 #6 上次压缩：与注入体同源同文（同一文件、同一截断、同一格式）
          h('div', { className: 'mx-sumrow' },
            h('span', { className: 'mx-sumk' }, t('comp.label')),
            h('span', { className: 'mx-sumv' },
              head.last_compaction
                ? String(head.last_compaction_line || '')
                : t('comp.none'),
              head.last_compaction && Number.isFinite(head.last_compaction.shadowed_tokens)
                ? ' · 遮蔽 ' + fmtNum(head.last_compaction.shadowed_tokens) + ' tok'
                : '',
              ' ',
              head.last_compaction
                ? h(Stamp, { at: head.last_compaction.measured_at, age: head.last_compaction.age_hours, stale: head.last_compaction.stale })
                : null)),
          // §12 #7 delta：自上次打开新增的 unit
          h('div', {
            className: 'mx-sumrow' + (s.delta && s.delta.supported && s.delta.added.length ? ' mx-row-click' : ''),
            role: (s.delta && s.delta.supported && s.delta.added.length) ? 'button' : undefined,
            onClick: (s.delta && s.delta.supported && s.delta.added.length) ? () => openDelta() : undefined,
          },
            h('span', { className: 'mx-sumk' }, t('delta.title')),
            h('span', { className: 'mx-sumv' },
              s.delta
                ? (s.delta.supported
                  ? (s.delta.added.length
                    ? t('delta.added') + ' ' + s.delta.added.length + ' ' + t('delta.unit') + '（' + t('delta.click') + '）'
                    : t('delta.none'))
                  : t('delta.first') + '（' + t('delta.baseline') + ' ' + fmtNum(s.delta.total) + ' ' + t('delta.unit') + '）')
                : t('state.loading'),
              s.delta && s.delta.supported === false && s.delta.stored === false
                ? ' · ' + t('delta.unsupported')
                : '')),
          head.phase ? h('div', { className: 'mx-sumrow' },
            h('span', { className: 'mx-sumk' }, '阶段'),
            h('span', { className: 'mx-sumv' }, String(head.phase))) : null,
          head.next ? h('div', { className: 'mx-sumrow' },
            h('span', { className: 'mx-sumk' }, '下一步'),
            h('span', { className: 'mx-sumv' }, String(head.next))) : null,
          head.rollback ? h('div', { className: 'mx-sumrow' },
            h('span', { className: 'mx-sumk' }, '回滚点'),
            h('span', { className: 'mx-sumv mx-mono' }, String(head.rollback))) : null,
          h('div', { className: 'mx-sumrow' },
            h('span', { className: 'mx-sumk' }, '注入摘要'),
            h('span', { className: 'mx-sumv' }, String(head.matrix_line || '（M-ctx 里没有「矩阵：」行）'),
              ' ',
              h(Stamp, { at: head.measured_at, age: head.age_hours, stale: head.stale }))),
        ))

        if (head.known_gaps && head.known_gaps.length) {
          nodes.push(Section({ children: '已知缺口（ECM index.json 自述）' }))
          for (let i = 0; i < head.known_gaps.length; i += 1) {
            nodes.push(Note({ key: 'gap-' + i, children: '· ' + head.known_gaps[i] }))
          }
        }

        // 会话矩阵组
        const sessions = Array.isArray(data.sessions) ? data.sessions : []
        const tree = buildSessionTree(sessions)
        nodes.push(Section({ children: t('sec.sessions') + '（' + sessions.length + '）' }))
        if (sessions.length === 0) {
          nodes.push(Empty({ children: t('state.notcovered') + '：sessions/ 下没有会话目录' }))
        }
        for (const session of tree.roots) {
          nodes.push.apply(nodes, SessionBlock(session, data, 0, tree))
        }

        // 账本（全局）
        const ledger = data.ledger || {}
        const lSt = stateOf(ledger)
        // 快照时点 + 落后条数（B1，2026-12-02）：快照数字照旧不重算，
        // 但必须看得见「基准是哪一刻」和「此刻已经比快照多了几条」。
        // 2026-12-02 19:5x 主人反馈「翻不到」：账本行排在会话矩阵组之后，页面长很容易错过，
        // 所以把同一句话（同一个 ledgerAge 变量，不另算一份）提到小节标题上。
        const snapAt = ledger.snapshot_at ? stampText(ledger.snapshot_at, true) : ''
        const added = Number.isFinite(ledger.added_since_snapshot) ? ledger.added_since_snapshot : null
        const ledgerAge = (snapAt ? t('ledger.capturedAt') + ' ' + snapAt : t('ledger.capturedUnknown'))
          + ' ｜ ' + (added === null ? t('ledger.addedUnknown') : t('ledger.addedSince') + ' ' + added + ' 条')
        nodes.push(Section({ children: t('sec.ledger') + ' · ' + ledgerAge }))
        const ledgerMeta = [ledgerAge]
        if (ledger.detail) {
          ledgerMeta.push((ledger.detail_source === 'snapshot' ? t('ledger.snapshot') + ' ' : '') + String(ledger.detail))
        }
        const ledgerTailNote = ledger.tail_source === 'snapshot'
          ? '（' + t('ledger.fromSnapshot') + ' ' + stampText(ledger.tail_at) + '）'
          : ''
        ledgerMeta.push('尾号 ' + (ledger.tail || '—') + ledgerTailNote)
        nodes.push(h(Row, {
          rowKey: 'ledger',
          depth: 0,
          glyph: lSt.glyph,
          label: 'change-units.csv',
          num: ledger.count,
          meta: ledgerMeta.join(' · '),
          stamp: h(Stamp, { at: ledger.measured_at, age: ledger.age_hours, stale: ledger.stale }),
          onClick: () => openList('LEDGER'),
        }))
        if (!ledger.ok) nodes.push(h('div', { className: 'mx-err' }, t('state.unreadable') + '：' + String(ledger.error || '')))

        nodes.push(h('div', { key: 'note', className: 'mx-note' },
          (health.note ? String(health.note) + '。' : '') + t('hint.readonly') + ' 探针数字来自 col-probes.json，面板不重算。'))

        // children 用展开而不是数组：避免列表里出现「缺 key」的告警，语义也更简单
        return h.apply(null, ['div', null].concat(nodes))
      }

      // ── 详情（点开才拉） ──
      function kv(label, value, mono) {
        if (value === undefined || value === null || value === '') return null
        return h('div', { className: 'mx-item' },
          h('span', { className: 'mx-k' }, label),
          h('span', { className: 'mx-v' + (mono ? ' mx-mono' : '') }, String(value)))
      }

      function ItemBlock(item, index, kind) {
        const key = 'item-' + index
        if (kind === 'R') {
          return h('div', { key, className: 'mx-item' },
            h('span', { className: 'mx-k' }, String(item.id || '') + (item.kind === 'hard' ? '\nhard' : '')),
            h('span', { className: 'mx-v' }, String(item.text || '') + (item.status && item.status !== 'active' ? ' [' + item.status + ']' : '')))
        }
        if (kind === 'T') {
          const stT = statusOf(item.status)
          return h('div', { key, className: 'mx-item' },
            h('span', { className: 'mx-k' }, String(item.unit_id || '')),
            h('span', { className: 'mx-v' },
              h('div', null, String(item.goal || '')),
              h('div', { className: 'mx-note', style: { border: 'none', padding: 0, marginTop: '2px' } },
                h('span', { className: 'mx-st' + (stT.known ? '' : ' mx-warn') }, stT.glyph + ' ' + stT.text),
                ' · ' + [item.phase, item.project_id, item.session_id ? shortId(item.session_id) : '']
                  .filter(Boolean).join(' · ')),
              h('div', { className: 'mx-note', style: { border: 'none', padding: 0, marginTop: '2px' } },
                h('span', { className: 'mx-chip' }, t('overview.field')),
                item.scope && String(item.scope).trim()
                  ? String(item.scope)
                  : h('span', { className: 'mx-warn' }, t('overview.missing')))))
        }
        if (kind === 'L') {
          return h('div', { key, className: 'mx-item' },
            h('span', { className: 'mx-k' }, String(item.id || '')),
            h('span', { className: 'mx-v' }, String(item.topic || item.text || '')))
        }
        if (kind === 'B') {
          return h('div', { key, className: 'mx-item' },
            h('span', { className: 'mx-k' }, String(item.id || '') + (item.date ? '\n' + item.date : '')),
            h('span', { className: 'mx-v' },
              String(item.symptom || ''),
              item.lesson ? h('div', { className: 'mx-note', style: { border: 'none', padding: 0, marginTop: '2px' } }, '教训：' + String(item.lesson)) : null,
              h('div', { className: 'mx-note', style: { border: 'none', padding: 0, marginTop: '2px' } },
                [item.category, item.status].filter(Boolean).join(' · '))))
        }
        if (kind === 'LEDGER') {
          return h('div', { key, className: 'mx-item' },
            h('span', { className: 'mx-k' }, String(item.id || '') + (item.date ? '\n' + item.date : '')),
            h('span', { className: 'mx-v' },
              h('div', null, [item.phase, item.module, item.result].filter(Boolean).join(' · ')),
              h('div', { className: 'mx-note', style: { border: 'none', padding: 0, marginTop: '2px' } }, String(item.scope || '')),
              h('div', { style: { marginTop: '3px' } },
                h('span', { className: 'mx-chip' }, '回滚点'),
                h('span', { className: 'mx-path' }, String(item.backup || '（CSV 的 backup 列空）'))),
              h('div', { style: { marginTop: '2px' } },
                h('span', { className: 'mx-chip' }, '恢复方式'),
                h('span', { className: 'mx-mono' }, String(item.rollback || '（CSV 的 rollback 列空）')))))
        }
        // 探针列（M-ctx / M-err / M-learn / M-rule / M-task）：
        // 明细就是 col-probes.json 里那条记录本身，逐项摊开，别落进 UNITS 分支显示「未知状态/缺概述」。
        if (kind === 'CTX' || kind === 'ERR' || kind === 'LEARN' || kind === 'RULE' || kind === 'TASK') {
          // 口径提醒：M-ctx 的 count 是「摘要字符数」（col-probe.py 用 len(summary)），不是条数；
          // 其余五列才是条数。标错单位会让人以为 285 条上下文，2026-12-04 验证师抓到的就是这条。
          const countLabel = item.col === 'M-ctx' ? '摘要字数' : '条数'
          const statusText = item.status === 'empty'
            ? '空（0 条，设计如此，不是读不到）'
            : (item.status === 'ok' ? '正常' : (item.status || ''))
          const rows = [
            ['列名', item.col],
            ['含义', item.name],
            ['数据源', item.source],
            [countLabel, Number.isFinite(item.count) ? fmtNum(item.count) : (item.count || '')],
            ['量测时刻', item.last_updated],
            ['量法', item.measure_cmd || '（col-probes.json 未写 measure_cmd，重跑 col-probe.py）'],
            ['相关命令（在 数据根 下跑）', item.query],
            ['什么时候重算', item.when],
            ['状态', statusText],
            ['硬规则条数', Number.isFinite(item.hard) ? fmtNum(item.hard) : ''],
            ['复发组数', Number.isFinite(item.recurring_groups) ? fmtNum(item.recurring_groups) : ''],
          ].filter((pair) => pair[1] !== undefined && pair[1] !== null && String(pair[1]).trim() !== '')
          const notes = []
          notes.push(h('div', { key: 'kv', className: 'mx-note', style: { border: 'none', padding: 0 } },
            rows.map((pair, ri) => h('div', { key: 'r' + ri, style: { marginTop: ri ? '3px' : 0 } },
              h('span', { className: 'mx-chip' }, pair[0] + ' '),
              h('span', null, String(pair[1]))))))
          if (item.summary) {
            // 摘要自带换行（M-ctx 有 5 行），必须 pre-wrap，否则挤成一段（48 号文 §13.6 的"空不是零"同理：
            // 结构丢了就不是同一份证据）。
            notes.push(h('div', {
              key: 'sum',
              className: 'mx-note',
              style: { border: 'none', padding: '4px 0 0', whiteSpace: 'pre-wrap' },
            },
              h('span', { className: 'mx-chip' }, '摘要 '),
              h('span', null, String(item.summary))))
          }
          if (item.sha256_8) {
            notes.push(h('div', { key: 'sha', style: { marginTop: '3px' } },
              h('span', { className: 'mx-chip' }, '内容指纹'),
              h('span', { className: 'mx-mono' }, String(item.sha256_8))))
          }
          return h('div', { key, className: 'mx-item' },
            h('span', { className: 'mx-k' }, String(item.col || '')),
            h('span', { className: 'mx-v' }, notes))
        }
        // UNITS（§12 #2 任务概述必填 + §12 #3 五态图标+文字）
        const stU = statusOf(item.status)
        return h('div', { key, className: 'mx-item' },
          h('span', { className: 'mx-k' }, String(item.unit_id || '')),
          h('span', { className: 'mx-v' },
            h('div', null, String(item.goal || '')),
            h('div', { className: 'mx-note', style: { border: 'none', padding: 0, marginTop: '2px' } },
              h('span', { className: 'mx-st' + (stU.known ? '' : ' mx-warn') }, stU.glyph + ' ' + stU.text),
              ' · ' + [item.phase, item.session_id ? shortId(item.session_id) : '', item.next_action ? 'next: ' + item.next_action : '']
                .filter(Boolean).join(' · ')),
            h('div', { className: 'mx-note', style: { border: 'none', padding: 0, marginTop: '2px' } },
              h('span', { className: 'mx-chip' }, t('overview.field')),
              item.scope && String(item.scope).trim()
                ? String(item.scope)
                : h('span', { className: 'mx-warn' }, t('overview.missing')))))
      }

      /** §12 #7：delta 详情 —— 上次打开之后新增的 unit（id 来自账本，不加载 unit 正文）。 */
      function DeltaDetail(d) {
        const items = Array.isArray(d && d.items) ? d.items : []
        const header = h('div', { className: 'mx-summary' },
          h('div', { className: 'mx-sumrow' },
            h('span', { className: 'mx-sumk' }, t('delta.added')),
            h('span', { className: 'mx-sumv' }, fmtNum(items.length) + ' ' + t('delta.unit'))),
          h('div', { className: 'mx-sumrow' },
            h('span', { className: 'mx-sumk' }, '口径'),
            h('span', { className: 'mx-sumv' },
              '与上次打开记下的 id 集合做差；id 来自 change-units.csv（ECM 的 unit 源），只取 id 与概述，不加载 unit 正文')))
        if (items.length === 0) return h('div', null, header, Empty({ children: t('delta.none') }))
        return h('div', null, header, h('div', { className: 'mx-list' }, items.map((it, i) => h('div', { key: 'delta-' + i, className: 'mx-item' },
          h('span', { className: 'mx-k' }, String(it.id || '')),
          h('span', { className: 'mx-v' },
            String(it.scope || t('overview.missing')),
            h('div', { className: 'mx-note', style: { border: 'none', padding: 0, marginTop: '2px' } },
              [it.phase, it.result].filter(Boolean).join(' · ')))))))
      }

      /** EMM 工程详情（2026-12-04）：数据已在 overview 载荷里，不额外请求。
       *  「ComfyUI 绘图」这类工程登记在 EMM、不在 ECM —— 不接进来，改绘图时在矩阵里看不到它。 */
      function openEmmProject(pid) {
        const d = state.data || {}
        const emm = d.emm || {}
        const ps = Array.isArray(emm.projects) ? emm.projects : []
        const us = Array.isArray(emm.units) ? emm.units : []
        const p = ps.find((x) => String(x.id) === String(pid)) || { id: pid, name: pid }
        set({
          view: 'detail',
          detail: {
            kind: 'emm',
            title: 'EMM 工程 · ' + String(p.name || pid),
            project: p,
            items: us.filter((u) => String(u.project_id) === String(pid)),
          },
        })
      }

      function EmmDetail(d) {
        const p = d.project || {}
        const rows = Array.isArray(d.items) ? d.items : []
        return h('div', null,
          Section({ children: 'EMM 工程（不在 ECM 矩阵里；来自 09-矩阵记忆）' }),
          h('div', { className: 'mx-item' },
            h('span', { className: 'mx-k' }, '工程'),
            h('span', { className: 'mx-v', style: { fontWeight: 600, color: p.color || undefined } },
              String(p.name || p.id || '?')),
            h('span', { className: 'mx-badge' }, rows.length + ' 条任务'),
            h('span', { className: 'mx-chip' }, String(p.status || '?'))),
          p.summary ? h('div', { className: 'mx-note' }, String(p.summary)) : null,
          p.id ? h('div', { className: 'mx-note' }, '工程 id：' + String(p.id)) : null,
          Section({ children: '任务行（T 矩阵，最近在前；点行可看该会话）' }),
          rows.length
            ? rows.slice().reverse().map((u) => {
              // 2026-12-04：blueprint-import 是「文档归档导入」用的虚拟会话名，不是真会话。
              // 以前它渲染成可点行，看起来像有个会话；现在标成灰标签、不给点击（主人要求）。
              const sidRaw = String(u.session_id || '')
              const isImport = sidRaw === 'blueprint-import' || sidRaw === ''
              return h('div', {
                key: 'e-' + String(u.unit_id),
                className: 'mx-row' + (!isImport ? ' mx-row-click' : ''),
                title: isImport ? '从文档归档导入，没有对应会话' : '会话：' + sidRaw,
                onClick: !isImport ? () => openSession(sidRaw) : undefined,
              },
              h('span', { className: 'mx-mono' }, String(u.unit_id || '?').slice(0, 22)),
              h('span', { className: 'mx-badge' }, String(u.status || '?')),
              h('span', { className: 'mx-badge' }, String(u.phase || '?')),
              isImport ? h('span', { className: 'mx-chip', style: { opacity: .62 } }, '导入归档') : null,
              h('span', { style: { flex: '1 1 auto', minWidth: '8em' } }, String(u.goal || '')),
              h('span', { className: 'mx-mono', style: { opacity: 0.55 } }, String(u.updated_at || '').slice(0, 10)))
            })
            : h('div', { className: 'mx-empty' }, '这个工程没有任务行（不是「读不到」）'))
      }

      function ListDetail(d, s) {
        if (d.loading) return Empty({ children: t('state.loading') })
        if (d.error) {
          // 错误页要能自修：除了错误码，再摊开 可用列名 / 数据源绝对路径 / 底层原因 / 建议动作
          const ep = d.errorPayload || {}
          const rows = []
          if (Array.isArray(ep.allowed_columns) && ep.allowed_columns.length) {
            rows.push(['可用列', ep.allowed_columns.join(' / ')])
          }
          if (Array.isArray(ep.available) && ep.available.length) {
            rows.push(['这份文件现有列', ep.available.join(' / ')])
          }
          if (ep.rel || ep.path) rows.push(['数据源', String(ep.rel || '') + (ep.path ? '  ·  ' + String(ep.path) : '')])
          if (ep.cause) rows.push(['底层原因', String(ep.cause)])
          if (ep.hint) rows.push(['怎么修', String(ep.hint)])
          return h('div', null,
            h('div', { className: 'mx-err' }, '取不到列表：' + d.error),
            rows.length
              ? h('div', { className: 'mx-summary' }, rows.map((pair, i) => h('div', { key: 'er' + i, className: 'mx-sumrow' },
                h('span', { className: 'mx-sumk' }, pair[0]),
                h('span', { className: 'mx-sumv' }, pair[1]))))
              : null)
        }
        const p = d.payload
        if (!p) return Empty({ children: t('state.empty') })
        // 探针列（CTX/ERR/LEARN/RULE/TASK）的 total 是「1 条探针记录」，而卡片上的数字是列内数据量；
        // 直接写「条目 1 条」会让人以为数据掉了（验证师 2026-12-04 指出 285 vs 1 互相打架）。
        const probeKinds = ['CTX', 'ERR', 'LEARN', 'RULE', 'TASK']
        const isProbe = probeKinds.indexOf(p.col) >= 0
        const probeDigits = isProbe && p.items && p.items[0] && Number.isFinite(p.items[0].count)
          ? p.items[0].count
          : null
        const header = h('div', { className: 'mx-summary' },
          h('div', { className: 'mx-sumrow' },
            h('span', { className: 'mx-sumk' }, '数据源'),
            h('span', { className: 'mx-sumv mx-mono' }, String(p.rel || '') + (p.path ? '  ·  ' + String(p.path) : ''))),
          h('div', { className: 'mx-sumrow' },
            h('span', { className: 'mx-sumk' }, '条目'),
            h('span', { className: 'mx-sumv' },
              isProbe
                ? '探针记录 ' + fmtNum(p.items ? p.items.length : 0) + ' 条 · 该列数字 ' + fmtNum(probeDigits)
                : fmtNum(p.total) + ' 条（显示 ' + (p.items ? p.items.length : 0) + ' 条，offset ' + fmtNum(p.offset) + '）'
                  + (p.truncated ? ' · 未显示全部' : ''))),
          h('div', { className: 'mx-sumrow' },
            h('span', { className: 'mx-sumk' }, isProbe ? '量测时刻' : '时点'),
            h('span', { className: 'mx-sumv' }, h(Stamp, { at: p.measured_at, age: p.age_hours, stale: p.stale }))),
          isProbe && p.source_updated_at
            ? h('div', { className: 'mx-sumrow' },
              h('span', { className: 'mx-sumk' }, '数据源更新于'),
              h('span', { className: 'mx-sumv' }, String(p.source_updated_at) + '（源文件 mtime，不是量测时刻）'))
            : null,
          // M-ledger 的 CU/SA/RC 分解：卡片有、明细也要有（验证师 2026-12-04 指出点开就丢）
          p.probe_detail
            ? h('div', { className: 'mx-sumrow' },
              h('span', { className: 'mx-sumk' }, '口径分解'),
              h('span', { className: 'mx-sumv' }, String(p.probe_detail)))
            : null,
          Number.isFinite(p.bad_lines) && p.bad_lines > 0
            ? h('div', { className: 'mx-sumrow' }, h('span', { className: 'mx-sumk' }, '坏行'), h('span', { className: 'mx-sumv mx-warn' }, String(p.bad_lines) + ' 行解析失败（未静默丢弃）'))
            : null,
          // §12 #2：这一列有多少条缺概述（缺的不许留白，标出来）
          Number.isFinite(p.overview_missing)
            ? h('div', { className: 'mx-sumrow' },
              h('span', { className: 'mx-sumk' }, t('overview.field')),
              h('span', { className: 'mx-sumv' + (p.overview_missing > 0 ? ' mx-warn' : '') },
                p.overview_missing > 0
                  ? t('overview.missing') + ' ' + p.overview_missing + ' / ' + fmtNum(p.total) + ' 条（字段 ' + String(p.overview_field || 'scope') + '）'
                  : '全部有概述（' + fmtNum(p.total) + ' 条）'))
            : null,
        )
        const items = Array.isArray(p.items) ? p.items : []
        return h('div', null, header,
          items.length === 0
            ? Empty({ children: p.ok ? '这一列确实为空（0 条）' : (t('state.unreadable') + '：' + String(p.error || '')) })
            : h('div', { className: 'mx-list' }, items.map((item, i) => ItemBlock(item, i, p.col))))
      }

      function SessionDetail(d) {
        if (d.loading) return Empty({ children: t('state.loading') })
        if (d.error) return h('div', { className: 'mx-err' }, '取不到会话：' + d.error)
        const p = d.payload
        if (!p) return Empty({ children: t('state.empty') })
        const idx = p.index || {}
        const nodes = []
        nodes.push(h('div', { key: 'sum', className: 'mx-summary' },
          kv('会话', p.sid, true),
          kv('cwd', idx.cwd || '（空，无法归属工程）', true),
          kv('轮次', fmtNum(p.turns_total) + ' 行（显示最近 ' + (p.turns ? p.turns.length : 0) + '）'),
          kv('压缩', fmtNum(p.compactions_total) + ' 次'),
          h('div', { className: 'mx-sumrow' },
            h('span', { className: 'mx-sumk' }, '时点'),
            h('span', { className: 'mx-sumv' }, h(Stamp, { at: p.measured_at }))),
          h('div', { className: 'mx-sumrow' },
            h('span', { className: 'mx-sumk' }, '说明'),
            h('span', { className: 'mx-sumv' }, String(p.note || ''))),
        ))
        if (!p.turns_ok) nodes.push(h('div', { key: 'terr', className: 'mx-err' }, 'turns.jsonl 读不到：' + String(p.turns_error || '')))
        nodes.push(Section({ key: 'h-turn', children: '轮次表（输入半 / 交付半）' }))
        const turns = Array.isArray(p.turns) ? p.turns : []
        if (turns.length === 0) nodes.push(Empty({ key: 'et', children: '这个会话还没有 turns.jsonl 记录' }))
        for (let i = 0; i < turns.length; i += 1) {
          const tt = turns[i]
          nodes.push(h('div', { key: 't' + i, className: 'mx-item' },
            h('span', { className: 'mx-k' }, 'turn ' + fmtNum(tt.turn) + '\n' + fmtClock(tt.started_at)),
            h('span', { className: 'mx-v' },
              '输入 ' + fmtNum(tt.user_msgs) + ' 条/' + fmtNum(tt.user_chars) + ' 字 · 交付 ' + fmtNum(tt.assistant_msgs) + ' 条 · 工具 ' + fmtNum(tt.tools) + '（失败 ' + fmtNum(tt.tools_fail) + '）· 改文件 ' + fmtNum(tt.files_changed) + ' · 交付物 ' + fmtNum(tt.presented),
              h('div', { className: 'mx-note', style: { border: 'none', padding: 0, marginTop: '2px' } },
                '耗时 ' + fmtNum(tt.duration_ms) + ' ms · 结束原因 ' + String(tt.end_reason || '—')))))
        }
        // ── E6（2026-12-03）：当前层（live）────────────────────────────
        // 「历史层」是账本投影（units.jsonl），由 ecm-build.py 全量重建；
        // 「当前层」是 live.jsonl，agent 每任务收尾 append 一条，不参与重建。
        // 两层的分工：历史层说"做过什么"，当前层说"刚才做到哪、下一步是什么"。
        // pending 的含义：live 记录天然是「进行时」——它还没走 log-cu 记账；
        // 记账之后会进历史层。所以这里统一标「未入账」，不假装它已经在账上。
        nodes.push(Section({ key: 'h-live', children: '当前层（live · 未入账）' }))
        if (!p.live_ok) {
          nodes.push(h('div', { key: 'lerr', className: 'mx-err' }, 'live.jsonl 读不到：' + String(p.live_error || '')))
        } else {
          const lives = Array.isArray(p.live) ? p.live : []
          if (lives.length === 0) {
            nodes.push(Empty({ key: 'el', children: '当前层还没有记录（agent 每任务收尾会写一条）' }))
          }
          for (let i = 0; i < lives.length; i += 1) {
            const lv = lives[i]
            const tag = String(lv.kind || 'unit') + (lv.track ? ' · ' + String(lv.track) : '')
            nodes.push(h('div', { key: 'l' + i, className: 'mx-item' },
              h('span', { className: 'mx-k' }, fmtClock(lv.at) + '\n' + tag),
              h('span', { className: 'mx-v' },
                h('div', null, String(lv.goal || '（无 goal）')),
                lv.scope ? h('div', { className: 'mx-note', style: { border: 'none', padding: 0, marginTop: '2px' } }, String(lv.scope)) : null,
                lv.next ? h('div', { className: 'mx-note', style: { border: 'none', padding: 0, marginTop: '2px' } }, '↳ 下一步：' + String(lv.next)) : null,
                h('div', { className: 'mx-note', style: { border: 'none', padding: 0, marginTop: '2px' } },
                  '证据 ' + fmtNum(lv.evidence_total) + ' 条' +
                  (lv.open_total ? ' · 未结 ' + fmtNum(lv.open_total) + ' 项' : '') +
                  ' · pending（记账后进历史层）'))))
          }
          nodes.push(h('div', { key: 'lfoot', className: 'mx-note' },
            '共 ' + fmtNum(p.live_total) + ' 条（显示最近 ' + lives.length + '）· 来源 sessions/<sid>/live.jsonl'))
        }
        nodes.push(Section({ key: 'h-comp', children: '压缩摘要（只给 head 与哈希，不复制正文）' }))
        const comps = Array.isArray(p.compactions) ? p.compactions : []
        if (comps.length === 0) nodes.push(Empty({ key: 'ec', children: '没有压缩记录' }))
        for (let i = 0; i < comps.length; i += 1) {
          const c = comps[i]
          nodes.push(h('div', { key: 'c' + i, className: 'mx-item' },
            h('span', { className: 'mx-k' }, fmtClock(c.at) + '\nseq ' + fmtNum(c.seq)),
            h('span', { className: 'mx-v' },
              h('div', { className: 'mx-mono' }, String(c.head || '（无 head）')),
              h('div', { className: 'mx-note', style: { border: 'none', padding: 0, marginTop: '2px' } },
                '字数 ' + fmtNum(c.summary_chars) + ' · 哈希 ' + String(c.summary_hash || '—') + ' · 遮蔽 token ' + fmtNum(c.shadowed_tokens) + (c.error ? ' · 错误 ' + String(c.error) : '')))))
        }
        return h.apply(null, ['div', null].concat(nodes))
      }

      // ── 面板 ──
      /** 三期看板（2026-12-04，导师反馈）：KPI / 轨道色块 / 六列卡 / 接力带 —— 单屏四块。
       *  只读：全部取自 overview 载荷，不额外请求、不算新数。 */
      function DashView(s) {
        const d = s.data || {}
        if (!d || (!d.tracks && !d.columns)) {
          return h('div', { className: 'mx-empty' }, s.loading ? '加载中…' : '读不到数据')
        }
        const tracks = Array.isArray(d.tracks) ? d.tracks : []
        const cols = Array.isArray(d.columns) ? d.columns : []
        const g = d.global || {}
        const led = d.ledger || {}
        const hp = d.header || {}
        const lc = hp.last_compaction || {}
        const total = Number.isFinite(d.tracks_total) ? d.tracks_total : tracks.reduce((a, x) => a + (x.count || 0), 0)
        const l3sum = tracks.reduce((a, x) => a + (x.level3_total || 0), 0)
        const added = (s.delta && Array.isArray(s.delta.added)) ? s.delta.added.length : 0
        const COLORS = TRACK_COLOR
        const kpi = (title, val, sub, color) => h('div', { className: 'mx-kpi', style: { '--k': color } },
          h('div', { className: 'mx-kpi-t' }, title),
          h('div', { className: 'mx-kpi-v' }, String(val)),
          h('div', { className: 'mx-kpi-s' }, sub),
          h('div', { className: 'mx-kpi-bar' }))
        const kpis = h('div', { className: 'mx-kpis' },
          kpi('矩阵单元', total, '三级 ' + l3sum + ' 个 · ' + tracks.length + ' 条轨道', '#3b82f6'),
          kpi('ECM 会话',
            (g.sessions_reported != null ? g.sessions_reported : '?') + '/' + (g.sessions_total != null ? g.sessions_total : '?'),
            '已排除 ' + (g.sessions_excluded != null ? g.sessions_excluded : '?') + ' 个（已排除会话）', '#10b981'),
          kpi('账本 CU', led.count != null ? led.count : '?',
            '快照 ' + (led.snapshot_count != null ? led.snapshot_count : '?') + ' · 之后新增 ' + (led.added_since_snapshot != null ? led.added_since_snapshot : '?'), '#f59e0b'),
          kpi('遮蔽 tokens', lc.shadowed_tokens ? Number(lc.shadowed_tokens).toLocaleString() : '—',
            '上次压缩折叠掉的历史量', '#8b5cf6'))

        const trkRows = tracks.map((tr) => {
          const c = COLORS[tr.track] || '#8fc2ff'
          const n = tr.count || 0
          const show = Math.min(n, 40)
          const sq = []
          for (let i = 0; i < show; i++) sq.push(h('i', { key: 'q' + i, className: 'mx-sq', style: { '--c': c } }))
          if (n > show) sq.push(h('span', { key: 'more', className: 'mx-more' }, '+' + (n - show)))
          return h('div', {
            key: 'tk-' + tr.track, className: 'mx-trk2',
            title: '点开看这条轨道的明细（' + n + ' 条）',
            onClick: () => { set({ view: 'tree' }) },
          },
          h('div', { className: 'mx-trk2-h' },
            h('i', { className: 'mx-dot', style: { '--c': c } }),
            h('span', null, tr.name || tr.track),
            tr.level3_total ? h('span', { className: 'mx-l3b' }, '三级 ' + tr.level3_total) : null,
            h('span', { className: 'mx-trk2-n' }, h('b', null, String(n)), ' 条 · ' + (tr.pct || 0) + '%')),
          h('div', { className: 'mx-grid' }, sq))
        })

        const colCards = cols.map((c2) => {
          const st = String(c2.status || 'ok')
          const label = { ok: '正常', empty: '（空）', missing: '读不到', error: '错误' }[st] || st
          const at = String(c2.measured_at || c2.last_updated || '').slice(0, 10)
          return h('div', {
            key: 'col-' + c2.col, className: 'mx-col2', title: '点开看这一列的明细',
            onClick: () => { try { openList(c2.col) } catch (e) { /* 忽略：交互失败不影响渲染 */ } },
          },
          h('div', { className: 'mx-col2-h' },
            h('span', null, String(c2.col)),
            h('i', { className: 'mx-lamp ' + st })),
          h('div', { className: 'mx-col2-v' }, st === 'empty' ? '0' : String(c2.count == null ? '—' : c2.count)),
          h('div', { className: 'mx-col2-s' }, label + (at ? '　' + at : '')))
        })

        const relay = h('div', { className: 'mx-relay' },
          h('div', { className: 'mx-relay-h' }, '接力状态', h('span', { className: 'mx-tag' }, '上次压缩')),
          h('div', { className: 'mx-relay-b' },
            h('span', { className: 'mx-k2' }, '上次压缩'),
            h('span', null, String(hp.last_compaction_line || lc.head || '（暂无压缩记录）').slice(0, 150)),
            h('span', { className: 'mx-k2' }, '自上次打开'),
            h('span', null, '新增 ' + added + ' 条')),
          h('div', { className: 'mx-relay-l' }, h('span', { className: 'mx-k2' }, '阶段'), String(hp.phase || hp.stage || '—')),
          h('div', { className: 'mx-relay-l' }, h('span', { className: 'mx-k2' }, '下一步'), String(hp.next_action || hp.next || '—')),
          h('div', { className: 'mx-relay-l' }, h('span', { className: 'mx-k2' }, '回滚点'), String(hp.rollback || '—')))

        // EMM 工程卡（2026-12-04）：ECM 之外的那批工程（含 ComfyUI 绘图）—— 点开看任务行
        const emm = d.emm || {}
        const emmProjects = Array.isArray(emm.projects) ? emm.projects.slice() : []
        emmProjects.sort((a, b2) => (b2.units || 0) - (a.units || 0))
        const emmCard = h('div', { className: 'mx-card', style: { marginTop: '10px' } },
          h('div', { className: 'mx-card-h' },
            h('b', null, '其他工程（EMM 矩阵 · ECM 之外）'),
            h('span', null, emm.ok === false
              ? '读不到'
              : emmProjects.length + ' 个 · ' + (emm.units_total || 0) + ' 条任务')),
          emm.ok === false
            ? h('div', { className: 'mx-empty' }, '读不到：' + String(emm.error || ''))
            : (emmProjects.length
              ? emmProjects.map((p) => h('div', {
                key: 'emm-' + String(p.id), className: 'mx-trk2',
                title: '点开看这个工程的任务行（' + String(p.id) + '）',
                onClick: () => openEmmProject(p.id),
              },
              h('div', { className: 'mx-trk2-h' },
                h('i', { className: 'mx-dot', style: { '--c': p.color || '#8fc2ff' } }),
                h('span', null, String(p.name || p.id)),
                String(p.id).indexOf('comfyui') >= 0
                  ? h('span', { className: 'mx-l3b' }, '绘图主工程') : null,
                h('span', { className: 'mx-trk2-n' }, h('b', null, String(p.units || 0)), ' 条'))))
              : h('div', { className: 'mx-empty' }, 'EMM 工程表为空')))

        return h('div', { className: 'mx-dash' },
          kpis,
          h('div', { className: 'mx-2col' },
            h('div', { className: 'mx-card' },
              h('div', { className: 'mx-card-h' }, h('b', null, '轨道分区（面积 = 规模）'),
                h('span', null, total + ' 条 · 点块看明细')),
              trkRows.length ? trkRows : h('div', { className: 'mx-empty' }, '读不到轨道数据')),
            h('div', { className: 'mx-card' },
              h('div', { className: 'mx-card-h' }, h('b', null, '六列探针'), h('span', null, '点卡看明细')),
              h('div', { className: 'mx-cols' }, colCards.length ? colCards : h('div', { className: 'mx-empty' }, '读不到列数据')))),
          emmCard,
          relay)
      }

      function PanelInner() {
        const s = useStore()
        if (!s.open) return null
        const onMask = (e) => { if (e.target === e.currentTarget) set({ open: false }) }
        const title = s.view === 'detail' && s.detail ? String(s.detail.title || '') : t('panel.title')
        const body = s.view === 'detail'
          ? (s.detail && s.detail.kind === 'session'
            ? SessionDetail(s.detail)
            : (s.detail && s.detail.kind === 'delta'
              ? DeltaDetail(s.detail)
              : (s.detail && s.detail.kind === 'emm'
                ? EmmDetail(s.detail)
                : ListDetail(s.detail || {}, s))))
          : (s.view === 'tree' ? h('div', null, TrackView(s), TreeView(s)) : DashView(s))
        return h('div', { className: 'mx-mask', onClick: onMask },
          h('div', {
            className: 'mx-panel',
            role: 'dialog',
            'aria-modal': 'false',
            'aria-label': t('panel.title'),
          },
          h('div', { className: 'mx-phead' },
            s.view === 'detail'
              ? h('button', { type: 'button', className: 'mx-btn', onClick: () => set({ view: 'tree', detail: null }) }, '← ' + t('panel.back'))
              : null,
            h('div', { className: 'mx-grow' },
              h('div', { className: 'mx-title' }, title),
              h('div', { className: 'mx-sub' }, t('panel.sub'))),
            s.view === 'detail' ? null : h('div', { className: 'mx-vw' },
              h('button', {
                type: 'button',
                className: 'mx-btn' + (s.view === 'tree' ? '' : ' active'),
                onClick: () => set({ view: 'dash' }),
              }, '看板'),
              h('button', {
                type: 'button',
                className: 'mx-btn' + (s.view === 'tree' ? ' active' : ''),
                onClick: () => set({ view: 'tree' }),
              }, '明细树')),
            h('button', { type: 'button', className: 'mx-btn', onClick: () => loadOverview(), disabled: s.loading }, t('panel.refresh')),
            h('button', {
              type: 'button', className: 'mx-x', 'aria-label': t('panel.close'), title: t('panel.close'),
              onClick: () => set({ open: false }),
            }, '×')),
          (s.actions && s.actions.enabled)
            ? h('div', { className: 'mx-actbar' },
              h('span', { className: 'mx-actk' }, s.acting ? '执行中…' : '人工操作'),
              (s.actions.actions || []).map((a) => h('button', {
                key: 'act-' + a.id,
                type: 'button',
                className: 'mx-btn',
                title: (a.description || '') + ' · 最长等待 ' + Math.round((a.timeoutMs || 0) / 1000) + 's',
                disabled: Boolean(s.acting),
                onClick: () => runAction(a.id),
              }, a.label || a.id)),
              s.actionMsg
                ? h('div', { className: 'mx-actmsg' + (/^失败/.test(s.actionMsg) ? ' err' : ''), role: 'status' }, s.actionMsg)
                : null)
            : null,
          h('div', { className: 'mx-body' },
            s.error ? h('div', { className: 'mx-err', style: { marginBottom: '8px' } }, s.error) : null,
            body),
          h('div', { className: 'mx-note', style: { padding: '6px 14px 10px', borderTop: '1px solid var(--dsw-alias-border-l3,#3a3a3a)' } },
            t('panel.footnote'))))
      }

      class Boundary extends React.Component {
        constructor(props) {
          super(props)
          this.state = { err: '' }
        }

        static getDerivedStateFromError(e) {
          return { err: String((e && e.message) || e) }
        }

        render() {
          if (this.state.err) {
            return h('div', { className: 'mx-empty' }, '面板渲染失败（只影响本面板，不影响会话）：' + this.state.err)
          }
          return this.props.children
        }
      }

      function Panel() {
        const s = useStore()
        React.useEffect(() => {
          if (!s.open) return undefined
          loadOverview()
          loadActions()
          const onKey = (e) => { if (e.key === 'Escape') set({ open: false }) }
          try { document.addEventListener('keydown', onKey) } catch (e) { /* 无 document 时跳过 */ }
          return () => {
            try { document.removeEventListener('keydown', onKey) } catch (e) { /* ignore */ }
          }
        }, [s.open])
        if (!s.open) return null
        return h(Boundary, null, h(PanelInner, null))
      }

      /** 会话头右上角的入口按钮（conversation.session.header.utilities，order -10）；只做开关，不加载数据。 */
      function EntryButton(props) {
        const s = useStore()
        const svg = h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': 'true', style: { display: 'block', flex: 'none' } },
          h('rect', { x: 1.5, y: 1.5, width: 5.5, height: 5.5, rx: 1.2, fill: 'currentColor', opacity: 0.9 }),
          h('rect', { x: 9, y: 1.5, width: 5.5, height: 5.5, rx: 1.2, fill: 'currentColor', opacity: 0.55 }),
          h('rect', { x: 1.5, y: 9, width: 5.5, height: 5.5, rx: 1.2, fill: 'currentColor', opacity: 0.55 }),
          h('rect', { x: 9, y: 9, width: 5.5, height: 5.5, rx: 1.2, fill: 'currentColor', opacity: 0.3 }))
        return h('button', {
          type: 'button',
          className: 'mx-head',
          title: t('entry.title'),
          'aria-label': t('entry.title'),
          'aria-expanded': s.open ? 'true' : 'false',
          onClick: () => set({ open: !s.open }),
        }, svg, h('span', null, t('entry.label')))
      }

      function apply(ctx) {
        if (!React || typeof React.createElement !== 'function') return
        let slots = null
        try { slots = ctx && ctx.slots } catch (e) { slots = null }
        if (!slots) return

        // 样式：插一个 <style>，随插件卸载一起移除
        try {
          ctx.effect(() => {
            const el = document.createElement('style')
            el.id = STYLE_ID
            el.textContent = CSS
            document.head.appendChild(el)
            return () => { try { el.remove() } catch (e) { /* ignore */ } }
          }, 'matrix-ui:style')
        } catch (e) { /* 样式失败不影响结构，只是难看 */ }

        // 文案：locale 服务在就注册字典并优先用它；不在就一直是中文
        try {
          const loc = typeof ctx.get === 'function' ? ctx.get('locale') : null
          if (loc && typeof loc.register === 'function') {
            ctx.effect(() => loc.register(NS, { zh: ZH, en: EN }), 'matrix-ui:locale')
            if (typeof loc.bind === 'function') {
              const bound = loc.bind(NS)
              if (typeof bound === 'function') {
                dict = new Proxy(ZH, {
                  get(target, key) {
                    try {
                      const v = bound(key)
                      if (typeof v === 'string' && v && v !== key) return v
                    } catch (e) { /* 查不到就用中文 */ }
                    return target[key]
                  },
                })
              }
            }
          }
        } catch (e) { dict = ZH }

        // ① 入口：会话头右上角动作（conversation.session.header.utilities，list / session）。
        //    order -10 排在 schedule-catalog(-5，那个钟图标) 左边 —— 2026-12-02 主人指定位置。
        //    只加成，不注册 `sidebar` 本体，也不覆盖任何已有座位（prompt-desk 的 30 不动）。
        try {
          slots.inject('conversation.session.header.utilities', () => slots.register({
            name: 'conversation.session.header.utilities',
            id: 'matrix-ui-entry',
            order: -10,
            label: t('entry.title'),
          }, EntryButton))
        } catch (e) { /* 座位不在就安静不显示，不抛到会话 */ }

        // ② 面板：frame 级浮动层（list / root，order 901，避开 skill-dispatch 的 900）
        try {
          slots.inject('shell.overlay', () => slots.register({
            name: 'shell.overlay',
            id: 'matrix-ui-panel',
            order: 901,
          }, Panel))
        } catch (e) { /* 同上 */ }
      }

      // 给自检脚本用的导出面（不属于插件 API，业务代码别引用）
      exports.__internals = {
        computeDelta,
        statusOf,
        statusCounts,
        hueOf,
        colColor,
        STATUS_ORDER,
        css: CSS,
        // 渲染入口（无 hooks，可在没有 DOM 的测试里直接跑树）
        renderTree: (s) => TreeView(s),
        renderTracks: (s) => TrackView(s),
        renderDetail: (d) => (d && d.kind === 'delta' ? DeltaDetail(d) : (d && d.kind === 'session' ? SessionDetail(d) : ListDetail(d || {}, {}))),
      }
      exports.inject = ['slots']
      exports.name = 'dsh-ecm-bundle'
      exports.apply = apply
      return module.exports
    },
  })
}
