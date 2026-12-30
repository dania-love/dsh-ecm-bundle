#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ecm-exclude-sync.py — 生成 ECM 排除索引（哪些会话不写入 ECM）

为什么要有这个文件：
  ECM 只装工程/任务性会话。有些会话（个人聊天、桌宠、内部 profile 引导会话等）
  实时变动、或已有别的记忆系统，收进来只会造成两套记忆耦合。哪些会话该排除由
  **使用者在 ecm.config.json 里配置**，本工具按配置生成一份索引，插件只读这一份。

配置（ecm.config.json，全部可选；缺省只按 DSH 内部目录与 lane=deny 排除）：

  {
    "exclude": {
      "cwdPrefixes": ["~/.dsh/profiles", "~/.dsh/sessions"],
      "lanes": ["deny"],
      "sessionIds": ["session-......."],
      "anchors": [
        "~/some/session-map.json",
        "~/some/memory-dir"
      ]
    }
  }

  · cwdPrefixes  会话 cwd 落在这些前缀下 → 排除（缺省 = $DSH_HOME/profiles、$DSH_HOME/sessions）
  · lanes        会话 index.json 的 lane 命中这些值 → 排除（缺省 = ["deny"]）
  · sessionIds   直接列出的会话 id
  · anchors      从这些文件/目录里扫出所有 session-<uuid>（只读；目录递归扫 *.json）

用法：
  python ecm-exclude-sync.py          # 生成/刷新索引
  python ecm-exclude-sync.py --check  # 只校验索引是否与锚点一致（过期就退出码 1）
  python ecm-exclude-sync.py --selftest
"""
import argparse
import io
import json
import os
import re
import shutil
import sys
import tempfile
from datetime import datetime

from ecm_paths import dsh_home, load_config, resolve_root as _resolve_root

T = os.path.dirname(os.path.abspath(__file__))
R = _resolve_root(T)
ECM = os.path.join(R, '10-上下文矩阵')
OUT = os.path.join(ECM, '_exclude-sessions.json')

SID_RE = re.compile(r'session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')


def _expand(p):
    return os.path.abspath(os.path.expanduser(os.path.expandvars(str(p))))


def _norm(p):
    if not p:
        return ''
    return os.path.normcase(os.path.normpath(os.path.abspath(os.path.expanduser(str(p)))))


def _is_under(cwd, prefixes):
    c = _norm(cwd)
    if not c:
        return False
    for r in prefixes:
        rr = _norm(r)
        if rr and (c == rr or c.startswith(rr.rstrip(os.sep) + os.sep)):
            return True
    return False


def _scan_anchor(path):
    """文件：读全文找 session id；目录：递归扫 *.json。返回 (ids, error|None)。"""
    found = set()
    p = _expand(path)
    if os.path.isfile(p):
        try:
            with io.open(p, encoding='utf-8', errors='replace') as f:
                found.update(SID_RE.findall(f.read()))
        except Exception as e:
            return found, str(e)
        return found, None
    if os.path.isdir(p):
        for root, _dirs, files in os.walk(p):
            for fn in files:
                if not fn.lower().endswith('.json'):
                    continue
                try:
                    with io.open(os.path.join(root, fn), encoding='utf-8', errors='replace') as f:
                        found.update(SID_RE.findall(f.read()))
                except Exception:
                    continue
        return found, None
    return found, 'not-found'


def _exclude_cfg(script_dir=T):
    cfg = load_config(script_dir) or {}
    ex = cfg.get('exclude')
    return ex if isinstance(ex, dict) else {}


def collect(script_dir=T, root=None):
    """返回 (ids:set, sources:dict, unknown:bool)"""
    root = root or R
    cfg = _exclude_cfg(script_dir)
    ids = set()
    for x in (cfg.get('sessionIds') or []):
        s = str(x).strip()
        if s:
            ids.add(s)

    home = dsh_home()
    prefixes = cfg.get('cwdPrefixes')
    if not (isinstance(prefixes, list) and prefixes):
        prefixes = [os.path.join(home, 'profiles'), os.path.join(home, 'sessions')]
    lanes = cfg.get('lanes')
    if not (isinstance(lanes, list) and lanes):
        lanes = ['deny']
    lanes_low = {str(x).strip().lower() for x in lanes if str(x).strip()}

    src = {}
    unknown = False

    anchors = cfg.get('anchors') if isinstance(cfg.get('anchors'), list) else []
    anchor_rows = []
    for a in anchors:
        path = a.get('path') if isinstance(a, dict) else a
        if not path:
            continue
        found, err = _scan_anchor(path)
        ids.update(found)
        row = {'path': str(path), 'found': len(found)}
        if err:
            row['error'] = err
            unknown = True
        anchor_rows.append(row)
    src['anchors'] = anchor_rows

    # 扫已有 ECM 会话的 index.json：cwd 在内部目录 / lane 命中 → 排除
    deny_cwd = []
    sess_root = os.path.join(root, '10-上下文矩阵', 'sessions')
    if os.path.isdir(sess_root):
        for nm in sorted(os.listdir(sess_root)):
            idxp = os.path.join(sess_root, nm, 'index.json')
            if not os.path.isfile(idxp):
                continue
            try:
                with io.open(idxp, encoding='utf-8-sig') as f:
                    rec = json.load(f)
            except Exception:
                continue
            cwd = str(rec.get('cwd') or '')
            lane = str(rec.get('lane') or '')
            if _is_under(cwd, prefixes) or lane.strip().lower() in lanes_low:
                ids.add(nm)
                deny_cwd.append({'session': nm, 'cwd': cwd, 'lane': lane})
    src['deny_cwd_scan'] = {'path': sess_root, 'found': len(deny_cwd), 'samples': deny_cwd[:5]}

    return ids, src, unknown


def build(script_dir=T, root=None):
    ids, src, unknown = collect(script_dir, root)
    return {
        'schema': 1,
        'generated_at': datetime.now().isoformat(timespec='seconds'),
        'purpose': 'ECM 排除索引：ids 里的会话不被 ecm-writer 写入（非工程车道/个人会话等）',
        'why': '实时变动的个人会话无矩阵意义；由 ecm.config.json 的 exclude 配置驱动',
        'rule': '会话 id ∈ ids → ecm-writer 直接跳过（不建目录、不落 events/turns/compactions）',
        'unknown_sources': unknown,
        'ids': sorted(ids),
        'sources': src,
    }


def selftest():
    tmp = tempfile.mkdtemp(prefix='ecm-exclude-')
    ok = []
    try:
        home = os.path.join(tmp, 'home')
        data = os.path.join(tmp, 'data')
        os.makedirs(os.path.join(home, 'profiles'))
        sid1 = 'session-11111111-1111-1111-1111-111111111111'
        sid2 = 'session-22222222-2222-2222-2222-222222222222'
        with io.open(os.path.join(home, 'lanes.json'), 'w', encoding='utf-8') as f:
            json.dump({'qq:private': sid1}, f)
        sd = os.path.join(data, '10-上下文矩阵', 'sessions', sid2)
        os.makedirs(sd)
        with io.open(os.path.join(sd, 'index.json'), 'w', encoding='utf-8') as f:
            json.dump({'session_id': sid2, 'cwd': os.path.join(home, 'profiles', 'desktop'), 'lane': 'x'}, f)
        cfgdir = os.path.join(tmp, 'cfg')
        os.makedirs(cfgdir)
        cfg = {'exclude': {'anchors': [os.path.join(home, 'lanes.json')]}}
        # collect 用 load_config(script_dir)；这里临时把 ECM_CONFIG 指到夹具配置
        cp = os.path.join(cfgdir, 'ecm.config.json')
        with io.open(cp, 'w', encoding='utf-8') as f:
            json.dump(cfg, f)
        old = os.environ.get('ECM_CONFIG')
        old_home = os.environ.get('DSH_HOME')
        os.environ['ECM_CONFIG'] = cp
        os.environ['DSH_HOME'] = home
        try:
            ids, src, unknown = collect(cfgdir, root=data)
        finally:
            if old is None:
                os.environ.pop('ECM_CONFIG', None)
            else:
                os.environ['ECM_CONFIG'] = old
            if old_home is None:
                os.environ.pop('DSH_HOME', None)
            else:
                os.environ['DSH_HOME'] = old_home
        ok.append(('1 锚点文件里的会话 id 被排除', sid1 in ids))
        ok.append(('2 cwd 落在 DSH 内部目录的会话被排除', sid2 in ids))
        ok.append(('3 源齐全时不标 unknown', unknown is False))
        # 坏锚点 → unknown
        os.environ['ECM_CONFIG'] = cp
        try:
            with io.open(cp, 'w', encoding='utf-8') as f:
                json.dump({'exclude': {'anchors': [os.path.join(tmp, 'nope.json')]}}, f)
            _i, _s, unk = collect(cfgdir, root=data)
        finally:
            if old is None:
                os.environ.pop('ECM_CONFIG', None)
            else:
                os.environ['ECM_CONFIG'] = old
        ok.append(('4 配置的锚点缺失 → unknown=True', unk is True))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    fail = 0
    for name, good in ok:
        print(('PASS ' if good else 'FAIL ') + name)
        fail += 0 if good else 1
    print('\n自验：%d/%d' % (len(ok) - fail, len(ok)))
    return 0 if fail == 0 else 2


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--check', action='store_true')
    ap.add_argument('--selftest', action='store_true')
    ap.add_argument('--root', default=None, help='ECM 数据根（缺省按 ecm_paths 解析）')
    a = ap.parse_args()
    if a.selftest:
        return selftest()

    new = build(T)
    print('排除来源：')
    for row in new['sources'].get('anchors', []):
        desc = row.get('error') or ('found=%s' % row.get('found'))
        print('  anchor  %-50s %s' % (str(row.get('path'))[:50], desc))
    dd = new['sources'].get('deny_cwd_scan', {})
    print('  deny_cwd_scan  found=%s' % dd.get('found', 0))
    print('排除 id 合计: %d' % len(new['ids']))
    print('有源读不到     : %s' % new['unknown_sources'])

    if a.check:
        if not os.path.isfile(OUT):
            print('结论: STALE —— 还没有索引文件')
            return 1
        with io.open(OUT, encoding='utf-8') as f:
            old = json.load(f)
        same = sorted(old.get('ids') or []) == new['ids']
        if same:
            print('结论: FRESH —— 索引与配置一致')
            return 0
        o, n = set(old.get('ids') or []), set(new['ids'])
        print('结论: STALE —— 需重跑（新增 %d、失效 %d）' % (len(n - o), len(o - n)))
        for x in sorted(n - o)[:5]:
            print('   新增:', x)
        for x in sorted(o - n)[:5]:
            print('   失效:', x)
        return 1

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    io.open(OUT, 'w', encoding='utf-8', newline='\n').write(
        json.dumps(new, ensure_ascii=False, indent=1) + '\n')
    print('WROTE', OUT)
    return 0


if __name__ == '__main__':
    sys.exit(main())
