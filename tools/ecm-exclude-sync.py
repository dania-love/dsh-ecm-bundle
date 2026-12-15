#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ecm-exclude-sync.py — 生成 ECM 排除索引（QQ 私聊/群聊/学习/日记 + 桌宠）

为什么要有这个文件：
  ECM 只装工程/学术/任务性会话；QQ 三个子模块（私聊、群聊、桌宠）下的会话
  实时变动、且那边已有成体系的私聊记忆系统，收进来只会造成两套记忆耦合。
  但"哪些会话属于那三个模块"散在几个 C 盘配置里，让插件各自去猜会漏。
  所以集中成一份索引：本工具读锚点 → 写 _exclude-sessions.json → 插件只读这一份。

锚点（全部只读，绝不写 C 盘）：
  1. <HOME>\\.dsh\\pet-qq-sessions.json        —— QQ 车道 → 会话 id
  2. <HOME>\\.dsh\\storages\\whale-sense\\config.json —— 桌宠投递目标 followupSessionId
  3. <HOME>\\.dsh\\pet-memory\\**.json           —— 里面出现的 session-<uuid> 一律纳入

用法：
  python ecm-exclude-sync.py          # 生成/刷新索引
  python ecm-exclude-sync.py --check  # 只校验索引是否与锚点一致（过期就退出码 1）
"""
import argparse
import io
import json
import os
import re
import sys
from datetime import datetime

from ecm_paths import resolve_root as _resolve_root  # 根可配：--root / ECM_ROOT / ecm.config.json / ~/.dsh/ecm
R = _resolve_root(os.path.dirname(os.path.abspath(__file__)))
ECM = os.path.join(R, '10-上下文矩阵')
OUT = os.path.join(ECM, '_exclude-sessions.json')

DSH = os.path.join(os.path.expanduser('~'), '.dsh')
P_QQ = os.path.join(DSH, 'pet-qq-sessions.json')
P_SENSE = os.path.join(DSH, 'storages', 'whale-sense', 'config.json')
P_PETMEM = os.path.join(DSH, 'pet-memory')

SID_RE = re.compile(r'session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')


def _is_deny_cwd(cwd):
    """cwd 是否落在 DSH 内部目录。必须做路径规范化 + 分隔符边界，
    否则 `<HOME>\\.dshx`、`.dsh-tools`、`...\\.dsh\\..\\Documents` 都会被误判成 DSH 内部
    （2026-12-04 验证师造了 5 个边界样本，其中 3 个误伤、1 个漏拦）。"""
    if not cwd:
        return False
    norm = os.path.normpath(str(cwd).replace('/', '\\'))
    base = os.path.normpath(DSH).lower()
    low = norm.lower()
    return low == base or low.startswith(base + '\\')


def read_json(p):
    with io.open(p, encoding='utf-8') as f:
        return json.load(f)


def collect():
    """返回 (ids:set, sources:dict, unknown:bool)"""
    ids = set()
    src = {}
    unknown = False

    # 1) QQ 车道
    try:
        qq = read_json(P_QQ)
        vals = [str(v) for v in qq.values() if v]
        ids.update(vals)
        src['pet_qq_sessions'] = {'path': P_QQ, 'lanes': len(vals),
                                  'keys': sorted(qq.keys())}
    except Exception as e:
        src['pet_qq_sessions'] = {'path': P_QQ, 'error': str(e)}
        unknown = True

    # 2) 桌宠投递目标
    try:
        ws = read_json(P_SENSE)
        fid = ws.get('followupSessionId')
        if fid:
            ids.add(str(fid))
        src['whale_sense_followup'] = {'path': P_SENSE, 'id': fid}
    except Exception as e:
        src['whale_sense_followup'] = {'path': P_SENSE, 'error': str(e)}
        unknown = True

    # 3) pet-memory 里出现的任何 session id
    found = set()
    if os.path.isdir(P_PETMEM):
        for root, _dirs, files in os.walk(P_PETMEM):
            for fn in files:
                if not fn.lower().endswith('.json'):
                    continue
                p = os.path.join(root, fn)
                try:
                    with io.open(p, encoding='utf-8', errors='replace') as f:
                        text = f.read()
                except Exception:
                    continue
                found.update(SID_RE.findall(text))
        ids.update(found)
        src['pet_memory_scan'] = {'path': P_PETMEM, 'found': len(found)}
    else:
        src['pet_memory_scan'] = {'path': P_PETMEM, 'missing': True}

    # 4) cwd 落在 DSH 内部目录（~/.dsh）或 lane=deny 的会话 —— 不是工程车道，一律排除。
    #    2026-12-04 补：desktop profile 会开一个 cwd=<HOME>\.dsh\profiles\desktop
    #    的空会话，而以前只从 QQ / 桌宠 / pet-memory 三个来源取 id，这类会话漏进 ECM，
    #    车道闸就报「越界 1」。这里按 cwd 与 lane 事实补上，不再靠猜来源。
    deny_cwd = []
    sess_root = os.path.join(ECM, 'sessions')
    if os.path.isdir(sess_root):
        for nm in sorted(os.listdir(sess_root)):
            idxp = os.path.join(sess_root, nm, 'index.json')
            if not os.path.isfile(idxp):
                continue
            try:
                rec = read_json(idxp)
            except Exception:
                continue
            cwd = str(rec.get('cwd') or '')
            lane = str(rec.get('lane') or '')
            if _is_deny_cwd(cwd) or str(lane).strip().lower() == 'deny':
                ids.add(nm)
                deny_cwd.append({'session': nm, 'cwd': cwd, 'lane': lane})
    src['deny_cwd_scan'] = {'path': sess_root, 'found': len(deny_cwd), 'samples': deny_cwd[:5]}

    return ids, src, unknown


def build():
    ids, src, unknown = collect()
    return {
        'schema': 1,
        'generated_at': datetime.now().isoformat(timespec='seconds'),
        'purpose': 'ECM 排除索引：这些会话属于 QQ 私聊/群聊/桌宠子模块，ecm-writer 看到即完全不写',
        'why': '会话实时变动无矩阵意义；那边已有成体系私聊记忆系统，再收一遍造成两套记忆耦合',
        'rule': '会话 id ∈ ids → ecm-writer 直接跳过（不建目录、不落 events/turns/compactions）',
        'unknown_sources': unknown,
        'ids': sorted(ids),
        'sources': src,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--check', action='store_true')
    ap.add_argument('--root', default=None, help='ECM 数据根（不填则 ECM_ROOT / ecm.config.json / ~/.dsh/ecm）')
    a = ap.parse_args()

    new = build()
    print('锚点：')
    for k, v in new['sources'].items():
        desc = v.get('error') or (('lanes=%s' % v['lanes']) if 'lanes' in v
                                  else ('id=%s' % v.get('id') if v.get('id')
                                        else ('found=%s' % v.get('found', '缺失'))))
        print('  %-22s %s' % (k, desc))
    print('排除 id 合计: %d' % len(new['ids']))
    print('有源读不到     : %s' % new['unknown_sources'])

    if a.check:
        if not os.path.isfile(OUT):
            print('结论: STALE —— 还没有索引文件')
            return 1
        old = read_json(OUT)
        same = sorted(old.get('ids') or []) == new['ids']
        if same:
            print('结论: FRESH —— 索引与锚点一致')
            return 0
        o, n = set(old.get('ids') or []), set(new['ids'])
        print('结论: STALE —— 需重跑（新增 %d、失效 %d）' % (len(n - o), len(o - n)))
        for x in sorted(n - o)[:5]:
            print('   新增:', x)
        for x in sorted(o - n)[:5]:
            print('   失效:', x)
        return 1

    io.open(OUT, 'w', encoding='utf-8', newline='\n').write(
        json.dumps(new, ensure_ascii=False, indent=1) + '\n')
    print('WROTE', OUT)
    return 0


if __name__ == '__main__':
    sys.exit(main())
