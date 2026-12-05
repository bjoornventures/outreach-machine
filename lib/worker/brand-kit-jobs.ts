// The Mac worker's brand-kit jobs — the two steps the hosted hub can only queue:
//
//   "Brand kit propose for <name>" → Claude reads the inspo folders (with vision, via Read), the brief
//                                    and the client's context docs, and proposes brand.json tokens.
//   "Brand kit build for <name>"   → the python engine (scripts/brand-kit/engine/new_client.py) builds
//                                    the brand folder, renders the starter templates, the kit page and
//                                    PDF, and copies the kit into the client's vault out/ folder.
//
// Both are worker-only: `claude -p` needs the subscription, the engine needs the Mac (fonts, Chrome,
// fal key, the vault).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { supabaseAdmin as db } from "@/lib/supabase";
import { bjoornDb } from "@/lib/db";
import { getMaterialUploads } from "@/lib/onboarding-db";
import { runClaude, extractJson, JSON_CONTRACT } from "@/lib/claude";
import { requireWorker, vaultPath, WORKSPACE_DIR } from "@/lib/runtime";
import { getAccount } from "@/lib/accounts";
import { getBrandKit, upsertBrandKit, type BrandKitRow, type BrandKitIntake } from "@/lib/brand-kit";
import { execFileSync } from "node:child_process";
import { syncUploadFolder } from "@/lib/client-uploads";
import { writeClientLink, runLibrary, syncPhotoLibrary } from "@/lib/photo-library";

type Order = { id: string; title: string; account_id: string | null; steps: { label: string; done?: boolean }[] };
export interface BrandKitDrainResult { picked: number; done: string[]; failed: { id: string; title: string; error: string }[] }

const ENGINE = () => path.join(WORKSPACE_DIR, "scripts", "brand-kit", "engine");
function pythonBin(): string {
  if (process.env.PYTHON_BIN) return process.env.PYTHON_BIN;
  const conda = path.join(os.homedir(), "miniconda3", "bin", "python3");
  return fs.existsSync(conda) ? conda : "python3";
}

export async function drainBrandKitOrders(limit = 2): Promise<BrandKitDrainResult> {
  requireWorker("brand kit work orders");
  const { data, error } = await db.from("work_orders")
    .select("id,title,account_id,steps")
    .eq("needs", "worker").eq("status", "running").ilike("title", "Brand kit %")
    .order("created_at", { ascending: true }).limit(limit);
  if (error) throw new Error(error.message);
  const orders = (data ?? []) as Order[];
  const res: BrandKitDrainResult = { picked: orders.length, done: [], failed: [] };
  for (const o of orders) {
    const accountId = o.account_id;
    try {
      if (!accountId) throw new Error("work order has no account");
      const [account, kit] = await Promise.all([getAccount(accountId), getBrandKit(accountId)]);
      if (!account) throw new Error("account not found");
      if (!kit) throw new Error("no brand kit row yet — save the inputs first");
      if (/^Brand kit intake /.test(o.title)) await intakeJob(kit, account.name, account.slug, account.vault_folder);
      else if (/^Brand kit propose /.test(o.title)) await proposeJob(kit, account.name, account.slug);
      else if (/^Brand kit build /.test(o.title)) await buildJob(kit, account.name, account.slug, account.vault_folder);
      else throw new Error("unknown brand kit job");
      await db.from("work_orders").update({
        status: "done", step_done: o.steps.length, steps: o.steps.map((s) => ({ ...s, done: true })), updated_at: new Date().toISOString(),
      }).eq("id", o.id);
      res.done.push(o.id);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await db.from("work_orders").update({ status: "failed", blocked_reason: msg.slice(0, 500), updated_at: new Date().toISOString() }).eq("id", o.id);
      if (accountId) await upsertBrandKit(accountId, { status: "failed", last_error: msg.slice(0, 1000) }).catch(() => undefined);
      res.failed.push({ id: o.id, title: o.title, error: msg });
    }
  }
  return res;
}

function listImages(dir: string, max = 10): string[] {
  try {
    return fs.readdirSync(dir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).slice(0, max).map((f) => path.join(dir, f));
  } catch { return []; }
}

async function contextDocs(accountId: string): Promise<string> {
  const { data } = await db.from("documents").select("kind,body").eq("account_id", accountId).eq("status", "current")
    .in("kind", ["brand_map", "communication_guidelines", "never_say", "icp"]);
  return ((data ?? []) as { kind: string; body: string }[]).map((d) => `## ${d.kind}\n${(d.body ?? "").slice(0, 6000)}`).join("\n\n");
}

const BUCKET = "onboarding-uploads";
const PHOTO_EXT = /\.(jpe?g|png|heic|webp)$/i;

/** Text out of the client's guideline PDFs / docs, for the propose prompt. pdftotext when the Mac has it; never fatal. */
function textOf(file: string): string {
  try {
    if (/\.(txt|md)$/i.test(file)) return fs.readFileSync(file, "utf8").slice(0, 4000);
    if (/\.pdf$/i.test(file)) {
      // The launchd worker's PATH may not include Homebrew; try the bare name, then the Apple-silicon path.
      for (const bin of ["pdftotext", "/opt/homebrew/bin/pdftotext", "/usr/local/bin/pdftotext"]) {
        try { return execFileSync(bin, ["-l", "6", file, "-"], { encoding: "utf8", timeout: 20_000 }).slice(0, 4000); } catch { /* next */ }
      }
    }
  } catch { /* a scanned PDF or an unreadable file — Claude still sees the file list and the images */ }
  return "";
}

/**
 * Pull the questionnaire's uploads into the brand folder, fill the inputs they answer, then run
 * propose + build so a draft kit exists before Adam opens the tab. The folder convention is what
 * new_client.py reads: intake/photos (photos of the client) and intake/brand (their current
 * content, guidelines, logos). The "photos" label comes from the questionnaire's photo drop zone;
 * everything else is brand material.
 */
async function intakeJob(kit: BrandKitRow, name: string, slug: string, vaultFolder: string | null): Promise<void> {
  const submissionId = kit.inputs.submission_id ?? kit.inputs.intake?.submission_id ?? "";
  const root = path.join(WORKSPACE_DIR, "projects", "brand-kits", slug, "intake");
  const dirs = { photos: path.join(root, "photos"), brand: path.join(root, "brand") };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });

  const uploads = submissionId ? await getMaterialUploads(submissionId) : [];
  const files: BrandKitIntake["files"] = [];
  const notes: string[] = [];
  for (const u of uploads) {
    const isPhoto = u.label === "photos" || (!u.label && PHOTO_EXT.test(u.file_name ?? "") && false);
    const group: "photos" | "brand" = isPhoto ? "photos" : "brand";
    const safe = (u.file_name ?? path.basename(u.file_url)).replace(/[^\w.\-]+/g, "_").slice(0, 120) || "file";
    const dest = path.join(dirs[group], `${u.id.slice(0, 8)}-${safe}`);
    if (!fs.existsSync(dest)) {
      const key = u.file_url.replace(/^supabase:\/\//, "").replace(new RegExp(`^${BUCKET}/`), "");
      const { data, error } = await bjoornDb.storage.from(BUCKET).download(key);
      if (error || !data) { console.error("brand kit intake: download failed", u.file_url, error?.message); continue; }
      fs.writeFileSync(dest, Buffer.from(await data.arrayBuffer()));
    }
    files.push({ group, name: safe, path: dest });
    if (group === "brand") { const t = textOf(dest); if (t.trim()) notes.push(`--- ${safe}\n${t.trim()}`); }
  }
  // Whatever they dropped in the Drive upload folder counts the same way.
  try {
    for (const f of await syncUploadFolder(kit.account_id, dirs)) {
      files.push(f);
      if (f.group === "brand") { const t = textOf(f.path); if (t.trim()) notes.push(`--- ${f.name}\n${t.trim()}`); }
    }
  } catch (e) { console.error("brand kit intake: drive pull failed", (e as Error).message); }
  const photos = files.filter((f) => f.group === "photos").length;
  const brand = files.filter((f) => f.group === "brand").length;
  const intake: BrandKitIntake = { pulled_at: new Date().toISOString(), submission_id: submissionId, photos, brand, files, notes: notes.join("\n\n").slice(0, 12_000) || undefined };

  const inspo = new Set(kit.inputs.inspo_paths ?? []);
  if (brand) inspo.add(dirs.brand);
  const inputs: Record<string, unknown> = { intake, inspo_paths: Array.from(inspo) };
  if (photos && !kit.inputs.photos_path) inputs.photos_path = dirs.photos;
  let fresh = await upsertBrandKit(kit.account_id, { inputs, status: "proposing", last_error: null });

  // Draft the kit end to end. Tokens Adam already saved are kept; otherwise Claude proposes them.
  if (!fresh.tokens) { await proposeJob(fresh, name, slug); fresh = (await getBrandKit(kit.account_id)) ?? fresh; }
  await upsertBrandKit(kit.account_id, { status: "building" });
  await buildJob(fresh, name, slug, vaultFolder);

  // The photo library: every photo they sent is ingested, AI-tagged, uploaded to their Drive
  // (01 Brand/Photo Library) and mirrored into client_photos, so templates can pick by chapter and
  // the Photos tab shows them. Never fails the kit: a tagging hiccup is logged on the kit row instead.
  if (photos) {
    try {
      writeClientLink(slug, { id: kit.account_id, name });
      await runLibrary(slug, ["ingest", "--from", dirs.photos]);
      await runLibrary(slug, ["tag", "--batch", "6", "--model", "sonnet"]);
      const r = await syncPhotoLibrary(kit.account_id, slug, { upload: true });
      console.log(`brand kit intake: photo library for ${slug} — uploaded ${r.uploaded}, mirrored ${r.mirrored}, failed ${r.failed}`);
      if (r.errors.length) await upsertBrandKit(kit.account_id, { notes: `Photo library: ${r.errors.slice(0, 5).join("; ")}` });
    } catch (e) {
      console.error("brand kit intake: photo library failed", (e as Error).message);
      await upsertBrandKit(kit.account_id, { notes: `Photo library failed: ${(e as Error).message.slice(0, 400)}` });
    }
  }
}

/** Claude proposes brand.json from inspo + brief + context. Uses Read so it can look at the inspo images. */
async function proposeJob(kit: BrandKitRow, name: string, slug: string): Promise<void> {
  const i = kit.inputs;
  const engineFonts = fs.existsSync(path.join(ENGINE(), "fonts")) ? fs.readdirSync(path.join(ENGINE(), "fonts")).filter((f) => /\.(ttf|otf)$/i.test(f)) : [];
  const images = (i.inspo_paths ?? []).flatMap((d) => listImages(d, 8)).slice(0, 14);
  const intakeImages = (i.intake?.files ?? []).filter((f) => f.group === "photos" && PHOTO_EXT.test(f.name)).slice(0, 3).map((f) => f.path);
  let playbook = "";
  try { playbook = fs.readFileSync(path.join(os.homedir(), ".claude", "skills", "brand-kit", "SKILL.md"), "utf8").slice(0, 6000); } catch { /* optional */ }
  const prompt = `You are proposing the brand tokens (brand.json) for a personal brand we are about to build with the brand-kit engine.

CLIENT: ${name} (slug ${slug})
HANDLE: ${i.handle ?? "unknown"}
SIGNATURE LINE: ${i.signature ?? "not set — propose one short line in the client's language, or a Japanese phrase if the brief leans that way"}

BRIEF (the client's own words):
${i.brief ?? "(none)"}
Must keep: ${i.must_keep ?? "-"}
Avoid: ${i.avoid ?? "-"}
Formats wanted: ${(i.formats ?? []).join(", ") || "-"}
Reference links: ${(i.inspo_links ?? []).join("\n") || "-"}

INSPO IMAGES — look at each one with the Read tool before deciding (${images.length} files):
${images.join("\n") || "(no folders readable)"}

PHOTOS OF THE CLIENT (look at up to three; the grain and colours must flatter them):
${intakeImages.join("\n") || "(none yet)"}

CONTEXT DOCS:
${await contextDocs(kit.account_id)}

FROM THEIR QUESTIONNAIRE UPLOADS (${i.intake?.photos ?? 0} photos of them, ${i.intake?.brand ?? 0} brand files — current carousels, reels, guidelines; the brand files are in the inspo folders above):
${i.intake?.notes ? i.intake.notes.slice(0, 6000) : "(no guideline text extracted)"}

PLAYBOOK (rules that held for the first brand built this way; keep what applies, change what the brief contradicts):
${playbook}

Decide: six colours (paper, ink, gold = THE one accent, stone, line, panel); four type roles from these font files available in the engine (display heavy caps, light tracked line, regular body, bold UI, caption face for video, hud mono, kana): ${engineFonts.join(", ")}. If the brief needs a font that is not in that list, name it under "fonts_to_download" with where to get it and still fill the roles with the closest available file.

Return JSON only:
{"name": "...", "handle": "...", "signature": "...", "year": "${new Date().getFullYear()}",
 "colors": {"paper": "#......", "ink": "#......", "gold": "#......", "stone": "#......", "line": "#......", "panel": "#......"},
 "fonts": {"display": "file.ttf", "light": "file.otf", "regular": "file.otf", "bold": "file.otf", "caption": "~/Library/Fonts/Inter-Light.otf", "hud": "DepartureMono-Regular.otf", "kana": "DotGothic16-Regular.ttf"},
 "default_look": "fightclub" | "film35",
 "fonts_to_download": [],
 "rationale": ["one line on colour", "one line on type", "one line on the grain and the one element that signs each piece"]}
${JSON_CONTRACT}`;
  const text = await runClaude({ prompt, model: "opus", timeoutMs: 420_000, noMcp: true, allowedTools: ["Read"] });
  const tokens = extractJson<Record<string, unknown>>(text);
  if (!tokens || typeof tokens !== "object" || !("colors" in tokens)) throw new Error("Claude returned no tokens");
  await upsertBrandKit(kit.account_id, { tokens, status: "proposed", last_error: null });
}

/** Run the python engine for this client; record every output path. */
async function buildJob(kit: BrandKitRow, name: string, slug: string, vaultFolder: string | null): Promise<void> {
  if (!kit.tokens) throw new Error("no tokens yet — propose or paste brand.json first");
  const tmp = path.join(os.tmpdir(), `brand-${slug}-${Date.now()}.json`);
  fs.writeFileSync(tmp, JSON.stringify(kit.tokens));
  const clientDir = vaultFolder && path.isAbsolute(vaultFolder) ? vaultFolder
    : path.join(vaultPath(), "Business", "Clients", vaultFolder || name);
  const args = ["-I", path.join(ENGINE(), "new_client.py"), "--slug", slug, "--tokens", tmp, "--vault-out", path.join(clientDir, "out"), "--account-id", kit.account_id];
  const tk = kit.tokens as { name?: string; handle?: string; signature?: string };
  if (tk.name) args.push("--name", tk.name);
  if (tk.handle) args.push("--handle", tk.handle);
  if (tk.signature) args.push("--signature", tk.signature);
  if (kit.inputs.photos_path && fs.existsSync(kit.inputs.photos_path)) args.push("--photos", kit.inputs.photos_path);
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = spawn(pythonBin(), args, { cwd: ENGINE(), env: { ...process.env, PYTHONIOENCODING: "utf8" } });
    let out = "", err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    const t = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("engine timed out after 15 min")); }, 15 * 60_000);
    child.on("error", (e) => { clearTimeout(t); reject(e); });
    child.on("close", (code) => { clearTimeout(t); code === 0 ? resolve(out) : reject(new Error(`engine exited ${code}: ${err.slice(-800)}`)); });
  });
  const last = stdout.trim().split("\n").pop() ?? "{}";
  const outputs = JSON.parse(last) as Record<string, unknown>;
  await upsertBrandKit(kit.account_id, { outputs, status: "built", last_error: null });
  fs.unlink(tmp, () => undefined);
}
