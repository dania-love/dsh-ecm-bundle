/**
 * dsh-matrix-ui — Host half（只读数据侧）
 *
 * 只做一件事：把 `数据根` 下已经落盘的 ECM/EMM 产物读成 JSON，交给 Web 面板。
 * 一旦越界就不是这个插件了，所以三条纪律写进代码：
 *
 *   ① 只读：本模块不 import 任何写盘 API（无 writeFile / appendFile / mkdir / rm），
 *      也不执行任何脚本；数据源永远是别人算好的文件。
 *   ② 只给本机：所有路由只放行 loopback 请求，返回 403 给外部来源。
 *   ③ 坏只坏自己：任何一份数据读失败都降级成 { ok:false, error }，
 *      路由永远回 JSON，不抛给宿主、不阻塞会话。
 *
 * 数字口径：
 *   measured_at = 数据文件的 mtime（这份数字是什么时候算出来的）
 *   read_at     = 本次读取时刻（这份数字是什么时候被看见的）
 *   两者都必须出现在前端；超过 staleHours 的前端置灰并标「过期」。
 *
 * 注册点（与 48 号文 §10 施工单一致）：
 *   GET  /api/matrix-ui/overview.json   总览（顶层结构 + 计数 + 覆盖率 + 时点）
 *   GET  /api/matrix-ui/list.json       某列条目（点开才拉）
 *   GET  /api/matrix-ui/session.json    单会话轮次 / 压缩摘要头部
 *   GET  /api/matrix-ui/actions.json    可人工操作的白名单 + 本次令牌
 *   POST /api/matrix-ui/action.json     执行一个白名单操作（重建投影/重算探针/一键收尾/终审）
 */

import { readFile, readdir, stat } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultDshSessionsRoot, dshHome, resolveEcmRoot } from '../../shared/ecm-config.js'

const SCHEMA = 1
const DEFAULT_ROOT = resolveEcmRoot()
const DEFAULT_STALE_HOURS = 24
const MAX_READ_BYTES = 8 * 1024 * 1024
const MAX_LIMIT = 500
const DEFAULT_LIMIT = 100
/** 二期 §12 #5 懒加载：默认只渲染最近 3 个工程，`?projects=all` 才给全部。 */
const PROJECTS_VISIBLE = 3
/** 「上次压缩」head 截断长度：与 dsh-skill-dispatch/probe-inject.js 的 compactionChars 默认值一致。 */
const COMPACTION_HEAD_CHARS = 120
/** 会话级矩阵文件（§12 #1）：sessions/<sid>/ 下若有这些文件，就当作会话级切分存在。 */
const SESSION_SCOPED_FILES = { R: 'rules.jsonl', B: 'bl1.jsonl', L: 'learning.jsonl', T: 'units.jsonl' }
/**
 * DSH 全局会话根（只读）。用于「全局覆盖」（2026-12-03 主人要求）：
 * ECM 只收录了 12-02 之后的十几个会话，而全局工程会话有几十个，
 * 探针必须能指到没入 ECM 的那些。只 stat 文件大小，绝不读正文。
 * 可在 config.dshSessionsRoot 覆盖（换机 / 换 profile 时不用改代码）。
 */
const DEFAULT_DSH_SESSIONS_ROOT = defaultDshSessionsRoot()
/** 全局会话列表最多返回条数（前端显示最近 N + total；total 永远给全量）。 */
const GLOBAL_SESSIONS_SHOWN = 60
/** 三级钻取：每条二级线最多带回多少个三级节点（现在 1 个，留余量）。 */
const LEVEL3_SHOWN = 40

/** 面板「人工操作」可调用的工具目录：默认 = bundle 根的 tools/（本文件在 <root>/plugins/dsh-matrix-ui/）。 */
const BUNDLE_TOOLS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'tools')
const ACTION_BODY_MAX = 16 * 1024
const ACTION_TAIL_MAX = 4000
/**
 * 白名单操作：id → 固定工具 + 固定参数，绝不做参数拼接（防命令注入）。
 * acceptance：哪些退出码算成功（audit/finish 的 2 = 只有 WARN/CHANGED，没有 FAIL）。
 */
const ACTIONS = [
  { id: 'build', label: '重建投影', tool: 'ecm-build.py', timeoutMs: 120000, acceptance: [0], description: '账本 → 矩阵单元（ecm-build）' },
  { id: 'probe', label: '重算探针', tool: 'col-probe.py', timeoutMs: 120000, acceptance: [0], description: '重算六列计数与新鲜度（col-probe）' },
  { id: 'finish', label: '一键收尾', tool: 'ecm-finish.py', timeoutMs: 420000, acceptance: [0, 2], description: '自愈→投影→探针→视图→采信基线→终审（ecm-finish）' },
  { id: 'audit', label: '终审', tool: 'ecm-audit.py', timeoutMs: 180000, acceptance: [0, 2], description: '对照基线做全量核查（ecm-audit）' },
]

/** 相对 `root` 的数据源清单。改这里就等于改口径，别在别处散写路径。 */
const REL = {
  colProbes: '06-数据与记录/结果/col-probes.json',
  ledger: '06-数据与记录/结果/change-units.csv',
  ecmIndex: '10-上下文矩阵/index.json',
  exclude: '10-上下文矩阵/_exclude-sessions.json',
  current: '10-上下文矩阵/sessions/_current.json',
  sessionsDir: '10-上下文矩阵/sessions',
  projectsDir: '10-上下文矩阵/projects',
  rule: '09-矩阵记忆/R-规则/rules.jsonl',
  task: '09-矩阵记忆/T-任务/units.jsonl',
  learn: '09-矩阵记忆/L-学习/learning.jsonl',
  bl1: '09-矩阵记忆/B-错误/bl1.jsonl',
}

/** 六列里前端要展示的字段（白名单，别把整份 json 透出去）。 */
const COLUMN_FIELDS = [
  'col', 'name', 'source', 'count', 'last_updated', 'sha256_8', 'query', 'when',
  'status', 'summary', 'hard', 'recurring_groups', 'detail', 'tail',
]

const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,100}$/
const PROJECT_ID_RE = /^[A-Za-z0-9_.-]{1,64}$/

function errText(e) {
  const msg = String((e && e.message) || e || 'unknown')
  return msg.slice(0, 200)
}

function clampNumber(v, min, max, fallback) {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function normaliseRoot(v) {
  const raw = String(v == null ? '' : v).trim()
  return resolveEcmRoot(raw)
}

function absPath(root, rel) {
  return path.join(root, ...rel.split('/'))
}

function isoOf(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

function ageHours(ms) {
  if (!Number.isFinite(ms)) return null
  return Math.max(0, Math.round(((Date.now() - ms) / 3600000) * 100) / 100)
}

/** 读一个文本文件，永不抛：所有失败都变成 { ok:false, error }。 */
async function readTextFile(filePath) {
  try {
    const st = await stat(filePath)
    if (!st.isFile()) return { ok: false, path: filePath, error: 'not-a-file' }
    if (st.size > MAX_READ_BYTES) {
      return {
        ok: false, path: filePath, error: 'file-too-large', bytes: st.size,
        mtimeMs: st.mtimeMs, measured_at: isoOf(st.mtimeMs), age_hours: ageHours(st.mtimeMs),
      }
    }
    const text = await readFile(filePath, 'utf8')
    return {
      ok: true, path: filePath, text, bytes: st.size, mtimeMs: st.mtimeMs,
      measured_at: isoOf(st.mtimeMs), age_hours: ageHours(st.mtimeMs),
    }
  } catch (e) {
    return { ok: false, path: filePath, error: errText(e) }
  }
}

/** 读一个 JSON 文件。 */
async function readJsonFile(filePath) {
  const rec = await readTextFile(filePath)
  if (!rec.ok) return rec
  try {
    return { ...rec, ok: true, value: JSON.parse(rec.text) }
  } catch (e) {
    return { ok: false, path: filePath, error: 'json-parse: ' + errText(e), measured_at: rec.measured_at, age_hours: rec.age_hours, bytes: rec.bytes }
  }
}

/** 读 jsonl：逐行 parse，坏行计数但不中断（坏行数会出现在返回里）。 */
async function readJsonlFile(filePath) {
  const rec = await readTextFile(filePath)
  if (!rec.ok) return { ...rec, rows: [], badLines: 0 }
  const rows = []
  let badLines = 0
  for (const line of rec.text.split(/\r?\n/)) {
    const s = line.trim()
    if (!s) continue
    try {
      rows.push(JSON.parse(s))
    } catch {
      badLines += 1
    }
  }
  return { ...rec, ok: true, rows, badLines }
}

/**
 * RFC 4180 风格 CSV 解析（change-units.csv 里有带引号的字段，不能按逗号 split）。
 * @param {string} text - 原文（可带 BOM）。
 * @returns {{header: string[], rows: string[][]}}
 */
function parseCsv(text) {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1 } else { quoted = false }
      } else field += ch
      continue
    }
    if (ch === '"') { quoted = true; continue }
    if (ch === ',') { row.push(field); field = ''; continue }
    if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue }
    if (ch === '\r') continue
    field += ch
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row) }
  const cleaned = rows.filter((r) => r.length > 1 || (r.length === 1 && r[0] !== ''))
  const header = cleaned.length > 0 ? cleaned[0] : []
  return { header, rows: cleaned.slice(1) }
}

function sourceRecord(id, label, rel, rec, extra) {
  return {
    id,
    label,
    rel,
    ok: Boolean(rec && rec.ok),
    path: (rec && rec.path) || null,
    bytes: (rec && Number.isFinite(rec.bytes)) ? rec.bytes : null,
    measured_at: (rec && rec.measured_at) || null,
    age_hours: (rec && Number.isFinite(rec.age_hours)) ? rec.age_hours : null,
    error: (rec && rec.ok) ? '' : String((rec && rec.error) || 'unreadable'),
    ...(extra || {}),
  }
}

/** 把 `阶段：…` 这种注入体总结行解析成字段；解析不出的行原样保留在 raw 里。 */
function parseSummaryLines(summary) {
  const out = { phase: '', next: '', recent: '', todo: '', rollback: '', matrix: '', raw: [] }
  const keyMap = [
    ['阶段：', 'phase'], ['下一步：', 'next'], ['最近：', 'recent'],
    ['未完成：', 'todo'], ['回滚：', 'rollback'], ['矩阵：', 'matrix'],
  ]
  for (const line of String(summary || '').split(/\r?\n/)) {
    const s = line.trim()
    if (!s) continue
    out.raw.push(s)
    for (const [prefix, key] of keyMap) {
      if (s.startsWith(prefix)) { out[key] = s.slice(prefix.length).trim(); break }
    }
  }
  return out
}

/** 解析 col-probes.json 里 `last_updated` 这种无时区的本地时刻。 */
function parseLocalStamp(v) {
  const s = String(v || '').trim()
  if (!s) return null
  const t = Date.parse(s)
  return Number.isFinite(t) ? t : null
}

/**
 * 「上次压缩」一行 —— **逐字照 dsh-skill-dispatch/probe-inject.js:71-88 的规则**，
 * 保证面板顶上这条和注入体是同一句话（同源、同截断、同格式）：
 *
 *   源   = `10-上下文矩阵/sessions/_current.json` 的 `last_compaction`
 *   文本 = `上次压缩：<head 压空白后截 120 字>…（-<round(shadowed_tokens/1000)>k tok）`
 *
 * 没有压缩记录 → null（"还没压过"是正常状态，不是错误，更不许编一条）。
 * @param {object} currentRec - readJsonFile(REL.current) 的返回。
 * @returns {object|null} 一行压缩摘要记录。
 */
function lastCompactionFromCurrent(currentRec) {
  const val = currentRec && currentRec.ok && currentRec.value && typeof currentRec.value === 'object'
    ? currentRec.value
    : null
  const lc = val && val.last_compaction
  if (!lc || typeof lc !== 'object') return null
  const flat = String(lc.head || '').replace(/\s+/g, ' ').trim()
  if (!flat) return null
  const head = flat.length > COMPACTION_HEAD_CHARS ? flat.slice(0, COMPACTION_HEAD_CHARS) + '…' : flat
  const shadowed = typeof lc.shadowed_tokens === 'number' ? lc.shadowed_tokens : null
  const line = '上次压缩：' + head + (shadowed ? '（-' + Math.round(shadowed / 1000) + 'k tok）' : '')
  return {
    line,
    head,
    shadowed_tokens: shadowed,
    at: typeof lc.at === 'string' ? lc.at : '',
    seq: typeof lc.seq === 'number' ? lc.seq : null,
    source: REL.current,
    measured_at: (currentRec && currentRec.measured_at) || null,
    age_hours: (currentRec && Number.isFinite(currentRec.age_hours)) ? currentRec.age_hours : null,
  }
}

function columnRecord(col, staleHours) {
  const rec = {}
  for (const key of COLUMN_FIELDS) {
    if (col && Object.prototype.hasOwnProperty.call(col, key)) rec[key] = col[key]
  }
  const stamp = parseLocalStamp(rec.last_updated)
  rec.last_updated_ms = stamp
  rec.age_hours = stamp == null ? null : ageHours(stamp)
  rec.stale = rec.age_hours == null ? true : rec.age_hours > staleHours
  rec.measured_at = stamp == null ? null : isoOf(stamp)
  return rec
}

function pick(source, keys) {
  const out = {}
  for (const k of keys) if (source && source[k] !== undefined) out[k] = source[k]
  return out
}

/**
 * 建三个只读路由处理器。
 * @param {{root: string, staleHours: number}} cfg - 数据根与过期阈值。
 * @returns {{overview: Function, list: Function, session: Function}} handlers.
 */
function createHandlers(cfg) {
  const { root, staleHours } = cfg
  // 全局会话根：默认 $DSH_HOME/sessions，可被 config.dshSessionsRoot 或 DSH_SESSIONS_ROOT 覆盖
  const dshSessionsRoot = String((cfg && cfg.dshSessionsRoot) || '').trim() || DEFAULT_DSH_SESSIONS_ROOT

  async function readMatrix(kind) {
    const rel = kind === 'R' ? REL.rule : kind === 'T' ? REL.task : kind === 'L' ? REL.learn : REL.bl1
    const rec = await readJsonlFile(absPath(root, rel))
    return { kind, rel, rec, count: rec.ok ? rec.rows.length : null }
  }

  async function readSessions() {
    const dir = absPath(root, REL.sessionsDir)
    let entries = []
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (e) {
      return { ok: false, path: dir, error: errText(e), sessions: [] }
    }
    const sessions = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (!SESSION_ID_RE.test(entry.name)) continue
      const idx = await readJsonFile(path.join(dir, entry.name, 'index.json'))
      const idxVal = idx.ok && idx.value && typeof idx.value === 'object' ? idx.value : {}
      sessions.push({
        ok: Boolean(idx.ok),
        error: idx.ok ? '' : String(idx.error || 'index.json unreadable'),
        dir: entry.name,
        session_id: String(idxVal.session_id || entry.name),
        title: String(idxVal.title || ''),
        cwd: String(idxVal.cwd || ''),
        cwd_source: String(idxVal.cwd_source || ''),
        origin: String(idxVal.origin || ''),
        parent_session: String(idxVal.parent_session || ''),
        events: Number(idxVal.events) || 0,
        turns: Number(idxVal.turns) || 0,
        tool_calls: Number(idxVal.tool_calls) || 0,
        compactions: Number(idxVal.compactions) || 0,
        user_messages: Number(idxVal.user_messages) || 0,
        created_at: idxVal.created_at || null,
        updated_at: idxVal.updated_at || null,
        measured_at: idx.measured_at || null,
        age_hours: Number.isFinite(idx.age_hours) ? idx.age_hours : null,
        stale: Number.isFinite(idx.age_hours) ? idx.age_hours > staleHours : true,
        last_compaction: (idxVal.last_compaction && typeof idxVal.last_compaction === 'object')
          ? {
            at: idxVal.last_compaction.at || null,
            seq: idxVal.last_compaction.seq == null ? null : idxVal.last_compaction.seq,
            compaction_id: idxVal.last_compaction.compaction_id || null,
            summary_chars: Number(idxVal.last_compaction.summary_chars) || 0,
            shadowed_tokens: Number(idxVal.last_compaction.shadowed_tokens) || 0,
            head: String(idxVal.last_compaction.head || ''),
          }
          : null,
      })
    }
    sessions.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
    return { ok: true, path: dir, sessions }
  }

  /**
   * 解码 DSH 工作区目录名：把形如 `--D-...--` 的编码段还原成工作区路径。
   * 规则：去掉首尾 `--`，按 `-` 分段，段内 `~XXXX` 是 UTF-16 码点。
   * 解不出来就返回空串（前端显示「未知工作区」），**不猜**——猜错的 cwd 比没有更坏。
   */
  function decodeWorkspaceName(name) {
    const s = String(name || '')
    if (!s.startsWith('--') || !s.endsWith('--')) return ''
    const body = s.replace(/^--/, '').replace(/--$/, '')
    if (!body) return ''
    const parts = body
      .split('-')
      .map((seg) => seg.replace(/~([0-9A-Fa-f]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16))))
    // Windows：首段是盘符（D）→ D:\a\b；类 Unix：首段不是单字母盘符 → /a/b
    if (parts.length && /^[A-Za-z]$/.test(parts[0])) return parts[0] + ':\\' + parts.slice(1).join('\\')
    return '/' + parts.join('/')
  }

  /** 车道标签（通用）：DSH 内部目录 → dsh-internal；其余按工作区目录名分组（不写死任何个人目录）。 */
  function laneOfCwd(cwd) {
    const raw = String(cwd || '').trim()
    if (!raw) return 'unknown'
    const c = raw.replace(/\\/g, '/').replace(/\/+$/, '')
    const home = dshHome().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    if (c.toLowerCase() === home || c.toLowerCase().startsWith(home + '/')) return 'dsh-internal'
    const parts = c.split('/').filter(Boolean)
    return parts.length ? parts[parts.length - 1] : 'unknown'
  }

  /**
   * 全局会话索引（只读）：扫 DSH 会话根，把**所有**会话列出来，不只是 ECM 已收录的。
   *
   * 为什么必须有这一块（2026-12-03 主人明确）：
   *   「历史对话元矩阵，和 dsh 全局内除 QQ 私聊、QQ 群聊、桌宠外的任务会话很多，
   *     各会话的任务量与对话量也不一样」——探针要能指到它们，只显示 ECM 已收的
   *   十几个 = 面板只覆盖最近两天，历史回顾无从寻址。
   *
   * 三条纪律：
   *   ① 只 stat 不读内容（单会话可达 140 MB，读正文会把面板拖死）
   *   ② 排除口径与 ecm-writer **同源**（读同一份 _exclude-sessions.json，不另造规则）
   *   ③ 读不到就 ok:false，不当成 0（读不到 ≠ 空）
   */
  async function readGlobalSessions(excludeIds, ecmIds, sessionsRoot) {
    const rootDir = String(sessionsRoot || DEFAULT_DSH_SESSIONS_ROOT)
    let wsDirs = []
    try {
      wsDirs = await readdir(rootDir, { withFileTypes: true })
    } catch (e) {
      return { ok: false, root: rootDir, error: errText(e), total: 0, items: [], by_lane: [] }
    }
    const items = []
    let scanned = 0
    let excluded = 0
    for (const ws of wsDirs) {
      if (!ws.isDirectory()) continue
      const wsPath = path.join(rootDir, ws.name)
      let sDirs = []
      try {
        sDirs = await readdir(wsPath, { withFileTypes: true })
      } catch (e) {
        continue
      }
      const cwd = decodeWorkspaceName(ws.name)
      for (const sd of sDirs) {
        if (!sd.isDirectory()) continue
        const sid = sd.name
        if (!SESSION_ID_RE.test(sid)) continue
        scanned += 1
        const bare = sid.replace(/^session-/, '')
        if (excludeIds.has(sid) || excludeIds.has(bare)) {
          excluded += 1
          continue
        }
        const sp = path.join(wsPath, sid)
        let bytes = 0
        let files = 0
        let mtimeMs = 0
        try {
          const fs = await readdir(sp, { withFileTypes: true })
          for (const f of fs) {
            if (!f.isFile()) continue
            files += 1
            try {
              const st = await stat(path.join(sp, f.name))
              bytes += st.size
              if (st.mtimeMs > mtimeMs) mtimeMs = st.mtimeMs
            } catch (e) {
              /* 单个文件 stat 失败不影响整会话 */
            }
          }
        } catch (e) {
          continue
        }
        items.push({
          session_id: sid,
          cwd,
          lane: laneOfCwd(cwd),
          bytes,
          files,
          mtime: isoOf(mtimeMs),
          in_ecm: ecmIds.has(sid) || ecmIds.has(bare),
        })
      }
    }
    items.sort((a, b) => String(b.mtime || '').localeCompare(String(a.mtime || '')))
    const byLane = new Map()
    for (const it of items) byLane.set(it.lane, (byLane.get(it.lane) || 0) + 1)
    const inEcm = items.filter((x) => x.in_ecm).length
    const totalBytes = items.reduce((a, x) => a + x.bytes, 0)
    return {
      ok: true,
      root: rootDir,
      scanned,
      excluded,
      total: items.length,
      in_ecm: inEcm,
      not_in_ecm: items.length - inEcm,
      total_bytes: totalBytes,
      by_lane: Array.from(byLane.entries())
        .map(([lane, count]) => ({ lane, count }))
        .sort((a, b) => b.count - a.count),
      shown: Math.min(items.length, GLOBAL_SESSIONS_SHOWN),
      items: items.slice(0, GLOBAL_SESSIONS_SHOWN),
    }
  }

  async function readProjects() {
    const dir = absPath(root, REL.projectsDir)
    let entries = []
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (e) {
      return { ok: false, path: dir, error: errText(e), projects: [] }
    }
    const projects = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !PROJECT_ID_RE.test(entry.name)) continue
      const rec = await readJsonFile(path.join(dir, entry.name, 'project.json'))
      const val = rec.ok && rec.value && typeof rec.value === 'object' ? rec.value : {}
      projects.push({
        ok: Boolean(rec.ok),
        error: rec.ok ? '' : String(rec.error || 'project.json unreadable'),
        project_id: String(val.project_id || entry.name),
        name: String(val.name || entry.name),
        kind: String(val.kind || ''),
        scope: String(val.scope || ''),
        units: Number(val.units) || 0,
        by_status: (val.by_status && typeof val.by_status === 'object') ? val.by_status : {},
        updated_at: val.updated_at || null,
        measured_at: rec.measured_at || null,
        age_hours: Number.isFinite(rec.age_hours) ? rec.age_hours : null,
        stale: Number.isFinite(rec.age_hours) ? rec.age_hours > staleHours : true,
      })
    }
    projects.sort((a, b) => String(a.project_id).localeCompare(String(b.project_id)))
    return { ok: true, path: dir, projects }
  }

  /**
   * §12 #1：一台会话的「会话级 R/B/L（跨工程共享）」。
   *
   * 两条优先级，谁有数据用谁，绝不编：
   *   ① `sessions/<dir>/<矩阵>.jsonl` 存在 → 按会话级文件计数（切分一旦落盘就自动生效）
   *   ② 不存在 → 如实报"无法归属"，同时给出全局共享数供对照；
   *      唯一例外是 T：`T-任务/units.jsonl` 的条目带 `session_id`，可以做真实归属。
   *
   * @param {string} sid - 会话 id（T 矩阵按它归属）。
   * @param {string} dirName - 会话目录名（拼路径用，必须过白名单正则）。
   * @param {object} matrices - 已算好的四矩阵记录（取 shared_count）。
   * @param {Map<string, number>} taskBySession - T 按 session_id 分组计数。
   * @returns {Promise<object>} 每个矩阵一条 scoped 记录。
   */
  async function readSessionScoped(sid, dirName, matrices, taskBySession) {
    const out = {}
    const safe = SESSION_ID_RE.test(String(dirName || ''))
    const base = safe ? path.join(absPath(root, REL.sessionsDir), dirName) : ''
    for (const kind of ['R', 'B', 'L']) {
      const rel = safe ? REL.sessionsDir + '/' + dirName + '/' + SESSION_SCOPED_FILES[kind] : null
      const rec = rel ? await readJsonlFile(path.join(base, SESSION_SCOPED_FILES[kind])) : { ok: false }
      if (rec.ok) {
        out[kind] = {
          kind,
          ok: true,
          source: 'session-file',
          rel,
          count: rec.rows.length,
          bad_lines: rec.badLines,
          shared_count: matrices[kind] ? matrices[kind].count : null,
          measured_at: rec.measured_at || null,
          note: '会话级文件存在，按它单独计数',
        }
      } else {
        out[kind] = {
          kind,
          ok: false,
          source: 'none',
          rel: null,
          count: null,
          bad_lines: null,
          shared_count: matrices[kind] ? matrices[kind].count : null,
          measured_at: matrices[kind] ? matrices[kind].measured_at : null,
          note: safe
            ? (kind === 'L'
              ? '会话级 L 未落盘；全局 L 为空'
              : '无会话归属：' + (kind === 'R' ? 'rules.jsonl' : 'bl1.jsonl') + ' 没有 session_id 字段，无法按会话切分')
            : '会话目录名不安全，跳过会话级探测',
        }
      }
    }
    out.T = {
      kind: 'T',
      ok: true,
      source: 'task-session-id',
      rel: REL.task,
      count: taskBySession.get(String(sid || '')) || 0,
      bad_lines: null,
      shared_count: matrices.T ? matrices.T.count : null,
      measured_at: matrices.T ? matrices.T.measured_at : null,
      note: 'T-任务/units.jsonl 里 session_id 命中本会话的条数（真实归属）',
    }
    return out
  }

  /**
   * EMM（09-矩阵记忆）工程表 + T 矩阵行 —— 2026-12-04 主人令。
   *
   * 为什么要有：像「ComfyUI 绘图」这类工程登记在 **EMM**、不在 ECM；
   * 面板只读 ECM 的话，改绘图时在矩阵里根本看不到它（实测：ECM 只有 ENG-DECOUPLE，
   * EMM 有 11 个工程，其中 PROJ-comfyui-draw 35 条）。
   *
   * 纪律：只读；读不到就 ok:false，面板显式写「读不到」——空与读不到必须分开。
   */
  async function readEmm() {
    const out = { ok: false, error: '', projects: [], units: [], units_total: 0 }
    const pj = await readJsonFile(absPath(root, '09-矩阵记忆/projects.json'))
    const tj = await readJsonlFile(absPath(root, '09-矩阵记忆/T-任务/units.jsonl'))
    if (!pj.ok) { out.error = 'projects.json 读不到：' + String(pj.error || ''); return out }
    if (!tj.ok) { out.error = 'T-任务/units.jsonl 读不到：' + String(tj.error || ''); return out }
    const list = Array.isArray(pj.value && pj.value.projects) ? pj.value.projects
      : (Array.isArray(pj.value) ? pj.value : [])
    const counts = new Map()
    const units = []
    for (const u of (tj.rows || [])) {
      const pid = String((u && u.project_id) || '')
      if (!pid) continue
      counts.set(pid, (counts.get(pid) || 0) + 1)
      units.push({
        unit_id: String(u.unit_id || ''),
        project_id: pid,
        goal: String(u.goal || '').slice(0, 80),
        status: String(u.status || ''),
        phase: String(u.phase || ''),
        updated_at: String(u.updated_at || '').slice(0, 19),
        session_id: String(u.session_id || '').slice(0, 40),
        next_action: String(u.next_action || '').slice(0, 60),
        evidence: Array.isArray(u.evidence) ? u.evidence.slice(0, 2) : [],
      })
    }
    out.projects = list.map((p) => {
      const id = String((p && p.project_id) || (p && p.id) || '')
      return {
        id,
        name: String((p && p.name) || (p && p.title) || ''),
        color: String((p && p.color) || ''),
        status: String((p && p.status) || ''),
        summary: String((p && p.summary) || '').slice(0, 60),
        units: counts.get(id) || 0,
      }
    }).filter((p) => p.id)
    out.units = units
    out.units_total = units.length
    out.ok = true
    return out
  }

  async function buildOverview(query) {
    const opts = query || {}
    const readAtMs = Date.now()
    const [probes, ecmIndex, current, exclude, R, T, L, B, ledgerText, sessionsRec, projectsRec] = await Promise.all([
      readJsonFile(absPath(root, REL.colProbes)),
      readJsonFile(absPath(root, REL.ecmIndex)),
      readJsonFile(absPath(root, REL.current)),
      readJsonFile(absPath(root, REL.exclude)),
      readMatrix('R'), readMatrix('T'), readMatrix('L'), readMatrix('B'),
      readTextFile(absPath(root, REL.ledger)),
      readSessions(),
      readProjects(),
    ])

    // --- 六列（col-probes.json 是唯一来源，数字不在这里算） ---
    const probeVal = probes.ok && probes.value && typeof probes.value === 'object' ? probes.value : null
    const columns = Array.isArray(probeVal && probeVal.columns)
      ? probeVal.columns.map((c) => columnRecord(c, staleHours))
      : []

    // --- 四矩阵（源文件行数即条目数；坏行单独报出来，不静默吞掉） ---
    const matrices = {}
    for (const m of [R, T, L, B]) {
      matrices[m.kind] = {
        kind: m.kind,
        rel: m.rel,
        ok: Boolean(m.rec.ok),
        error: m.rec.ok ? '' : String(m.rec.error || 'unreadable'),
        count: m.rec.ok ? m.rec.rows.length : null,
        bad_lines: m.rec.ok ? m.rec.badLines : null,
        path: m.rec.path || null,
        bytes: Number.isFinite(m.rec.bytes) ? m.rec.bytes : null,
        measured_at: m.rec.measured_at || null,
        age_hours: Number.isFinite(m.rec.age_hours) ? m.rec.age_hours : null,
        stale: Number.isFinite(m.rec.age_hours) ? m.rec.age_hours > staleHours : true,
        hard: null,
        recurring_groups: null,
      }
    }
    // 硬规则条数 / 复发组数只从 col-probes.json 抄，绝不自己数（口径不同会打架）
    for (const col of columns) {
      if (col.col === 'M-rule' && matrices.R) matrices.R.probed_count = col.count
      if (col.col === 'M-err' && matrices.B) matrices.B.probed_count = col.count
      if (col.col === 'M-rule' && Number.isFinite(col.hard)) matrices.R.hard = col.hard
      if (col.col === 'M-err' && Number.isFinite(col.recurring_groups)) matrices.B.recurring_groups = col.recurring_groups
      if (col.col === 'M-task' && matrices.T) matrices.T.probed_count = col.count
      if (col.col === 'M-learn' && matrices.L) matrices.L.probed_count = col.count
    }

    // --- 账本 ---
    let ledgerCount = null
    let ledgerUnits = []
    let ledgerOverviewMissing = null
    // 实时尾号（2026-12-02）：从 change-units.csv 末尾往前找第一条有 id 的数据行。
    // 为什么必须自己取：col-probes 的 M-ledger 是**快照**（实测 19:00 那份还停在
    // CU-…-100），而 CSV 已是 CU-…-104 —— 面板原来只抄快照 tail，就和实时行数对不上。
    let ledgerTailLive = ''
    if (ledgerText.ok) {
      const parsed = parseCsv(ledgerText.text)
      ledgerCount = parsed.rows.length
      // §12 #7 delta 视图的原料：只出 id + 一句话概述（scope 列），不搬 CSV 正文
      const colIdx = (name) => parsed.header.indexOf(name)
      const iId = colIdx('id')
      const iScope = colIdx('scope')
      const iPhase = colIdx('phase')
      const iResult = colIdx('result')
      // 跳过空行/坏行：从尾部找第一个非空 id（CSV append-only，最后一行就是最新）
      for (let i = parsed.rows.length - 1; i >= 0; i -= 1) {
        const row = parsed.rows[i] || []
        const id = iId >= 0 ? String(row[iId] || '').trim() : ''
        if (id) { ledgerTailLive = id; break }
      }
      ledgerUnits = parsed.rows.slice(0, 500).map((r) => ({
        id: iId >= 0 ? String(r[iId] || '') : '',
        scope: iScope >= 0 ? String(r[iScope] || '').slice(0, 80) : '',
        phase: iPhase >= 0 ? String(r[iPhase] || '') : '',
        result: iResult >= 0 ? String(r[iResult] || '') : '',
      })).filter((u) => u.id)
      ledgerOverviewMissing = ledgerUnits.filter((u) => !u.scope).length
    }
    const ledgerCol = columns.find((c) => c && c.col === 'M-ledger')

    // --- 会话 / 工程 / 排除 ---
    const excludeIds = new Set(
      (exclude.ok && exclude.value && Array.isArray(exclude.value.ids))
        ? exclude.value.ids.map((x) => String(x))
        : [],
    )
    const currentId = (current.ok && current.value && current.value.session_id) ? String(current.value.session_id) : ''
    const sessions = (sessionsRec.sessions || []).map((s) => ({
      ...s,
      excluded: excludeIds.has(s.session_id) || excludeIds.has('session-' + s.session_id),
      current: currentId !== '' && s.session_id === currentId,
      child: s.origin === 'subagent' || s.parent_session !== '',
      // 自检/验证类会话（2026-12-04 A 方案，与 tools/ecm_sessions.py 同口径）：
      // 验证师每小时上岗都开新会话，把它算进覆盖率等于自己验证自己。
      selfcheck: /验证师|自验|自检|体检/.test(String(s.title || '')),
    }))
    // 口径与 ecm-audit 对齐：名单排除 + 子智能体 + 自检类，三者都不计入
    const reportable = sessions.filter((s) => !s.excluded && !s.child && !s.selfcheck)

    // --- 全局会话覆盖（2026-12-03 主人要求「全局覆盖，不可仅针对当前会话」）---
    // ECM 的 sessions/ 只收 12-02 之后被 ecm-writer 看见的十几个；全局工程会话几十个。
    // 探针要能指到没入 ECM 的那些，所以这里扫一遍 DSH 会话根（只 stat，不读正文）。
    const ecmIds = new Set(sessions.map((s) => s.session_id))
    const globalRec = await readGlobalSessions(excludeIds, ecmIds, dshSessionsRoot)

    // --- §12 #1 会话级 R/B/L：先看 sessions/<sid>/ 有没有会话级矩阵文件；
    //     没有就按"能不能从条目字段归属到会话"如实报：只有 T 的 units 带 session_id。 ---
    const taskBySession = new Map()
    if (T.rec.ok) {
      for (const row of T.rec.rows) {
        const sid = String((row && row.session_id) || '')
        if (!sid) continue
        taskBySession.set(sid, (taskBySession.get(sid) || 0) + 1)
      }
    }
    for (const s of sessions) {
      s.scoped = await readSessionScoped(s.session_id, s.dir, matrices, taskBySession)
    }

    // --- 头部（与注入体同源：拿 col-probes 里 M-ctx 的 summary 行） ---
    const ctxCol = columns.find((c) => c && c.col === 'M-ctx')
    const header = parseSummaryLines(ctxCol && ctxCol.summary)

    const ecmIdxVal = ecmIndex.ok && ecmIndex.value && typeof ecmIndex.value === 'object' ? ecmIndex.value : null
    const projectCount = (projectsRec.projects || []).length
    // §12 #5：按 updated_at 倒序取最近 N 个；`?projects=all` 才给全部
    const sortedProjects = (projectsRec.projects || []).slice().sort((a, b) => {
      const ta = String(a.updated_at || '')
      const tb = String(b.updated_at || '')
      if (ta !== tb) return tb.localeCompare(ta)
      return String(a.project_id).localeCompare(String(b.project_id))
    })
    const showAllProjects = String(opts.projects || '').toLowerCase() === 'all'
    const visibleProjects = showAllProjects ? sortedProjects : sortedProjects.slice(0, PROJECTS_VISIBLE)
    // §12 #6：与注入体逐字一致的那一行
    const lastComp = lastCompactionFromCurrent(current)

    const sources = [
      sourceRecord('col-probes', '六列探针', REL.colProbes, probes),
      sourceRecord('ecm-index', 'ECM 索引', REL.ecmIndex, ecmIndex),
      sourceRecord('current', '当前会话指针', REL.current, current),
      sourceRecord('exclude', '排除索引', REL.exclude, exclude, {
        excluded_ids: excludeIds.size,
        generated_at: (exclude.ok && exclude.value && exclude.value.generated_at) || null,
      }),
      sourceRecord('R', 'R 规则矩阵', REL.rule, R.rec, { count: matrices.R.count, bad_lines: matrices.R.bad_lines }),
      sourceRecord('T', 'T 任务矩阵', REL.task, T.rec, { count: matrices.T.count, bad_lines: matrices.T.bad_lines }),
      sourceRecord('L', 'L 学习矩阵', REL.learn, L.rec, { count: matrices.L.count, bad_lines: matrices.L.bad_lines }),
      sourceRecord('B', 'B 错误矩阵', REL.bl1, B.rec, { count: matrices.B.count, bad_lines: matrices.B.bad_lines }),
      sourceRecord('ledger', '账本 change-units', REL.ledger, ledgerText, { count: ledgerCount }),
      { ...sourceRecord('sessions', '会话目录', REL.sessionsDir, { ok: sessionsRec.ok, path: sessionsRec.path, error: sessionsRec.error }), count: sessions.length },
      { ...sourceRecord('projects', '工程目录', REL.projectsDir, { ok: projectsRec.ok, path: projectsRec.path, error: projectsRec.error }), count: projectCount },
    ]

    const staleSources = sources.filter((s) => s.ok && Number.isFinite(s.age_hours) && s.age_hours > staleHours).map((s) => s.id)
    const brokenSources = sources.filter((s) => !s.ok).map((s) => s.id)

    // ── E6b（2026-12-03）：三级矩阵列（按二级 track 分组）──────────────────
    // 抗极度不均的对策落在这里（48 号文 §5.1）：
    //   ① 不用面积编码数量 —— 只给计数与百分比，前端用固定行高 + 2px 权重条
    //   ② 空分支显式返回 —— 顺序表里每条都出现，count=0 也返回（前端画「（空）」）
    //   ④ 固定业务顺序，不按数量 —— 按 TRACK_ORDER，不 sort by count
    //   ⑥ >50 条不在前端铺开 —— 只给最近 TRACK_UNITS_SHOWN 条 + total
    const TRACK_ORDER = ['L3-agent-memory', 'L2-agent-eng', 'L1-eng-internal', 'P2-func-func', 'foundation']
    const TRACK_LEVEL = {
      'L3-agent-memory': 2, 'L2-agent-eng': 2, 'L1-eng-internal': 2, 'P2-func-func': 2, foundation: 1,
    }
    // 二级线中文名（通用默认名；表外 track 原样显示，不丢）。
    const TRACK_NAME = {
      'L3-agent-memory': 'Agent 记忆与上下文',
      'L2-agent-eng': 'Agent 工程',
      'L1-eng-internal': '工程内部',
      'P2-func-func': '功能-功能',
      foundation: '地基与基线',
    }
    const TRACK_UNITS_SHOWN = 8
    let tracksOk = false
    let tracksErr = ''
    let tracks = []
    try {
      const pid = (visibleProjects[0] && visibleProjects[0].project_id)
        ? String(visibleProjects[0].project_id)
        : 'default'
      const uRec = await readJsonlFile(path.join(absPath(root, REL.projectsDir), pid, 'units.jsonl'))
      if (uRec.ok) {
        tracksOk = true
        const byTrack = new Map()
        for (const u of uRec.rows) {
          const tk = String((u && u.track) || 'foundation')
          if (!byTrack.has(tk)) byTrack.set(tk, [])
          byTrack.get(tk).push(u)
        }
        const total = uRec.rows.length || 0
        const order = TRACK_ORDER.slice()
        for (const k of byTrack.keys()) if (!order.includes(k)) order.push(k) // 表外 track 不丢
        tracks = order.map((tk) => {
          const arr = byTrack.get(tk) || []
          const toUnit = (u) => {
            const sid = String((u && u.session_id) || '')
            return {
              unit_id: String((u && u.unit_id) || ''),
              goal: String((u && u.goal) || '').slice(0, 60),
              status: String((u && u.status) || ''),
              level: Number((u && u.level) || 0),
              created_at: String((u && u.created_at) || ''),
              // 探针（2026-12-03）：这一条属于哪次会话 —— 前端点它跳会话详情 / 会话指针。
              // 'unassigned' 是历史未绑（ecm-build 写的占位符），必须与「真会话」分开报，
              // 否则前端会拿它当 session id 去查，查不到就会误报「会话不存在」。
              session_id: (sid && sid !== 'unassigned') ? sid : '',
              session_bound: Boolean(sid && sid !== 'unassigned'),
              // 可下钻：level=3 是「子功能模块」这一级，点开才是三级节点
              drillable: Number((u && u.level) || 0) === 3,
            }
          }
          const shown = arr.slice(-TRACK_UNITS_SHOWN).reverse().map(toUnit)
          // 三级节点：该线下的 level=3 子模块（现在只有 P2 线 1 个；0 就是 0，前端显式画「（无三级）」）
          const allLvl3 = arr.filter((u) => Number((u && u.level) || 0) === 3)
          const lvl3 = allLvl3.slice(-LEVEL3_SHOWN).map(toUnit)
          return {
            track: tk,
            name: TRACK_NAME[tk] || tk,
            level: TRACK_LEVEL[tk] !== undefined ? TRACK_LEVEL[tk] : (Number((arr[0] && arr[0].level) || 0)),
            count: arr.length,
            pct: total ? Math.round((arr.length / total) * 1000) / 10 : 0,
            units_total: arr.length,
            units_shown: shown.length,
            units: shown,
            level3_total: allLvl3.length,
            level3: lvl3,
          }
        })
      } else {
        tracksErr = String(uRec.error || 'units.jsonl unreadable')
      }
    } catch (e) {
      tracksErr = errText(e)
    }

    // EMM 工程（2026-12-04）：ComfyUI 绘图这类工程不在 ECM，接进来面板才看得到。
    // 必须放在 return 之前 —— 上一版插进了返回对象内部，直接语法错（2026-12-04 自查抓出）。
    const emmRec = await readEmm()

    return {
      ok: true,
      schema: SCHEMA,
      read_at: isoOf(readAtMs),
      read_at_ms: readAtMs,
      root,
      stale_hours: staleHours,
      sources,
      health: {
        // 只根据源文件时点算，不跑门禁脚本（只读插件不执行任何命令）
        basis: 'file-mtime',
        level: brokenSources.length > 0 ? 'broken' : (staleSources.length > 0 ? 'stale' : 'fresh'),
        stale_sources: staleSources,
        broken_sources: brokenSources,
        note: '本插件不执行 ecm-build / col-probe（只读），绿=所有源文件都在 ' + staleHours + ' 小时内更新过',
      },
      coverage: {
        sessions_total: sessions.length,
        sessions_reported: reportable.length,
        sessions_excluded: sessions.length - reportable.length,
        sessions_child: sessions.filter((s) => s.child).length,
        sessions_selfcheck: sessions.filter((s) => s.selfcheck).length,
        // 互斥计数（2026-12-04 补）：上面两个是「含重叠」的原始计数，
        // 文案里相加必须用互斥口径，否则 13+7+1≠18，读的人会以为算错。
        sessions_excluded_list: sessions.filter((s) => s.excluded).length,
        sessions_excluded_child: sessions.filter((s) => !s.excluded && s.child).length,
        sessions_excluded_selfcheck: sessions.filter((s) => !s.excluded && !s.child && s.selfcheck).length,
        sessions_unknown_cwd: reportable.filter((s) => !s.cwd).length,
        projects: projectCount,
        excluded_ids_in_index: excludeIds.size,
        text: 'ECM 计入 ' + reportable.length + ' / ' + sessions.length + ' 个会话（排除：名单 '
          + sessions.filter((s) => s.excluded).length + '、子智能体 '
          + sessions.filter((s) => !s.excluded && s.child).length + '、自检类 '
          + sessions.filter((s) => !s.excluded && !s.child && s.selfcheck).length + '），' + projectCount + ' 个工程',
        note: sessionsRec.ok ? '' : '会话目录读不到：' + String(sessionsRec.error || ''),
      },
      header: {
        phase: header.phase,
        next: header.next,
        recent: header.recent,
        todo: header.todo,
        rollback: header.rollback,
        matrix_line: header.matrix,
        raw: header.raw,
        current_session: currentId || null,
        // §12 #6 上次压缩：与 dsh-skill-dispatch 注入体同源（都读 _current.json.last_compaction）
        last_compaction_line: lastComp ? lastComp.line : null,
        last_compaction: lastComp
          ? {
            ...lastComp,
            stale: Number.isFinite(lastComp.age_hours) ? lastComp.age_hours > staleHours : true,
          }
          : null,
        measured_at: (ctxCol && ctxCol.measured_at) || null,
        age_hours: ctxCol && Number.isFinite(ctxCol.age_hours) ? ctxCol.age_hours : null,
        stale: ctxCol ? ctxCol.stale : true,
        ecm_built_at: (ecmIdxVal && ecmIdxVal.built_at) || null,
        known_gaps: (ecmIdxVal && Array.isArray(ecmIdxVal.known_gaps)) ? ecmIdxVal.known_gaps : [],
      },
      columns,
      matrices,
      // §12 #5 懒加载：默认只给最近 PROJECTS_VISIBLE 个工程，`?projects=all` 才给全部
      projects: visibleProjects,
      projects_total: projectCount,
      projects_shown: visibleProjects.length,
      projects_hidden: Math.max(0, projectCount - visibleProjects.length),
      // E6b：三级矩阵列。读不到时 tracks_ok=false（前端显示「读不到」，不是「空」——
      // 空与读不到必须区分，这是 48 号文 §5 硬约束 3 的同一条纪律）
      tracks_ok: tracksOk,
      tracks_error: tracksErr,
      tracks_total: tracks.reduce((a, t) => a + t.count, 0),
      tracks,
      // 全局会话覆盖（2026-12-03）：ECM 收录的 + 全局存在但未入 ECM 的，都给出来
      global: globalRec,
      sessions,
      ledger: {
        ok: Boolean(ledgerText.ok),
        error: ledgerText.ok ? '' : String(ledgerText.error || 'unreadable'),
        path: ledgerText.path || null,
        count: ledgerCount,
        probed_count: ledgerCol ? ledgerCol.count : null,
        // 快照时点 / 条数（B1，2026-12-02）：col-probes 的 M-ledger 真实字段名是
        // `last_updated`（无时区本地时刻）与 `count`；columnRecord 已把 last_updated 解析成 measured_at。
        // 快照数字不重算 —— 这里只是把「基准是哪一刻、之后多了几条」摊开。
        snapshot_at: (ledgerCol && ledgerCol.measured_at) || null,
        snapshot_count: (ledgerCol && Number.isFinite(ledgerCol.count)) ? ledgerCol.count : null,
        // 此后新增 = 实时 CSV 数据行 − 快照条数；任一侧拿不到就是 null（前端渲染「新增数未知」）
        added_since_snapshot: (Number.isFinite(ledgerCount) && ledgerCol && Number.isFinite(ledgerCol.count))
          ? (ledgerCount - ledgerCol.count)
          : null,
        // detail 来自 col-probes 快照（含 SA/RC 这类本插件不算的口径）→ 单独标来源与时点，
        // 避免把快照数字挂在「CSV 实时时点」上。
        detail: (ledgerCol && ledgerCol.detail) || '',
        detail_source: (ledgerCol && ledgerCol.detail) ? 'snapshot' : '',
        detail_at: (ledgerCol && ledgerCol.measured_at) || null,
        // 尾号：优先实时 CSV 最后一行；CSV 读不到才回退快照，并标 snapshot + 快照时点。
        tail: ledgerTailLive || ((ledgerCol && ledgerCol.tail) || ''),
        tail_source: ledgerTailLive ? 'csv' : ((ledgerCol && ledgerCol.tail) ? 'snapshot' : ''),
        tail_at: ledgerTailLive
          ? (ledgerText.measured_at || null)
          : ((ledgerCol && ledgerCol.measured_at) || null),
        bytes: Number.isFinite(ledgerText.bytes) ? ledgerText.bytes : null,
        measured_at: ledgerText.measured_at || null,
        age_hours: Number.isFinite(ledgerText.age_hours) ? ledgerText.age_hours : null,
        stale: Number.isFinite(ledgerText.age_hours) ? ledgerText.age_hours > staleHours : true,
        // §12 #7 delta 视图：只出 id + 概述（scope），供前端与"上次打开"的集合做差
        units: ledgerUnits,
        units_overview_missing: ledgerOverviewMissing,
        units_truncated: Number.isFinite(ledgerCount) ? ledgerCount > ledgerUnits.length : false,
      },
      // EMM 工程（09-矩阵记忆）：ECM 之外的那 11 个工程与 T 矩阵行（2026-12-04）
      emm: emmRec,
      // 已知缺口直接摊开，不用空列表糊过去（48 号文 §8）
      gaps: [
        'cwd 为空的历史会话无法归属工程（index.json.cwd_source 说明了来源）',
        '四列矩阵是全局库（09-矩阵记忆）；会话级 R/B/L 无归属字段，只有 T 的 units 带 session_id',
        '探针数字来自 col-probes.json 自身，本插件不重算',
      ],
    }
  }

  async function buildList(query) {
    const rawCol = String(query.col || '').trim()
    // 看板卡片传的是 col-probes.json 里的列名（M-ctx / M-err / …），
    // 而下面这套分支认的是矩阵短名（R/T/L/B/LEDGER）。在这里做一次别名归一，
    // 否则点开明细必然落到 unknown-column（2026-12-04 修）。
    const COL_ALIAS = {
      'M-CTX': 'CTX', 'M-ERR': 'ERR', 'M-LEARN': 'LEARN', 'M-RULE': 'RULE',
      'M-TASK': 'TASK', 'M-LEDGER': 'LEDGER',
    }
    // 可用列清单：报错时一起给出去，用户才知道"该填什么"（2026-12-04 验证师指出的自修缺口）
    const ALLOWED_COLUMNS = ['R', 'T', 'L', 'B', 'LEDGER', 'UNITS', 'CTX', 'ERR', 'LEARN', 'RULE', 'TASK']
    let ledgerProbeDetail = ''
    let col = rawCol.toUpperCase()
    if (COL_ALIAS[col]) col = COL_ALIAS[col]
    const limit = Math.round(clampNumber(query.limit, 1, MAX_LIMIT, DEFAULT_LIMIT))
    const offset = Math.round(clampNumber(query.offset, 0, 100000, 0))
    const projectId = String(query.project || '')

    let rec = null
    let items = []
    let title = col
    let rel = ''

    if (col === 'R') { rec = await readJsonlFile(absPath(root, REL.rule)); rel = REL.rule; title = 'R 规则矩阵' }
    else if (col === 'T') { rec = await readJsonlFile(absPath(root, REL.task)); rel = REL.task; title = 'T 任务矩阵' }
    else if (col === 'L') { rec = await readJsonlFile(absPath(root, REL.learn)); rel = REL.learn; title = 'L 学习矩阵' }
    else if (col === 'B') { rec = await readJsonlFile(absPath(root, REL.bl1)); rel = REL.bl1; title = 'B 错误矩阵' }
    else if (col === 'LEDGER') {
      rec = await readTextFile(absPath(root, REL.ledger))
      rel = REL.ledger
      title = '账本 change-units'
      if (rec.ok) {
        const parsed = parseCsv(rec.text)
        items = parsed.rows.map((r) => {
          const get = (name) => {
            const i = parsed.header.indexOf(name)
            return i >= 0 && i < r.length ? r[i] : ''
          }
          return {
            id: get('id'),
            date: get('date'),
            phase: get('phase'),
            module: get('module'),
            scope: get('scope'),
            result: get('result'),
            rollback: get('rollback'),
            backup: get('backup'),
          }
        })
      }
      // M-ledger 的口径分解（CU/SA/RC）来自探针记录：卡片上有，点开明细也不许丢
      const lp = await readJsonFile(absPath(root, REL.colProbes))
      if (lp.ok && lp.value && Array.isArray(lp.value.columns)) {
        const hitL = lp.value.columns.find((c) => String((c && c.col) || '').toLowerCase() === 'm-ledger')
        if (hitL && hitL.detail) ledgerProbeDetail = String(hitL.detail)
      }
    } else if (col === 'UNITS') {
      if (!PROJECT_ID_RE.test(projectId)) {
        return { ok: false, col, error: 'bad-project-id', items: [], total: 0 }
      }
      rel = REL.projectsDir + '/' + projectId + '/units.jsonl'
      rec = await readJsonlFile(absPath(root, rel))
      title = 'ECM 投影 units · ' + projectId
      if (rec.ok) {
        items = rec.rows.map((u) => pick(u, [
          'unit_id', 'project_id', 'session_id', 'parent_unit', 'phase', 'status', 'goal',
          'scope', 'acceptance', 'open_loops', 'next_action', 'created_at', 'updated_at',
        ]))
      }
    } else if (col === 'CTX' || col === 'ERR' || col === 'LEARN' || col === 'RULE' || col === 'TASK') {
      // 探针列的明细 = col-probes.json 里那条记录本身（数字的唯一来源，本插件不重算）
      const probes = await readJsonFile(absPath(root, REL.colProbes))
      const want = ('M-' + col.toLowerCase()).toLowerCase()
      const all = probes.ok && probes.value && Array.isArray(probes.value.columns) ? probes.value.columns : []
      const hit = all.filter((c) => String((c && c.col) || '').toLowerCase() === want)
      rel = REL.colProbes
      title = '探针列 M-' + col.toLowerCase() + '（来源 col-probes.json，本插件不重算）'
      if (!probes.ok) {
        // 报错必须能自修：给绝对路径、底层原因（ENOENT / json-parse / file-too-large）、以及该怎么补
        return {
          ok: false, col, error: 'probes-unreadable', items: [], total: 0,
          rel: REL.colProbes,
          path: probes.path || absPath(root, REL.colProbes),
          cause: probes.error || 'unreadable',
          hint: '跑 tools/col-probe.py 重新生成 col-probes.json，再刷新本面板',
          allowed_columns: ALLOWED_COLUMNS,
        }
      }
      if (!hit.length) {
        return {
          ok: false, col, error: 'probe-column-missing', items: [], total: 0,
          rel: REL.colProbes,
          path: probes.path || absPath(root, REL.colProbes),
          available: all.map((c) => String((c && c.col) || '')).filter(Boolean),
          hint: '这份 col-probes.json 里没有该列；对照 available 看现有列，或重跑 col-probe.py',
        }
      }
      const genMeasure = (probes.value && probes.value.measure_cmd) || ''
      items = hit.map((c) => Object.assign(pick(c, [
        'col', 'name', 'source', 'count', 'last_updated', 'sha256_8',
        'query', 'when', 'status', 'hard', 'recurring_groups', 'summary', 'detail', 'tail',
      ]), { measure_cmd: genMeasure }))
      // 时点语义（2026-12-04 验证师纠错后修正）：
      //   measured_at      = col-probes.json 自己的生成时刻（数字被量出来的时刻）
      //   source_updated_at = 该列 last_updated，是**数据源文件最后修改时刻**
      // 以前拿 last_updated 当 measured_at，会把「源 54h 没动」说成「数字 54h 前量的」。
      const genAt = String((probes.value && probes.value.measured_at) || '').trim()
      const ts = parseLocalStamp(genAt) || parseLocalStamp(hit[0].last_updated)
      const ageHours = ts == null ? null : (Date.now() - ts) / 3600000
      return {
        ok: true, col, rel, title, items, total: items.length,
        offset: 0, truncated: false,
        measured_at: genAt || hit[0].last_updated || null,
        source_updated_at: hit[0].last_updated || null,
        age_hours: ageHours,
        stale: Number.isFinite(ageHours) ? ageHours > staleHours : true,
        // 真正的"量法"：跑 col-probe.py 本身（绝对路径，可复制执行）。
        // query 只是**相关命令**（消费侧），标成"怎么量"会误导，2026-12-04 验证师指出。
        measure_cmd: (probes.value && probes.value.measure_cmd) || null,
      }
    } else {
      return {
        ok: false, col, error: 'unknown-column', items: [], total: 0,
        allowed_columns: ALLOWED_COLUMNS,
        aliases: COL_ALIAS,
        hint: '用 col=R/T/L/B/LEDGER/UNITS 或看板卡片上的 M-ctx/M-err/M-learn/M-rule/M-task/M-ledger',
      }
    }

    if (rec.ok && col !== 'LEDGER' && col !== 'UNITS') {
      if (col === 'R') items = rec.rows.map((r) => pick(r, ['id', 'text', 'kind', 'status', 'source', 'at']))
      else if (col === 'T') items = rec.rows.map((r) => pick(r, ['unit_id', 'project_id', 'phase', 'status', 'goal', 'scope', 'acceptance', 'session_id', 'updated_at']))
      else if (col === 'L') items = rec.rows.map((r) => pick(r, ['id', 'topic', 'text', 'source', 'at']))
      else if (col === 'B') items = rec.rows.map((r) => pick(r, ['id', 'date', 'category', 'symptom', 'lesson', 'status', 'fix', 'cause']))
    }

    // §12 #2 任务概述：unit 行必须有概述（scope），缺的计数报出来，不静默当"有"
    let overviewMissing = null
    if (col === 'UNITS' || col === 'T') {
      overviewMissing = items.filter((it) => !String((it && it.scope) || '').trim()).length
    }

    const total = items.length
    const page = items.slice(offset, offset + limit)
    return {
      ok: Boolean(rec && rec.ok),
      schema: SCHEMA,
      col,
      title,
      rel,
      path: (rec && rec.path) || null,
      error: rec && rec.ok ? '' : String((rec && rec.error) || 'unreadable'),
      bad_lines: rec && Number.isFinite(rec.badLines) ? rec.badLines : 0,
      total,
      offset,
      limit,
      truncated: offset + limit < total,
      overview_missing: overviewMissing,
      overview_field: col === 'T' ? 'scope' : (col === 'UNITS' ? 'scope' : null),
      measured_at: (rec && rec.measured_at) || null,
      age_hours: (rec && Number.isFinite(rec.age_hours)) ? rec.age_hours : null,
      stale: (rec && Number.isFinite(rec.age_hours)) ? rec.age_hours > staleHours : true,
      read_at: isoOf(Date.now()),
      probe_detail: ledgerProbeDetail || null,
      items: page,
    }
  }

  async function buildSession(query) {
    const sid = String(query.sid || '')
    if (!SESSION_ID_RE.test(sid)) {
      return { ok: false, error: 'bad-session-id', sid, turns: [], compactions: [] }
    }
    const limit = Math.round(clampNumber(query.limit, 1, 100, 12))
    const dir = path.join(absPath(root, REL.sessionsDir), sid)
    const [idx, turnsRec, compRec, liveRec] = await Promise.all([
      readJsonFile(path.join(dir, 'index.json')),
      readJsonlFile(path.join(dir, 'turns.jsonl')),
      readJsonlFile(path.join(dir, 'compactions.jsonl')),
      // E6（2026-12-03）：当前层 live.jsonl —— 只存结构化状态（goal/scope/next/track），
      // 不搬正文；它是"历史层 + 当前层"合并里那个"当前"的来源
      readJsonlFile(path.join(dir, 'live.jsonl')),
    ])

    const turns = turnsRec.ok
      ? turnsRec.rows.slice(-limit).map((row) => {
        const t = pick(row, [
          'turn', 'started_at', 'ended_at', 'duration_ms', 'end_reason',
          'user_msgs', 'user_chars', 'assistant_msgs', 'assistant_chars',
          'steps', 'tools', 'tools_fail', 'by_tool',
        ])
        // 原始行里 files_changed / presented 是路径数组；只保留数量，不把整片路径搬进 UI
        t.files_changed = Array.isArray(row.files_changed) ? row.files_changed.length : 0
        t.presented = Array.isArray(row.presented) ? row.presented.length : 0
        return t
      })
      : []

    // 压缩摘要只给头部与哈希，绝不搬全文（48 号文 §5 硬约束 4）
    const compactions = compRec.ok
      ? compRec.rows.map((c) => pick(c, [
        'at', 'type', 'seq', 'compaction_id', 'summary_chars', 'summary_hash',
        'head', 'shadowed_tokens', 'input_tokens', 'total_tokens', 'model', 'error',
      ]))
      : []

    return {
      ok: Boolean(idx.ok || turnsRec.ok || compRec.ok),
      schema: SCHEMA,
      sid,
      index: idx.ok ? pick(idx.value, [
        'session_id', 'cwd', 'cwd_source', 'title', 'origin', 'parent_session',
        'created_at', 'updated_at', 'events', 'turns', 'tool_calls', 'compactions',
        'user_messages', 'assistant_messages', 'steps', 'jobs_started', 'write_errors',
      ]) : null,
      index_error: idx.ok ? '' : String(idx.error || 'index.json unreadable'),
      turns_ok: Boolean(turnsRec.ok),
      turns_error: turnsRec.ok ? '' : String(turnsRec.error || 'turns.jsonl unreadable'),
      turns_total: turnsRec.ok ? turnsRec.rows.length : null,
      turns,
      compactions_ok: Boolean(compRec.ok),
      compactions_error: compRec.ok ? '' : String(compRec.error || 'compactions.jsonl unreadable'),
      compactions_total: compRec.ok ? compRec.rows.length : null,
      compactions,
      // E6：当前层（live）。与历史层（units.jsonl）分开展示，前端负责合并与标 pending。
      // 铁律：这里只给结构化状态；goal/scope 本身已经 ≤300 字（工具侧限制），不搬正文。
      live_ok: Boolean(liveRec.ok),
      live_error: liveRec.ok ? '' : String(liveRec.error || 'live.jsonl unreadable'),
      live_total: liveRec.ok ? liveRec.rows.length : null,
      live: liveRec.ok
        ? liveRec.rows.slice(-limit).map((row) => {
          const r = pick(row, ['at', 'kind', 'goal', 'scope', 'next', 'track', 'turn'])
          // evidence / open 是数组，只给数量与截断后的指针，不整片搬
          r.evidence = Array.isArray(row.evidence) ? row.evidence.slice(0, 5) : []
          r.evidence_total = Array.isArray(row.evidence) ? row.evidence.length : 0
          r.open = Array.isArray(row.open) ? row.open.slice(0, 5) : []
          r.open_total = Array.isArray(row.open) ? row.open.length : 0
          return r
        })
        : [],
      measured_at: turnsRec.measured_at || idx.measured_at || null,
      read_at: isoOf(Date.now()),
      note: '轮次表与压缩摘要属「会话流·非矩阵」，不参与任何矩阵计数',
    }
  }

  return {
    overview: (query) => buildOverview(query),
    list: (query) => buildList(query),
    session: (query) => buildSession(query),
  }
}

function isLoopback(req) {
  const addr = String((req && req.socket && req.socket.remoteAddress) || '')
  if (!addr) return true // 无地址信息（UNIX socket / 测试）不拦
  return addr === '::1' || addr.startsWith('127.') || addr.startsWith('::ffff:127.')
}

function sendJson(res, status, payload) {
  try {
    const body = JSON.stringify(payload)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(body),
    })
    res.end(body)
  } catch {
    try { res.end('{"ok":false}') } catch { /* 响应已断，无处可报 */ }
  }
}

/**
 * 面板人工操作执行器（白名单 + 单并发 + 超时终止）。
 * @param {{root?:string, toolsDir?:string, python?:string, enabled?:boolean}} opts
 */
export function createActionRunner(opts = {}) {
  const root = String(opts.root || '').trim()
  const toolsDir = String(opts.toolsDir || '').trim() || BUNDLE_TOOLS_DIR
  const python = String(opts.python || '').trim() || (process.platform === 'win32' ? 'python' : 'python3')
  const enabled = opts.enabled !== false
  const token = randomUUID()
  let running = null

  function list() {
    return {
      ok: true,
      schema: SCHEMA,
      enabled,
      running: running ? { action: running.id, startedAt: new Date(running.startedAt).toISOString() } : null,
      token: enabled ? token : '',
      actions: enabled ? ACTIONS.map((a) => ({ id: a.id, label: a.label, description: a.description, timeoutMs: a.timeoutMs })) : [],
    }
  }

  async function run(id) {
    if (!enabled) return { ok: false, error: 'actions-disabled', message: '面板操作已禁用（插件配置 actions: false）' }
    const def = ACTIONS.find((a) => a.id === id)
    if (!def) return { ok: false, error: 'unknown-action', message: '未知操作：' + String(id).slice(0, 40) }
    if (running) return { ok: false, error: 'busy', message: '有操作正在执行：' + running.id }
    if (!root) return { ok: false, error: 'no-root', message: '未配置数据根' }
    const toolPath = path.join(toolsDir, def.tool)
    try {
      const st = await stat(toolPath)
      if (!st.isFile()) throw new Error('not-a-file')
    } catch {
      return { ok: false, error: 'tool-missing', message: '工具不存在：' + def.tool + '（检查 toolsDir 配置或重新安装 bundle）' }
    }
    const startedAt = Date.now()
    running = { id, startedAt }
    try {
      const result = await new Promise((resolve) => {
        let out = ''
        let err = ''
        let settled = false
        let child = null
        let timer = null
        const finish = (payload) => {
          if (settled) return
          settled = true
          if (timer) clearTimeout(timer)
          resolve(payload)
        }
        try {
          child = spawn(python, [toolPath, '--root', root], {
            cwd: toolsDir,
            env: { ...process.env, ECM_ROOT: root, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          })
        } catch (e) {
          finish({ exitCode: null, timedOut: false, stdout: '', stderr: '', spawnError: errText(e) })
          return
        }
        child.stdout.on('data', (d) => { out = (out + (Buffer.isBuffer(d) ? d.toString('utf8') : String(d))).slice(-ACTION_TAIL_MAX * 2) })
        child.stderr.on('data', (d) => { err = (err + (Buffer.isBuffer(d) ? d.toString('utf8') : String(d))).slice(-ACTION_TAIL_MAX) })
        child.on('error', (e) => finish({ exitCode: null, timedOut: false, stdout: out, stderr: err, spawnError: String((e && e.message) || e) }))
        timer = setTimeout(() => {
          try { child.kill() } catch { /* 关不掉也不能让面板请求挂着 */ }
          finish({ exitCode: null, timedOut: true, stdout: out, stderr: err, spawnError: undefined })
        }, def.timeoutMs)
        child.on('close', (code) => finish({ exitCode: code, timedOut: false, stdout: out, stderr: err, spawnError: undefined }))
      })
      const ok = result.spawnError === undefined && !result.timedOut && def.acceptance.includes(result.exitCode)
      const message = ok
        ? ((def.id === 'finish' || def.id === 'audit') && result.exitCode === 2 ? '完成（只有 WARN/CHANGED，没有 FAIL）' : '完成')
        : (result.spawnError ? '启动失败：' + result.spawnError
          : (result.timedOut ? '超时已终止' : '未通过（exit ' + result.exitCode + '）'))
      return {
        ok,
        action: def.id,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        durationMs: Date.now() - startedAt,
        stdoutTail: result.stdout.slice(-ACTION_TAIL_MAX),
        stderrTail: result.stderr.slice(-1500),
        message,
      }
    } finally {
      running = null
    }
  }

  return { list, run, token }
}

async function readJsonBody(req, maxBytes) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    total += b.length
    if (total > maxBytes) {
      const e = new Error('body-too-large')
      e.code = 'BODY_TOO_LARGE'
      throw e
    }
    chunks.push(b)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  try {
    return JSON.parse(raw || '{}')
  } catch {
    const e = new Error('bad-json')
    e.code = 'BAD_JSON'
    throw e
  }
}

/** 面板写操作路由：只收本机 POST + application/json + 进程内随机令牌（防跨站伪造）。 */
export function makeActionRoute(runner) {
  return async (req, res) => {
    try {
      if (!isLoopback(req)) {
        sendJson(res, 403, { ok: false, schema: SCHEMA, error: 'loopback-only' })
        return
      }
      const method = String((req && req.method) || 'GET').toUpperCase()
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, schema: SCHEMA, error: 'post-only', message: '只接受 POST' })
        return
      }
      const ct = String((req.headers && req.headers['content-type']) || '').toLowerCase()
      if (!ct.includes('application/json')) {
        sendJson(res, 415, { ok: false, schema: SCHEMA, error: 'json-required', message: '需要 Content-Type: application/json' })
        return
      }
      const info = runner.list()
      if (!info.enabled) {
        sendJson(res, 403, { ok: false, schema: SCHEMA, error: 'actions-disabled', message: '面板操作已禁用' })
        return
      }
      let body
      try {
        body = await readJsonBody(req, ACTION_BODY_MAX)
      } catch (e) {
        const too = e && e.code === 'BODY_TOO_LARGE'
        sendJson(res, too ? 413 : 400, { ok: false, schema: SCHEMA, error: too ? 'body-too-large' : 'bad-json' })
        return
      }
      if (String((body && body.token) || '') !== runner.token) {
        sendJson(res, 403, { ok: false, schema: SCHEMA, error: 'bad-token', message: '令牌不匹配（刷新面板后重试）' })
        return
      }
      const result = await runner.run(String((body && body.action) || ''))
      const status = result.ok ? 200
        : (result.error === 'busy' ? 409
          : (result.error === 'actions-disabled' ? 403
            : ((result.error === 'unknown-action' || result.error === 'tool-missing') ? 400 : 200)))
      sendJson(res, status, { schema: SCHEMA, ...result })
    } catch (e) {
      sendJson(res, 500, { ok: false, schema: SCHEMA, error: errText(e) })
    }
  }
}

function makeRoute(runner) {
  return async (req, res) => {
    try {
      if (!isLoopback(req)) {
        sendJson(res, 403, { ok: false, schema: SCHEMA, error: 'loopback-only' })
        return
      }
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const query = Object.fromEntries(url.searchParams.entries())
      const payload = await runner(query)
      sendJson(res, 200, payload)
    } catch (e) {
      // 这里是本插件最后一道兜底：任何内部错误都只能变成一条 JSON 报错
      sendJson(res, 500, { ok: false, schema: SCHEMA, error: errText(e) })
    }
  }
}

/**
 * 挂载只读数据路由。
 * @param {object} ctx - Host 根上下文。
 * @param {object} [config] - 行配置：root / staleHours。
 */
export function apply(ctx, config = {}) {
  const root = normaliseRoot(config && config.root)
  const staleHours = clampNumber(config && config.staleHours, 1, 24 * 365, DEFAULT_STALE_HOURS)
  const dshSessionsRoot = String((config && config.dshSessionsRoot) || '').trim() || DEFAULT_DSH_SESSIONS_ROOT
  const handlers = createHandlers({ root, staleHours, dshSessionsRoot })
  const python = String((config && config.python) || process.env.ECM_PYTHON || '').trim()
    || (process.platform === 'win32' ? 'python' : 'python3')
  const toolsDir = String((config && config.toolsDir) || '').trim() || BUNDLE_TOOLS_DIR
  const actionRunner = createActionRunner({
    root,
    toolsDir,
    python,
    enabled: !(config && config.actions === false),
  })

  ctx.inject(['webServer'], (webCtx) => {
    const routes = [
      ['/api/matrix-ui/overview.json', (query) => handlers.overview(query)],
      ['/api/matrix-ui/list.json', (query) => handlers.list(query)],
      ['/api/matrix-ui/session.json', (query) => handlers.session(query)],
      ['/api/matrix-ui/actions.json', () => actionRunner.list()],
    ]
    for (const [routePath, runner] of routes) {
      try {
        webCtx.webServer.register({ kind: 'exact', path: routePath, handler: makeRoute(runner) })
      } catch {
        // 路由注册失败只影响面板取数，不影响宿主；面板会显示「数据未覆盖」
      }
    }
    try {
      webCtx.webServer.register({ kind: 'exact', path: '/api/matrix-ui/action.json', handler: makeActionRoute(actionRunner) })
    } catch {
      // 写操作路由注册失败只影响面板按钮，不影响只读看板
    }
  })
}

/** 给自检脚本用的导出面（不属于插件 API，别在别处引用）。 */
export const __internals = { createHandlers, parseCsv, parseSummaryLines, REL, SCHEMA, ACTIONS, createActionRunner, makeActionRoute }
