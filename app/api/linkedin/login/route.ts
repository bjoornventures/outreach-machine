import { route, ok, fail } from "@/lib/api";
import { spawn } from "child_process";
import { HOME } from "@/lib/runtime";

export const runtime = "nodejs";

const UV = `${HOME}/.local/bin/uv`;
const FORK = `${HOME}/Documents/Claude/linkedin-mcp-server-fork`;

// POST /api/linkedin/login — open a REAL (headful) LinkedIn login window so Adam can sign in when
// the MCP session has expired. The dashboard's normal MCP calls run headless (spawned by claude -p),
// so their login prompt can never be shown — this launches the fork's `--login` flow detached, so a
// browser opens on the Mac and stays open after this request returns. Signing in saves the session
// to the persistent profile (~/.linkedin-mcp) that every subsequent MCP call reuses.
//
// ⚠️ Only ONE process can open the LinkedIn Chromium profile at a time, so run this when nothing is
// actively sending (if you're logged out, sends are failing anyway).
export const POST = route(async () => {
  try {
    const child = spawn(UV, ["run", "--directory", FORK, "linkedin-mcp-server", "--login"], {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, UV_HTTP_TIMEOUT: "300" },
    });
    child.unref();
    return ok({
      started: true,
      message: "A LinkedIn login window should open within ~10s. Sign in (approve on your phone / solve any captcha), then close the window. Do this while nothing is sending.",
    });
  } catch (e) {
    return fail(e instanceof Error ? e.message : "couldn't start the login window", 500);
  }
});
