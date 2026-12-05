import fs from "fs";
import path from "path";
import type { DashboardClient } from "@/lib/content/supabase";
import { HOME, vaultPath } from "@/lib/runtime";

const VAULT = vaultPath();
const PRESETS_DIR = `${HOME}/.claude/lib/video_kit/presets`;

export interface FontEntry { family: string; source: string; format: string }
export interface UploadedFont { filename: string; base64: string; family?: string }
export interface Readiness {
  handles: boolean; zernio: boolean; drive: boolean;
  preset: boolean; fonts: boolean; context: boolean;
}

/** Accept a full Google Drive folder/file URL or a bare ID; return the clean ID. */
export function parseDriveId(v: string | null | undefined): string | null {
  const s = (v ?? "").trim();
  if (!s) return null;
  const m = s.match(/\/folders\/([-\w]+)/) || s.match(/\/d\/([-\w]+)/) || s.match(/[?&]id=([-\w]+)/);
  return m ? m[1] : s;
}

function fontFormat(filename: string): string {
  const ext = filename.toLowerCase().split(".").pop();
  return ext === "otf" ? "opentype" : ext === "woff" ? "woff" : ext === "woff2" ? "woff2" : "truetype";
}

const CONTEXT_TEMPLATES: Record<string, string> = {
  "Brand Map.md": "# Brand Map\n\n## Positioning\n\n## Voice & Tone\n\n## Colors\n\n## Do / Never say\n",
  "ICP.md": "# ICP — Ideal Customer Profile\n\n## Who\n\n## Pains\n\n## Desires\n",
  "Communication guidelines.md": "# Communication Guidelines\n\n## Voice\n\n## Language rules\n",
  "Story Board.md": "# Story\n\n## Origin\n\n## Mission\n",
  "Offer Documentation.md": "# Offer\n\n## What we sell\n\n## Proof\n",
  "Knowledge Base.md": "# Knowledge Base\n\n",
};

export function clientDir(client: DashboardClient): string {
  return path.join(VAULT, client.vault_folder);
}

/** Create <clientDir>/_context/ with template files that don't already exist. */
export function scaffoldContext(client: DashboardClient): void {
  const dir = path.join(clientDir(client), "_context");
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(CONTEXT_TEMPLATES)) {
    const p = path.join(dir, name);
    if (!fs.existsSync(p)) fs.writeFileSync(p, body);
  }
}

/** Save an uploaded logo (data-URL or raw base64) to <clientDir>/Brand/raw/logo.png. */
export function saveLogo(client: DashboardClient, base64: string): void {
  const m = base64.match(/^data:image\/\w+;base64,(.+)$/);
  const raw = m ? m[1] : base64;
  const dir = path.join(clientDir(client), "Brand", "raw");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "logo.png"), Buffer.from(raw, "base64"));
}

/** Deterministic OFL font download from the google/fonts GitHub mirror. */
export async function fetchGoogleFont(
  family: string,
  styles: { name: string; weight: number }[],
  destDir: string,
): Promise<FontEntry[]> {
  const id = family.toLowerCase().replace(/[^a-z0-9]/g, "");   // "barlowcondensed"
  const camel = family.replace(/\s+/g, "");                    // "BarlowCondensed"
  fs.mkdirSync(destDir, { recursive: true });
  const out: FontEntry[] = [];
  for (const s of styles) {
    const url = `https://raw.githubusercontent.com/google/fonts/main/ofl/${id}/${camel}-${s.name}.ttf`;
    let res: Response;
    try { res = await fetch(url); } catch { continue; }
    if (!res.ok) continue;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 5000) continue; // guard against HTML 404 bodies
    const file = `${camel}-${s.name}.ttf`;
    fs.writeFileSync(path.join(destDir, file), buf);
    out.push({
      family: `${family}${s.name === "Regular" ? "" : " " + s.name}`,
      source: path.join(destDir, file),
      format: "truetype",
    });
  }
  return out;
}

/** Save uploaded font files into <clientDir>/Fonts/ and return _fonts entries. */
export function saveFontFiles(client: DashboardClient, files: UploadedFont[]): FontEntry[] {
  const destDir = path.join(clientDir(client), "Fonts");
  fs.mkdirSync(destDir, { recursive: true });
  const out: FontEntry[] = [];
  for (const f of files) {
    const m = f.base64.match(/^data:[^;]+;base64,(.+)$/);
    const raw = m ? m[1] : f.base64;
    const safeName = f.filename.replace(/[^\w.\- ]/g, "_");
    const dest = path.join(destDir, safeName);
    fs.writeFileSync(dest, Buffer.from(raw, "base64"));
    out.push({
      family: f.family?.trim() || safeName.replace(/\.[^.]+$/, ""),
      source: dest,
      format: fontFormat(safeName),
    });
  }
  return out;
}

/** Write video_kit/presets/<slug>.json from brand inputs, mirroring clientone.json. */
export function writeVideoPreset(client: DashboardClient, fonts: FontEntry[]): void {
  const heading = client.heading_font?.trim() || fonts[0]?.family || "Barlow Condensed";
  const accent = client.accent_color?.trim() || client.primary_color?.trim() || "#F7931A";
  const preset: Record<string, unknown> = {
    fontFamily: `${heading}, Impact, sans-serif`,
    fontWeight: 900,
    fontSize: 47,
    lineHeight: 1.02,
    letterSpacing: "0.02em",
    textTransform: "uppercase",
    textColor: "#FFFFFF",
    activeColor: accent,
    highlightColor: accent,
    backgroundColor: null,
    padding: "0",
    borderRadius: 0,
    textShadow: "0 4px 18px rgba(0,0,0,0.55), 0 0 2px rgba(0,0,0,0.85)",
    stroke: "2px #000000",
    anchor: "center-upper",
    maxWidthPct: 88,
    horizontalAlign: "center",
    verticalOffset: 0,
    hookVerticalOffset: 0,
  };
  if (fonts.length) preset._fonts = fonts;
  fs.writeFileSync(path.join(PRESETS_DIR, `${client.slug}.json`), JSON.stringify(preset, null, 2));
}

/**
 * Full provisioning: context scaffold + fonts + video preset.
 * Uploaded font files (from the user's computer) take precedence; otherwise the
 * heading_font name is auto-fetched from Google Fonts.
 */
export async function provisionClient(
  client: DashboardClient,
  opts: { fontFiles?: UploadedFont[] } = {},
): Promise<{ fonts: FontEntry[] }> {
  scaffoldContext(client);
  let fonts: FontEntry[] = [];
  if (opts.fontFiles?.length) {
    fonts = saveFontFiles(client, opts.fontFiles);
  } else if (client.heading_font?.trim()) {
    const destDir = path.join(clientDir(client), "Fonts");
    fonts = await fetchGoogleFont(client.heading_font.trim(), [
      { name: "Black", weight: 900 },
      { name: "Regular", weight: 400 },
    ], destDir);
  }
  writeVideoPreset(client, fonts);
  return { fonts };
}

/**
 * Merge new fonts into an EXISTING preset without clobbering manual caption
 * edits (only replaces `_fonts`, and `fontFamily` if no heading name is set).
 * Used on client edit so re-saving never wipes a hand-tuned preset.
 */
export function updatePresetFonts(client: DashboardClient, fonts: FontEntry[]): void {
  const p = path.join(PRESETS_DIR, `${client.slug}.json`);
  let preset: Record<string, unknown>;
  try { preset = JSON.parse(fs.readFileSync(p, "utf8")); }
  catch { writeVideoPreset(client, fonts); return; }
  if (fonts.length) {
    preset._fonts = fonts;
    if (!client.heading_font?.trim()) preset.fontFamily = `${fonts[0].family}, Impact, sans-serif`;
  }
  fs.writeFileSync(p, JSON.stringify(preset, null, 2));
}

/** Per-client green/red readiness for the onboarding checklist. */
export async function clientReadiness(client: DashboardClient): Promise<Readiness> {
  const presetPath = path.join(PRESETS_DIR, `${client.slug}.json`);
  let presetOk = false, fontsOk = false;
  try {
    const preset = JSON.parse(fs.readFileSync(presetPath, "utf8"));
    presetOk = true;
    const fonts = (preset._fonts || []) as FontEntry[];
    fontsOk = fonts.length > 0 && fonts.every(f => fs.existsSync(f.source));
  } catch { /* preset missing */ }
  const ctxDir = path.join(clientDir(client), "_context");
  let contextOk = false;
  try { contextOk = fs.existsSync(ctxDir) && fs.readdirSync(ctxDir).length > 0; } catch {}
  return {
    handles: Boolean(client.instagram_handle || client.tiktok_handle || client.youtube_handle),
    zernio: Boolean(client.zernio_social_set_id),
    drive: Boolean(client.drive_folder_id),
    preset: presetOk,
    fonts: fontsOk,
    context: contextOk,
  };
}
