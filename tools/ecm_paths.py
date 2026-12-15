# -*- coding: utf-8 -*-
"""ecm_paths.py —— ECM 的「根」唯一解析处（2026-12-04 开源适配 P1）

为什么要有：原来 12 个核心工具里各自写死 `数据根`，换一台机器就跑不了。
开源版要求：**任何一台装 DSH 的机器都能用**，所以根必须可配、且有合理默认。

解析优先级（从高到低）：
  1. 命令行 `--root <dir>` 或 `--root=<dir>`
  2. 环境变量 `ECM_ROOT`
  3. 仓库根目录的 `ecm.config.json` 里的 `{"root": "..."}`
  4. 默认 `~/.dsh/ecm`

本机（数据根）由配置文件指认，因此行为与改前完全一致。
"""
import json
import os
import sys

DEFAULT_SUBPATH = ('.dsh', 'ecm')


def _from_config(script_dir):
    """script_dir 是 tools/ 目录；配置文件放在它的上一级（仓库根）。"""
    candidates = [
        os.path.join(os.path.dirname(script_dir), 'ecm.config.json'),
        os.path.join(script_dir, 'ecm.config.json'),
    ]
    for p in candidates:
        if not os.path.isfile(p):
            continue
        try:
            with open(p, encoding='utf-8-sig') as f:
                cfg = json.load(f)
            root = str((cfg or {}).get('root') or '').strip()
            if root:
                return os.path.expanduser(root)
        except Exception:
            continue
    return ''


def resolve_root(script_dir, argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    for i, a in enumerate(argv):
        if a == '--root' and i + 1 < len(argv):
            return os.path.expanduser(argv[i + 1])
        if a.startswith('--root='):
            return os.path.expanduser(a.split('=', 1)[1])
    env = str(os.environ.get('ECM_ROOT') or '').strip()
    if env:
        return os.path.expanduser(env)
    cfg = _from_config(script_dir)
    if cfg:
        return cfg
    return os.path.join(os.path.expanduser('~'), *DEFAULT_SUBPATH)


if __name__ == '__main__':
    here = os.path.dirname(os.path.abspath(__file__))
    print('根 =', resolve_root(here))
