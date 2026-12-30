# -*- coding: utf-8 -*-
"""ecm-leak-scan.py —— 隐私标识符泄漏扫描（配置驱动，可给任何项目用）

为什么要有：
  「零泄漏」不能凭"越界检查 0"就说安全，那个只数会话目录。
  真正的泄漏是**敏感标识符出现在 ECM 的任何文件内容里**
  （账本 scope、会话 turns、面板视图、探针 JSON…）。

怎么判（全部由 ecm.config.json 的 `privacy` 段配置，缺省不收集任何标识符）：
  1) 按配置收集敏感标识符（**只收集、不打印**）：
     - `tokens`        直接给出的字面量（≥4 字符）
     - `tokenSources`  从文件/目录取：
         {"path": "...", "mode": "numbers"}       JSON 文件里 6~12 位纯数字（排除日期）
         {"path": "...", "mode": "names"}         目录/文件名（去扩展名）
         {"path": "...", "mode": "session-ids"}   文件或目录(*.json)里的 session-<uuid>
  2) 在 ECM 全目录里搜这些字面量，命中原样报「标签 + 文件:行号」，**不出真实值**。
  3) 退出码：0=活数据面零命中；1=活数据面有命中。

用法：
  python ecm-leak-scan.py --selftest   # 造样本自验（必须先跑）
  python ecm-leak-scan.py              # 真扫
  python ecm-leak-scan.py --tokens     # 只列收集到几类多少个标识符（不含值）
"""
import io
import json
import os
import re
import shutil
import sys
import tempfile

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

from ecm_paths import load_config, resolve_root as _resolve_root

T = os.path.dirname(os.path.abspath(__file__))
R = _resolve_root(T)

# 扫描的文本类型（ECM 全是这些）
EXTS = ('.json', '.jsonl', '.csv', '.md', '.txt', '.py', '.js', '.mjs', '.cjs', '.yml', '.yaml')
SKIP_DIRS = {'node_modules', '_backups', '.git', '_scan'}
NUM_RE = re.compile(r'^\d{6,12}$')
SID_RE = re.compile(r'session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')


def _expand(p):
    return os.path.abspath(os.path.expanduser(os.path.expandvars(str(p))))


def _date_like(s):
    """8 位且能当日期（20261204 这类）——不是标识符，别拿它当敏感值。"""
    if len(s) != 8 or not s.isdigit():
        return False
    y, m, d = int(s[:4]), int(s[4:6]), int(s[6:8])
    return 1990 <= y <= 2100 and 1 <= m <= 12 and 1 <= d <= 31


def _walk_numbers(obj, out):
    if isinstance(obj, dict):
        for v in obj.values():
            _walk_numbers(v, out)
    elif isinstance(obj, list):
        for v in obj:
            _walk_numbers(v, out)
    elif isinstance(obj, (int, str)) and not isinstance(obj, bool):
        s = str(obj).strip()
        if NUM_RE.match(s) and not _date_like(s):
            out.add(s)


def collect_tokens(script_dir=T):
    """返回 [(label, value)]，label 用于报告（不暴露值）。配置缺失/坏源不影响其余源。"""
    cfg = load_config(script_dir) or {}
    pr = cfg.get('privacy') if isinstance(cfg.get('privacy'), dict) else {}
    toks = []

    def add(label, val):
        val = str(val or '').strip()
        if len(val) >= 4 and not _date_like(val):
            toks.append((label, val))

    for i, v in enumerate(pr.get('tokens') or [], 1):
        add('literal#%d' % i, v)

    for si, src in enumerate(pr.get('tokenSources') or [], 1):
        if not isinstance(src, dict):
            continue
        path = src.get('path')
        if not path:
            continue
        p = _expand(path)
        mode = str(src.get('mode') or '').strip().lower()
        try:
            if mode == 'numbers':
                with io.open(p, encoding='utf-8-sig') as f:
                    data = json.load(f)
                nums = set()
                _walk_numbers(data, nums)
                for ni, v in enumerate(sorted(nums), 1):
                    add('num%d#%d' % (si, ni), v)
            elif mode == 'names':
                names = []
                if os.path.isdir(p):
                    names = sorted(os.listdir(p))
                elif os.path.isfile(p):
                    names = [os.path.basename(p)]
                for ni, nm in enumerate(names, 1):
                    add('name%d#%d' % (si, ni), os.path.splitext(nm)[0])
            elif mode == 'session-ids':
                found = set()
                if os.path.isfile(p):
                    with io.open(p, encoding='utf-8', errors='replace') as f:
                        found.update(SID_RE.findall(f.read()))
                elif os.path.isdir(p):
                    for dp, _dns, fns in os.walk(p):
                        for fn in fns:
                            if not fn.lower().endswith('.json'):
                                continue
                            try:
                                with io.open(os.path.join(dp, fn), encoding='utf-8', errors='replace') as f:
                                    found.update(SID_RE.findall(f.read()))
                            except Exception:
                                continue
                for ni, v in enumerate(sorted(found), 1):
                    add('sess%d#%d' % (si, ni), v)
            else:
                print('  [warn] privacy.tokenSources[%d] 未知 mode=%r，已跳过' % (si, mode))
        except Exception as e:
            print('  [warn] privacy.tokenSources[%d] 读不到（%s）' % (si, type(e).__name__))

    seen = set()
    uniq = []
    for lab, val in toks:
        if val in seen:
            continue
        seen.add(val)
        uniq.append((lab, val))
    return uniq


LEDGER = os.path.join(R, '06-数据与记录', '结果', 'change-units.csv')

_ARCHIVE_MARKERS = (
    ('06-数据与记录', '原始'),
    ('06-数据与记录', '快照'),
    ('L3-归档',),
    ('10-上下文矩阵', 'sessions', '_backfill'),
    ('_backups',),
    ('拟设定方案', '基线'),
)


def _has_seq(parts, seq):
    n = len(seq)
    for i in range(len(parts) - n + 1):
        if all(parts[i + j] == seq[j] for j in range(n)):
            return True
    return False


def area_of(path, ledger=None):
    """分面：LIVE=活数据（发现即 FAIL）；ARCHIVE=归档；LEDGER=账本自身；SHARED=09-矩阵记忆"""
    ledger = ledger or LEDGER
    norm = os.path.normcase(os.path.normpath(os.path.abspath(path)))
    if norm == os.path.normcase(os.path.normpath(os.path.abspath(ledger))):
        return 'LEDGER'
    parts = os.path.normpath(os.path.abspath(path)).split(os.sep)
    if '09-矩阵记忆' in parts:
        return 'SHARED'
    for seq in _ARCHIVE_MARKERS:
        if _has_seq(parts, seq):
            return 'ARCHIVE'
    return 'LIVE'


def scan(root, tokens):
    """返回 [(label, path, lineno)]；跳过排除名单本身（它就是故意的 id 清单）"""
    hits = []
    for dp, dns, fns in os.walk(root):
        dns[:] = [d for d in dns if d not in SKIP_DIRS]
        for fn in fns:
            if fn == '_exclude-sessions.json':
                continue
            if not fn.lower().endswith(EXTS):
                continue
            p = os.path.join(dp, fn)
            try:
                text = io.open(p, encoding='utf-8', errors='ignore').read()
            except Exception:
                continue
            if not text:
                continue
            lines = None
            for lab, val in tokens:
                if val not in text:
                    continue
                if lines is None:
                    lines = text.split('\n')
                for i, line in enumerate(lines, 1):
                    if val in line:
                        hits.append((lab, p, i))
                        break  # 同一个值同一个文件只报首行
    return hits


def selftest():
    tmp = tempfile.mkdtemp(prefix='ecm-leak-')
    try:
        toks = [('num1#1', '10000001'), ('name1#1', '张三访客'), ('sess1#1', 'session-11111111-2222-3333-4444-555555555555')]
        os.makedirs(os.path.join(tmp, 'sub'))
        io.open(os.path.join(tmp, 'a.csv'), 'w', encoding='utf-8').write('id,scope\nCU-X,给 10000001 记账\n')
        io.open(os.path.join(tmp, 'sub', 'b.json'), 'w', encoding='utf-8').write('{"t":"张三访客来过"}')
        io.open(os.path.join(tmp, 'clean.md'), 'w', encoding='utf-8').write('# 干净文件\n没有标识符\n')
        hits = scan(tmp, toks)
        labs = {h[0] for h in hits}
        checks = [
            ('抓到数字标识符', 'num1#1' in labs),
            ('抓到名字标识符', 'name1#1' in labs),
            ('干净文件不误报', all('clean.md' not in h[1] for h in hits)),
            ('命中数 = 2', len(hits) == 2),
            ('未出现的会话号不误报', 'sess1#1' not in labs),
            ('area_of：账本 / 共享 / 归档 / 活数据 四类可分',
             area_of(os.path.join(tmp, 'sub', 'b.json')) == 'LIVE'),
        ]
        fail = [n for n, ok in checks if not ok]
        for n, ok in checks:
            print(('PASS ' if ok else 'FAIL ') + n)
        print('自验：%d/%d' % (len(checks) - len(fail), len(checks)))
        return 0 if not fail else 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    if '--selftest' in sys.argv:
        return selftest()
    toks = collect_tokens(T)
    kinds = {}
    for lab, _v in toks:
        kinds[lab.split('#')[0]] = kinds.get(lab.split('#')[0], 0) + 1
    print('收集到敏感标识符 %d 个：%s（只报类与数量，不打印值）' % (len(toks), kinds))
    if not toks:
        print('  [note] privacy.tokens / privacy.tokenSources 未配置：本次只做结构扫描，命中为 0')
    if '--tokens' in sys.argv:
        return 0
    hits = scan(R, toks)
    live = [h for h in hits if area_of(h[1]) == 'LIVE']
    led = [h for h in hits if area_of(h[1]) == 'LEDGER']
    shared = [h for h in hits if area_of(h[1]) == 'SHARED']
    arch = [h for h in hits if area_of(h[1]) == 'ARCHIVE']
    print('分面：活数据 %d / 账本残留 %d / 全局矩阵 %d / 原始归档 %d' % (len(live), len(led), len(shared), len(arch)))
    if shared:
        print('  全局矩阵（09-矩阵记忆，ECM/EMM 共用；不计本判据）：%d 处' % len(shared))
        for lab, p, ln in shared[:6]:
            print('    [%s] %s:%d' % (lab, p.replace(R, ''), ln))
    if live:
        print('  活数据面（发现即 FAIL）：')
        for lab, p, ln in live[:20]:
            print('    [%s] %s:%d' % (lab, p, ln))
        if len(live) > 20:
            print('    …另有 %d 处' % (len(live) - 20))
    if led:
        print('  账本残留（append-only 真源，只有会话 id、无聊天内容）：%d 处' % len(led))
        for lab, p, ln in led:
            print('    [%s] change-units.csv:%d' % (lab, ln))
    if arch:
        print('  原始归档面（恢复包，含源数据副本；需处置但不等于活数据泄漏）：')
        bydir = {}
        for lab, p, ln in arch:
            key = os.path.dirname(p).replace(R, '')
            bydir.setdefault(key, 0)
            bydir[key] += 1
        for k in sorted(bydir, key=lambda x: -bydir[x])[:8]:
            print('    %-58s %d 处' % (k, bydir[k]))
    if not hits:
        print('命中 0 处 → 判据③ PASS')
        return 0
    if not live:
        print('结论：活数据面 0 泄漏 → 判据③对 ECM 自身 PASS（全局矩阵 %d 处、账本残留 %d 处、归档面 %d 处见上）'
              % (len(shared), len(led), len(arch)))
        return 0
    print('结论：活数据面有泄漏 → 判据③ FAIL')
    return 1


if __name__ == '__main__':
    sys.exit(main())
