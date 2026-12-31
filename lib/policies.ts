import type { Prisma } from "../generated/prisma/client";
import { compileVersion, readRules } from "./policySchema";
import { compilePolicy } from "./policy";

// Read the latest revision and caller-visible metadata, never key material.
export const versionFields = {
  id: true,
  number: true,
  schemaVersion: true,
  policyText: true,
  rules: true,
  createdAt: true,
  restoredFrom: true,
} as const;
export const policyFields = {
  id: true,
  name: true,
  currentVersion: true,
  createdAt: true,
  versions: { select: versionFields, orderBy: { number: "desc" }, take: 1 },
  agents: { where: { revokedAt: null }, select: { id: true, name: true } },
} as const;

export function createPolicy(
  db: Prisma.TransactionClient,
  ownerId: string,
  name: string,
  policyText: string,
  legacy = false,
) {
  // Existing Stage 2 agents could have relied on defaults. Preserve their semantics.
  const rules = legacy
    ? readRules({ schemaVersion: 1, rules: compilePolicy(policyText) })
    : compileVersion(policyText);
  return db.spendingPolicy.create({
    data: { ownerId, name, versions: { create: { number: 1, policyText, rules } } },
    select: policyFields,
  });
}
