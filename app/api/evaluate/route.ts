import { protect, decisionInputs } from "@/lib/access";
import { NextResponse } from "next/server";
import { compilePolicy, evaluate, PolicyError } from "../../../lib/policy";
import { recordDecision } from "../../../lib/decisions";

export const POST = protect("evaluate", async (req, actor) => {
  const b = await req.json().catch(() => null);
  if (!b?.transaction) {
    return NextResponse.json(
      { success: false, error: "Transaction is required." },
      { status: 400 },
    );
  }
  const inputs = decisionInputs(actor, b);
  if (inputs instanceof Response) return inputs;
  try {
    const policy = compilePolicy(inputs.policyText);
    const firewall = evaluate(b.transaction, policy, inputs.monthlySpend);
    const receipt = await recordDecision({
      actor,
      source: "PREVIEW",
      transaction: b.transaction,
      monthlySpend: inputs.monthlySpend,
      policy,
      firewall,
    });
    return NextResponse.json({ ...firewall, policy, timestamp: receipt.createdAt, receipt });
  } catch (error) {
    const invalid = error instanceof PolicyError;
    return NextResponse.json(
      {
        success: false,
        error: invalid
          ? error.message
          : "Could not save the decision. Check database connectivity and migrations.",
      },
      { status: invalid ? 400 : 503 },
    );
  }
});
