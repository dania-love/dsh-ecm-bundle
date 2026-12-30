# -*- coding: utf-8 -*-
"""ecm_paths.py —— ECM 的「根」与公共配置唯一解析处（开源版）

为什么要有：工具里各自写死数据根，换一台机器就跑不了；开源版要求
任何一台装了 DSH 的机器都能用，所以根、项目、隔离区都从这里解析。

根的解析优先级（从高到低）：
  1. 命令行 `--root <dir>` 或 `--root=<dir>`
  2. 环境变量 `ECM_ROOT`
  3. 配置文件里的 `{"root": "..."}`（默认找仓库根 `ecm.config.json`；可用 `ECM_CONFIG` 指定）
  4. 默认 `$DSH_HOME/ecm`（`DSH_HOME` 缺省 `~/.dsh`）

同文件对外还提供：
  · load_config(script_dir)   读整份配置（缺失/坏 JSON 返回 {}，绝不抛）
  · project_id(script_dir)    项目 id：`ECM_PROJECT` > 配置 `project_id` > 'default'
  · project_name(script_dir)  项目显示名：配置 `project_name` > '工程'
  · isolation_root(root)      隔离区：`ECM_ISOLATION` > 数据根同级 `ecm-isolation`
  · dsh_home()                DSH 用户目录：`DSH_HOME` > `~/.dsh`
"""
import json
import os
import sys

DEFAULT_PROJECT_ID = 'default'
DEFAULT_PROJECT_NAME = '工程'


def _expand(p):
    return os.path.expanduser(os.path.expandvars(str(p)))


def script_root(script_dir):
    """script_dir 可能是 tools/ 或仓库根；返回仓库根。"""
    sd = os.path.abspath(str(script_dir))
    if os.path.basename(sd).lower() == 'tools':
        return os.path.dirname(sd)
    return sd


def dsh_home():
    raw = str(os.environ.get('DSH_HOME') or '').strip()
    return _expand(raw) if raw else os.path.join(os.path.expanduser('~'), '.dsh')


def config_candidates(script_dir):
    root = script_root(script_dir)
    out = []
    env = str(os.environ.get('ECM_CONFIG') or '').strip()
    if env:
        out.append(_expand(env))
    out.extend([os.path.join(root, 'ecm.config.json'),
                os.path.join(os.path.abspath(str(script_dir)), 'ecm.config.json')])
    seen = set()
    uniq = []
    for p in out:
        n = os.path.normcase(os.path.abspath(p))
        if n in seen:
            continue
        seen.add(n)
        uniq.append(p)
    return uniq


def load_config(script_dir=None):
    """读仓库根/数据根的 ecm.config.json。缺失或坏 JSON 返回 {}（调用方用默认值）。"""
    sd = script_dir or os.path.dirname(os.path.abspath(__file__))
    for p in config_candidates(sd):
        if not os.path.isfile(p):
            continue
        try:
            with open(p, encoding='utf-8-sig') as f:
                cfg = json.load(f)
            if isinstance(cfg, dict):
                return cfg
        except Exception:
            continue
    return {}


def resolve_root(script_dir, argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    raw = ''
    for i, a in enumerate(argv):
        if a == '--root' and i + 1 < len(argv):
            raw = argv[i + 1]
            break
        if a.startswith('--root='):
            raw = a.split('=', 1)[1]
            break
    if not raw:
        raw = str(os.environ.get('ECM_ROOT') or '').strip()
    if not raw:
        raw = str(load_config(script_dir).get('root') or '').strip()
    if not raw:
        raw = os.path.join(dsh_home(), 'ecm')
    return os.path.abspath(_expand(raw))


def project_id(script_dir=None):
    env = str(os.environ.get('ECM_PROJECT') or '').strip()
    if env:
        return env
    cfg = load_config(script_dir)
    pid = str(cfg.get('project_id') or '').strip()
    return pid or DEFAULT_PROJECT_ID


def project_name(script_dir=None):
    cfg = load_config(script_dir)
    return str(cfg.get('project_name') or '').strip() or DEFAULT_PROJECT_NAME


def isolation_root(root):
    """隔离区必须在 ECM 数据面之外（同数据根的兄弟目录），不参与计数/注入/面板。"""
    env = str(os.environ.get('ECM_ISOLATION') or '').strip()
    if env:
        return os.path.abspath(_expand(env))
    parent = os.path.dirname(os.path.abspath(str(root)).rstrip('\\/'))
    return os.path.join(parent, 'ecm-isolation')


if __name__ == '__main__':
    here = os.path.dirname(os.path.abspath(__file__))
    print('root =', resolve_root(here))
    print('project =', project_id(here), '/', project_name(here))
    print('isolation =', isolation_root(resolve_root(here)))
