BEGIN;
-- AlterTable
ALTER TABLE "DecisionRecord" ADD COLUMN     "policyVersionId" UUID;

-- AlterTable
ALTER TABLE "Agent" ADD COLUMN     "policyId" UUID,
ALTER COLUMN "policyText" DROP NOT NULL;

-- CreateTable
CREATE TABLE "SpendingPolicy" (
    "id" UUID NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" VARCHAR(96) NOT NULL,
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SpendingPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PolicyVersion" (
    "id" UUID NOT NULL,
    "ownerId" TEXT NOT NULL,
    "policyId" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "policyText" VARCHAR(2000) NOT NULL,
    "rules" JSONB NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "restoredFrom" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PolicyVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SpendingPolicy_ownerId_createdAt_idx" ON "SpendingPolicy"("ownerId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "SpendingPolicy_id_ownerId_key" ON "SpendingPolicy"("id", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "PolicyVersion_policyId_number_key" ON "PolicyVersion"("policyId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "PolicyVersion_id_ownerId_key" ON "PolicyVersion"("id", "ownerId");

-- CreateIndex
CREATE INDEX "DecisionRecord_policyVersionId_ownerId_idx" ON "DecisionRecord"("policyVersionId", "ownerId");

-- CreateIndex
CREATE INDEX "Agent_policyId_ownerId_idx" ON "Agent"("policyId", "ownerId");

-- AddForeignKey
ALTER TABLE "DecisionRecord" ADD CONSTRAINT "DecisionRecord_policyVersionId_ownerId_fkey" FOREIGN KEY ("policyVersionId", "ownerId") REFERENCES "PolicyVersion"("id", "ownerId") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "Agent" ADD CONSTRAINT "Agent_policyId_ownerId_fkey" FOREIGN KEY ("policyId", "ownerId") REFERENCES "SpendingPolicy"("id", "ownerId") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "SpendingPolicy" ADD CONSTRAINT "SpendingPolicy_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PolicyVersion" ADD CONSTRAINT "PolicyVersion_policyId_ownerId_fkey" FOREIGN KEY ("policyId", "ownerId") REFERENCES "SpendingPolicy"("id", "ownerId") ON DELETE CASCADE ON UPDATE NO ACTION;

-- Existing agents are converted by scripts/migrate-policies.ts. Old decisions
-- retain their original JSON without a fabricated reference to a new version.
ALTER TABLE "Agent" ADD CONSTRAINT "Agent_policy_required"
  CHECK ("policyId" IS NOT NULL AND "policyText" IS NULL) NOT VALID;
ALTER TABLE "DecisionRecord" ADD CONSTRAINT "DecisionRecord_version_required"
  CHECK ("policyVersionId" IS NOT NULL) NOT VALID;
ALTER TABLE "PolicyVersion" ADD CONSTRAINT "PolicyVersion_numbers"
  CHECK ("number" > 0 AND "schemaVersion" > 0 AND
         ("restoredFrom" IS NULL OR "restoredFrom" BETWEEN 1 AND "number" - 1));

-- Never edit a published version. Allow cascaded cleanup of an entire
-- unreferenced policy, but no individual history deletion.
CREATE FUNCTION protect_policy_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (
    SELECT FROM "SpendingPolicy" WHERE id = OLD."policyId"
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Published policy versions are immutable';
END;
$$;
CREATE TRIGGER "PolicyVersion_immutable" BEFORE UPDATE OR DELETE ON "PolicyVersion"
FOR EACH ROW EXECUTE FUNCTION protect_policy_version();
COMMIT;
