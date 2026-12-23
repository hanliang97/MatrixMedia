#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""需求墙去重：每个账号同时只允许存在一条 open 的 [需求墙] issue。

规则（作者定）：
  - 同一 GitHub 账号同时只能有 1 条未关闭的 [需求墙] issue
  - 若有多条，保留**最早创建**的那条（先来先占），其余全部关闭
  - 关闭时统一留言，说明「单账号只能存在一个 issue」并指向保留的那条
  - 作者本人（hanliang97）的置顶公告贴不受此规则约束，永远跳过

用法：
    python3 dedupe_requirements.py            # 只报告，不动作（默认）
    python3 dedupe_requirements.py --apply    # 真的关闭多余 issue

设计取舍：
  - 默认 dry-run。批量关别人的 issue 是不可逆的公开动作，必须显式 --apply。
  - 只处理标题以 [需求墙] 开头的 issue；声明贴、找茬贴、维护者征集等非需求类不碰。
  - 保留最早那条而不是最新那条：先提的人先占坑，后提的人知道要等前一条解决。
"""
import argparse
import json
import subprocess
import sys
from collections import defaultdict

REPO = "/Users/edy/Documents/user/MatrixMedia"
AUTHOR_LOGIN = "hanliang97"
REQ_PREFIX = "[需求墙]"

CLOSE_COMMENT = """同一个账号同时只允许存在一条需求 issue，本条先关闭。

保留的是 #{keep}（{keep_title}），后续需求请在那条里补充；等它解决/关闭后可以再提新的。

这样做的原因：一个人同时挂着多条需求，维护端无法判断优先级，需求墙也会被同一个人的多条占满。
（帖内悬赏由作者本人决定，机器人不承诺任何金额。）"""


def gh(args):
    r = subprocess.run(["gh"] + args, cwd=REPO, capture_output=True, text=True)
    if r.returncode != 0:
        print(f"gh 失败: {' '.join(args)}\n{r.stderr}", file=sys.stderr)
        return None
    out = r.stdout.strip()
    return json.loads(out) if out.startswith(("[", "{")) else out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true", help="真的关闭多余 issue")
    a = ap.parse_args()

    issues = gh(["issue", "list", "--state", "open", "--limit", "300",
                 "--json", "number,title,author,createdAt"]) or []

    # 只保留需求墙类，且排除作者本人的公告
    req = [
        i for i in issues
        if i["title"].startswith(REQ_PREFIX)
        and i["author"]["login"] != AUTHOR_LOGIN
    ]

    by_author = defaultdict(list)
    for i in req:
        by_author[i["author"]["login"]].append(i)

    dupes = {k: v for k, v in by_author.items() if len(v) > 1}

    print(f"open issue 总数        : {len(issues)}")
    print(f"其中 [需求墙] 类       : {len(req)}")
    print(f"涉及账号               : {len(by_author)}")
    print(f"有多条需求的账号       : {len(dupes)}")
    print()

    if not dupes:
        print("没有需要去重的账号：每个账号最多只有一条 [需求墙] issue。")
        return

    total_close = 0
    for login, items in sorted(dupes.items()):
        items = sorted(items, key=lambda x: x["createdAt"])
        keep = items[0]
        drop = items[1:]
        total_close += len(drop)
        print(f"=== {login}  共 {len(items)} 条，保留 #{keep['number']} ===")
        print(f"    保留 #{keep['number']:<4} {keep['createdAt'][0:10]} {keep['title'][:52]}")
        for d in drop:
            print(f"    关闭 #{d['number']:<4} {d['createdAt'][0:10]} {d['title'][:52]}")
        print()

        if not a.apply:
            continue

        for d in drop:
            body = CLOSE_COMMENT.format(
                keep=keep["number"], keep_title=keep["title"]
            )
            # 先留言再关闭，保证对方能看到原因
            r = subprocess.run(
                ["gh", "issue", "comment", str(d["number"]), "--body", body],
                cwd=REPO, capture_output=True, text=True
            )
            if r.returncode != 0:
                print(f"    ! 留言失败 #{d['number']}: {r.stderr.strip()[:100]}")
                continue
            r2 = subprocess.run(
                ["gh", "issue", "close", str(d["number"])],
                cwd=REPO, capture_output=True, text=True
            )
            ok = r2.returncode == 0
            print(f"    {'已关闭' if ok else '关闭失败'} #{d['number']}")

    print(f"需要关闭的多余 issue 共 {total_close} 条")
    if not a.apply:
        print("\n这是预演，没有真的关闭。确认无误后加 --apply 执行。")


if __name__ == "__main__":
    main()