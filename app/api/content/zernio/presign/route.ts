import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { zernioPresign } from "@/lib/content/zernio";

export const runtime = "nodejs";

// Returns a Zernio presigned upload URL so the browser can PUT the file directly
// to Zernio's storage (no Drive, no routing the file through this server).
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { filename, contentType } = await req.json() as { filename: string; contentType: string };
  try {
    const { uploadUrl, publicUrl } = await zernioPresign(filename, contentType || "application/octet-stream");
    return NextResponse.json({ uploadUrl, publicUrl });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
