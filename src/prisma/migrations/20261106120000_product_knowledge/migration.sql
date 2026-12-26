-- Product knowledge catalog + settings flags.
ALTER TABLE `Setting`
  ADD COLUMN `knowledgeAutofill` BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN `knowledgeLearn` BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE `ProductKnowledge` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `gtin` VARCHAR(14) NOT NULL,
  `name` VARCHAR(200) NOT NULL,
  `brand` VARCHAR(100) NULL,
  `source` VARCHAR(50) NOT NULL DEFAULT 'manual',
  `confidence` INT NOT NULL DEFAULT 0,
  `verified` BOOLEAN NOT NULL DEFAULT false,
  `needsReview` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

  UNIQUE INDEX `ProductKnowledge_gtin_key`(`gtin`),
  INDEX `ProductKnowledge_name_idx`(`name`),
  INDEX `ProductKnowledge_brand_idx`(`brand`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
