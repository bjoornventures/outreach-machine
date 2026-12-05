import { NextResponse } from "next/server";
import { clearSessionCookie } from "@/lib/auth";

export const runtime = "nodejs";

/** Sign out: drop the session cookie. The sidebar footer calls this, then goes to /login. */
export async function POST() {
  await clearSessionCookie();
  return NextResponse.json({ ok: true });
}
