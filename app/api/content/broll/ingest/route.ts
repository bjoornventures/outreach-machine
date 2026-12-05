import { isAuthed } from "@/lib/auth";
import { spawn } from "child_process";
import { workspaceEnv } from "@/lib/workspace-secrets";
import { HOME } from "@/lib/runtime";

export const runtime = "nodejs";

const INGEST_SCRIPT = `${HOME}/Documents/Claude/scripts/video_ingest.py`;
// LEGACY path, still passed for an older checkout that has the file. The keys themselves now
// come from the Keychain via workspaceEnv() below — see lib/workspace-secrets.ts.
const ENV_FILE = `${HOME}/Documents/Claude/.env.api`;

// Pull new B-roll from the iCloud B-Roll folder onto the drive's _new-raw (b-roll lane only —
// talking-head is picked manually in the Editing tab now). After this, the existing curate flow
// (Add clips / AI tag → trim → approve) takes over.
let ingestRunning = false;

export async function POST() {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });

  const encoder = new TextEncoder();
  const send = (type: string, text: string) => encoder.encode(`data: ${JSON.stringify({ type, text })}\n\n`);
  const sse = (s: ReadableStream) => new Response(s, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" } });

  if (ingestRunning) {
    return sse(new ReadableStream({ start(c) { c.enqueue(send("error", "A b-roll ingest is already running.")); c.enqueue(send("done", "")); c.close(); } }));
  }
  ingestRunning = true;

  const stream = new ReadableStream({
    start(controller) {
      // If the browser navigates away the stream is cancelled and enqueue throws from
      // these child-process callbacks — an uncaughtException that crashes into the dev
      // server. Swallow it; the ingest itself keeps running to completion.
      const safe = (chunk: Uint8Array) => { try { controller.enqueue(chunk); } catch {} };
      safe(send("phase", "📥  Ingesting new b-roll from iCloud…"));
      const child = spawn("python3", [INGEST_SCRIPT, "ingest", "--apply", "--lane", "b-roll"], {
        cwd: `${HOME}/Documents/Claude`,
        env: { ...process.env, ...workspaceEnv(), ENV_FILE },
      });
      child.stdout.on("data", d => safe(send("output", d.toString())));
      child.stderr.on("data", d => safe(send("output", d.toString())));
      child.on("close", code => {
        safe(send(code === 0 || code === null ? "phase" : "error",
          code === 0 || code === null ? "✓  Done — new clips are in _new-raw, ready to curate below." : `Ingest exited with code ${code}`));
        safe(send("done", ""));
        ingestRunning = false;
        try { controller.close(); } catch {}
      });
      child.on("error", e => {
        safe(send("error", String(e)));
        safe(send("done", ""));
        ingestRunning = false;
        try { controller.close(); } catch {}
      });
    },
  });
  return sse(stream);
}
