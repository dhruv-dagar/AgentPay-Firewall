import { signup, cleanup, cookieOf, req } from "./account";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { POST as auth } from "../app/api/auth/[...all]/route";
import { GET as me } from "../app/api/me/route";
import { GET as list, POST as add, PATCH as change } from "../app/api/agents/route";
import { GET as history } from "../app/api/history/route";
import { GET as audit } from "../app/api/audit/route";
import { POST as evaluate } from "../app/api/evaluate/route";
import { POST as order } from "../app/api/razorpay/order/route";
import { requireDb } from "../lib/database";
import { keyDigest } from "../lib/access";

const db = requireDb();
type Owner = Awaited<ReturnType<typeof signup>>;
let alice: Owner, bob: Owner;
before(async () => {
  alice = await signup();
  bob = await signup();
});
after(cleanup);
const transaction = { merchant: "FreshMart", category: "groceries", riskScore: 12, amount: 1280 };
const bearer = (key: string) => ({ authorization: "Bearer " + key });
async function register(extra: object = {}) {
  const response = await add(
    req("/api/agents", alice.headers, {
      name: "Cart",
      policyText: "Monthly budget ₹1000",
      ownerId: bob.id,
      ...extra,
    }),
  );
  assert.equal(response.status, 201);
  assert.match(response.headers.get("cache-control")!, /no-store/);
  return response.json();
}
test("credentials are hashed, cookies are HttpOnly and logout invalidates the server session", async () => {
  const { password, email } = alice.details;
  const account = await db.account.findFirstOrThrow({ where: { userId: alice.id } });
  assert.ok(account.password && !account.password.includes(password));
  const login = (password: string) => auth(req("/api/auth/sign-in/email", {}, { email, password }));
  assert.equal((await login("different-password")).status, 401);
  const res = await login(password);
  assert.deepEqual(await res.json(), { success: true });
  assert.match(res.headers.get("set-cookie")!, /HttpOnly/i);
  assert.match(res.headers.get("set-cookie")!, /SameSite=Lax/i);
  const headers = { cookie: cookieOf(res) };
  assert.equal((await me(req("/api/me", headers))).status, 200);
  assert.equal((await auth(req("/api/auth/sign-out", headers, {}))).status, 200);
  assert.equal((await me(req("/api/me", headers))).status, 401);
});
test("origin checks, minimum password length and role restrictions apply on the server", async () => {
  const address = { origin: "https://different.example" };
  assert.equal((await auth(req("/api/auth/sign-up/email", address, alice.details))).status, 403);
  assert.equal(
    (await auth(req("/api/auth/sign-up/email", {}, { ...alice.details, password: "tiny" }))).status,
    400,
  );
  assert.equal((await add(req("/", { ...alice.headers, ...address }, {}))).status, 403);
  for (const extra of [{ role: "OWNER" }, { policyText: "Monthly budget -100" }]) {
    assert.equal(
      (
        await add(
          req("/", alice.headers, { name: "Bot", policyText: "Block groceries.", ...extra }),
        )
      ).status,
      400,
    );
  }
});
test("one-time key, fixed policy, scoped receipts and owner history enforce separate boundaries", async () => {
  const { key, agent } = await register();
  const headers = bearer(key);
  assert.equal(agent.role, "EVALUATOR");
  assert.match(key, /^ap_test_[\w-]{43}$/);
  const stored = await db.agent.findUniqueOrThrow({ where: { id: agent.id } });
  assert.equal(stored.ownerId, alice.id);
  assert.equal(stored.keyDigest, keyDigest(key));
  const listing = await (await list(req("/", alice.headers))).text();
  assert.ok(!listing.includes(key) && !listing.includes("keyDigest"));
  assert.deepEqual((await (await list(req("/", bob.headers))).json()).agents, []);
  for (const route of [list, add, change, history, me, order]) {
    assert.equal((await route(req("/", headers, { transaction }))).status, 403);
  }
  for (const field of ["policyText", "monthlySpend", "humanApproved"]) {
    assert.equal((await evaluate(req("/", headers, { transaction, [field]: 0 }))).status, 403);
  }
  assert.equal(
    (await evaluate(req("/", { ...headers, ...alice.headers }, { transaction }))).status,
    401,
  );
  const result = await (
    await evaluate(
      req("/", headers, { transaction, ownerId: bob.id, agentId: null, role: "OWNER" }),
    )
  ).json();
  assert.equal(result.decision, "BLOCK");
  const id = result.receipt.id;
  const path = "/api/audit?id=" + id;
  const other = await register();
  for (const same of [alice.headers, headers])
    assert.equal((await audit(req(path, same))).status, 200);
  for (const foreign of [bob.headers, bearer(other.key)])
    assert.equal((await audit(req(path, foreign))).status, 404);
  const { records } = await (await history(req("/", alice.headers))).json();
  assert.equal(records[0].agent.id, agent.id);
  assert.equal(records[0].amountPaise, "128000");
  assert.deepEqual(
    (await (await history(req("/?ownerId=" + alice.id, bob.headers))).json()).records,
    [],
  );
  assert.equal((await history(req("/?cursor=" + id, bob.headers))).status, 400);
  await assert.rejects(db.decisionRecord.update({ where: { id }, data: { ownerId: bob.id } }), {
    code: "P2003",
  });
  await assert.rejects(db.decisionRecord.update({ where: { id }, data: { approvalSignal: true } }));
});
test("only the owner can rotate or permanently revoke a key", async () => {
  const { agent, key } = await register();
  const patch = (owner: Owner, action: string) =>
    change(req("/", owner.headers, { id: agent.id, action }, "PATCH"));
  for (const action of ["rotate", "revoke"]) assert.equal((await patch(bob, action)).status, 404);
  const check = async (key: string) =>
    (await evaluate(req("/", bearer(key), { transaction }))).status;
  assert.equal(await check(key), 200);
  const replacement = (await (await patch(alice, "rotate")).json()).key;
  assert.equal(await check(key), 401);
  assert.equal(await check(replacement), 200);
  assert.equal((await patch(alice, "revoke")).status, 200);
  assert.equal(await check(replacement), 401);
  assert.equal((await patch(alice, "rotate")).status, 404);
  assert.equal((await db.agent.findUniqueOrThrow({ where: { id: agent.id } })).keyDigest, null);
});
test("test operators can request allowed orders but cannot approve a review", async (t) => {
  process.env.RAZORPAY_KEY_ID = "rzp_test_fixture";
  process.env.RAZORPAY_KEY_SECRET = "fixture";
  const provider = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ id: "order_" + crypto.randomUUID(), currency: "INR", amount: 128000 }),
  );
  const { key } = await register({
    role: "TEST_OPERATOR",
    policyText: "Electronics require approval.",
  });
  const review = { transaction: { ...transaction, category: "electronics" } };
  for (const body of [review, { ...review, humanApproved: true }])
    assert.equal((await order(req("/", bearer(key), body))).status, 403);
  assert.equal(provider.mock.callCount(), 0);
  assert.equal((await order(req("/", bearer(key), { transaction }))).status, 200);
  assert.equal(provider.mock.callCount(), 1);
});
test("history pagination keeps ties stable and excludes ownerless inserts", async () => {
  const policy = await db.spendingPolicy.create({
    data: {
      name: "Page test",
      ownerId: bob.id,
      versions: { create: { number: 1, policyText: "Block groceries.", rules: {} } },
    },
    include: { versions: true },
  });
  const data = {
    policyVersionId: policy.versions[0].id,
    source: "PREVIEW" as const,
    verdict: "BLOCK" as const,
    requestedReview: false,
    approvalSignal: false,
    policy: {},
    checks: [],
  };
  await assert.rejects(db.decisionRecord.create({ data }));
  await db.decisionRecord.createMany({
    data: Array.from({ length: 21 }, () => ({ ...data, ownerId: bob.id })),
  });
  const page = async (path: string) => (await history(req(path, bob.headers))).json();
  const first = await page("/");
  const second = await page("/?cursor=" + first.nextCursor);
  assert.equal(first.records.length, 20);
  assert.equal(second.records.length, 1);
  assert.equal(second.nextCursor, null);
  assert.equal(new Set([...first.records, ...second.records].map((r) => r.id)).size, 21);
});
test("expired sessions cannot access history", async () => {
  await db.session.updateMany({ where: { userId: bob.id }, data: { expiresAt: new Date(0) } });
  assert.equal((await history(req("/", bob.headers))).status, 401);
});
