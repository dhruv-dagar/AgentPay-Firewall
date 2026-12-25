import { compilePolicy, evaluate, riskThreshold } from "./policy";

const merchants = ["FreshMart", "DailyNeeds", "TechHub", "UnknownStore", "TravelNow", "OfficePro"],
  categories = ["groceries", "food", "electronics", "software", "travel"],
  amounts = [850, 1280, 1800, 2499, 3200, 4200, 5499, 7499, 12999];

function makeTx(i: number) {
  let risk = (i * 37 + 11) % 101;
  if (i % 19 === 0) risk = 94;
  if (i % 23 === 0) risk = 87;
  return {
    id: `TX-${String(i + 1).padStart(3, "0")}`,
    merchant: merchants[(i * 5 + 1) % merchants.length],
    category: categories[(i * 7 + 3) % categories.length],
    amount: amounts[(i * 11 + 1) % amounts.length],
    riskScore: risk,
    requiresApproval: i % 17 === 0,
  };
}

export function runSimulation(policyText: string, globalLimitOverride?: number) {
  const policy = compilePolicy(policyText || "");
  if (globalLimitOverride !== undefined) policy.globalLimit = globalLimitOverride;
  // Compare independent scenarios starting with the same unspent budget.
  const results = Array.from({ length: 120 }, (_, i) => makeTx(i)).map((tx) => ({
    ...tx,
    ...evaluate(tx, policy, 0),
  }));
  const counts = { ALLOW: 0, REVIEW: 0, BLOCK: 0 };
  results.forEach((r) => counts[r.decision]++);
  const totalValue = results.reduce((s, r) => s + r.amount, 0),
    approvedValue = results.filter((r) => r.decision === "ALLOW").reduce((s, r) => s + r.amount, 0),
    blockedValue = results.filter((r) => r.decision === "BLOCK").reduce((s, r) => s + r.amount, 0),
    reviewValue = results.filter((r) => r.decision === "REVIEW").reduce((s, r) => s + r.amount, 0),
    protectedValue = blockedValue + reviewValue,
    high = results.filter((r) => r.riskScore >= riskThreshold),
    highBlocked = high.filter((r) => r.decision === "BLOCK");
  return {
    analyzed: results.length,
    counts,
    totalValue,
    approvedValue,
    blockedValue,
    reviewValue,
    protectedValue,
    metrics: {
      autonomousApprovalRate: (counts.ALLOW / results.length) * 100,
      humanReviewRate: (counts.REVIEW / results.length) * 100,
      blockRate: (counts.BLOCK / results.length) * 100,
      interventionRate: ((counts.REVIEW + counts.BLOCK) / results.length) * 100,
      highRiskTransactions: high.length,
      highRiskBlocked: highBlocked.length,
      highRiskContainmentRate: high.length ? (highBlocked.length / high.length) * 100 : 100,
    },
    results,
    policy,
  };
}
