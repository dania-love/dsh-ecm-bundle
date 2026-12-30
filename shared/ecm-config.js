/**
 * shared/ecm-config.js — 三个插件共用的「数据根」解析（唯一真源）
 *
 * 解析优先级（与 Python 工具链 tools/ecm_paths.py 保持一致）：
 *   1. 环境变量 ECM_ROOT（给所有插件一次开关）
 *   2. 插件配置的 root / dataRoot
 *   3. 默认 $DSH_HOME/ecm（DSH_HOME 缺省 ~/.dsh）
 *
 * 任何一台机器、任何用户目录都能用：代码里不写死某台机器或某个用户名的路径。
 */
import os from 'node:os'
import path from 'node:path'

export function expandHome(p) {
  let s = String(p == null ? '' : p).trim()
  if (!s) return ''
  if (s === '~') s = os.homedir()
  else if (s.startsWith('~/') || s.startsWith('~\\')) s = path.join(os.homedir(), s.slice(2))
  return path.resolve(s)
}

export function dshHome() {
  const raw = String(process.env.DSH_HOME || '').trim()
  return raw ? expandHome(raw) : path.join(os.homedir(), '.dsh')
}

export function defaultEcmRoot() {
  return path.join(dshHome(), 'ecm')
}

export function resolveEcmRoot(configRoot) {
  const env = String(process.env.ECM_ROOT || '').trim()
  if (env) return expandHome(env)
  const c = String(configRoot == null ? '' : configRoot).trim()
  if (c) return expandHome(c)
  return defaultEcmRoot()
}

export function defaultDshSessionsRoot() {
  const env = String(process.env.DSH_SESSIONS_ROOT || '').trim()
  if (env) return expandHome(env)
  return path.join(dshHome(), 'sessions')
}
