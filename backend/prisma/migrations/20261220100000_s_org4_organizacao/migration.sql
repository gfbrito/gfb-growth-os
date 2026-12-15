SET lock_timeout = '3s';

ALTER TABLE "tasks" ADD COLUMN "organization_id" TEXT;
ALTER TABLE "task_routines" ADD COLUMN "organization_id" TEXT;
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "task_routines" ADD CONSTRAINT "task_routines_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

-- Volta: ALTER TABLE "task_routines" DROP COLUMN "organization_id"; ALTER TABLE "tasks" DROP COLUMN "organization_id";
