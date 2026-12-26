import { NextResponse } from "next/server";
import { findReceipt } from "../../../lib/decisions";

export const dynamic = "force-dynamic";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

// Only server-side evaluation and order handlers write records.
export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id");
  if (!id || !uuid.test(id))
    return NextResponse.json({ error: "A receipt UUID is required." }, { status: 400 });
  try {
    const receipt = await findReceipt(id);
    if (!receipt) return NextResponse.json({ error: "Receipt not found." }, { status: 404 });
    return NextResponse.json({ receipt }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "Receipt storage unavailable." }, { status: 503 });
  }
}
