#!/usr/bin/env node
// Scaffold (or re-theme) a prospect's Call 2 concept site from the template that won Tage Vik (13 Nov 2026).
//
//   node scripts/concept/new-site.mjs <slug> --fonts <pairing> [--palette black-gold | --ink #.. --paper #.. --light #.. --accent #.. --accent-hi #.. --text #.. --muted #..]
//   node scripts/concept/new-site.mjs <slug> --retheme --fonts <pairing> [colours]   ← only rewrites fonts + colours
//
// Writes _sites/concept-<slug>/ (copy of _assets/templates/concept-site), app/fonts.ts + app/theme.css from
// fonts.json, adds the font packages and runs npm install. Then: fill lib/content.ts, copy photos into
// public/img and clips into public/reels, `npx next build`, `vercel deploy --prod --yes`.
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TEMPLATE = path.join(ROOT, "_assets/templates/concept-site");
const catalog = JSON.parse(fs.readFileSync(path.join(TEMPLATE, "fonts.json"), "utf8"));

const argv = process.argv.slice(2);
const slug = argv[0];
const opt = (k) => { const i = argv.indexOf(`--${k}`); return i > -1 ? argv[i + 1] : undefined; };
const has = (k) => argv.includes(`--${k}`);

if (!slug || slug.startsWith("--") || !/^[a-z0-9-]+$/.test(slug)) {
  console.error("usage: new-site.mjs <slug a-z0-9-> --fonts <id> [--palette name | colour flags] [--retheme]");
  console.error("pairings: " + catalog.pairings.map((p) => p.id).join(", "));
  process.exit(1);
}
const pairing = catalog.pairings.find((p) => p.id === (opt("fonts") ?? "silver-editorial"));
if (!pairing) { console.error(`unknown --fonts; pick one of: ${catalog.pairings.map((p) => p.id).join(", ")}`); process.exit(1); }

const base = catalog.palettes[opt("palette") ?? "black-gold"];
if (!base) { console.error(`unknown --palette; known: ${Object.keys(catalog.palettes).filter((k) => !k.startsWith("_")).join(", ")}`); process.exit(1); }
const hex = (v, k) => { if (v === undefined) return base[k]; if (!/^#[0-9a-fA-F]{6}$/.test(v)) { console.error(`--${k} must be #rrggbb`); process.exit(1); } return v; };
const pal = {
  ink: hex(opt("ink"), "ink"), paper: hex(opt("paper"), "paper"), light: hex(opt("light"), "light"),
  accent: hex(opt("accent"), "accent"), accentHi: hex(opt("accent-hi"), "accentHi"), text: hex(opt("text"), "text"), muted: hex(opt("muted"), "muted"),
};

const SITE = path.join(ROOT, "_sites", `concept-${slug}`);
const retheme = has("retheme");
if (retheme && !fs.existsSync(SITE)) { console.error(`${SITE} does not exist`); process.exit(1); }
if (!retheme) {
  if (fs.existsSync(SITE)) { console.error(`${SITE} already exists. Use --retheme to change fonts/colours, or pick another slug.`); process.exit(1); }
  fs.cpSync(TEMPLATE, SITE, { recursive: true, filter: (src) => !/\/(node_modules|\.next|out)(\/|$)/.test(src) });
  const pkg = JSON.parse(fs.readFileSync(path.join(SITE, "package.json"), "utf8"));
  pkg.name = `concept-${slug}`;
  fs.writeFileSync(path.join(SITE, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
}

const fam = (f) => `"${f.family}", ${f.fallback}`;
const d = pairing.display;
fs.writeFileSync(path.join(SITE, "app/theme.css"), `/* Written by scripts/concept/new-site.mjs · pairing "${pairing.id}" */
:root {
  --ink: ${pal.ink};
  --paper: ${pal.paper};
  --light: ${pal.light};
  --accent: ${pal.accent};
  --accent-hi: ${pal.accentHi};
  --text: ${pal.text};
  --muted: ${pal.muted};
  --f-d: ${fam(d)};
  --f-c: ${fam(pairing.label)};
  --f-b: ${fam(pairing.body)};
  --d-weight: ${d.weight};
  --d-stretch: ${d.stretch};
  --caps-stretch: ${d.capsStretch};
  --caps-scale: ${d.capsScale};
}
`);

const FACES = [pairing.display, pairing.label, pairing.body];
// package.json: exactly the font packages this pairing needs (old ones out on a re-theme)
const pkgPath = path.join(SITE, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
for (const k of Object.keys(pkg.dependencies)) if (k.startsWith("@fontsource")) delete pkg.dependencies[k];
for (const f of FACES) pkg.dependencies[f.pkg] = "^5.3.0";
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

console.log(`${retheme ? "re-themed" : "created"} ${SITE} · fonts ${pairing.id} · accent ${pal.accent}`);
execSync("npm install --no-audit --no-fund --loglevel=error", { cwd: SITE, stdio: "inherit" });
// fonts.ts, written AFTER the install: some fontsource packages map "pkg/x" to x.css in their exports
// ("./*": "./*.css"), so "pkg/index.css" would resolve to index.css.css (Big Shoulders, 16 Nov 2026). Ask each package.
const faces = [pairing.display, pairing.label, pairing.body];
const spec = (pkgName, file) => {
  let exp;
  try { exp = JSON.parse(fs.readFileSync(path.join(SITE, "node_modules", pkgName, "package.json"), "utf8")).exports; } catch { exp = undefined; }
  const star = exp?.["./*"];
  const target = typeof star === "string" ? star : star?.default;
  if (target === "./*.css") return file === "index.css" ? pkgName : `${pkgName}/${file.replace(/\.css$/, "")}`;
  return `${pkgName}/${file}`;
};
const imports = [...new Set(faces.flatMap((f) => f.css.map((c) => spec(f.pkg, c))))];
fs.writeFileSync(path.join(SITE, "app/fonts.ts"),
  `// Written by scripts/concept/new-site.mjs · pairing "${pairing.id}": ${pairing.feel}\n` + imports.map((i) => `import "${i}";`).join("\n") + "\nexport {};\n");
console.log("next: fill lib/content.ts, photos → public/img, clips → public/reels, then `npx next build`.");
