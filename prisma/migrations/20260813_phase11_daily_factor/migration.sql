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
-- does not exist on a fresh DB — create an empty placeholder first so this
-- migration also works when applied to a brand-new database).
CREATE TABLE IF NOT EXISTS `daily_factor_raw` (
    `trade_date` VARCHAR(191) NOT NULL,
    `code` VARCHAR(191) NOT NULL,
    `factor_name` VARCHAR(191) NOT NULL,
    `factor_value` DOUBLE NULL,
    `factor_zscore` DOUBLE NULL,

    PRIMARY KEY (`trade_date`, `code`, `factor_name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `DailyFactor` (`tradeDate`, `code`, `factorName`, `factorValue`, `factorZscore`)
SELECT `trade_date`, `code`, `factor_name`, `factor_value`, `factor_zscore`
FROM `daily_factor_raw`;

-- Drop the improvised snake-case table now that rows are migrated.
DROP TABLE `daily_factor_raw`;
