#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ecm-finish-py —— 记完账之后的收尾链条（一条命令走完，顺序不许乱）

为什么要有（2026-12-04，同一个坑踩了两次）：
  log-cu 记完账 → 我直接 ecm-baseline --accept，可那时**投影还没重建**（账本 162 / 投影 161），
  基线守卫会拒收，审计随即报 STALE。顺序错了，工具没做错。
  所以把这串固化成一条命令，谁也别再凭记忆排顺序：

      python tools/ecm-finish.py            # 正常收尾
      python tools/ecm-finish.py --no-accept # 只重建不采信（想先人工看一眼用）

顺序：ecm-build → col-probe → ecm-view → ecm-baseline --accept → ecm-audit
退出码：0=全过；1=有一步失败；2=审计仅 WARN/CHANGED
"""
import os
import subprocess
import sys

sys.stdout.reconfigure(encoding='utf-8', errors='replace')
PY = sys.executable
from ecm_paths import resolve_root as _resolve_root  # 根可配：--root / ECM_ROOT / ecm.config.json / ~/.dsh/ecm
# 分体安装（2026-12-05 P7 发现）：数据根与工具目录不在一棵树里，
# tools 必须按**脚本自身位置**解析；按数据根推会在安装态找不到工具。
R = _resolve_root(os.path.dirname(os.path.abspath(__file__)))
T = os.path.dirname(os.path.abspath(__file__))
accept = '--no-accept' not in sys.argv

STEPS = [
    ('车道自愈 ecm-lane-heal（内部 cwd 会话移入隔离区）', [os.path.join(T, 'ecm-lane-heal.py')]),
    ('重建投影 ecm-build', [os.path.join(T, 'ecm-build.py')]),
    ('重算探针 col-probe', [os.path.join(T, 'col-probe.py')]),
    ('刷新只读视图 ecm-view', [os.path.join(T, 'ecm-view.py')]),
]
if accept:
    STEPS.append(('采信基线 ecm-baseline --accept', [os.path.join(T, 'ecm-baseline.py'), '--accept']))
STEPS.append(('终审 ecm-audit', [os.path.join(T, 'ecm-audit.py')]))

failed = []
for name, args in STEPS:
    _env = dict(os.environ)
    _env['ECM_ROOT'] = R   # 子步骤用同一个根
    p = subprocess.run([PY] + args, capture_output=True, text=True,
                       encoding='utf-8', errors='replace', timeout=300, env=_env)
    out = (p.stdout or '').strip().splitlines()
    tail = out[-1] if out else ''
    # ecm-audit 的「仅 WARN」退出码是 2，不算失败
    ok = p.returncode == 0 or (name.startswith('终审') and p.returncode == 2)
    print('[%s] %-28s exit=%s  %s' % ('OK' if ok else 'FAIL', name, p.returncode, tail[:120]))
    if not ok:
        failed.append(name)
        err = (p.stderr or '').strip().splitlines()
        if err:
            print('        stderr: %s' % err[-1][:160])

print()
if failed:
    print('结论：FAIL（%s 失败，先修它再继续）' % '、'.join(failed))
    sys.exit(1)
print('结论：收尾链条走完（构建→探针→视图→基线→审计），无失败步骤')
sys.exit(0)
