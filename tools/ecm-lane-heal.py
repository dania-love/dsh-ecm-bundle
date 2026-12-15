# -*- coding: utf-8 -*-
"""ecm-lane-heal.py —— 车道自愈：把 cwd 落在 DSH 内部目录的会话从 ECM 里移出（2026-12-05）

为什么要有：
  每次 DSH 重启都会生成一个 cwd = `<DSH_HOME>\\profiles\\...` 的引导会话。写盘时 cwd 还没解析出来
  （unknown 放行），事后 index.json 里才写出真实 cwd。结果是：
    · 车道闸报「越界 1」；
    · 它的 index.json 里可能带 QQ/桌宠会话 id，泄漏巡检报 FAIL；
    · 相对基线漂移（sessions +1），审计再报 FAIL。
  过去每次重启都要人工 `ecm-exclude-check.py --purge` 一遍。本工具把它变成 finish 里的一步。

做法（不删、只移）：
  读每个 sessions/<sid>/index.json 的 cwd；命中「内部目录」前缀的，整目录移到隔离区
  `<隔离区>/quarantine/<时间戳>/<sid>`，可随时移回。默认隔离区 = 数据根的兄弟目录 `ECM隔离证据`
  （可用 ECM_ISOLATION 覆盖）。

用法：
  python ecm-lane-heal.py --check     # 只列，不动
  python ecm-lane-heal.py             # 执行移动（finish 里用这个）
  python ecm-lane-heal.py --selftest  # 造样本自验
"""
import io
import json
import os
import shutil
import sys
import tempfile
import time

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

from ecm_paths import resolve_root


def _norm(p):
    return str(p or '').replace('/', '\\').rstrip('\\').lower()


def deny_roots():
    """内部目录前缀：默认是 DSH 自己的 profiles/sessions；可用 ECM_DENY_CWD 覆盖（分号分隔）。"""
    env = os.environ.get('ECM_DENY_CWD', '').strip()
    if env:
        return [x.strip() for x in env.split(';') if x.strip()]
    home = os.path.expanduser('~')
    base = os.path.join(home, '.dsh')
    return [os.path.join(base, 'profiles'), os.path.join(base, 'sessions')]


def is_internal(cwd, roots):
    c = _norm(cwd)
    if not c:
        return False
    for r in roots:
        rr = _norm(r)
        if rr and (c == rr or c.startswith(rr + '\\')):
            return True
    return False


def sessions_dir(root):
    return os.path.join(root, '10-上下文矩阵', 'sessions')


def scan(root):
    """返回 [(sid, cwd)]，只列命中的。"""
    roots = deny_roots()
    d = sessions_dir(root)
    hits = []
    if not os.path.isdir(d):
        return hits
    for name in sorted(os.listdir(d)):
        p = os.path.join(d, name)
        if not os.path.isdir(p):
            continue
        idx = os.path.join(p, 'index.json')
        cwd = ''
        if os.path.isfile(idx):
            try:
                cwd = (json.load(io.open(idx, encoding='utf-8-sig')) or {}).get('cwd') or ''
            except Exception:
                cwd = ''
        if is_internal(cwd, roots):
            hits.append((name, cwd))
    return hits


def isolation_root(root):
    env = os.environ.get('ECM_ISOLATION', '').strip()
    if env:
        return env
    parent = os.path.dirname(os.path.abspath(root).rstrip('\\/'))
    return os.path.join(parent, 'ECM隔离证据')


def heal(root, apply=False):
    hits = scan(root)
    if not hits:
        print('车道自愈：0 个内部会话，无需处理')
        return 0
    print('车道自愈：命中 %d 个内部会话%s' % (len(hits), '' if apply else '（--check，仅列出）'))
    moved = 0
    stamp = time.strftime('%Y%m%d-%H%M%S')
    iso = os.path.join(isolation_root(root), 'quarantine', stamp)
    for sid, cwd in hits:
        src = os.path.join(sessions_dir(root), sid)
        print('  [%s] %s  cwd=%s' % ('移' if apply else '列', sid, cwd))
        if not apply:
            continue
        os.makedirs(iso, exist_ok=True)
        dst = os.path.join(iso, sid)
        shutil.move(src, dst)
        moved += 1
    if apply:
        print('已移出 %d 个会话 → %s' % (moved, iso))
        print('（要恢复：把该目录移回 10-上下文矩阵/sessions 即可）')
    return 0


def selftest():
    tmp = tempfile.mkdtemp(prefix='ecm-lane-heal-')
    checks = []

    def sess(root, sid, cwd):
        d = os.path.join(sessions_dir(root), sid)
        os.makedirs(d, exist_ok=True)
        io.open(os.path.join(d, 'index.json'), 'w', encoding='utf-8').write(
            json.dumps({'session_id': sid, 'cwd': cwd}, ensure_ascii=False))
        return d

    try:
        sd = sessions_dir(tmp)
        os.makedirs(sd, exist_ok=True)
        sess(tmp, 's-internal', os.path.join(os.path.expanduser('~'), '.dsh', 'profiles', 'desktop'))
        sess(tmp, 's-normal', r'D:\work\proj')
        sess(tmp, 's-empty', '')
        hits = scan(tmp)
        checks.append(('1 只命中内部会话', len(hits) == 1 and hits[0][0] == 's-internal'))
        heal(tmp, apply=True)
        left = sorted(os.listdir(sd))
        checks.append(('2 内部会话已移走、其他保留', left == ['s-empty', 's-normal']))
        q = os.path.join(isolation_root(tmp), 'quarantine')
        found = []
        for dp, dns, fns in os.walk(q):
            found += [x for x in dns if x == 's-internal']
        checks.append(('3 隔离区里能找到它', bool(found)))
        heal(tmp, apply=True)
        checks.append(('4 再跑一次幂等（0 命中）', len(scan(tmp)) == 0))
        checks.append(('5 --check 不移动', (lambda: (sess(tmp, 's-x', os.path.join(os.path.expanduser('~'), '.dsh', 'sessions')),
                                                     heal(tmp, apply=False), os.path.isdir(os.path.join(sd, 's-x')))[-1])()))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    fail = 0
    for n, ok in checks:
        print(('PASS ' if ok else 'FAIL ') + n)
        fail += 0 if ok else 1
    print('\n自验：%d/%d' % (len(checks) - fail, len(checks)))
    return 0 if fail == 0 else 2


def main():
    if '--selftest' in sys.argv:
        sys.exit(selftest())
    root = resolve_root(os.path.dirname(os.path.abspath(__file__)))
    if not os.path.isdir(sessions_dir(root)):
        print('会话目录不存在（未初始化？）：%s' % sessions_dir(root))
        sys.exit(0)
    sys.exit(heal(root, apply=('--check' not in sys.argv)))


if __name__ == '__main__':
    main()
