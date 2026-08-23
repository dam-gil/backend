/*
  Warnings:

  - You are about to drop the column `isActive` on the `regions` table. All the data in the column will be lost.

*/
-- DropIndex
DROP INDEX "regions_level_isActive_idx";

-- AlterTable
ALTER TABLE "regions" DROP COLUMN "isActive";
