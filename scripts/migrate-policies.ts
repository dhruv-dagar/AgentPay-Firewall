import "dotenv/config";
import { requireDb } from "../lib/database";
import { createPolicy } from "../lib/policies";

const db = requireDb();
async function migrate() {
  let count = 0;
  // Each old agent gets a private version 1. Conversion and attachment commit together.
  while (
    await db.$transaction(async (tx) => {
      const [agent] = await tx.$queryRaw<
        { id: string; ownerId: string; name: string; policyText: string }[]
      >`
    SELECT id,"ownerId",name,"policyText" FROM "Agent" WHERE "policyId" IS NULL
    ORDER BY id LIMIT 1 FOR UPDATE`;
      if (!agent) return false;
      const policy = await createPolicy(
        tx,
        agent.ownerId,
        agent.name + " · " + agent.id.slice(0, 8),
        agent.policyText,
        true,
      );
      await tx.agent.update({
        where: { id: agent.id },
        data: { policyId: policy.id, legacyPolicyText: null },
      });
      return true;
    })
  )
    count++;
  await db.$executeRaw`ALTER TABLE "Agent" VALIDATE CONSTRAINT "Agent_policy_required"`;
  console.log("Stage 2 agent policies converted:", count);
}
migrate()
  .catch(() => {
    console.error(
      "Policy conversion failed. Check the migrated database and legacy agent rules, then rerun npm run db:migrate.",
    );
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
