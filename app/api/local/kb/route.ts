import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { vaultPath } from "@/lib/runtime";

// The Knowledge Base pages for the Processes area (30 Oct 2026, Adam: "incorporate the knowledge base into that as well
// … SOPs, how everything's done"). They live in the vault on the Mac, so the hub page reads them from the worker the
// same way Send today opens Chrome (app/api/local/chrome): straight from the browser, a narrow door, read-only.
//   GET            → every .md under the two Knowledge Base folders (path relative to Brain/, title, size, updated)
//   GET ?path=…    → one page's markdown

export const runtime = "nodejs";

const ORIGINS = new Set(["https://hub.yourbrand.example", "http://localhost:3007", "http://127.0.0.1:3007"]);
const ROOTS = ["Adam/Knowledge Base", "Alessandro/Knowledge Base"];

function headers(req: Request): Record<string, string> {
  const o = req.headers.get("origin");
  return o && ORIGINS.has(o) ? {
    "Access-Control-Allow-Origin": o, "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Private-Network": "true", Vary: "Origin",
  } : {};
}

export function OPTIONS(req: Request) {
  return new NextResponse(null, { status: 204, headers: headers(req) });
}

function walk(dir: string, rel: string, out: { path: string; title: string; size: number; updated_at: string }[]) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".") || e.name.startsWith("_")) continue;
    const abs = path.join(dir, e.name), r = `${rel}/${e.name}`;
    if (e.isDirectory()) walk(abs, r, out);
    else if (e.name.endsWith(".md") && e.name !== "README.md") {
      const st = fs.statSync(abs);
      out.push({ path: r, title: e.name.replace(/\.md$/, "").replace(/_/g, " "), size: st.size, updated_at: st.mtime.toISOString() });
    }
  }
}

export function GET(req: Request) {
  const o = req.headers.get("origin");
  if (o && !ORIGINS.has(o)) return NextResponse.json({ error: "origin" }, { status: 403 });
  const brain = path.resolve(vaultPath());
  const want = new URL(req.url).searchParams.get("path");
  if (want) {
    // only a .md inside one of the two Knowledge Base folders, nothing that climbs out of them
    const abs = path.resolve(brain, want);
    const inside = ROOTS.some((r) => abs.startsWith(path.join(brain, r) + path.sep));
    if (!inside || !abs.endsWith(".md") || !fs.existsSync(abs)) return NextResponse.json({ error: "not a knowledge page" }, { status: 404, headers: headers(req) });
    return NextResponse.json({ path: want, content: fs.readFileSync(abs, "utf8") }, { headers: headers(req) });
  }
  const out: { path: string; title: string; size: number; updated_at: string }[] = [];
  for (const r of ROOTS) { const abs = path.join(brain, r); if (fs.existsSync(abs)) walk(abs, r, out); }
  return NextResponse.json({ pages: out }, { headers: headers(req) });
}
