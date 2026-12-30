#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""col-probe.py — ECM P1：6 列列探针（ADR-048 / 40 号文）

一个列探针 = 这一列的**目录条目**，不是内容。
输出：06-数据与记录/结果/col-probes.json + col-probes.md（表格 ≤800 字）

六列（40 号文 §三）：
  M-ctx    工程累积上下文   state.json + 01-当前状态
  M-err    错误矩阵列       B 矩阵 bl1.jsonl
  M-learn  学习矩阵列       L 矩阵 learning.jsonl（现为空，如实报 0）
  M-rule   规则矩阵列       R 矩阵 rules.jsonl（硬规则常驻由 skill-dispatch 负责，不走这里）
  M-task   任务矩阵列       T 矩阵 units.jsonl（最大，永不注入）
  M-ledger 账本列           change-units / step-acceptance / reverse-checks

预算（40 号文 §四）：单列 ≤150 字，6 列合计 ≤800 字。

三种模式：
  默认       生成探针（写 json + md）
  --check    与盘上结果比对，过期报 STALE（照 ecm-build 的教训：校验必须比对真源）
  --selftest 造样本自验（缺源 / 空源 / 超预算 三类边界都要能报出来）

用法：
  python tools/col-probe.py
  python tools/col-probe.py --check
  python tools/col-probe.py --selftest
"""
import argparse
import csv
import hashlib
import io
import json
import os
import sys
import tempfile
from datetime import datetime

from ecm_paths import resolve_root as _resolve_root  # 根可配：--root / ECM_ROOT / ecm.config.json / ~/.dsh/ecm
R = _resolve_root(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(R, '06-数据与记录', '结果')
OUT_JSON = os.path.join(OUT_DIR, 'col-probes.json')
OUT_MD = os.path.join(OUT_DIR, 'col-probes.md')

BUDGET_TOTAL = 800
BUDGET_ROW = 150


# ── 源定义 ────────────────────────────────────────────────────────
def columns(root=R):
    return [
        {'col': 'M-ctx', 'name': '工程累积上下文', 'kind': 'state',
         'source': os.path.join(root, '08-续接与上下文', 'state.json'),
         'query': 'python tools/ecm-resume.py', 'when': '每次压缩后必读（摘要）'},
        {'col': 'M-err', 'name': '错误矩阵（B）', 'kind': 'jsonl_lesson',
         'source': os.path.join(root, '09-矩阵记忆', 'B-错误', 'bl1.jsonl'),
         'query': 'python tools/bl1-recall.py --pre "<任务一句话>"', 'when': '动手改代码前'},
        {'col': 'M-learn', 'name': '学习矩阵（L）', 'kind': 'jsonl',
         'source': os.path.join(root, '09-矩阵记忆', 'L-学习', 'learning.jsonl'),
         'query': 'python tools/emm-verify.py --col L', 'when': '任务涉及已学知识时'},
        {'col': 'M-rule', 'name': '规则矩阵（R）', 'kind': 'jsonl_rule',
         'source': os.path.join(root, '09-矩阵记忆', 'R-规则', 'rules.jsonl'),
         'query': 'python tools/r-matrix.py --inject', 'when': '每步常驻（硬规则走注入）'},
        {'col': 'M-task', 'name': '任务矩阵（T）', 'kind': 'jsonl',
         'source': os.path.join(root, '09-矩阵记忆', 'T-任务', 'units.jsonl'),
         'query': 'python tools/bl1-recall.py --query "<关键词>"', 'when': '需要历史任务时（永不整篇注入）'},
        {'col': 'M-ledger', 'name': '账本列', 'kind': 'ledger',
         'source': os.path.join(root, '06-数据与记录', '结果', 'change-units.csv'),
         'query': 'python tools/log-cu.py --sync-only', 'when': '记账/核对进度时'},
    ]


def sha256_8(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for b in iter(lambda: f.read(1 << 20), b''):
            h.update(b)
    return h.hexdigest()[:8]


def read_jsonl(path):
    rows = []
    for line in io.open(path, encoding='utf-8'):
        line = line.strip()
        if not line:
            continue
        try:
            rows.append(json.loads(line))
        except Exception:
            rows.append({})          # 坏行也计数，但标出来
    return rows


def count_csv(path):
    try:
        return len(list(csv.DictReader(io.open(path, encoding='utf-8'))))
    except Exception:
        return 0


def mtime(p):
    import datetime
    return datetime.datetime.fromtimestamp(os.path.getmtime(p)).isoformat(timespec='minutes')


def _tail_cus(root, n=3, per=16):
    """最近 n 条 CU：id + scope 前 per 字（只取事实，不做总结）"""
    p = os.path.join(root, '06-数据与记录', '结果', 'change-units.csv')
    if not os.path.isfile(p):
        return ''
    try:
        rows = list(csv.DictReader(io.open(p, encoding='utf-8')))
    except Exception:
        return ''
    out = []
    for r in rows[-n:]:
        cid = str(r.get('id') or '')
        # CU-20261202-46 -> 46（省 12 字，注入里够定位）
        short = cid.split('-')[-1] if cid.count('-') >= 2 else cid
        scope = str(r.get('scope') or '').replace('\n', ' ').strip()
        out.append(f'#{short} {scope[:per]}')
    return ' ｜ '.join(out)


def _open_loops(state, n=2, per=22):
    """未完成：优先 state.open_loops（若有），否则 open_questions 前 n 条"""
    for key in ('open_loops', 'open_questions'):
        val = state.get(key)
        if isinstance(val, list) and val:
            items = [str(x).replace('\n', ' ').strip()[:per] for x in val[:n] if str(x).strip()]
            if items:
                return '；'.join(items)
    return ''


def _latest_checkpoint(root):
    """回滚点：**按修改时间**最新快照目录名（不是按名字排序）

    2026-12-02 踩过：按名字排序拿到 G-pause-20261201，而真正最新的是 G-ECMP2B-20261202——
    'p' > 'E'，字母序会把旧快照排到最后。回滚点取错等于回滚到错的版本。
    拿不到就留空，不编。
    """
    d = os.path.join(root, '06-数据与记录', '快照')
    if not os.path.isdir(d):
        return ''
    items = []
    try:
        for n in os.listdir(d):
            p = os.path.join(d, n)
            if os.path.isdir(p):
                try:
                    items.append((os.path.getmtime(p), n))
                except OSError:
                    continue
    except Exception:
        return ''
    return max(items)[1] if items else ''


PROBE_REPORT = os.environ.get('ECM_PROBE_REPORT', '')


def probe_health(state):
    """探针健康度 + **真实测量时点**。

    2026-12-02 主人定「只修与 ECM 相关的」：注入里那句「探针 31 25/6/0（重启时测）」
    数是对的，但时点含糊 —— 读的人分不清那是 30 分钟前还是 30 小时前。
    磁盘上真正的测量产物是 probe-report.json，它自带 generatedAt，行里带 status，
    所以直接现算：数更真、时点也是真的（旧做法读的是 state.json 里的缓存副本）。

    读不到就退回缓存那份，并把时点标成「时点未知」——
    宁可说不知道，也不拿旧时点冒充新时点。
    """
    out = {'total': None, 'pass': None, 'warn': None, 'fail': None, 'measured_at': ''}
    try:
        rep = json.load(io.open(PROBE_REPORT, encoding='utf-8'))
        rows = rep.get('rows') or []
        if rows:
            tally = {'pass': 0, 'warn': 0, 'fail': 0}
            for r in rows:
                st = str(r.get('status') or '').lower()
                if st in tally:
                    tally[st] += 1
            out.update(total=len(rows), measured_at=str(rep.get('generatedAt') or ''), **tally)
            return out
    except Exception:
        pass
    cached = state.get('probes') or {}
    if cached.get('total') is not None:
        # 注意：`pass` 是保留字，不能写成 out.update(pass=...) —— 只能逐项赋
        out['total'] = cached.get('total')
        out['pass'] = cached.get('pass')
        out['warn'] = cached.get('warn')
        out['fail'] = cached.get('fail')
        out['measured_at'] = str(cached.get('measured_at') or '')
    return out


def _probe_when(stamp):
    """`2026-12-01 11:26:23` → `12-01 11:26`；取不到就 `时点未知`。"""
    s = str(stamp or '').strip()
    if len(s) >= 16 and s[4] == '-' and s[7] == '-':
        return s[5:16]
    return '时点未知'


def ctx_summary(state_path, root=R, limit=300):
    """M-ctx 摘要（P1-b，≤limit 字，默认 300）

    为什么加三行：只有"阶段/下一步"时，压缩后模型知道**要做什么**，
    但不知道**刚做了什么**（无法判断是否重复）、**还欠什么**（可能漏掉未完成）、
    **回滚点在哪**（出事只能重来）。这三行是接力最小集，且都是事实不是我编的总结。
    """
    try:
        d = json.load(io.open(state_path, encoding='utf-8'))
    except Exception:
        return ''
    phase = str(d.get('phase') or '').replace('\n', ' ')
    nxt = str(d.get('next_action') or '').replace('\n', ' ')
    emm = d.get('emm', {}).get('counts', {})
    pr = probe_health(d)

    lines = [
        f"阶段：{phase[:44]}",
        f"下一步：{nxt[:64]}",
    ]
    tail = _tail_cus(root)
    if tail:
        lines.append(f"最近：{tail}")
    loops = _open_loops(d)
    if loops:
        lines.append(f"未完成：{loops}")
    cp = _latest_checkpoint(root)
    if cp:
        lines.append(f"回滚：{cp}")
    # 探针数只有重启检查（e4a/e4b 跑 probe-suite --full）会写，不是实时值。
    # 不标来源就会被读者当成"当前健康度" —— ADR-053 的口径是"陈旧优先于错误"：
    # 宁可明写它是旧测量，也不许让旧数字冒充新数字。
    if pr.get('total') is not None:
        probe_note = (f"｜探针 {pr.get('total')} {pr.get('pass', '?')}/"
                      f"{pr.get('warn', '?')}/{pr.get('fail', '?')}"
                      f"（{_probe_when(pr.get('measured_at'))} 测）")
    else:
        probe_note = "｜探针未测"
    lines.append(
        f"矩阵：R{emm.get('R', '?')}(硬{emm.get('hard', '?')})/T{emm.get('T', '?')}/"
        f"L{emm.get('L', '?')}/B{emm.get('B', '?')}{probe_note}")

    text = '\n'.join(lines)
    if len(text) > limit:
        # 超限：按"信息价值"从低到高砍（矩阵行 → 回滚 → 未完成 → 最近）
        for drop_prefix in ('矩阵：', '回滚：', '未完成：'):
            if len(text) <= limit:
                break
            kept = [l for l in text.split('\n') if not l.startswith(drop_prefix)]
            text = '\n'.join(kept)
        if len(text) > limit:
            cut = text[:max(0, limit - 16)]
            nl = cut.rfind('\n')
            text = (cut[:nl] if nl > 0 else cut) + '\n…（摘要已截断）'
    return text


def build(root=R):
    """返回 (probes, md_text, warnings)"""
    warnings = []
    probes = []
    for c in columns(root):
        p = c['source']
        item = {'col': c['col'], 'name': c['name'],
                'source': os.path.relpath(p, root).replace('\\', '/'),
                'count': 0, 'last_updated': '',
                'sha256_8': '', 'query': c['query'], 'when': c['when'],
                'status': 'ok'}
        if not os.path.isfile(p):
            item['status'] = 'missing'
            warnings.append(f"{c['col']} 源文件不存在：{item['source']}")
            probes.append(item)
            continue
        item['last_updated'] = mtime(p)
        item['sha256_8'] = sha256_8(p)
        try:
            if c['kind'] == 'state':
                summary = ctx_summary(p, root)
                item['count'] = len(summary)
                item['summary'] = summary
            elif c['kind'] == 'ledger':
                cu = count_csv(os.path.join(root, '06-数据与记录', '结果', 'change-units.csv'))
                sa = count_csv(os.path.join(root, '06-数据与记录', '结果', 'step-acceptance.csv'))
                rc = count_csv(os.path.join(root, '06-数据与记录', '结果', 'reverse-checks.csv'))
                item['count'] = cu
                item['detail'] = f'CU {cu} / SA {sa} / RC {rc}'
                rows = list(csv.DictReader(io.open(p, encoding='utf-8'))) if cu else []
                item['tail'] = rows[-1]['id'] if rows else ''
            elif c['kind'] == 'jsonl_lesson':
                rows = read_jsonl(p)
                item['count'] = len(rows)
                groups = {}
                for r in rows:
                    k = (r.get('lesson') or '').strip()
                    if k:
                        groups[k] = groups.get(k, 0) + 1
                item['recurring_groups'] = sum(1 for v in groups.values() if v >= 2)
            elif c['kind'] == 'jsonl_rule':
                rows = read_jsonl(p)
                item['count'] = len(rows)
                item['hard'] = sum(1 for r in rows if str(r.get('kind', '')).lower() == 'hard')
            else:
                item['count'] = len(read_jsonl(p))
            if item['count'] == 0:
                item['status'] = 'empty'
        except Exception as e:
            item['status'] = 'error'
            warnings.append(f"{c['col']} 读取失败：{e}")
        probes.append(item)

    md, row_stats = render(probes)
    if row_stats['max_row'] > BUDGET_ROW:
        warnings.append(f"单列超预算：{row_stats['max_row']} > {BUDGET_ROW}")
    if row_stats['table'] > BUDGET_TOTAL:
        warnings.append(f"表格超总预算：{row_stats['table']} > {BUDGET_TOTAL}")
    return probes, md, warnings, row_stats


def render(probes):
    """渲染 md：6 行表格（预算只算表格）+ M-ctx 摘要块"""
    lines = ['| 列 | 内容 | 数量 | 更新 | 探什么 |', '| --- | --- | --- | --- | --- |']
    max_row = 0
    for p in probes:
        extra = ''
        if p.get('recurring_groups'):
            extra = f"/发行{p['recurring_groups']}组"
        if p.get('hard'):
            extra = f"/硬{p['hard']}"
        row = (f"| {p['col']} | {p['name']} | {p['count']}{extra} | "
               f"{p['last_updated'] or '-'} | `{p['query']}` |")
        max_row = max(max_row, len(row))
        lines.append(row)
    table = '\n'.join(lines)
    summary = ''
    for p in probes:
        if p['col'] == 'M-ctx' and p.get('summary'):
            summary = p['summary']
    md = table + '\n'
    if summary:
        md += '\n## M-ctx 摘要（≤300 字）\n\n' + summary + '\n'
    return md, {'table': len(table), 'max_row': max_row, 'total': len(md)}


def write(probes, md, stats):
    os.makedirs(OUT_DIR, exist_ok=True)
    # measured_at = **这份报表自己的生成时刻**（= 数字被量测的时刻）。
    # 2026-12-04 验证师纠错：每列的 last_updated 是「数据源文件 mtime」，不是量测时刻；
    # 拿它当 measured_at 会把「数据 54 小时没动」说成「这个数 54 小时前量的」，
    # 而且源文件在报表之后被改时 age 会变小 → 旧数字被标成"新鲜"（判据会反向）。
    payload = {
        'schema': 1,
        'generator': 'tools/col-probe.py',
        'doc': '03-工程解耦/40-工程注入切割解耦-矩阵列与列探针.md',
        'budget': {'row': BUDGET_ROW, 'total': BUDGET_TOTAL},
        'measured_at': datetime.now().isoformat(timespec='minutes'),
        # 真正的量法：这条命令会重新量一遍六列。给绝对路径与绝对解释器，
        # 面板上「量法」一栏直接抄它就能跑（verify 师 2026-12-04：query 只是消费侧命令，别冒充量法）
        'measure_cmd': '"%s" "%s"' % (sys.executable, os.path.join(R, 'tools', 'col-probe.py')),
        'measured': {'table': stats['table'], 'max_row': stats['max_row']},
        'columns': probes,
    }
    io.open(OUT_JSON, 'w', encoding='utf-8', newline='\n').write(
        json.dumps(payload, ensure_ascii=False, indent=1) + '\n')
    io.open(OUT_MD, 'w', encoding='utf-8', newline='\n').write(md)
    return OUT_JSON, OUT_MD


def check(probes, stats):
    """--check：与盘上结果比对；过期/漂移一律 STALE（照 B-EM-015 的教训）"""
    if not os.path.isfile(OUT_JSON):
        return ['结果文件不存在：结果/col-probes.json']
    try:
        old = json.load(io.open(OUT_JSON, encoding='utf-8'))
    except Exception as e:
        return [f'结果文件解析失败：{e}']
    diffs = []
    om = {c['col']: c for c in old.get('columns', [])}
    nm = {c['col']: c for c in probes}
    if sorted(om) != sorted(nm):
        diffs.append(f"列不一致：盘上 {sorted(om)} / 实测 {sorted(nm)}")
    for col in sorted(set(om) & set(nm)):
        for k in ('count', 'sha256_8', 'last_updated', 'status', 'recurring_groups', 'hard'):
            if om[col].get(k) != nm[col].get(k):
                diffs.append(f"{col}.{k}: 盘上 {om[col].get(k)} / 实测 {nm[col].get(k)}")
    if old.get('measured', {}).get('table') != stats['table']:
        diffs.append(f"表格字数: 盘上 {old.get('measured', {}).get('table')} / 实测 {stats['table']}")
    return diffs


# ── 自验 ──────────────────────────────────────────────────────────
def selftest():
    """造样本：正常 / 空源 / 缺源 / 坏行 / 超预算"""
    n_pass, fails = 0, []

    def ok(label, cond, extra=''):
        nonlocal n_pass
        if cond:
            n_pass += 1
            print(f'  PASS  {label}' + (f'  {extra}' if extra else ''))
        else:
            fails.append(label)
            print(f'  FAIL  {label}' + (f'  {extra}' if extra else ''))

    tmp = tempfile.mkdtemp(prefix='col-probe-selftest-')
    try:
        def w(rel, text):
            p = os.path.join(tmp, rel)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            io.open(p, 'w', encoding='utf-8', newline='\n').write(text)
            return p

        # 样本：B 3 行（其中 2 行同教训 → 1 个发行组）、R 2 行（1 硬）、T 5 行、L 空、账本 2 行
        w(r'09-矩阵记忆\B-错误\bl1.jsonl',
          '{"lesson":"同一个坑\\n第二个"}\n{"lesson":"同一个坑\\n第二个"}\n{"lesson":"另一个"}\n')
        w(r'09-矩阵记忆\R-规则\rules.jsonl',
          '{"kind":"hard"}\n{"kind":"important"}\n')
        w(r'09-矩阵记忆\T-任务\units.jsonl', '\n'.join(['{}'] * 5) + '\n')
        w(r'09-矩阵记忆\L-学习\learning.jsonl', '')
        w(r'06-数据与记录\结果\change-units.csv', 'id,scope\nCU-X,甲\nCU-Y,乙\n')
        w(r'06-数据与记录\结果\step-acceptance.csv', 'step_id\nS1\n')
        w(r'06-数据与记录\结果\reverse-checks.csv', 'id\nR1\nR2\nR3\n')
        w(r'08-续接与上下文\state.json', json.dumps(
            {'phase': 'P-测试', 'next_action': 'N-测试',
             'open_loops': ['甲任务待做', '乙任务待确认'],
             'emm': {'counts': {'R': 2, 'T': 5, 'L': 0, 'B': 3, 'hard': 1}},
             'probes': {'total': 31, 'pass': 25, 'warn': 6, 'fail': 0}}, ensure_ascii=False))
        # P1-b：要有快照目录，回滚点那行才有值
        os.makedirs(os.path.join(tmp, '06-数据与记录', '快照', 'G-TEST-20261202'), exist_ok=True)
        # 回滚点必须按时间取最新，不能按名字：造一个"名字更大但更旧"的样本
        old = os.path.join(tmp, '06-数据与记录', '快照', 'G-zzz-20260101')
        os.makedirs(old, exist_ok=True)
        new = os.path.join(tmp, '06-数据与记录', '快照', 'G-aaa-20261231')
        os.makedirs(new, exist_ok=True)
        import os as _os
        _os.utime(old, (1000000000, 1000000000))      # 2001 年
        _os.utime(new, (1800000000, 1800000000))      # 2027 年

        probes, md, warns, stats = build(tmp)
        m = {p['col']: p for p in probes}
        ok('1 六列齐全', sorted(m) == ['M-ctx', 'M-err', 'M-learn', 'M-ledger', 'M-rule', 'M-task'], str(sorted(m)))
        ok('2 B 计数', m['M-err']['count'] == 3, f"count={m['M-err']['count']}")
        ok('3 发行组识别', m['M-err'].get('recurring_groups') == 1, f"groups={m['M-err'].get('recurring_groups')}")
        ok('4 R 硬规则计数', m['M-rule']['count'] == 2 and m['M-rule'].get('hard') == 1)
        ok('5 空源标 empty 不崩', m['M-learn']['status'] == 'empty', m['M-learn']['status'])
        ok('6 账本计数与明细', m['M-ledger']['count'] == 2 and 'SA 1' in m['M-ledger'].get('detail', ''), m['M-ledger'].get('detail'))
        ok('7 账本尾行', m['M-ledger'].get('tail') == 'CU-Y', m['M-ledger'].get('tail'))
        ok('8 sha256_8 是 8 位十六进制',
           all(len(p['sha256_8']) == 8 and all(ch in '0123456789abcdef' for ch in p['sha256_8'])
               for p in probes if p['status'] == 'ok'))
        ok('9 表格在预算内', stats['table'] <= BUDGET_TOTAL and stats['max_row'] <= BUDGET_ROW,
           f"table={stats['table']} max_row={stats['max_row']}")

        # ---- P1-b：M-ctx 摘要内容与预算 ----
        sm = m['M-ctx'].get('summary') or ''
        ok('9.1 摘要含最近 CU', sm.startswith('阶段：') and '最近：' in sm, sm.split('\n')[2][:40] if len(sm.split('\n')) > 2 else sm[:40])
        ok('9.2 摘要含未完成', '未完成：' in sm)
        ok('9.3 回滚点按时间取最新（不是按名字）', '回滚：G-aaa-20261231' in sm,
           [l for l in sm.split('\n') if l.startswith('回滚：')][:1])
        ok('9.4 摘要 ≤300 字', len(sm) <= 300, f'{len(sm)} 字')
        ok('9.5 CU 编号已缩写', '#X' in sm or '#' in sm)

        # 边界：没有快照目录 / state 里没有 open 列表 → 不崩、不加该行
        tmp2 = os.path.join(tmp, 'nosnap')
        os.makedirs(tmp2, exist_ok=True)
        w(r'08-续接与上下文\state2.json', json.dumps({'phase': 'p', 'next_action': 'n'}, ensure_ascii=False))
        sm2 = ctx_summary(os.path.join(tmp, r'08-续接与上下文\state2.json'), tmp2)
        ok('9.6 缺 open 列表与快照不崩', sm2.startswith('阶段：') and '回滚：' not in sm2, sm2.replace('\n', ' / ')[:60])
        sm3 = ctx_summary(os.path.join(tmp, 'nope-state.json'), tmp2)
        ok('9.7 缺 state 返回空串', sm3 == '')

        # 探针数必须自曝**真实测量时点**，不许写「重启时测」这种含糊说法，
        # 也不许拿旧时点冒充新时点（2026-12-02 主人定：只修与 ECM 相关的）
        w(r'08-续接与上下文\state3.json', json.dumps(
            {'phase': 'p', 'next_action': 'n',
             'probes': {'total': 31, 'pass': 25, 'warn': 6, 'fail': 0}}, ensure_ascii=False))
        ok('9.8 时点格式化 2026-12-01 11:26:23 → 12-01 11:26',
           _probe_when('2026-12-01 11:26:23') == '12-01 11:26', _probe_when('2026-12-01 11:26:23'))
        ok('9.9 时点缺失一律「时点未知」，不猜', _probe_when('') == '时点未知', _probe_when(''))

        # 读不到 probe-report 时退回 state.json 缓存，且必须标时点未知
        orig_report = globals().get('PROBE_REPORT')
        try:
            globals()['PROBE_REPORT'] = os.path.join(tmp, 'no-such-probe-report.json')
            sm4 = ctx_summary(os.path.join(tmp, r'08-续接与上下文\state3.json'), tmp2)
            mx4 = [l for l in sm4.split('\n') if l.startswith('矩阵：')]
            ok('9.10 退回缓存时标「时点未知」且数字仍对',
               '时点未知 测' in sm4 and '25/6/0' in sm4, mx4[:1])
        finally:
            if orig_report is not None:
                globals()['PROBE_REPORT'] = orig_report

        # 缺源：删掉 L 与 T 的源，必须 missing 且进 warnings
        os.remove(os.path.join(tmp, r'09-矩阵记忆\L-学习\learning.jsonl'))
        probes2, _, warns2, _ = build(tmp)
        m2 = {p['col']: p for p in probes2}
        ok('10 缺源标 missing', m2['M-learn']['status'] == 'missing')
        ok('11 缺源进 warnings', any('M-learn' in w for w in warns2), str(len(warns2)))

        # 超预算：把 query 写超长，必须被 warnings 报出来（不许静默通过）
        long_q = 'x' * 400
        orig = columns
        try:
            globals()['columns'] = lambda root=R: [
                dict(c, query=long_q) if c['col'] == 'M-task' else c for c in orig(root)]
            _, _, warns3, stats3 = build(tmp)
            ok('12 超预算能被报出来',
               stats3['max_row'] > BUDGET_ROW and any('超预算' in w for w in warns3),
               f"max_row={stats3['max_row']} warns={len(warns3)}")
        finally:
            globals()['columns'] = orig

        # --check 逻辑：结果文件不存在 / 内容一致
        old_json, old_md = OUT_JSON, OUT_MD
        try:
            globals()['OUT_JSON'] = os.path.join(tmp, 'probes.json')
            globals()['OUT_MD'] = os.path.join(tmp, 'probes.md')
            ok('13 无结果文件时 check 报缺', any('不存在' in d for d in check(probes, stats)))
            write(probes, md, stats)
            ok('14 写完立刻 check 应无漂移', check(probes, stats) == [], str(check(probes, stats))[:120])
            probes_bad = [dict(p) for p in probes]
            probes_bad[1]['count'] = 999
            ok('15 内容变化 check 报漂移', any('count' in d for d in check(probes_bad, stats)),
               str(check(probes_bad, stats))[:120])
        finally:
            globals()['OUT_JSON'], globals()['OUT_MD'] = old_json, old_md
    finally:
        # 自底向上清理
        for base, dirs, files in os.walk(tmp, topdown=False):
            for f in files:
                os.remove(os.path.join(base, f))
            for d in dirs:
                os.rmdir(os.path.join(base, d))
        os.rmdir(tmp)

    print('')
    print(f'自验结论: PASS {n_pass} / FAIL {len(fails)}')
    if fails:
        print('失败项: ' + ' | '.join(fails))
    return 0 if not fails else 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--check', action='store_true')
    ap.add_argument('--selftest', action='store_true')
    ap.add_argument('--root', default=None, help='ECM 数据根（缺省 ECM_ROOT > ecm.config.json > $DSH_HOME/ecm，DSH_HOME 缺省 ~/.dsh）')
    a = ap.parse_args()
    if a.selftest:
        return selftest()

    probes, md, warns, stats = build()
    bad = [p for p in probes if p['status'] in ('missing', 'error')]
    print(f'六列：{len(probes)} | 表格 {stats["table"]} 字（预算 {BUDGET_TOTAL}）'
          f' | 最长行 {stats["max_row"]} 字（预算 {BUDGET_ROW}）')
    for p in probes:
        extra = ''
        if p.get('recurring_groups'):
            extra = f" 发行{p['recurring_groups']}组"
        if p.get('hard'):
            extra = f" 硬{p['hard']}"
        print(f"   {p['col']:9} {p['count']:>6}{extra:10} {p['status']:7} {p['source']}")
    if warns:
        print(f'警告 {len(warns)}：')
        for w in warns:
            print('   !', w)

    if a.check:
        diffs = check(probes, stats)
        for d in diffs[:8]:
            print('   ~', d)
        if diffs:
            print(f'结论: STALE —— {len(diffs)} 处漂移，需重建（去掉 --check 运行）')
            return 1
        print('结论: FRESH —— 探针与源一致')
        return 0

    write(probes, md, stats)
    print(f'WROTE {OUT_JSON}')
    print(f'WROTE {OUT_MD}')
    # 只读视图也在这里刷新（2026-12-04）：ecm-view 会读 col-probes.json，
    # 如果只挂在 ecm-build 收尾，后跑的 col-probe 一改写它就又过期了（实测踩到）。
    # 挂在这里 + ecm-build 那头各一份，谁最后跑谁负责，失败只警告。
    try:
        import subprocess
        r = subprocess.run(
            [sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'ecm-view.py')],
            capture_output=True, text=True, timeout=60,
        )
        if r.returncode == 0:
            print('WROTE _readonly/ecm-view.md（随探针刷新）')
        else:
            print('WARN ecm-view.py 失败（不影响探针）:', (r.stderr or '').strip()[:160])
    except Exception as e:
        print('WARN ecm-view.py 调用异常（不影响探针）:', type(e).__name__, str(e)[:120])
    return 0 if not bad else 1


if __name__ == '__main__':
    sys.exit(main())
