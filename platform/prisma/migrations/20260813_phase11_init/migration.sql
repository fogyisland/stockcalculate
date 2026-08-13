
-- CreateTable
CREATE TABLE `Prediction` (
    `tradeDate` VARCHAR(191) NOT NULL,
    `code` VARCHAR(191) NOT NULL,
    `predClass` VARCHAR(191) NOT NULL,
    `probaStrong` DOUBLE NOT NULL,
    `probaMid` DOUBLE NOT NULL,
    `probaWeak` DOUBLE NOT NULL,
    `modelVersion` VARCHAR(191) NOT NULL,
    `topFeatures` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`tradeDate`, `code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ModelArtifact` (
    `version` VARCHAR(191) NOT NULL,
    `trainStart` VARCHAR(191) NOT NULL,
    `trainEnd` VARCHAR(191) NOT NULL,
    `trainDate` VARCHAR(191) NOT NULL,
    `accuracy` DOUBLE NULL,
    `macroF1` DOUBLE NULL,
    `featureImportance` VARCHAR(191) NULL,
    `artifactPath` VARCHAR(191) NOT NULL,
    `isActive` INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY (`version`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `BacktestRun` (
    `runId` VARCHAR(191) NOT NULL,
    `startDate` VARCHAR(191) NOT NULL,
    `endDate` VARCHAR(191) NOT NULL,
    `modelVersion` VARCHAR(191) NOT NULL,
    `totalReturn` DOUBLE NULL,
    `sharpe` DOUBLE NULL,
    `maxDrawdown` DOUBLE NULL,
    `hitRate` DOUBLE NULL,
    `detailPath` VARCHAR(191) NULL,

    PRIMARY KEY (`runId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `FactorCatalog` (
    `factorName` VARCHAR(191) NOT NULL,
    `dimension` VARCHAR(191) NOT NULL,
    `formula` VARCHAR(191) NULL,
    `source` VARCHAR(191) NULL,
    `enabled` INTEGER NOT NULL DEFAULT 1,
    `createdAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`factorName`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `StockUniverse` (
    `weekStart` VARCHAR(191) NOT NULL,
    `code` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `avgAmt20d` DOUBLE NULL,
    `rankInUniverse` INTEGER NULL,

    PRIMARY KEY (`weekStart`, `code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `GubaPost` (
    `postId` VARCHAR(191) NOT NULL,
    `code` VARCHAR(191) NOT NULL,
    `postTime` VARCHAR(191) NOT NULL,
    `title` VARCHAR(191) NULL,
    `replyCount` INTEGER NOT NULL DEFAULT 0,
    `readCount` INTEGER NOT NULL DEFAULT 0,
    `userId` VARCHAR(191) NULL,
    `sentimentScore` DOUBLE NULL,
    `scrapedAt` DATETIME(3) NOT NULL,

    INDEX `GubaPost_code_postTime_idx`(`code`, `postTime`),
    PRIMARY KEY (`postId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `RegulatoryEvent` (
    `eventId` VARCHAR(191) NOT NULL,
    `code` VARCHAR(191) NULL,
    `eventType` VARCHAR(191) NOT NULL,
    `eventDate` VARCHAR(191) NOT NULL,
    `description` VARCHAR(191) NULL,
    `source` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`eventId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Announcement` (
    `annId` VARCHAR(191) NOT NULL,
    `code` VARCHAR(191) NOT NULL,
    `annTime` VARCHAR(191) NOT NULL,
    `annType` VARCHAR(191) NOT NULL,
    `title` VARCHAR(191) NULL,
    `summary` VARCHAR(191) NULL,
    `sentimentImpact` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`annId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `MarketSentimentDaily` (
    `tradeDate` VARCHAR(191) NOT NULL,
    `limitUpCount` INTEGER NULL,
    `limitDownCount` INTEGER NULL,
    `consecutiveMax` INTEGER NULL,
    `blastRate` DOUBLE NULL,
    `yesterdayLuAvgRet` DOUBLE NULL,
    `monitorListCount` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`tradeDate`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;


