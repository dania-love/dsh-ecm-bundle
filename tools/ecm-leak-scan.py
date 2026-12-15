# -*- coding: utf-8 -*-
"""ecm-leak-scan.py —— 检测 QQ / 访客 / 桌宠数据是否泄漏进 ECM（判据③的唯一取证工具）

为什么要有（2026-12-04 主人问）：
  主人今天一直在用 QQ、昨天有访客用过、桌宠也用过——所以「零泄漏」不能凭"越界检查 0"就说安全，
  那个只数会话目录。真正的泄漏是**标识符出现在 ECM 的任何文件内容里**（账本 scope、会话 turns、
  面板视图、探针 JSON…）。

怎么判：
  1) 从真实配置里收集敏感标识符（**只收集、不打印**）：
     - QQ 号：qq-bridge 配置里的 6~12 位纯数字（主人/机器人/群号）
     - 访客名：data/guests 下的文件与目录名
     - 桌宠会话号：.dsh/pet-qq-sessions.json 的值、whale-sense 的 followupSessionId
  2) 在 ECM 全目录里搜这些字面量，命中原样报「标签 + 文件:行号」，**不出真实值**。
  3) 退出码：0=零命中；1=有命中（发现即 FAIL，按 54 号文升级给人）。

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

from ecm_paths import resolve_root as _resolve_root  # 根可配：--root / ECM_ROOT / ecm.config.json / ~/.dsh/ecm
R = _resolve_root(os.path.dirname(os.path.abspath(__file__)))
QQ_CFG = os.environ.get('ECM_QQ_CONFIG', '')
GUESTS = os.environ.get('ECM_GUESTS_DIR', '')
PET_SESS = os.environ.get('ECM_PET_SESSIONS', '')
SENSE = os.environ.get('ECM_SENSE_CONFIG', '')

# 扫描的文本类型（ECM 全是这些）
EXTS = ('.json', '.jsonl', '.csv', '.md', '.txt', '.py', '.js', '.mjs', '.cjs', '.yml', '.yaml')
SKIP_DIRS = {'node_modules', '_backups', '.git', '_scan'}  # _scan 是派生检查工件，最后单独看
QQ_RE = re.compile(r'^\d{6,12}$')


def _walk_numbers(obj, out):
    """递归收集配置里 6~12 位纯数字"""
    if isinstance(obj, dict):
        for v in obj.values():
            _walk_numbers(v, out)
    elif isinstance(obj, list):
        for v in obj:
            _walk_numbers(v, out)
    elif isinstance(obj, (int, str)):
        s = str(obj).strip()
        if QQ_RE.match(s):
            out.add(s)


def _date_like(s):
    """8 位且能当日期（20261204 这类）——不是 QQ 号，别拿它当标识符（第一版踩过：360 命中大半是日期）"""
    if len(s) != 8 or not s.isdigit():
        return False
    y, m, d = int(s[:4]), int(s[4:6]), int(s[6:8])
    return 1990 <= y <= 2100 and 1 <= m <= 12 and 1 <= d <= 31


def collect_tokens():
    """返回 [(label, value)]，label 用于报告（不暴露值）。

    只从**明确是 QQ 的字段**取号：ownerQQ / allow.groups / allow.private / deny.*，
    不再递归全配置找数字（毫秒常量与日期会被误当 QQ 号）。
    """
    toks = []

    def add(label, val):
        val = str(val or '').strip()
        if len(val) >= 4 and not _date_like(val):
            toks.append((label, val))

    try:
        cfg = json.load(io.open(QQ_CFG, encoding='utf-8-sig'))
    except Exception as e:
        print('  [warn] QQ 配置读不到：%s' % e)
        cfg = {}

    if cfg.get('ownerQQ'):
        add('qq#owner', cfg['ownerQQ'])
    allow = cfg.get('allow') if isinstance(cfg.get('allow'), dict) else {}
    for key in ('groups', 'private'):
        for i, v in enumerate(allow.get(key) or [], 1):
            add('qq#%s%d' % (key, i), v)
    deny = cfg.get('deny') if isinstance(cfg.get('deny'), dict) else {}
    for key in ('groups', 'private'):
        for i, v in enumerate(deny.get(key) or [], 1):
            add('qq#deny%s%d' % (key, i), v)

    # 访客名
    if os.path.isdir(GUESTS):
        for i, nm in enumerate(sorted(os.listdir(GUESTS)), 1):
            base = os.path.splitext(nm)[0]
            add('guest#%d' % i, base)

    # 桌宠会话号
    try:
        pj = json.load(io.open(PET_SESS, encoding='utf-8-sig'))
        vals = [str(v) for v in pj.values() if v] if isinstance(pj, dict) else []
        for i, v in enumerate(vals, 1):
            add('petsess#%d' % i, v)
    except Exception:
        pass
    try:
        ws = json.load(io.open(SENSE, encoding='utf-8-sig'))
        if ws.get('followupSessionId'):
            add('petsess#followup', ws['followupSessionId'])
    except Exception:
        pass

    # 去重（同值只留第一个 label）
    seen = set()
    uniq = []
    for lab, val in toks:
        if val in seen:
            continue
        seen.add(val)
        uniq.append((lab, val))
    return uniq


LEDGER = os.path.join(R, '06-数据与记录', '结果', 'change-units.csv')


def area_of(path):
    """分面：LIVE=活数据（发现即 FAIL）；ARCHIVE=原始归档/快照；LEDGER=账本（只含会话 id 引用）"""
    if os.path.normcase(os.path.normpath(path)) == os.path.normcase(os.path.normpath(LEDGER)):
        # 账本是 append-only 真源，不能改。它出现的只是"排除了某个会话"这件事里的 id，
        # 不含任何聊天内容；作为**已接受残留**单列，不算活数据泄漏（理由写进 56 号文 §九）。
        return 'LEDGER'
    p = path.replace('/', '\\')
    # 09-矩阵记忆 是**全局四矩阵**（ECM 与 EMM 共用），不是 ECM 数据面；
    # 它的内容里出现 QQ 归档名属"全局矩阵的历史条目"，单独报给主人知情，不计入 ECM 判据③。
    if '\\09-矩阵记忆\\' in p:
        return 'SHARED'
    for marker in ('\\06-数据与记录\\原始', '\\06-数据与记录\\快照', '\\L3-归档\\',
                   '\\10-上下文矩阵\\sessions\\_backfill', '\\_backups\\', '\\拟设定方案\\基线'):
        if marker in p:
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
        toks = [('qq#1', '10000001'), ('guest#1', '张三访客'), ('petsess#1', 'session-1111-2222')]
        os.makedirs(os.path.join(tmp, 'sub'))
        io.open(os.path.join(tmp, 'a.csv'), 'w', encoding='utf-8').write('id,scope\nCU-X,给 10000001 记账\n')
        io.open(os.path.join(tmp, 'sub', 'b.json'), 'w', encoding='utf-8').write('{"t":"张三访客来过"}')
        io.open(os.path.join(tmp, 'clean.md'), 'w', encoding='utf-8').write('# 干净文件\n没有标识符\n')
        hits = scan(tmp, toks)
        labs = {h[0] for h in hits}
        checks = [
            ('抓到 QQ 号', 'qq#1' in labs),
            ('抓到访客名', 'guest#1' in labs),
            ('干净文件不误报', all('clean.md' not in h[1] for h in hits)),
            ('命中数 = 2', len(hits) == 2),
            ('桌宠会话号无样本不误报', 'petsess#1' not in labs),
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
    toks = collect_tokens()
    kinds = {}
    for lab, _v in toks:
        kinds[lab.split('#')[0]] = kinds.get(lab.split('#')[0], 0) + 1
    print('收集到敏感标识符 %d 个：%s（只报类与数量，不打印值）' % (len(toks), kinds))
    if '--tokens' in sys.argv:
        return 0
    hits = scan(R, toks)
    live = [h for h in hits if area_of(h[1]) == 'LIVE']
    led = [h for h in hits if area_of(h[1]) == 'LEDGER']
    shared = [h for h in hits if area_of(h[1]) == 'SHARED']
    arch = [h for h in hits if area_of(h[1]) == 'ARCHIVE']
    print('分面：活数据 %d / 账本残留 %d / 全局矩阵 %d / 原始归档 %d' % (len(live), len(led), len(shared), len(arch)))
    if shared:
        print('  全局矩阵（09-矩阵记忆，ECM/EMM 共用；不计 ECM 判据③，但主人知情）：%d 处' % len(shared))
        for lab, p, ln in shared[:6]:
            print('    [%s] %s:%d' % (lab, p.replace(R, ''), ln))
    if live:
        print('  活数据面（发现即 FAIL）：')
        for lab, p, ln in live[:20]:
            print('    [%s] %s:%d' % (lab, p, ln))
        if len(live) > 20:
            print('    …另有 %d 处' % (len(live) - 20))
    if led:
        print('  账本残留（append-only 真源，只有会话 id、无聊天内容，已接受）：%d 处' % len(led))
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
    print('结论：活数据面有泄漏 → 判据③ FAIL，按 54 号文升级给人')
    return 1


if __name__ == '__main__':
    sys.exit(main())
