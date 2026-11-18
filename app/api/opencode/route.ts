import { NextResponse } from "next/server";

import { openCodeHealth } from "@/lib/server/opencode";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const health = await openCodeHealth();
  return NextResponse.json(health, { status: health.ok ? 200 : 503 });
}
