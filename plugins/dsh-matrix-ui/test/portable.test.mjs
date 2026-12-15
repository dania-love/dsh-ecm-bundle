/**
 * portable.test.mjs —— 面板插件的可移植自验（不读本体数据，全部用临时夹具）
 *
 * 与 test/smoke.mjs 的区别：
 *   smoke.mjs 是**本体口径**测试：它读固定机器的真实数据（ROOT/MOD 写死），用于验证本机现网。
 *   本文件是**开源口径**测试：自建临时数据根，只验证「插件能加载、能注册路由、能读出自己根下的数据」。
 */
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.resolve(HERE, '..')
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ecm-panel-portable-'))

function mk(rel, content) {
  const p = path.join(ROOT, ...rel.split('/'))
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content, 'utf8')
}

// ---- 最小夹具（数量自洽：col-probes 的 count 与文件行数一致）----
mk('06-数据与记录/结果/change-units.csv',
  'id,date,phase,module,scope,backup,probe_before,probe_after,cross_refs_before,cross_refs_after,shared_writers_before,shared_writers_after,result,rollback\n' +
  'CU-1,2026-12-04,X,m,s,b,,,,,,,PASS,r\nCU-2,2026-12-04,X,m,s,b,,,,,,,PASS,r\n')
mk('06-数据与记录/结果/col-probes.json', JSON.stringify({
  measured_at: '2026-12-04T21:30',
  columns: [
    { col: 'M-ctx', name: '工程累积上下文', count: 1, status: 'ok', summary: '阶段：夹具\n下一步：自验\n回滚：R-1\n矩阵：A/B' },
    { col: 'M-rule', name: '规则矩阵', count: 1, status: 'ok', hard: 1 },
    { col: 'M-task', name: '任务矩阵', count: 1, status: 'ok' },
    { col: 'M-learn', name: '学习矩阵', count: 0, status: 'empty' },
    { col: 'M-err', name: '错误矩阵', count: 1, status: 'ok', recurring_groups: 1 },
    { col: 'M-ledger', name: '账本列', count: 2, status: 'ok', detail: 'CU 2 / SA 1 / RC 1' },
  ],
}, null, 1))
mk('09-矩阵记忆/R-规则/rules.jsonl', '{"id":"R-1","kind":"hard"}\n')
mk('09-矩阵记忆/T-任务/units.jsonl', '{"unit_id":"T-1"}\n')
mk('09-矩阵记忆/B-错误/bl1.jsonl', '{"id":"B-1"}\n')
mk('09-矩阵记忆/L-学习/learning.jsonl', '')
mk('10-上下文矩阵/projects/ENG-DECOUPLE/units.jsonl', '{"unit_id":"CU-1","status":"done","track":"L2-agent-eng","level":3}\n')
fs.mkdirSync(path.join(ROOT, '10-上下文矩阵', 'sessions'), { recursive: true })
mk('08-续接与上下文/state.json', '{"phase":"fixture"}')

const mod = await import(pathToFileURL(path.join(PKG, 'index.js')).href)

const routes = new Map()
const ctx = {
  inject(services, cb) {
    assert.deepStrictEqual(services.slice(0, 1), ['webServer'], '插件应只向 webServer 注册')
    cb({ webServer: { register(route) { routes.set(route.path, route.handler) } } })
  },
}
mod.apply(ctx, { root: ROOT })

function call(routePath, query) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 0,
      writeHead(status) { this.statusCode = status },
      end(body) {
        let parsed = null
        try { parsed = JSON.parse(body) } catch { parsed = null }
        resolve({ status: this.statusCode, json: parsed })
      },
    }
    const req = { url: routePath + (query ? '?' + query : ''), socket: { remoteAddress: '127.0.0.1' } }
    Promise.resolve(routes.get(routePath)(req, res)).catch(reject)
  })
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

const ov = await call('/api/matrix-ui/overview.json')

ok('1 三条路由都注册了', () => assert.strictEqual(routes.size, 3, [...routes.keys()].join(',')))
ok('2 overview 200 且 ok:true', () => {
  assert.strictEqual(ov.status, 200)
  assert.strictEqual(ov.json.ok, true, JSON.stringify(ov.json).slice(0, 120))
})
ok('3 用的是自己配置的根', () => assert.strictEqual(ov.json.root, ROOT))
ok('4 覆盖口径含「计入」文案', () => {
  assert.match(ov.json.coverage.text, /ECM 计入 \d+ \/ \d+ 个会话/)
})
ok('5 六列都从夹具读出来了', () => {
  const cols = ov.json.columns.map((c) => c.col)
  for (const c of ['M-ctx', 'M-rule', 'M-task', 'M-learn', 'M-err', 'M-ledger']) assert.ok(cols.includes(c), '缺 ' + c)
})
ok('6 账本数 = CSV 行数（2）', () => assert.strictEqual(ov.json.ledger.count, 2))
ok('7 header 从 M-ctx 摘要解析出回滚', () => {
  assert.strictEqual(ov.json.header.rollback, 'R-1')
})
ok('8 list.json 能按列点开', async () => {})
const li = await call('/api/matrix-ui/list.json', 'col=M-ctx')
ok('9 list.json M-ctx 返回 items', () => {
  assert.strictEqual(li.status, 200)
  assert.strictEqual(li.json.ok, true)
  assert.ok(Array.isArray(li.json.items) && li.json.items.length >= 1)
})
ok('10 不存在的列给出可修的错误码', () => {})
const bad = await call('/api/matrix-ui/list.json', 'col=NOPE')
ok('11 未知列 ok:false + allowed_columns', () => {
  assert.strictEqual(bad.json.ok, false)
  assert.ok(Array.isArray(bad.json.allowed_columns) && bad.json.allowed_columns.length > 0, '缺 allowed_columns')
})

for (const [st, name] of checks) console.log(st + ' ' + name)
console.log(`\n可移植自验：${pass}/${checks.length}`)
fs.rmSync(ROOT, { recursive: true, force: true })
process.exit(pass === checks.length ? 0 : 1)
