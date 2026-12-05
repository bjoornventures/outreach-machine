// Adam's OWN keys, out of .env files and into the macOS Keychain.
//
// The client half of "never on the computer" is lib/client-secrets.ts. This is the other half: the
// four apps under ~/Documents/Claude each keep a plaintext .env.local, and outreach-dashboard kept
// FOUR more — .env.local.bak-20260703, -20260708-203719, -20260820, -20260907-merge — each a full,
// unrotated copy of live SMTP passwords and service-role keys sitting next to the live one. Backups
// of secrets age badly: they are still valid long after anyone remembers making them.
//
// After `import`, the Keychain is the store and .env.local is a DERIVED file that `load`
// regenerates. Losing it, or shredding it, costs nothing.
//
//   npx tsx scripts/secrets.mts status              what is in the Keychain vs on disk
//   npx tsx scripts/secrets.mts import --dry-run    what would be imported, touch nothing
//   npx tsx scripts/secrets.mts import --apply      copy .env files into the Keychain
//   npx tsx scripts/secrets.mts import --apply --shred-backups   ...and destroy the .bak copies
//   npx tsx scripts/secrets.mts load                regenerate every app's .env.local
//   npx tsx scripts/secrets.mts load --app outreach-dashboard
//
//   npx tsx scripts/secrets.mts set STRIPE_KEY --app outreach-dashboard   ADD ONE KEY
//   npx tsx scripts/secrets.mts rm  STRIPE_KEY --app outreach-dashboard   remove one
//
// `set` prompts for the value with the echo turned off, or reads stdin when piped. The value is
// NEVER an argv: arguments are readable by every process on this machine via ps, which is a smaller
// version of the problem this whole script exists to fix.
//
// ── WHY `security -i` AND NOT `security add-generic-password -w <value>` ──────
// Arguments to a process are readable by every process on the machine via ps. Writing a
// service-role key as an argv is a smaller version of the problem this script exists to fix.
// In interactive mode the command is read from stdin, so the value never appears in argv.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = "/Users/you/workspace";

/** Every env file this machine has, and the Keychain service that backs it. */
const APPS = [
  { app: "outreach-dashboard", file: path.join(ROOT, "outreach-dashboard/.env.local") },
  { app: "client-dashboard", file: path.join(ROOT, "client-dashboard/.env.local") },
  { app: "onboarding-portal", file: path.join(ROOT, "onboarding-portal/.env.local") },
  { app: "workspace", file: path.join(ROOT, ".env.api") },
] as const;

const service = (app: string) => `bjoorn-${app}`;
/**
 * The Keychain has no "list every account for this service" that doesn't prompt, so each app keeps
 * an index entry naming its own variables. Without it, `load` could not know what to write.
 */
const INDEX_KEY = "__VARS__";

// ── Keychain ─────────────────────────────────────────────────────────────────

/**
 * Everything is stored base64 behind a marker prefix, and that is not belt-and-braces.
 *
 * `security find-generic-password -w` prints a value back as HEX, with no marker of any kind, the
 * moment it contains a byte outside ASCII. OWNER_NAME ("Adam Bjöörn") came back as
 * 4164616d20426ac3b6c3b6726e on the first import and failed its own readback check. Hex-decoding
 * on the way out is not a fix either: a 32-character hex API key is indistinguishable from an
 * encoded value, so that rule would silently corrupt exactly the kind of secret this script exists
 * to protect. Base64 with a prefix makes every stored value pure ASCII, so the hex path is never
 * taken, and the prefix means a value written by an older version is still readable.
 */
const B64 = "b64:";

function kcSet(app: string, key: string, value: string): void {
  const stored = B64 + Buffer.from(value, "utf8").toString("base64");
  // -U updates in place rather than erroring on an existing item. Interactive mode keeps the
  // value out of argv, where any process on the machine could read it via ps.
  execFileSync("security", ["-i"], {
    input: `add-generic-password -a ${JSON.stringify(key)} -s ${JSON.stringify(service(app))} -w ${JSON.stringify(stored)} -U\n`,
    stdio: ["pipe", "ignore", "pipe"],
  });
}

function kcGet(app: string, key: string): string | null {
  let raw: string;
  try {
    raw = execFileSync("security", ["find-generic-password", "-a", key, "-s", service(app), "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).replace(/\n$/, "");
  } catch {
    return null;
  }
  return raw.startsWith(B64) ? Buffer.from(raw.slice(B64.length), "base64").toString("utf8") : raw;
}

const kcVars = (app: string): string[] => (kcGet(app, INDEX_KEY) || "").split(",").filter(Boolean);

// ── .env parsing ─────────────────────────────────────────────────────────────
//
// Deliberately the SAME rules as scripts/_env.mjs, which mirrors dotenv. A second parser that
// disagreed about trailing comments is exactly the bug that once silently corrupted APP_PASSWORD
// and VAULT_PATH — see the comment at the top of _env.mjs.

function parseEnvFile(file: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    const quoted =
      (v.startsWith('"') && v.endsWith('"') && v.length >= 2) ||
      (v.startsWith("'") && v.endsWith("'") && v.length >= 2);
    if (quoted) v = v.slice(1, -1);
    else {
      const hash = v.search(/\s#/);
      if (hash !== -1) v = v.slice(0, hash).trim();
    }
    out.set(m[1], v);
  }
  return out;
}

/** Values with a `#`, a quote or whitespace have to be re-quoted or the file won't round-trip. */
function envLine(k: string, v: string): string {
  return /[\s"'#]/.test(v) ? `${k}="${v.replace(/"/g, '\\"')}"` : `${k}=${v}`;
}

const mask = (v: string) => (v.length <= 8 ? "•".repeat(v.length) : `${v.slice(0, 3)}…${v.slice(-2)} (${v.length})`);

// ── commands ─────────────────────────────────────────────────────────────────

function backupFiles(): string[] {
  const found: string[] = [];
  for (const { file } of APPS) {
    const dir = path.dirname(file);
    const base = path.basename(file);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith(`${base}.bak`) || (f.startsWith(base) && f !== base && /bak|copy|old/i.test(f))) {
        found.push(path.join(dir, f));
      }
    }
  }
  return found;
}

function cmdStatus(): void {
  for (const { app, file } of APPS) {
    const onDisk = parseEnvFile(file);
    const inKc = kcVars(app);
    const missing = [...onDisk.keys()].filter((k) => !inKc.includes(k));
    // "in sync" is the wrong word when there is no file: an absent .env.local is the GOAL state,
    // not a comparison that happened to match. Saying "in sync" for disk=0 reads as though the two
    // were checked against each other, which would make an empty Keychain look fine too.
    const verdict =
      inKc.length === 0 ? "NOT IMPORTED — run `secrets.mts import --apply`"
      : onDisk.size === 0 ? "no file on disk — Keychain is the store ✓"
      : missing.length ? `⚠ on disk but NOT in the Keychain: ${missing.join(", ")}`
      : "file present and fully backed by the Keychain (safe to delete)";
    console.log(
      `${app.padEnd(20)} disk=${String(onDisk.size).padStart(3)}  keychain=${String(inKc.length).padStart(3)}  ${verdict}`
    );
  }
  const master = kcGet("workspace", "SECRETS_MASTER_KEY");
  console.log(`\nSECRETS_MASTER_KEY   ${master ? `present (${master.length} chars)` : "MISSING — generated on first import"}`);
  const baks = backupFiles();
  console.log(
    baks.length
      ? `\n⚠  ${baks.length} plaintext backup file(s) still on disk:\n${baks.map((b) => `     ${b}`).join("\n")}`
      : "\nNo plaintext backup files on disk."
  );
}

function cmdImport(apply: boolean, shred: boolean, only?: string): void {
  if (!apply) console.log("--dry-run: nothing will be written.\n");

  for (const { app, file } of APPS) {
    if (only && only !== app) continue;
    const vars = parseEnvFile(file);
    if (!vars.size) {
      console.log(`${app}: no ${path.basename(file)} — skipped`);
      continue;
    }
    console.log(`${app}  (${vars.size} vars from ${file})`);
    for (const [k, v] of vars) {
      console.log(`   ${k.padEnd(34)} ${mask(v)}`);
      if (apply) kcSet(app, k, v);
    }
    if (apply) {
      kcSet(app, INDEX_KEY, [...vars.keys()].join(","));
      // Verify before anyone deletes anything: read every value back and compare.
      const bad = [...vars.entries()].filter(([k, v]) => kcGet(app, k) !== v).map(([k]) => k);
      console.log(bad.length ? `   ⚠ MISMATCH on readback: ${bad.join(", ")}` : `   ✓ ${vars.size} verified in Keychain`);
    }
    console.log("");
  }

  // The master key for client_secrets. Generated once, here, because this is the only command that
  // already has the Keychain open — and because a key that has never been in a file cannot leak
  // from one.
  if (apply && !kcGet("workspace", "SECRETS_MASTER_KEY")) {
    const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");
    kcSet("workspace", "SECRETS_MASTER_KEY", key);
    const idx = new Set(kcVars("workspace"));
    idx.add("SECRETS_MASTER_KEY");
    kcSet("workspace", INDEX_KEY, [...idx].join(","));
    console.log("Generated SECRETS_MASTER_KEY (32 bytes) and stored it in the Keychain.\n");
  }

  const baks = backupFiles();
  if (!baks.length) return;
  if (!shred) {
    console.log(`${baks.length} plaintext backup file(s) left in place. Re-run with --shred-backups to destroy them:`);
    baks.forEach((b) => console.log(`   ${b}`));
    return;
  }
  for (const b of baks) {
    if (!apply) {
      console.log(`would shred ${b}`);
      continue;
    }
    // Overwrite before unlinking. On APFS this is not a guarantee against forensic recovery, but it
    // does stop the obvious case: the bytes being readable in place a second after the unlink.
    try {
      const size = fs.statSync(b).size;
      fs.writeFileSync(b, Buffer.alloc(size, 0));
      fs.unlinkSync(b);
      console.log(`shredded ${b}`);
    } catch (e) {
      console.log(`could not shred ${b}: ${(e as Error).message}`);
    }
  }
}

function cmdLoad(only?: string): void {
  for (const { app, file } of APPS) {
    if (only && only !== app) continue;
    const vars = kcVars(app);
    if (!vars.length) {
      console.log(`${app}: nothing in the Keychain — run \`secrets.mts import --apply\` first`);
      continue;
    }
    const lines = [
      "# GENERATED by scripts/secrets.mts from the macOS Keychain. Do not edit; edit the Keychain.",
      `# service: ${service(app)}   regenerate: npx tsx scripts/secrets.mts load --app ${app}`,
      "",
    ];
    let missing = 0;
    for (const k of vars) {
      const v = kcGet(app, k);
      if (v === null) {
        missing++;
        continue;
      }
      lines.push(envLine(k, v));
    }
    // Every app needs the master key to reach client_secrets; it is stored once, under workspace.
    const master = kcGet("workspace", "SECRETS_MASTER_KEY");
    if (master && !vars.includes("SECRETS_MASTER_KEY")) lines.push(envLine("SECRETS_MASTER_KEY", master));

    fs.writeFileSync(file, `${lines.join("\n")}\n`, { mode: 0o600 });
    console.log(`${app.padEnd(20)} wrote ${vars.length - missing} vars → ${file}${missing ? `  (${missing} missing)` : ""}`);
  }
}

/**
 * Read a secret without it ever appearing in argv, in a log, or on screen.
 * Piped stdin wins (so `pbpaste | secrets.mts set FOO` works); otherwise prompt with echo off.
 */
async function readSecret(label: string): Promise<string> {
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(Buffer.from(c));
    return Buffer.concat(chunks).toString("utf8").trim();
  }
  const readline = await import("node:readline");
  return new Promise<string>((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    // Swallow the echoed characters so the value never lands in the terminal's scrollback.
    const mutable = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
    const original = mutable._writeToOutput.bind(rl);
    let muted = false;
    mutable._writeToOutput = (str: string) => { if (!muted) original(str); };
    rl.question(`${label}: `, (answer) => { rl.close(); process.stdout.write("\n"); resolve(answer.trim()); });
    muted = true;
  });
}

async function cmdSet(app: string, key: string): Promise<void> {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) { console.error(`"${key}" is not a valid variable name.`); process.exit(1); }
  const value = await readSecret(`Value for ${key} (${service(app)})`);
  if (!value) { console.error("Empty value — nothing written."); process.exit(1); }

  kcSet(app, key, value);
  // The index is what `load` and keychain-env.mjs enumerate; a key missing from it is a key no app
  // will ever see, which fails silently at the worst possible moment.
  const idx = new Set(kcVars(app));
  idx.add(key);
  kcSet(app, INDEX_KEY, [...idx].join(","));

  const back = kcGet(app, key);
  console.log(back === value
    ? `✓ ${key} stored in ${service(app)} and read back identical (${mask(value)}).`
    : `⚠ ${key} stored but the readback DIFFERS — do not rely on it.`);
  console.log(`  ${idx.size} var(s) now in this app's Keychain index.`);
  console.log(`  Nothing on disk changed. Restart the app (npm run dev) to pick it up.`);
}

function cmdRm(app: string, key: string): void {
  const idx = new Set(kcVars(app));
  if (!idx.has(key)) { console.log(`${key} is not in ${service(app)} — nothing to do.`); return; }
  try {
    execFileSync("security", ["delete-generic-password", "-a", key, "-s", service(app)], { stdio: "ignore" });
  } catch { /* already gone; the index update below is what actually matters */ }
  idx.delete(key);
  kcSet(app, INDEX_KEY, [...idx].join(","));
  console.log(`Removed ${key} from ${service(app)}. ${idx.size} var(s) left.`);
}

// ── entry ────────────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const cmd = argv[0];
const flag = (n: string) => argv.includes(n);
const value = (n: string) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : undefined;
};

if (cmd === "status") cmdStatus();
else if (cmd === "import") cmdImport(flag("--apply"), flag("--shred-backups"), value("--app"));
else if (cmd === "load") cmdLoad(value("--app"));
else if (cmd === "set") await cmdSet(value("--app") ?? "outreach-dashboard", argv[1]);
else if (cmd === "rm") cmdRm(value("--app") ?? "outreach-dashboard", argv[1]);
else {
  console.log("usage: secrets.mts status | import [--apply] [--shred-backups] [--app X] | load [--app X]");
  console.log("       secrets.mts set <KEY> [--app X]   |  secrets.mts rm <KEY> [--app X]");
  console.log("       apps: outreach-dashboard (default), client-dashboard, onboarding-portal, workspace");
  process.exit(1);
}
