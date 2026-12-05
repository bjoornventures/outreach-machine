import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { spawn } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

export const runtime = "nodejs";

const CACHE_DIR = path.join(os.tmpdir(), "bjoorn-thumbs");
// ffmpeg lives in miniconda on this machine; the dev server's PATH may not have it.
const FFMPEG_PATH = `${os.homedir()}/miniconda3/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH ?? ""}`;

function extractFrame(src: string, out: string): Promise<boolean> {
  return new Promise((resolve) => {
    // -ss 1 before -i = fast seek to ~1s (skips a black first frame); one frame, scaled to 360w.
    const args = ["-y", "-ss", "1", "-i", src, "-frames:v", "1", "-vf", "scale=360:-1", "-q:v", "5", out];
    const child = spawn("ffmpeg", args, { env: { ...process.env, PATH: FFMPEG_PATH }, stdio: "ignore" });
    child.on("close", (code) => resolve(code === 0 && fs.existsSync(out)));
    child.on("error", () => resolve(false));
  });
}

// Poster-frame thumbnail for a scheduled post's video, so the Scheduler can show what each clip
// actually is. Extracts a frame with ffmpeg and caches it (keyed by the source + mtime).
export async function GET(req: Request) {
  if (!(await isAuthed())) return new NextResponse("unauthorized", { status: 401 });
  const postId = new URL(req.url).searchParams.get("post_id");
  if (!postId) return new NextResponse("post_id required", { status: 400 });

  const { data: post } = await supabaseAdmin.from("scheduled_posts").select("mp4_url").eq("id", postId).single();
  const src = post?.mp4_url as string | undefined;
  if (!src) return new NextResponse("no video", { status: 404 });

  const isLocal = !/^https?:\/\//i.test(src);
  if (isLocal && !fs.existsSync(src)) return new NextResponse("file missing", { status: 404 });

  // Cache key: source path/url (+ mtime for local files so a re-export refreshes the thumb).
  let key = crypto.createHash("md5").update(src).digest("hex");
  if (isLocal) { try { key += "-" + Math.round(fs.statSync(src).mtimeMs); } catch {} }
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const out = path.join(CACHE_DIR, `${key}.jpg`);

  if (!fs.existsSync(out)) {
    const ok = await extractFrame(src, out);
    if (!ok) return new NextResponse("thumbnail failed", { status: 502 });
  }
  const buf = fs.readFileSync(out);
  return new NextResponse(new Uint8Array(buf), {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=86400" },
  });
}
