// One-off sweep: move the legacy screens from inline dark hex onto the CSS tokens in app/globals.css.
// Values stay dark (same ladder), the brand blue becomes the Clientb blue, cards get the 14px radius,
// blue buttons become pills, and the old h1 idiom becomes the 44px page title.
//
//   npx tsx scripts/codemod-theme.mts            apply
//   npx tsx scripts/codemod-theme.mts --dry      count only
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DRY = process.argv.includes("--dry");
const ROOT = join(import.meta.dirname, "..");
const ROOTS = ["app/(dash)", "app/login", "app/p", "components", "lib/ui-tokens.ts"];
const SKIP = new Set(["components/hub", "components/Shell.tsx", "components/SectionTabs.tsx", "components/PageHeadFallback.tsx", "components/ClientRail.tsx"]);

function files(dir: string): string[] {
  const abs = join(ROOT, dir);
  if (statSync(abs).isFile()) return [dir];
  const out: string[] = [];
  for (const name of readdirSync(abs)) {
    const rel = `${dir}/${name}`;
    if (SKIP.has(rel)) continue;
    const s = statSync(join(ROOT, rel));
    if (s.isDirectory()) out.push(...files(rel));
    else if (/\.(tsx|ts)$/.test(name)) out.push(rel);
  }
  return out;
}

type Rule = { name: string; re: RegExp; to: string };
const hex = (list: string[], to: string, name: string): Rule => ({
  name, to, re: new RegExp(`#(?:${list.map((h) => h.replace("#", "")).join("|")})(?=[\\]/"'\\s])`, "g"),
});

const RULES: Rule[] = [
  // the blue: fills become the light blue with dark text, strokes/text become the accent
  { name: "blue fill",        re: /(?<![\w-])bg-\[#2AB3E6\]/g,            to: "bg-[var(--blue)]" },
  { name: "blue fill hover",  re: /hover:bg-\[#(?:1A8FC0|2AB3E6)\]/g,     to: "hover:bg-[var(--blue-hover)]" },
  { name: "blue fill dark",   re: /(?<![\w-])bg-\[#1A8FC0\]/g,            to: "bg-[var(--blue-hover)]" },
  { name: "ink on blue",      re: /text-\[#0A0A0A\]|text-brand-black/g,   to: "text-[var(--ink-on-blue)]" },
  hex(["#2AB3E6", "#1A8FC0"], "var(--ember)", "accent"),
  hex(["#6ED0F2"], "var(--ember-ink)", "accent text"),
  // surfaces
  hex(["#08080B", "#0A0A0A"], "var(--bg)", "floor"),
  hex(["#141419", "#141414", "#1E1E1E", "#1C1C24", "#0F0F14", "#151515", "#0F0F0F", "#161616", "#1B1B24", "#26263180", "#262631"], "var(--panel-2)", "inset"),
  hex(["#17171E"], "var(--panel)", "card"),
  hex(["#32323E", "#2E2E3A", "#2A2A2A", "#34344080", "#43435280", "#222", "#3A3A3A", "#343440", "#2F2F3A"], "var(--line)", "line"),
  // text
  { name: "text white", re: /(?<![\w-])((?:hover|focus|group-hover|disabled):)?text-white(?![\w-])/g, to: "$1text-[var(--text)]" },
  hex(["#BFBFCC", "#B4B4C0", "#A0A0AE", "#ccc", "#CCC", "#bbb", "#BBB", "#ddd", "#DDD"], "var(--muted)", "muted"),
  hex(["#9797A6", "#7A7A88", "#8B8B98", "#888", "#999", "#777", "#8A8A8A", "#9A9A9A"], "var(--dim)", "dim"),
  hex(["#555", "#666", "#444", "#4A4A56", "#333", "#4A4A4A", "#666666", "#555555"], "var(--faint)", "faint"),
  // radii: cards 14px; blue buttons pills (either class order)
  { name: "card radius",   re: /(?<![\w-])rounded-(?:xl|2xl)(?![\w-])/g, to: "rounded-[14px]" },
  { name: "pill button a", re: /rounded-md((?:[^"'`\n]*?)bg-\[var\(--blue\)\])/g, to: "rounded-full$1" },
  { name: "pill button b", re: /(bg-\[var\(--blue\)\](?:[^"'`\n]*?))rounded-md/g, to: "$1rounded-full" },
  // the old page heading idiom
  { name: "page title", re: /<h1 className="text-(?:xl|lg|2xl) font-semibold tracking-tight(?: text-\[var\(--text\)\])?"/g, to: '<h1 className="page-title"' },
  { name: "page sub",   re: /<p className="mt-1 text-sm text-\[var\(--dim\)\]">/g, to: '<p className="page-sub">' },
];

const totals = new Map<string, number>();
let touched = 0;
for (const root of ROOTS) {
  for (const rel of files(root)) {
    const abs = join(ROOT, rel);
    const before = readFileSync(abs, "utf8");
    let after = before;
    for (const r of RULES) {
      const n = (after.match(r.re) ?? []).length;
      if (!n) continue;
      totals.set(r.name, (totals.get(r.name) ?? 0) + n);
      after = after.replace(r.re, r.to);
    }
    if (after !== before) {
      touched++;
      if (!DRY) writeFileSync(abs, after);
    }
  }
}
for (const [k, v] of [...totals.entries()].sort((a, b) => b[1] - a[1])) console.log(String(v).padStart(5), k);
console.log(`${DRY ? "would touch" : "touched"} ${touched} files`);
