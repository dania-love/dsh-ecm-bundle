# -*- coding: utf-8 -*-
"""ecm-baseline.py —— ECM 变更基线（验证师的"当前正确状态"）

为什么要有（2026-12-04 主人令）：
  「它要知道我们对 ECM 的修改，不能说我们刚才纠错然后改正了，它把我们的改正结果判错
   然后又往老旧的地方倒回去做。」
  验证师手里如果没有"当前正确状态"的快照，就只能拿老文档去比对，结果必然把新改动判成异常，
  甚至动手"修复"回旧样。所以给它一份机器可读的基线：哪些数字是当前对的、哪些"偏差"是被接受的。

用法：
  python ecm-baseline.py            # 打印当前基线（不写）
  python ecm-baseline.py --accept   # 采信当前状态为新基线（写 ecm-expected.json）
"""
import ecm_sessions  # noqa: E402  （同目录模块：会话口径唯一实现）
from ecm_sessions import kept_sessions, excluded_sessions
import json, io, os, sys, csv, datetime

sys.stdout.reconfigure(encoding='utf-8', errors='replace')
from ecm_paths import resolve_root as _resolve_root  # 根可配：--root / ECM_ROOT / ecm.config.json / ~/.dsh/ecm
R = _resolve_root(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(R, '06-数据与记录', '结果', 'ecm-expected.json')
UNITS = os.path.join(R, '10-上下文矩阵', 'projects', 'ENG-DECOUPLE', 'units.jsonl')
SESS = os.path.join(R, '10-上下文矩阵', 'sessions')
LEDGER = os.path.join(R, '06-数据与记录', '结果', 'change-units.csv')


def jl(p):
    out = []
    try:
        for line in io.open(p, encoding='utf-8'):
            s = line.strip()
            if s:
                out.append(json.loads(s))
    except Exception:
        pass
    return out


def snapshot():
    units = jl(UNITS)
    led = []
    try:
        with io.open(LEDGER, encoding='utf-8', newline='') as f:
            led = [r for r in csv.DictReader(f) if (r.get('id') or '').strip()]
    except Exception:
        pass
    sessions = []
    for d, j in kept_sessions(R):
        sessions.append({
            'session_id': d,
            'title': j.get('title') or '',
            'cwd': j.get('cwd') or '',
            'backfill': bool(j.get('backfill')),
            'title_source': (j.get('backfill') or {}).get('title_source') if isinstance(j.get('backfill'), dict) else '',
        })
    rules = jl(os.path.join(R, '09-矩阵记忆', 'R-规则', 'rules.jsonl'))
    emm = json.load(io.open(os.path.join(R, '09-矩阵记忆', 'projects.json'), encoding='utf-8'))
    emm_ps = emm.get('projects') if isinstance(emm, dict) else emm
    try:
        inj = len(io.open(os.path.join(R, '06-数据与记录', '结果', 'r-matrix-inject.txt'), encoding='utf-8').read())
    except Exception:
        inj = 0
    tracks = {}
    for u in units:
        tracks[u.get('track') or '?'] = tracks.get(u.get('track') or '?', 0) + 1
    level3 = sorted([{'unit_id': u.get('unit_id'), 'track': u.get('track'), 'parent_unit': u.get('parent_unit')}
                     for u in units if u.get('level') == 3], key=lambda x: str(x.get('parent_unit')))
    return {
        'generated_at': datetime.datetime.now().strftime('%Y-%m-%d %H:%M'),
        'last_cu': led[-1]['id'] if led else '',
        'counts': {
            'ledger': len(led), 'units': len(units), 'sessions': len(sessions),
            'backfill_sessions': sum(1 for s in sessions if s['backfill']),
            'R': len(rules), 'R_hard': sum(1 for r in rules if r.get('kind') == 'hard'),
            'T': len(jl(os.path.join(R, '09-矩阵记忆', 'T-任务', 'units.jsonl'))),
            'L': len(jl(os.path.join(R, '09-矩阵记忆', 'L-学习', 'learning.jsonl'))),
            'B': len(jl(os.path.join(R, '09-矩阵记忆', 'B-错误', 'bl1.jsonl'))),
            'emm_projects': len(emm_ps) if isinstance(emm_ps, list) else 0,
            'r030_inject_chars': inj,
        },
        'tracks': tracks,
        'level3': level3,
        'sessions': sessions,
        # 被接受的"偏差"：这些不是异常，别去"修"
        'accepted_deviations': [
            {'what': '补档会话计数为 0', 'why': 'backfill 只写可指到源的事实，计数器留给 writer 下次运行接管',
             'session': 'session-298afa37-1e2e-4a94-9620-5d371e26803b'},
            {'what': 'EMM 任务的 session_id=blueprint-import', 'why': '文档归档导入，不是真会话；UI 标「导入归档」'},
            {'what': 'L 矩阵为空', 'why': '设计中的空，不是故障'},
            {'what': 'T/B 超过 48h 未更新', 'why': '正常停滞，WARN 即可'},
            {'what': '三级矩阵同时存在 P2-func-func 与 L2-agent-eng 两种 track',
             'why': '2026-12-04 端粒工程立项 CU-20261204-15，属 Agent-工程解耦下的三级，别并回功能-功能'},
            {'what': '矩阵 UI 行卡/徽标同行/明细树视觉', 'why': '2026-12-04 CU-20261204-09 主人验收过的样式'},
            {'what': '注入段多一行「修老问题先召回」', 'why': 'CU-20261204-05 起有意加入，预算内允许'},
            {'what': 'state.roadmap_next.lost=true', 'why': 'state.json 事故恢复时无源，如实标注（CU-20261204-14）'},
        ],
        'revert_rule': '验证师不得回退任何已记账（change-units.csv 里有 CU 号）的变更；发现疑似回退对象先报人，不许自己动手',
    }


def main():
    s = snapshot()
    # 2026-12-04 踩到：账本 157 / 投影 156 的瞬间采信了基线，结果验证师报「漂移但无新 CU」的 FAIL。
    # 规矩：账本与投影必须相等才允许 --accept（除非 --force）。先跑 ecm-build 再来。
    led = s['counts']['ledger']
    uni = s['counts']['units']
    if '--accept' in sys.argv and led != uni and '--force' not in sys.argv:
        print('REFUSED 账本 %d ≠ 投影 %d：投影还没重建，此时采信会把不一致写进基线。' % (led, uni))
        print('  正确顺序：log-cu → ecm-build（重建投影）→ ecm-baseline --accept')
        print('  确认要强行采信就加 --force（不推荐）。')
        return 4
    if '--accept' in sys.argv:
        tmp = OUT + '.tmp'
        with io.open(tmp, 'w', encoding='utf-8', newline='\n') as f:
            f.write(json.dumps(s, ensure_ascii=False, indent=1) + '\n')
        os.replace(tmp, OUT)
        print('ACCEPTED 基线已更新：', OUT)
        print('  counts:', json.dumps(s['counts'], ensure_ascii=False))
        return 0
    print('当前基线（未写盘）：')
    print(' ', json.dumps(s['counts'], ensure_ascii=False))
    print('  level3:', len(s['level3']), '条 / tracks:', json.dumps(s['tracks'], ensure_ascii=False))
    print('  sessions:', len(s['sessions']), '（补档', s['counts']['backfill_sessions'], '）')
    print('  accepted_deviations:', len(s['accepted_deviations']), '条')
    return 0


if __name__ == '__main__':
    sys.exit(main())
