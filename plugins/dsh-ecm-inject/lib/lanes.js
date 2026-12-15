/**
 * lanes.js — 车道判定（纯逻辑，无 I/O，可单测）
 *
 * 从 dsh-skill-dispatch/lanes.js 抽出的 **ECM 注入闸门**部分（其余车道/名册逻辑不属本插件）。
 * 开源版改了两点：
 *   ① 默认 `['*']`（放行全部会话）——本机原来默认拒绝，是因为这台机器上有 QQ 私聊/群聊
 *      两条不能吃工程矩阵的车道；开源包不假定有这些车道，所以默认不挡，需要挡就配 allowCwd/denyCwd。
 *   ② 增加 denyCwd（显式黑名单）：比 allowCwd 优先级高，便于"放行全部但排除某几个目录"。
 */

/** 路径归一：小写、反斜杠、去掉结尾分隔符 */
export function normalizePath(p) {
  return String(p || '')
    .toLowerCase()
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
}

/**
 * 这个会话能不能注入 ECM。
 *
 * @param {string} cwd        会话工作目录（SessionHeader.cwd）
 * @param {string[]} allowCwd 放行目录；包含 '*' 表示放行全部
 * @param {string[]} [denyCwd] 拒绝目录；优先于 allowCwd
 * @returns {boolean}
 */
export function ecmLaneAllowed(cwd, allowCwd, denyCwd) {
  const c = normalizePath(cwd)
  const allow = Array.isArray(allowCwd) ? allowCwd : ['*']
  const deny = Array.isArray(denyCwd) ? denyCwd : []

  for (const d of deny) {
    const dd = normalizePath(d)
    if (!dd) continue
    if (c === dd || c.startsWith(dd + '\\')) return false
  }

  if (allow.some((a) => String(a).trim() === '*')) return true
  if (!c) return false
  for (const a of allow) {
    const aa = normalizePath(a)
    if (!aa) continue
    if (c === aa) return true
    if (c.startsWith(aa + '\\')) return true
  }
  return false
}
