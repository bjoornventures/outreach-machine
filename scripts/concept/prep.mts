// The data steps of the Call 2 concept (the /concept skill drives these; Tage Vik's one-off scripts, made general).
//
//   npx tsx scripts/concept/prep.mts dossier   --account "<name or id>"   hub record → _context/Källor – Hubben.md, prints the folder + what exists
//   npx tsx scripts/concept/prep.mts chain     --account "<name or id>"   the six prospect documents (ICP, Brand Map, …) into _context/ (~5 min)
//   npx tsx scripts/concept/prep.mts blueprint --account "<name or id>" [--addendum file.txt]
//                                                                          the Brand Blueprint Google Doc (onboarding template) + Brand Concept.md
// Reads .env.local through scripts/_env.mjs. Worker-only (claude -p, Google Drive).
const { loadEnv } = await import("../_env.mjs");
loadEnv();
const fs = await import("node:fs");
const path = await import("node:path");
const { spawn } = await import("node:child_process");
const { supabaseAdmin: db } = await import("../../lib/supabase");
const { getAccount } = await import("../../lib/accounts");
const { prospectDir, ensureProspectFolders } = await import("../../lib/prospect-vault");
const { findCallTranscriptFor } = await import("../../lib/concept");

const [cmd] = process.argv.slice(2);
const opt = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > -1 ? process.argv[i + 1] : undefined; };
const who = opt("account");
if (!cmd || !who || !["dossier", "chain", "blueprint"].includes(cmd)) {
  console.error('usage: prep.mts dossier|chain|blueprint --account "<name or id>" [--addendum file]');
  process.exit(1);
}

// ── the account, by id or by name
const isId = /^[0-9a-f-]{36}$/i.test(who);
const { data: rows, error } = isId
  ? await db.from("accounts").select("id,name").eq("id", who)
  : await db.from("accounts").select("id,name").eq("kind", "prospect").ilike("name", `%${who}%`);
if (error) throw new Error(error.message);
if (!rows?.length) { console.error(`no prospect account matches "${who}"`); process.exit(1); }
if (rows.length > 1) { console.error(`"${who}" matches ${rows.length}: ${rows.map((r) => `${r.name} (${r.id})`).join(", ")}. Pass the id.`); process.exit(1); }
const account = (await getAccount(rows[0].id))!;
ensureProspectFolders(account);
const DIR = prospectDir(account);
const CTX = path.join(DIR, "_context");
const rd = (p: string, max = 30000) => { try { return fs.readFileSync(p, "utf8").slice(0, max); } catch { return ""; } };
const ctxDoc = (n: string, max = 16000) => rd(path.join(CTX, `${n}.md`), max);
/** The prospect's answers to the post-call questions, whatever the file is called (Tage's: "Karls svar på frågorna.md"). */
const answersFile = () => { try { return fs.readdirSync(CTX).find((f) => /svar på frågorna|answers to the questions/i.test(f)) ?? null; } catch { return null; } };

if (cmd === "dossier") {
  const { getPersonTimeline } = await import("../../lib/person-timeline");
  const a = account as unknown as Record<string, unknown>;
  const lines: string[] = [
    "---", "type: prospect-source", `source: the hub (account ${account.id}), written ${new Date().toISOString().slice(0, 16)}`, "---",
    `# ${account.name}: what the hub knows`, "",
    `- Status: ${a.status} · next call: ${a.next_call_at ?? "none"} (${a.next_call_kind ?? "?"})`,
    a.company ? `- Company: ${a.company}` : "", a.website ? `- Website: ${a.website}` : "", a.email ? `- Email: ${a.email}` : "",
  ].filter((l) => l !== "");
  const links = a.research_links as unknown;
  if (Array.isArray(links) && links.length) lines.push("", "## Research links Adam added", ...links.map((l) => `- ${typeof l === "string" ? l : JSON.stringify(l)}`));
  if (a.call_notes) lines.push("", "## Adam's call notes", typeof a.call_notes === "string" ? a.call_notes : JSON.stringify(a.call_notes, null, 1));
  if (account.contact_id) {
    const { data: c, error: cErr } = await db.from("contacts").select("full_name,instagram_handle,linkedin_url,website,headline,location,phone").eq("id", account.contact_id).maybeSingle();
    if (cErr) lines.push("", `(profiles not read: ${cErr.message})`);
    if (c) lines.push("", "## Profiles", ...Object.entries(c).filter(([, v]) => v).map(([k, v]) => `- ${k}: ${v}`));
    const tl = await getPersonTimeline(account.contact_id, { limit: 200 }).catch(() => []);
    const talk = tl.filter((i) => ["message", "email", "note"].includes(i.kind) && i.body).reverse();
    if (talk.length) {
      lines.push("", "## Every message, oldest first (their words after Call 1 hold the answers to the questions)");
      for (const i of talk) lines.push("", `### ${i.at.slice(0, 16).replace("T", " ")} · ${i.direction === "inbound" ? "THEM" : i.direction === "outbound" ? "Adam" : "note"} · ${i.channel ?? i.kind}`, String(i.body).slice(0, 4000));
    }
  }
  fs.mkdirSync(CTX, { recursive: true });
  fs.writeFileSync(path.join(CTX, "Källor – Hubben.md"), lines.join("\n") + "\n");
  const call = findCallTranscriptFor({ full_name: account.name, company: account.company });
  const have = (() => { try { return fs.readdirSync(CTX).filter((f) => f.endsWith(".md")); } catch { return []; } })();
  console.log(JSON.stringify({
    account: { id: account.id, name: account.name, status: a.status, next_call_at: a.next_call_at, language: a.language ?? null, website: a.website ?? null },
    folder: DIR,
    discovery_call: call ? { title: call.title, date: call.date, chars: call.transcript.length } : null,
    answers_file: answersFile(),
    context_files: have,
    blueprint_url: rd(path.join(CTX, "Brand Blueprint.url"), 400).trim() || null,
  }, null, 2));
}

if (cmd === "chain") {
  const { generateAllProspectAssets } = await import("../../lib/prospect-assets");
  const t0 = Date.now();
  const res = await generateAllProspectAssets(account, (key, i, n) => console.log(`[${Math.round((Date.now() - t0) / 1000)}s] ${i + 1}/${n} ${key}`));
  console.log("generated:", res.generated.join(", "), "| failed:", JSON.stringify(res.failed));
}

if (cmd === "blueprint") {
  const { buildConceptPrompt } = await import("../../lib/onboarding/prompts");
  const { loadBlueprintReference, getBlueprintTemplateId, generateTemplatedBlueprint } = await import("../../lib/onboarding/blueprint");
  const { parseConceptBlocks } = await import("../../lib/onboarding/blueprint-blocks");
  const lang = ((account as unknown as { language?: string }).language === "en" ? "en" : "sv") as "sv" | "en";
  const call = findCallTranscriptFor({ full_name: account.name, company: account.company });
  const af = answersFile();
  const answers = af ? rd(path.join(CTX, af), 20000) : "";
  const sources = fs.readdirSync(CTX).filter((f) => /^Källor – /.test(f) && f !== "Källor – Hubben.md").map((f) => `${f.replace(/\.md$/, "").toUpperCase()}:\n${rd(path.join(CTX, f), 7000)}`).join("\n\n");
  const blueprintReference = await loadBlueprintReference(lang);
  const ctx = {
    clientName: account.name, language: lang,
    discoveryTranscript: call?.transcript ?? "",
    combinedTranscript: `${answers ? `THEIR OWN WRITTEN ANSWERS AFTER CALL 1 (their words, they weigh the most):\n${answers}\n\n` : ""}${sources}`,
    websiteContent: ctxDoc("Källor – Webb och erbjudanden", 14000),
    uploadedContent: "",
    blueprintReference,
  } as unknown as Parameters<typeof buildConceptPrompt>[0];
  const bundle = {
    brandMap: ctxDoc("Brand Map"), storyboard: ctxDoc("Källor – Hugo story", 12000) || ctxDoc("Källor – Hennes story", 12000) || ctxDoc("Källor – Story", 12000), icp: ctxDoc("ICP"),
    commsGuidelines: ctxDoc("Communication Guidelines"), offerDocumentation: ctxDoc("Offer"), knowledgeBase: ctxDoc("Research"),
  };
  const addPath = opt("addendum");
  const addendum = addPath ? fs.readFileSync(addPath, "utf8") : "";
  let prompt = buildConceptPrompt(ctx, bundle);
  if (addendum) prompt = prompt.replace("OUTPUT FORMAT — STRICT:", `${addendum}\n\nOUTPUT FORMAT — STRICT:`);
  const run = () => new Promise<string>((resolve) => {
    const { ANTHROPIC_API_KEY: _s, ...env } = process.env;
    const child = spawn(`${process.env.HOME}/.local/bin/claude`, ["-p"], { stdio: ["pipe", "pipe", "pipe"], env, cwd: `${process.env.HOME}/Documents/Claude` });
    child.stdin.write(prompt); child.stdin.end();
    let out = ""; child.stdout.on("data", (d) => (out += d.toString())); child.on("close", () => resolve(out));
  });
  const t0 = Date.now();
  let raw = await run();
  if (!/<concept_blocks>/.test(raw)) { console.log("retry: no blocks"); raw = await run(); }
  const blocks = parseConceptBlocks(raw) as { type: string; text?: string; items?: string[] }[];
  console.log("claude:", Math.round((Date.now() - t0) / 1000) + "s", "blocks:", blocks.length);
  if (!blocks.length) { console.error("no blueprint blocks came back"); process.exit(1); }
  const md = blocks.map((b) => b.type === "h1" ? `\n# ${b.text}\n` : b.type === "h2" ? `\n## ${b.text}\n` : b.type === "h3" ? `\n### ${b.text}\n` : b.items ? b.items.map((i) => `- ${i}`).join("\n") : (b.text ?? "")).join("\n");
  fs.writeFileSync(path.join(CTX, "Brand Concept.md"), `---\ntype: prospect-asset\nasset: Brand Concept\nprospect: ${account.name}\nlanguage: ${lang}\ngenerated: ${new Date().toISOString().slice(0, 10)}\n---\n# Brand Blueprint — ${account.name}\n${md}\n`);
  const templateId = getBlueprintTemplateId(lang);
  if (!templateId || !process.env.GOOGLE_DRIVE_CLIENTS_FOLDER_ID) { console.error("no Blueprint template / Drive folder in the environment: Brand Concept.md written, no Google Doc"); process.exit(1); }
  // the Doc goes into THEIR Drive folder (00 - CLIENTS/LEADS/<name>/01 Brand, made if missing), never loose in 00 - CLIENTS (25 Nov 2026)
  const { blueprintFolderFor } = await import("../../lib/person-drive");
  const folderId = await blueprintFolderFor({ accountId: account.id, name: account.name });
  const outcome = await generateTemplatedBlueprint({ templateId, clientName: account.name, lang, conceptResponse: raw, folderId });
  fs.writeFileSync(path.join(CTX, "Brand Blueprint.url"), outcome.webViewLink, "utf8");
  console.log("DOC:", outcome.webViewLink, `(in https://drive.google.com/drive/folders/${folderId})`);
}
