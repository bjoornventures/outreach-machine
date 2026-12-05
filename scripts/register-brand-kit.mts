// Record a brand kit built outside the worker (scripts/brand-kit/serif/build.py) on the hub, so the
// account's Brand kit tab shows it: tokens from brand.json, outputs from the kit folder, status built.
//   node ../scripts/with-secrets.mjs npx tsx scripts/register-brand-kit.mts <accountId> <brand dir> [artifactUrl] [vaultDir]
import fs from "node:fs";
import path from "node:path";
import { upsertBrandKit } from "@/lib/brand-kit";

const [accountId, brandDir, artifactUrl, vaultDir] = process.argv.slice(2);
if (!accountId || !brandDir) { console.error("usage: register-brand-kit.mts <accountId> <brand dir> [artifactUrl] [vaultDir]"); process.exit(1); }
const brand = JSON.parse(fs.readFileSync(path.join(brandDir, "brand.json"), "utf8"));
const kitDir = path.join(brandDir, "kit");
const profile = path.join(brandDir, "PROFILE");
const renders = fs.existsSync(profile) ? fs.readdirSync(profile).filter((d) => fs.statSync(path.join(profile, d)).isDirectory()) : [];

const outputs: Record<string, unknown> = {
  brand_dir: brandDir,
  kit_html: path.join(kitDir, "brand-kit.html"),
  kit_pdf: path.join(kitDir, "brand-kit.pdf"),
  profile_dir: profile,
  renders,
  links: artifactUrl ? { kit: artifactUrl } : {},
};
if (vaultDir) { outputs.vault_kit_pdf = path.join(vaultDir, "brand-kit.pdf"); outputs.vault_kit_html = path.join(vaultDir, "brand-kit.html"); }

// brand.json paths are relative to the kit folder since the kit travels (31 Oct); absolute ones still work.
const inKit = (p: string) => (path.isAbsolute(p) ? p : path.join(brandDir, p));
const photoDir = brand.photos_dir ?? (brand.photo_dirs as string[] | undefined)?.[0];

const row = await upsertBrandKit(accountId, {
  status: "built",
  last_error: null,
  tokens: { colors: brand.colors, fonts: brand.fonts, signature: brand.signature, grade: brand.grade, rationale: brand.rationale },
  outputs,
  inputs: {
    photos_path: photoDir ? inKit(photoDir) : undefined,
    handle: brand.handle,
    signature: brand.signature,
    brief: (brand.rationale ?? []).join(" "),
    inspo_paths: ((brand.inspo_paths ?? []) as string[]).map(inKit).filter((p) => fs.existsSync(p)),
    formats: ["covers", "carousel", "dump", "stories", ...(brand.singles?.thumb ? ["thumbnails"] : [])],
  },
});
console.log(row.account_id, row.status, Object.keys(row.outputs ?? {}).join(","));
