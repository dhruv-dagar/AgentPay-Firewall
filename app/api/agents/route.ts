import { randomBytes } from "node:crypto";
import { keyDigest, protect, problem, validId } from "@/lib/access";
import { requireDb } from "@/lib/database";
import { compilePolicy, PolicyError } from "@/lib/policy";

const fields = {
  id: true,
  name: true,
  role: true,
  policyText: true,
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
  if (
    !name ||
    name.length > 64 ||
    !policyText ||
    policyText.length > 2000 ||
    !["EVALUATOR", "TEST_OPERATOR"].includes(role)
  )
    return problem(
      400,
      "Choose a valid role, name (1–64 characters) and policy (1–2000 characters).",
    );
  try {
    compilePolicy(policyText);
  } catch (e) {
    if (e instanceof PolicyError) return problem(400, e.message);
    throw e;
  }
  const { key, data } = issue();
  const agent = await requireDb().agent.create({
    data: { ownerId, name, role, policyText, ...data },
    select: fields,
  });
  return Response.json({ agent, key }, { status: 201 });
});

export const PATCH = protect("manage", async (req, { ownerId }) => {
  const body = await req.json().catch(() => null);
  const id = body?.id;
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
