import { createHash } from "node:crypto";
import { auth, appOrigin } from "./auth";
import { requireDb } from "./database";
import type { AgentRole } from "../generated/prisma/client";

export type Actor =
  | { role: "OWNER"; ownerId: string; agentId: null; email: string; name: string }
  | { role: AgentRole; ownerId: string; agentId: string; digest: string };

type Action = "manage" | "evaluate" | "order" | "receipt";
const permissions: Record<Actor["role"], readonly Action[]> = {
  OWNER: ["manage", "evaluate", "order", "receipt"],
  EVALUATOR: ["evaluate", "receipt"],
  TEST_OPERATOR: ["evaluate", "receipt", "order"],
};

export function problem(status: number, error: string) {
  return Response.json(
    { success: false, error },
    { status, headers: { "Cache-Control": "private, no-store" } },
  );
}

export function keyDigest(key: string) {
  return createHash("sha256").update(key).digest("hex");
}

export function sameOrigin(req: Request) {
  return req.headers.get("origin") === appOrigin();
}

async function identify(req: Request): Promise<Actor | null> {
  const bearer = req.headers.get("authorization");
  if (bearer !== null) {
    // Never fall back to a browser session when an agent credential is present.
    const key = /^Bearer (ap_test_[A-Za-z0-9_-]{43})$/.exec(bearer)?.[1];
    if (!key || req.headers.has("cookie")) return null;
    const agent = await requireDb().agent.findUnique({
      where: { keyDigest: keyDigest(key), revokedAt: null },
      select: { id: true, ownerId: true, role: true },
    });
    return (
      agent && {
        role: agent.role,
        ownerId: agent.ownerId,
        agentId: agent.id,
        digest: keyDigest(key),
      }
    );
  }
  if (!req.headers.has("cookie")) return null;
  const session = await auth().api.getSession({ headers: req.headers });
  if (!session) return null;
  const { id, name, email } = session.user;
  return { role: "OWNER", ownerId: id, agentId: null, name, email };
}

export function protect(action: Action, handle: (req: Request, actor: Actor) => Promise<Response>) {
  return async function route(req: Request): Promise<Response> {
    try {
      const actor = await identify(req);
      if (!actor) return problem(401, "Sign in or supply a valid agent key.");
      if (!permissions[actor.role].includes(action))
        return problem(403, "This role cannot perform that action.");
      if (req.method !== "GET" && actor.role === "OWNER" && !sameOrigin(req))
        return problem(403, "Unexpected request origin.");
      const response = await handle(req, actor);
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    } catch {
      return problem(503, "Service unavailable. Check the database and authentication settings.");
    }
  };
}

export const validId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
