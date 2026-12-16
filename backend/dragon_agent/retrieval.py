"""Retrieval policy and ranking. All I/O is mediated by the desktop."""

import asyncio
import math
import re
import time
from collections import defaultdict
from collections.abc import Awaitable, Callable
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

Call = Callable[[str, dict[str, Any]], Awaitable[Any]]


class SearchInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(min_length=1, max_length=1000)
    depth: Literal["fast", "normal", "deep", "multihop", "auto"]
    mode: Literal["hybrid", "lexical", "vector", "bm25"]
    max_hops: Literal[1, 2] = 1
    reranker: bool = False


def ms() -> float:
    return time.monotonic() * 1000


async def search(args: SearchInput, host: Call) -> dict[str, Any]:
    query = args.query.strip()
    if not query:
        raise ValueError("请输入检索问题。")
    started = ms()
    depth = "fast" if args.depth == "auto" else args.depth
    timings = {"rewrite": 0, "recall": 0, "expansion": 0}
    trace: dict[str, Any] = {
        "strategy": depth, "scorer": "rank", "rounds": [], "stageMs": timings,
        "links": [], "stop": "complete",
    }
    notices: list[str] = []
    queries = [query]
    hyde = ""
    if depth in ("normal", "deep"):
        try:
            rewrite = await host("rag.rewrite", {"deep": depth == "deep"})
            queries.extend(rewrite["queries"])
            hyde = rewrite["hyde"]
        except Exception as error:
            notices.append(f"查询扩展未完成，已用原问题检索。{error}")
        timings["rewrite"] = round(ms() - started)
    queries = list(dict.fromkeys(queries))

    start_recall = ms()
    lists = await host("rag.recall", {"queries": queries, "hyde": hyde})
    ranks: dict[str, dict[str, Any]] = {}
    for hits in lists:
        for index, hit in enumerate(hits):
            score = ranks.get(hit["id"], {}).get("score", 0) + 1 / (61 + index)
            ranks[hit["id"]] = dict(hit, score=score)
    timings["recall"] = round(ms() - start_recall)

    def ordered(hits):
        return sorted(hits, key=lambda hit: (-hit["score"], hit["id"]))

    async def coverage(hits):
        return await host("rag.coverage", {"ids": [hit["id"] for hit in hits]})

    if depth == "multihop":
        trace["scorer"] = "rank-and-coverage"
        await expand(args, host, ranks, ordered(ranks.values()), trace)
    ranked = ordered(ranks.values())
    expanded = depth in ("deep", "multihop")
    if expanded and args.reranker and len(ranked) > 1:
        start_rerank = ms()
        try:
            candidates = ranked[:16]
            reranked = await host("rag.rerank", {"ids": [hit["id"] for hit in candidates]})
            by_id = {hit["id"]: hit for hit in candidates}
            if len(reranked) != len(by_id) or set(reranked) != by_id.keys():
                raise ValueError("本地重排结果缺少候选。")
            ranked[:len(candidates)] = [by_id[hit_id] for hit_id in reranked]
            trace["scorer"] = "local-reranker"
        except Exception as error:
            notices.append(f"本地重排未完成，已使用原排序。{error}")
        finally:
            timings["rerank"] = round(ms() - start_rerank)
    by_source: dict[str, int] = defaultdict(int)
    hits = []
    for hit in ranked:
        source = hit["sourceId"]
        by_source[source] += 1
        if by_source[source] <= (3 if expanded else 2):
            hits.append(hit)
        if len(hits) == (10 if expanded else 6):
            break
    if depth == "deep":
        if trace["scorer"] != "local-reranker":
            trace["scorer"] = "rank-and-coverage"
            scores = await coverage(hits)
            hits = ordered([dict(hit, score=hit["score"] * (1 + .35 * scores[hit["id"]])) for hit in hits])
    if not hits:
        notices.append("当前库没有足以引用的检索结果。")
    else:
        top = hits[:3]
        anchors = await coverage(top)
        lexical_anchor = any(anchors.values())
        recurring = any(
            sum(any(candidate["id"] == hit["id"] for candidate in matches) for matches in lists) >= 2
            for hit in top
        )
        corroborated = lexical_anchor or recurring
        if not corroborated:
            notices.append("候选缺少词项或跨召回佐证。请读取原文核验，无法找到直接依据时报告资料不足。")
    return {
        "hits": hits, "notice": " ".join(notices) or None, "trace": trace,
        "durationMs": round(ms() - started), "queries": len(queries), "mode": args.mode,
        "candidates": len(ranks), "expandedWithHyde": bool(hyde),
    }


async def expand(args: SearchInput, host: Call, ranks: dict, seeds: list, trace: dict):
    if not seeds:
        trace["stop"] = "no-seeds"
        return
    started = ms()
    try:
        async with asyncio.timeout(3.2):
            seed_score = seeds[0]["score"]
            query_terms = set(await host("rag.bridge", {}))
            viewed = set(ranks)
            tried: set[str] = set()
            expanded: set[str] = set()
            for _ in range(args.max_hops):
                round_start = ms()
                unvisited = [hit for hit in seeds if hit["id"] not in expanded]
                scores = await host("rag.coverage", {"ids": [hit["id"] for hit in unvisited]})
                weights = {hit["id"]: hit["score"] * (1 + .55 * scores[hit["id"]]) for hit in unvisited}
                frontier = sorted(unvisited, key=lambda hit: (-weights[hit["id"]], hit["id"]))[:5]
                terms_by_id = await host("rag.bridge", {"ids": [hit["id"] for hit in frontier]})
                candidates: dict[str, tuple[str, float]] = {}
                for hit in frontier:
                    hit_id = hit["id"]
                    expanded.add(hit_id)
                    for term in dict.fromkeys(terms_by_id[hit_id]):
                        if term in query_terms or term in tried or len(candidates) >= 256 and term not in candidates:
                            continue
                        weight = weights[hit_id] * (1.7 if re.search(r"[_./:-]|[a-z][A-Z]|\d", term) else 1)
                        if weight > candidates.get(term, ("", 0))[1]:
                            candidates[term] = (hit_id, weight)
                if not candidates:
                    trace["stop"] = "no-terms"
                    return
                stats = await host("rag.frequencies", {"terms": list(candidates)})
                count = stats["count"]
                weighted = []
                for term, (_, weight) in candidates.items():
                    df = stats["documents"].get(term, 0)
                    if 2 <= df <= max(3, count * .30):
                        weighted.append((term, weight * math.log1p((count - df + .5) / (df + .5))))
                terms = [term for term, _ in sorted(weighted, key=lambda item: (-item[1], item[0]))[:12]]
                if not terms:
                    trace["stop"] = "no-terms"
                    return
                tried.update(terms)
                lists = await host("rag.expand", {"terms": terms, "visited": list(viewed)})
                additions: dict[str, dict] = {}
                for index in range(4):
                    for term, related in zip(terms, lists):
                        if index >= len(related):
                            continue
                        hit = related[index]
                        hit_id = hit["id"]
                        if hit_id in viewed or len(additions) >= 32:
                            continue
                        source = candidates[term][0]
                        score = min(seed_score * .95, ranks[source]["score"] * .82) / (1 + .12 * index)
                        if score > additions.get(hit_id, {}).get("score", 0):
                            additions[hit_id] = dict(hit, score=score)
                        if len(trace["links"]) < 64 and not any(
                            link["from"] == source and link["to"] == hit_id for link in trace["links"]
                        ):
                            trace["links"].append({"from": source, "to": hit_id, "term": term})
                ranks.update(additions)
                viewed.update(additions)
                trace["rounds"].append({
                    "terms": terms, "examined": sum(map(len, lists)), "added": len(additions),
                    "durationMs": round(ms() - round_start),
                })
                if not additions:
                    trace["stop"] = "no-new-passages"
                    return
                seeds = list(additions.values())
            trace["stop"] = "limit"
    except TimeoutError:
        trace["stop"] = "deadline"
    finally:
        trace["stageMs"]["expansion"] = round(ms() - started)
