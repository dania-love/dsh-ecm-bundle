/**
 * render.test.mjs —— dsh-ecm-inject 自验（造样本，不信"看起来对"）
 *
 * 覆盖七条会真出事的路径：
 *   ① 预算压缩后六列必须还在（契约不能被预算静默吃掉）
 *   ② 缺文件 → 空串，不抛
 *   ③ 坏 JSON → 空串，不抛
 *   ④ 列数组为空 → 空串
 *   ⑤ 「上次压缩」行被带进注入
 *   ⑥ 「当前层 live」被带进注入
 *   ⑦ 车道闸门：* / 具体目录 / 前缀边界 / deny 优先
 * 另有一条防回归：随包文件里不许出现本机绝对路径。
 *
 * 跑法：node "<本仓库>/plugins/dsh-ecm-inject/test/render.test.mjs"
 */
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { renderProbeInject, missingColumns, COLUMNS, DEFAULT_MAX_CHARS } from '../lib/render.js'
import { ecmLaneAllowed } from '../lib/lanes.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.resolve(HERE, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ecm-inject-test-'))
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

function writeJson(name, obj) {
  const p = path.join(tmp, name)
  fs.writeFileSync(p, JSON.stringify(obj), 'utf8')
  return p
}

const cols = [
  { col: 'M-ctx', name: '工程累积上下文', count: 262, query: 'python tools/ecm-resume.py', summary: '长'.repeat(400) },
  { col: 'M-rule', name: '规则矩阵', count: 30, hard: 22, query: 'python tools/r-matrix.py' },
  { col: 'M-task', name: '任务矩阵', count: 241, query: 'python tools/bl1-recall.py' },
  { col: 'M-learn', name: '学习矩阵', count: 0, status: 'empty' },
  { col: 'M-err', name: '错误矩阵', count: 207, recurring_groups: 3, query: 'python tools/bl1-recall.py' },
  { col: 'M-ledger', name: '账本列', count: 185, query: 'python tools/log-cu.py' },
]
const probes = writeJson('col-probes.json', { measured_at: '2026-12-04T21:20', columns: cols })

// ① 默认预算下六列齐全（不压缩）
ok('1 六列齐全（默认预算）', () => {
  const text = renderProbeInject(probes, { maxChars: DEFAULT_MAX_CHARS })
  assert.ok(text.length > 0, '不应该为空')
  assert.deepStrictEqual(missingColumns(text), [], '缺列：' + missingColumns(text).join(','))
  assert.ok(text.includes('M-learn 学习矩阵 0（空）'), '空列应标 0（空）')
})

// ①b 极小预算下六列仍然齐全（这是硬契约）
ok('1b 极小预算仍保留六列', () => {
  const text = renderProbeInject(probes, { maxChars: 400 })
  assert.ok(text.length <= 400, '超预算：' + text.length)
  assert.deepStrictEqual(missingColumns(text), [], '缺列：' + missingColumns(text).join(','))
})

// ② 缺文件 → ''
ok('2 缺文件返回空串', () => {
  assert.strictEqual(renderProbeInject(path.join(tmp, 'nope.json')), '')
})

// ③ 坏 JSON → ''
ok('3 坏 JSON 返回空串', () => {
  const p = path.join(tmp, 'bad.json')
  fs.writeFileSync(p, '{not json', 'utf8')
  assert.strictEqual(renderProbeInject(p), '')
})

// ④ 空列 → ''
ok('4 空列返回空串', () => {
  const p = writeJson('empty.json', { columns: [] })
  assert.strictEqual(renderProbeInject(p), '')
})

// ⑤ 压缩行
ok('5 带上次压缩行', () => {
  const cur = writeJson('index.json', { last_compaction: { head: '在修面板口径', seq: 7, shadowed_tokens: 305000 } })
  const text = renderProbeInject(probes, { currentJsonPath: cur })
  assert.ok(text.includes('上次压缩：在修面板口径'), '缺压缩行')
  assert.ok(text.includes('-305k tok'), '缺压缩体量')
})

// ⑥ live 当前层
ok('6 带当前层 live 三行', () => {
  const lp = path.join(tmp, 'live.jsonl')
  fs.writeFileSync(lp, [
    JSON.stringify({ at: '2026-12-04T21:00:00+08:00', goal: '抽注入插件', track: 'L2-agent-eng', next: '跑自验' }),
    JSON.stringify({ bad: 'line' }),
    JSON.stringify({ at: '2026-12-04T21:05:00+08:00', scope: '写 render.js' }),
  ].join('\n'), 'utf8')
  const text = renderProbeInject(probes, { livePath: lp })
  assert.ok(text.includes('当前层（live）：'), '缺 live 段')
  assert.ok(text.includes('抽注入插件'), '缺 live 内容')
})

// ⑦ 车道闸门
ok('7a 默认 * 放行任意目录', () => {
  assert.strictEqual(ecmLaneAllowed('D:\\any\\where', ['*']), true)
})
ok('7b 空 cwd 默认 deny（白名单模式）', () => {
  assert.strictEqual(ecmLaneAllowed('', ['D:\\通用办公']), false)
})
ok('7c 前缀边界：子目录放行、同前缀不同目录不放行', () => {
  assert.strictEqual(ecmLaneAllowed('D:\\通用办公', ['D:\\通用办公']), true)
  assert.strictEqual(ecmLaneAllowed('D:\\通用办公\\子目录', ['D:\\通用办公']), true)
  assert.strictEqual(ecmLaneAllowed('D:\\通用办公X', ['D:\\通用办公']), false)
})
ok('7d deny 优先于 allow', () => {
  assert.strictEqual(ecmLaneAllowed('D:\\通用办公\\x', ['*'], ['D:\\通用办公']), false)
})

// ⑧ 随包文件里不许有本机绝对路径（开源防回归）
// 2026-12-04 核验员指出：原来只扫 5 个文件、不扫测试自己，而 package.json 的 files[] 把测试也列为随包文件。
// 现改成**按 package.json.files[] 全量扫**；黑名单字面量用拼接构造，免得检测器数据本身被判成泄漏。
const PRIVATE_MARKS = ['C:' + '\\' + 'Users', 'D:' + '\\' + 'Users', 'E:' + '\\' + 'Users']
ok('8 随包文件无本机绝对路径（按 files[] 全量）', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8'))
  const listed = Array.isArray(pkg.files) ? pkg.files : ['index.js']
  const files = listed.map((f) => path.join(PKG, f)).filter((p) => fs.existsSync(p) && fs.statSync(p).isFile())
  assert.ok(files.length >= 4, '随包文件数异常：' + files.length)
  const bad = []
  for (const f of files) {
    const t = fs.readFileSync(f, 'utf8')
    for (const mark of PRIVATE_MARKS) {
      if (t.includes(mark)) bad.push(path.basename(f) + ':' + mark)
    }
  }
  assert.deepStrictEqual(bad, [], '发现本机路径：' + bad.join('，'))
})

for (const [st, name] of checks) console.log(st + ' ' + name)
console.log(`\n自验：${pass}/${checks.length}`)
fs.rmSync(tmp, { recursive: true, force: true })
process.exit(pass === checks.length ? 0 : 1)
