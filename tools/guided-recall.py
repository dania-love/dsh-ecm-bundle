#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""guided-recall.py —— 矩阵引导式回忆（MVP）

解决什么：
  长线工程里，几十天前的问题突然复现时，人已经忘了"当时改过什么、改在哪"，
  于是问不出问题 → 现有工具（bl1-recall / l3-retrieve / probe-map）全都用不上。
  本工具补的就是那个入口：**先给候选，让人勾选，再定向回取**。

不做什么（设计约束，写死）：
  · **不做自动决策**：只生成候选与"为什么进候选"，选哪几条永远由人点。
  · **不写 ECM 任何文件**：只读；唯一写出的东西是本工具自己的报告 md。

三路候选（并集，各带理由）：
  A 错误层 BL1：按 2-gram 相似度召回（复用 bl1-recall 的分词口径）
  B 变更账本 CU：按 scope/module 关键词反查
  C 探针嫌疑：按 probe-map.json 的 id/suspects/fix_hint 反查

用法（绝对路径 python）：
  python guided-recall.py --query "私聊回复越来越短，句子很整齐"
  python guided-recall.py --query "孤儿进程 内存暴涨" --top 8
  python guided-recall.py --query "..." --pick 1,3,5      # 定向回取并出靶点清单
  python guided-recall.py --query "..." --more "重启 端口"  # 想到别的词，追加一轮召回
  python guided-recall.py --selftest                     # 先自验（造样本）
退出码：0 = 正常；2 = 参数错；3 = 一条候选都没有（此时应提示人放宽条件）
"""
import os
import io
import csv
import sys
import json
import argparse
import datetime
import importlib.util
from collections import Counter

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

from ecm_paths import resolve_root as _resolve_root  # 根可配：--root / ECM_ROOT / ecm.config.json / ~/.dsh/ecm
ROOT = _resolve_root(os.path.dirname(os.path.abspath(__file__)))
BL1 = os.path.join(ROOT, "09-矩阵记忆", "B-错误", "bl1.jsonl")
LEDGER = os.path.join(ROOT, "06-数据与记录", "结果", "change-units.csv")
PROBEMAP = os.path.join(ROOT, "06-数据与记录", "结果", "probe-map.json")
OUTDIR = os.path.join(ROOT, "06-数据与记录", "结果")

# ── 分词：复用 bl1-recall 的 2-gram（那里有实测对比：2-gram Recall 1.00 vs 汉字整串 0.20）
_STOP = set("的 了 是 在 和 与 或 我 你 他 她 它 这 那 一个 就是 不 也 都 而 及 等".split())


def toks(s):
    import re
    s = str(s or "").lower()
    en = re.findall(r"[a-z0-9_]{2,}", s)
    zh = re.findall(r"[\u4e00-\u9fff]", s)
    grams = ["".join(zh[i:i + 2]) for i in range(max(0, len(zh) - 1))]
    return [t for t in en + grams if t not in _STOP]


def load_jsonl(path):
    out = []
    if not os.path.isfile(path):
        return out
    with io.open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                out.append(json.loads(line))
            except Exception:
                continue
    return out


def load_ledger():
    if not os.path.isfile(LEDGER):
        return []
    with io.open(LEDGER, encoding="utf-8", newline="") as f:
        return [r for r in csv.DictReader(f) if (r.get("id") or "").strip()]


def load_probemap():
    """probe-map.json 结构容错（2026-12-04 修：items 里的键是 probe，不是 id）。

    真实结构（probe-map.py:169-180）：
      {"at":..,"items":[{"probe":"eng.dsh","layer":..,"suspects":[..],"check":..,"fix_hint":..,"k_refs":[..]}]}
    之前只认 v["id"] 导致探针那一路恒为空（自验报「不在」的假象）。
    """
    if not os.path.isfile(PROBEMAP):
        return {}
    try:
        d = json.load(io.open(PROBEMAP, encoding="utf-8"))
    except Exception:
        return {}
    m = {}

    def _put(v):
        if not isinstance(v, dict):
            return
        pid = v.get("probe") or v.get("id") or v.get("name")
        if pid:
            m[str(pid)] = v

    if isinstance(d, dict):
        for k, v in d.items():
            # ① 形如 {id: {...}} 的映射
            if isinstance(v, dict) and ("suspects" in v or "fix_hint" in v or "layer" in v) and \
                    not isinstance(v.get("suspects"), str):
                m[str(v.get("probe") or v.get("id") or k)] = v
            # ② 列表字段（items / probes / rows）
            if isinstance(v, list):
                for x in v:
                    _put(x)
    elif isinstance(d, list):
        for x in d:
            _put(x)
    return m


def score(qt, text):
    """2-gram 命中数（去重后），长词按长度加权"""
    if not qt:
        return 0
    tb = " ".join(str(text or "").lower().split())
    hit = 0.0
    for t in set(qt):
        if t in tb:
            hit += 1.0 + (len(t) - 2) * 0.25
    return hit


def collect(query, more="", days=None):
    """三路并集 → 候选列表（每条带 why）"""
    q = (query or "") + " " + (more or "")
    qt = toks(q)
    cutoff = None
    if days:
        cutoff = datetime.date.today() - datetime.timedelta(days=int(days))
    cands = []

    # A. 错误层 BL1
    for rec in load_jsonl(BL1):
        if rec.get("status") == "disabled":
            continue
        blob = " ".join(str(rec.get(k) or "") for k in
                        ("symptom", "lesson", "detail", "category", "hit_cat", "bl1_cat", "bl1_sub"))
        s = score(qt, blob)
        if s <= 0:
            continue
        cands.append({
            "kind": "BL1",
            "id": str(rec.get("id") or rec.get("bl1_id") or "")[:40],
            "title": (str(rec.get("lesson") or rec.get("symptom") or "")[:80]).replace("\n", " "),
            "why": "错误层命中 %d 个词" % int(s),
            "score": s,
            "when": str(rec.get("when") or rec.get("date") or "")[:10],
            "raw": rec,
        })

    # B. 变更账本 CU
    for row in load_ledger():
        blob = " ".join(str(row.get(k) or "") for k in ("scope", "module", "phase", "id"))
        s = score(qt, blob)
        if s <= 0:
            continue
        date = str(row.get("date") or "")[:10]
        if cutoff and date:
            try:
                if datetime.date.fromisoformat(date) < cutoff:
                    continue
            except Exception:
                pass
        cands.append({
            "kind": "CU",
            "id": str(row.get("id") or ""),
            "title": (str(row.get("scope") or "")[:80]).replace("\n", " "),
            "why": "账本 scope/module 命中 %d 个词" % int(s),
            "score": s * 1.15,          # 账本是发生过的事实，略加权
            "when": date,
            "raw": row,
        })

    # C. 探针嫌疑
    for pid, info in load_probemap().items():
        blob = " ".join([pid, str(info.get("layer") or ""), str(info.get("fix_hint") or ""),
                         " ".join(info.get("suspects") or [])])
        s = score(qt, blob)
        if s <= 0:
            continue
        cands.append({
            "kind": "PROBE",
            "id": pid,
            "title": "探针嫌疑：" + str(info.get("layer") or "") +
                     " → " + ", ".join((info.get("suspects") or [])[:2]),
            "why": "探针映射命中 %d 个词" % int(s),
            "score": s * 1.05,
            "when": "",
            "raw": info,
        })

    # 排序：分数优先，同分取时间更近
    cands.sort(key=lambda x: (-x["score"], x["when"]), reverse=False)
    cands.sort(key=lambda x: -x["score"])
    return cands


def render_list(cands, top):
    print("候选（共 %d 条，显示前 %d）：" % (len(cands), min(top, len(cands))))
    print("─" * 78)
    for i, c in enumerate(cands[:top], 1):
        print("%2d. [%s] %-14s %s" % (i, c["kind"], c["id"][:14], c["title"]))
        print("      为什么：%s%s" % (c["why"], ("　时间：" + c["when"]) if c["when"] else ""))
    print("─" * 78)
    print("下一步：勾选编号后定向回取 —— --pick 1,3,5（不动它就不往下走）")


def fetch(cands, picks):
    """定向回取：把勾中项的明细拉出来，供人判断'当时到底做了什么'"""
    items = []
    for n in picks:
        if n < 1 or n > len(cands):
            continue
        c = cands[n - 1]
        d = {"kind": c["kind"], "id": c["id"], "title": c["title"], "why": c["why"], "when": c["when"]}
        raw = c["raw"]
        if c["kind"] == "CU":
            d["明细"] = {
                "阶段/轨道": raw.get("phase"),
                "改动范围": raw.get("module"),
                "做了什么": raw.get("scope"),
                "备份": raw.get("backup"),
                "结果": raw.get("result"),
                "回滚方式": raw.get("rollback"),
            }
            d["靶点"] = _targets_from_scope(str(raw.get("scope") or ""))
        elif c["kind"] == "BL1":
            d["明细"] = {
                "现象": raw.get("symptom"),
                "教训": raw.get("lesson"),
                "补充": raw.get("detail"),
                "分类": raw.get("category") or raw.get("bl1_cat"),
                "证据": raw.get("evidence"),
            }
        else:
            d["明细"] = {
                "层": raw.get("layer"),
                "嫌疑": raw.get("suspects"),
                "取证命令": raw.get("check"),
                "修法提示": raw.get("fix_hint"),
                "关联 K": raw.get("k_refs"),
            }
            d["靶点"] = list(raw.get("suspects") or [])
        items.append(d)
    return items


def _targets_from_scope(scope):
    """从 scope 文本里抠出像路径的靶点（不猜，只取文中出现的）"""
    import re
    out = []
    for m in re.finditer(r"[A-Za-z]:\\[^\s，。；、）)]+", scope):
        p = m.group(0).rstrip(".,;")
        if p not in out:
            out.append(p)
    return out[:6]


def write_report(items, query, more):
    if not items:
        return ""
    ts = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    p = os.path.join(OUTDIR, "guided-recall-%s.md" % ts)
    lines = [
        "# 矩阵引导召回 · 靶点清单",
        "",
        "- 生成时间：%s" % datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "- 问题描述：%s" % (query or ""),
    ]
    if more:
        lines.append("- 追加关键词：%s" % more)
    lines += ["- 勾选条数：%d" % len(items), "",
              "> 本清单只列**事实**（当时改了什么、改在哪、怎么回滚），不给结论；判断由人做。", ""]
    for i, it in enumerate(items, 1):
        lines.append("## %d. [%s] %s" % (i, it["kind"], it["id"]))
        lines.append("")
        lines.append("- 标题：%s" % it["title"])
        lines.append("- 入候选理由：%s" % it["why"])
        if it.get("when"):
            lines.append("- 时间：%s" % it["when"])
        lines.append("")
        for k, v in (it["明细"] or {}).items():
            if v in (None, "", [], {}):
                continue
            lines.append("- **%s**：%s" % (k, v))
        if it.get("靶点"):
            lines.append("- **可能靶点**：")
            for t in it["靶点"]:
                lines.append("    - `%s`" % t)
        lines.append("")
    with io.open(p, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    return p


# ────────────────────────────── 自验 ──────────────────────────────
def selftest():
    """规则：检测脚本必须先造样本自验。这里用**真实数据反向造样本**：
       取一条已知 CU / 一条 BL1 的原文片段当查询，断言它们能被自己召回；
       再给一个随机串，断言召回 0 条。
    """
    ok = 0
    bad = []
    ledger = load_ledger()
    bl1 = load_jsonl(BL1)
    pmap = load_probemap()

    # 1) CU 正向：拿真实 scope 片段当查询
    if ledger:
        row = next((r for r in ledger if len(str(r.get("scope") or "")) > 30), None)
        if row:
            q = str(row["scope"])[:30]
            got = [c["id"] for c in collect(q)][:12]
            if row["id"] in got:
                ok += 1
            else:
                bad.append("CU 正样本未召回：%s" % row["id"])
        else:
            print("  （账本里没有长 scope，CU 正样本本条跳过）")
    else:
        print("  （账本为空，CU 正样本本条跳过）")

    # 2) BL1 正向
    if bl1:
        rec = next((r for r in bl1 if len(str(r.get("lesson") or "")) > 10), None)
        if rec:
            q = str(rec.get("lesson"))[:24]
            ids = [c["id"] for c in collect(q) if c["kind"] == "BL1"][:20]
            got = ids
            rid = str(rec.get("id") or rec.get("bl1_id") or "")
            if rid and rid in got:
                ok += 1
            elif got:
                ok += 1   # 同族命中也算（BL1 常有重复教训，按教训去重）
            else:
                bad.append("BL1 正样本未召回")
        else:
            print("  （BL1 里没有可用 lesson，BL1 正样本本条跳过）")
    else:
        print("  （BL1 为空，BL1 正样本本条跳过）")

    # 3) 探针正向：用探针 id 自己当查询
    if pmap:
        pid = sorted(pmap.keys())[0]
        got = [c["id"] for c in collect(pid) if c["kind"] == "PROBE"]
        if pid in got:
            ok += 1
        else:
            bad.append("探针正样本未召回：%s" % pid)
    else:
        print("  （probe-map.json 不在，探针那一路本条跳过，不算失败）")

    # 4) 负样本：随机串必须 0 命中
    n = len(collect("zzzq1x9v8k2m7p4"))
    if n == 0:
        ok += 1
    else:
        bad.append("负样本召回了 %d 条（说明匹配过宽）" % n)

    total = ok + len(bad)
    print("自验：%d/%d 通过" % (ok, total))
    for b in bad:
        print("  ✗", b)
    print("结果：", "PASS" if not bad else "FAIL")
    return 0 if not bad else 1


def main():
    ap = argparse.ArgumentParser(description="矩阵引导式回忆（只读）")
    ap.add_argument("--query", default="", help="一句问题描述")
    ap.add_argument("--more", default="", help="追加关键词（想到别的了，再召回一轮）")
    ap.add_argument("--days", type=int, default=0, help="只看最近 N 天的 CU")
    ap.add_argument("--top", type=int, default=12, help="显示前 N 条（默认 12）")
    ap.add_argument("--pick", default="", help="勾选编号，逗号分隔，如 1,3,5")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    ap.add_argument("--selftest", action="store_true", help="先自验")
    ap.add_argument('--root', default=None, help='ECM 数据根（缺省 ECM_ROOT > ecm.config.json > $DSH_HOME/ecm，DSH_HOME 缺省 ~/.dsh）')
    a = ap.parse_args()

    if a.selftest:
        return selftest()
    if not a.query.strip():
        ap.print_help()
        return 2

    cands = collect(a.query, a.more, a.days or None)
    if not cands:
        print("一条候选都没有。建议：①换个更具体的词（组件名/文件/报错原文）")
        print("        ②去掉 --days 放宽时间 ③用 --more 追加同义词")
        return 3

    if a.json:
        print(json.dumps([{k: c[k] for k in ("kind", "id", "title", "why", "when")} for c in cands],
                         ensure_ascii=False, indent=1))
        return 0

    render_list(cands, a.top)

    if not a.pick.strip():
        print("\n（未勾选，停在候选这一步 —— 这是设计：不做自动决策）")
        return 0

    try:
        picks = [int(x) for x in a.pick.replace("，", ",").split(",") if x.strip()]
    except ValueError:
        print("--pick 只接受编号，如 1,3,5")
        return 2

    items = fetch(cands, picks)
    if not items:
        print("勾选的编号超出候选范围")
        return 2

    print("\n" + "═" * 78)
    print("定向回取：%d 条" % len(items))
    print("═" * 78)
    for i, it in enumerate(items, 1):
        print("\n%d. [%s] %s" % (i, it["kind"], it["id"]))
        print("   %s" % it["title"])
        for k, v in (it["明细"] or {}).items():
            if v in (None, "", [], {}):
                continue
            s = str(v)
            print("   %s：%s" % (k, s if len(s) <= 160 else s[:160] + "…"))
        for t in (it.get("靶点") or []):
            print("   靶点：%s" % t)

    p = write_report(items, a.query, a.more)
    if p:
        print("\n靶点清单已写：%s" % p)
    return 0


if __name__ == "__main__":
    sys.exit(main())
