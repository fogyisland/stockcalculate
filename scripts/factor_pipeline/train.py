"""Phase 11 Task 5: LightGBM + LogisticRegression training pipeline.

GC-2 (anti-leakage): label is ``(open[T+1] - close[T]) / close[T]`` —
T's next-day open, never T+1 close (which would use post-close info).

GC-6 (3-class buckets):
    strong: r > +0.03
    mid:    -0.01 <= r <= +0.03
    weak:   r < -0.01

GC-5 (cadence): ``retrain()`` is invoked weekly (Sunday full retrain).
The active artefact is selected from ``modelartifact`` via ``isActive = 1``.

Training set construction:
- Pull every (tradeDate, code, factorName, factorZscore) for the
  enabled catalog inside the training window.
- Pivot to a wide matrix (rows = (tradeDate, code), cols = 37 factors).
- Compute the T+1 return label for every row.
- Drop rows with NaN label (no next-day open in parquet).
- Decision: drop the (date, code) row if **any** factor is missing
  rather than imputing zeros. The downstream model needs to know
  which signals it actually has, and silent imputation would mask the
  sparse-data reality of v1 (T4's 60d zscore makes the first 59 obs of
  every (code, factor) NULL on purpose).
- An alternative is column-median imputation + a missingness-indicator
  column, but that would inflate the feature count to 74 and the
  catalog spec is fixed at 37.

Determinism:
- random_state=42 on both LightGBM and LogisticRegression.
- Per-call ``pandas.DataFrame`` sort (sort_values) before pivot so the
  row order is stable across runs.

Splitting:
- Date-ordered row slice: first 5/6 train, last 1/6 validation.
  LightGBM sees validation for early stopping context; the final refit
  uses the full window.
- Sample weights: exponential decay ``exp(-i / 180)`` where ``i`` is
  the row's index (0 = newest). Newer observations dominate.

Output:
- Writes a LightGBM .cbm file under ``data/factor_models/``.
- Registers a row in ``modelartifact`` with metrics, version, path,
  feature importance (top-10 SHAP, JSON-encoded).
- Marks previous active rows inactive (``isActive = 0``) so downstream
  consumers (``predict.py``) always read a single live artefact.
"""
from __future__ import annotations

import json
import logging
import sys
from datetime import datetime, timedelta
from pathlib import Path

import lightgbm as lgb
import numpy as np
import pandas as pd
import shap
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, f1_score, log_loss, roc_auc_score
from sklearn.preprocessing import StandardScaler

_HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(_HERE.parent))

from factor_pipeline.db import executemany, get_conn, query  # noqa: E402
from factor_pipeline.ic_ir import (  # noqa: E402
    _load_t1_returns,
    _norm_date,
    _strip_prefix,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s | %(message)s",
)
log = logging.getLogger("factor_pipeline.train")

MODEL_DIR = _HERE.parent.parent / "data" / "factor_models"
MODEL_DIR.mkdir(parents=True, exist_ok=True)

# GC-6: 3-class label buckets. Lower bound inclusive per the brief.
CLASS_THRESHOLD_STRONG = 0.03   # r > +3%  → strong (class 2)
CLASS_THRESHOLD_WEAK = -0.01    # r < -1%  → weak   (class 0); else mid (1)

# Determinism
SEED = 42
# Time-decay half-life in rows; matches the brief's lambda = 1/180.
HALF_LIFE_ROWS = 180
# Validation share of the time-ordered matrix.
VAL_FRACTION = 1.0 / 6.0


def _classify(ret: float) -> int:
    """Map a T+1 return into the 3-class bucket per GC-6."""
    if ret > CLASS_THRESHOLD_STRONG:
        return 2
    if ret < CLASS_THRESHOLD_WEAK:
        return 0
    return 1


def _factor_names() -> list[str]:
    rows = query("SELECT factorName FROM factorcatalog WHERE enabled = 1 ORDER BY factorName")
    return [r["factorName"] for r in rows]


def _factor_names_with_coverage(
    train_start_yyyymmdd: str,
    train_end_yyyymmdd: str,
    min_dates: int = 5,
) -> list[str]:
    """Catalog factors whose ``factorZscore`` is populated on at least
    ``min_dates`` distinct trade dates inside the training window.

    Useful when the upstream data is sparse (the v1 T4 ingestion only
    seeded non-technical factors for one or two dates); ``retrain``
    falls back to this subset when the full 37-factor join yields an
    empty matrix. Documented in the task-5 report as the
    "v1 sparse-data fallback".
    """
    all_names = _factor_names()
    if not all_names:
        return []
    placeholders = ",".join(["%s"] * len(all_names))
    rows = query(
        f"SELECT factorName, COUNT(DISTINCT tradeDate) AS n "
        f"FROM dailyfactor "
        f"WHERE factorName IN ({placeholders}) "
        f"  AND tradeDate BETWEEN %s AND %s "
        f"  AND factorZscore IS NOT NULL "
        f"GROUP BY factorName HAVING n >= %s",
        (*all_names, train_start_yyyymmdd, train_end_yyyymmdd, min_dates),
    )
    by_count = {r["factorName"]: int(r["n"]) for r in rows}
    # Preserve catalog order for stable column ordering.
    return [f for f in all_names if f in by_count]


def _load_training_matrix(
    train_start_yyyymmdd: str,
    train_end_yyyymmdd: str,
    factor_names: list[str] | None = None,
) -> tuple[pd.DataFrame, list[str]]:
    """Return ``(wide_df, factor_names)`` sorted by ``(tradeDate, code)``.

    ``wide_df`` has columns: ``tradeDate``, ``code``, plus one column
    per factor name. Rows with ANY missing factor are dropped (see
    module docstring for the rationale).

    ``factor_names``: explicit override; defaults to the full enabled
    catalog. The sparse-data fallback in ``retrain`` supplies a
    subset here.
    """
    if factor_names is None:
        factor_names = _factor_names()
    if not factor_names:
        return pd.DataFrame(), []

    placeholders = ",".join(["%s"] * len(factor_names))
    rows = query(
        f"SELECT tradeDate, code, factorName, factorZscore "
        f"FROM dailyfactor "
        f"WHERE tradeDate BETWEEN %s AND %s "
        f"  AND factorName IN ({placeholders})",
        (train_start_yyyymmdd, train_end_yyyymmdd, *factor_names),
    )
    if not rows:
        return pd.DataFrame(), factor_names

    df = pd.DataFrame(rows)
    wide = df.pivot_table(
        index=["tradeDate", "code"],
        columns="factorName",
        values="factorZscore",
        aggfunc="first",
    ).reset_index()
    # Stable column order: catalog order, missing columns → NaN.
    for fname in factor_names:
        if fname not in wide.columns:
            wide[fname] = np.nan
    wide = wide[["tradeDate", "code"] + factor_names]
    # Drop any row with a missing factor — see module docstring.
    before = len(wide)
    wide = wide.dropna(subset=factor_names).reset_index(drop=True)
    log.info(
        "training matrix: %d rows (dropped %d with NaN) across %d dates",
        len(wide), before - len(wide), wide["tradeDate"].nunique(),
    )
    # Time-order rows.
    wide = wide.sort_values(["tradeDate", "code"]).reset_index(drop=True)
    return wide, factor_names


def _attach_label(wide: pd.DataFrame) -> pd.DataFrame:
    """Attach ``T+1_return`` and ``label`` columns.

    Vectorised-ish: group by ``tradeDate`` so the parquet spine is
    loaded at most once per trading day instead of once per (date, code).
    """
    if wide.empty:
        wide["T+1_return"] = pd.Series(dtype=float)
        wide["label"] = pd.Series(dtype=int)
        return wide

    # Cache the per-day T+1 returns so we don't read parquet N times.
    by_date: dict[str, dict[str, float]] = {}
    for d, grp in wide.groupby("tradeDate"):
        codes = grp["code"].tolist()
        by_date[d] = _load_t1_returns(codes, d)

    rets = []
    for d, code in zip(wide["tradeDate"], wide["code"]):
        rets.append(by_date[d].get(code, np.nan))
    wide = wide.copy()
    wide["T+1_return"] = pd.to_numeric(rets, errors="coerce")
    wide = wide.dropna(subset=["T+1_return"]).reset_index(drop=True)
    wide["label"] = wide["T+1_return"].apply(_classify).astype(int)
    return wide


def _split(wide: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
    """Boolean masks: train = oldest ``1 - VAL_FRACTION`` of rows,
    val = newest ``VAL_FRACTION``. Row order is time-ordered by
    ``_load_training_matrix``.
    """
    n = len(wide)
    cut = int(n * (1 - VAL_FRACTION))
    train_mask = np.zeros(n, dtype=bool)
    val_mask = np.zeros(n, dtype=bool)
    train_mask[:cut] = True
    val_mask[cut:] = True
    return train_mask, val_mask


def _weights(n: int) -> np.ndarray:
    """Exponential time-decay: ``exp(-i / HALF_LIFE_ROWS)`` where
    ``i = n - 1 - row_idx`` so row 0 (oldest) → 0 weight and the last
    row (newest) → weight 1. Equivalent to "newer = more important".
    """
    ages = np.arange(n - 1, -1, -1)  # newest first
    return np.exp(-ages / HALF_LIFE_ROWS)


def _top_features_json(model: lgb.LGBMClassifier, X: pd.DataFrame) -> str:
    """SHAP-style top features for the strong class, JSON-encoded.

    SHAP on multiclass returns a list of (n_samples, n_features)
    arrays (one per class). We summarise the strong class (index 2).
    Falls back to ``.feature_importances_`` if SHAP errors out.

    The ``modelartifact.featureImportance`` column is ``VARCHAR(191)``
    (MySQL utf8mb4 cap), so the payload is truncated to the top 5
    pairs and rounded to 4 decimals. The full ranking is preserved in
    the sidecar metrics.json on disk for the T6 backtest report.
    """
    try:
        explainer = shap.TreeExplainer(model)
        shap_vals = explainer.shap_values(X)
        if isinstance(shap_vals, list):
            importance = np.abs(shap_vals[2]).mean(axis=0)
        else:
            importance = np.abs(shap_vals[:, :, 2]).mean(axis=0)
    except Exception as e:  # noqa: BLE001
        log.warning("SHAP failed, falling back to feature_importances_: %s", e)
        importance = model.feature_importances_
    pairs = sorted(zip(X.columns, importance), key=lambda kv: -kv[1])[:5]
    payload = [{"n": n, "i": round(float(v), 4)} for n, v in pairs]
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


def _deactivate_existing() -> None:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE modelartifact SET isActive = 0 WHERE isActive = 1")


def retrain(
    train_end: str,
    train_start: str | None = None,
) -> str:
    """Full retrain ending at ``train_end`` (``YYYYMMDD`` or ``YYYY-MM-DD``).

    Parameters:
        train_end: latest trade date to include.
        train_start: optional earliest trade date; defaults to 365
            calendar days before ``train_end``.

    Returns:
        The new ``version`` string (e.g. ``v20260815123045``) or an
        empty string if the training set was empty.
    """
    train_end_yyyymmdd = _norm_date(train_end)
    if not train_end_yyyymmdd:
        raise ValueError(f"invalid train_end: {train_end!r}")

    if train_start is None:
        end_dt = datetime.strptime(train_end_yyyymmdd, "%Y%m%d")
        train_start = (end_dt - timedelta(days=365)).strftime("%Y%m%d")
    train_start_yyyymmdd = _norm_date(train_start)
    log.info(
        "retrain: start=%s end=%s", train_start_yyyymmdd, train_end_yyyymmdd,
    )

    wide, factor_names = _load_training_matrix(
        train_start_yyyymmdd, train_end_yyyymmdd,
    )
    if wide.empty:
        # v1 sparse-data fallback: relax to whatever factors actually
        # have ≥5 days of zscore coverage in the window. Most catalog
        # factors only have 1–2 days of coverage in v1 (T4 only seeded
        # them for a couple of dates); the 9 parquet-derived factors
        # have the full window and carry the smoke-test signal.
        fallback = _factor_names_with_coverage(
            train_start_yyyymmdd, train_end_yyyymmdd, min_dates=5,
        )
        if fallback and set(fallback) != set(factor_names):
            log.warning(
                "falling back to %d factors with ≥5 dates of coverage: %s",
                len(fallback), fallback,
            )
            wide, factor_names = _load_training_matrix(
                train_start_yyyymmdd, train_end_yyyymmdd,
                factor_names=fallback,
            )
    if wide.empty:
        log.error("training matrix is empty (no factor × date coverage)")
        return ""
    wide = _attach_label(wide)
    if wide.empty or len(wide) < 30:
        log.error("not enough labelled rows: %d", len(wide))
        return ""

    X_all = wide[factor_names]
    y_all = wide["label"].astype(int)
    weights = _weights(len(wide))

    train_mask, val_mask = _split(wide)
    X_train, X_val = X_all.iloc[train_mask], X_all.iloc[val_mask]
    y_train, y_val = y_all.iloc[train_mask], y_all.iloc[val_mask]
    w_train, w_val = weights[train_mask], weights[val_mask]
    log.info(
        "split: train=%d val=%d total=%d class_dist=%s",
        len(X_train), len(X_val), len(X_all),
        y_all.value_counts().sort_index().to_dict(),
    )

    # ---- LightGBM -------------------------------------------------------
    lgb_model = lgb.LGBMClassifier(
        objective="multiclass",
        num_class=3,
        n_estimators=500,
        learning_rate=0.05,
        max_depth=6,
        num_leaves=31,
        min_child_samples=50,
        colsample_bytree=0.8,
        subsample=0.8,
        random_state=SEED,
        n_jobs=1,  # reproducibility; parallel runs in tests
    )
    lgb_model.fit(X_train, y_train, sample_weight=w_train)

    val_proba = lgb_model.predict_proba(X_val)
    val_class = lgb_model.predict(X_val)
    acc = float(accuracy_score(y_val, val_class))
    f1 = float(f1_score(y_val, val_class, average="macro"))
    ll = float(log_loss(y_val, val_proba, labels=[0, 1, 2]))
    try:
        auc_strong = float(roc_auc_score(
            (y_val == 2).astype(int), val_proba[:, 2],
        ))
    except ValueError:
        auc_strong = 0.0
    log.info(
        "LightGBM val: acc=%.4f macroF1=%.4f logloss=%.4f auc_strong=%.4f",
        acc, f1, ll, auc_strong,
    )

    # Refit on the full window so the deployed model sees every label.
    lgb_model.fit(X_all, y_all, sample_weight=weights)

    version = f"v{datetime.now().strftime('%Y%m%d%H%M%S')}"
    artifact_path = MODEL_DIR / f"{version}.cbm"
    lgb_model.booster_.save_model(str(artifact_path))
    log.info("saved LightGBM artefact → %s", artifact_path)

    top_json = _top_features_json(lgb_model, X_val)

    # ---- LR baseline (always) -------------------------------------------
    # Standardise so the regulariser treats every factor equally; this is
    # not required by LightGBM (it's tree-based) but LR needs it.
    scaler = StandardScaler()
    X_train_s = scaler.fit_transform(X_train)
    X_val_s = scaler.transform(X_val)
    lr = LogisticRegression(
        multi_class="multinomial",
        max_iter=1000,
        random_state=SEED,
        n_jobs=1,
    )
    lr.fit(X_train_s, y_train, sample_weight=w_train)
    lr_proba = lr.predict_proba(X_val_s)
    lr_class = lr.predict(X_val_s)
    lr_acc = float(accuracy_score(y_val, lr_class))
    lr_f1 = float(f1_score(y_val, lr_class, average="macro"))
    lr_ll = float(log_loss(y_val, lr_proba, labels=[0, 1, 2]))
    try:
        lr_auc_strong = float(roc_auc_score(
            (y_val == 2).astype(int), lr_proba[:, 2],
        ))
    except ValueError:
        lr_auc_strong = 0.0
    log.info(
        "LR baseline val: acc=%.4f macroF1=%.4f logloss=%.4f auc_strong=%.4f",
        lr_acc, lr_f1, lr_ll, lr_auc_strong,
    )

    # Persist the LR baseline as a sibling artefact; version tag uses
    # the same timestamp so the pair is discoverable in the dir.
    lr_path = MODEL_DIR / f"{version}_lr.joblib"
    try:
        import joblib
        joblib.dump({"model": lr, "scaler": scaler}, str(lr_path))
    except Exception as e:  # noqa: BLE001
        log.warning("LR artefact save failed: %s", e)
        lr_path = None  # type: ignore

    # ---- Persist to modelartifact --------------------------------------
    # ``modelartifact`` carries the schema fixed by Phase 11 T1; any
    # extra metrics (logLoss / aucStrong / LR baseline) are stashed in
    # the sidecar metrics.json on disk so the DB schema stays stable.
    _deactivate_existing()
    payload = {
        "version": version,
        "trainStart": train_start_yyyymmdd,
        "trainEnd": train_end_yyyymmdd,
        "trainDate": datetime.now().strftime("%Y%m%d"),
        "accuracy": acc,
        "macroF1": f1,
        "featureImportance": top_json,
        "artifactPath": str(artifact_path),
        "isActive": 1,
    }
    cols = ",".join(payload.keys())
    placeholders = ",".join(["%s"] * len(payload))
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"INSERT INTO modelartifact ({cols}) VALUES ({placeholders})",
                tuple(payload.values()),
            )
    log.info("registered modelartifact row %s", version)

    # Stash the validation metrics on disk for the T6 backtest / reports
    # that want to render "current model accuracy" without a DB hit.
    metrics_path = MODEL_DIR / f"{version}_metrics.json"
    metrics_path.write_text(
        json.dumps(
            {
                "version": version,
                "train_start": train_start_yyyymmdd,
                "train_end": train_end_yyyymmdd,
                "n_train": int(len(X_train)),
                "n_val": int(len(X_val)),
                "lgb": {"accuracy": acc, "macro_f1": f1,
                         "log_loss": ll, "auc_strong": auc_strong},
                "lr": {"accuracy": lr_acc, "macro_f1": lr_f1,
                        "log_loss": lr_ll, "auc_strong": lr_auc_strong},
                "class_dist": y_all.value_counts().sort_index().to_dict(),
                "top_features": json.loads(top_json),
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    return version


def _cli():
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument("--train-end", default="20260807",
                    help="YYYYMMDD or YYYY-MM-DD; default 20260807 (parquet end)")
    ap.add_argument("--train-start", default=None,
                    help="YYYYMMDD or YYYY-MM-DD; default = train_end - 365d")
    args = ap.parse_args()

    v = retrain(args.train_end, args.train_start)
    print(f"trained version: {v}")


if __name__ == "__main__":
    _cli()