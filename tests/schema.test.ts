import test from "node:test";
import assert from "node:assert/strict";
import { compileVersion, readRules, newPolicy, revision } from "../lib/policySchema";
import { defaultPolicy } from "../lib/policy";
import { randomUUID } from "node:crypto";

test("validated snapshots preserve zero, paise, explicit review and hard blocks", () => {
  const rules = compileVersion(
    "Monthly budget ₹0. Groceries limit ₹123.45. Electronics require approval. Block gambling.",
  );
  assert.equal(rules.monthlyBudget, 0);
  assert.equal(rules.categoryLimits.groceries, 123.45);
  assert.equal(rules.categoryLimits.electronics, 0);
  assert.deepEqual(rules.blockedCategories, ["gambling"]);
  assert.deepEqual(readRules({ schemaVersion: 1, rules }), rules);
});
test("publishing requires at least one supported rule and well-formed money", () => {
  for (const text of [
    "",
    "unlimited shopping",
    "Block all online orders",
    "Groceries limit ₹2.005",
    "Monthly budget -1",
  ])
    assert.throws(() => compileVersion(text));
});
test("malformed snapshots and unsupported schema versions fail closed", () => {
  for (const extra of [
    { globalLimit: "5000" },
    { monthlyBudget: -1 },
    { categoryLimits: {} },
    { approvalAbove: 1.001 },
    { trustedMerchants: [""] },
    { blockedCategories: ["invalid"] },
    { extra: true },
  ]) {
    assert.throws(() => readRules({ schemaVersion: 1, rules: { ...defaultPolicy, ...extra } }));
  }
  assert.throws(() => readRules({ schemaVersion: 2, rules: defaultPolicy }));
});
test("policy writes reject forged fields and ambiguous edits", () => {
  const data = { name: "Budget", policyText: "Monthly budget ₹500" };
  assert.ok(newPolicy.safeParse(data).success);
  for (const extra of [
    { name: " " },
    { ownerId: "owner" },
    { policyText: "a".repeat(2001) },
    { rules: defaultPolicy },
  ])
    assert.ok(!newPolicy.safeParse({ ...data, ...extra }).success);
  const edit = { policyId: randomUUID(), expectedVersion: 2, restoreVersion: 1 };
  assert.ok(revision.safeParse(edit).success);
  for (const extra of [
    { policyText: "Block groceries" },
    { expectedVersion: 0 },
    { expectedVersion: "2" },
    { restoreVersion: 1.5 },
  ])
    assert.ok(!revision.safeParse({ ...edit, ...extra }).success);
});
