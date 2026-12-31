export function reason(e: unknown) {
  return e instanceof Error ? e.message : "Request failed.";
}
export async function api(path: string, body?: object, method = body ? "POST" : "GET") {
  const res = await fetch("/api/" + path, {
    method,
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && !path.startsWith("auth/"))
    window.dispatchEvent(new Event("session-ended"));
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed.");
  return data;
}
