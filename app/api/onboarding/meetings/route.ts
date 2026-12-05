import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import fs from "fs";
import path from "path";
import { vaultPath } from "@/lib/runtime";

export const runtime = "nodejs";

const VAULT = vaultPath();
const MEETINGS = path.join(VAULT, "Notes", "Meetings");

// Lists recent Fathom meeting transcripts from the vault so you can pick the discovery call.
export async function GET() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!fs.existsSync(MEETINGS)) return NextResponse.json([]);

  const files: { name: string; path: string; folder: string; date: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".md")) {
        const m = entry.name.match(/^(\d{4}-\d{2}-\d{2})/);
        files.push({
          name: entry.name.replace(/\.md$/, "").replace(/^\d{4}-\d{2}-\d{2}_?/, "").replace(/_/g, " "),
          path: full,
          folder: path.basename(path.dirname(full)),
          date: m?.[1] ?? "",
        });
      }
    }
  };
  walk(MEETINGS);
  files.sort((a, b) => b.date.localeCompare(a.date));
  return NextResponse.json(files.slice(0, 40));
}
