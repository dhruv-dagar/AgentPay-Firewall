import "dotenv/config";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { database } from "../lib/database";
import { GET as lookup } from "../app/api/audit/route";
import { POST as preview } from "../app/api/evaluate/route";
import { POST as order } from "../app/api/razorpay/order/route";

if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL to a migrated test database.");
const db = database()!;
const ids: string[] = [];
const tx = { merchant: "FreshMart", category: "groceries", amount: 1280.25, riskScore: 10 };
process.env.RAZORPAY_KEY_ID = "rzp_test_fixture";
process.env.RAZORPAY_KEY_SECRET = "fixture";
const request = (body: object) =>
  new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) });

async function call(route: typeof order | typeof preview, body: object, status: number) {
  const response = await route(request(body));
  const data = await response.json();
  if (data.receipt?.id) ids.push(data.receipt.id);
  assert.equal(response.status, status, JSON.stringify(data));
  assert.equal(data.receipt.storage, "postgres");
  return data;
}

after(async () => {
  try {
    await db.$transaction([
      db.orderAttempt.deleteMany({ where: { decisionId: { in: ids } } }),
      db.decisionRecord.deleteMany({ where: { id: { in: ids } } }),
    ]);
  } finally {
    await db.$disconnect();
  }
});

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
  const response = await lookup(new Request("http://localhost/api/audit?id=" + row.id));
  const { receipt } = await response.json();
  assert.deepEqual(receipt, data.receipt);
  assert.deepEqual(Object.keys(receipt).sort(), [
    "createdAt",
    "id",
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
  ids.push(id);
  const row = {
    id,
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
