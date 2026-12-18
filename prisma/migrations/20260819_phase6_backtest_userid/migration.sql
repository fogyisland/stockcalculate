-- Phase 6 T1: add userId column + index to BacktestRun so the Phase 6
-- /backtest product page can link a run to the submitting user.
--
-- The table is created and queried in MySQL as `backtestrun` (lowercase,
-- backtick-quoted) — see Phase 11 init migration ``20260813_phase11_init``,
-- which is the actual identifier on this instance. MySQL on Windows is
-- case-insensitive for identifiers (``lower_case_table_names`` default 1),
-- so the bare ``BackTestRun`` would resolve to the same table; we use the
-- lowercase name to match the most recent applied migration
-- (``20260815_phase11_backtest_win_rate``) and stay consistent with the
-- current ``backtest.py`` INSERT path which selects from ``backtestrun``.
--
-- Column is nullable so legacy Phase 11 T6 rows (no user) remain valid.
-- The ``@@index([userId])`` from the Prisma schema renders as
-- ``BacktestRun_userId_idx`` by Prisma's naming convention.

ALTER TABLE `backtestrun` ADD COLUMN `userId` INTEGER NULL;

CREATE INDEX `BacktestRun_userId_idx` ON `BacktestRun`(`userId`);
