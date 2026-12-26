import { NextResponse } from "next/server";
import { compilePolicy, evaluate, PolicyError } from "../../../lib/policy";
import { recordDecision } from "../../../lib/decisions";

export async function POST(req: Request) {
  const b = await req.json().catch(() => null);
  if (!b?.transaction) {
    return NextResponse.json(
      { success: false, error: "Transaction is required." },
      { status: 400 },
    );
  }
  try {
    const policy = compilePolicy(String(b.policyText || ""));
    const firewall = evaluate(b.transaction, policy, b.monthlySpend);
    const receipt = await recordDecision({
      source: "PREVIEW",
      transaction: b.transaction,
      monthlySpend: b.monthlySpend,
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
}
