import { randomBytes } from "node:crypto";
import { readFileSync, existsSync, appendFileSync } from "node:fs";
import { parse } from "dotenv";

const env = { ...process.env };
for (const file of [".env", ".env.local"]) {
  if (existsSync(file)) Object.assign(env, parse(readFileSync(file)));
}
const lines = [];
if (!env.BETTER_AUTH_SECRET)
  lines.push("BETTER_AUTH_SECRET=" + randomBytes(48).toString("base64url"));
if (!env.BETTER_AUTH_URL) lines.push("BETTER_AUTH_URL=http://localhost:3000");
if (lines.length) appendFileSync(".env.local", "\n" + lines.join("\n") + "\n", { mode: 0o600 });
console.log(
  lines.length
    ? "Added missing local auth settings. Restart Next.js."
    : "Auth settings already present.",
);
