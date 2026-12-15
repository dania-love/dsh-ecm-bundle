// dsh-ecm-inject —— ECM 六列注入插件（开源版）
//
// 来源：2026-12-04 从 dsh-skill-dispatch 抽离（P2）。原实现寄生在 dispatch 里，
// 和数据、面板混在两个万行插件的夹缝中；抽出来以后：
//   · 只做一件事：把「任务当前页」注入 systemPrompt.section（默认 order 10152）
//   · 数据根、预算、车道、日志位置全部走配置；代码里不再出现任何某台机器的绝对路径
//   · 降级链：六列探针 → 旧页（可选）→ 空串，任何异常都不阻塞模型步
//
// 刻意不做：不注域名册、不注规则矩阵、不注册工具、不写账本。
//
// 配置（apply 的第二个参数，全部可选）：
//   dataRoot       ECM 数据根；默认 ~/.dsh/ecm
//   enabled        总开关；默认 true
//   order          section 顺序；默认 10152
//   budgetChars    列探针预算；默认 800（设计定稿）
//   summaryChars   M-ctx 摘要上限；默认 300
//   liveCount/liveChars  "当前层"取几条/给多少字；默认 3 / 220
//   allowCwd       放行目录；默认 ['*']；传具体目录则只放行这些目录及其子目录
//   denyCwd        拒绝目录（优先于 allowCwd）；默认 []
//   legacyInjectPath 旧 ECM 页（探针不可用时兜底）；默认 '' 表示不兜底
//   recallHint     「修老问题先召回」提示行；默认 '' 不追加
//   fallback       section 被预设收窄时，是否用 pre-step 消息兜底；默认 true
//   logDir         调试日志目录；默认 <dataRoot>/logs

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { DEFAULT_MAX_CHARS, renderProbeInject, readLastCompaction } from './lib/render.js'
import { ecmLaneAllowed } from './lib/lanes.js'

export const name = 'ecm-inject'

/** 本插件自己的段标记（兜底与观测只认自己的，不认别人的段） */
export const SECTION_MARK = '## ECM 列探针'
const SECTION_NAME = 'dsh-ecm:page'
const MISS_LIMIT = 3
const FALLBACK_CAP_CHARS = 1500

function defaultRoot() {
  return path.join(os.homedir(), '.dsh', 'ecm')
}

function resolveConfig(raw) {
  const c = raw && typeof raw === 'object' ? raw : {}
  const dataRoot = String(c.dataRoot || '').trim() || defaultRoot()
  const num = (v, d) => (Number.isFinite(v) ? v : d)
  return {
    dataRoot,
    enabled: c.enabled !== false,
    order: num(c.order, 10152),
    budgetChars: num(c.budgetChars, DEFAULT_MAX_CHARS),
    summaryChars: num(c.summaryChars, 300),
    liveCount: num(c.liveCount, 3),
    liveChars: num(c.liveChars, 220),
    allowCwd: Array.isArray(c.allowCwd) ? c.allowCwd.slice() : ['*'],
    denyCwd: Array.isArray(c.denyCwd) ? c.denyCwd.slice() : [],
    legacyInjectPath: String(c.legacyInjectPath || '').trim(),
    recallHint: String(c.recallHint || '').trim(),
    fallback: c.fallback !== false,
    logDir: String(c.logDir || '').trim() || path.join(dataRoot, 'logs', 'dsh-ecm-inject'),
  }
}

function makeLogger(logDir) {
  return function dbg(obj) {
    try {
      fs.mkdirSync(logDir, { recursive: true })
      const d = new Date()
      const day = String(d.getFullYear()) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0')
      fs.appendFileSync(path.join(logDir, 'debug-' + day + '.log'), JSON.stringify({ at: Date.now(), ...obj }) + '\n', 'utf8')
    } catch {
      /* 日志失败绝不影响主流程 */
    }
  }
}

/** 取一个 scope 上的 systemPrompt 服务（直接属性优先；其次 scope.get） */
function systemPromptOn(scope) {
  try {
    let sp = scope && scope.systemPrompt
    if ((!sp || typeof sp.section !== 'function') && scope && typeof scope.get === 'function') {
      try {
        sp = scope.get('systemPrompt')
      } catch {
        /* 取不到就当没有 */
      }
    }
    return sp && typeof sp.section === 'function' ? sp : null
  } catch {
    return null
  }
}

/**
 * 解析这个 agent 自己的 systemPrompt 作用域。
 * 必须按 agent 解析、不能退回插件 ctx：在插件 ctx 上注册等于「一份内容灌给所有会话」。
 */
export function resolveScope(agent, pluginCtx, listenerThis) {
  const scopes = []
  try {
    if (agent && agent.ctx && agent.ctx !== pluginCtx) scopes.push(['agent.ctx', agent.ctx])
  } catch {
    /* 取不到就跳过 */
  }
  try {
    if (listenerThis && listenerThis !== pluginCtx) scopes.push(['this', listenerThis])
  } catch {
    /* 同上 */
  }
  const direct = []
  const injectable = []
  for (const [how, scope] of scopes) {
    if (!scope || scope === pluginCtx) continue
    const sp = systemPromptOn(scope)
    if (sp) direct.push({ how, sp })
    else if (typeof scope.inject === 'function') injectable.push({ how, scope })
  }
  return { direct, injectable }
}

/** 旧页兜底（≤900 字；缺文件/空/异常一律空串） */
export function buildLegacyInject(legacyPath) {
  try {
    if (!legacyPath) return ''
    const st = fs.statSync(legacyPath)
    if (!st || st.size <= 0) return ''
    let text = String(fs.readFileSync(legacyPath, 'utf8') || '').trim()
    if (!text) return ''
    const MAX = 900
    if (text.length > MAX) {
      const cut = text.slice(0, MAX)
      const nl = cut.lastIndexOf('\n')
      text = cut.slice(0, nl > 0 ? nl : MAX) + '\n…（旧页超长已截断）'
    }
    return text
  } catch {
    return ''
  }
}

export function apply(ctx, config = {}) {
  const cfg = resolveConfig(config)
  const dbg = makeLogger(cfg.logDir)
  if (!cfg.enabled) {
    dbg({ ev: 'apply', enabled: false })
    return
  }

  const sessionsRoot = path.join(cfg.dataRoot, '10-上下文矩阵', 'sessions')
  const probesJson = path.join(cfg.dataRoot, '06-数据与记录', '结果', 'col-probes.json')
  const sidDir = (sid) => path.join(sessionsRoot, String(sid || ''))

  dbg({ ev: 'apply', root: cfg.dataRoot, order: cfg.order, budget: cfg.budgetChars })

  let sessionsService = null
  let wdService = null
  ctx.inject(['sessions'], (scope) => {
    sessionsService = (scope && scope.sessions) || null
  })
  ctx.inject(['workingDirectory'], (scope) => {
    wdService = (scope && scope.workingDirectory) || null
  })

  /** sid -> Map(sectionName -> disposer) */
  const agentSections = new Map()
  const ecmSids = new Set()
  const channel = new Map()

  function disposeAgentSections(sid) {
    const m = agentSections.get(sid)
    if (!m) return
    for (const d of m.values()) {
      try {
        d()
      } catch {
        /* 单个 disposer 失败不影响其它段 */
      }
    }
    agentSections.delete(sid)
    ecmSids.delete(sid)
  }

  function registerAgentSections(sid, sp, specs) {
    const made = new Map()
    try {
      for (const s of specs) made.set(s.name, sp.section({ name: s.name, order: s.order, text: s.text }))
      disposeAgentSections(sid)
      agentSections.set(sid, made)
      return made.size
    } catch (e) {
      for (const d of made.values()) {
        try {
          d()
        } catch {
          /* 半截清理失败也不抛 */
        }
      }
      dbg({ ev: 'sections-register-fail', sid: String(sid).slice(0, 18), msg: String((e && e.message) || e).slice(0, 120) })
      return 0
    }
  }

  /** 本会话的注入文本（探针 → 旧页 → 空串；永不抛） */
  function renderTextFor(sid) {
    try {
      const text = renderProbeInject(probesJson, {
        maxChars: cfg.budgetChars,
        summaryChars: cfg.summaryChars,
        currentJsonPath: path.join(sidDir(sid), 'index.json'),
        livePath: path.join(sidDir(sid), 'live.jsonl'),
        liveCount: cfg.liveCount,
        liveChars: cfg.liveChars,
        recallHint: cfg.recallHint,
      })
      if (text) return text
    } catch {
      /* 降级到旧页 */
    }
    try {
      return buildLegacyInject(cfg.legacyInjectPath)
    } catch {
      return ''
    }
  }

  ctx.on('agent/created', function (payload) {
    const sid = payload && payload.agent && payload.agent.id ? String(payload.agent.id) : ''
    try {
      if (!sid) return
      const agent = payload && payload.agent

      let cwd = ''
      try {
        const sess = sessionsService && sessionsService.get ? sessionsService.get(sid) : null
        cwd = (sess && sess.header && sess.header.cwd) || ''
        if (!cwd && sess && wdService && wdService.get) {
          try {
            cwd = String(wdService.get(sess) || '')
          } catch {
            /* 拿不到就当没有 */
          }
        }
      } catch (e) {
        dbg({ ev: 'cwd-lookup-fail', sid: sid.slice(0, 18), msg: String((e && e.message) || e).slice(0, 80) })
      }

      if (!ecmLaneAllowed(cwd, cfg.allowCwd, cfg.denyCwd)) {
        dbg({ ev: 'section-skip', sid: sid.slice(0, 18), cwd, why: 'lane-not-allowed' })
        return
      }

      const specs = [{ name: SECTION_NAME, order: cfg.order, text: () => renderTextFor(sid) }]
      const resolved = resolveScope(agent, ctx, this)

      for (const cand of resolved.direct) {
        const n = registerAgentSections(sid, cand.sp, specs)
        if (!n) continue
        ecmSids.add(sid)
        dbg({ ev: 'section-on', sid: sid.slice(0, 18), cwd, via: cand.how, n })
        return
      }

      let scheduled = false
      let attached = false
      for (const cand of resolved.injectable) {
        scheduled = true
        try {
          cand.scope.inject(['systemPrompt'], (s) => {
            if (attached) return
            const sp = systemPromptOn(s)
            if (!sp) return
            const n = registerAgentSections(sid, sp, specs)
            if (!n) return
            attached = true
            ecmSids.add(sid)
            dbg({ ev: 'section-on', sid: sid.slice(0, 18), cwd, via: cand.how + '+inject', n })
          })
        } catch {
          /* 忽略，继续下一条 */
        }
        if (attached) return
      }
      if (scheduled) return

      dbg({ ev: 'section-skip', sid: sid.slice(0, 18), cwd, why: 'no-agent-scope' })
    } catch (e) {
      // 绝不能抛：抛了会让 agent 创建失败，整个会话打不开
      dbg({ ev: 'section-agent-fail', sid: sid.slice(0, 18), msg: String((e && e.message) || e).slice(0, 160) })
    }
  })

  ctx.on('agent/disposed', function (payload) {
    try {
      const sid = payload && payload.agent && payload.agent.id ? String(payload.agent.id) : ''
      if (!sid) return
      disposeAgentSections(sid)
      channel.delete(sid)
    } catch {
      /* 清不掉也不能抛 */
    }
  })

  if (!cfg.fallback) return

  // ── 通道观测：最终提示词里有没有我们的段 ─────────────────────────
  ctx.on('session/event', function (session, event) {
    try {
      if (!event || event.type !== 'system/message') return
      const sid = session && session.id ? String(session.id) : ''
      if (!sid || !ecmSids.has(sid)) return
      let st = channel.get(sid)
      if (!st) {
        st = { seen: false, miss: 0, dead: false, deliveredSeq: '' }
        channel.set(sid, st)
      }
      if (JSON.stringify(event.data || '').includes(SECTION_MARK)) {
        st.seen = true
        st.miss = 0
        st.dead = false
        return
      }
      st.miss += 1
      if (!st.seen && !st.dead && st.miss >= MISS_LIMIT) {
        st.dead = true
        dbg({ ev: 'section-filtered', sid: sid.slice(0, 18), miss: st.miss })
      }
    } catch {
      /* 观测失败绝不影响主流程 */
    }
  })

  // ── 兜底投递：只在"出现新的压缩记录"时补一条，绝不每步刷 ──────
  const fallbackPreStep = async function (payload, next) {
    const decision = await next()
    try {
      if (!decision || decision.kind !== 'enter') return decision
      const agent = payload && payload.agent
      const sid = agent && agent.id ? String(agent.id) : ''
      if (!sid || !ecmSids.has(sid)) return decision
      const st = channel.get(sid)
      if (!st || !st.dead) return decision
      const last = readLastCompaction(path.join(sidDir(sid), 'index.json'))
      const seq = last && typeof last.seq === 'number' ? String(last.seq) : ''
      if (!seq || seq === st.deliveredSeq) return decision
      let text = ''
      try {
        text = String(renderTextFor(sid) || '')
      } catch {
        return decision
      }
      if (!text) return decision
      if (text.length > FALLBACK_CAP_CHARS) text = text.slice(0, FALLBACK_CAP_CHARS) + '\n…（ECM 兜底超长已截断）'
      st.deliveredSeq = seq
      dbg({ ev: 'fallback-inject', sid: sid.slice(0, 18), seq, chars: text.length })
      const messageId = globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`
      return {
        ...decision,
        messages: [
          ...(Array.isArray(decision.messages) ? decision.messages : []),
          { id: messageId, role: 'user', content: [{ type: 'text', text }], source: { kind: SECTION_NAME } },
        ],
      }
    } catch (e) {
      dbg({ ev: 'fallback-fail', msg: String((e && e.message) || e).slice(0, 140) })
      return decision
    }
  }
  fallbackPreStep.__dshEcmInject = true
  ctx.on('agent/pre-step', fallbackPreStep)
}
