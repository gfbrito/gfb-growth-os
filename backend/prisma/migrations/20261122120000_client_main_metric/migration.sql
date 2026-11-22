-- Métrica principal do cliente na carteira: objetivo principal, produtos e meta de seguidores (aditiva).

-- AlterTable
ALTER TABLE "clients" ADD COLUMN "main_result_type" TEXT;
ALTER TABLE "clients" ADD COLUMN "goal_products" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "clients" ADD COLUMN "monthly_followers_goal" INTEGER;
