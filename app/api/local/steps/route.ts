import { NextResponse } from "next/server";
import { drainStepOrders } from "@/lib/worker/person-jobs";

// The Loom link was just saved, maybe on the hosted hub: the Mac starts on the steps now instead of at its 5-minute tick (5 Nov 2026). Called from the browser, so no session
// cookie comes along, as with /api/local/chrome. The door is narrow: the hub's own origins, and all it does is run what is already queued. Worker only (proxy.ts).

export const runtime = "nodejs";

const ORIGINS = new Set(["https://hub.yourbrand.example", "http://localhost:3007", "http://127.0.0.1:3007"]);

function headers(req: Request): Record<string, string> {
  const o = req.headers.get("origin");
  return o && ORIGINS.has(o) ? {
    "Access-Control-Allow-Origin": o, "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Private-Network": "true", Vary: "Origin",
  } : {};
}

export function OPTIONS(req: Request) {
  return new NextResponse(null, { status: 204, headers: headers(req) });
}

export function POST(req: Request) {
  const o = req.headers.get("origin");
  if (o && !ORIGINS.has(o)) return NextResponse.json({ error: "origin" }, { status: 403 });
  void drainStepOrders().catch(() => {});
  return NextResponse.json({ started: true }, { headers: headers(req) });
}
