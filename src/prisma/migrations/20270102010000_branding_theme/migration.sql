-- AlterTable
ALTER TABLE `Setting`
    ADD COLUMN `displayName` VARCHAR(100) NULL,
    ADD COLUMN `themeAccent` VARCHAR(30) NULL,
    ADD COLUMN `logoPath` VARCHAR(255) NULL,
    ADD COLUMN `logoUpdatedAt` DATETIME(3) NULL;
