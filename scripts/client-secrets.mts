// A CLIENT's API keys — stored encrypted in the database, never on this machine.
//
// Alessandro, 19 Jul 2026, answering Adam's question about exactly this: "Never on the computer —
// in the database, encrypted variables." And on why it matters to the client: "imagine somebody
// uses Stripe to connect payments — through the key, maybe I can read their Stripe data without
// having to log into their account. So it's like a secret backdoor password."
//
// ── THIS IS THE OTHER STORE, AND THE DISTINCTION MATTERS ─────────────────────
//
//   scripts/secrets.mts     → ADAM's keys      → macOS Keychain
//   this                    → a CLIENT's keys  → `client_secrets`, pgp_sym_encrypt
//
// Adam's own keys are NOT in the database, and that is deliberate rather than inconsistent: the
// apps need those keys in order to reach the database at all, so keeping them there would be
// circular. A client's keys have no such problem — the app is already connected by the time it
// needs them.
//
// The master key lives in the Keychain and is passed per call, so the database cannot decrypt
// itself and the nightly backup that lands in Drive carries ciphertext only.
//
//   npx tsx scripts/client-secrets.mts list                      every account with secrets
//   npx tsx scripts/client-secrets.mts list Clientone                one account's key NAMES
//   npx tsx scripts/client-secrets.mts set Clientone STRIPE_API_KEY  prompts, or reads stdin
//   npx tsx scripts/client-secrets.mts get Clientone STRIPE_API_KEY  prints the value — be deliberate
//   npx tsx scripts/client-secrets.mts rm  Clientone STRIPE_API_KEY

const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { listSecrets, setSecret, getSecret, deleteSecret, secretsConfigured } = await import("../lib/client-secrets");

const [cmd, who, key] = process.argv.slice(2);

if (!secretsConfigured()) {
  console.error("SECRETS_MASTER_KEY is missing. It lives in the macOS Keychain — run:\n  npx tsx scripts/secrets.mts status");
  process.exit(1);
}

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");

/** Resolve "Clientone", "clientco", "Erik" to one account, or fail loudly rather than guess. */
async function resolve(name: string): Promise<{ id: string; label: string }> {
  const { data } = await db.from("accounts").select("id, name, company");
  const rows = (data ?? []) as { id: string; name: string; company: string | null }[];
  const hits = rows.filter((r) => norm(r.company ?? "").includes(norm(name)) || norm(r.name).includes(norm(name)));
  if (!hits.length) { console.error(`No account matches "${name}".`); process.exit(1); }
  if (hits.length > 1) {
    console.error(`"${name}" matches ${hits.length} accounts — be more specific:`);
    for (const h of hits) console.error(`   ${h.company ?? h.name}`);
    process.exit(1);
  }
  return { id: hits[0].id, label: hits[0].company ?? hits[0].name };
}

/** Never an argv — process arguments are readable by every process on this machine via ps. */
async function readSecret(label: string): Promise<string> {
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(Buffer.from(c));
    return Buffer.concat(chunks).toString("utf8").trim();
  }
  const readline = await import("node:readline");
  return new Promise<string>((resolve2) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const mutable = rl as unknown as { _writeToOutput: (s: string) => void };
    const original = mutable._writeToOutput.bind(rl);
    let muted = false;
    mutable._writeToOutput = (str: string) => { if (!muted) original(str); };
    rl.question(`${label}: `, (a) => { rl.close(); process.stdout.write("\n"); resolve2(a.trim()); });
    muted = true;
  });
}

if (cmd === "list" && !who) {
  const { data } = await db.from("client_secrets").select("account_id, key_name");
  const rows = (data ?? []) as { account_id: string; key_name: string }[];
  if (!rows.length) { console.log("No client secrets stored yet."); process.exit(0); }
  const { data: accts } = await db.from("accounts").select("id, name, company");
  const label = new Map((accts as { id: string; name: string; company: string | null }[]).map((a) => [a.id, a.company ?? a.name]));
  const grouped = new Map<string, string[]>();
  for (const r of rows) grouped.set(label.get(r.account_id) ?? r.account_id, [...(grouped.get(label.get(r.account_id) ?? r.account_id) ?? []), r.key_name]);
  for (const [k, v] of [...grouped].sort()) console.log(`  ${k.padEnd(30)} ${v.sort().join(", ")}`);
} else if (cmd === "list") {
  const a = await resolve(who);
  const rows = await listSecrets(a.id);
  console.log(rows.length ? `${a.label} — ${rows.length} secret(s):` : `${a.label} has no secrets stored.`);
  // NAMES only. A list command that printed values would make a screenshare a credential leak.
  for (const r of rows) console.log(`  ${r.key_name.padEnd(28)} added ${r.created_at.slice(0, 10)}${r.rotated_at ? `, rotated ${r.rotated_at.slice(0, 10)}` : ""}${r.note ? `  — ${r.note}` : ""}`);
} else if (cmd === "set") {
  if (!key) { console.error("usage: client-secrets.mts set <account> <KEY_NAME>"); process.exit(1); }
  const a = await resolve(who);
  const value = await readSecret(`Value for ${key} (${a.label})`);
  if (!value) { console.error("Empty value — nothing written."); process.exit(1); }
  await setSecret(a.id, key, value);
  const back = await getSecret(a.id, key);
  console.log(back === value
    ? `✓ ${key} encrypted and stored for ${a.label}; decrypts back identical.`
    : `⚠ stored but the readback DIFFERS — do not rely on it.`);
} else if (cmd === "get") {
  if (!key) { console.error("usage: client-secrets.mts get <account> <KEY_NAME>"); process.exit(1); }
  const a = await resolve(who);
  const v = await getSecret(a.id, key);
  if (v === null) { console.error(`${a.label} has no secret called ${key}.`); process.exit(1); }
  process.stdout.write(v + "\n");
} else if (cmd === "rm") {
  if (!key) { console.error("usage: client-secrets.mts rm <account> <KEY_NAME>"); process.exit(1); }
  const a = await resolve(who);
  await deleteSecret(a.id, key);
  console.log(`Removed ${key} from ${a.label}.`);
} else {
  console.log("usage: client-secrets.mts list [account] | set <account> <KEY> | get <account> <KEY> | rm <account> <KEY>");
  process.exit(1);
}
