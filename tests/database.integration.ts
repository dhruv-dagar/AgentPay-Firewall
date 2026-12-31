import { POST as publish } from "../app/api/policies/route";
import { signup, cleanup, req } from "./account";
import { POST as interpret } from "../app/api/interpret/route";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { database } from "../lib/database";
import { GET as lookup } from "../app/api/audit/route";
import { POST as preview } from "../app/api/evaluate/route";
import { POST as order } from "../app/api/razorpay/order/route";

if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL to a migrated test database.");
const db = database()!;
let owner: Awaited<ReturnType<typeof signup>>;
before(async () => {
  owner = await signup();
});
const tx = { merchant: "FreshMart", category: "groceries", amount: 1280.25, riskScore: 10 };
process.env.RAZORPAY_KEY_ID = "rzp_test_fixture";
process.env.RAZORPAY_KEY_SECRET = "fixture";
const saved = new Map<string, { id: string; versions: { id: string }[] }>();
async function fixture(text = "Monthly budget ₹25,000") {
  if (!saved.has(text)) {
    const result = await publish(req("/", owner.headers, { name: "Fixture", policyText: text }));
    assert.equal(result.status, 201);
    saved.set(text, (await result.json()).policy);
  }
  return saved.get(text)!;
}
async function request(body: object) {
  const { policyText, ...rest } = body as { policyText?: string };
  const policy = await fixture(policyText);
  return req("/", owner.headers, { ...rest, policyId: policy.id, expectedVersion: 1 });
}

async function call(route: typeof order | typeof preview, body: object, status: number) {
  const response = await route(await request(body));
  const data = await response.json();

  assert.equal(response.status, status, JSON.stringify(data));
  assert.equal(data.receipt.storage, "postgres");
  return data;
}

after(cleanup);

test("preview stores sanitized inputs, integer paise and the computed decision", async () => {
  const data = await call(
    preview,
    {
      transaction: { ...tx, secret: "omit-me" },
      monthlySpend: 0.01,
      firewall: { decision: "ALLOW" },
      policyText: "Groceries limit ₹750.",
    },
    200,
  );
  const row = await db.decisionRecord.findUniqueOrThrow({
    where: { id: data.receipt.id },
    include: { attempt: true },
  });
  assert.equal(row.source, "PREVIEW");
  assert.equal(row.amountPaise, BigInt(128025));
  assert.equal(row.priorSpendPaise, BigInt(1));
  assert.equal(row.verdict, "REVIEW");
  assert.deepEqual(row.policy, data.policy);
  assert.deepEqual(row.checks, data.checks);
  assert.equal(row.attempt, null);
  assert.equal("secret" in row, false);
  const response = await lookup(req("/api/audit?id=" + row.id, owner.headers));
  const { receipt } = await response.json();
  assert.deepEqual(receipt, data.receipt);
  assert.deepEqual(Object.keys(receipt).sort(), [
    "createdAt",
    "id",
    "policyVersion",
    "source",
    "status",
    "storage",
    "verdict",
  ]);
});

test("invalid spend is preserved as missing on a blocked row", async () => {
  const { receipt } = await call(preview, { transaction: tx, monthlySpend: -5 }, 200);
  const row = await db.decisionRecord.findUniqueOrThrow({ where: { id: receipt.id } });
  assert.equal(row.priorSpendPaise, null);
  assert.equal(row.verdict, "BLOCK");
});

test("a hard block and an unapproved review have no attempt or outbound call", async (t) => {
  const provider = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  for (const body of [
    { policyText: "Monthly budget ₹1,000", humanApproved: true },
    { policyText: "Groceries require approval." },
  ]) {
    const { receipt } = await call(order, { transaction: tx, ...body }, 403);
    assert.equal(receipt.status, null);
    assert.equal(await db.orderAttempt.count({ where: { decisionId: receipt.id } }), 0);
  }
  assert.equal(provider.mock.callCount(), 0);
});

test("approved review commits PENDING before HTTP and then records the test order", async (t) => {
  const orderId = "mock_" + randomUUID();
  let observed;
  t.mock.method(globalThis, "fetch", async (_url: unknown, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    const attempt = await db.orderAttempt.findUniqueOrThrow({
      where: { decisionId: body.receipt },
    });
    observed = attempt.status;
    return Response.json({ id: orderId, currency: "INR", amount: body.amount, status: "created" });
  });
  const { receipt } = await call(
    order,
    { transaction: tx, policyText: "Groceries require approval.", humanApproved: true },
    200,
  );
  assert.equal(observed, "PENDING");
  const row = await db.decisionRecord.findUniqueOrThrow({
    where: { id: receipt.id },
    include: { attempt: true },
  });
  assert.equal(row.source, "ORDER");
  assert.equal(row.approvalSignal, true);
  assert.equal(row.verdict, "REVIEW");
  assert.equal(row.attempt?.status, "CREATED");
  assert.equal(row.attempt?.providerOrderId, orderId);
});

test("provider rejection and a lost response have distinct durable outcomes", async (t) => {
  let lost = false;
  t.mock.method(globalThis, "fetch", async () => {
    if (lost) throw new Error("Dropped connection");
    return Response.json({}, { status: 400 });
  });
  for (const expected of ["REJECTED", "UNKNOWN"]) {
    const result = await call(order, { transaction: tx }, 502);
    const attempt = await db.orderAttempt.findUniqueOrThrow({
      where: { decisionId: result.receipt.id },
    });
    assert.equal(attempt.status, expected);
    assert.equal(result.executed, lost ? null : false);
    lost = true;
  }
});

test("foreign key, amount check and nested write rollback are enforced by PostgreSQL", async () => {
  await assert.rejects(db.orderAttempt.create({ data: { decisionId: randomUUID() } }), {
    code: "P2003",
  });
  const id = randomUUID();

  const row = {
    id,
    policyVersionId: (await fixture()).versions[0].id,
    ownerId: owner.id,
    source: "ORDER" as const,
    verdict: "BLOCK" as const,
    requestedReview: false,
    approvalSignal: false,
    policy: {},
    checks: [],
  };
  await assert.rejects(db.decisionRecord.create({ data: { ...row, amountPaise: BigInt(-1) } }));
  await assert.rejects(
    db.decisionRecord.create({ data: { ...row, attempt: { create: { status: "CREATED" } } } }),
  );
  assert.equal(await db.decisionRecord.count({ where: { id } }), 0);
});

test("a lost final database write preserves the created order ID and leaves PENDING for reconciliation", async (t) => {
  const orderId = "mock_" + randomUUID();
  t.mock.method(globalThis, "fetch", async (_url: unknown, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    // Simulate the database becoming unavailable after the external order exists.
    process.env.DATABASE_URL = "invalid";
    return Response.json({ id: orderId, currency: "INR", amount: body.amount, status: "created" });
  });
  const url = process.env.DATABASE_URL!;
  try {
    const result = await call(order, { transaction: tx }, 200);
    assert.equal(result.outcomeSaved, false);
    assert.equal(result.razorpay.orderId, orderId);
    assert.equal(result.executed, true);
    const attempt = await db.orderAttempt.findUniqueOrThrow({
      where: { decisionId: result.receipt.id },
    });
    assert.equal(attempt.status, "PENDING");
  } finally {
    process.env.DATABASE_URL = url;
  }
});

const transaction = { ...tx, amount: 1280, riskScore: 12 };
test("preview and order agree on first-purchase budget denial even with approval", async () => {
  const body = { policyText: "Monthly budget ₹1,000", transaction, humanApproved: true };
  const check = await preview(await request(body));
  assert.equal((await check.json()).decision, "BLOCK");
  const response = await order(await request(body));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).firewall.decision, "BLOCK");
});

test("invalid spend stays invalid on both paths", async () => {
  for (const monthlySpend of [null, false, "100", -100]) {
    const body = { transaction, monthlySpend };
    assert.equal((await (await preview(await request(body))).json()).decision, "BLOCK");
    assert.equal((await order(await request(body))).status, 403);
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
        id: "order_mock_" + randomUUID(),
        amount: data.amount,
        currency: data.currency,
        status: "created",
      });
    },
  );
  const review = { transaction, policyText: "Groceries require approval." };
  for (const humanApproved of [false, "false", "true", 1, undefined]) {
    assert.equal((await order(await request({ ...review, humanApproved }))).status, 403);
  }
  const blocked = await order(
    await request({ transaction, policyText: "Block groceries.", humanApproved: true }),
  );
  assert.equal(blocked.status, 403);
  assert.equal(provider.mock.callCount(), 0);
  for (const body of [{ ...review, humanApproved: true }, { transaction }]) {
    const response = await order(await request(body));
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
  const result = await (
    await interpret(req("/", owner.headers, { policyText: "Monthly budget ₹1,000." }))
  ).json();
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
    assert.equal(
      (await publish(req("/", owner.headers, { name: "Invalid", policyText }))).status,
      400,
      policyText,
    );
    assert.equal((await preview(req("/", owner.headers, body))).status, 400, policyText);
    assert.equal((await order(req("/", owner.headers, body))).status, 400, policyText);
  }
});

test("a non-test provider key cannot be used for demo orders", async (t) => {
  process.env.RAZORPAY_KEY_ID = "wrong_mode_fixture";
  process.env.RAZORPAY_KEY_SECRET = "fixture";
  const provider = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  assert.equal((await order(await request({ transaction }))).status, 503);
  assert.equal(provider.mock.callCount(), 0);
});
