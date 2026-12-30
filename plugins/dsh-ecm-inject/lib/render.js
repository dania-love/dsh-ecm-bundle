/**
 * render.js — ECM 六列注入渲染（纯函数，可单测）
 *
 * 来源：dsh-skill-dispatch/probe-inject.js（2026-12-02 P1-a，2026-12-04 抽离进本插件）。
 * 开源版改动：
 *   ① 去掉写死的数据根（原来是一个某台机器专用的绝对路径常量）：路径全部由调用方传；
 *   ② 「修老问题先召回」提示改成可选参数 recallHint，不再写死某台机器的 python 路径；
 *   ③ 新增 COLUMNS / missingColumns，让「六列必保」这条契约可以被测试直接断言。
 *
 * 三条硬约束（原样保留，全部有自验）：
 *   ① 预算硬上限：超了先砍命令、再砍摘要、再砍 live，六列目录永远是最后被牺牲的；
 *   ② 缺文件 / 坏 JSON / 空列表 → 返回空串，绝不抛（插件崩了不能拖垮会话）；
 *   ③ 只渲染目录（列名 + 数量 + 该用哪条命令），不渲染正文。
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

/** 六列契约：这六个列名是「该探什么」的接口，任何预算压缩都不许静默丢掉 */
export const COLUMNS = ['M-ctx', 'M-rule', 'M-task', 'M-learn', 'M-err', 'M-ledger']

/** 默认预算：列探针 ≤600 字（0.2.0 起；0.1.x 为 800）。预算仍可配，六列契约不变。 */
export const DEFAULT_MAX_CHARS = 600

/** 把 `python tools/bl1-recall.py --pre "<任务>"` 压成 `bl1-recall.py` */
export function shortCommand(query) {
  const raw = String(query || '').trim()
  if (!raw) return ''
  const first = raw.split(/\s+/).find((t) => t && !/^(python|python3|py|node)$/i.test(t)) || ''
  if (!first) return ''
  const base = first.replace(/^["']|["']$/g, '')
  try {
    return path.basename(base.replace(/\\/g, '/'))
  } catch {
    return base
  }
}

export function countLabel(col) {
  const n = typeof col.count === 'number' ? col.count : 0
  if (col.col === 'M-learn' && (n === 0 || col.status === 'empty')) return '0（空）'
  let s = String(n)
  if (typeof col.recurring_groups === 'number' && col.recurring_groups > 0) s += `/发行${col.recurring_groups}组`
  if (typeof col.hard === 'number' && col.hard > 0) s += `/硬${col.hard}`
  if (col.status === 'missing') s = '缺失'
  else if (col.status === 'error') s = '读失败'
  return s
}

/** 摘要压到 n 字以内（按行，不切半个词） */
export function capText(text, n) {
  const s = String(text || '').trim()
  if (s.length <= n) return s
  const cut = s.slice(0, n)
  const nl = cut.lastIndexOf('\n')
  return (nl > 0 ? cut.slice(0, nl) : cut) + '\n…（M-ctx 摘要已截断）'
}

/**
 * 读「上次压缩」的头部摘要。
 * 任何异常都返回 null —— 没有压缩记录（还没压过）是正常状态，不是错误。
 */
export function readLastCompaction(currentJsonPath, headChars = 80) {
  try {
    if (!currentJsonPath) return null
    const st = JSON.parse(readFileSync(currentJsonPath, 'utf8') || '{}')
    const lc = st && st.last_compaction
    if (!lc || typeof lc !== 'object') return null
    const head = String(lc.head || '').replace(/\s+/g, ' ').trim()
    if (!head) return null
    return {
      head: head.length > headChars ? head.slice(0, headChars) + '…' : head,
      seq: typeof lc.seq === 'number' ? lc.seq : null,
      shadowed: typeof lc.shadowed_tokens === 'number' ? lc.shadowed_tokens : null,
      at: typeof lc.at === 'string' ? lc.at : '',
    }
  } catch {
    return null
  }
}

/**
 * 读「当前层」live.jsonl 的最后几条，格式化成注入用的短行。
 * 纪律：只读结构化状态（goal/scope/next），最多 count 条，整段不超 maxChars；
 * 文件不存在 / 空 / 坏行：一律返回空数组，绝不抛。
 */
export function readLiveTail(livePath, count = 3, maxChars = 160) {
  if (!livePath) return []
  let raw
  try {
    raw = String(readFileSync(livePath, 'utf8') || '')
  } catch {
    return []
  }
  if (!raw.trim()) return []

  const rows = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const o = JSON.parse(line)
      if (o && (o.goal || o.scope)) rows.push(o)
    } catch {
      /* 坏行跳过：一行坏不能拖垮整段 */
    }
  }
  if (!rows.length) return []

  const tail = rows.slice(-count)
  const HEAD = '当前层（live）：'
  const out = [HEAD]
  let used = HEAD.length
  for (let i = 0; i < tail.length; i++) {
    const o = tail[i]
    const t = o.at ? new Date(o.at).toTimeString().slice(0, 5) : ''
    const goal = capText(String(o.goal || o.scope || ''), 60)
    const track = o.track ? String(o.track).replace(/^L\d-/, '') : ''
    const next = o.next ? ' → ' + capText(String(o.next), 40) : ''
    const row = `  ${i + 1}.${t ? ' ' + t : ''}${track ? ' [' + track + ']' : ''} ${goal}${next}`
    if (used + row.length > maxChars) {
      out.push(`  …还有 ${tail.length - i} 条（见 live.jsonl）`)
      break
    }
    used += row.length + 1
    out.push(row)
  }
  return out.length > 1 ? out : []
}

/** 注入文本里缺了哪几列（测试用；也供审计打印） */
export function missingColumns(text) {
  const s = String(text || '')
  return COLUMNS.filter((c) => !new RegExp('(^|\\n)' + c + '\\s').test(s))
}

/**
 * 渲染注入文本。
 * @param {string} probesJson col-probes.json 路径
 * @param {{maxChars?:number, summaryChars?:number, withQuery?:boolean,
 *          currentJsonPath?:string, compactionChars?:number,
 *          livePath?:string, liveCount?:number, liveChars?:number,
 *          recallHint?:string}} [opts]
 * @returns {string} 空串表示"没有可注入内容"，调用方应降级
 */
export function renderProbeInject(probesJson, opts = {}) {
  const maxChars = Number.isFinite(opts.maxChars) ? opts.maxChars : DEFAULT_MAX_CHARS
  const summaryChars = Number.isFinite(opts.summaryChars) ? opts.summaryChars : 180
  const compactionChars = Number.isFinite(opts.compactionChars) ? opts.compactionChars : 80
  const currentJsonPath = opts.currentJsonPath === undefined ? '' : opts.currentJsonPath
  const recallHint = String(opts.recallHint || '').trim()
  let withQuery = opts.withQuery !== false

  let data
  try {
    if (!probesJson) return ''
    data = JSON.parse(readFileSync(probesJson, 'utf8') || '{}')
  } catch {
    return ''
  }

  const cols = Array.isArray(data?.columns) ? data.columns : []
  if (!cols.length) return ''

  const summary = capText((cols.find((c) => c?.col === 'M-ctx') || {})?.summary || '', summaryChars)
  const rows = cols.filter((c) => c && c.col)
  const liveLines = readLiveTail(
    opts.livePath,
    Number.isFinite(opts.liveCount) ? opts.liveCount : 3,
    Number.isFinite(opts.liveChars) ? opts.liveChars : 160,
  )
  const lastCompaction = readLastCompaction(currentJsonPath, compactionChars)
  const compLine = lastCompaction
    ? '上次压缩：' + lastCompaction.head +
      (lastCompaction.shadowed ? `（-${Math.round(lastCompaction.shadowed / 1000)}k tok）` : '')
    : ''

  const build = (useQuery, summ = summary, live = liveLines) => {
    const lines = ['## ECM 列探针（目录；正文按需探，别整篇读）']
    if (compLine) lines.push(compLine)
    if (live && live.length) lines.push(...live)
    if (summ) lines.push(summ)
    for (const c of rows) {
      const cmd = useQuery ? shortCommand(c.query) : ''
      const tail = cmd ? `｜\`${cmd}\`` : ''
      lines.push(`${c.col} ${c.name || ''} ${countLabel(c)}${tail}`.replace(/\s+/g, ' ').trim())
    }
    return lines.join('\n')
  }

  const QUERY_NOTE = '（超预算，命令见 col-probes.json）'
  const fits = (s) => s.length <= maxChars
  const withHint = (s) => (recallHint ? s + '\n' + recallHint : s)

  const full = build(withQuery)
  if (fits(withHint(full))) return withHint(full)
  if (fits(full)) return full

  // 第一档：砍命令列，目录仍完整
  const noQuery = build(false)
  if (fits(noQuery + '\n' + QUERY_NOTE)) return noQuery + '\n' + QUERY_NOTE

  // 第二档：保六列目录与压缩行，让摘要先退让
  for (const note of ['\n' + QUERY_NOTE, '']) {
    let lo = 0
    let hi = summary.length
    let best = null
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2)
      const cand = build(false, mid > 0 ? capText(summary, mid) : '') + note
      if (fits(cand)) {
        best = cand
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    if (best !== null) return best
  }

  // 第三档：连摘要都砍光还放不下 → 再砍 live，只留目录与压缩行
  for (const note of ['\n' + QUERY_NOTE, '']) {
    const cand = build(false, '', []) + note
    if (fits(cand)) return cand
  }

  // 第四档：连六列都放不下（预算极小），硬截断并说明
  const cut = full.slice(0, Math.max(0, maxChars - 24))
  const nl = cut.lastIndexOf('\n')
  const body = nl > 0 ? cut.slice(0, nl) : cut
  return body + `\n…（列探针超预算已截断，共 ${rows.length} 列；完整表见 结果/col-probes.md）`
}

