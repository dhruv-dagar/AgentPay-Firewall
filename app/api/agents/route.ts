import { randomBytes } from "node:crypto";
import { keyDigest, protect, problem, validId } from "@/lib/access";
import { requireDb } from "@/lib/database";
import { PolicyError } from "@/lib/policy";
import { createPolicy } from "@/lib/policies";

const fields = {
  id: true,
  name: true,
  role: true,
  policy: { select: { id: true, name: true, currentVersion: true } },
  keyHint: true,
  createdAt: true,
  rotatedAt: true,
  revokedAt: true,
} as const;
function issue() {
  const key = "ap_test_" + randomBytes(32).toString("base64url");
  return { key, data: { keyDigest: keyDigest(key), keyHint: key.slice(-6) } };
}

export const GET = protect("manage", async (_req, { ownerId }) => {
  const agents = await requireDb().agent.findMany({
    where: { ownerId },
    select: fields,
    orderBy: { createdAt: "desc" },
  });
  return Response.json({ agents });
});

export const POST = protect("manage", async (req, { ownerId }) => {
  const body = await req.json().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const policyText = typeof body?.policyText === "string" ? body.policyText.trim() : "";
  const role = body?.role ?? "EVALUATOR";
  if (!name || name.length > 64 || !["EVALUATOR", "TEST_OPERATOR"].includes(role))
    return problem(400, "Choose a valid role and name (1–64 characters).");
  const existing = Object.hasOwn(body, "policyId");
  if (
    existing
      ? typeof body.policyId !== "string" ||
        !validId.test(body.policyId) ||
        Object.hasOwn(body, "policyText")
      : !policyText || policyText.length > 2000
  )
    return problem(400, "Select a policy or enter 1–2000 characters of policy text.");
  const { key, data } = issue();
  try {
    const agent = await requireDb().$transaction(async (db) => {
      const policy = existing
        ? await db.spendingPolicy.findFirst({
            where: { id: body.policyId, ownerId },
            select: { id: true },
          })
        : await createPolicy(db, ownerId, name + " policy", policyText);
      if (!policy) return null;
      return db.agent.create({
        data: { ownerId, name, role, policyId: policy.id, ...data },
        select: fields,
      });
    });
    return agent
      ? Response.json({ agent, key }, { status: 201 })
      : problem(404, "Policy not found.");
  } catch (e) {
    if (e instanceof PolicyError) return problem(400, e.message);
    throw e;
  }
});

export const PATCH = protect("manage", async (req, { ownerId }) => {
  const body = await req.json().catch(() => null);
  const id = body?.id;
  if (body?.action === "assign") {
    const policyId = body.policyId;
    if (
      typeof id !== "string" ||
      !validId.test(id) ||
      typeof policyId !== "string" ||
      !validId.test(policyId)
    )
      return problem(400, "Invalid agent or policy ID.");
    const db = requireDb();
    const policy = await db.spendingPolicy.findFirst({
      where: { id: policyId, ownerId },
      select: { id: true },
    });
    if (!policy) return problem(404, "Policy not found.");
    const { count } = await db.agent.updateMany({
      where: { ownerId, id, revokedAt: null },
      data: { policyId },
    });
    return count ? Response.json({ success: true }) : problem(404, "Active agent not found.");
  }
  if (typeof id !== "string" || !validId.test(id) || !["rotate", "revoke"].includes(body.action))
    return problem(400, "Select an agent and action.");
  const replacement = body.action === "rotate" ? issue() : null;
  const { count } = await requireDb().agent.updateMany({
    where: { id, ownerId, revokedAt: null },
    data: replacement
      ? { ...replacement.data, rotatedAt: new Date() }
      : { keyDigest: null, revokedAt: new Date() },
  });
  if (!count) return problem(404, "Active agent not found.");
  return Response.json({ success: true, key: replacement?.key });
});
