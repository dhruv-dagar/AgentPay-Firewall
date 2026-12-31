import { protect } from "@/lib/access";
import { NextResponse } from "next/server";
import { finishAttempt, decide } from "@/lib/decisions";
import { toPaise } from "@/lib/money";

const stopped = { success: false, executed: false, mode: "test" };

export const POST = protect("order", async (req, actor) => {
  const body = await req.json().catch(() => null);
  const tx = body?.transaction;
  if (!tx)
    return NextResponse.json({ ...stopped, error: "Transaction is required." }, { status: 400 });

  const key = process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_KEY_SECRET;
  const configured = Boolean(key?.startsWith("rzp_test_") && secret);
  const amount = toPaise(tx.amount);
  const result = await decide(actor, body, "ORDER", configured && amount !== null && amount > 0);
  if (result instanceof Response) return result;
  const { firewall, approved } = result;
  let { receipt } = result;
  const denied = { ...stopped, firewall, receipt };
  if (firewall.decision === "BLOCK")
    return NextResponse.json(
      { ...denied, message: "Payment blocked by AgentPay Firewall. Razorpay was not called." },
      { status: 403 },
    );
  if (firewall.decision === "REVIEW" && !approved)
    return NextResponse.json(
      { ...denied, message: "Human approval required before Razorpay execution." },
      { status: 403 },
    );
  if (receipt.status !== "PENDING")
    return NextResponse.json(
      { ...denied, message: "Razorpay Test Mode credentials are not configured on the server." },
      { status: 503 },
    );

  // Never hold a SQL transaction open across an external HTTP request.
  const executionMode = firewall.decision === "REVIEW" ? "HUMAN_APPROVED" : "AUTONOMOUS";
  const auth = Buffer.from(key + ":" + secret).toString("base64");
  let provider;
  try {
    provider = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: { Authorization: "Basic " + auth, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        amount,
        currency: "INR",
        receipt: receipt.id,
        notes: {
          firewall: "AgentPay Firewall",
          merchant: tx.merchant,
          category: tx.category,
          risk_score: String(tx.riskScore),
          firewall_decision: firewall.decision,
          execution_mode: executionMode,
          human_approved: String(approved),
        },
      }),
    });
  } catch {
    // A lost response can still mean an order was created.
  }
  const data = await provider?.json().catch(() => null);
  const created =
    provider?.ok &&
    typeof data?.id === "string" &&
    data.id.length > 0 &&
    data.amount === amount &&
    data.currency === "INR";
  const rejected =
    provider && provider.status >= 400 && provider.status < 500 && provider.status !== 408;
  const outcome = created
    ? { status: "CREATED" as const, providerOrderId: data.id as string }
    : rejected
      ? { status: "REJECTED" as const }
      : { status: "UNKNOWN" as const };

  let saved = true;
  try {
    receipt = await finishAttempt(receipt, outcome);
  } catch {
    // Preserve the provider result and correlation ID. The database may still show PENDING.
    saved = false;
  }
  if (!created)
    return NextResponse.json(
      {
        success: false,
        executed: rejected ? false : null,
        mode: "test",
        firewall,
        receipt,
        outcomeSaved: saved,
        message: rejected
          ? "Razorpay rejected this test order."
          : "Order outcome unknown. Check receipt " + receipt.id + " before retrying.",
      },
      { status: 502 },
    );
  return NextResponse.json({
    success: true,
    executed: true,
    mode: "test",
    firewall,
    receipt,
    outcomeSaved: saved,
    razorpay: {
      orderId: data.id,
      amount: data.amount,
      currency: data.currency,
      status: data.status,
    },
    audit: {
      event:
        executionMode === "HUMAN_APPROVED"
          ? "HUMAN_APPROVED_RAZORPAY_TEST_ORDER_CREATED"
          : "RAZORPAY_TEST_ORDER_CREATED",
      razorpayOrderId: data.id,
      realMoneyMoved: false,
    },
  });
});
