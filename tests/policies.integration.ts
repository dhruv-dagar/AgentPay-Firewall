import { signup, cleanup, req } from "./account";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { GET as list, POST as create, PATCH as edit } from "../app/api/policies/route";
import { POST as register, PATCH as assign } from "../app/api/agents/route";
import { POST as evaluate } from "../app/api/evaluate/route";
import { POST as order } from "../app/api/razorpay/order/route";
import { GET as receipt } from "../app/api/audit/route";
import { GET as history } from "../app/api/history/route";
import { requireDb } from "../lib/database";

const db = requireDb();
let a: Awaited<ReturnType<typeof signup>>, b: typeof a;
before(async () => {
  a = await signup();
  b = await signup();
});
after(cleanup);
const transaction = { merchant: "FreshMart", amount: 1280, category: "groceries", riskScore: 12 };
const high = "Monthly budget ₹2,000.";
const low = "Monthly budget ₹1,000.";
async function make(owner = a, policyText = high) {
  const res = await create(req("/", owner.headers, { name: "Shopping", policyText }));
  assert.equal(res.status, 201);
  return (await res.json()).policy;
}
async function bot(policyId: string) {
  const res = await register(
    req("/", a.headers, { name: "Cart", role: "TEST_OPERATOR", policyId }),
  );
  assert.equal(res.status, 201);
  const { agent, key } = await res.json();
  return { id: agent.id, headers: { authorization: "Bearer " + key } };
}
const publish = (policyId: string, expectedVersion: number, change: object) =>
  edit(req("/", a.headers, { policyId, expectedVersion, ...change }, "PATCH"));
const preview = async (headers: Record<string, string>) =>
  (await evaluate(req("/", headers, { transaction }))).json();

test("edits affect both agents without changing the key or the original receipt", async () => {
  const policy = await make();
  const one = await bot(policy.id),
    two = await bot(policy.id);
  const first = await preview(one.headers);
  assert.equal(first.decision, "ALLOW");
  assert.equal(first.receipt.policyVersion.id, policy.versions[0].id);
  assert.equal((await publish(policy.id, 1, { policyText: low })).status, 201);
  for (const actor of [one, two]) {
    const next = await preview(actor.headers);
    assert.equal(next.decision, "BLOCK");
    assert.equal(next.receipt.policyVersion.number, 2);
  }
  const old = await receipt(req("/?id=" + first.receipt.id, one.headers));
  assert.deepEqual((await old.json()).receipt, first.receipt);
  const saved = await db.decisionRecord.findUniqueOrThrow({ where: { id: first.receipt.id } });
  assert.deepEqual(saved.policy, policy.versions[0].rules);
  const log = await (await history(req("/", a.headers))).json();
  assert.equal(log.records[0].policyVersion.number, 2);
  const restored = await publish(policy.id, 2, { restoreVersion: 1 });
  assert.equal(restored.status, 201);
  const latest = await preview(one.headers);
  assert.equal(latest.decision, "ALLOW");
  assert.equal(latest.receipt.policyVersion.number, 3);
  const { policy: detail } = await (await list(req("/?id=" + policy.id, a.headers))).json();
  assert.deepEqual(
    detail.versions.map((v: { number: number }) => v.number),
    [3, 2, 1],
  );
  assert.equal(detail.versions[0].restoredFrom, 1);
  assert.deepEqual(detail.versions[0].rules, detail.versions[2].rules);
  assert.equal(detail.agents.length, 2);
});
test("concurrent publications from one base have one winner and no skipped version", async () => {
  const { id } = await make();
  const responses = await Promise.all(
    [low, "Block groceries."].map((policyText) => publish(id, 1, { policyText })),
  );
  assert.deepEqual(responses.map((r) => r.status).sort(), [201, 409]);
  assert.equal(await db.policyVersion.count({ where: { policyId: id } }), 2);
  assert.equal((await publish(id, 2, { policyText: "Budget -1" })).status, 400);
  assert.equal((await publish(id, 2, { restoreVersion: 3 })).status, 400);
  assert.equal((await db.spendingPolicy.findUniqueOrThrow({ where: { id } })).currentVersion, 2);
});
test("foreign policies cannot be viewed, changed, bound or used to evaluate", async () => {
  const mine = await make(),
    foreign = await make(b);
  const agent = await bot(mine.id);
  assert.equal((await list(req("/?id=" + foreign.id, a.headers))).status, 404);
  const { policies } = await (await list(req("/", b.headers))).json();
  assert.deepEqual(
    policies.map((p: { id: string }) => p.id),
    [foreign.id],
  );
  assert.equal((await publish(foreign.id, 1, { policyText: low })).status, 404);
  assert.equal(
    (await register(req("/", a.headers, { name: "X", policyId: foreign.id }))).status,
    404,
  );
  assert.equal(
    (await evaluate(req("/", a.headers, { transaction, policyId: foreign.id, expectedVersion: 1 })))
      .status,
    404,
  );
  const move = (policyId: string) =>
    assign(req("/", a.headers, { id: agent.id, action: "assign", policyId }, "PATCH"));
  assert.equal((await move(foreign.id)).status, 404);
  const second = await make(a, low);
  assert.equal((await move(second.id)).status, 200);
  assert.equal((await preview(agent.headers)).decision, "BLOCK");
  await assert.rejects(
    db.agent.update({ where: { id: agent.id }, data: { policyId: foreign.id } }),
    { code: "P2003" },
  );
});
test("stale orders and agent overrides are rejected before any provider request", async (t) => {
  process.env.RAZORPAY_KEY_ID = "rzp_test_fixture";
  process.env.RAZORPAY_KEY_SECRET = "fixture";
  const provider = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const { id } = await make();
  const agent = await bot(id);
  const body = { transaction, policyId: id, expectedVersion: 1 };
  assert.equal((await evaluate(req("/", a.headers, body))).status, 200);
  assert.equal((await publish(id, 1, { policyText: low })).status, 201);
  assert.equal((await order(req("/", a.headers, { ...body, humanApproved: true }))).status, 409);
  for (const extra of [
    { policyText: high },
    { rules: {} },
    { policyId: id },
    { expectedVersion: 1 },
    { policyVersionId: id },
  ]) {
    assert.equal((await order(req("/", agent.headers, { transaction, ...extra }))).status, 403);
  }
  for (const route of [list, create, edit])
    assert.equal((await route(req("/", agent.headers))).status, 403);
  const denied = await order(req("/", agent.headers, { transaction }));
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).receipt.policyVersion.number, 2);
  assert.equal(provider.mock.callCount(), 0);
});
test("PostgreSQL refuses retroactive changes, cross-owner links and unversioned decisions", async () => {
  const policy = await make(),
    foreign = await make(b);
  const id = policy.versions[0].id;
  await assert.rejects(
    db.policyVersion.update({ where: { id }, data: { policyText: low } }),
    /immutable/,
  );
  await assert.rejects(db.policyVersion.delete({ where: { id } }), /immutable/);
  const data = {
    ownerId: a.id,
    source: "PREVIEW" as const,
    verdict: "BLOCK" as const,
    requestedReview: false,
    approvalSignal: false,
    policy: {},
    checks: [],
  };
  await assert.rejects(db.decisionRecord.create({ data }));
  await assert.rejects(
    db.decisionRecord.create({ data: { ...data, policyVersionId: foreign.versions[0].id } }),
    { code: "P2003" },
  );
});
test("invalid stored rules cannot authorize a provider call or silently select defaults", async (t) => {
  const policy = await db.spendingPolicy.create({
    data: {
      ownerId: a.id,
      name: "Corrupt",
      versions: { create: { number: 1, policyText: high, rules: {} } },
    },
  });
  const provider = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  for (const route of [evaluate, order])
    assert.equal(
      (await route(req("/", a.headers, { transaction, policyId: policy.id, expectedVersion: 1 })))
        .status,
      503,
    );
  assert.equal(provider.mock.callCount(), 0);
});
