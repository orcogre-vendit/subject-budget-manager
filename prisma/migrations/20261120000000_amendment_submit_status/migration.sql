BEGIN;

ALTER TABLE "BudgetAmendment" ADD COLUMN "submitAt" TIMESTAMP(3);

COMMIT;

BEGIN;

ALTER TABLE "BudgetAmendment" ADD COLUMN "submitStatus" TEXT;

COMMIT;
