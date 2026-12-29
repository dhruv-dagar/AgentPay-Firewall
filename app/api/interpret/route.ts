import { protect } from "@/lib/access";
import { toPaise } from "../../../lib/money";
import { NextResponse } from "next/server";
import { compilePolicy, Policy } from "../../../lib/policy";
function explain(p: Policy) {
  const out = [
    `Autonomous transaction cap set to ₹${p.globalLimit.toLocaleString("en-IN")}.`,
    `Monthly autonomous budget set to ₹${p.monthlyBudget.toLocaleString("en-IN")}.`,
    `Transactions above ₹${p.approvalAbove.toLocaleString("en-IN")} require additional control.`,
  ];
  for (const [category, limit] of Object.entries(p.categoryLimits)) {
    if (p.blockedCategories.includes(category)) continue;
    if (limit === 0) out.push(category + " requires human approval.");
  }
  if (p.blockedCategories.length)
    out.push("Blocked categories include " + p.blockedCategories.join(", ") + ".");
  return out;
}
function safeAi(candidate: any, fallback: Policy) {
  if (!candidate || typeof candidate !== "object") return fallback;
  const p: Policy = {
    ...fallback,
    globalLimit: Number(candidate.globalLimit),
    monthlyBudget: Number(candidate.monthlyBudget),
    approvalAbove: Number(candidate.approvalAbove),
    categoryLimits: { ...fallback.categoryLimits, ...candidate.categoryLimits },
    trustedMerchants: Array.isArray(candidate.trustedMerchants)
      ? candidate.trustedMerchants.filter((x: any) => typeof x === "string")
      : fallback.trustedMerchants,
    blockedCategories: Array.isArray(candidate.blockedCategories)
      ? candidate.blockedCategories.filter((x: any) => typeof x === "string")
      : fallback.blockedCategories,
  };
  if (
    [p.globalLimit, p.monthlyBudget, p.approvalAbove, ...Object.values(p.categoryLimits)].some(
      (value) => toPaise(value) === null,
    )
  )
    return fallback;
  return p;
}
export const POST = protect("manage", async (req) => {
  try {
    const { policyText = "" } = await req.json();
    const fallback = compilePolicy(String(policyText));
    if (process.env.OLLAMA_URL) {
      try {
        const r = await fetch(`${process.env.OLLAMA_URL}/api/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: process.env.OLLAMA_MODEL || "llama3.2",
            prompt: `Interpret this financial policy into JSON only. Never invent merchants or categories. Fields: globalLimit, monthlyBudget, approvalAbove, categoryLimits, trustedMerchants, blockedCategories. “requires approval” means REVIEW, not BLOCK. “block” or “never allow” means BLOCK. Policy: ${policyText}`,
            stream: false,
          }),
          signal: AbortSignal.timeout(3500),
        });
        if (r.ok) {
          const d = await r.json();
          const ai = safeAi(JSON.parse(d.response), fallback);
          return NextResponse.json({
            source: "Deterministic rules",
            aiUsed: ai !== fallback,
            policy: fallback,
            suggestedPolicy: ai,
            deterministicPolicy: fallback,
            interpretation: explain(fallback),
          });
        }
      } catch {
        // A missing or malformed AI suggestion never changes the enforced policy.
      }
    }
    return NextResponse.json({
      source: "Deterministic policy interpreter",
      aiUsed: false,
      policy: fallback,
      deterministicPolicy: fallback,
      interpretation: explain(fallback),
    });
  } catch (e: any) {
    return NextResponse.json(
      { success: false, error: e?.message || "Interpretation failed." },
      { status: 400 },
    );
  }
});
