BEGIN;
-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "DecisionSource" AS ENUM ('PREVIEW', 'ORDER');

-- CreateEnum
CREATE TYPE "Verdict" AS ENUM ('ALLOW', 'REVIEW', 'BLOCK');

-- CreateEnum
CREATE TYPE "AttemptStatus" AS ENUM ('PENDING', 'CREATED', 'REJECTED', 'UNKNOWN');

-- CreateTable
CREATE TABLE "DecisionRecord" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" "DecisionSource" NOT NULL,
    "verdict" "Verdict" NOT NULL,
    "merchant" TEXT,
    "category" TEXT,
    "amountPaise" BIGINT,
    "priorSpendPaise" BIGINT,
    "riskScore" DOUBLE PRECISION,
    "requestedReview" BOOLEAN NOT NULL,
    "approvalSignal" BOOLEAN NOT NULL,
    "policy" JSONB NOT NULL,
    "checks" JSONB NOT NULL,

    CONSTRAINT "DecisionRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderAttempt" (
    "decisionId" UUID NOT NULL,
    "status" "AttemptStatus" NOT NULL DEFAULT 'PENDING',
    "providerOrderId" TEXT,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "OrderAttempt_pkey" PRIMARY KEY ("decisionId")
);

-- CreateIndex
CREATE INDEX "DecisionRecord_source_createdAt_idx" ON "DecisionRecord"("source", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "OrderAttempt_providerOrderId_key" ON "OrderAttempt"("providerOrderId");

-- CreateIndex
CREATE INDEX "OrderAttempt_status_updatedAt_idx" ON "OrderAttempt"("status", "updatedAt");

-- AddForeignKey
ALTER TABLE "OrderAttempt" ADD CONSTRAINT "OrderAttempt_decisionId_fkey" FOREIGN KEY ("decisionId") REFERENCES "DecisionRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Prisma doesn't express these checks. Only blocked records can have invalid input.
ALTER TABLE "DecisionRecord"
    ADD CONSTRAINT "DecisionRecord_amount" CHECK ("amountPaise" > 0),
    ADD CONSTRAINT "DecisionRecord_spend" CHECK ("priorSpendPaise" >= 0),
    ADD CONSTRAINT "DecisionRecord_risk" CHECK ("riskScore" BETWEEN 0 AND 100),
    ADD CONSTRAINT "DecisionRecord_valid_input" CHECK (
      "verdict" = 'BLOCK' OR (
        "amountPaise" IS NOT NULL AND "priorSpendPaise" IS NOT NULL AND
        "riskScore" IS NOT NULL AND "merchant" IS NOT NULL AND "category" IS NOT NULL
      )
    ),
    ADD CONSTRAINT "DecisionRecord_signal" CHECK ("source" = 'ORDER' OR NOT "approvalSignal");

ALTER TABLE "OrderAttempt"
    ADD CONSTRAINT "OrderAttempt_result" CHECK (
      ("status" = 'CREATED') = ("providerOrderId" IS NOT NULL)
    );

COMMIT;
