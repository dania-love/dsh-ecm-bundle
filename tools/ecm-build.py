#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ecm-build.py — 把账本投影成 ECM 存储（22 号文 schema）

为什么先做这个而不是先做插件：
  L2S-5 是"接 session/event 实时写"，但 ECM 的**存储层从来没实际建过**（22 号文只有设计）。
  没有存储，插件写出来的东西没地方落。所以先把存储与投影跑通，再接实时事件。

单一真源原则：
  ECM 不是"再记一遍账"，而是把 change-units.csv + step-acceptance.csv **投影**成 unit。
  账本仍是唯一真源；ECM 是索引视图。所以本工具**只读账本、不写账本**。

目录（22 号文定的结构，编号改 10——09 已被 EMM 占用）：
  10-上下文矩阵/index.json
  10-上下文矩阵/projects/<pid>/project.json
  10-上下文矩阵/projects/<pid>/units.jsonl
  10-上下文矩阵/sessions/<sid>/index.json

已知缺口（如实标注，不假装有）：
  账本里**没有 session_id**，所以历史 CU 的 session_id 填 "unassigned"。
  从 L2S-5 起，新 unit 才由事件带真实 session_id。

用法：
  python ecm-build.py            # 建/重建
  python ecm-build.py --check    # 只校验，不写
"""
import argparse
import csv
import datetime
import hashlib
import io
import json
import os
import re
import sys

from ecm_paths import (project_id as _project_id, project_name as _project_name,
                       resolve_root as _resolve_root)
R = _resolve_root(os.path.dirname(os.path.abspath(__file__)))
ECM = os.path.join(R, '10-上下文矩阵')
CU = os.path.join(R, '06-数据与记录', '结果', 'change-units.csv')
SA = os.path.join(R, '06-数据与记录', '结果', 'step-acceptance.csv')
# 运行时快照**不放 ECM**：它读的是此刻活着的 sessions/ 目录，不是账本的函数。
# 放进 ECM 就破坏「可重建」（ADR-053 / 47 号文），所以落到结果目录。
RUNTIME = os.path.join(R, '06-数据与记录', '结果', 'ecm-runtime-snapshot.json')
T = os.path.dirname(os.path.abspath(__file__))
PID = _project_id(T)

STATUS_MAP = {'PASS': 'verified', 'FAIL': 'blocked'}


def read_csv(p):
    return list(csv.DictReader(io.open(p, encoding='utf-8')))


# ── 会话侧车（L2S-5）───────────────────────────────────────────────
# 账本 change-units.csv 的列结构有 40+ 个工具在读，改表头风险大；
# 而"这条 CU 属于哪个会话"是 ECM 自己的元数据，不是工程账。
# 所以放 ECM 层自己的 append-only 侧车：sessions/cu-sessions.jsonl
# 生产方：tools/log-cu.py（记 CU 时读 sessions/_current.json）
CU_SESSIONS = os.path.join(ECM, 'sessions', 'cu-sessions.jsonl')


def read_cu_sessions():
    """CU -> session_id 映射；坏行跳过，不因为一行坏就整表失效"""
    m = {}
    if not os.path.isfile(CU_SESSIONS):
        return m
    for line in io.open(CU_SESSIONS, encoding='utf-8'):
        line = line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except Exception:
            continue
        cu = row.get('cu') or row.get('change_unit')
        sid = row.get('session_id')
        if cu and sid and sid != 'unassigned':
            m[cu] = sid
    return m


UNITS_META = os.path.join(ECM, 'projects', PID, 'units-meta.jsonl')


def read_units_meta():
    """CU -> {track, parent_unit, level}；append-only 侧车，后写行胜

    与 cu-sessions.jsonl 同一条纪律：ECM 自己的组织元数据（属于哪条解耦线、父 unit 是谁）
    不塞进账本表头——change-units.csv 有 40+ 个工具在读，改列风险大。
    生产方：tools/backfill-units-meta.py（历史 117 条回填）／以后记 CU 时补写。
    缺这条元数据的 unit 如实标 unclassified / parent=None，不猜。
    """
    m = {}
    if not os.path.isfile(UNITS_META):
        return m
    for line in io.open(UNITS_META, encoding='utf-8'):
        line = line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except Exception:
            continue
        uid = row.get('unit_id')
        if uid:
            m[uid] = row  # append-only：后写的行覆盖前面的
    return m


def status_of(result):
    r = str(result or '').upper()
    if r.startswith('PASS'):
        return 'verified'
    if r.startswith('FAIL'):
        return 'blocked'
    if 'BASELINE' in r:
        return 'closed'
    return 'active'


def est_tokens(text):
    return int(len(str(text or '')) / 1.5)


def artifacts_of(evidence):
    """从 evidence 里抠文件路径（粗粒度，够用即可）"""
    out = []
    for tok in str(evidence or '').replace(',', '；').split('；'):
        tok = tok.strip().strip('`')
        if not tok:
            continue
        if '/' in tok or '\\' in tok:
            out.append(tok)
    return out[:8]


def build_units():
    cus = read_csv(CU)
    sas = {r['change_unit']: r for r in read_csv(SA)}
    sess = read_cu_sessions()
    meta = read_units_meta()
    units = []

    def _mask_ids(text):
        """投影里脱敏会话 id（2026-12-04）：账本是 append-only 真源不能改，
        但投影是派生件——没理由把桌宠/QQ 车道的 session-id 抄进 ECM 数据面（判据③）。"""
        if not text:
            return text
        return re.sub(r'session-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}',
                      'session-已脱敏', str(text))
    for c in cus:
        uid = c.get('id')
        sa = sas.get(uid)
        mt = meta.get(uid) or {}
        goal = (sa or {}).get('scope') or c.get('scope') or ''
        evidence = (sa or {}).get('evidence') or ''
        u = {
            'unit_id': uid,
            'project_id': PID,
            # L2S-5：侧车里有真实 id 就用真实的；没有（历史 unit）如实标 unassigned
            'session_id': sess.get(uid, 'unassigned'),
            # 矩阵列归属（2026-12-03）：二级 track / 三级 parent_unit，来自 units-meta.jsonl 侧车
            'track': mt.get('track') or 'unclassified',
            'parent_unit': mt.get('parent_unit'),
            'level': mt.get('level', 0),
            'phase': c.get('phase') or '',
            # 2026-12-03：侧车允许 display_name 覆盖 goal。
            # 为什么要这个：账本是 append-only 的真源，改一行的 scope 就得重算 hash、
            # 还会破坏「只追加」的纪律。而"这条工程叫什么名字"属于 ECM 的元数据，
            # 归侧车管（与 track/level/parent_unit 同一条纪律）。
            'goal': _mask_ids((mt.get('display_name') or goal))[:300],
            'acceptance': _mask_ids((sa or {}).get('acceptance_criteria') or '')[:300],
            'scope': _mask_ids(c.get('scope') or '')[:300],
            'evidence': _mask_ids(evidence)[:300],
            'artifacts': artifacts_of(evidence),
            'decisions': [],
            'open_loops': ((sa or {}).get('next') or ''),
            'next_action': ((sa or {}).get('next') or '')[:200],
            'status': status_of(c.get('result')),
            'tokens': est_tokens((c.get('scope') or '') + evidence),
            'hash': hashlib.sha256(
                json.dumps([uid, c.get('scope'), c.get('result')], ensure_ascii=False).encode('utf-8')
            ).hexdigest()[:16],
            'created_at': c.get('date') or '',
            'updated_at': c.get('date') or '',
            'source': {'file': '06-数据与记录/结果/change-units.csv', 'row_id': uid},
        }
        units.append(u)
    return units


REQUIRED = ['unit_id', 'project_id', 'session_id', 'phase', 'goal', 'scope', 'status', 'hash']

UNITS = os.path.join(ECM, 'projects', PID, 'units.jsonl')
CMP_FIELDS = ['status', 'goal', 'acceptance', 'evidence', 'scope', 'hash']


def staleness(units):
    """--check 必须能发现"存储过期"。

    2026-12-02 教训：--check 原来只校验内存里的结构，从没跟盘上的 units.jsonl 比过。
    于是账本已 43、存储还停在 41，--check 照样报"校验问题 0"。
    这正是"报 0 问题先怀疑脚本"那条规则的翻版：退化的校验比没有校验更危险。
    """
    if not os.path.isfile(UNITS):
        return [f'存储不存在: {UNITS}']
    old = []
    for line in io.open(UNITS, encoding='utf-8'):
        line = line.strip()
        if not line:
            continue
        try:
            old.append(json.loads(line))
        except Exception:
            return ['units.jsonl 有坏行（JSON 解析失败）']
    diffs = []
    if len(old) != len(units):
        diffs.append(f'条数不一致: 盘上 {len(old)} / 账本 {len(units)}')
    om = {u.get('unit_id'): u for u in old}
    nm = {u.get('unit_id'): u for u in units}
    only_old = sorted(set(om) - set(nm))
    only_new = sorted(set(nm) - set(om))
    if only_old:
        diffs.append(f'盘上多出: {only_old[:5]}')
    if only_new:
        diffs.append(f'盘上缺少: {only_new[:5]}')
    changed = []
    for uid in sorted(set(om) & set(nm)):
        for k in CMP_FIELDS:
            if om[uid].get(k) != nm[uid].get(k):
                changed.append(uid)
                break
    if changed:
        diffs.append(f'内容已变: {len(changed)} 条 {changed[:5]}')
    return diffs


def check(units):
    problems = []
    ids = [u['unit_id'] for u in units]
    dup = {i for i in ids if ids.count(i) > 1}
    if dup:
        problems.append(f'unit_id 重复: {sorted(dup)[:5]}')
    for u in units:
        for k in REQUIRED:
            if not u.get(k):
                problems.append(f"{u['unit_id']} 缺字段 {k}")
    no_sa = [u['unit_id'] for u in units if not u['acceptance'] and not u['evidence']]
    return problems, no_sa


def list_sessions():
    """会话流摘要（供 index.json 用）：只读各会话的 index.json，不进事件正文"""
    root = os.path.join(ECM, 'sessions')
    out = []
    if not os.path.isdir(root):
        return out
    for nm in sorted(os.listdir(root)):
        d = os.path.join(root, nm)
        if not os.path.isdir(d):
            continue
        p = os.path.join(d, 'index.json')
        if not os.path.isfile(p):
            continue
        try:
            s = json.load(io.open(p, encoding='utf-8'))
        except Exception:
            continue
        out.append({
            'session_id': s.get('session_id') or nm,
            'events': s.get('events', 0),
            'turns': s.get('turns', 0),
            'tool_calls': s.get('tool_calls', 0),
            'cwd': s.get('cwd', ''),
            'updated_at': s.get('updated_at', ''),
        })
    return out[-20:]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--check', action='store_true')
    ap.add_argument('--root', default=None, help='ECM 数据根（缺省 ECM_ROOT > ecm.config.json > $DSH_HOME/ecm，DSH_HOME 缺省 ~/.dsh）')
    a = ap.parse_args()

    units = build_units()
    problems, no_sa = check(units)
    stale = staleness(units)
    now = datetime.datetime.now().isoformat(timespec='seconds')

    print(f'账本 CU {len(units)} 条 -> ECM unit {len(units)} 条')
    print(f'校验问题: {len(problems)} | 无验收证据的 unit: {len(no_sa)}')
    for p in problems[:6]:
        print('   !', p)
    if no_sa[:5]:
        print('   无证据:', no_sa[:5])
    print(f'存储过期: {len(stale)}')
    for s in stale[:8]:
        print('   ~', s)
    real = sum(1 for u in units if u['session_id'] != 'unassigned')
    print(f'session_id: 真实 {real} / unassigned {len(units) - real}（历史 unit 保持 unassigned，不补造）')

    if a.check:
        if problems or stale:
            if stale:
                print('结论: STALE —— 盘上存储与账本不一致，需重建（去掉 --check 运行）')
            if problems:
                print('结论: FAIL —— 结构问题，重建会被拒绝，先修账本')
            return 1
        print('结论: FRESH —— 存储与账本一致')
        return 0
    if problems:
        print('有结构问题，拒绝写入')
        return 2

    pdir = os.path.join(ECM, 'projects', PID)
    os.makedirs(pdir, exist_ok=True)
    os.makedirs(os.path.join(ECM, 'sessions'), exist_ok=True)

    io.open(os.path.join(pdir, 'units.jsonl'), 'w', encoding='utf-8', newline='\n').write(
        ''.join(json.dumps(u, ensure_ascii=False) + '\n' for u in units))

    by_status = {}
    for u in units:
        by_status[u['status']] = by_status.get(u['status'], 0) + 1
    project = {
        'project_id': PID,
        'name': _project_name(T),
        'kind': 'engineering',
        'scope': '工程维护/建立 + 学术创新/研究（会话范围由 exclude 配置决定）',
        'units': len(units),
        'by_status': by_status,
        'updated_at': now,
        'source_of_truth': '06-数据与记录/结果/change-units.csv + step-acceptance.csv',
        'note': 'ECM 是账本的投影视图，不重复录入；账本改了重跑 tools/ecm-build.py',
    }
    io.open(os.path.join(pdir, 'project.json'), 'w', encoding='utf-8', newline='\n').write(
        json.dumps(project, ensure_ascii=False, indent=1) + '\n')

    index = {
        'schema_version': 2,
        'built_at': now,
        'generator': 'tools/ecm-build.py',
        'projects': [{'project_id': PID, 'name': project['name'], 'units': len(units)}],
        # v2（ADR-053）：把运行时快照从这里挪出去。
        # 原因：sessions 列表读的是此刻的 sessions/ 目录，会随写入变化 ——
        # 混在 index.json 里就导致「同样的账本重建出不同的文件」。
        'runtime_snapshot': '06-数据与记录/结果/ecm-runtime-snapshot.json',
        'known_gaps': [
            'L2S-5 之前的历史 unit 无 session_id，如实标 unassigned',
            '新 unit 的 session_id 来自 sessions/cu-sessions.jsonl（log-cu.py 写、本工具读）',
        ],
    }
    io.open(os.path.join(ECM, 'index.json'), 'w', encoding='utf-8', newline='\n').write(
        json.dumps(index, ensure_ascii=False, indent=1) + '\n')

    runtime = {
        'schema_version': 1,
        'generated_at': now,
        'generator': 'tools/ecm-build.py',
        'note': '运行时快照：读的是活的 sessions/ 目录，不是账本的函数；因此不属于 ECM 存储',
        'sessions': list_sessions(),
    }
    os.makedirs(os.path.dirname(RUNTIME), exist_ok=True)
    io.open(RUNTIME, 'w', encoding='utf-8', newline='\n').write(
        json.dumps(runtime, ensure_ascii=False, indent=1) + '\n')

    print(f'WROTE {os.path.join(pdir, "units.jsonl")}')
    print(f'WROTE {os.path.join(pdir, "project.json")}')
    print(f'WROTE {os.path.join(ECM, "index.json")}')
    print(f'WROTE {RUNTIME}')
    print(f'状态分布: {by_status}')

    # 只读视图自动刷新（2026-12-04 主人定）：
    # 她要能「按需查工程记录」，但**不许每轮注入干扰对话**，所以给它一个固定路径的只读文件。
    # 让机制做这件事（每次重建顺手刷新），不靠谁记着跑一次；失败只警告，绝不挡住重建。
    try:
        import subprocess
        r = subprocess.run(
            [sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'ecm-view.py')],
            capture_output=True, text=True, timeout=60,
        )
        if r.returncode == 0:
            line = (r.stdout or '').strip().splitlines()
            print('WROTE _readonly/ecm-view.md' + (('  ' + line[0]) if line else ''))
        else:
            print('WARN ecm-view.py 失败（不影响重建）:', (r.stderr or '').strip()[:160])
    except Exception as e:
        print('WARN ecm-view.py 调用异常（不影响重建）:', type(e).__name__, str(e)[:120])

    return 0


if __name__ == '__main__':
    sys.exit(main())
