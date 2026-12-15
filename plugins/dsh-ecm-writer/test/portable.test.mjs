/**
 * portable.test.mjs —— 写入器的可移植自验（不碰本体数据）
 *
 * 与 test/self-test.mjs 的分工：
 *   self-test.mjs 是**本体口径**测试（94 项，含本机 QQ/访客车道路径等夹具），用于验证本机现网；
 *   本文件只验证开源关心的四件事：默认根可移植、能写、配置的 denyCwd 生效、总线可关。
 */
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createWriter, DEFAULT_DATA_DIR, DEFAULT_DENY_CWD } from '../lib/index.js'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ecm-writer-portable-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
const checks = []
function ok(name, fn) {
  try {
    fn()
    pass += 1
    checks.push(['PASS', name])
  } catch (e) {
    checks.push(['FAIL', name + ' → ' + String((e && e.message) || e).slice(0, 160)])
  }
}

ok('1 默认落点在用户目录下、以 sessions 结尾', () => {
  assert.ok(DEFAULT_DATA_DIR.startsWith(os.homedir()), DEFAULT_DATA_DIR)
  assert.ok(DEFAULT_DATA_DIR.endsWith(path.join('10-上下文矩阵', 'sessions')), DEFAULT_DATA_DIR)
})
ok('2 默认不拒绝任何目录（开源版）', () => assert.deepStrictEqual(DEFAULT_DENY_CWD, []))

{
  const w = createWriter({ dataDir: TMP, flushMs: 15 })
  w.onEvent({ id: 'sess-A', cwd: 'D:\\work\\proj' }, { type: 'user/message', data: { text: 'hello' } })
  await sleep(80)
  ok('3 正常会话能建目录并落 index', () => {
    assert.ok(fs.existsSync(path.join(TMP, 'sess-A', 'index.json')), '缺 index.json')
  })
  w.close()
}

{
  const w = createWriter({ dataDir: TMP, flushMs: 15, denyCwd: ['D:\\secret'] })
  w.onEvent({ id: 'sess-B', cwd: 'D:\\secret\\lane' }, { type: 'user/message', data: { text: 'x' } })
  await sleep(80)
  ok('4 配置的 denyCwd 生效（不建目录）', () => assert.ok(!fs.existsSync(path.join(TMP, 'sess-B')), '被拒车道却建了目录'))
  ok('5 拒绝计数可见', () => assert.ok(w.laneSkipped >= 1, 'laneSkipped=' + w.laneSkipped))
  w.close()
}

{
  const w = createWriter({ dataDir: TMP, flushMs: 15, excludePath: path.join(TMP, 'nope.json') })
  w.onEvent({ id: 'sess-C', cwd: 'D:\\work\\proj' }, { type: 'user/message', data: { text: 'y' } })
  await sleep(80)
  ok('6 排除名单缺失不影响写入', () => assert.ok(fs.existsSync(path.join(TMP, 'sess-C', 'index.json'))))
  w.close()
}

for (const [st, name] of checks) console.log(st + ' ' + name)
console.log(`\n可移植自验：${pass}/${checks.length}`)
fs.rmSync(TMP, { recursive: true, force: true })
process.exit(pass === checks.length ? 0 : 1)
