import { randomUUID } from "node:crypto";
import type { AttemptStatus, DecisionSource } from "../generated/prisma/client";
import type { Decision, Policy, evaluate } from "./policy";
import { database } from "./database";
import { toPaise } from "./money";

type Receipt = {
  id: string;
  source: DecisionSource;
  verdict: Decision;
  createdAt: Date;
  storage: "memory" | "postgres";
  status: AttemptStatus | null;
};
type Input = {
  transaction: Record<string, unknown>;
  monthlySpend?: unknown;
  policy: Policy;
  firewall: ReturnType<typeof evaluate>;
} & ({ source: "PREVIEW" } | { source: "ORDER"; approved: boolean; sendToProvider: boolean });

const shared = globalThis as typeof globalThis & { agentPayReceipts?: Map<string, Receipt> };
const demo = (shared.agentPayReceipts ??= new Map<string, Receipt>());

export async function recordDecision(input: Input): Promise<Receipt> {
  const { source, transaction: tx, policy, firewall, monthlySpend = 0 } = input;
  const verdict = firewall.decision;
  const approved = input.source === "ORDER" && input.approved;
  const pending = input.source === "ORDER" && input.sendToProvider;
  if (pending && (verdict === "BLOCK" || (verdict === "REVIEW" && !approved))) {
    throw new Error("Attempt violates firewall decision.");
  }
  const db = database();
  const status = pending ? "PENDING" : null;
  if (!db) {
    const receipt: Receipt = {
      id: randomUUID(),
      createdAt: new Date(),
      source,
      verdict,
      status,
      storage: "memory",
    };
    demo.set(receipt.id, receipt);
    if (demo.size > 100) demo.delete(demo.keys().next().value!);
    return receipt;
  }

  const amount = toPaise(tx.amount);
  const spent = toPaise(monthlySpend);
  const risk = tx.riskScore;
  // Prisma writes the decision and optional pending attempt in one transaction.
  // Only project known fields. Never persist a whole request or a provider response.
  const row = await db.decisionRecord.create({
    data: {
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
    select: { id: true, createdAt: true },
  });
  return { ...row, source, verdict, status, storage: "postgres" };
}

type Outcome = { status: "CREATED"; providerOrderId: string } | { status: "UNKNOWN" | "REJECTED" };

export async function finishAttempt(receipt: Receipt, outcome: Outcome) {
  const db = database();
  if (db) {
    await db.orderAttempt.update({
      where: { decisionId: receipt.id, status: "PENDING" },
      data: outcome,
    });
  } else {
    const saved = demo.get(receipt.id);
    if (saved) saved.status = outcome.status;
  }
  return { ...receipt, status: outcome.status };
}

// Until accounts exist, expose only a minimal receipt by its random ID.
export async function findReceipt(id: string): Promise<Receipt | null> {
  const db = database();
  if (!db) return demo.get(id) ?? null;
  const row = await db.decisionRecord.findUnique({
    where: { id },
    select: {
      id: true,
      source: true,
      verdict: true,
      createdAt: true,
      attempt: { select: { status: true } },
    },
  });
  if (!row) return null;
  const { attempt, ...receipt } = row;
  return { ...receipt, storage: "postgres", status: attempt?.status ?? null };
}
