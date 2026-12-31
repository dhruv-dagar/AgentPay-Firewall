import { protect, problem } from "@/lib/access";
import { decide } from "@/lib/decisions";

export const POST = protect("evaluate", async (req, actor) => {
  const body = await req.json().catch(() => null);
  if (!body?.transaction) return problem(400, "Transaction is required.");
  const result = await decide(actor, body, "PREVIEW");
  if (result instanceof Response) return result;
  const { firewall, policy, receipt } = result;
  return Response.json({ ...firewall, policy, timestamp: receipt.createdAt, receipt });
});
