-- Phase 7 T1: FactorAnalysisRun table for the factor-analysis product page.
--
-- Stores the JSON output of run_factor_analysis(endDate, lookback) so the
-- 5 admin factor views can render without re-computing. Mirrors the
-- ``BacktestRun`` shape (runId String PK, endDate/lookback params,
-- status lifecycle, resultsJson Text blob, userId Int? link to admin,
-- createdAt/finishedAt timestamps) per Phase 6 conventions.
--
-- Created via hand-rolled SQL rather than ``prisma migrate diff`` because
-- the shadow DB can't replay the Phase 11 ``20260813_phase11_daily_factor``
-- migration (it tries to ``INSERT FROM daily_factor_raw`` which doesn't
-- exist on a fresh DB — see P3018). The schema is small and the column
-- list mirrors what ``prisma migrate diff`` would emit:
--
--   CREATE TABLE ``FactorAnalysisRun`` (...)
--     PRIMARY KEY (runId)
--     INDEX createdAt, INDEX status
--   ENGINE=InnoDB CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
--
-- Note: MySQL on Windows is case-insensitive so the actual on-disk
-- identifier will be ``factoranalysisrun`` (same convention as
-- ``factorcatalog``, ``prediction``, ``dailyfactor``).

CREATE TABLE `FactorAnalysisRun` (
    `runId`       VARCHAR(191) NOT NULL,
    `endDate`     VARCHAR(191) NOT NULL,
    `lookback`    INTEGER       NOT NULL,
    `status`      VARCHAR(191) NOT NULL,
    `resultsJson` TEXT          NULL,
    `error`       TEXT          NULL,
    `userId`      INTEGER       NULL,
    `createdAt`   DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `finishedAt`  DATETIME(3)   NULL,

    PRIMARY KEY (`runId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Indexes on createdAt and status (matching the two @@index directives
-- in schema.prisma). Prisma's naming convention renders these as
-- ``FactorAnalysisRun_createdAt_idx`` and ``FactorAnalysisRun_status_idx``.

CREATE INDEX `FactorAnalysisRun_createdAt_idx` ON `FactorAnalysisRun`(`createdAt`);

CREATE INDEX `FactorAnalysisRun_status_idx` ON `FactorAnalysisRun`(`status`);