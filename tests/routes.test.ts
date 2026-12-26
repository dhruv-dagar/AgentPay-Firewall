import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { POST as preview } from "../app/api/evaluate/route";
import { POST as order } from "../app/api/razorpay/order/route";
import { POST as interpret } from "../app/api/interpret/route";

// Isolate every test from developer credentials, even if a denial regresses.
const original = process.env;
beforeEach(() => {
  process.env = { ...original };
  delete process.env.RAZORPAY_KEY_ID;
  delete process.env.RAZORPAY_KEY_SECRET;
  delete process.env.OLLAMA_URL;
  delete process.env.DATABASE_URL;
});
afterEach(() => {
  process.env = original;
});

const transaction = { merchant: "FreshMart", category: "groceries", amount: 1280, riskScore: 12 };
function request(body: object) {
  return new Request("http://localhost", { method: "POST", body: JSON.stringify(body) });
}

test("preview and order agree on first-purchase budget denial even with approval", async () => {
  const body = { policyText: "Monthly budget ₹1,000", transaction, humanApproved: true };
  const check = await preview(request(body));
  assert.equal((await check.json()).decision, "BLOCK");
  const response = await order(request(body));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).firewall.decision, "BLOCK");
});

test("invalid spend stays invalid on both paths", async () => {
  for (const monthlySpend of [null, false, "100", -100]) {
    const body = { transaction, monthlySpend };
    assert.equal((await (await preview(request(body))).json()).decision, "BLOCK");
    assert.equal((await order(request(body))).status, 403);
  }
});

test("the order route calls only a mock provider after a valid decision", async (t) => {
  process.env.RAZORPAY_KEY_ID = "rzp_test_fixture";
  process.env.RAZORPAY_KEY_SECRET = "fixture";
  const provider = t.mock.method(
    globalThis,
    "fetch",
    async (_url: unknown, options: RequestInit) => {
      const data = JSON.parse(String(options.body));
      return Response.json({
        id: "order_mock",
        amount: data.amount,
        currency: data.currency,
        status: "created",
      });
    },
  );
  const review = { transaction, policyText: "Groceries require approval." };
  for (const humanApproved of [false, "false", "true", 1, undefined]) {
    assert.equal((await order(request({ ...review, humanApproved }))).status, 403);
  }
  const blocked = await order(
    request({ transaction, policyText: "Block groceries.", humanApproved: true }),
  );
  assert.equal(blocked.status, 403);
  assert.equal(provider.mock.callCount(), 0);
  for (const body of [{ ...review, humanApproved: true }, { transaction }]) {
    const response = await order(request(body));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).razorpay.amount, 128000);
  }
  assert.equal(provider.mock.callCount(), 2);
});

test("interpretation keeps the policy used for decisions visible when AI disagrees", async (t) => {
  process.env.OLLAMA_URL = "http://localhost";
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      response: JSON.stringify({ globalLimit: 9000, monthlyBudget: 80000, approvalAbove: 4000 }),
    }),
  );
  const result = await (await interpret(request({ policyText: "Monthly budget ₹1,000." }))).json();
  assert.equal(result.policy.monthlyBudget, 1000);
  assert.equal(result.aiUsed, true);
  assert.equal(result.suggestedPolicy.monthlyBudget, 80000);
});

test("unrecognized or malformed limits never silently use the default", async () => {
  for (const policyText of [
    "Monthly budget -100",
    "Groceries limit ₹2.345",
    "Global limit 1,23",
    "Allow a maximum of ₹750",
    "Monthly budget 50USD",
  ]) {
    const body = { transaction, policyText };
    assert.equal((await preview(request(body))).status, 400, policyText);
    assert.equal((await order(request(body))).status, 400, policyText);
  }
});

test("a non-test provider key cannot be used for demo orders", async (t) => {
  process.env.RAZORPAY_KEY_ID = "wrong_mode_fixture";
  process.env.RAZORPAY_KEY_SECRET = "fixture";
  const provider = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  assert.equal((await order(request({ transaction }))).status, 503);
  assert.equal(provider.mock.callCount(), 0);
});

test("a configuration error stops orders without switching to memory", async (t) => {
  process.env.DATABASE_URL = "invalid";
  process.env.RAZORPAY_KEY_ID = "rzp_test_fixture";
  process.env.RAZORPAY_KEY_SECRET = "fixture";
  const provider = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  assert.equal((await order(request({ transaction }))).status, 503);
  assert.equal((await preview(request({ transaction }))).status, 503);
  assert.equal(provider.mock.callCount(), 0);
});

test("a disconnected PostgreSQL server prevents provider execution", async (t) => {
  process.env.DATABASE_URL = "postgresql://agentpay@127.0.0.1:1/unavailable";
  process.env.RAZORPAY_KEY_ID = "rzp_test_fixture";
  process.env.RAZORPAY_KEY_SECRET = "fixture";
  const provider = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const result = await order(request({ transaction }));
  assert.equal(result.status, 503);
  assert.equal(provider.mock.callCount(), 0);
  assert.doesNotMatch(await result.text(), /127\.0\.0\.1|postgresql:/);
});
