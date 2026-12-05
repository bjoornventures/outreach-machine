import { isAuthed } from "@/lib/auth";
import { punchFilePath, sourceFilePath } from "@/lib/content/broll";
import fs from "fs";
import path from "path";
import { Readable } from "stream";

export const runtime = "nodejs";

// Stream a punch's proxy/punch — or its ORIGINAL source (?source=1) — for an
// in-browser <video> preview, with HTTP range support so the player can scrub.
// Only known punch ids resolve → no traversal.
export async function GET(req: Request) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });
  const { searchParams } = new URL(req.url);
  const punch = searchParams.get("punch") || "";
  const prefer = searchParams.get("full") === "1" ? "punch" : "proxy";

  const file = searchParams.get("source") === "1"
    ? sourceFilePath(punch)
    : punchFilePath(punch, prefer);
  if (!file) return new Response("not found", { status: 404 });

  const size = fs.statSync(file).size;
  const range = req.headers.get("range");
  const ext = path.extname(file).toLowerCase();
  const mime = ext === ".mov" ? "video/quicktime" : ext === ".m4v" ? "video/x-m4v" : "video/mp4";
  const headersBase: Record<string, string> = { "Content-Type": mime, "Accept-Ranges": "bytes", "Cache-Control": "public, max-age=3600" };

  if (range) {
    const m = /bytes=(\d+)-(\d*)/.exec(range);
    const start = m ? parseInt(m[1], 10) : 0;
    const end = m && m[2] ? parseInt(m[2], 10) : size - 1;
    if (start >= size || end >= size) return new Response("range not satisfiable", { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    const stream = fs.createReadStream(file, { start, end });
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: 206,
      headers: { ...headersBase, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
    });
  }

  const stream = fs.createReadStream(file);
  return new Response(Readable.toWeb(stream) as ReadableStream, { status: 200, headers: { ...headersBase, "Content-Length": String(size) } });
}
