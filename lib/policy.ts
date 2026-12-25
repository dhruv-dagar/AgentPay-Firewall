import type { Policy } from "./compilePolicy";
import { toPaise } from "./money";

export { compilePolicy, defaultPolicy, PolicyError } from "./compilePolicy";
export type { Policy } from "./compilePolicy";
export type Decision = "ALLOW" | "REVIEW" | "BLOCK";
type Check = [rule: string, status: "PASS" | "REVIEW" | "FAIL" | "BLOCK", explanation: string];
type Transaction = {
  merchant: string;
  category: string;
  amount: number;
  riskScore: number;
  requiresApproval?: boolean;
};
export const riskThreshold = 80;
const unknownMerchantLimit = 1000;
const inr = (rupees: number) => "₹" + rupees.toLocaleString("en-IN");

function isTransaction(value: unknown): value is Transaction {
  if (!value || typeof value !== "object") return false;
  const tx = value as Partial<Transaction>;
  return (
    typeof tx.merchant === "string" &&
    tx.merchant.trim() !== "" &&
    typeof tx.category === "string" &&
    tx.category.trim() !== "" &&
    typeof tx.amount === "number" &&
    tx.amount > 0 &&
    typeof tx.riskScore === "number" &&
    tx.riskScore >= 0 &&
    tx.riskScore <= 100 &&
    (tx.requiresApproval === undefined || typeof tx.requiresApproval === "boolean")
  );
}

function finish(checks: Check[]) {
  const blocked = checks.some(([, status]) => status === "FAIL");
  const review = checks.some(([, status]) => status === "REVIEW");
  const decision: Decision = blocked ? "BLOCK" : review ? "REVIEW" : "ALLOW";
  const reasons = checks.filter(([, status]) => status !== "PASS").map(([, , reason]) => reason);
  if (blocked) checks.push(["Human gate", "BLOCK", "Approval cannot override a failed check."]);
  else if (review) checks.push(["Human gate", "REVIEW", "Human confirmation required."]);
  else checks.push(["Human gate", "PASS", "No human approval required."]);
  return { decision, checks, reasons };
}

export function evaluate(input: unknown, policy: Policy, monthlySpend: unknown = 0) {
  if (!isTransaction(input)) {
    return finish([
      [
        "Transaction",
        "FAIL",
        "Provide a merchant, category, positive amount, risk score from 0 to 100 and optional boolean approval flag.",
      ],
    ]);
  }
  const tx = input;
  const category = tx.category.trim().toLowerCase();
  const amount = toPaise(tx.amount);
  const spent = toPaise(monthlySpend);
  const budget = toPaise(policy.monthlyBudget);
  const cap = toPaise(policy.globalLimit);
  const threshold = toPaise(policy.approvalAbove);
  if (amount === null || spent === null || budget === null || cap === null || threshold === null) {
    return finish([["Money", "FAIL", "Use non-negative monetary values accurate to a paisa."]]);
  }

  const checks: Check[] = [
    ["Intent parsed", "PASS", category + " purchase for " + inr(tx.amount) + "."],
  ];
  if (tx.riskScore >= riskThreshold)
    checks.push([
      "Risk threshold",
      "FAIL",
      "Risk score " + tx.riskScore + " meets or exceeds " + riskThreshold + ".",
    ]);
  else checks.push(["Risk threshold", "PASS", "Risk score is below " + riskThreshold + "."]);

  if (amount > cap)
    checks.push([
      "Global limit",
      "FAIL",
      "Exceeds absolute autonomous cap of " + inr(policy.globalLimit) + ".",
    ]);
  else checks.push(["Global limit", "PASS", "Within the transaction cap."]);

  // Subtract first so even a first purchase is checked, without summing two large integers.
  if (amount > budget - spent)
    checks.push([
      "Monthly budget",
      "FAIL",
      "Would exceed the " + inr(policy.monthlyBudget) + " monthly budget.",
    ]);
  else checks.push(["Monthly budget", "PASS", "Within monthly budget."]);

  const known = Object.hasOwn(policy.categoryLimits, category);
  const limit = known ? toPaise(policy.categoryLimits[category]) : null;
  if (policy.blockedCategories.includes(category))
    checks.push(["Category policy", "FAIL", category + " is explicitly blocked."]);
  else if (!known)
    checks.push(["Category policy", "REVIEW", "No configured allowance for " + category + "."]);
  else if (limit === null) checks.push(["Category policy", "FAIL", "Invalid category limit."]);
  else if (limit === 0)
    checks.push(["Category policy", "REVIEW", category + " requires human approval."]);
  else if (amount > limit)
    checks.push([
      "Category policy",
      "REVIEW",
      "Exceeds the " + inr(policy.categoryLimits[category]) + " " + category + " allowance.",
    ]);
  else checks.push(["Category policy", "PASS", "Within the " + category + " allowance."]);

  if (!policy.trustedMerchants.includes(tx.merchant) && amount > unknownMerchantLimit * 100) {
    checks.push([
      "Merchant trust",
      "REVIEW",
      "Unrecognized merchant above " + inr(unknownMerchantLimit) + ".",
    ]);
  }
  if (amount > threshold)
    checks.push([
      "Approval threshold",
      "REVIEW",
      "Above the " + inr(policy.approvalAbove) + " approval threshold.",
    ]);
  if (tx.requiresApproval)
    checks.push(["Approval request", "REVIEW", "The payment intent explicitly requests approval."]);
  return finish(checks);
}
