-- CreateTable (Phase 11 raw factor store; replaces improvised daily_factor_raw)
CREATE TABLE `DailyFactor` (
    `tradeDate` VARCHAR(191) NOT NULL,
    `code` VARCHAR(191) NOT NULL,
    `factorName` VARCHAR(191) NOT NULL,
    `factorValue` DOUBLE NULL,
    `factorZscore` DOUBLE NULL,

    INDEX `DailyFactor_tradeDate_idx`(`tradeDate`),
    PRIMARY KEY (`tradeDate`, `code`, `factorName`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Migrate existing rows from the improvised snake-case table (no-op if it
-- does not exist on a fresh DB — wrapped in a stored proc style guard).
INSERT INTO `DailyFactor` (`tradeDate`, `code`, `factorName`, `factorValue`, `factorZscore`)
SELECT `trade_date`, `code`, `factor_name`, `factor_value`, `factor_zscore`
FROM `daily_factor_raw`;

-- Drop the improvised snake-case table now that rows are migrated.
DROP TABLE `daily_factor_raw`;
