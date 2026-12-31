import { protect, problem, validId } from "@/lib/access";
import { requireDb } from "@/lib/database";
import { PolicyError } from "@/lib/policy";
import { createPolicy, policyFields, versionFields } from "@/lib/policies";
import { newPolicy, revision, compileVersion, readRules } from "@/lib/policySchema";

export const GET = protect("manage", async (req, { ownerId }) => {
  const id = new URL(req.url).searchParams.get("id");
  if (id === null) {
    const policies = await requireDb().spendingPolicy.findMany({
      where: { ownerId },
      select: policyFields,
      orderBy: { createdAt: "desc" },
    });
    return Response.json({ policies });
  }
  if (!validId.test(id)) return problem(400, "Invalid policy ID.");
  const policy = await requireDb().spendingPolicy.findFirst({
    where: { id, ownerId },
    select: { ...policyFields, versions: { select: versionFields, orderBy: { number: "desc" } } },
  });
  return policy ? Response.json({ policy }) : problem(404, "Policy not found.");
});

export const POST = protect("manage", async (req, { ownerId }) => {
  const input = newPolicy.safeParse(await req.json().catch(() => null));
  if (!input.success)
    return problem(400, "Provide a name (1–96 characters) and policy text (1–2000 characters).");
  try {
    const policy = await createPolicy(requireDb(), ownerId, input.data.name, input.data.policyText);
    return Response.json({ policy }, { status: 201 });
  } catch (e) {
    if (e instanceof PolicyError) return problem(400, e.message);
    throw e;
  }
});

export const PATCH = protect("manage", async (req, { ownerId }) => {
  const parsed = revision.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return problem(
      400,
      "Supply a policy ID, expected version and either new rules or a version to restore.",
    );
  const input = parsed.data;
  const { policyId: id, expectedVersion } = input;
  const db = requireDb();
  const policy = await db.spendingPolicy.findFirst({
    where: { id, ownerId },
    select: { currentVersion: true },
  });
  if (!policy) return problem(404, "Policy not found.");
  const conflict = () =>
    problem(409, "This policy has changed. Reload its latest version before publishing.");
  if (policy.currentVersion !== expectedVersion) return conflict();
  try {
    let snapshot;
    if ("restoreVersion" in input) {
      if (input.restoreVersion >= expectedVersion)
        return problem(400, "Select an earlier version.");
      const old = await db.policyVersion.findFirst({
        where: { policyId: id, ownerId, number: input.restoreVersion },
      });
      if (!old) return problem(404, "Version not found.");
      snapshot = {
        policyText: old.policyText,
        rules: readRules(old),
        restoredFrom: old.number,
        schemaVersion: old.schemaVersion,
      };
    } else snapshot = { policyText: input.policyText, rules: compileVersion(input.policyText) };
    const version = await db.$transaction(async (tx) => {
      // Compare-and-swap. A second editor cannot overwrite the first editor's work.
      const result = await tx.spendingPolicy.updateMany({
        where: { id, ownerId, currentVersion: expectedVersion },
        data: { currentVersion: { increment: 1 } },
      });
      if (!result.count) return null;
      return tx.policyVersion.create({
        data: { ownerId, policyId: id, number: expectedVersion + 1, ...snapshot },
        select: versionFields,
      });
    });
    return version ? Response.json({ version }, { status: 201 }) : conflict();
  } catch (e) {
    if (e instanceof PolicyError) return problem(400, e.message);
    throw e;
  }
});
