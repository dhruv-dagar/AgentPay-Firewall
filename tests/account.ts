import "dotenv/config";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { POST as authenticate } from "../app/api/auth/[...all]/route";
import { GET as me } from "../app/api/me/route";
import { requireDb } from "../lib/database";

export const origin = "http://localhost:3000";
process.env.BETTER_AUTH_URL = origin;
process.env.BETTER_AUTH_SECRET = randomBytes(48).toString("hex");
delete process.env.OLLAMA_URL;
delete process.env.RAZORPAY_KEY_ID;
delete process.env.RAZORPAY_KEY_SECRET;
export function req(
  path: string,
  headers: Record<string, string>,
  body?: object,
  method = body ? "POST" : "GET",
) {
  return new Request(origin + path, {
    method,
    headers: { origin, "content-type": "application/json", ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
}
export function cookieOf(response: Response) {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}
const ids: string[] = [];
export async function signup() {
  const details = {
    name: "Test Owner",
    email: randomUUID() + "@example.com",
    password: randomBytes(20).toString("hex"),
  };
  const res = await authenticate(req("/api/auth/sign-up/email", {}, details));
  assert.deepEqual(await res.json(), { success: true });
  const cookie = cookieOf(res);
  assert.ok(cookie);
  const user = (await (await me(req("/api/me", { cookie }))).json()).user;
  assert.equal(user.role, "OWNER");
  ids.push(user.ownerId);
  return { id: user.ownerId, headers: { cookie }, details };
}
export async function cleanup() {
  const db = requireDb();
  const ownerId = { in: ids };
  try {
    await db.$transaction([
      db.orderAttempt.deleteMany({ where: { decision: { ownerId } } }),
      db.decisionRecord.deleteMany({ where: { ownerId } }),
      db.agent.deleteMany({ where: { ownerId } }),
      db.spendingPolicy.deleteMany({ where: { ownerId } }),
      db.user.deleteMany({ where: { id: ownerId } }),
    ]);
  } finally {
    await db.$disconnect();
  }
}
