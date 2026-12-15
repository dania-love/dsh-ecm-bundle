/**
 * mount.test.mjs —— 注入插件的挂载自验（用假 ctx，不启动 DSH 服务）
 *
 * 验证四件事：
 *   ① agent/created 时会向该 agent 自己的 systemPrompt 注册段（名字/顺序对）
 *   ② 段文本从 dataRoot 读数据（有夹具时是六列目录；无数据时是空串）
 *   ③ 车道闸门：denyCwd 命中的会话不注册
 *   ④ agent/disposed 后段被释放
 */
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.resolve(HERE, '..')
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ecm-inject-mount-'))

fs.mkdirSync(path.join(ROOT, '06-数据与记录', '结果'), { recursive: true })
fs.writeFileSync(path.join(ROOT, '06-数据与记录', '结果', 'col-probes.json'), JSON.stringify({
  measured_at: '2026-12-05T00:00',
  columns: [
    { col: 'M-ctx', name: '工程累积上下文', count: 1, status: 'ok', summary: '阶段：挂载测试' },
    { col: 'M-rule', name: '规则矩阵', count: 2, status: 'ok', hard: 1 },
    { col: 'M-task', name: '任务矩阵', count: 3, status: 'ok' },
    { col: 'M-learn', name: '学习矩阵', count: 0, status: 'empty' },
    { col: 'M-err', name: '错误矩阵', count: 4, status: 'ok' },
    { col: 'M-ledger', name: '账本列', count: 5, status: 'ok' },
  ],
}), 'utf8')

const mod = await import(pathToFileURL(path.join(PKG, 'index.js')).href)

function makeHarness(config) {
  const handlers = {}
  const sections = []
  const disposers = []
  const ctx = {
    inject(services, cb) {
      const bag = {
        sessions: { get: () => ({ header: { cwd: config.cwd } }) },
        workingDirectory: { get: () => '' },
      }
      cb(bag)
    },
    on(ev, fn) {
      handlers[ev] = fn
    },
  }
  mod.apply(ctx, config)
  const agent = {
    id: config.sid || 'sess-mount-1',
    ctx: {
      systemPrompt: {
        section(s) {
          sections.push(s)
          const d = () => {
            const i = sections.indexOf(s)
            if (i >= 0) sections.splice(i, 1)
          }
          disposers.push(d)
          return d
        },
      },
    },
  }
  handlers['agent/created'] && handlers['agent/created'].call(undefined, { agent })
  return { handlers, sections, disposers }
}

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

const h1 = makeHarness({ dataRoot: ROOT, allowCwd: ['*'], fallback: false, cwd: 'D:\\work\\proj' })

ok('1 注册了一个段', () => assert.strictEqual(h1.sections.length, 1, '实际 ' + h1.sections.length))
ok('2 段名与顺序正确', () => {
  assert.strictEqual(h1.sections[0].name, 'dsh-ecm:page')
  assert.strictEqual(h1.sections[0].order, 10152)
})
ok('3 段文本是六列目录', () => {
  const text = String(h1.sections[0].text() || '')
  for (const c of ['M-ctx', 'M-rule', 'M-task', 'M-learn', 'M-err', 'M-ledger']) {
    assert.ok(text.includes(c), '缺列 ' + c)
  }
})
ok('4 释放后段被移除', () => {
  h1.handlers['agent/disposed']({ agent: { id: 'sess-mount-1' } })
  assert.strictEqual(h1.sections.length, 0, '仍有 ' + h1.sections.length + ' 段')
})

const h2 = makeHarness({
  dataRoot: ROOT, allowCwd: ['*'], denyCwd: ['D:\\secret'], fallback: false, cwd: 'D:\\secret\\lane', sid: 'sess-mount-2',
})
ok('5 denyCwd 命中不注册', () => assert.strictEqual(h2.sections.length, 0))

const h3 = makeHarness({ dataRoot: path.join(ROOT, 'nope'), allowCwd: ['*'], fallback: false, cwd: 'D:\\work', sid: 'sess-mount-3' })
ok('6 数据根没有数据时段文本为空串（不抛）', () => {
  assert.strictEqual(h3.sections.length, 1)
  assert.strictEqual(String(h3.sections[0].text() || ''), '')
})

for (const [st, name] of checks) console.log(st + ' ' + name)
console.log(`\n挂载自验：${pass}/${checks.length}`)
fs.rmSync(ROOT, { recursive: true, force: true })
process.exit(pass === checks.length ? 0 : 1)
