import { type Actor, validId, problem } from "./access";
import type { AttemptStatus, DecisionSource } from "../generated/prisma/client";
import { type Decision, evaluate } from "./policy";
import { requireDb } from "./database";
import { readRules } from "./policySchema";
import { toPaise } from "./money";

type Receipt = {
  id: string;
  source: DecisionSource;
  verdict: Decision;
  createdAt: Date;
  policyVersion: { id: string; policyId: string; number: number } | null;
  storage: "postgres";
  status: AttemptStatus | null;
};
const reference = { id: true, policyId: true, number: true } as const;
export async function decide(
  actor: Actor,
  body: Record<string, unknown>,
  source: DecisionSource,
  configured = false,
) {
  const { ownerId, agentId } = actor;
  const owner = actor.role === "OWNER";
  const reserved = [
    "policyText",
    "rules",
    "policy",
    "policyVersionId",
    "version",
    "policyVersion",
    "compiledPolicy",
  ];
  if (!owner) reserved.push("expectedVersion", "policyId", "monthlySpend", "humanApproved");
  if (reserved.some((field) => Object.hasOwn(body, field)))
    return problem(
      owner ? 400 : 403,
      "Use the assigned server policy. Agents cannot select a version, supply prior spend or approve.",
    );
  const requested = body.policyId;
  if (
    owner &&
    (typeof requested !== "string" ||
      !validId.test(requested) ||
      !Number.isSafeInteger(body.expectedVersion) ||
      Number(body.expectedVersion) < 1)
  )
    return problem(400, "Select a saved policy and expected version.");
  const approved = source === "ORDER" && owner && body.humanApproved === true;
  const monthlySpend = owner && body.monthlySpend !== undefined ? body.monthlySpend : 0;
  const tx = body.transaction as Record<string, unknown>;
  return requireDb().$transaction(async (db) => {
    // Serialize against reassignment, revocation and publication until the decision commits.
    // Shared locks allow concurrent readers. No provider HTTP happens inside this transaction.
    let policyId = requested as string;
    if (actor.role !== "OWNER") {
      const [agent] = await db.$queryRaw<{ policyId: string }[]>`
     SELECT "policyId" FROM "Agent" WHERE id=${agentId}::uuid AND "ownerId"=${ownerId}
       AND "keyDigest"=${actor.digest} AND "revokedAt" IS NULL FOR SHARE`;
      if (!agent) return problem(401, "Invalid agent key.");
      if (!agent.policyId) return problem(503, "Run the policy migration.");
      policyId = agent.policyId;
    }
    const [active] = await db.$queryRaw<{ currentVersion: number }[]>`
    SELECT "currentVersion" FROM "SpendingPolicy" WHERE id=${policyId}::uuid AND "ownerId"=${ownerId} FOR SHARE`;
    if (!active) return problem(404, "Policy not found.");
    if (owner && active.currentVersion !== body.expectedVersion)
      return problem(409, "Policy changed. Reload the current version and evaluate again.");
    const version = await db.policyVersion.findFirstOrThrow({
      where: { policyId, ownerId, number: active.currentVersion },
    });
    const policy = readRules(version);
    const firewall = evaluate(tx, policy, monthlySpend);
    const verdict = firewall.decision;
    const allowed = verdict === "ALLOW" || (verdict === "REVIEW" && approved);
    const pending = source === "ORDER" && allowed && configured;
    const amount = toPaise(tx.amount);
    const spent = toPaise(monthlySpend);
    const risk = tx.riskScore;
    // Prisma writes the decision and optional pending attempt in one transaction.
    // Only project known fields. Never persist a whole request or a provider response.
    const row = await db.decisionRecord.create({
      data: {
        ownerId,
        agentId,
        policyVersionId: version.id,
        source,
        verdict,
        policy,
        checks: firewall.checks,
        merchant: typeof tx.merchant === "string" ? tx.merchant.trim() : null,
        category: typeof tx.category === "string" ? tx.category.trim().toLowerCase() : null,
        amountPaise: amount ? BigInt(amount) : null,
        priorSpendPaise: spent === null ? null : BigInt(spent),
        riskScore: typeof risk === "number" && risk >= 0 && risk <= 100 ? risk : null,
        requestedReview: tx.requiresApproval === true,
        approvalSignal: approved,
        attempt: pending ? { create: {} } : undefined,
      },
      select: { id: true, createdAt: true, policyVersion: { select: reference } },
    });
    const receipt: Receipt = {
      ...row,
      source,
      verdict,
      status: pending ? "PENDING" : null,
      storage: "postgres",
    };
    return { receipt, policy, firewall, approved };
  });
}

type Outcome = { status: "CREATED"; providerOrderId: string } | { status: "UNKNOWN" | "REJECTED" };

export async function finishAttempt(receipt: Receipt, outcome: Outcome) {
  const db = requireDb();
  await db.orderAttempt.update({
    where: { decisionId: receipt.id, status: "PENDING" },
    data: outcome,
  });
  return { ...receipt, status: outcome.status };
}

export async function findReceipt(id: string, actor: Actor): Promise<Receipt | null> {
  const row = await requireDb().decisionRecord.findFirst({
    where: { id, ownerId: actor.ownerId, ...(actor.agentId ? { agentId: actor.agentId } : {}) },
    select: {
      id: true,
      source: true,
      verdict: true,
      createdAt: true,
      policyVersion: { select: reference },
      attempt: { select: { status: true } },
    },
  });
  if (!row) return null;
  const { attempt, ...receipt } = row;
  return { ...receipt, storage: "postgres", status: attempt?.status ?? null };
}
