# -*- coding: utf-8 -*-
r"""ecm-audit.py —— ECM 实时性兜底核查（第二个开关）

主人 2026-12-04 定：定时任务 + 子智能体每小时核查一次，看的不是"代码写没写"，
而是"ECM 现在这套东西还自洽吗"：面板更新态、ECM/EMM 数据一致、门禁新鲜度、
机制（车道闸/只读视图/召回）是否还在。核查完由会话决定是否更新 ECM。

输出两样：
  · 人读的 markdown（stdout）
  · 机器读的 JSON（<数据根>\06-数据与记录\结果\ecm-audit.json）
退出码：0=全 PASS / 1=有 FAIL / 2=有 WARN 但无 FAIL
"""
import ecm_sessions  # noqa: E402  （同目录模块：会话口径唯一实现）
from ecm_sessions import kept_sessions, excluded_sessions
import json, io, os, subprocess, sys, time, glob, datetime

sys.stdout.reconfigure(encoding='utf-8', errors='replace')
PY = sys.executable
from ecm_paths import (isolation_root, project_id as _project_id,
                       resolve_root as _resolve_root)
T = os.path.dirname(os.path.abspath(__file__))
R = _resolve_root(T)
PROJECT_ID = _project_id(T)
# 分体安装（2026-12-05 P7 发现）：tools 按脚本位置解析，不按数据根推。
OUT = os.path.join(R, '06-数据与记录', '结果', 'ecm-audit.json')

# 根不存在时给可读报错，而不是在写 JSON 那一步抛 FileNotFoundError（2026-12-04 空根测试暴露）。
# 退出码 3 = 环境问题（与 0/2/1 的 PASS/WARN/FAIL 语义区分开）。
if not os.path.isdir(R):
    print('ECM 根不存在：%s' % R)
    print('用 --root <dir>、环境变量 ECM_ROOT、或仓库根的 ecm.config.json 指定；默认 $DSH_HOME/ecm（DSH_HOME 缺省 ~/.dsh）')
    sys.exit(3)
if not os.path.isdir(os.path.join(R, '06-数据与记录')):
    print('ECM 根存在但没有数据目录：%s' % os.path.join(R, '06-数据与记录'))
    print('先跑一次 scaffold（初始化目录与 CSV 表头），或换一个根')
    sys.exit(3)

rows = []   # (level, name, detail)


def has_tool(name):
    return os.path.isfile(os.path.join(T, name))


def add(level, name, detail=''):
    rows.append({'level': level, 'name': name, 'detail': str(detail)[:300]})


def _ledger_rows(root):
    """空实例判定：账本一行都没有 = 新装未开始记账。"""
    try:
        import csv
        with io.open(os.path.join(root, '06-数据与记录', '结果', 'change-units.csv'),
                     encoding='utf-8', newline='') as f:
            return sum(1 for r in csv.DictReader(f) if (r.get('id') or '').strip())
    except Exception:
        return 0


def run(name, args, want=0, empty_ok=False):
    try:
        _env = dict(os.environ)
        _env['ECM_ROOT'] = R   # 子工具必须用同一个根，否则回落到默认根（2026-12-05 P7 发现）
        p = subprocess.run([PY] + args, capture_output=True, text=True, timeout=180,
                           encoding='utf-8', errors='replace', env=_env)
        tail = (p.stdout or '').strip().splitlines()
        tail = tail[-1] if tail else ''
        if p.returncode != want and empty_ok and _ledger_rows(R) < 3:
            add('WARN', name, '样本不足（账本 <3 行），记够 3 条后自动生效｜' + tail)
            return
        if p.returncode == want:
            add('PASS', name, tail)
        else:
            add('FAIL', name, 'exit=%d %s %s' % (p.returncode, tail, (p.stderr or '')[:120]))
        return p.returncode
    except Exception as e:
        add('FAIL', name, '%s: %s' % (type(e).__name__, e))
        return -1


def load(p):
    try:
        return json.load(io.open(p, encoding='utf-8'))
    except Exception:
        return None


def jsonl(p):
    out = []
    try:
        for line in io.open(p, encoding='utf-8'):
            s = line.strip()
            if s:
                out.append(json.loads(s))
    except Exception:
        pass
    return out


# ── 1. 三道门禁新鲜度 ───────────────────────────────────────────
run('门禁 ecm-build --check', [os.path.join(T, 'ecm-build.py'), '--check'])
run('门禁 col-probe --check', [os.path.join(T, 'col-probe.py'), '--check'])
run('门禁 ecm-view --check', [os.path.join(T, 'ecm-view.py'), '--check'])

# ── 2. 车道闸与排除索引 ────────────────────────────────────────
run('车道闸 越界检查', [os.path.join(T, 'ecm-exclude-check.py')])
run('排除索引 新鲜度', [os.path.join(T, 'ecm-exclude-sync.py'), '--check'])

# ── 3. 覆盖率与绑定 ────────────────────────────────────────────
if has_tool('ecm-coverage-audit.py'):
    run('覆盖率审计', [os.path.join(T, 'ecm-coverage-audit.py')])
else:
    add('WARN', '覆盖率审计', '未随包 ecm-coverage-audit.py（开源裁剪版）；跳过')

# ── 4. 机制是否还在（不只看文件在，看能不能跑）─────────────────
run('机制 guided-recall 自验', [os.path.join(T, 'guided-recall.py'), '--selftest'], empty_ok=True)

# ── 5. 数据一致性（自己算，不靠工具自述）───────────────────────
ledger = []
try:
    import csv
    with io.open(os.path.join(R, '06-数据与记录', '结果', 'change-units.csv'), encoding='utf-8', newline='') as f:
        ledger = [r for r in csv.DictReader(f) if (r.get('id') or '').strip()]
except Exception:
    pass
units = jsonl(os.path.join(R, '10-上下文矩阵', 'projects', PROJECT_ID, 'units.jsonl'))
sess_dirs = [d for d, _idx in kept_sessions(R)]
sess_excluded = excluded_sessions(R)
rules = jsonl(os.path.join(R, '09-矩阵记忆', 'R-规则', 'rules.jsonl'))
emm_pj = load(os.path.join(R, '09-矩阵记忆', 'projects.json')) or {}
emm_ps = emm_pj.get('projects') if isinstance(emm_pj, dict) else emm_pj
emm_units = jsonl(os.path.join(R, '09-矩阵记忆', 'T-任务', 'units.jsonl'))

add('PASS' if len(ledger) == len(units) else 'WARN', '账本行数 vs 投影单元数',
    '账本 %d / 单元 %d' % (len(ledger), len(units)))
add('PASS' if sess_dirs else 'WARN', 'ECM 会话目录', '%d 个' % len(sess_dirs))
# 口径透明：被排除的会话必须看得见，不许悄悄少算（主人 2026-12-04 A 方案）
add('PASS', 'ECM 会话口径（排除自检/子智能体）',
    '计入 %d / 排除 %d%s' % (len(sess_dirs), len(sess_excluded),
                              '（' + '；'.join('%s: %s' % (d[:20], w) for d, w in sess_excluded[:4]) + '）'
                              if sess_excluded else ''))
add('PASS' if rules else 'WARN', 'R 规则矩阵', '%d 条（hard %d）' % (
    len(rules), sum(1 for r in rules if r.get('kind') == 'hard')))
add('PASS' if isinstance(emm_ps, list) and emm_ps else 'WARN', 'EMM 工程表',
    '%d 个 / T 任务 %d 条' % (len(emm_ps) if isinstance(emm_ps, list) else 0, len(emm_units)))

# 补档会话完整性（ComfyUI 会话 2026-12-04 补进来的，别被 writer 重写时抹掉关键字段）
backfill = []
for d in sess_dirs:
    ip = os.path.join(R, '10-上下文矩阵', 'sessions', d, 'index.json')
    j = load(ip)
    if isinstance(j, dict) and j.get('backfill'):
        backfill.append(d)
add('PASS', '补档会话', ('%d 个：' % len(backfill) + ', '.join(x[:20] for x in backfill)) if backfill else '无')

# ── 5b. 注入层（ECM 段在不在、R-030 是否真进了注入）──────────
if has_tool('measure-lane-prompt.py'):
    try:
        _env2 = dict(os.environ)
        _env2['ECM_ROOT'] = R
        p = subprocess.run([PY, os.path.join(T, 'measure-lane-prompt.py'), '--lane', 'eng'],
                           capture_output=True, text=True, timeout=180,
                           encoding='utf-8', errors='replace', env=_env2)
        line = (p.stdout or '').strip().splitlines()[0] if (p.stdout or '').strip() else ''
        add('PASS' if ('ECM=True' in line and 'R矩阵=True' in line) else 'FAIL',
            '注入段含 ECM 与 R 矩阵', line[:180])
    except Exception as e:
        add('WARN', '注入段含 ECM 与 R 矩阵', '%s: %s' % (type(e).__name__, e))
else:
    add('WARN', '注入段含 ECM 与 R 矩阵', '未随包 measure-lane-prompt.py（开源裁剪版）；跳过活体注入量测')

try:
    t = io.open(os.path.join(R, '06-数据与记录', '结果', 'r-matrix-inject.txt'), encoding='utf-8').read()
    add('PASS' if t.strip() else 'WARN', '规则矩阵注入文件',
        '%d 字%s' % (len(t), '' if t.strip() else '（空文件）'))
except Exception as e:
    add('WARN', '规则矩阵注入文件', '未生成（可选；开源版不提供生成它的 measure-lane-prompt.py）')

# ── 6. 源数据新鲜度（超过 48h 视为过期，写入 WARN 供人判断）────
def age_h(p):
    try:
        return (time.time() - os.path.getmtime(p)) / 3600.0
    except Exception:
        return None

for label, rel in [('T-任务', r'09-矩阵记忆\T-任务\units.jsonl'),
                   ('B-错误', r'09-矩阵记忆\B-错误\bl1.jsonl'),
                   ('L-学习', r'09-矩阵记忆\L-学习\learning.jsonl')]:
    a = age_h(os.path.join(R, rel))
    if a is None:
        add('WARN', '新鲜度 ' + label, '读不到')
    else:
        add('PASS' if a <= 48 else 'WARN', '新鲜度 ' + label, '%.1fh' % a)

# ── 7. 面板契约（running GUI 端口不固定，只查数据契约文件是否齐）──
# ── 6.5 机制守夜（2026-12-04 主人令：三件新机制必须进审计，不能靠人记得跑）────────
# 1) 泄漏巡检（判据③）：跑 ecm-leak-scan，活数据面必须 0
# 2) 使用回路（判据②）：ecm-usage-loops.jsonl 至少一条且能指到已记账 CU
# 3) 活跃副本登记（F-12 类）：_active-copies.json 的 active 文件必须存在
# 4) 隔离区巡检：隔离区（ecm-isolation）存在且不在 ECM 数据面内；尚未创建只记 WARN
# 5) 探针报表自述字段：col-probes.json 必须带 measured_at 与 measure_cmd
import subprocess

leak_py = os.path.join(T, 'ecm-leak-scan.py')
if os.path.isfile(leak_py):
    _env3 = dict(os.environ)
    _env3['ECM_ROOT'] = R
    pr = subprocess.run([sys.executable, leak_py], capture_output=True, text=True,
                        encoding='utf-8', errors='replace', timeout=180, env=_env3)
    out = (pr.stdout or '').strip()
    live_zero = ('活数据 0' in out) or ('活数据面命中 0' in out)
    tail = out.splitlines()[-1] if out.splitlines() else 'no-output'
    add('PASS' if (pr.returncode == 0 and live_zero) else 'FAIL', '泄漏巡检（判据③）',
        '活数据面=%s｜%s' % ('0' if live_zero else '有命中', tail[:100]))
else:
    add('WARN', '泄漏巡检（判据③）', 'ecm-leak-scan.py 不存在')

loops = os.path.join(R, '06-数据与记录', '结果', 'ecm-usage-loops.jsonl')
if os.path.isfile(loops):
    lr = [json.loads(l) for l in io.open(loops, encoding='utf-8') if l.strip()]
    okc = [r for r in lr if r.get('change_cu') and any(x.get('id') == r['change_cu'] for x in ledger)]
    add('PASS' if okc else 'WARN', '使用回路（判据②）',
        '%d 条记录，%d 条能指到已记账 CU' % (len(lr), len(okc)))
else:
    add('WARN', '使用回路（判据②）', '还没有 ecm-usage-loops.jsonl')

acj = load(os.path.join(R, '10-上下文矩阵', '_active-copies.json'))
if isinstance(acj, dict) and acj.get('items'):
    bad_ac = [it.get('id') for it in acj['items']
              if it.get('active') and not os.path.isfile(str(it['active']))]
    pending = [it.get('id') for it in acj['items'] if it.get('status') == 'needs-review']
    add('PASS' if not bad_ac else 'FAIL', '活跃副本登记（F-12 类）',
        '%d 条；active 不存在 %d；待人工确认 %d%s'
        % (len(acj['items']), len(bad_ac), len(pending),
           ('（' + ','.join(bad_ac) + '）') if bad_ac else ''))
else:
    add('WARN', '活跃副本登记（F-12 类）', '缺少 _active-copies.json')

ISO = isolation_root(R)
iso_abs = os.path.normcase(os.path.abspath(ISO))
root_abs = os.path.normcase(os.path.abspath(R))
iso_in_ecm = iso_abs == root_abs or iso_abs.startswith(root_abs.rstrip(os.sep) + os.sep)
if not os.path.isdir(ISO):
    add('WARN', '隔离区巡检', '尚未创建：%s（首次有内部会话被隔离时由 ecm-lane-heal.py 生成）' % ISO)
elif iso_in_ecm:
    add('FAIL', '隔离区巡检', '隔离区在 ECM 数据面内：%s' % ISO)
else:
    add('PASS', '隔离区巡检', '存在=True 在ECM外=True path=%s' % ISO)

cpj = load(os.path.join(R, '06-数据与记录', '结果', 'col-probes.json'))
if isinstance(cpj, dict):
    add('PASS' if (cpj.get('measured_at') and cpj.get('measure_cmd')) else 'WARN', '探针报表自述字段',
        'measured_at=%s measure_cmd=%s' % (bool(cpj.get('measured_at')), bool(cpj.get('measure_cmd'))))
else:
    add('FAIL', '探针报表自述字段', 'col-probes.json 读不到')

need = ['col-probes.json', 'change-units.csv', 'ecm-runtime-snapshot.json', 'recall-log.jsonl']
have = [n for n in need if os.path.isfile(os.path.join(R, '06-数据与记录', '结果', n))]
add('PASS' if len(have) >= 3 else 'WARN', '面板数据契约文件', '%d/%d 存在：%s' % (len(have), len(need), ','.join(have)))

# ── 8. 变更基线（2026-12-04 主人令）──────────────────────────────
# 验证师必须先知道"当前正确状态"，否则会拿老标准把已改对的东西判成错、再回退回去。
# 判据：与 ecm-expected.json 不一致时，看账本尾部有没有**新 CU**：
#   有 → CHANGED（已记账的变更，采信即可，别回退）
#   没有 → FAIL（真漂移，没人记账就变了数据）
EXP = os.path.join(R, '06-数据与记录', '结果', 'ecm-expected.json')
exp = load(EXP)
if not exp:
    add('WARN', '变更基线 ecm-expected.json', '不存在：先跑 tools/ecm-baseline.py --accept')
else:
    cur = {
        'ledger': len(ledger), 'units': len(units), 'sessions': len(sess_dirs),
        'R': len(rules), 'R_hard': sum(1 for r in rules if r.get('kind') == 'hard'),
        'emm_projects': len(emm_ps) if isinstance(emm_ps, list) else 0,
        'T': len(emm_units),
    }
    base = exp.get('counts') or {}
    diffs = {k: [base.get(k), cur.get(k)] for k in cur if base.get(k) != cur.get(k)}
    cur_last = ledger[-1]['id'] if ledger else ''
    if not diffs:
        add('PASS', '与变更基线一致', str(cur))
    elif cur_last and cur_last != exp.get('last_cu'):
        add('CHANGED', '相对基线有变化，且已有新 CU 记账（属正常演进，别回退）',
            '变化=%s；当前 last_cu=%s / 基线 last_cu=%s。确认后跑 tools/ecm-baseline.py --accept 采信'
            % (json.dumps(diffs, ensure_ascii=False), cur_last, exp.get('last_cu')))
    else:
        add('FAIL', '相对基线漂移但账本没有新 CU（无人记账的数据变化）',
            json.dumps(diffs, ensure_ascii=False))

# ── 汇总 ─────────────────────────────────────────────────────
fails = [r for r in rows if r['level'] == 'FAIL']
warns = [r for r in rows if r['level'] == 'WARN']
chgs = [r for r in rows if r['level'] == 'CHANGED']
summary = {
    'checked_at': datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
    'result': 'FAIL' if fails else ('WARN' if warns else ('CHANGED' if chgs else 'PASS')),
    'pass': sum(1 for r in rows if r['level'] == 'PASS'),
    'warn': len(warns),
    'fail': len(fails),
    'changed': len(chgs),
    'items': rows,
    'counts': {
        'ledger': len(ledger), 'units': len(units), 'sessions': len(sess_dirs),
        'rules': len(rules), 'emm_projects': len(emm_ps) if isinstance(emm_ps, list) else 0,
        'emm_units': len(emm_units), 'backfill_sessions': len(backfill),
    },
}
os.makedirs(os.path.dirname(OUT), exist_ok=True)
io.open(OUT, 'w', encoding='utf-8', newline='\n').write(json.dumps(summary, ensure_ascii=False, indent=1) + '\n')

# ── 审计历史与「连续无 FAIL」 ─────────────────────────────────────────────
# 为什么要有（2026-12-04 验证师提问）：转正的判据①是「连续 3 次无 FAIL」，
# 但盘上原来只有最新一份 ecm-audit.json，历史直接被覆盖 → 这条判据**无法自证**。
# 现在每次运行追加一行到 ecm-audit-history.jsonl（append-only），并当场算出连续次数。
HIST = os.path.join(R, '06-数据与记录', '结果', 'ecm-audit-history.jsonl')
# 谁跑的这次审计（2026-12-04 补）：判据①说的是「连续 3 次**验证师**核查无 FAIL」，
# 如果把我自己的手工运行也算进去，这条判据就被稀释了。用环境变量区分，默认 manual。
ACTOR = str(os.environ.get('ECM_AUDIT_ACTOR') or 'manual').strip().lower()
summary['history_file'] = HIST
summary['actor'] = ACTOR
try:
    io.open(HIST, 'a', encoding='utf-8', newline='\n').write(json.dumps({
        'at': summary['checked_at'], 'result': summary['result'], 'fail': summary['fail'],
        'warn': summary['warn'], 'changed': summary.get('changed', 0), 'actor': ACTOR,
        'last_cu': ledger[-1]['id'] if ledger else '', 'sessions': len(sess_dirs),
    }, ensure_ascii=False) + '\n')
except Exception:
    pass

streak, total, streak_v, total_v = 0, 0, 0, 0
try:
    rows_h = [json.loads(l) for l in io.open(HIST, encoding='utf-8') if l.strip()]
    total = len(rows_h)
    for rec in reversed(rows_h):
        if rec.get('result') == 'FAIL' or rec.get('fail'):
            break
        streak += 1
    for rec in reversed(rows_h):
        if str(rec.get('actor') or '').lower() != 'verifier':
            continue
        total_v += 1
        if rec.get('result') == 'FAIL' or rec.get('fail'):
            break
        streak_v += 1
except Exception:
    pass
summary['streak_no_fail'] = streak
summary['history_rows'] = total
summary['verifier_streak'] = streak_v
summary['verifier_rows'] = total_v

print('## ECM 兜底核查 %s' % summary['checked_at'])
print('**结论：%s**（PASS %d / WARN %d / FAIL %d / CHANGED %d）' % (
    summary['result'], summary['pass'], summary['warn'], summary['fail'], summary.get('changed', 0)))
print('')
print('| 级别 | 项目 | 详情 |')
print('| --- | --- | --- |')
for r in rows:
    print('| %s | %s | %s |' % (r['level'], r['name'], r['detail'].replace('|', '/')))
print('')
print('计数：%s' % json.dumps(summary['counts'], ensure_ascii=False))
print('连续无 FAIL = %d 次（历史 %d 条；每次 ecm-audit 运行计一次，actor=%s）' % (
    summary['streak_no_fail'], summary['history_rows'], ACTOR))
print('验证师连续无 FAIL = %d 次（验证师运行 %d 条；判据①以这一行为准）' % (
    summary['verifier_streak'], summary['verifier_rows']))
print('JSON：%s' % OUT)
sys.exit(1 if fails else (2 if (warns or chgs) else 0))
