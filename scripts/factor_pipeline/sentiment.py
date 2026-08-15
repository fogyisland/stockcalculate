"""NLP 情绪评分:SnowNLP + 关键词加权。

Used by ``guba_scraper`` to score股吧 posts before they are written to
``GubaPost.sentimentScore``. Two factor catalog rows downstream
(``sentiment_score_5d`` / ``sentiment_extreme``) read this column.

GC-1 note: scoring is **deterministic** — the same ``title + content`` text
yields the same ``sentiment_score`` across processes and runs. ``SnowNLP``
under the hood is a Bayes classifier with a precomputed Bayes prior; it has
no randomness and no sampling. We additionally avoid any per-process state
(seeded RNG, model loading per call) so two cron jobs scraping the same
post hours apart produce byte-identical scores.

Output is clamped to ``[-1.0, +1.0]``.
"""
from __future__ import annotations

import re

import jieba
from snownlp import SnowNLP

# A-share forum / 股票吧 keyword sets. Conservative — these are unambiguous
# directional markers used widely in retail-stock discussion. Anything not
# in the set is left to SnowNLP's Bayesian classifier.
POSITIVE: set[str] = {
    "涨", "涨停", "突破", "新高", "强势", "看好", "机会", "利好",
    "爆发", "翻倍", "增持", "回购", "主升浪", "放量", "反弹",
}
NEGATIVE: set[str] = {
    "跌", "跌停", "破位", "新低", "弱势", "看空", "利空", "套牢",
    "亏损", "暴跌", "减持", "清仓", "退市", "风险", "亏钱",
}


# SnowNLP is sensitive to URL fragments and HTML entities; normalise so
# downstream scoring is on the prose only.
_TAG_RE = re.compile(r"<[^>]+>")
_HTML_ENT_RE = re.compile(r"&[a-zA-Z]+;|&#\d+;")


def _clean(text: str) -> str:
    text = _TAG_RE.sub(" ", text or "")
    text = _HTML_ENT_RE.sub(" ", text)
    return text.strip()


def score_text(title: str, content: str = "") -> float:
    """Return a sentiment score in ``[-1, +1]``.

    Combines SnowNLP's Bayesian sentiment (0..1) with a small keyword-based
    bump for A-share-specific directional markers. The final score is the
    SnowNLP result mapped to ``[-1, 1]`` (subtract 0.5, double it) plus
    a keyword adjustment of ``±0.1`` per net positive/negative match.

    ``content`` is truncated to 200 chars to bound cost (long forum posts
    dilute the title-level signal and slow the SnowNLP Bayes scoring).
    """
    text = (_clean(title) + " " + _clean(content)[:200]).strip()
    if not text:
        return 0.0

    # SnowNLP is a deterministic Bayes classifier; no RNG, no sampling.
    snlp_score = SnowNLP(text).sentiments  # 0..1

    # jieba.lcut returns a list of tokens; use a set for O(1) membership.
    words = set(jieba.lcut(text))
    pos_count = len(words & POSITIVE)
    neg_count = len(words & NEGATIVE)
    kw_adj = (pos_count - neg_count) * 0.1

    score = (snlp_score - 0.5) * 2.0 + kw_adj
    if score > 1.0:
        return 1.0
    if score < -1.0:
        return -1.0
    return score


def score_posts(posts: list[dict]) -> list[dict]:
    """Inject ``sentiment_score`` into each post dict in place.

    Returns the same list for chaining. Skips posts that already have a
    ``sentiment_score`` (idempotent on re-run).
    """
    for p in posts:
        if "sentiment_score" in p and p["sentiment_score"] is not None:
            continue
        p["sentiment_score"] = score_text(
            p.get("title", "") or "",
            p.get("content", "") or "",
        )
    return posts
