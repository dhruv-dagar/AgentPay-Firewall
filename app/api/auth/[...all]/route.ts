import { auth } from "@/lib/auth";
import { problem, sameOrigin } from "@/lib/access";

// Expose only the flows the dashboard uses. Keep session tokens out of JSON.
export async function POST(req: Request) {
  const path = new URL(req.url).pathname;
  const signup = path === "/api/auth/sign-up/email";
  const logout = path === "/api/auth/sign-out";
  if (!signup && !logout && path !== "/api/auth/sign-in/email")
    return problem(404, "Unknown auth action.");
  try {
    if (!sameOrigin(req) || req.headers.has("authorization"))
      return problem(403, "Use the dashboard origin.");
    const body = await req.json().catch(() => null);
    if (
      !logout &&
      (typeof body?.email !== "string" ||
        body.email.length > 254 ||
        typeof body.password !== "string" ||
        body.password.length > 128 ||
        (signup &&
          (typeof body.name !== "string" ||
            !body.name.trim() ||
            body.name.length > 64 ||
            body.password.length < 12)))
    ) {
      return problem(400, "Enter a valid email, name and password of 12–128 characters.");
    }
    const payload = logout
      ? {}
      : {
          email: body.email.trim().toLowerCase(),
          password: body.password,
          ...(signup ? { name: body.name.trim() } : {}),
        };
    const headers = new Headers(req.headers);
    headers.delete("content-length");
    headers.set("content-type", "application/json");
    const response = await auth().handler(
      new Request(req.url, { method: "POST", headers, body: JSON.stringify(payload) }),
    );
    if (!response.ok) {
      if (response.status === 429) return problem(429, "Please wait before trying again.");
      if (response.status >= 500) return problem(503, "Authentication service unavailable.");
      return problem(
        response.status,
        signup
          ? "Could not create this account. Check your details or sign in."
          : "Check your email and password.",
      );
    }
    const result = Response.json(
      { success: true },
      { headers: { "Cache-Control": "private, no-store" } },
    );
    for (const cookie of response.headers.getSetCookie())
      result.headers.append("set-cookie", cookie);
    return result;
  } catch {
    return problem(
      503,
      "Authentication unavailable. Check PostgreSQL, migrations and npm run auth:setup.",
    );
  }
}
