// dsh-ecm-writer —— L2S-5：session/event → ECM 会话流（append-only）
//
// 为什么单独一个插件，而不是塞进 skill-dispatch：
//   解耦工程正在治的病就是「一个文件兼多职」。注入（读）和事件写（写）方向相反、
//   生命周期不同，混在一起就是我们自己批判的多功能融合体。
//
// 三条硬约束（来自 08-续接与上下文/17 号文 §6）：
//   ① 写入不阻塞：事件回调里只做内存记账 + 入队；落盘走异步 + 定时/批量 flush。
//   ② 断线可恢复：append-only JSONL；重启只追加，不回抄历史，不重写已存在行。
//   ③ 真实 session_id：文件名/目录名就是 session.id，不再出现 "unassigned"。
//
// 刻意不做什么：
//   - 不存对话正文（只存长度/计数/工具名），避免把用户内容抄进工程记录。
//   - 不写账本（change-units.csv）。账本是唯一真源，ECM 只是它的投影 + 会话流。
//   - 不注册工具、不注册路由（v0 只做观察者），避免扩大工具面。

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { dshHome, resolveEcmRoot } from '../../../shared/ecm-config.js'

export const name = 'ecm-writer'

/** 默认根：ECM_ROOT > $DSH_HOME/ecm（DSH_HOME 缺省 ~/.dsh） */
const DEFAULT_ROOT = resolveEcmRoot()
/** 默认落点：ECM 存储层的 sessions 分支 */
export const DEFAULT_DATA_DIR = path.join(DEFAULT_ROOT, '10-上下文矩阵', 'sessions')

// ── 排除索引 ───────────────────────────────────────────────────
// 哪些会话不进 ECM 由使用者在 ecm.config.json 的 exclude 段配置
// （tools/ecm-exclude-sync.py 生成 _exclude-sessions.json）；本插件只读这一份。
export const DEFAULT_EXCLUDE_JSON = path.join(DEFAULT_ROOT, '10-上下文矩阵', '_exclude-sessions.json')
const EXCLUDE_RECHECK_MS = 30000   // 索引 mtime 的复检间隔，避免每个事件都 stat

// ── 车道闸 ─────────────────────────────────────────────────────
// 规则：
//   命中 DENY 前缀 → 一个字节都不写；
//   cwd 认不出来   → **只打标不拒**（记 lane_unknown，便于发现真工程会话被误挡）。
// 默认只挡 DSH 自己的内部目录（$DSH_HOME/profiles、$DSH_HOME/sessions）；
// 要挡别的目录用插件配置的 `denyCwd: [...]`（传了就以你的为准，见 apply）。
export const DEFAULT_DENY_CWD = [
  path.join(dshHome(), 'profiles'),
  path.join(dshHome(), 'sessions'),
]

/** 统一 cwd 形态用于前缀比较：小写、反斜杠、去尾斜杠 */
function normCwd(p) {
  return String(p || '').toLowerCase().replace(/\//g, '\\').replace(/\\+$/, '')
}

// ── P2-a：压缩摘要入 ECM ──────────────────────────────────────────
// 实测（2026-12-02）：compaction/summary 事件带 summary[0].text（8–10k 字）。
// 68 次压缩 × 10k 字 ≈ 60 万字符，不能全存 → 全文只留最近 COMPACT_KEEP_FULL 条，
// 更早的只留元数据 + 摘要哈希（仍可定位、可核对，但不占体积）。
const COMPACT_KEEP_FULL = 3
const COMPACT_FILE = 'compactions.jsonl'
const MAX_SUMMARY_CHARS = 40000     // 单条摘要上限，防异常 payload 撑爆
const HEAD_CHARS = 120              // 给 M-ctx / _current 用的头部摘要

const FLUSH_MS = 1500          // 定时 flush
const FLUSH_ROWS = 64          // 攒够这么多行立刻 flush
const ROTATE_ROWS = 20000      // 单文件上限，超过就开新分片
const MAX_BRIEF = 64           // 摘要字段长度上限
const MAX_RETRY = 3            // 落盘失败的重试次数
const CURRENT_FILE = '_current.json'

// ── 轮次表（第 3 层）：每轮一行，只记结构、不记正文 ────────────────
// 起因（2026-12-02 主人定）：压缩后不该指望"事后找回"，应该在压缩前就记下。
// 但实测事件流是骨架（brief 全是 len=N / 工具名#id / ok / keys=字段名），
// 语义不进流。所以补一层"轮次单元"：输入半（用户几条/多少字）+ 交付半
// （工具几次/失败几次/改了哪些文件/交付了哪些文件/结束原因）。
// 硬约束：**不复制任何正文**，只记计数、路径、时长、结束原因。
const TURN_FILE = 'turns.jsonl'
const TURN_MAX_FILES = 40      // 单轮最多记多少条路径，防异常撑爆
const TURN_KEEP = 5000         // 单会话轮次行上限

/** 事件 -> 计数桶（未知类型落 other，绝不丢） */
const BUCKET = {
  'turn/start': 'turns',
  'turn/end': 'turns_done',
  'tool/call': 'tool_calls',
  'tool/result': 'tool_results',
  'user/message': 'user_messages',
  'assistant/message': 'assistant_messages',
  'system/message': 'system_messages',
  'step/start': 'steps',
  'step/end': 'steps_done',
  'job/registered': 'jobs_started',
  'job/settled': 'jobs_settled',
}

/**
 * 纯噪声事件：只计数、不入流。
 * 2026-12-02 实测本机事件流：每步都有一条 session-log-deepseek/delivery-accepted，
 * 它只是持久化 ACK，对工程上下文没有信息量；全存会让会话流一半是 ACK。
 */
const SKIP = new Set(['session-log-deepseek/delivery-accepted'])

function nowIso() {
  return new Date().toISOString()
}

function clip(v, n = MAX_BRIEF) {
  const s = typeof v === 'string' ? v : (v == null ? '' : String(v))
  return s.length > n ? s.slice(0, n) : s
}

// ── 会话标题清洗（2026-12-02）──────────────────────────────────────
// 标题来自 `session/title` 事件，可能是用户或轻量模型写的 Markdown（实测出现过
// `你是**独立核验员**，只做一件`），矩阵面板直接展示就会露出 **。写入前统一清洗：
//   ① 去掉星号、井号、反引号、方括号这五种 Markdown 标记字符（**不**用空格顶替，
//      免得中文里多出怪空格）；
//   ② 连续空白（含换行/制表）压成一个空格，再 trim；
//   ③ 超过 TITLE_MAX 字截断加 `…`；清洗后为空就返回 ''（矩阵里就写 ''，不写「(无标题)」假值）。
const TITLE_MAX = 24
function cleanTitle(v) {
  const s = typeof v === 'string' ? v : (v == null ? '' : String(v))
  if (!s) return ''
  const t = s.replace(/[*#`\[\]]/g, '').replace(/\s+/g, ' ').trim()
  if (!t) return ''
  return t.length > TITLE_MAX ? t.slice(0, TITLE_MAX) + '…' : t
}

/** 正文长度（只取长度，不留文本）：兼容 text / parts / content / message.content 四种形态 */
function textLenOf(d) {
  if (!d || typeof d !== 'object') return 0
  if (typeof d.text === 'string') return d.text.length
  const parts = d.parts || d.content || (d.message && d.message.content)
  if (Array.isArray(parts)) {
    let n = 0
    for (const p of parts) {
      if (typeof p === 'string') n += p.length
      else if (p && typeof p.text === 'string') n += p.text.length
      else if (p && typeof p.content === 'string') n += p.content.length
    }
    return n
  }
  if (typeof d.content === 'string') return d.content.length
  if (d.message && typeof d.message.text === 'string') return d.message.text.length
  return 0
}

/** 未知事件只记「有哪些字段名」，供以后补映射；绝不记值 */
function keysOf(d) {
  if (!d || typeof d !== 'object') return ''
  const ks = Object.keys(d)
  return ks.length ? `keys=${ks.slice(0, 6).join(',')}` : ''
}

/** 从事件里抠出"一句话摘要"：只留结构信息，不留正文 */
function briefOf(event) {
  const d = (event && event.data) || {}
  switch (event && event.type) {
    case 'tool/call': {
      const nm = (d.exec && d.exec.name) || d.name || d.tool || ''
      const id = (d.exec && d.exec.id) || d.id || d.callId || ''
      return clip(id ? `${nm}#${id}` : nm)
    }
    case 'tool/result': {
      // 实测（2026-12-02）：本机真实结构是 data.message.isError / data.message.content，
      // 老代码只读 data.ok / error / failure → 本会话 412 条结果**全被记成 ok**。
      // 现在统一走 resultIsError()，isError 优先、老字段兜底。
      return resultIsError(d) ? 'fail' : 'ok'
    }
    case 'user/message':
    case 'assistant/message':
    case 'system/message':
      return `len=${textLenOf(d)}`
    case 'compaction/start':
    case 'compaction/end':
      return clip(d.reason || '')
    default:
      return keysOf(d)
  }
}

/** compaction 事件里的摘要正文：string / [{type,text}] / {text} 三种形态都吃 */
function summaryTextOf(data) {
  const s = data && data.summary
  if (typeof s === 'string') return s
  if (Array.isArray(s)) {
    let out = ''
    for (const p of s) {
      if (typeof p === 'string') out += p
      else if (p && typeof p.text === 'string') out += p.text
    }
    return out
  }
  if (s && typeof s.text === 'string') return s.text
  return ''
}

/** 头部摘要：压成单行、去 Markdown 标题符，给注入层当指针用（不是语义总结） */
function headOf(text, n = HEAD_CHARS) {
  const one = String(text || '')
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.replace(/^[#>\s*-]+/, '').trim())
    .filter(Boolean)
    .join(' · ')
  return one.length > n ? one.slice(0, n) + '…' : one
}

function sha8(text) {
  try {
    return createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 8)
  } catch {
    return ''
  }
}

/**
 * 从 tool/call 的 arguments（JSON 字符串）里取目标路径。
 * 只取路径，不取正文——路径是结构化事实，不是内容。
 */
function argPath(args) {
  if (typeof args !== 'string' || !args) return ''
  try {
    const o = JSON.parse(args)
    const p = (o && (o.file_path || o.path)) || ''
    return typeof p === 'string' ? p.slice(0, 200) : ''
  } catch {
    return ''
  }
}

/** 工具结果是否算失败（本机真实字段是 message.isError；老字段兜底） */
function resultIsError(d) {
  const msg = (d && d.message) || {}
  return msg.isError === true || !!(d && (d.error || d.failure || d.ok === false))
}

/**
 * 一条 compaction 记录（P2-a）：摘要 + 元数据；summary 会被保留策略裁剪
 * extra.turnFromWriter：实测 harness 在 compaction 事件里给 turn=None，
 *   所以退回 writer 自己的轮次计数，别让这个字段永远空着。
 * extra.started_at / extra.duration_ms：由 start 与 summary 两个事件的时间差算出。
 */
function compactionRowOf(event, extra = {}) {
  const d = (event && event.data) || {}
  const text = summaryTextOf(d).slice(0, MAX_SUMMARY_CHARS)
  const usage = d.usage || {}
  const range = d.shadowedRange || {}
  const row = {
    at: nowIso(),
    type: event.type,
    seq: typeof event.seq === 'number' ? event.seq : null,
    compaction_id: clip(d.compactionId, 40),
    turn: typeof d.turn === 'number'
      ? d.turn
      : (typeof extra.turnFromWriter === 'number' ? extra.turnFromWriter : null),
    summary_chars: text.length,
    summary_hash: sha8(text),
    head: headOf(text),
    shadowed_tokens: typeof d.shadowedTokenCount === 'number' ? d.shadowedTokenCount : null,
    shadowed_from: typeof range.start === 'number' ? range.start : null,
    shadowed_to: typeof range.end === 'number' ? range.end : null,
    input_tokens: typeof usage.inputTokens === 'number' ? usage.inputTokens : null,
    total_tokens: typeof usage.totalTokens === 'number' ? usage.totalTokens : null,
    model: clip(d.model, 40) || '',
    provider: clip(d.provider, 40) || '',
    error: clip(d.error, 120) || '',
  }
  if (extra.started_at !== undefined) row.started_at = extra.started_at
  if (typeof extra.duration_ms === 'number') row.duration_ms = extra.duration_ms
  if (text) row.summary = text
  return row
}

function emptyStat(sid) {
  return {
    session_id: sid,
    cwd: '',
    title: '',
    created_at: nowIso(),
    updated_at: nowIso(),
    events: 0,
    turns: 0,
    turns_done: 0,
    tool_calls: 0,
    tool_results: 0,
    user_messages: 0,
    assistant_messages: 0,
    system_messages: 0,
    steps: 0,
    steps_done: 0,
    jobs_started: 0,
    jobs_settled: 0,
    compactions: 0,
    other: 0,
    skipped: 0,
    first_seq: null,
    last_seq: null,
    shard: 1,
    shard_rows: 0,
    write_errors: 0,
    // ── 重启恢复用（2026-12-02 实测踩坑）──────────────────────────
    // loadStat() 只恢复 emptyStat() 里列过的键。这两个字段原来是
    // 运行时动态挂上去的，不在 base 里 → 重启后读不回来，而且下一次
    // flush 会把它们从 index.json / _current.json 里**抹掉**。
    // 结果：压缩摘要指针每次重启都丢，注入里那行「上次压缩」跟着消失。
    // 所以必须在这里声明，让它们成为"可恢复状态"的一部分。
    last_compaction: null,
    compaction_rows: 0,
    compaction_errors: 0,
    turn_errors: 0,
    // cwd 来源（审计用）：'' = 没拿到；'session' = 会话自带；'service' = 向 workingDirectory 服务要的
    cwd_source: '',
    // 拿不到 cwd 时记录"为什么"（只记一次）：{service:'yes/no', ret/error/sessionCwd}
    cwd_diag: null,
    // 会话来历（契约 SessionHeader）：子智能体会话用于在 UI 里挂到父会话下
    origin: '',
    parent_session: '',
  }
}

class EcmWriter {
  constructor(options = {}) {
    this.dataDir = options.dataDir || DEFAULT_DATA_DIR
    this.flushMs = Number.isFinite(options.flushMs) ? options.flushMs : FLUSH_MS
    this.flushRows = Number.isFinite(options.flushRows) ? options.flushRows : FLUSH_ROWS
    this.logger = options.logger || null
    this.stats = new Map()   // sid -> stat
    this.queue = []          // [{sid, row}] 普通事件
    this.compactions = []    // [{sid, row}] 压缩摘要（P2-a）
    this.compactPending = new Map() // compactionId -> {at, ms, hasSummary}（合并 start/end 用）
    this.turns = []          // [{sid, row}] 轮次表（第 3 层）
    this.turnAcc = new Map() // sid -> 轮次累加器
    // 排除索引：未显式配置时按 dataDir 反推同根的 10-上下文矩阵/_exclude-sessions.json
    // （标准布局 <root>/10-上下文矩阵/sessions → <root>/10-上下文矩阵/_exclude-sessions.json）
    const explicitExclude = options.excludePath !== undefined && options.excludePath !== null && options.excludePath !== ''
    this.excludePath = explicitExclude
      ? options.excludePath
      : path.join(path.resolve(this.dataDir), '..', '..', '..', '10-上下文矩阵', '_exclude-sessions.json')
    // 2026-12-04 车道闸：按 cwd 前缀拦截（与 id 名单是**两道闸**，id 只留作兜底）
    this.denyCwd = (Array.isArray(options.denyCwd) ? options.denyCwd : DEFAULT_DENY_CWD).map(normCwd)
    this.laneDenied = new Set()       // 被车道闸拒掉的 sid（内存态，供自检读）
    this.laneSkipped = 0              // 拒掉的事件计数
    this.laneUnknown = 0              // cwd 认不出来而拒掉的次数（用来发现误挡）
    this.excludeIds = new Set()
    this.excludeLoaded = false
    this.excludeMtime = 0
    this.excludeCheckedAt = 0
    this.excludeUnknown = false
    this.excludeWarned = false
    this.excludedSkipped = 0
    // 可选取到的 host 服务（apply 里注入；拿不到就是 null，不影响其它功能）
    this.workingDirectory = options.workingDirectory || null
    this.timer = null
    this.closed = false
    this.flushScheduled = false
    this.writes = 0
    this.drops = 0
    this.lastError = null
  }

  warn(msg) {
    this.lastError = msg
    try {
      this.logger?.warn?.(`ecm-writer: ${msg}`)
    } catch {
      /* 日志也不能抛 */
    }
  }

  ensure(sid) {
    let st = this.stats.get(sid)
    if (st === undefined) {
      const seeded = this.loadStat(sid)
      st = seeded || emptyStat(sid)
      this.stats.set(sid, st)
    }
    return st
  }

  /**
   * 重启自愈：index.json 里缺 last_compaction 时，从 compactions.jsonl 反推。
   * 为什么要这条：老版 loadStat 只恢复 emptyStat 列过的键，把 last_compaction 弄丢了，
   * 而且下一次写盘会把它从盘上抹掉（2026-12-02 实测：两个文件都是 null，但摘要表还在）。
   * 磁盘上的唯一真相一直在 compactions.jsonl 里 —— 那就从那里重建，不要求人工补。
   */
  lastCompactionFromDisk(sid) {
    try {
      const file = path.join(this.dataDir, sid, COMPACT_FILE)
      if (!fs.existsSync(file)) return null
      let best = null
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        const s = line.trim()
        if (!s) continue
        let r
        try {
          r = JSON.parse(s)
        } catch {
          continue
        }
        if (!r || !r.head) continue
        if (!best || (r.seq ?? 0) >= (best.seq ?? 0)) best = r
      }
      if (!best) return null
      return {
        at: best.at,
        seq: best.seq,
        compaction_id: best.compaction_id,
        summary_chars: best.summary_chars,
        shadowed_tokens: best.shadowed_tokens,
        head: best.head,
      }
    } catch (e) {
      this.warn(`lastCompactionFromDisk(${sid}) 失败: ${e && e.message}`)
      return null
    }
  }

  /** 重启恢复：读回盘上 index.json，接上计数与分片号（只读，不改盘） */
  loadStat(sid) {
    try {
      const p = path.join(this.dataDir, sid, 'index.json')
      if (!fs.existsSync(p)) return null
      const old = JSON.parse(fs.readFileSync(p, 'utf8'))
      const base = emptyStat(sid)
      for (const k of Object.keys(base)) {
        if (k in old && old[k] !== undefined) base[k] = old[k]
      }
      // 自愈：指针丢了就从摘要表重建（否则重启后「上次压缩」那行永远回不来）
      if (!base.last_compaction) {
        const healed = this.lastCompactionFromDisk(sid)
        if (healed) base.last_compaction = healed
      }
      base.updated_at = nowIso()
      return base
    } catch (e) {
      this.warn(`loadStat(${sid}) 失败: ${e && e.message}`)
      return null
    }
  }

  /** 矩阵里已有记录的会话 id（只认含 index.json 的目录） */
  knownSessionIds() {
    const out = []
    try {
      for (const ent of fs.readdirSync(this.dataDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue
        try {
          if (!fs.existsSync(path.join(this.dataDir, ent.name, 'index.json'))) continue
        } catch {
          continue
        }
        out.push(ent.name)
      }
    } catch (e) {
      this.warn(`knownSessionIds 失败: ${e && e.message}`)
    }
    return out
  }

  /** 只把这个会话的 index.json 落盘（不碰 _current.json：指针不该被标题回填扰动） */
  async writeIndex(sid) {
    const st = this.stats.get(sid)
    if (!st) return false
    const { _retry, ...clean } = st
    const dir = path.join(this.dataDir, sid)
    await fsp.mkdir(dir, { recursive: true })
    await this.writeJsonAtomic(path.join(dir, 'index.json'), clean)
    return true
  }

  /**
   * 回填会话标题（2026-12-02）。
   *
   * 为什么必须回填：标题只存在于 `session/title` 事件里；重启后**老会话不会重发**该事件，
   * 只靠 onEvent 的话，矩阵里已有的那批记录会永远空着（实测 11/11 全空）。
   * 所以启动时向 `sessionQuery` 服务要一次「每个会话的最新标题」：
   *   · live 优先，没有 live 就读持久化日志（契约：readTitle/readTitleSnapshots）；
   *   · 标题快照形状 = SessionTitleSnapshot { title, messageSeqs, source, eventSeq, updatedAt }。
   *
   * 取不到就留空：单条 rejected / 没有标题 / 服务方法缺失，都只跳过，绝不抛、绝不阻塞。
   * @returns {Promise<number>} 真正写进 index.json 的会话数
   */
  async backfillTitles(query) {
    if (this.closed || !query) return 0
    const ids = this.knownSessionIds()
    if (!ids.length) return 0

    let results = []
    try {
      if (typeof query.readTitleSnapshots === 'function') {
        results = await query.readTitleSnapshots(ids)
      } else if (typeof query.readTitle === 'function') {
        // 老版本没有批量方法：逐个要，单条失败不影响其它会话
        for (const id of ids) {
          try {
            const snap = await query.readTitle(id)
            results.push({ sessionId: id, status: 'fulfilled', value: { title: snap } })
          } catch (reason) {
            results.push({ sessionId: id, status: 'rejected', reason })
          }
        }
      } else {
        return 0
      }
    } catch (e) {
      this.warn(`标题回填读取失败: ${e && e.message}`)
      // -1 = 读失败（可重试）；0 = 没有可回填的标题（正常结束）
      return -1
    }

    let written = 0
    for (const r of Array.isArray(results) ? results : []) {
      try {
        if (!r || r.status !== 'fulfilled') continue
        const snap = r.value && r.value.title
        const title = snap && typeof snap.title === 'string' ? snap.title : ''
        if (!title) continue
        const sid = String(r.sessionId || '')
        if (!sid) continue
        // 2026-12-03 修：标题回填原先直接 ensure→writeIndex，**没走排除检查**，
        // 于是重启后把已经清掉的 QQ/桌宠会话 index.json 又写回 ECM（实测 02:15:37
        // 两条被写回）。排除口径必须与事件通道同一条，不能两条路两个规矩。
        if (this.isExcluded(sid)) continue
        const st = this.ensure(sid)
        // 清洗口径与事件通道一致（去 Markdown 标记 / 合并空白 / 24 字截断）；
        // 清洗后为空也要写 ''，别把「只有标记的旧标题」留在盘上。
        const next = cleanTitle(title)
        if (st.title === next) continue
        st.title = next
        st.updated_at = nowIso()
        if (await this.writeIndex(sid)) written += 1
      } catch (e) {
        this.warn(`标题回填写盘失败: ${e && e.message}`)
      }
    }
    return written
  }

  /**
   * 读排除索引（QQ/桌宠会话名单）。30s 内不重复 stat；mtime 没变不重读。
   * 读不到时**照写**（宁可多收也不静默丢），只警告一次，并置 excludeUnknown。
   */
  refreshExclude() {
    const now = Date.now()
    if (this.excludeLoaded && now - this.excludeCheckedAt < EXCLUDE_RECHECK_MS) return
    this.excludeCheckedAt = now
    try {
      const m = fs.statSync(this.excludePath).mtimeMs
      if (this.excludeLoaded && m === this.excludeMtime) return
      const j = JSON.parse(fs.readFileSync(this.excludePath, 'utf8'))
      const ids = new Set()
      for (const x of Array.isArray(j.ids) ? j.ids : []) {
        if (typeof x !== 'string' || !x) continue
        ids.add(x)
        ids.add(x.startsWith('session-') ? x.slice(8) : `session-${x}`)
      }
      this.excludeIds = ids
      this.excludeMtime = m
      this.excludeLoaded = true
      this.excludeUnknown = !!j.unknown_sources
    } catch (e) {
      if (!this.excludeWarned) {
        this.excludeWarned = true
        this.warn(`排除索引读不到，按不过滤处理: ${this.excludePath} (${e && e.message})`)
      }
    }
  }

  /** 该会话是否属于 QQ 私聊/群聊/桌宠子模块（是则完全不写） */
  isExcluded(sid) {
    this.refreshExclude()
    return this.excludeIds.has(sid)
  }

  /**
   * cwd → 车道判定（2026-12-04 主人令）
   * @returns {'allow'|'deny'|'unknown'} deny/unknown 都不写
   */
  laneOf(cwd) {
    const c = normCwd(cwd)
    if (!c) return 'unknown'
    for (const p of this.denyCwd) if (c === p || c.startsWith(p + '\\')) return 'deny'
    return 'allow'
  }

  /** 事件入口：只做内存记账 + 入队，绝不落盘、绝不抛 */
  onEvent(session, event) {
    if (this.closed) return
    try {
      const sid = session && typeof session.id === 'string' ? session.id : ''
      if (!sid || !event || typeof event.type !== 'string') return

      // 排除项：不建目录、不落任何文件，连内存记账都不做
      if (this.isExcluded(sid)) {
        this.excludedSkipped += 1
        return
      }

      const st = this.ensure(sid)
      // cwd：会话自带的优先；没有就向 workingDirectory 服务要（契约：get(session) 读已提交目录、
      // 无文件 I/O）。两者都拿不到就留空并标 cwd_source=''，绝不猜一个路径出来。
      // 为什么需要它：23 号文的 UI 是「会话 → 工程 → 四列」，cwd 空了就归不了类。
      if (!st.cwd) {
        // 真实形状：cwd 在 SessionHeader 上（契约 SessionHeader { readonly cwd?: string }）。
        // 实测 2026-12-02：session.cwd 是 undefined —— 之前自验用 {id, cwd} 这种生产不存在的
        // 扁平形状，所以测试一直绿、生产一直空。扁平 cwd 只留作兼容兜底。
        const hdr = session && session.header
        const fromHeader = hdr && typeof hdr.cwd === 'string' ? hdr.cwd : ''
        const fromFlat = typeof session.cwd === 'string' ? session.cwd : ''
        const own = fromHeader || fromFlat
        if (own) {
          st.cwd = own
          st.cwd_source = fromHeader ? 'header' : 'session'
          st.cwd_diag = null   // 拿到了就把旧的失败诊断清掉，别留误导性残值
        } else if (this.workingDirectory && typeof this.workingDirectory.get === 'function') {
          try {
            const d = this.workingDirectory.get(session)
            if (typeof d === 'string' && d) {
              st.cwd = d
              st.cwd_source = 'service'
              st.cwd_diag = null
            } else if (!st.cwd_diag) {
              // 拿到了服务但没拿到字符串：把"到底返回了什么"记下来，别再靠猜
              st.cwd_diag = {
                service: 'yes',
                ret: typeof d === 'string' ? `str(${d.length})` : typeof d,
                header: hdr ? 'present' : 'none',
              }
            }
          } catch (e) {
            if (!st.cwd_diag) {
              st.cwd_diag = { service: 'yes', error: String((e && e.message) || e).slice(0, 120) }
            }
          }
        } else if (!st.cwd_diag) {
          // 服务没拿到：把 session 的真实形态记下来（下次照这个修）
          st.cwd_diag = {
            service: 'no',
            header: hdr ? 'present' : 'none',
            headerCwd: hdr
              ? (typeof hdr.cwd === 'string' ? `str(${hdr.cwd.length})` : typeof hdr.cwd)
              : 'no-header',
            sessionCwd: typeof session.cwd === 'string' ? `str(${session.cwd.length})` : typeof session.cwd,
          }
        }
      }
      // 注意：清理必须写在 if 块**外**。原来的清理在 if(!st.cwd) 里面，
      // 而 cwd 一旦有值这个块就不再执行 → 旧诊断永远留着（2026-12-02 实测踩到）。
      if (st.cwd && st.cwd_diag) st.cwd_diag = null

      // ── 车道闸（2026-12-04 主人令）────────────────────────────────
      // 放在 cwd 解析之后、计数与入队之前：被拒的会话**不计数、不入队、不落盘**。
      // 与 id 名单是两道闸：id 名单兜历史，cwd 前缀挡新会话（今天漏的那 4 个就是新会话）。
      // 边界（2026-12-04 实测后修正）：**只 deny 前缀才拒**；cwd 认不出来只打标不拒 ——
      // 因为测试 19.5 的既有契约是"cwd 拿不到也要建档、只记诊断"，且实测 QQ 会话都有 cwd。
      const lane = this.laneOf(st.cwd)
      if (lane === 'deny') {
        st.lane = 'deny'
        this.laneDenied.add(sid)
        this.laneSkipped += 1
        return
      }
      st.lane = lane

      // 标题（2026-12-02 实测载荷，见 test/self-test.mjs 第 21 组）：
      //   · SessionHeader **没有** title 字段 —— 运行时契约（SessionHeader 只到 agentPreset）
      //     与持久化 session 节点（12/12 个会话逐字段实测）都没有 title。
      //     所以下面 `session.title` 这一行实际取不到值，只作兼容兜底保留。
      //   · 真源是 **session/title 事件**：data = { title, messageSeqs, source }，
      //     source.kind = fallback（首句截断）| provider（轻量模型起名）| user（手动改名）。
      //   · 取不到就留空串，绝不抛 —— 矩阵允许没有标题的会话。
      //   · 写入前统一过 cleanTitle：去 Markdown 标记、合并空白、24 字截断（见文件上部）。
      if (typeof session.title === 'string' && session.title) st.title = cleanTitle(session.title)
      if (event.type === 'session/title') {
        const td = event.data
        if (td && typeof td.title === 'string' && td.title) st.title = cleanTitle(td.title)
      }

      // 子智能体会话可辨识（契约 SessionHeader.origin / parentSession）：
      // 实测 2026-12-02：一次核验子会话也被收了进来，平铺在工程会话旁就分不清谁是子谁是父。
      // 记下来后，UI 才能把它挂到父会话下面，而不是当成另一个工程会话。
      const hdrForOrigin = session.header
      if (hdrForOrigin) {
        if (!st.origin && typeof hdrForOrigin.origin === 'string' && hdrForOrigin.origin) {
          st.origin = clip(hdrForOrigin.origin, 20)
        }
        if (!st.parent_session && typeof hdrForOrigin.parentSession === 'string' && hdrForOrigin.parentSession) {
          st.parent_session = clip(hdrForOrigin.parentSession, 60)
        }
      }

      st.events += 1
      st.updated_at = nowIso()

      // 噪声事件只计数不入流（否则会话流一半是持久化 ACK）
      if (SKIP.has(event.type)) {
        st.skipped = (st.skipped || 0) + 1
        return
      }

      const bucket = BUCKET[event.type]
      if (bucket !== undefined) st[bucket] += 1
      else if (event.type.startsWith('compaction/')) st.compactions += 1
      else st.other += 1

      const seq = event.seq ?? event.data?.seq ?? null
      if (typeof seq === 'number') {
        if (st.first_seq === null) st.first_seq = seq
        st.last_seq = seq
      }

      // P2-a：一次压缩合并成一行（一事件一行会出 3 行空壳）
      if (event.type.startsWith('compaction/')) {
        try {
          this.trackCompaction(event, sid)
        } catch (e) {
          this.warn(`compaction 记录失败: ${e && e.message}`)
        }
      }

      // 第 3 层：轮次表（每轮一行，只记结构、不记正文）
      try {
        this.trackTurn(event, sid, st)
      } catch (e) {
        this.warn(`轮次记录失败: ${e && e.message}`)
      }

      this.queue.push({
        sid,
        row: { t: st.updated_at, type: event.type, seq: typeof seq === 'number' ? seq : null, brief: briefOf(event) },
      })
      if (this.queue.length >= this.flushRows) this.scheduleFlush()
    } catch (e) {
      // 事件回调里任何异常都不许冒泡到会话主循环
      this.warn(`onEvent 失败: ${e && e.message}`)
    }
  }

  scheduleFlush() {
    if (this.flushScheduled || this.closed) return
    this.flushScheduled = true
    setImmediate(() => {
      this.flushScheduled = false
      void this.flush()
    })
  }

  /** 落盘：按 sid 分组合并写；失败重排队，最多 MAX_RETRY 次 */
  async flush() {
    if (!this.queue.length && !this.compactions.length && !this.turns.length) return 0
    const batch = this.queue
    this.queue = []
    const bySid = new Map()
    for (const item of batch) {
      if (!bySid.has(item.sid)) bySid.set(item.sid, [])
      bySid.get(item.sid).push(item.row)
    }
    let ok = 0
    for (const [sid, rows] of bySid) {
      try {
        await this.writeSession(sid, rows)
        ok += rows.length
      } catch (e) {
        const st = this.stats.get(sid)
        const tries = (st && st._retry ? st._retry : 0) + 1
        if (st) {
          st._retry = tries
          st.write_errors = (st.write_errors || 0) + 1
        }
        this.warn(`flush(${sid}) 失败 第${tries}次: ${e && e.message}`)
        if (tries <= MAX_RETRY) {
          this.queue.unshift(...rows.map((row) => ({ sid, row })))
        } else {
          this.drops += rows.length
          if (st) st._retry = 0
          this.warn(`flush(${sid}) 放弃 ${rows.length} 行（超过 ${MAX_RETRY} 次）`)
        }
      }
    }
    // 第 3 层：轮次表落盘
    if (this.turns.length) {
      const tbat = this.turns
      this.turns = []
      const bySidT = new Map()
      for (const item of tbat) {
        if (!bySidT.has(item.sid)) bySidT.set(item.sid, [])
        bySidT.get(item.sid).push(item.row)
      }
      for (const [sid, rows] of bySidT) {
        try {
          await this.writeTurns(sid, rows)
        } catch (e) {
          const st = this.stats.get(sid)
          if (st) st.turn_errors = (st.turn_errors || 0) + 1
          this.warn(`writeTurns(${sid}) 失败: ${e && e.message}`)
        }
      }
    }
    // P2-a：压缩摘要落盘（与普通事件分开文件，保留策略只作用于这里）
    if (this.compactions.length) {
      const cbat = this.compactions
      this.compactions = []
      const bySidC = new Map()
      for (const item of cbat) {
        if (!bySidC.has(item.sid)) bySidC.set(item.sid, [])
        bySidC.get(item.sid).push(item.row)
      }
      for (const [sid, rows] of bySidC) {
        try {
          await this.writeCompactions(sid, rows)
        } catch (e) {
          const st = this.stats.get(sid)
          if (st) st.compaction_errors = (st.compaction_errors || 0) + 1
          this.warn(`writeCompactions(${sid}) 失败: ${e && e.message}`)
        }
      }
    }

    this.writes += 1
    return ok
  }

  /**
   * 第 3 层：轮次表（输入半 + 交付半，每轮一行）
   * 目的：压缩后不必"事后再找"——压缩前这一轮就已经落成一行事实。
   * 硬约束：不复制任何正文，只记计数、路径、时长、结束原因。
   */
  trackTurn(event, sid, st) {
    const d = (event && event.data) || {}
    const hasTurn = typeof d.turn === 'number'
    const ms = typeof event.time === 'number' ? event.time : Date.now()
    let a = this.turnAcc.get(sid)
    // 没有 turn 字段的事件（实测 job/registered、job/settled 就没有）必须沿用当前轮。
    // 老写法拿 st.turns 当兜底 → st.turns 与 harness 的 turn 是两套编号，
    // 每来一个 job 事件就凭空开出一个新轮次（实测把一轮拆成了 turn=15 与 turn=1951 两行）。
    const turn = hasTurn ? d.turn : (a ? a.turn : st.turns)

    // 新一轮：turn/start，或事件明确带了别的轮次号（上一轮没收 turn/end 也要收口）
    if (event.type === 'turn/start' || (hasTurn && (!a || a.turn !== turn))) {
      // 上一轮无论由哪种事件触发的换轮，都先收口 —— 否则它就被静默丢掉
      if (a) this.finishTurn(a, st)
      a = {
        sid,
        turn,
        started_at: nowIso(),
        started_ms: ms,
        ended_at: '',
        ended_ms: 0,
        end_reason: '',
        user_msgs: 0,
        user_chars: 0,
        assistant_msgs: 0,
        assistant_chars: 0,
        steps: 0,
        tools: 0,
        tools_fail: 0,
        by_tool: {},
        jobs_started: 0,
        jobs_settled: 0,
        files: new Set(),
        presented: new Set(),
      }
      this.turnAcc.set(sid, a)
      if (event.type === 'turn/start') return
    } else if (!a) {
      // 既不是开轮、又没有活跃轮次、事件本身也不带 turn → 它不在任何轮次里，丢弃。
      // 旧写法在这里拿 st.turns 凭空造一轮，实测产出一条全零的幽灵行（turn=16）。
      return
    }

    switch (event.type) {
      case 'user/message':
        a.user_msgs += 1
        a.user_chars += textLenOf(d)
        break
      case 'assistant/message':
        a.assistant_msgs += 1
        a.assistant_chars += textLenOf(d)
        break
      case 'step/start':
        a.steps += 1
        break
      case 'job/registered':
        a.jobs_started += 1
        break
      case 'job/settled':
        a.jobs_settled += 1
        break
      case 'tool/call': {
        a.tools += 1
        const nm = (d.exec && d.exec.name) || d.name || d.tool || '?'
        a.by_tool[nm] = (a.by_tool[nm] || 0) + 1
        if (nm === 'edit' || nm === 'write') {
          const p = argPath(d.arguments)
          if (p) a.files.add(p)
        }
        break
      }
      case 'tool/result':
        if (resultIsError(d)) a.tools_fail += 1
        break
      case 'deliverables/presented': {
        for (const f of Array.isArray(d.files) ? d.files : []) {
          if (f && typeof f.path === 'string' && f.path) a.presented.add(f.path.slice(0, 200))
        }
        break
      }
      case 'turn/end': {
        a.end_reason = (d.reason && d.reason.kind) || ''
        a.ended_at = nowIso()
        a.ended_ms = ms
        this.finishTurn(a, st)
        this.turnAcc.delete(sid)
        break
      }
      default:
        break
    }
  }

  finishTurn(a, st) {
    const took = (a.ended_ms || Date.now()) - a.started_ms
    this.turns.push({
      sid: a.sid,
      row: {
        session_id: a.sid,
        turn: a.turn,
        started_at: a.started_at,
        ended_at: a.ended_at || nowIso(),
        duration_ms: took > 0 ? took : 0,
        end_reason: a.end_reason || '',
        // 输入半：只有计数，没有正文（主人 2026-12-02 明确：不记 user_head）
        user_msgs: a.user_msgs,
        user_chars: a.user_chars,
        // 交付半
        assistant_msgs: a.assistant_msgs,
        assistant_chars: a.assistant_chars,
        steps: a.steps,
        tools: a.tools,
        tools_fail: a.tools_fail,
        by_tool: a.by_tool,
        jobs_started: a.jobs_started,
        jobs_settled: a.jobs_settled,
        files_changed: [...a.files].slice(0, TURN_MAX_FILES),
        presented: [...a.presented].slice(0, TURN_MAX_FILES),
      },
    })
    if (this.turns.length >= this.flushRows) this.scheduleFlush()
  }

  /** 写轮次表：读旧 + 追加 + 原子重写；超 TURN_KEEP 只留尾部 */
  async writeTurns(sid, rows) {
    const dir = path.join(this.dataDir, sid)
    await fsp.mkdir(dir, { recursive: true })
    const file = path.join(dir, TURN_FILE)
    let all = []
    try {
      const txt = await fsp.readFile(file, 'utf8')
      for (const line of txt.split('\n')) {
        const s = line.trim()
        if (!s) continue
        try {
          all.push(JSON.parse(s))
        } catch {
          /* 坏行跳过 */
        }
      }
    } catch {
      /* 首次 */
    }
    all.push(...rows)
    if (all.length > TURN_KEEP) all = all.slice(-TURN_KEEP)
    await this.writeJsonlAtomic(file, all)
    return all.length
  }

  writeTurnsSync(sid, rows) {
    try {
      const dir = path.join(this.dataDir, sid)
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, TURN_FILE)
      let all = []
      try {
        for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
          const s = line.trim()
          if (!s) continue
          try {
            all.push(JSON.parse(s))
          } catch {
            /* 坏行跳过 */
          }
        }
      } catch {
        /* 首次 */
      }
      all.push(...rows)
      if (all.length > TURN_KEEP) all = all.slice(-TURN_KEEP)
      const tmp = `${file}.tmp-${process.pid}`
      fs.writeFileSync(tmp, all.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
      fs.renameSync(tmp, file)
      return all.length
    } catch (e) {
      this.warn(`writeTurnsSync(${sid}) 失败: ${e && e.message}`)
      return 0
    }
  }

  /**
   * P2-a：把一次压缩合并成一行记录
   * 实测（2026-12-02，seq 162305/162307/162309）：start 与 end 只带 compactionId + 时间，
   * 正文只在 summary 里。所以按 compactionId 攒 start，等 summary 到了再落一行，
   * 顺带把 start→summary 的毫秒差记成 duration_ms。一次压缩一行，不是一事件一行。
   */
  trackCompaction(event, sid) {
    const d = (event && event.data) || {}
    const id = clip(d.compactionId, 40) || `no-id-${event.seq ?? 'x'}`
    const ms = typeof event.time === 'number' ? event.time : Date.now()
    const st = this.ensure(sid)
    const p = this.compactPending.get(id)

    if (event.type === 'compaction/start') {
      this.compactPending.set(id, { at: nowIso(), ms, hasSummary: false })
      return
    }

    if (event.type === 'compaction/summary') {
      const row = compactionRowOf(event, {
        turnFromWriter: st.turns,
        started_at: p ? p.at : null,
        duration_ms: p ? Math.max(0, ms - p.ms) : undefined,
      })
      this.compactions.push({ sid, row })
      if (p) p.hasSummary = true
      else this.compactPending.set(id, { at: nowIso(), ms, hasSummary: true })
      return
    }

    if (event.type === 'compaction/end') {
      // 有头无尾：跑到 end 却没拿到 summary = 这次压缩没产出，必须留痕。
      // 实测（该会话 29/98 次）：end 自带 error，如
      //   "summarization truncated at the token cap (incomplete checkpoint)"
      // 这是真正的原因，通用文案只做兜底，不许盖掉它。
      if (p && !p.hasSummary) {
        const row = compactionRowOf(event, {
          turnFromWriter: st.turns,
          started_at: p.at,
          duration_ms: Math.max(0, ms - p.ms),
        })
        row.type = 'compaction/failed'
        if (!row.error) row.error = 'end without summary'
        this.compactions.push({ sid, row })
      }
      this.compactPending.delete(id)
      return
    }

    // 其余 compaction/*（如 summary-error）：带 error 才入表，prune 之类不入表
    if (d.error) this.compactions.push({ sid, row: compactionRowOf(event, { turnFromWriter: st.turns }) })
  }

  /**
   * 写压缩摘要（P2-a）
   * 保留策略：按时间倒序，最近 COMPACT_KEEP_FULL 条留全文，更早的删掉 summary
   * 只留元数据 + summary_hash + head —— 仍然可核对，但不吃体积。
   */
  async writeCompactions(sid, rows) {
    const dir = path.join(this.dataDir, sid)
    await fsp.mkdir(dir, { recursive: true })
    const st = this.ensure(sid)
    const file = path.join(dir, COMPACT_FILE)

    let all = []
    try {
      const txt = await fsp.readFile(file, 'utf8')
      for (const line of txt.split('\n')) {
        const s = line.trim()
        if (!s) continue
        try {
          all.push(JSON.parse(s))
        } catch {
          /* 坏行跳过，不整表失效 */
        }
      }
    } catch {
      /* 文件不存在 = 第一次压缩 */
    }

    all.push(...rows)
    all.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))

    const total = all.length
    const trimmed = all.map((r, i) => {
      const keepFull = i >= total - COMPACT_KEEP_FULL
      if (keepFull) return r
      const { summary, ...rest } = r
      return { ...rest, summary: undefined, summary_dropped: true }
    })

    await this.writeJsonlAtomic(file, trimmed)

    const lastFull = [...trimmed].reverse().find((r) => r.summary) || trimmed[trimmed.length - 1] || null
    st.last_compaction = lastFull
      ? {
          at: lastFull.at,
          seq: lastFull.seq,
          compaction_id: lastFull.compaction_id,
          summary_chars: lastFull.summary_chars,
          shadowed_tokens: lastFull.shadowed_tokens,
          head: lastFull.head,
        }
      : null
    st.compaction_rows = trimmed.length

    const { _retry, ...clean } = st
    await this.writeJsonAtomic(path.join(dir, 'index.json'), clean)
    await this.writeCurrent(sid, clean)
  }

  async writeJsonlAtomic(p, rows) {
    const tmp = `${p}.tmp-${process.pid}`
    await fsp.writeFile(tmp, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
    await fsp.rename(tmp, p)
  }

  async writeSession(sid, rows) {
    const dir = path.join(this.dataDir, sid)
    await fsp.mkdir(dir, { recursive: true })
    const st = this.ensure(sid)

    let rest = rows
    while (rest.length) {
      const room = Math.max(1, ROTATE_ROWS - (st.shard_rows || 0))
      const slice = rest.slice(0, room)
      rest = rest.slice(room)
      const file = path.join(dir, `events.${st.shard}.jsonl`)
      const text = slice.map((r) => JSON.stringify(r)).join('\n') + '\n'
      await fsp.appendFile(file, text, 'utf8')
      st.shard_rows = (st.shard_rows || 0) + slice.length
      if (st.shard_rows >= ROTATE_ROWS) {
        st.shard = (st.shard || 1) + 1
        st.shard_rows = 0
      }
    }

    const { _retry, ...clean } = st
    await this.writeJsonAtomic(path.join(dir, 'index.json'), clean)
    await this.writeCurrent(sid, clean)
  }

  /**
   * 写 `_current.json`（全局「最近活跃会话」指针）。
   *
   * 2026-12-02 实测缺陷：任何会话 flush 都会覆盖这个指针。子智能体自己没有压缩记录，
   * 一次 flush 就把 `last_compaction` 写成 null —— 注入里的「上次压缩」那行随即消失，
   * 下一次别的会话 flush 又写回来。实测 16:47:20 被抹成 null，前后两轮时有时无。
   * 接力要素不允许闪断，所以指针有两个硬规矩：
   *
   *   ① 子智能体会话不写这个指针：它不是「当前工程会话」，覆盖了只会污染接力。
   *      契约来源 SessionHeader.origin / parentSession（见上面 header 采集处）。
   *   ② 同一个会话的 `last_compaction` 不许从有值退成 null：
   *      自己盘上有摘要就自愈回来（磁盘才是唯一真相），自愈不到才保留上一次的值。
   *
   * 注意：跨会话的「读到的是别的会话的压缩」不在这里解决 —— 那是注入侧缺 session 身份
   * 的问题，要等每会话 scoped 注入。这里只保证指针不被抹空。
   */
  async writeCurrent(sid, clean) {
    if (clean.origin === 'subagent' || clean.parent_session) return
    const p = path.join(this.dataDir, CURRENT_FILE)

    let prev = null
    try {
      prev = JSON.parse(fs.readFileSync(p, 'utf8'))
    } catch {
      /* 读不到就当没有上一版 */
    }

    let lc = clean.last_compaction || null
    if (!lc) lc = this.lastCompactionFromDisk(sid)
    if (!lc && prev && prev.session_id === sid && prev.last_compaction) {
      lc = prev.last_compaction
    }

    await this.writeJsonAtomic(p, {
      session_id: sid,
      updated_at: clean.updated_at,
      cwd: clean.cwd,
      title: clean.title,
      turns: clean.turns,
      tool_calls: clean.tool_calls,
      events: clean.events,
      shard: clean.shard,
      source: 'dsh-ecm-writer',
      last_compaction: lc,
    })
  }

  async writeJsonAtomic(p, obj) {
    const tmp = `${p}.tmp-${process.pid}`
    await fsp.writeFile(tmp, JSON.stringify(obj, null, 1) + '\n', 'utf8')
    await fsp.rename(tmp, p)
  }

  /**
   * 同步版压缩摘要写（close 用；逻辑与 writeCompactions 一致）
   * 卸载/退出时不能等 async，只能在退出路径上同步做完。
   */
  writeCompactionsSync(sid, rows) {
    const dir = path.join(this.dataDir, sid)
    fs.mkdirSync(dir, { recursive: true })
    const st = this.ensure(sid)
    const file = path.join(dir, COMPACT_FILE)
    let all = []
    try {
      const txt = fs.readFileSync(file, 'utf8')
      for (const line of txt.split('\n')) {
        const s = line.trim()
        if (!s) continue
        try {
          all.push(JSON.parse(s))
        } catch {
          /* 坏行跳过 */
        }
      }
    } catch {
      /* 首次 */
    }
    all.push(...rows)
    all.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
    const total = all.length
    const trimmed = all.map((r, i) => {
      if (i >= total - COMPACT_KEEP_FULL) return r
      const { summary, ...rest } = r
      return { ...rest, summary: undefined, summary_dropped: true }
    })
    fs.writeFileSync(file, trimmed.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
    const lastFull = [...trimmed].reverse().find((r) => r.summary) || trimmed[trimmed.length - 1] || null
    st.last_compaction = lastFull
      ? {
          at: lastFull.at,
          seq: lastFull.seq,
          compaction_id: lastFull.compaction_id,
          summary_chars: lastFull.summary_chars,
          shadowed_tokens: lastFull.shadowed_tokens,
          head: lastFull.head,
        }
      : null
    st.compaction_rows = trimmed.length
  }

  /** 进程退出/插件卸载：最后一次 flush（同步，允许慢一点） */
  close() {
    if (this.closed) return
    this.closed = true
    try {
      if (this.timer) clearInterval(this.timer)
      this.timer = null
    } catch {
      /* ignore */
    }
    const pendingCompactions = this.compactions
    this.compactions = []
    for (const { sid, row } of pendingCompactions) {
      try {
        this.writeCompactionsSync(sid, [row])
      } catch (e) {
        this.warn(`close 写压缩摘要(${sid}) 失败: ${e && e.message}`)
      }
    }
    // 未收口的轮次要落地（否则这一轮就丢了 —— 正是"压缩前没记下"的老问题）
    try {
      for (const [sid, a] of this.turnAcc) this.finishTurn(a, this.ensure(sid))
      this.turnAcc.clear()
    } catch (e) {
      this.warn(`close 收口轮次失败: ${e && e.message}`)
    }
    const pendingTurns = this.turns
    this.turns = []
    for (const { sid, row } of pendingTurns) {
      try {
        this.writeTurnsSync(sid, [row])
      } catch (e) {
        this.warn(`close 写轮次(${sid}) 失败: ${e && e.message}`)
      }
    }
    const pending = this.queue
    this.queue = []
    for (const { sid, row } of pending) {
      try {
        const dir = path.join(this.dataDir, sid)
        fs.mkdirSync(dir, { recursive: true })
        const st = this.ensure(sid)
        fs.appendFileSync(path.join(dir, `events.${st.shard}.jsonl`), JSON.stringify(row) + '\n', 'utf8')
        st.shard_rows = (st.shard_rows || 0) + 1
      } catch (e) {
        this.drops += 1
        this.warn(`close(${sid}) 失败: ${e && e.message}`)
      }
    }
    try {
      for (const [sid, st] of this.stats) {
        const { _retry, ...clean } = st
        const dir = path.join(this.dataDir, sid)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(clean, null, 1) + '\n', 'utf8')
      }
    } catch (e) {
      this.warn(`close 写 index 失败: ${e && e.message}`)
    }
  }

  summary() {
    return {
      data_dir: this.dataDir,
      sessions: this.stats.size,
      queued: this.queue.length,
      flushes: this.writes,
      drops: this.drops,
      last_error: this.lastError,
    }
  }
}

export function createWriter(options = {}) {
  const w = new EcmWriter(options)
  w.timer = setInterval(() => {
    void w.flush()
  }, w.flushMs)
  if (typeof w.timer.unref === 'function') w.timer.unref()   // 不阻止进程退出
  return w
}

/**
 * 插件入口。
 * 刻意不声明 inject：只订阅事件、不依赖任何服务方法；这样插件排序不会把它拖住。
 */
export function apply(ctx, config = {}) {
  const writer = createWriter({
    dataDir: config.dataDir,
    excludePath: config.excludePath,
    denyCwd: config.denyCwd,
    flushMs: config.flushMs,
    flushRows: config.flushRows,
    logger: ctx.logger,
  })

  // 可选地拿 workingDirectory 服务（契约：access.optional = ctx.get("workingDirectory")）。
  // 刻意仍不声明 inject：拿不到就退化成 cwd 留空，不拖住插件排序。
  try {
    const wd = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : null
    if (wd && typeof wd.get === 'function') writer.workingDirectory = wd
  } catch {
    /* 服务不可用：保持 null */
  }

  // 会话标题回填（2026-12-02）：SessionHeader 没有 title，真源是 session/title 事件；
  // 老会话在重启后不会重发该事件，所以向 sessionQuery 要一次「每个会话的最新标题」。
  // 插件刻意不声明 inject（不被服务排序拖住），所以这里用重试等服务上线：3s 一次、最多 40 次。
  // 读失败（持久化后端还没就绪）也会重试，不是一次失败就永久放弃。
  let titleBackfillDone = false
  let titleBackfillTries = 0
  const scheduleTitleBackfill = () => {
    if (titleBackfillDone || writer.closed) return
    titleBackfillTries += 1
    if (titleBackfillTries >= 40) return
    const t = setTimeout(tryBackfillTitles, 3000)
    if (typeof t.unref === 'function') t.unref()
  }
  const tryBackfillTitles = () => {
    if (titleBackfillDone || writer.closed) return
    let sq = null
    try {
      sq = typeof ctx.get === 'function' ? ctx.get('sessionQuery') : null
    } catch {
      sq = null
    }
    if (!sq) {
      scheduleTitleBackfill()
      return
    }
    void writer.backfillTitles(sq).then((n) => {
      if (n >= 0) {
        titleBackfillDone = true
        return
      }
      scheduleTitleBackfill()
    }).catch((e) => {
      writer.warn(`标题回填异常: ${e && e.message}`)
      scheduleTitleBackfill()
    })
  }
  tryBackfillTitles()

  // 只观察，不参与、不改事件
  const off = ctx.on('session/event', (session, event) => {
    writer.onEvent(session, event)
  })

  const dispose = () => {
    try {
      if (typeof off === 'function') off()
    } catch {
      /* ignore */
    }
    writer.close()
  }
  // ctx.effect 的回调返回 disposer：插件热卸载时也要把最后一次 flush 落地
  if (typeof ctx.effect === 'function') ctx.effect(() => dispose)
  else if (typeof ctx.on === 'function') ctx.on('dispose', dispose)

  if (typeof ctx.provide === 'function') ctx.provide('ecmWriter', writer)
  return writer
}

export { EcmWriter }
