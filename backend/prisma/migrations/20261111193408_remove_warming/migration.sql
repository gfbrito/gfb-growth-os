/*
  Warnings:

  - You are about to drop the `warming_logs` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "warming_logs" DROP CONSTRAINT "warming_logs_instance_id_fkey";

-- DropTable
DROP TABLE "warming_logs";
