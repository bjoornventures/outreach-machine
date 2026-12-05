import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { spawn } from "child_process";
import { workspaceEnv } from "@/lib/workspace-secrets";
import { HOME } from "@/lib/runtime";

export const runtime = "nodejs";
export const maxDuration = 300;

const EXTRACT_TRANSCRIPT = `${HOME}/.claude/lib/video_kit/scripts/extract_transcript.py`;
// LEGACY path, still passed for an older checkout that has the file. The keys themselves now
// come from the Keychain via workspaceEnv() below — see lib/workspace-secrets.ts.
const ENV_FILE = `${HOME}/Documents/Claude/.env.api`;

// POST { source: url-or-local-path } → { transcript } (Groq Whisper, not Claude)
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { source, language } = await req.json() as { source: string; language?: string };
  if (!source) return NextResponse.json({ error: "source required" }, { status: 400 });

  // Forward an explicit language (e.g. "sv") to Whisper when provided; otherwise the
  // script keeps its English default. Whitelisted to a short code to stay shell-safe.
  const langArgs = /^[a-z]{2}$/i.test(language ?? "") ? ["--language", language!.toLowerCase()] : [];

  const transcript = await new Promise<string>((resolve, reject) => {
    const child = spawn("python3", [EXTRACT_TRANSCRIPT, source, ...langArgs], {
      env: { ...process.env, ...workspaceEnv(), ENV_FILE },
      cwd: `${HOME}/Documents/Claude`,
    });
    let out = "", err = "";
    child.stdout.on("data", d => out += d.toString());
    child.stderr.on("data", d => err += d.toString());
    child.on("close", code => {
      if (code !== 0) return reject(new Error(err || `exit ${code}`));
      try {
        const json = JSON.parse(out);
        resolve(
          (json.paragraphs as { text: string }[])?.map(p => p.text).join("\n")
          || (json.segments as { text: string }[])?.map(s => s.text).join(" ")
          || ""
        );
      } catch { reject(new Error("failed to parse transcript")); }
    });
    child.on("error", reject);
  }).catch(e => { throw e; });

  return NextResponse.json({ transcript });
}
