#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""check-bundle.py —— 打包与泛化自检（发布前跑一次）

查五类会真出事的问题：
  1. 各 package.json 的 files[] 列了不存在的文件（发行包缺文件）；
  2. 根包缺 engines.dsh / dsh.bundle / dsh.client，或 ./client 指向的文件不存在；
  3. client.js 的模块注册 id 与包名不一致（面板客户端装不上）；
  4. 随包文件里出现写死的本机用户目录（Windows 用户目录、macOS/Linux 的 home 路径）；
  5. 三个插件的 package.json 缺 engines.dsh。

退出码：0=全过；1=有问题。
"""
import io
import json
import os
import re
import sys

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MANIFESTS = [
    'package.json',
    'plugins/dsh-ecm-inject/package.json',
    'plugins/dsh-ecm-writer/package.json',
    'plugins/dsh-matrix-ui/package.json',
]


def js(p):
    with io.open(p, encoding='utf-8') as f:
        return json.load(f)


def main():
    bad = []
    root_pkg = js(os.path.join(ROOT, 'package.json'))
    listed = []

    for rel in MANIFESTS:
        p = os.path.join(ROOT, *rel.split('/'))
        if not os.path.isfile(p):
            bad.append('缺 manifest: ' + rel)
            continue
        pkg = js(p)
        base = os.path.dirname(p)
        for f in pkg.get('files') or []:
            fp = os.path.join(base, *f.split('/'))
            if rel == 'package.json':
                listed.append(f)
            if not os.path.exists(fp):
                bad.append('%s files[] 里列了不存在的文件: %s' % (rel, f))
        if rel != 'package.json' and not (pkg.get('engines') or {}).get('dsh'):
            bad.append('%s 缺 engines.dsh' % rel)

    dsh = root_pkg.get('dsh') or {}
    if not (root_pkg.get('engines') or {}).get('dsh'):
        bad.append('根 package.json 缺 engines.dsh')
    if not (dsh.get('bundle') or {}).get('patch'):
        bad.append('根 package.json 缺 dsh.bundle.patch')
    if not (dsh.get('client') or {}).get('platform'):
        bad.append('根 package.json 缺 dsh.client（面板客户端不会被装载）')
    exports = root_pkg.get('exports') or {}
    client_rel = exports.get('./client')
    if not client_rel:
        bad.append('根 package.json exports 缺 ./client')
    else:
        client_path = os.path.join(ROOT, *client_rel.lstrip('./').split('/'))
        if not os.path.isfile(client_path):
            bad.append('exports[./client] 指向的文件不存在: ' + client_rel)
        else:
            text = io.open(client_path, encoding='utf-8', errors='replace').read()
            m = re.search(r"__ModuleLoader__\.load\(\s*\{\s*id:\s*'([^']+)'", text)
            if not m:
                bad.append('client.js 没找到 __ModuleLoader__.load({ id: ... })')
            elif m.group(1) != root_pkg.get('name'):
                bad.append('client.js 注册 id=%r != 包名 %r' % (m.group(1), root_pkg.get('name')))

    # 随包文件写死本机路径检查（字面量拼接，免得本文件自己命中）
    marks = ['C:' + '\\' + 'Users', 'D:' + '\\' + 'Users', 'E:' + '\\' + 'Users',
             '/' + 'Users' + '/', '/' + 'home' + '/']
    for f in listed:
        fp = os.path.join(ROOT, *f.split('/'))
        if not os.path.isfile(fp):
            continue
        try:
            text = io.open(fp, encoding='utf-8', errors='replace').read()
        except Exception:
            continue
        for mk in marks:
            if mk in text:
                bad.append('%s 含本机绝对路径字面量 %r' % (f, mk))

    if bad:
        print('FAIL（%d 项）' % len(bad))
        for b in bad:
            print('  - ' + b)
        return 1
    print('PASS：%d 个随包文件都真实存在；engines / 客户端注册 / 泛化路径检查全过' % len(listed))
    return 0


if __name__ == '__main__':
    sys.exit(main())
