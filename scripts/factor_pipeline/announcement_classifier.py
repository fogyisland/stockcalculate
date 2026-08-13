"""公告关键词分类:基于 jieba 分词 + 关键词映射。

Used by ingest.ingest_announcements() to label an A-share disclosure as one of
reduction / earnings / acquisition / investigation / repurchase / other with a
sentiment tag (positive / negative / neutral).

GC-1 hint: every label here is consumed downstream at the T+1 inference step;
classifying a T-day announcement as ``positive`` only matters if it's available
by T's 15:00 close, which ingest_enforces separately by filtering on
``ann_time >= T 15:30``.
"""
import jieba

RULES = {
    "reduction": ["减持", "拟减持", "减持计划", "减持股份"],
    "earnings": ["业绩预增", "业绩预减", "扭亏", "净利润增长", "业绩预告"],
    "acquisition": ["并购", "重组", "收购", "重大资产重组", "借壳"],
    "investigation": ["立案调查", "证监会", "立案通知书", "调查通知书"],
    "repurchase": ["回购", "回购注销", "股份回购"],
}


def classify(title: str, summary: str = "") -> tuple[str, str]:
    """Return (ann_type, sentiment_impact)."""
    text = (title or "") + " " + (summary or "")
    # jieba.lcut splits 业绩预告 into 业绩 / 预告 (two tokens). Test against
    # the original string for substring match — the brief's set-membership
    # check misses multi-char keywords because of tokenisation.
    for ann_type, keywords in RULES.items():
        if any(kw in text for kw in keywords):
            return ann_type, _sentiment_for(ann_type)
    return "other", "neutral"


def _sentiment_for(ann_type: str) -> str:
    if ann_type in ("reduction", "investigation"):
        return "negative"
    if ann_type in ("acquisition", "earnings", "repurchase"):
        return "positive"
    return "neutral"
