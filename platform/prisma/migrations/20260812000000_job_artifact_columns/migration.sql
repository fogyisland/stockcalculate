-- AlterTable
ALTER TABLE CollectionJob
  ADD COLUMN `params` JSON NULL,
  ADD COLUMN `artifactPath` VARCHAR(512) NULL,
  ADD COLUMN `artifactSize` INT NULL,
  ADD COLUMN `artifactMime` VARCHAR(128) NULL;

-- CreateIndex
CREATE INDEX `CollectionJob_taskName_status_createdAt_idx`
  ON `CollectionJob` (`taskName`, `status`, `createdAt` DESC);
