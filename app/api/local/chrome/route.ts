import { NextResponse } from "next/server";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Open a chat in the RIGHT Chrome profile (30 Oct 2026). Adam: "I need to be sending from the right account … when I
// click on the Instagram link, it opens for the Chrome profile where I have my personal brand." A web page cannot choose
// a Chrome profile; the Mac can: `open -na "Google Chrome" --args --profile-directory=<dir> <url>`.
//
// Worker only (proxy.ts). The hub page (hosted or on the Mac) calls http://127.0.0.1:3007/api/local/chrome straight
// from the browser, so the session cookie does not come along; instead the door is narrow: only the hub's own origins,
// only chat and mail hosts, only a profile that exists in Chrome's Local State.

export const runtime = "nodejs";

const ORIGINS = new Set(["https://hub.yourbrand.example", "http://localhost:3007", "http://127.0.0.1:3007"]);
const HOSTS = /^(ig\.me|(www\.)?instagram\.com|m\.me|(www\.|m\.|web\.)?facebook\.com|wa\.me|web\.whatsapp\.com|api\.whatsapp\.com|(www\.)?linkedin\.com|mail\.google\.com|(www\.)?(x|twitter)\.com|(www\.)?skool\.com|(www\.)?discord\.(gg|com)|[\w-]+\.circle\.so|t\.me|(www\.)?whop\.com)$/i;
const LOCAL_STATE = path.join(os.homedir(), "Library", "Application Support", "Google", "Chrome", "Local State");

function profiles(): { dir: string; name: string; user: string }[] {
  try {
    const d = JSON.parse(fs.readFileSync(LOCAL_STATE, "utf8")) as { profile?: { info_cache?: Record<string, { name?: string; user_name?: string }> } };
    return Object.entries(d.profile?.info_cache ?? {}).map(([dir, v]) => ({ dir, name: v.name ?? dir, user: v.user_name ?? "" }));
  } catch { return []; }
}

function headers(req: Request): Record<string, string> {
  const o = req.headers.get("origin");
  return o && ORIGINS.has(o) ? {
    "Access-Control-Allow-Origin": o, "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Private-Network": "true", Vary: "Origin",
  } : {};
}

const allowed = (req: Request) => { const o = req.headers.get("origin"); return !o || ORIGINS.has(o); };

export function OPTIONS(req: Request) {
  return new NextResponse(null, { status: 204, headers: headers(req) });
}

/** GET → the Chrome profiles on this Mac (for the Process page's per-channel pick). */
export function GET(req: Request) {
  if (!allowed(req)) return NextResponse.json({ error: "origin" }, { status: 403 });
  return NextResponse.json({ profiles: profiles() }, { headers: headers(req) });
}

/** POST { url, profile } → the url opens in that Chrome profile. */
export async function POST(req: Request) {
  if (!allowed(req)) return NextResponse.json({ error: "origin" }, { status: 403 });
  const b = (await req.json().catch(() => null)) as { url?: string; profile?: string } | null;
  let host = "";
  try { const u = new URL(String(b?.url ?? "")); host = u.protocol === "https:" ? u.hostname : ""; } catch { /* not a url */ }
  if (!HOSTS.test(host)) return NextResponse.json({ error: "only chat and mail links" }, { status: 400, headers: headers(req) });
  if (!profiles().some((p) => p.dir === b?.profile)) return NextResponse.json({ error: "no such Chrome profile" }, { status: 400, headers: headers(req) });
  spawn("open", ["-na", "Google Chrome", "--args", `--profile-directory=${b!.profile}`, b!.url!], { detached: true, stdio: "ignore" }).unref();
  return NextResponse.json({ opened: true }, { headers: headers(req) });
}
