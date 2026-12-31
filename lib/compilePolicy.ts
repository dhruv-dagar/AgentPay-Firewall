import { toPaise } from "./money";

export type Policy = {
  globalLimit: number;
  monthlyBudget: number;
  approvalAbove: number;
  categoryLimits: Record<string, number>;
  trustedMerchants: string[];
  blockedCategories: string[];
};

export const defaultPolicy: Policy = {
  globalLimit: 5000,
  monthlyBudget: 25000,
  approvalAbove: 5000,
  categoryLimits: { groceries: 2000, food: 2000, electronics: 5000, software: 5000, travel: 5000 },
  trustedMerchants: ["FreshMart", "DailyNeeds", "TechHub"],
  blockedCategories: [],
};

export class PolicyError extends Error {}

// Associate a number only with the adjacent rule. A wildcard spanning several
// words could silently assign the next sentence's amount to this category.
const money = /(?:(?:₹|rs\.?|inr)\s*)?(-?\d+(?:,\d+)*(?:\.\d+)?)(?:\s*(k|thousand)\b)?/gi;
const categories = Object.keys(defaultPolicy.categoryLimits).concat("gambling");
const categoryBefore = new RegExp(
  "\\b(" +
    categories.join("|") +
    ")\\s*(?:(?:spending\\s+)?(?:limit|cap|budget)\\s*)?(?:is|of|up to|:|=)?\\s*$",
);
const categoryAfter = new RegExp("^\\s*(?:on|for)\\s+(" + categories.join("|") + ")\\b");
const monthlyBefore =
  /\bmonthly\s*(?:(?:spending\s+)?(?:budget|limit|cap))?\s*(?:is|of|up to|:|=)?\s*$/;
const globalBefore =
  /\b(?:global|overall|autonomous|per transaction|transaction)\s*(?:spending\s*)?(?:limit|cap|budget|exceed|must not exceed|cannot exceed)?\s*(?:is|of|up to|:|=)?\s*$/;
const approvalBefore = /\b(?:above|over|more than|exceeding)\s*$/;

function parseAmount(raw: string, unit?: string) {
  const grouped = /^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d{1,2})?$/;
  const amount = Number(raw.replace(/,/g, ""));
  const paise = toPaise(amount);
  const scaled = paise === null ? NaN : paise * (unit ? 1000 : 1);
  if (!grouped.test(raw) || !Number.isSafeInteger(scaled)) {
    throw new PolicyError("Use non-negative INR limits with at most two decimal places.");
  }
  return scaled / 100;
}

export function compilePolicy(text: string, requireRule = false): Policy {
  let recognized = false;
  const policy = structuredClone(defaultPolicy);
  const source = text.toLowerCase().replace(/\s+/g, " ");
  for (const match of Array.from(source.matchAll(money))) {
    recognized = true;
    const start = match.index ?? 0;
    const before = source.slice(Math.max(0, start - 80), start);
    const after = source.slice(start + match[0].length, start + match[0].length + 48);
    const category = categoryAfter.exec(after)?.[1] ?? categoryBefore.exec(before)?.[1];
    const amount = parseAmount(match[1], match[2]);
    if (/^[a-z]|^\.\d/.test(after)) throw new PolicyError("Unsupported amount or currency unit.");

    if (/^\s*(?:per\s+month|\/month|monthly)\b/.test(after) || monthlyBefore.test(before)) {
      policy.monthlyBudget = amount;
    } else if (category) {
      policy.categoryLimits[category] = amount;
    } else if (
      /^\s*(?:per\s+transaction|\/transaction)\b/.test(after) ||
      globalBefore.test(before)
    ) {
      policy.globalLimit = amount;
    } else if (approvalBefore.test(before)) {
      policy.approvalAbove = amount;
    } else {
      throw new PolicyError(
        "Unrecognized amount. Try ‘₹750 on groceries’, ‘₹5,000 per transaction’ or ‘₹9,000 per month’.",
      );
    }
  }

  for (const category of categories) {
    const block = new RegExp(
      "\\b(?:block|never(?: allow)?|do not allow)\\s+(?:spending on |payments? (?:on|for) )?" +
        category +
        "\\b",
    );
    const review = new RegExp(
      "\\b" +
        category +
        "\\s+(?:requires?|needs?)\\s+(?:human |explicit )?(?:approval|confirmation)\\b|\\b(?:approval|confirmation) (?:required )?for " +
        category +
        "\\b",
    );
    if (block.test(source)) policy.blockedCategories.push(category);
    if (review.test(source)) policy.categoryLimits[category] = 0;
  }
  if (
    requireRule &&
    !recognized &&
    !policy.blockedCategories.length &&
    !Object.values(policy.categoryLimits).includes(0)
  ) {
    throw new PolicyError(
      "No supported rule found. Try ‘Monthly budget ₹1,000’ or ‘Block electronics’.",
    );
  }
  return policy;
}
