"""Phase 11 Task 5: daily inference.

Loads the active LightGBM artefact from ``modelartifact`` and writes
``prediction`` rows for every universe code that has a complete
``factorZscore`` vector on ``date``.

Determinism:
- The model file is the only stochastic component; once it's persisted
  by ``train.py`` every run of ``predict_for_date`` produces identical
  output for the same date.

Coverage strategy:
- We require the FULL factor vector (no missing factors) for a code to
  be predicted. Sparse rows are skipped silently — ``prediction`` is
  the model's confident output, not a "we tried but couldn't" log.
  (If a downstream product needs the negative case, it can join with
  ``stockuniverse`` and ``dailyfactor`` to find codes absent from
  ``prediction``.)
"""
from __future__ import annotations

import logging
import sys
from datetime import datetime
from pathlib import Path

import lightgbm as lgb
import numpy as np
import pandas as pd

_HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(_HERE.parent))

from factor_pipeline.db import executemany, query, query_one  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s | %(message)s",
)
log = logging.getLogger("factor_pipeline.predict")

MODEL_DIR = _HERE.parent.parent / "data" / "factor_models"

CLASS_NAMES = {0: "weak", 1: "mid", 2: "strong"}


def _factor_names() -> list[str]:
    rows = query("SELECT factorName FROM factorcatalog WHERE enabled = 1 ORDER BY factorName")
    return [r["factorName"] for r in rows]


def _model_feature_names(booster: lgb.Booster) -> list[str]:
    """Return the feature names the model was trained on.

    LightGBM stores the column list in ``feature_name``; if absent
    (some early versions dropped it on save) we fall back to the
    catalog order so the caller still gets a usable list.
    """
    names = list(booster.feature_name())
    if names:
        return names
    return _factor_names()


def _load_features(date_yyyymmdd: str, factor_names: list[str]) -> pd.DataFrame:
    """Wide matrix indexed by ``code`` with one column per factor.

    Rows with any missing factor are dropped (mirrors ``train.py``'s
    ``dropna`` policy so train and predict see the same shape).
    """
    placeholders = ",".join(["%s"] * len(factor_names))
    rows = query(
        f"SELECT code, factorName, factorZscore "
        f"FROM dailyfactor "
        f"WHERE tradeDate = %s AND factorName IN ({placeholders}) "
        f"  AND factorZscore IS NOT NULL",
        (date_yyyymmdd, *factor_names),
    )
    if not rows:
        return pd.DataFrame()
    df = pd.DataFrame(rows)
    wide = df.pivot_table(
        index="code", columns="factorName", values="factorZscore", aggfunc="first",
    )
    for fname in factor_names:
        if fname not in wide.columns:
            wide[fname] = np.nan
    wide = wide[factor_names]
    before = len(wide)
    wide = wide.dropna(axis=0)
    log.info(
        "predict: %d codes have full factor vector (dropped %d sparse) on %s",
        len(wide), before - len(wide), date_yyyymmdd,
    )
    return wide


def predict_for_date(date: str) -> int:
    """Run the active model on ``date`` and UPSERT predictions.

    Returns the number of ``prediction`` rows written.
    """
    # Compact YYYYMMDD expected; tolerate dashed.
    if "-" in date:
        date = date.replace("-", "")
    if len(date) != 8 or not date.isdigit():
        raise ValueError(f"invalid date: {date!r}")

    artifact = query_one(
        "SELECT version, artifactPath FROM modelartifact WHERE isActive = 1 "
        "ORDER BY trainDate DESC LIMIT 1",
    )
    if not artifact:
        log.error("no active model in modelartifact")
        return 0
    version = artifact["version"]
    path = artifact["artifactPath"]
    if not Path(path).exists():
        log.error("artifact path missing on disk: %s", path)
        return 0

    factor_names = _factor_names()
    if not factor_names:
        log.error("factorcatalog empty")
        return 0
    booster = lgb.Booster(model_file=path)
    # Use the model's own feature list — training may have fallen
    # back to a sparse-data subset of the catalog (see ``train.retrain``
    # ``_factor_names_with_coverage``), so the deployed model may
    # accept fewer columns than the catalog promises.
    feature_names = _model_feature_names(booster)
    feats = _load_features(date, feature_names)
    if feats.empty:
        log.warning("no features for date %s", date)
        return 0

    proba = booster.predict(feats.values)
    classes = proba.argmax(axis=1)

    now = datetime.utcnow().isoformat(timespec="seconds")
    payload = []
    for code, row_proba, cls in zip(feats.index, proba, classes):
        payload.append((
            date,
            code,
            CLASS_NAMES[int(cls)],
            float(row_proba[2]),  # probaStrong
            float(row_proba[1]),  # probaMid
            float(row_proba[0]),  # probaWeak
            version,
            "[]",
            now,
        ))

    # REPLACE keeps the (tradeDate, code) PK idempotent — running
    # predict twice for the same date just refreshes the row.
    executemany(
        """INSERT INTO prediction
              (tradeDate, code, predClass,
               probaStrong, probaMid, probaWeak,
               modelVersion, topFeatures, createdAt)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
           ON DUPLICATE KEY UPDATE
              predClass    = VALUES(predClass),
              probaStrong  = VALUES(probaStrong),
              probaMid     = VALUES(probaMid),
              probaWeak    = VALUES(probaWeak),
              modelVersion = VALUES(modelVersion),
              createdAt    = VALUES(createdAt)""",
        payload,
    )
    log.info("predict: wrote %d prediction rows for %s (model %s)",
             len(payload), date, version)
    return len(payload)


def _cli():
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument("--date", default="20260807",
                    help="YYYYMMDD or YYYY-MM-DD; default 20260807 (parquet end)")
    args = ap.parse_args()

    n = predict_for_date(args.date)
    print(f"wrote {n} prediction rows")


if __name__ == "__main__":
    _cli()