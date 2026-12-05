import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { listClients } from "@/lib/content/clients";
import { supabaseAdmin } from "@/lib/content/supabase";
import { provisionClient, saveLogo, saveFontFiles, updatePresetFonts, parseDriveId } from "@/lib/content/provision-client";

export const runtime = "nodejs";

export async function GET() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await listClients());
}

export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await req.json();
  const { logo_base64, font_files, ...insertBody } = body;     // not DB columns
  if ("drive_folder_id" in insertBody) insertBody.drive_folder_id = parseDriveId(insertBody.drive_folder_id);
  const { data, error } = await supabaseAdmin.from("accounts").insert(insertBody).select().single();
  // A swallowed insert error (duplicate slug, NOT NULL) used to return HTTP 200
  // with null — the modal believed the client was created and nothing was provisioned.
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  // Provision the vault _context, video preset, fonts, and logo. Never let this
  // block client creation — a bad font name shouldn't lose the client record.
  if (data) {
    try {
      await provisionClient(data, { fontFiles: font_files });
      if (logo_base64) saveLogo(data, logo_base64);
    } catch (e) {
      console.error("client provisioning failed", e);
    }
  }
  return NextResponse.json(data);
}

export async function PATCH(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id, logo_base64, font_files, ...updates } = await req.json();
  if ("drive_folder_id" in updates) updates.drive_folder_id = parseDriveId(updates.drive_folder_id);
  const { data, error } = await supabaseAdmin.from("accounts").update(updates).eq("id", id).select().single();
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  // Only touch files on explicit uploads — never silently regenerate the preset
  // from a name on edit (that would clobber hand-tuned caption settings).
  if (data) {
    try {
      if (font_files?.length) updatePresetFonts(data, saveFontFiles(data, font_files));
      if (logo_base64) saveLogo(data, logo_base64);
    } catch (e) {
      console.error("client update provisioning failed", e);
    }
  }
  return NextResponse.json(data);
}

export async function DELETE(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await req.json();
  await supabaseAdmin.from("accounts").delete().eq("id", id);
  return NextResponse.json({ ok: true });
}
