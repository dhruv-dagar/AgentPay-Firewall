import assert from "node:assert/strict";
import test from "node:test";
import { compilePolicy, evaluate } from "../lib/policy";
import { runSimulation } from "../lib/simulation";

const example =
  "Let my agent automatically spend up to ₹2,000 on groceries from trusted merchants. Electronics require approval. Never let autonomous spending exceed ₹5,000 per transaction and ₹25,000 per month.";
const grocery = { merchant: "FreshMart", category: "groceries", amount: 1280, riskScore: 12 };

test("custom amounts in the example sentence replace defaults independently", () => {
  const policy = compilePolicy(
    example.replace("2,000", "750").replace("5,000", "4,100").replace("25,000", "9,000"),
  );
  assert.equal(policy.categoryLimits.groceries, 750);
  assert.equal(policy.globalLimit, 4100);
  assert.equal(policy.monthlyBudget, 9000);
  assert.equal(policy.approvalAbove, 5000);
  assert.equal(evaluate(grocery, policy).decision, "REVIEW");
});

test("a category cannot borrow a later sentence's transaction cap", () => {
  const p = compilePolicy("Spend on groceries. Global limit INR 3100. Monthly budget Rs. 15k.");
  assert.equal(p.categoryLimits.groceries, 2000);
  assert.equal(p.globalLimit, 3100);
  assert.equal(p.monthlyBudget, 15000);
});

test("category-first amounts, Indian grouping and explicit approval threshold", () => {
  const p = compilePolicy(
    "Groceries up to Rs. 1.5k, travel limit ₹3,400. Approval above ₹1,200. ₹1,25,000 per month.",
  );
  assert.equal(p.categoryLimits.groceries, 1500);
  assert.equal(p.categoryLimits.travel, 3400);
  assert.equal(p.monthlyBudget, 125000);
  assert.equal(p.approvalAbove, 1200);
  assert.equal(evaluate({ ...grocery, amount: 1200 }, p).decision, "ALLOW");
  assert.match(evaluate(grocery, p).reasons.join(" "), /1,200/);
});

test("review and block have different meanings even for the same category", () => {
  const tx = { ...grocery, category: "travel" };
  assert.equal(evaluate(tx, compilePolicy("Travel requires approval.")).decision, "REVIEW");
  assert.equal(
    evaluate(tx, compilePolicy("Block travel. Travel requires approval.")).decision,
    "BLOCK",
  );
});

test("policy requests do not share mutable defaults", () => {
  const a = compilePolicy("Block electronics. Groceries limit 400.");
  a.trustedMerchants.length = 0;
  const b = compilePolicy("");
  assert.equal(b.categoryLimits.groceries, 2000);
  assert.deepEqual(b.blockedCategories, []);
  assert.ok(b.trustedMerchants.includes("FreshMart"));
});

test("a first transaction must fit the entire budget, including a zero budget", () => {
  for (const budget of [0, 1000]) {
    const p = compilePolicy("Monthly budget ₹" + budget);
    assert.equal(evaluate(grocery, p).decision, "BLOCK");
    assert.equal(evaluate(grocery, p, 0).decision, "BLOCK");
  }
});

test("paise comparisons allow exact remaining balance and block one paisa over", () => {
  const p = compilePolicy("Monthly budget ₹0.30");
  assert.equal(evaluate({ ...grocery, amount: 0.2 }, p, 0.1).decision, "ALLOW");
  assert.equal(evaluate({ ...grocery, amount: 0.21 }, p, 0.1).decision, "BLOCK");
});

test("a hard limit wins even when category and merchant need review", () => {
  const p = compilePolicy("Groceries limit ₹700. ₹1,280 per transaction.");
  assert.equal(evaluate(grocery, p).decision, "REVIEW");
  const decision = evaluate({ ...grocery, amount: 1280.01, merchant: "New" }, p);
  assert.equal(decision.decision, "BLOCK");
  assert.match(decision.reasons.join(" "), /absolute autonomous cap/i);
});

test("invalid amounts, spend and risk cannot yield an approval", () => {
  const p = compilePolicy("");
  for (const amount of [0, -1, NaN, Infinity, 1.001, Number.MAX_SAFE_INTEGER, "100", null]) {
    assert.equal(evaluate({ ...grocery, amount }, p).decision, "BLOCK", String(amount));
  }
  for (const spend of [-1, Infinity, NaN, 0.001])
    assert.equal(evaluate(grocery, p, spend).decision, "BLOCK");
  for (const riskScore of [undefined, -1, 101, NaN, "10"])
    assert.equal(evaluate({ ...grocery, riskScore }, p).decision, "BLOCK");
});

test("risk boundary, unknown merchant floor, and unknown category are explicit", () => {
  const p = compilePolicy("");
  assert.equal(evaluate({ ...grocery, riskScore: 79 }, p).decision, "ALLOW");
  assert.equal(evaluate({ ...grocery, riskScore: 80 }, p).decision, "BLOCK");
  assert.equal(evaluate({ ...grocery, merchant: "New", amount: 1000 }, p).decision, "ALLOW");
  assert.match(evaluate({ ...grocery, merchant: "New" }, p).reasons.join(" "), /merchant/i);
  assert.equal(evaluate({ ...grocery, category: "other" }, p).decision, "REVIEW");
});

test("default simulation is reproducible and what-if changes stay local", () => {
  const original = runSimulation(example);
  assert.deepEqual(original.counts, { ALLOW: 17, REVIEW: 42, BLOCK: 61 });
  assert.equal(original.metrics.highRiskTransactions, 31);
  assert.equal(original.metrics.highRiskBlocked, 31);
  assert.equal(original.protectedValue, 496998);
  assert.equal(runSimulation(example, 500).counts.BLOCK, 120);
  assert.deepEqual(runSimulation(example).counts, original.counts);
});

test("an exact cap and exact monthly balance both allow payment", () => {
  const policy = compilePolicy("₹1,280 per transaction and ₹2,000 per month.");
  assert.equal(evaluate(grocery, policy, 720).decision, "ALLOW");
  assert.equal(evaluate(grocery, policy, 720.01).decision, "BLOCK");
});

test("an unrecognized category and a blocked category never inherit an allowance", () => {
  const policy = compilePolicy("Never allow gambling.");
  assert.equal(evaluate({ ...grocery, category: " Gambling " }, policy).decision, "BLOCK");
  assert.equal(evaluate({ ...grocery, category: "constructor" }, policy).decision, "REVIEW");
});

test("amounts in thousands and an independent approval limit keep their roles", () => {
  const p = compilePolicy("Global limit ₹8 thousand. Approval above INR 3500. Travel limit 6k.");
  assert.equal(p.globalLimit, 8000);
  assert.equal(p.approvalAbove, 3500);
  assert.equal(p.categoryLimits.travel, 6000);
  assert.equal(evaluate({ ...grocery, category: "travel", amount: 4500 }, p).decision, "REVIEW");
});
