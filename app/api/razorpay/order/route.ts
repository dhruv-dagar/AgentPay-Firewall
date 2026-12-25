import { toPaise } from "@/lib/money";
import { NextResponse } from "next/server";
import { compilePolicy, evaluate, PolicyError } from "@/lib/policy";
export async function POST(req: Request) {
  try {
    const b = await req.json().catch(() => null);
    const tx = b?.transaction;
    if (!tx)
      return NextResponse.json(
        { success: false, error: "Transaction is required." },
        { status: 400 },
      );
    const policy = compilePolicy(String(b.policyText || ""));
    const firewall = evaluate(tx, policy, b.monthlySpend);
    if (firewall.decision === "BLOCK")
      return NextResponse.json(
        {
          success: false,
          executed: false,
          mode: "test",
          firewall,
          message: "Payment blocked by AgentPay Firewall. Razorpay was not called.",
        },
        { status: 403 },
      );
    if (firewall.decision === "REVIEW" && b.humanApproved !== true)
      return NextResponse.json(
        {
          success: false,
          executed: false,
          mode: "test",
          firewall,
          message: "Human approval required before Razorpay execution.",
        },
        { status: 403 },
      );
    if (!process.env.RAZORPAY_KEY_ID?.startsWith("rzp_test_") || !process.env.RAZORPAY_KEY_SECRET)
      return NextResponse.json(
        {
          success: false,
          executed: false,
          mode: "test",
          firewall,
          message: "Razorpay Test Mode credentials are not configured on the server.",
        },
        { status: 503 },
      );
    const amount = toPaise(tx.amount);
    if (amount === null || amount <= 0)
      return NextResponse.json(
        {
          success: false,
          executed: false,
          mode: "test",
          firewall,
          message: "Invalid transaction amount.",
        },
        { status: 400 },
      );
    const executionMode = firewall.decision === "REVIEW" ? "HUMAN_APPROVED" : "AUTONOMOUS";
    const auth = Buffer.from(
      `${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`,
    ).toString("base64");
    const r = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        amount,
        currency: "INR",
        receipt: `agentpay_${Date.now()}`,
        notes: {
          firewall: "AgentPay Firewall",
          merchant: String(tx.merchant),
          category: String(tx.category),
          risk_score: String(tx.riskScore),
          firewall_decision: firewall.decision,
          execution_mode: executionMode,
          human_approved: String(b.humanApproved === true),
        },
      }),
    });
    const data = await r.json();
    if (!r.ok)
      return NextResponse.json(
        {
          success: false,
          executed: false,
          mode: "test",
          firewall,
          message: data?.error?.description || "Razorpay Test Mode order creation failed.",
          razorpay: data,
        },
        { status: 502 },
      );
    return NextResponse.json({
      success: true,
      executed: true,
      mode: "test",
      firewall,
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
  } catch (e: unknown) {
    const invalid = e instanceof PolicyError;
    return NextResponse.json(
      {
        success: false,
        executed: false,
        mode: "test",
        error: invalid ? e.message : "Payment execution failed.",
      },
      { status: invalid ? 400 : 500 },
    );
  }
}
