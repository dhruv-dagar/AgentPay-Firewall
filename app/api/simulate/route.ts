import { protect } from "@/lib/access";
import { NextResponse } from "next/server";
import { runSimulation } from "../../../lib/simulation";

export const POST = protect("manage", async (req) => {
  try {
    const b = await req.json();
    return NextResponse.json(runSimulation(String(b.policyText || ""), b.globalLimit));
  } catch (e: any) {
    return NextResponse.json(
      { success: false, error: e?.message || "Simulation failed." },
      { status: 400 },
    );
  }
});
