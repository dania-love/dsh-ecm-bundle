#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ecm-session-archive.py — 找出体积过大的 DSH 会话目录；默认只报告，--apply 才移动到归档区（不删除）

为什么要有：DSH 会话日志会随会话变长而膨胀（单会话可达百 MB）；ECM 自己的数据只有几十 MB，
真正的内存/磁盘大头是 DSH 自带会话目录。本工具提供保守的「手动 / 定时」归档：
  · 扫描 <sessions-root>/<workspace>/<session>/ 的总大小与最新修改时间（只读）
  · 只挑「≥ --min-mb」且「最后修改早于 --older-days」的会话（默认 20 MB / 14 天）
  · 默认 dry-run 只打印；--apply 才把整个会话目录**移动**到归档区（绝不删除）
  · 每次移动追加一行到 <archive-root>/archive-manifest.jsonl（可追溯 / 可移回）
  · 归档区不得在 sessions-root 里面；目标已存在时跳过并标记 target-exists

不做：不改 DSH 运行中的内存状态、不删文件、不自动挂后台定时。要定期执行请用系统计划任务
      在空闲时调本脚本（并自行承担「会话可能正被打开」的风险；--older-days 就是防这个的）。

用法：
  python ecm-session-archive.py                     # 只看（dry-run）
  python ecm-session-archive.py --min-mb 50 --older-days 30
  python ecm-session-archive.py --apply             # 真正移动（建议先备份 / 关闭长会话）
  python ecm-session-archive.py --selftest
"""
import argparse
import io
import json
import os
import shutil
import sys
import tempfile
import time
from datetime import datetime

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

from ecm_paths import dsh_home, load_config

T = os.path.dirname(os.path.abspath(__file__))


def _norm(p):
    return os.path.normcase(os.path.abspath(str(p)))


def _is_inside(child, parent):
    c, p = _norm(child), _norm(parent)
    return c == p or c.startswith(p.rstrip(os.sep) + os.sep)


def resolve_opts(args):
    cfg = load_config(T) or {}
    sa = cfg.get('sessionArchive') if isinstance(cfg.get('sessionArchive'), dict) else {}

    def pick(cli, key, default):
        if cli is not None:
            return cli
        v = sa.get(key)
        return default if v is None or v == '' else v

    return {
        'sessions_root': os.path.abspath(os.path.expanduser(os.path.expandvars(
            str(pick(args.sessions_root, 'sessionsRoot', os.path.join(dsh_home(), 'sessions')))))),
        'archive_root': os.path.abspath(os.path.expanduser(os.path.expandvars(
            str(pick(args.archive_root, 'archiveRoot', os.path.join(dsh_home(), 'session-archive')))))),
        'min_mb': float(pick(args.min_mb, 'minMb', 20)),
        'older_days': float(pick(args.older_days, 'olderDays', 14)),
        'apply': bool(args.apply),
        'limit': int(args.limit or 0),
    }


def scan(sessions_root, min_mb, older_days, now=None):
    """返回 (candidates, note)。只读；candidates 按体积从大到小。"""
    now = time.time() if now is None else now
    out = []
    if not os.path.isdir(sessions_root):
        return out, 'sessions-root-missing'
    try:
        workspaces = sorted(os.listdir(sessions_root))
    except OSError as e:
        return out, 'sessions-root-unreadable: %s' % e
    for ws in workspaces:
        wsd = os.path.join(sessions_root, ws)
        if not os.path.isdir(wsd):
            continue
        try:
            names = sorted(os.listdir(wsd))
        except OSError:
            continue
        for sid in names:
            sd = os.path.join(wsd, sid)
            if not os.path.isdir(sd):
                continue
            total = 0
            newest = 0.0
            nfiles = 0
            has_log = False
            for dp, _dns, fns in os.walk(sd):
                for fn in fns:
                    fp = os.path.join(dp, fn)
                    try:
                        st = os.stat(fp)
                    except OSError:
                        continue
                    total += st.st_size
                    nfiles += 1
                    newest = max(newest, st.st_mtime)
                    if fn.startswith('session.') or fn.endswith('.zstd'):
                        has_log = True
            if not has_log or nfiles == 0:
                continue
            age_days = (now - newest) / 86400.0 if newest else 1e9
            if total >= min_mb * 1024 * 1024 and age_days >= older_days:
                out.append({
                    'workspace': ws,
                    'session': sid,
                    'from': sd,
                    'to': os.path.join(sessions_root, '__ARCHIVE__', ws, sid),  # 占位，apply 时替换
                    'bytes': total,
                    'files': nfiles,
                    'newest_mtime': newest,
                    'age_days': round(age_days, 1),
                })
    out.sort(key=lambda x: -x['bytes'])
    return out, ''


def apply_archive(cands, sessions_root, archive_root, apply=False, limit=0):
    """返回 (moved, skipped)。apply=False 时只做校验不移动。"""
    moved, skipped = [], []
    if _is_inside(archive_root, sessions_root):
        raise ValueError('archive-root 不能在 sessions-root 里面：%s' % archive_root)
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    for cd in cands:
        if limit and len(moved) >= limit:
            break
        src = cd['from']
        ws = cd['workspace']
        dst = os.path.join(archive_root, ws, cd['session'])
        if os.path.exists(dst):
            skipped.append({'from': src, 'to': dst, 'why': 'target-exists'})
            continue
        if not apply:
            moved.append({'from': src, 'to': dst, 'dry_run': True, 'bytes': cd['bytes']})
            continue
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.move(src, dst)
        row = {
            'at': stamp,
            'from': src.replace('\\', '/'),
            'to': dst.replace('\\', '/'),
            'bytes': cd['bytes'],
            'files': cd['files'],
            'newest_mtime': cd['newest_mtime'],
        }
        os.makedirs(archive_root, exist_ok=True)
        with io.open(os.path.join(archive_root, 'archive-manifest.jsonl'), 'a', encoding='utf-8', newline='\n') as f:
            f.write(json.dumps(row, ensure_ascii=False) + '\n')
        moved.append(row)
    return moved, skipped


def selftest():
    tmp = tempfile.mkdtemp(prefix='ecm-session-archive-')
    checks = []
    try:
        sr = os.path.join(tmp, 'sessions')
        ar = os.path.join(tmp, 'archive')
        big = os.path.join(sr, 'ws1', 'sess-big')
        recent = os.path.join(sr, 'ws1', 'sess-recent')
        small = os.path.join(sr, 'ws1', 'sess-small')
        for d in (big, recent, small):
            os.makedirs(d)
        files = {
            big: ('session.v4.jsonl.zstd', 2000),
            recent: ('session.v4.jsonl.zstd', 2000),
            small: ('session.v4.jsonl.zstd', 10),
        }
        old = time.time() - 40 * 86400
        for d, (fn, size) in files.items():
            fp = os.path.join(d, fn)
            with io.open(fp, 'wb') as f:
                f.write(b'x' * size)
            os.utime(fp, (old if d != recent else time.time(), old if d != recent else time.time()))
        cands, note = scan(sr, 0.001, 14)
        checks.append(('1 命中且只命中又大又旧的会话', len(cands) == 1 and cands[0]['session'] == 'sess-big'))
        checks.append(('2 空/缺根返回空列表而非异常', scan(os.path.join(tmp, 'nope'), 1, 1)[0] == []))
        moved, skipped = apply_archive(cands, sr, ar, apply=False)
        checks.append(('3 dry-run 不移动文件', len(moved) == 1 and os.path.isdir(big)))
        moved, skipped = apply_archive(cands, sr, ar, apply=True)
        checks.append(('4 --apply 移动整目录（不删除）', not os.path.exists(big) and os.path.isfile(os.path.join(ar, 'ws1', 'sess-big', 'session.v4.jsonl.zstd'))))
        checks.append(('5 manifest 追加一行且记录了 from/to',
                       os.path.isfile(os.path.join(ar, 'archive-manifest.jsonl')) and 'sess-big' in io.open(os.path.join(ar, 'archive-manifest.jsonl'), encoding='utf-8').read()))
        checks.append(('6 再扫一次为空（幂等）', len(scan(sr, 0.001, 14)[0]) == 0))
        try:
            apply_archive([], sr, os.path.join(sr, 'sub'), apply=True, limit=0)
            checks.append(('7 归档区在 sessions-root 内被拒', False))
        except ValueError:
            checks.append(('7 归档区在 sessions-root 内被拒', True))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    fail = 0
    for name, ok in checks:
        print(('PASS ' if ok else 'FAIL ') + name)
        fail += 0 if ok else 1
    print('\n自验：%d/%d' % (len(checks) - fail, len(checks)))
    return 0 if fail == 0 else 2


def main():
    ap = argparse.ArgumentParser(description='DSH 会话目录归档（默认 dry-run，--apply 才移动）')
    ap.add_argument('--sessions-root', default=None, help='DSH 会话根（缺省 $DSH_HOME/sessions 或配置 sessionArchive.sessionsRoot）')
    ap.add_argument('--archive-root', default=None, help='归档根（缺省 $DSH_HOME/session-archive 或配置 sessionArchive.archiveRoot）')
    ap.add_argument('--min-mb', type=float, default=None, help='体积阈值 MB（缺省 20）')
    ap.add_argument('--older-days', type=float, default=None, help='最后修改距今至少多少天（缺省 14）')
    ap.add_argument('--limit', type=int, default=0, help='本次最多处理几个（0=全部）')
    ap.add_argument('--apply', action='store_true', help='真正移动（缺省只报告）')
    ap.add_argument('--selftest', action='store_true')
    a = ap.parse_args()
    if a.selftest:
        return selftest()
    o = resolve_opts(a)
    cands, note = scan(o['sessions_root'], o['min_mb'], o['older_days'])
    print('会话根：%s' % o['sessions_root'])
    print('归档区：%s' % o['archive_root'])
    print('阈值：≥ %.2f MB 且最后修改 ≥ %.1f 天前' % (o['min_mb'], o['older_days']))
    if note:
        print('注意：%s' % note)
    print('命中 %d 个会话%s：' % (len(cands), '' if o['apply'] else '（dry-run，未移动）'))
    for cd in cands:
        print('  %8.1f MB  %4d 天  %s / %s' % (cd['bytes'] / 1048576.0, cd['age_days'], cd['workspace'], cd['session']))
    if not cands:
        return 0
    try:
        moved, skipped = apply_archive(cands, o['sessions_root'], o['archive_root'], apply=o['apply'], limit=o['limit'])
    except Exception as e:
        print('失败：%s' % e)
        return 3
    if not o['apply']:
        print('\n加 --apply 才会移动（移动后可随时从归档区移回；manifest 在归档区）')
        return 0
    print('\n已移动 %d 个会话 → %s' % (len(moved), o['archive_root']))
    for s in skipped:
        print('  跳过（目标已存在）：%s' % s['from'])
    return 0


if __name__ == '__main__':
    sys.exit(main())
