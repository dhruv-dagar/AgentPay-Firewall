import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";

const shared = globalThis as typeof globalThis & { agentPayDb?: PrismaClient };

// Reuse one small connection pool per Node process across hot reloads.
// Authenticated API routes require PostgreSQL. The browser demo never calls this client.
export function database() {
  const connectionString = process.env.DATABASE_URL;
  if (connectionString === undefined) return null;
  if (!/^postgres(ql)?:\/\//.test(connectionString)) {
    throw new Error("Expected a PostgreSQL connection string.");
  }
  return (shared.agentPayDb ??= new PrismaClient({
    adapter: new PrismaPg({ connectionString, max: 5, connectionTimeoutMillis: 3000 }),
  }));
}

export function requireDb() {
  const db = database();
  if (!db) throw new Error("Database unavailable.");
  return db;
}
