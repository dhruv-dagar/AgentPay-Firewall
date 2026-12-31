import { protect, problem, validId } from "@/lib/access";
import { requireDb } from "@/lib/database";

export const GET = protect("manage", async (req, { ownerId }) => {
  const cursor = new URL(req.url).searchParams.get("cursor");
  const db = requireDb();
  if (
    cursor !== null &&
    (!validId.test(cursor) ||
      !(await db.decisionRecord.findFirst({
        where: { id: cursor, ownerId },
        select: { id: true },
      })))
  )
    return problem(400, "Invalid history cursor.");
  const rows = await db.decisionRecord.findMany({
    where: { ownerId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 21,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    select: {
      id: true,
      createdAt: true,
      source: true,
      merchant: true,
      category: true,
      amountPaise: true,
      verdict: true,
      policyVersion: { select: { number: true, policy: { select: { name: true } } } },
      agent: { select: { name: true, id: true } },
      attempt: { select: { status: true } },
    },
  });
  const records = rows
    .slice(0, 20)
    .map((row) => ({ ...row, amountPaise: row.amountPaise?.toString() ?? null }));
  return Response.json({ records, nextCursor: rows.length > 20 ? records[19].id : null });
});
