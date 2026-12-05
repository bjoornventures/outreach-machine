import { isAuthed } from "@/lib/auth";
import { runEditingJob } from "@/lib/content/editing/run-editing-job";
import { downloadDriveFile } from "@/lib/onboarding/google-drive";
import fs from "fs";
import path from "path";
import { HOME } from "@/lib/runtime";

export const runtime = "nodejs";

// Where selected clips are staged before editing. LOCAL scratch (APFS) on purpose: local
// picks are symlinked here (instant, no 4K copy) and Drive picks are downloaded here. The
// footage drive is FAT32 and can't hold symlinks, so we never stage onto it.
const STAGING_BASE = `${HOME}/Documents/Claude/video-projects/_edit-staging`;

// One edit at a time — the run keeps going server-side (detached claude) regardless of the client.
let editRunning = false;

interface ClipInput { source: "local" | "drive"; path?: string; fileId?: string; name: string }

function safeName(name: string): string {
  return name.replace(/[/\\]/g, "_").replace(/[^\w.\- ]/g, "").trim() || "clip.mov";
}

export async function POST(req: Request) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });

  let clientName = "Adam Bjöörn";
  let clips: ClipInput[] = [];
  try {
    const body = await req.json() as { client_name?: string; clips?: ClipInput[] };
    clientName = body.client_name ?? "Adam Bjöörn";
    clips = Array.isArray(body.clips) ? body.clips : [];
  } catch {}

  const encoder = new TextEncoder();
  const send = (type: string, text: string) => encoder.encode(`data: ${JSON.stringify({ type, text })}\n\n`);
  const sse = (s: ReadableStream) => new Response(s, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" } });
  const oneShot = (type: string, text: string) =>
    sse(new ReadableStream({ start(c) { c.enqueue(send(type, text)); c.enqueue(send("done", "")); c.close(); } }));

  if (clips.length === 0) return oneShot("error", "No clips selected.");
  if (editRunning) return oneShot("error", "An edit is already running — wait for it to finish.");
  editRunning = true;

  const stream = new ReadableStream({
    async start(controller) {
      // Once the browser navigates away the stream is cancelled and enqueue throws
      // ("Controller is already closed") — as an uncaughtException from these async
      // callbacks, which crashes into the dev server. Swallow it so the edit RUNS TO
      // COMPLETION regardless of the client, like every other SSE route here.
      const safe = (chunk: Uint8Array) => { try { controller.enqueue(chunk); } catch {} };
      try {
        // ── Stage selected clips into a fresh local folder ───────────
        const stamp = `${new Date().toISOString().slice(0, 10)}_${Date.now().toString().slice(-6)}`;
        const stageDir = path.join(STAGING_BASE, stamp);
        fs.mkdirSync(stageDir, { recursive: true });
        safe(send("phase", `📁  Staging ${clips.length} clip${clips.length > 1 ? "s" : ""}…`));

        let staged = 0;
        for (const clip of clips) {
          const base = safeName(clip.name);
          let dest = path.join(stageDir, base);
          let n = 1;
          while (fs.existsSync(dest)) {
            const ext = path.extname(base);
            dest = path.join(stageDir, `${base.slice(0, base.length - ext.length)}_${n}${ext}`); n++;
          }
          if (clip.source === "local" && clip.path) {
            if (!fs.existsSync(clip.path)) { safe(send("output", `⚠ missing, skipped: ${clip.path}\n`)); continue; }
            fs.symlinkSync(clip.path, dest); // APFS scratch → symlink is fine
            staged++;
          } else if (clip.source === "drive" && clip.fileId) {
            safe(send("phase", `⬇️   Downloading from Drive: ${clip.name}…`));
            await downloadDriveFile(clip.fileId, dest);
            staged++;
          }
        }
        if (staged === 0) { safe(send("error", "None of the selected clips could be staged.")); safe(send("done", "")); try { controller.close(); } catch {} return; }
        safe(send("phase", `✓  ${staged} clip${staged > 1 ? "s" : ""} staged`));

        // ── Launch the shared editing engine (clips mode) ────────────
        safe(send("phase", `✂️   Editing ${staged} clip${staged > 1 ? "s" : ""}…`));
        const result = await runEditingJob(
          { mode: "clips", clientName, prompt: `/video-editing\nMode: clips\nClient: ${clientName}\nClips folder: ${stageDir}` },
          { phase: t => safe(send("phase", t)), output: t => safe(send("output", t)) },
        );
        safe(send("phase", result.complete
          ? "✓  Editing complete — Remotion Studio launching, check In Progress"
          : "Editing is still running in the background — it'll appear in In Progress when ready"));
        if (result.brollReviewCount > 0) safe(send("broll-review", String(result.brollReviewCount)));
        safe(send("done", stageDir));
      } catch (e) {
        safe(send("error", String(e)));
      } finally {
        editRunning = false;
        try { controller.close(); } catch {}
      }
    },
  });
  return sse(stream);
}
