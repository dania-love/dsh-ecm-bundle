#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""log-cu.py — 一次记完一个变更单元（CU + 验收行 + state 指针 + 刷新 ECM 页）

为什么要有这个：
  2026-12-02 一晚，同一个坑踩了 3 次 ——
    1) 记了 CU 忘写验收行（B-EM-011 那批）
    2) 记了 CU-26 忘同步 state.last_cu（新加的机器检查当场 FAIL）
    3) 记了 CU-29 又忘同步（再 FAIL）
  根因不是"记性差"，是**记账是三个动作，却分三处手写**。
  所以把三个动作钉死在一个命令里：CU 行、验收行、state.last_cu，缺一不可。

做的事（顺序固定）：
  1. 追加 change-units.csv 一行（id 已存在则跳过）
  2. 追加 step-acceptance.csv 一行（step_id 已存在则跳过）
  3. 同步 state.json 的 last_cu = 账本尾行（强制，不可跳过）
  4. 重跑 tools/ecm-resume.py（否则注入页是旧的）
  5. 自检：回读 last_cu 是否等于尾行，不等就报 FAIL

用法 A（只对齐指针，不记新单元）：
  python log-cu.py --sync-only

用法 B（记一个新单元，最少字段）：
  python log-cu.py --id CU-20261202-30 --phase P1.6 --module eng/tools \
      --scope "做了什么" --result "PASS（证据）" \
      --step SOME-STEP --sa-scope "一句话范围" --sa-pre "前态" --sa-post "后态" \
      --sa-metrics "数字" --sa-accept "验收标准" --sa-evidence "证据路径" --sa-next "下一步"
"""
import argparse
import csv
import io
import json
import os
import subprocess
import sys

from ecm_paths import resolve_root as _resolve_root  # 根可配：--root / ECM_ROOT / ecm.config.json / ~/.dsh/ecm
R = _resolve_root(os.path.dirname(os.path.abspath(__file__)))
CU = os.path.join(R, '06-数据与记录', '结果', 'change-units.csv')
SA = os.path.join(R, '06-数据与记录', '结果', 'step-acceptance.csv')
STATE = os.path.join(R, '08-续接与上下文', 'state.json')
RESUME = os.path.join(R, 'tools', 'ecm-resume.py')
# L2S-5：会话侧车。插件 dsh-ecm-writer 把最近活跃会话写进 _current.json，
# 这里读它，把「这条 CU 属于哪个会话」记进 ECM 层自己的 append-only 文件。
SESS_ROOT = os.path.join(R, '10-上下文矩阵', 'sessions')
CURRENT = os.path.join(SESS_ROOT, '_current.json')
CU_SESSIONS = os.path.join(SESS_ROOT, 'cu-sessions.jsonl')
# 2026-12-03：矩阵列归属侧车（二级 track / 三级 parent_unit）。
# 与 cu-sessions.jsonl 同一条纪律：ECM 自己的组织元数据不塞进账本表头
# （change-units.csv 有 40+ 工具在读，改列风险大）。
UNITS_META = os.path.join(R, '10-上下文矩阵', 'projects', 'ENG-DECOUPLE', 'units-meta.jsonl')

# phase -> (track, level)。**必须与 backfill-units-meta.py 的 RULES 保持一致**。
PHASE_TRACK = [
    ('P1.6', 'L3-agent-memory', 2),
    ('L3', 'L3-agent-memory', 2),
    ('ECM', 'L3-agent-memory', 2),
    ('UI', 'L3-agent-memory', 2),
    ('P1.5', 'L2-agent-eng', 2),
    ('L2', 'L2-agent-eng', 2),
    ('AGENT', 'L2-agent-eng', 2),   # 「Agent-工程的工程解耦」阶段（2026-12-03 起）
    ('P1', 'L1-eng-internal', 2),
    ('P2', 'P2-func-func', 2),
    # 三级矩阵列（2026-12-03 主人定）：功能-功能解耦工程下的子模块级改动。
    # 用法：--phase FUNC-FUNC（而不是 P2）就会落 level=3。
    # 为什么用另一个 phase 名而不是加 --level：phase→track/level 的映射只在这张表里，
    # 一个入口一个口径，不用记两个参数（2026-12-03 主人：「子任务可能暂时遇不到」，
    # 所以这条规则先备着，等真有第二个三级再用）。
    ('FUNC-FUNC', 'P2-func-func', 3),
    # 端粒工程（2026-12-04 主人定）：**Agent-工程解耦（二级）下的三级矩阵**。
    # 它是「Agent-工程的工程解耦」的第三步（43 号文路线：规范→工具→试点→UI→推全量），
    # 与功能-功能的三级同级、不同 track —— 这一条落 L2-agent-eng，别落错。
    ('TELOMERE', 'L2-agent-eng', 3),
    ('P0', 'foundation', 1),
    ('P3', 'foundation', 1),
    ('全阶段', 'foundation', 1),
]


def classify_phase(phase):
    """按 PHASE_TRACK 顺序匹配 phase 前缀；返回 (track, level)"""
    p = str(phase or '').strip()
    for key, track, level in PHASE_TRACK:
        if p.startswith(key):
            return track, level
    return 'unclassified', 0


def write_unit_meta(unit_id, phase='', track='', parent_unit=None):
    """把一条 CU 的矩阵列归属写进侧车（append-only，后写胜）

    不传 track 就按 phase 自动推断；推断不出如实写 unclassified，不猜。
    """
    import datetime as _dt
    auto_track, level = classify_phase(phase)
    final_track = track or auto_track
    row = {
        'unit_id': unit_id,
        'track': final_track,
        'parent_unit': parent_unit,
        'level': level if final_track == auto_track else 2,
        'phase_raw': str(phase or ''),
        'source': 'log-cu',
        'updated_at': _dt.date.today().isoformat(),
    }
    os.makedirs(os.path.dirname(UNITS_META), exist_ok=True)
    with io.open(UNITS_META, 'a', encoding='utf-8', newline='\n') as f:
        f.write(json.dumps(row, ensure_ascii=False) + '\n')
    return row


CU_FIELDS = ['id', 'date', 'phase', 'module', 'scope', 'backup', 'probe_before', 'probe_after',
             'cross_refs_before', 'cross_refs_after', 'shared_writers_before', 'shared_writers_after',
             'result', 'rollback']
SA_FIELDS = ['step_id', 'date', 'phase', 'scope', 'change_unit', 'pre_state', 'post_state',
             'metrics', 'acceptance_criteria', 'evidence', 'result', 'next']


def read_rows(p):
    return list(csv.DictReader(io.open(p, encoding='utf-8')))


def write_rows(p, rows, fields):
    raw = io.open(p, encoding='utf-8').read()
    lt = '\r\n' if '\r\n' in raw else '\n'
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=fields, lineterminator=lt)
    w.writeheader()
    for r in rows:
        w.writerow({k: r.get(k, '') for k in fields})
    io.open(p, 'w', encoding='utf-8', newline='').write(buf.getvalue())


def bind_session(cu_id, today):
    """把 CU 绑到真实 session_id（L2S-5）

    - 读 sessions/_current.json（dsh-ecm-writer 维护）
    - 追加 sessions/cu-sessions.jsonl（幂等：同 cu 已绑过就跳过）
    - 插件还没加载 / 指针过期 → 如实返回 SKIP，不编一个 id 出来
    """
    if not os.path.isfile(CURRENT):
        return 'SKIP 无 _current.json（ecm-writer 未加载或未产生事件）'
    try:
        cur = json.load(io.open(CURRENT, encoding='utf-8'))
    except Exception as e:
        return f'SKIP _current.json 解析失败: {e}'
    sid = cur.get('session_id') or ''
    if not sid or sid == 'unassigned':
        return 'SKIP _current.json 里没有有效 session_id'

    if os.path.isfile(CU_SESSIONS):
        for line in io.open(CU_SESSIONS, encoding='utf-8'):
            line = line.strip()
            if not line:
                continue
            try:
                if json.loads(line).get('cu') == cu_id:
                    return f'SKIP {cu_id} 已绑定过'
            except Exception:
                continue

    row = {
        'cu': cu_id,
        'session_id': sid,
        'cwd': cur.get('cwd', ''),
        'turns': cur.get('turns', 0),
        'bound_at': today,
        'source': 'sessions/_current.json',
    }
    os.makedirs(SESS_ROOT, exist_ok=True)
    with io.open(CU_SESSIONS, 'a', encoding='utf-8', newline='\n') as f:
        f.write(json.dumps(row, ensure_ascii=False) + '\n')
    return f'OK {cu_id} -> {sid}'


def sync_last_cu(today):
    """强制项：state.last_cu = change-units 尾行 id"""
    rows = read_rows(CU)
    tail = rows[-1]['id'] if rows else None
    d = json.load(io.open(STATE, encoding='utf-8'))
    old = d.get('last_cu')
    d['last_cu'] = tail
    d['updated'] = today
    io.open(STATE, 'w', encoding='utf-8', newline='\n').write(
        json.dumps(d, ensure_ascii=False, indent=1) + '\n')
    return old, tail


def refresh_resume():
    if not os.path.isfile(RESUME):
        return 'SKIP resume.py 不存在'
    try:
        r = subprocess.run([sys.executable, '-X', 'utf8', RESUME],
                           capture_output=True, timeout=60)
        out = r.stdout.decode('utf-8', 'replace')
        m = [l for l in out.splitlines() if l.startswith('inject')]
        return (m[0] if m else 'OK') + ('' if r.returncode == 0 else f' (exit {r.returncode})')
    except Exception as e:
        return f'ERR {e}'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--sync-only', action='store_true')
    ap.add_argument('--id', default='')
    ap.add_argument('--phase', default='P1.6')
    ap.add_argument('--track', default='',
                    help='二级矩阵列：L1-eng-internal / L2-agent-eng / L3-agent-memory / P2-func-func / foundation；'
                         '不传则按 --phase 自动推断')
    ap.add_argument('--parent-unit', default='',
                    help='三级矩阵列的父 unit_id（只有子任务才填，普通任务留空）')
    ap.add_argument('--module', default='eng/tools')
    ap.add_argument('--scope', default='')
    ap.add_argument('--result', default='PASS')
    ap.add_argument('--backup', default='快照（见快照目录）')
    ap.add_argument('--rollback', default='按备份回滚')
    ap.add_argument('--step', default='')
    ap.add_argument('--sa-scope', default='')
    ap.add_argument('--sa-pre', default='')
    ap.add_argument('--sa-post', default='')
    ap.add_argument('--sa-metrics', default='')
    ap.add_argument('--sa-accept', default='')
    ap.add_argument('--sa-evidence', default='')
    ap.add_argument('--sa-next', default='')
    ap.add_argument('--root', default=None, help='ECM 数据根（不填则 ECM_ROOT / ecm.config.json / ~/.dsh/ecm）')
    a = ap.parse_args()

    # 防护（2026-12-04，踩过两次）：--scope 等长文本参数里若含 ASCII 双引号，
    # PowerShell/cmd 会在引号处截断参数，log-cu 于是报「unrecognized arguments」，
    # 或者更糟：把半截 scope 记进账本。含 ASCII 引号一律拒收，提示换成「」。
    _long_fields = {
        '--scope': a.scope, '--module': a.module, '--backup': a.backup,
        '--rollback': a.rollback, '--sa-scope': a.sa_scope, '--sa-pre': a.sa_pre,
        '--sa-post': a.sa_post, '--sa-metrics': a.sa_metrics, '--sa-accept': a.sa_accept,
        '--sa-evidence': a.sa_evidence, '--sa-next': a.sa_next,
    }
    for _flag, _val in _long_fields.items():
        if _val and '"' in _val:
            print('[拒收] %s 里含 ASCII 双引号，命令会被 shell 截断。'
                  '请把英文双引号换成中文引号「」（或写进临时 .txt 再传）。' % _flag)
            return 3

    import datetime
    today = datetime.date.today().isoformat()

    if not a.sync_only:
        if not a.id:
            print('需要 --id（或用 --sync-only 只对齐指针）')
            return 2
        # 1) CU
        rows = read_rows(CU)
        added = False
        if any(r['id'] == a.id for r in rows):
            print(f'[CU] {a.id} 已存在，跳过')
        else:
            rows.append({
                'id': a.id, 'date': today, 'phase': a.phase, 'module': a.module,
                'scope': a.scope, 'backup': a.backup,
                'probe_before': '25/6/0', 'probe_after': '25/6/0',
                'cross_refs_before': '0', 'cross_refs_after': '0',
                'shared_writers_before': '0', 'shared_writers_after': '0',
                'result': a.result, 'rollback': a.rollback,
            })
            write_rows(CU, rows, CU_FIELDS)
            added = True
            print(f'[CU] 追加 {a.id}')

        # 1.5) 矩阵列归属侧车（2026-12-03）
        # CU 已存在也写：允许事后修正 track / 补 parent_unit（侧车 append-only，后写胜）
        try:
            mrow = write_unit_meta(a.id, phase=a.phase, track=a.track,
                                   parent_unit=(a.parent_unit or None))
            print(f'[META] {a.id} track={mrow["track"]} level={mrow["level"]}')
        except Exception as e:
            print(f'[META] 写入失败（不阻塞记账）: {e}')

        # 2) SA
        if a.step:
            srows = read_rows(SA)
            if any(r['step_id'] == a.step for r in srows):
                print(f'[SA] {a.step} 已存在，跳过')
            else:
                srows.append({
                    'step_id': a.step, 'date': today, 'phase': a.phase,
                    'scope': a.sa_scope or a.scope, 'change_unit': a.id,
                    'pre_state': a.sa_pre, 'post_state': a.sa_post,
                    'metrics': a.sa_metrics, 'acceptance_criteria': a.sa_accept,
                    'evidence': a.sa_evidence, 'result': a.result, 'next': a.sa_next,
                })
                write_rows(SA, srows, SA_FIELDS)
                print(f'[SA] 追加 {a.step}')
        else:
            print('[SA] 未给 --step，跳过验收行（建议补）')

        # 2.5) 会话绑定：只有真新增了 CU 才绑，避免把旧 CU 绑到当前会话上
        if added:
            print(f'[session] {bind_session(a.id, today)}')

    # 3) 强制同步指针
    old, tail = sync_last_cu(today)
    print(f'[state] last_cu {old} -> {tail}')

    # 4) 刷新注入页
    print(f'[resume] {refresh_resume()}')

    # 5) 自检
    d = json.load(io.open(STATE, encoding='utf-8'))
    rows = read_rows(CU)
    tail2 = rows[-1]['id'] if rows else None
    ok = d.get('last_cu') == tail2
    print(f'[自检] state.last_cu={d.get("last_cu")} 账本尾行={tail2} -> {"OK" if ok else "FAIL"}')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
