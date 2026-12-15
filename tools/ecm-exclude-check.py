#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ecm-exclude-check.py — 检查 ECM 里是否混入了 QQ/桌宠会话；--purge 可带证据清理

判定依据只有一条：ECM sessions 目录名去前缀后，是否在 _exclude-sessions.json 的 ids 里。

用法：
  python ecm-exclude-check.py            # 只检查，输出 PASS/FAIL
  python ecm-exclude-check.py --purge    # 先把越界会话复制到证据目录，再逐文件删、最后删目录
"""
import argparse
import io
import json
import os
import shutil
import sys
from datetime import datetime

from ecm_paths import resolve_root as _resolve_root  # 根可配：--root / ECM_ROOT / ecm.config.json / ~/.dsh/ecm
R = _resolve_root(os.path.dirname(os.path.abspath(__file__)))
SESS = os.path.join(R, '10-上下文矩阵', 'sessions')
IDX = os.path.join(R, '10-上下文矩阵', '_exclude-sessions.json')
# 证据副本**必须放在 ECM 数据面之外**（2026-12-04 修订）：
# 原位置在 `06-数据与记录/结果/` 下，而副本里含被排除会话的 index.json 与 turns.jsonl
# （桌宠/QQ 会话内容）——那等于把敏感数据又搬回 ECM，违反 54 号文「QQ/访客数据不得出现在 ECM」。
# 现在统一放 E:\ECM隔离证据\，只做留证与追溯，不参与 ECM 任何计数、面板与注入。
EVID = os.path.join(r'E:\ECM隔离证据', 'excluded-sessions-evidence')


def bare(s):
    return s[8:] if s.startswith('session-') else s


def load_ids():
    if not os.path.isfile(IDX):
        return None, None
    with io.open(IDX, encoding='utf-8') as f:
        j = json.load(f)
    ids = set(j.get('ids') or [])
    return {bare(x) for x in ids}, j


def scan(ids):
    bad, ok = [], []
    if not os.path.isdir(SESS):
        return bad, ok
    for nm in sorted(os.listdir(SESS)):
        d = os.path.join(SESS, nm)
        if not os.path.isdir(d):
            continue
        b = bare(nm)
        (bad if b in ids else ok).append((nm, d))
    return bad, ok


def dir_files(d):
    out = []
    for name in sorted(os.listdir(d)):
        p = os.path.join(d, name)
        if os.path.isfile(p):
            out.append(p)
        else:
            out.append(None)  # 子目录，稍后单独处理
    return out


def delete_leaf_first(d, stamp):
    """自底向上：先删文件，再删（可能多层）目录"""
    ev_dir = os.path.join(EVID, '%s-%s' % (stamp, os.path.basename(d)))
    os.makedirs(ev_dir, exist_ok=True)
    files, dirs = [], []
    for root, subdirs, names in os.walk(d):
        for n in names:
            files.append(os.path.join(root, n))
        for sd in subdirs:
            dirs.append(os.path.join(root, sd))
    for p in files:
        rel = os.path.relpath(p, d)
        dst = os.path.join(ev_dir, rel)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copyfile(p, dst)
    n_files = len(files)
    for p in files:
        os.remove(p)
    for p in sorted(dirs, key=len, reverse=True):
        try:
            os.rmdir(p)
        except OSError:
            pass
    try:
        os.rmdir(d)
    except OSError:
        pass
    return n_files, ev_dir


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--purge', action='store_true')
    ap.add_argument('--root', default=None, help='ECM 数据根（不填则 ECM_ROOT / ecm.config.json / ~/.dsh/ecm）')
    a = ap.parse_args()

    ids, meta = load_ids()
    if ids is None:
        print('FAIL 排除索引缺失: %s（先跑 ecm-exclude-sync.py）' % IDX)
        return 2
    print('排除索引: %d 条 id  生成于 %s' % (len(ids), meta.get('generated_at')))
    if meta.get('unknown_sources'):
        print('WARN 有锚点读不到，判定可能漏（unknown_sources=True）')

    bad, ok = scan(ids)
    print('ECM 会话目录: %d 个（越界 %d / 合规 %d）' % (len(bad) + len(ok), len(bad), len(ok)))
    for nm, _ in ok:
        print('  OK    %s' % nm)
    for nm, _ in bad:
        print('  BAD   %s  ← 属 QQ/桌宠子模块' % nm)

    if not bad:
        print('结论: PASS —— ECM 内没有 QQ/桌宠会话')
        return 0

    if not a.purge:
        print('结论: FAIL —— 有 %d 个越界会话；加 --purge 清理（会先留证据）' % len(bad))
        return 1

    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    print('\n--- 清理（先证据、后逐文件、最后删目录）---')
    total = 0
    for nm, d in bad:
        n, ev = delete_leaf_first(d, stamp)
        total += n
        print('  已清 %s（%d 文件）→ 证据 %s' % (nm, n, ev))
    print('合计清理文件: %d' % total)

    bad2, ok2 = scan(ids)
    print('\n复检: 越界 %d / 合规 %d' % (len(bad2), len(ok2)))
    if bad2:
        print('结论: FAIL —— 清理后仍有越界')
        return 1
    print('结论: PASS —— 已清干净')
    return 0


if __name__ == '__main__':
    sys.exit(main())
