-- AlterTable
ALTER TABLE `Setting`
    ADD COLUMN `telegramEnabled` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `telegramChatIds` JSON NULL,
    ADD COLUMN `telegramLastTestAt` DATETIME(3) NULL,
    ADD COLUMN `telegramLastError` TEXT NULL;
