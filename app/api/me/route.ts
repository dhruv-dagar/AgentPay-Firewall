import { protect } from "@/lib/access";

export const GET = protect("manage", async (_req, owner) => Response.json({ user: owner }));
