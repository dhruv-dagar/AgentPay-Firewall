import { z } from "zod";
import { toPaise } from "./money";
import { compilePolicy, PolicyError, type Policy } from "./policy";

const amount = z
  .number()
  .refine((n) => toPaise(n) !== null, "Expected non-negative INR accurate to a paisa.");
const category = z.enum(["groceries", "food", "electronics", "software", "travel", "gambling"]);
const unique = (items: string[]) => new Set(items).size === items.length;

// Schema v1 is also checked on reads. A corrupt snapshot must never
// become permission to execute an order under the compiler's defaults.
export const rulesV1 = z.strictObject({
  globalLimit: amount,
  monthlyBudget: amount,
  approvalAbove: amount,
  categoryLimits: z.strictObject({
    groceries: amount,
    food: amount,
    electronics: amount,
    software: amount,
    travel: amount,
    gambling: amount.optional(),
  }),
  trustedMerchants: z.array(z.string().trim().min(1).max(128)).max(100).refine(unique),
  blockedCategories: z.array(category).refine(unique),
});
export function readRules(version: { schemaVersion: number; rules: unknown }): Policy {
  if (version.schemaVersion !== 1) throw new Error("Unsupported policy schema.");
  return rulesV1.parse(version.rules);
}

const policyText = z.string().trim().min(1).max(2000);
export const newPolicy = z.strictObject({ name: z.string().trim().min(1).max(96), policyText });
const edit = { policyId: z.uuidv4(), expectedVersion: z.int32().positive() };
export const revision = z.union([
  z.strictObject({ ...edit, policyText }),
  z.strictObject({ ...edit, restoreVersion: z.int32().positive() }),
]);
export function compileVersion(text: string) {
  const result = rulesV1.safeParse(compilePolicy(text, true));
  if (!result.success) throw new PolicyError("The compiled spending rules are invalid.");
  return result.data;
}
