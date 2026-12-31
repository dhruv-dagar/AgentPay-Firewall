import { GET as policies, POST as publish, PATCH as revise } from "../app/api/policies/route";
import { POST as security } from "../app/api/security-test/route";
import { POST as whatif } from "../app/api/whatif/route";
import { POST as simulate } from "../app/api/simulate/route";
import { GET as me } from "../app/api/me/route";
import { GET as history } from "../app/api/history/route";
import { GET as agents, POST as create, PATCH as change } from "../app/api/agents/route";
import { GET as lookup } from "../app/api/audit/route";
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
  return new Request("http://localhost", {
    method: "POST",
    headers: { authorization: "Bearer ap_test_" + "x".repeat(43) },
    body: JSON.stringify(body),
  });
}

test("anonymous users cannot access decisions, history, management or simulations", async () => {
  for (const route of [
    preview,
    order,
    interpret,
    lookup,
    agents,
    create,
    change,
    history,
    me,
    simulate,
    whatif,
    security,
    policies,
    publish,
    revise,
  ]) {
    const res = await route(
      new Request("http://localhost/", { method: "POST", body: JSON.stringify({ transaction }) }),
    );
    assert.equal(res.status, 401);
    assert.match(res.headers.get("cache-control")!, /no-store/);
  }
});
test("a malformed key never becomes a session or a database request", async () => {
  for (const authorization of ["Basic invalid", "Bearer short", "Bearer ap_test_wrong"]) {
    assert.equal(
      (
        await preview(
          new Request("http://localhost/", { headers: { authorization, cookie: "untrusted" } }),
        )
      ).status,
      401,
    );
  }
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
