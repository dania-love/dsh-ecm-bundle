# -*- coding: utf-8 -*-
"""ecm_sessions.py —— ECM「会话」口径的唯一实现（谁数会话都必须调这里）

为什么单独抽出来（2026-12-04，主人定 A 方案）：
  `sessions` 原来 = `10-上下文矩阵/sessions` 下的**目录个数**，于是有两个漏洞：
    ① 验证师每次上岗都新开一个会话（定时任务 target=new_once），sessions 涨 1；
       而审计 §9.2 的判据是"数字相对基线变了但账本没有新 CU → FAIL"，
       等于**验证师每小时让审计自报一次 FAIL**；
    ② 我派出的子智能体会话也会进 ECM，同样把会话数顶高。
  主人的原话：「它是验证师，就像我自己一样，我不需要自己验证自己，我要验的是这个工程对不对。」
  所以**自检/验证类会话与子智能体会话都不计入**——口径写在一处，审计与基线都调它，避免两处各数一套。

计入（PASS）：普通的工程会话（含主人手动开的、别的工程车道开过来的）。
不计入：parent_session 非空的子智能体会话；标题命中自检/验证字样的会话。

用法：
    from ecm_sessions import kept_sessions, excluded_sessions
    kept = kept_sessions(R)        # [(dir, index_dict), ...]
    dropped = excluded_sessions(R) # [(dir, reason), ...]
"""
import io
import json
import os

# 自检/验证类判据：标题里出现这些词就当作"自己验证自己"，不计入使用回路。
# 宁可窄一点：只收明确的自检类，别把工程任务误排掉。
SELF_CHECK_TITLE_KEYS = ('验证师', '自验', '自检', '体检')


def _sessions_dir(root):
    return os.path.join(root, '10-上下文矩阵', 'sessions')


def _load_index(root, d):
    p = os.path.join(_sessions_dir(root), d, 'index.json')
    try:
        # utf-8-sig：容忍 BOM。2026-12-04 模拟验证师会话时踩到——带 BOM 的 index.json 解析失败，
        # 会话被当成"读不到"从而**默认计入**，等于排除规则被一个 BOM 绕过。
        with io.open(p, encoding='utf-8-sig') as f:
            j = json.load(f)
        return j if isinstance(j, dict) else {}
    except Exception:
        return {}


def classify(root, d):
    """返回 (是否计入, 原因)。原因是排除理由，计入时为空串。"""
    idx = _load_index(root, d)
    if str(idx.get('parent_session') or '').strip():
        return False, '子智能体会话（parent_session 非空）'
    title = str(idx.get('title') or '')
    for k in SELF_CHECK_TITLE_KEYS:
        if k in title:
            return False, '自检/验证类（标题含「%s」）' % k
    return True, ''


def all_dirs(root):
    base = _sessions_dir(root)
    if not os.path.isdir(base):
        return []
    return sorted(d for d in os.listdir(base) if os.path.isdir(os.path.join(base, d)))


def kept_sessions(root):
    out = []
    for d in all_dirs(root):
        ok, _why = classify(root, d)
        if ok:
            out.append((d, _load_index(root, d)))
    return out


def excluded_sessions(root):
    out = []
    for d in all_dirs(root):
        ok, why = classify(root, d)
        if not ok:
            out.append((d, why))
    return out
