import { protect, validId } from "@/lib/access";
import { NextResponse } from "next/server";
import { findReceipt } from "../../../lib/decisions";

export const dynamic = "force-dynamic";

// Only server-side evaluation and order handlers write records.
export const GET = protect("receipt", async (req, actor) => {
  const id = new URL(req.url).searchParams.get("id");
  if (!id || !validId.test(id))
    return NextResponse.json({ error: "A receipt UUID is required." }, { status: 400 });
  try {
    const receipt = await findReceipt(id, actor);
    if (!receipt) return NextResponse.json({ error: "Receipt not found." }, { status: 404 });
    return NextResponse.json({ receipt }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "Receipt storage unavailable." }, { status: 503 });
  }
});
