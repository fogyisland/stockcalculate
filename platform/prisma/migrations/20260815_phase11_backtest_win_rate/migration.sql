-- Add winRate Float? to BacktestRun (Phase 11 T6 review fix).
-- Reviewer finding: backtest.py computed both `win_rate` (overall fraction of
-- trades with ret>0) and `hit_rate_strong` (strong-class bucket hit rate),
-- but only `win_rate` was written to the DB — into a column named `hitRate`.
-- Two distinct metrics were collapsed into one column.
--
-- Resolution: keep `hitRate` as `hit_rate_strong` (the more meaningful metric
-- for a 3-class classifier — does the strong-confidence bucket actually beat
-- the +3% threshold?), and add `winRate` for diagnostics. Both are nullable
-- to remain backwards-compatible with existing rows.
--
-- GC-12: BacktestRun is a Phase 11 table, so adding the column is allowed.
-- No pre-existing Phase 10 model is touched.

ALTER TABLE `backtestrun` ADD COLUMN `winRate` DOUBLE NULL;
