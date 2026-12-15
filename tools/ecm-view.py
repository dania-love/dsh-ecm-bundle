#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ecm-view.py —— 生成「ECM 只读视图」给人/她按需读

为什么要有：
  2026-12-04 主人定：「我明确让她读她才读，不明确让她读，不要让这个东西在不需要的时候
  每次干扰她的每轮对话。」所以**不做注入**，只产出一个固定路径、固定格式的只读文件；
  她说"查工程记录"时读它就够，不必翻原始 jsonl / 台账。

只读：只读 ECM 数据，只写这一个视图文件。数字全部带来源与时点，读不到就写「读不到」，不编。
用法：
  python ecm-view.py            # 生成
  python ecm-view.py --check    # 只比对是否过期（不写），过期返回 1
"""
import os
import io
import csv
import sys
import json
import collections

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

from ecm_paths import resolve_root as _resolve_root  # 根可配：--root / ECM_ROOT / ecm.config.json / ~/.dsh/ecm
R = _resolve_root(os.path.dirname(os.path.abspath(__file__)))
STATE = os.path.join(R, '08-续接与上下文', 'state.json')
UNITS = os.path.join(R, '10-上下文矩阵', 'projects', 'ENG-DECOUPLE', 'units.jsonl')
COLS = os.path.join(R, '06-数据与记录', '结果', 'col-probes.json')
LEDGER = os.path.join(R, '06-数据与记录', '结果', 'change-units.csv')
EMM_PJ = os.path.join(R, '09-矩阵记忆', 'projects.json')
EMM_T = os.path.join(R, '09-矩阵记忆', 'T-任务', 'units.jsonl')
OUT = os.path.join(R, '10-上下文矩阵', '_readonly', 'ecm-view.md')


def load_json(p):
    try:
        return json.load(io.open(p, encoding='utf-8'))
    except Exception:
        return {}


def load_jsonl(p):
    out = []
    try:
        for line in io.open(p, encoding='utf-8'):
            s = line.strip()
            if s:
                out.append(json.loads(s))
    except Exception:
        pass
    return out


state = load_json(STATE)
units = load_jsonl(UNITS)
cols = (load_json(COLS) or {}).get('columns') or []
ledger = []
try:
    with io.open(LEDGER, encoding='utf-8', newline='') as f:
        ledger = [r for r in csv.DictReader(f) if (r.get('id') or '').strip()]
except Exception:
    ledger = []
emm_pj = load_json(EMM_PJ)
emm_projects = emm_pj.get('projects') if isinstance(emm_pj, dict) else emm_pj
emm_units = load_jsonl(EMM_T)
emm_count = collections.Counter(u.get('project_id') for u in emm_units)

lvl = collections.Counter(u.get('level') for u in units)
trk = collections.Counter(u.get('track') for u in units)

L = []
L.append('# ECM 工程记忆 · 只读视图')
L.append('')
L.append('> 这个文件由 `tools/ecm-view.py` 生成，**只读**。查工程记录时读它即可；')
L.append('> 不要修改它，也不要修改 ECM 任何数据（要改请让工程会话或主人来做）。')
L.append('')
L.append('## 一、当前阶段')
L.append('')
L.append('- 阶段：' + str(state.get('phase') or '读不到'))
na = str(state.get('next_action') or '')
if na:
    L.append('- 下一步：' + na[:400] + ('…' if len(na) > 400 else ''))
L.append('- 回滚点：' + str(state.get('rollback') or 'G-L3RECORD-20261202'))
L.append('- 账本最新：' + (ledger[-1]['id'] if ledger else '读不到'))
L.append('')

L.append('## 二、矩阵规模')
L.append('')
L.append('- 账号本行数：%d' % len(ledger))
L.append('- 投影单元：%d（一级 %d / 二级 %d / 三级 %d）' % (
    len(units), lvl.get(1, 0), lvl.get(2, 0), lvl.get(3, 0)))
L.append('')
L.append('| 轨道 | 条数 |')
L.append('| --- | --- |')
for k, v in trk.most_common():
    L.append('| %s | %d |' % (k, v))
L.append('')

L.append('## 三、六列探针（数字来自 col-probes.json，不重算）')
L.append('')
L.append('| 列 | 值 | 状态 | 实测 |')
L.append('| --- | --- | --- | --- |')
for c in cols:
    if not isinstance(c, dict):
        continue
    L.append('| %s | %s | %s | %s |' % (
        c.get('col'), c.get('count'), c.get('status'), str(c.get('last_updated') or '')[:16]))
if not cols:
    L.append('| （读不到） | | | |')
L.append('')

L.append('## 四、最近 5 条变更')
L.append('')
for r in ledger[-5:][::-1]:
    scope = str(r.get('scope') or '').replace('\n', ' ')
    L.append('- `%s`（%s）%s' % (r.get('id'), str(r.get('date'))[:10], scope[:120]))
if not ledger:
    L.append('- （读不到）')
L.append('')

L.append('## 五、其他工程（EMM 矩阵；ECM 之外）')
L.append('')
L.append('| 工程 | id | 任务条数 |')
L.append('| --- | --- | --- |')
if isinstance(emm_projects, list) and emm_projects:
    for p in emm_projects:
        pid = str((p or {}).get('project_id') or (p or {}).get('id') or '')
        L.append('| %s | %s | %d |' % (str((p or {}).get('name') or '')[:16], pid, emm_count.get(pid, 0)))
else:
    L.append('| （读不到） | | |')
L.append('')

L.append('## 六、怎么查更细')
L.append('')
L.append('- 某个工程的任务行：在 EMM 对应 `project_id` 下筛 `09-矩阵记忆/T-任务/units.jsonl`')
L.append('- 某次改动做了什么：按 CU 号查 `06-数据与记录/结果/change-units.csv` 的 scope/backup/rollback 三列')
L.append('- 老问题时先召回：`python <数据根>\\tools\\guided-recall.py --query "<问题一句话>"`')
L.append('')
L.append('（生成器：`tools/ecm-view.py`；数据源 state/units/col-probes/change-units/EMM projects+T）')

text = '\n'.join(L) + '\n'

if '--check' in sys.argv:
    if os.path.isfile(OUT):
        old = io.open(OUT, encoding='utf-8').read()
        print('FRESH' if old == text else 'STALE（重新生成即可）')
        sys.exit(0 if old == text else 1)
    print('MISSING（还没生成过）')
    sys.exit(1)

os.makedirs(os.path.dirname(OUT), exist_ok=True)
io.open(OUT, 'w', encoding='utf-8', newline='\n').write(text)
print('WROTE', OUT, len(text), '字符')
print('规模：账本 %d / 单元 %d（1:%d 2:%d 3:%d）/ 六列 %d / EMM 工程 %d' % (
    len(ledger), len(units), lvl.get(1, 0), lvl.get(2, 0), lvl.get(3, 0),
    len(cols), len(emm_projects) if isinstance(emm_projects, list) else 0))
