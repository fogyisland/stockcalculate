-- Phase 6 T1-fix: add createdAt column to BacktestRun so the API list
-- response (BacktestRunRow DTO in platform/src/lib/backtest-types.ts) can
-- surface a real createdAt timestamp instead of a synthetic value.
--
-- The DTO declared `createdAt: string` in commit 50a2160, but the
-- BacktestRun model lacked the column — a DTO/column mismatch flagged by
-- the T1 review verifier.
--
-- DEFAULT CURRENT_TIMESTAMP(3) backfills the 15 existing Phase 11 T6 rows
-- with the deploy time. DATETIME(3) matches Prisma's default DateTime
-- precision (milliseconds).

ALTER TABLE `backtestrun` ADD COLUMN `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);
