import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { uploadPathToZernio, publishPost } from "@/lib/content/zernio";
import { getClient } from "@/lib/content/clients";
import { runAgent } from "@/lib/content/agent/runner";
import { startRun, finishRun } from "@/lib/content/agent/runs";
import fs from "fs";
import os from "os";
import path from "path";
import { spawn } from "child_process";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

function extractBlock(out: string, tag: string): string {
  const m = out.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "i"));
  return (m ? m[1] : "").trim();
}

// Fast cloud transcription (Groq Whisper) of a LOCAL video file — ~1 min for a 17-min video,
// vs faster-whisper-on-CPU which takes well over an hour. Returns a timestamped transcript
// ([M:SS] text per segment) so the description skill can build chapters. Throws on failure.
async function transcribeWithGroq(videoPath: string): Promise<string> {
  const script = path.join(os.homedir(), ".claude/lib/video_kit/scripts/extract_transcript.py");
  const outFile = path.join(os.tmpdir(), `bv-transcript-${Date.now()}.json`);
  // Two-part environment gotcha on this machine:
  //  - ffmpeg lives ONLY in ~/miniconda3/bin (must be on PATH), but
  //  - the `groq`/`faster_whisper` packages are ONLY in /usr/bin/python3 (system Python),
  //    NOT miniconda's python. So we pin the interpreter to /usr/bin/python3 explicitly and
  //    add miniconda to PATH purely so the script's shutil.which("ffmpeg") resolves.
  const env = { ...process.env, PATH: `${os.homedir()}/miniconda3/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH ?? ""}` };
  await new Promise<void>((resolve, reject) => {
    let stderr = "";
    const p = spawn("/usr/bin/python3", [script, videoPath, "--out", outFile], { stdio: ["ignore", "ignore", "pipe"], env });
    p.stderr.on("data", d => { stderr += d.toString(); });
    p.on("error", reject);
    p.on("close", code => code === 0 ? resolve()
      : reject(new Error(`transcription failed (exit ${code}): ${stderr.trim().split("\n").slice(-1)[0] || "unknown"}`)));
  });
  const json = JSON.parse(fs.readFileSync(outFile, "utf8")) as { segments?: Array<{ start: number; text: string }> };
  try { fs.unlinkSync(outFile); } catch {}
  const ts = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  return (json.segments ?? []).map(s => `[${ts(s.start)}] ${s.text.trim()}`).join("\n").trim();
}

interface Body {
  videoPath?: string; videoUrl?: string; thumbnailPath?: string; thumbUrl?: string;
  title: string; description?: string; tags?: string; ctaLine?: string;
  scheduledAt?: string | null; accountId: string; clientName: string;
}

// Server-side publish: the browser stashes the file locally (fast), then THIS does the slow
// Zernio upload + scheduling + auto-describe. Runs in the local server process, so it keeps
// going even when the browser tab is backgrounded/suspended — only stops if the Mac sleeps.
export async function POST(req: Request) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });
  const body = await req.json() as Body;

  const enc = new TextEncoder();
  const send = (o: unknown) => enc.encode(`data: ${JSON.stringify(o)}\n\n`);

  const stream = new ReadableStream({
    async start(controller) {
      // Swallow enqueue errors so the work RUNS TO COMPLETION even if the browser disconnects
      const safe = (c: Uint8Array) => { try { controller.enqueue(c); } catch {} };
      const emit = (o: unknown) => safe(send(o));
      let runId: string | null = null;
      let postId: string | undefined;
      try {
        if (!body.videoPath && !/^https?:\/\//i.test(body.videoUrl ?? "")) throw new Error("no video to upload");
        runId = await startRun("youtube-publish", body.accountId, { title: body.title });
        const schedISO = body.scheduledAt ? new Date(body.scheduledAt).toISOString() : null;

        // Create the dashboard row UP FRONT (status "uploading") so a live progress card appears
        // in the queue immediately and SURVIVES navigation — it's DB-backed, not in-memory. We
        // write the live phase/% into captions._phase / captions._pct as the job advances.
        // status "publishing" = the in-flight state (DB allows ready/scheduled/posted/publishing/failed,
        // not "uploading"). The live detail ("Uploading 34%", "Transcribing…") rides in captions._phase.
        const { data: created, error: insErr } = await supabaseAdmin.from("scheduled_posts").insert({
          account_id: body.accountId, platforms: ["youtube"], status: "publishing", scheduled_at: schedISO,
          captions: { youtube_title: body.title, _phase: "Starting…", _pct: 0 },
        }).select().single();
        if (insErr || !created) throw new Error(`Could not create queue row: ${insErr?.message ?? "no row"}`);
        postId = (created as { id: string }).id;
        emit({ type: "post", postId });

        const setProgress = async (phase: string, pct?: number) => {
          if (!postId) return;
          const { data: cur } = await supabaseAdmin.from("scheduled_posts").select("captions").eq("id", postId).single();
          const caps = (cur as { captions: Record<string, unknown> } | null)?.captions ?? {};
          await supabaseAdmin.from("scheduled_posts").update({ captions: { ...caps, _phase: phase, ...(pct !== undefined ? { _pct: pct } : {}) } }).eq("id", postId);
        };

        // 1. Video → Zernio. If an already-uploaded videoUrl is supplied (re-run), skip the upload.
        let mp4 = body.videoUrl ?? "";
        if (!mp4 && body.videoPath) {
          emit({ type: "phase", text: "Uploading to Zernio…" });
          await setProgress("Uploading to YouTube…", 0);
          let lastPct = -1;
          mp4 = await uploadPathToZernio(body.videoPath, pct => {
            if (pct !== lastPct) { lastPct = pct; emit({ type: "uploadpct", pct }); if (pct % 10 === 0 || pct === 100) void setProgress("Uploading to YouTube…", pct); }
          });
        }
        if (postId && mp4) await supabaseAdmin.from("scheduled_posts").update({ mp4_url: mp4 }).eq("id", postId);

        // 2. Thumbnail
        let thumb = body.thumbUrl ?? "";
        if (!thumb && body.thumbnailPath) { emit({ type: "phase", text: "Uploading thumbnail…" }); thumb = await uploadPathToZernio(body.thumbnailPath); }

        // 3. Generate description + tags (only if left blank). Transcribe the LOCAL file with
        //    fast Groq (~1 min); the skill builds chapters from the timestamps. Must finish
        //    BEFORE we publish, and we refuse to schedule a description-less video.
        let description = body.description ?? "";
        let tags = body.tags ?? "";
        if (!description.trim()) {
          emit({ type: "phase", text: "Transcribing + writing description…" });
          await setProgress("Transcribing + writing description…", 100);
          // Always transcribe with fast Groq — from the local file if we still have it, else from
          // the uploaded URL. Never the slow faster-whisper-on-CPU path. Throws → marked failed.
          const transcribeSource = (body.videoPath && fs.existsSync(body.videoPath)) ? body.videoPath : mp4;
          if (!transcribeSource) throw new Error("Description generation failed: no video to transcribe (local file gone and no uploaded URL).");
          const source = await transcribeWithGroq(transcribeSource);
          if (!source.trim()) throw new Error("Description generation failed: transcription returned no text. The audio may be silent or unreadable.");

          let full = "";
          let agentErr = "";
          for await (const chunk of runAgent({ skill: "youtube-description", clientName: body.clientName, source, videoTitle: body.title, ctaLine: body.ctaLine })) {
            if (chunk.type === "output") full += chunk.text;
            else if (chunk.type === "error") agentErr += chunk.text;
          }
          description = extractBlock(full, "yt_description") || description;
          tags = extractBlock(full, "yt_tags") || tags;
          // Don't let a silent agent failure fall through to the generic message — say what broke.
          if (!description.trim()) {
            const detail = agentErr.trim() ? `agent error: ${agentErr.trim().slice(0, 300)}`
              : full.trim() ? `no <yt_description> in output: ${full.trim().slice(0, 200)}`
              : "agent produced no output at all (check claude CLI auth / PATH on the dev server)";
            throw new Error(`Description generation failed — ${detail}`);
          }
        }
        // The skill is told to use the CTA verbatim, but the LLM sometimes still emits a
        // placeholder like "[your Instagram link]". Force it deterministically: swap any bracketed
        // link/social placeholder for the real CTA, or drop the line if there's no CTA.
        if (description) {
          const cta = (body.ctaLine ?? "").trim();
          const placeholder = /\[[^\]]*\b(?:link|instagram|handle|url|@?handle|profile)\b[^\]]*\]/gi;
          description = cta
            ? description.replace(placeholder, cta)
            : description.replace(new RegExp(`^.*${placeholder.source}.*$\\n?`, "gim"), "");
        }
        if (!description.trim()) throw new Error("Description generation failed — not scheduling a video without a description. Please retry.");

        // 4. Actually publish/schedule to YouTube via Zernio.
        emit({ type: "phase", text: body.scheduledAt ? "Scheduling on YouTube…" : "Publishing to YouTube…" });
        await setProgress(body.scheduledAt ? "Scheduling on YouTube…" : "Publishing to YouTube…", 100);
        if (postId) await supabaseAdmin.from("scheduled_posts").update({ status: "publishing" }).eq("id", postId);
        const client = await getClient(body.accountId);
        if (!client?.zernio_social_set_id) throw new Error("Client has no Zernio profile configured");
        const result = await publishPost({
          postId: postId ?? body.accountId,
          mp4Url: mp4,
          socialSetId: client.zernio_social_set_id,
          platforms: ["youtube"],
          captionsByPlatform: { youtube: { body: description, hashtags: [] } },
          youtubeTitle: body.title,
          youtubeTags: tags || undefined,
          youtubeThumbnailUrl: thumb || undefined,
          scheduledAt: body.scheduledAt ? new Date(body.scheduledAt) : undefined,
        });

        // 5. Finalize — drop the transient _phase/_pct, store the real captions.
        if (postId) {
          await supabaseAdmin.from("scheduled_posts").update({
            status: result.scheduled ? "scheduled" : "posted",
            zernio_post_ids: result.zernioPostIds,
            posted_at: result.scheduled ? null : new Date().toISOString(),
            mp4_url: mp4,
            captions: { youtube: description, youtube_title: body.title, youtube_tags: tags, youtube_thumbnail: thumb },
          }).eq("id", postId);
        }

        await finishRun(runId, "done", body.scheduledAt ? "Scheduled on YouTube" : "Published to YouTube");
        try { if (body.videoPath) fs.unlinkSync(body.videoPath); } catch {}
        try { if (body.thumbnailPath) fs.unlinkSync(body.thumbnailPath); } catch {}
        emit({ type: "done" });
      } catch (e) {
        // The row already exists (created up front) — mark it failed so the card shows Retry,
        // dropping the transient progress marker.
        if (postId) { try {
          const { data: cur } = await supabaseAdmin.from("scheduled_posts").select("captions").eq("id", postId).single();
          const caps = (cur as { captions: Record<string, unknown> } | null)?.captions ?? {};
          delete caps._pct; delete caps._phase;
          await supabaseAdmin.from("scheduled_posts").update({ status: "failed", failure_reason: String(e).slice(0, 300), captions: caps }).eq("id", postId);
        } catch {} }
        await finishRun(runId, "error", undefined, String(e));
        emit({ type: "error", message: String(e) });
      } finally { try { controller.close(); } catch {} }
    },
  });

  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
}
