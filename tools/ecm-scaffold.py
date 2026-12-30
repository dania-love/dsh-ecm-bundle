# -*- coding: utf-8 -*-
"""ecm-scaffold.py —— 把空目录初始化成「可运行」的 ECM 数据根（P5）

为什么要它：开源版默认根是 `~/.dsh/ecm`，新用户装完插件是空的；
面板、注入、审计都要求固定目录与固定列，手工建容易漏（漏一条就报「读不到」而不是「还没初始化」）。
本脚本只做一件事：按固定清单建目录与初始文件，**已存在的不覆盖**（幂等）。

用法：
  python ecm-scaffold.py                     # 初始化默认根（~/.dsh/ecm）
  python ecm-scaffold.py --root D:\\ecm-data  # 指定根
  python ecm-scaffold.py --force             # 覆盖已存在文件（谨慎）
  python ecm-scaffold.py --selftest          # 造临时根自验（5 项）

退出码：0=成功；2=自验失败；3=环境问题（根不可写）。
"""
import io
import json
import os
import shutil
import sys
import tempfile

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

from ecm_paths import project_id, project_name, resolve_root

TOOLS = os.path.dirname(os.path.abspath(__file__))

SA_HEADER = ('step_id,date,phase,scope,change_unit,pre_state,post_state,metrics,'
             'acceptance_criteria,evidence,result,next\n')

CSV_HEADER = ('id,date,phase,module,scope,backup,probe_before,probe_after,'
              'cross_refs_before,cross_refs_after,shared_writers_before,shared_writers_after,'
              'result,rollback\n')

SIX_COLUMNS = [
    ('M-ctx', '工程累积上下文'),
    ('M-rule', '规则矩阵'),
    ('M-task', '任务矩阵'),
    ('M-learn', '学习矩阵'),
    ('M-err', '错误矩阵'),
    ('M-ledger', '账本列'),
]


def plan():
    """返回 {相对路径: 内容}；内容为 '' 表示只建空文件。"""
    pid = project_id(TOOLS)
    probes = {
        'schema': 1,
        'measured_at': '',
        'columns': [
            {'col': c, 'name': n, 'count': 0, 'status': 'empty'} for c, n in SIX_COLUMNS
        ],
    }
    state = {
        'schema': 1,
        'phase': 'init',
        'next_action': '用 log-cu.py 记第一条变更',
        'last_cu': '',
    }
    return {
        '06-数据与记录/结果/change-units.csv': CSV_HEADER,
        '06-数据与记录/结果/col-probes.json': json.dumps(probes, ensure_ascii=False, indent=1) + '\n',
        '06-数据与记录/结果/ecm-expected.json': '',
        '06-数据与记录/结果/step-acceptance.csv': SA_HEADER,
        '09-矩阵记忆/projects.json': json.dumps({'version': 1, 'projects': []}, ensure_ascii=False, indent=1) + '\n',
        '10-上下文矩阵/_exclude-sessions.json': json.dumps({'schema': 1, 'ids': []}, ensure_ascii=False, indent=1) + '\n',
        '09-矩阵记忆/R-规则/rules.jsonl': '',
        '09-矩阵记忆/T-任务/units.jsonl': '',
        '09-矩阵记忆/B-错误/bl1.jsonl': '',
        '09-矩阵记忆/L-学习/learning.jsonl': '',
        '10-上下文矩阵/projects/%s/units.jsonl' % pid: '',
        '10-上下文矩阵/sessions/.keep': '',
        '08-续接与上下文/state.json': json.dumps(state, ensure_ascii=False, indent=1) + '\n',
    }


def scaffold(root, force=False, quiet=False):
    root = os.path.abspath(root)
    made, skipped = [], []
    mapping = plan()
    for rel, content in mapping.items():
        p = os.path.join(root, *rel.split('/'))
        if os.path.isfile(p) and not force:
            skipped.append(rel)
            continue
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with io.open(p, 'w', encoding='utf-8', newline='\n') as f:
            f.write(content)
        made.append(rel)
    if not quiet:
        print('ECM 数据根：%s' % root)
        print('  新建 %d 个文件，跳过已存在 %d 个' % (len(made), len(skipped)))
        for m in made:
            print('    + ' + m)
        if skipped:
            print('  （已存在，未覆盖；要覆盖加 --force）')
        print('\n下一步：')
        print('  1) 记一条变更：python log-cu.py --id CU-1 --phase P1 --module <文件> --scope <做了什么> --result PASS --rollback <怎么撤>')
        print('  2) 一条命令收尾：python ecm-finish.py --root "%s"' % root)
        print('  项目：%s（id=%s；要换名字改 ecm.config.json 的 project_id / project_name）'
              % (project_name(TOOLS), project_id(TOOLS)))
    return made, skipped


def selftest():
    tmp = tempfile.mkdtemp(prefix='ecm-scaffold-')
    checks = []
    try:
        made, _ = scaffold(tmp, quiet=True)
        checks.append(('1 首次初始化建满清单', len(made) == len(plan())))
        checks.append(('2 账本表头是 14 列', open(os.path.join(tmp, '06-数据与记录', '结果', 'change-units.csv'),
                                              encoding='utf-8').readline().strip().count(',') == 13))
        again, skipped = scaffold(tmp, quiet=True)
        checks.append(('3 再跑一次幂等（全跳过）', len(again) == 0 and len(skipped) == len(plan())))
        probes = json.load(io.open(os.path.join(tmp, '06-数据与记录', '结果', 'col-probes.json'), encoding='utf-8'))
        cols = [c['col'] for c in probes['columns']]
        checks.append(('4 探针含六列', cols == [c for c, _ in SIX_COLUMNS]))
        # 用审计器验证「scaffold 出来的根不会让工具崩」
        import subprocess
        audit = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'ecm-audit.py')
        r = subprocess.run([sys.executable, audit, '--root', tmp], capture_output=True, text=True,
                           encoding='utf-8', errors='replace', timeout=180)
        ok = r.returncode in (0, 1, 2) and 'Traceback' not in (r.stdout or '') + (r.stderr or '')
        checks.append(('5 scaffold 后审计可运行（不崩）', ok))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    fail = 0
    for name, ok in checks:
        print(('PASS ' if ok else 'FAIL ') + name)
        if not ok:
            fail += 1
    print('\n自验：%d/%d' % (len(checks) - fail, len(checks)))
    return 0 if fail == 0 else 2


def main():
    if '--selftest' in sys.argv:
        sys.exit(selftest())
    force = '--force' in sys.argv
    root = resolve_root(os.path.dirname(os.path.abspath(__file__)))
    if os.path.exists(root) and not os.path.isdir(root):
        print('目标不是目录：%s' % root)
        sys.exit(3)
    try:
        scaffold(root, force=force)
    except OSError as e:
        print('初始化失败（根不可写？）：%s' % e)
        sys.exit(3)
    sys.exit(0)


if __name__ == '__main__':
    main()
