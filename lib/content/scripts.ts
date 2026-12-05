import fs from "fs";
import path from "path";
import { supabaseAdmin, type Script, type ScriptFormat } from "@/lib/content/supabase";
import { vaultPath } from "@/lib/runtime";

const VAULT = vaultPath();

function clientScriptsDir(vaultFolder: string): string {
  return path.join(VAULT, vaultFolder, "Scripts");
}

/** List scripts for a client from Supabase, falling back to vault if DB empty */
export async function listScripts(accountId: string): Promise<Script[]> {
  const { data } = await supabaseAdmin
    .from("scripts")
    .select("*")
    .eq("account_id", accountId)
    .order("created_at", { ascending: false });
  return (data as Script[]) ?? [];
}

/** Read a script's content — prefer DB, fall back to vault file */
export async function getScriptContent(script: Script): Promise<string> {
  if (script.vault_path && fs.existsSync(script.vault_path)) {
    return fs.readFileSync(script.vault_path, "utf8");
  }
  return script.content;
}

/**
 * Save/update a script — writes to both Supabase and the vault .md file.
 * If vault_path is null, creates a new file in the client's Scripts folder.
 */
export async function saveScript(params: {
  id?: string;
  accountId: string;
  vaultFolder: string;
  title: string;
  format: ScriptFormat;
  content: string;
  vaultPath?: string;
  sourceUrl?: string;
}): Promise<Script> {
  const { id, accountId, vaultFolder, title, format, content, sourceUrl } = params;

  const date = new Date().toISOString().slice(0, 10);
  const safeName = title.replace(/[^a-zA-Z0-9\s-]/g, "").trim().replace(/\s+/g, "_");
  const fileName = `${date}_${format}_${safeName}.md`;
  const scriptsDir = clientScriptsDir(vaultFolder);
  const vaultPath = params.vaultPath ?? path.join(scriptsDir, fileName);

  // Ensure Scripts dir exists
  fs.mkdirSync(scriptsDir, { recursive: true });

  // Write to vault
  fs.writeFileSync(vaultPath, content, "utf8");

  // A swallowed insert/update error here returned null — the caller then reported the
  // useless "script wasn't saved". Throw the real DB message instead so it reaches the UI.
  if (id) {
    // Update existing
    const { data, error } = await supabaseAdmin
      .from("scripts")
      .update({ title, content, vault_path: vaultPath, status: "draft", updated_at: new Date().toISOString() })
      .eq("id", id)
      .select()
      .single();
    if (error) throw new Error(`couldn't update the script: ${error.message}`);
    return data as Script;
  } else {
    // Insert new
    const { data, error } = await supabaseAdmin
      .from("scripts")
      .insert({
        account_id: accountId,
        title,
        format,
        content,
        vault_path: vaultPath,
        source_url: sourceUrl ?? null,
        status: "draft",
      })
      .select()
      .single();
    if (error) throw new Error(`couldn't save the script: ${error.message}`);
    return data as Script;
  }
}

/**
 * Ingest a newly-written vault .md into the DB (called after /script skill runs).
 * Scans the Scripts dir for files newer than `since` and upserts them.
 */
export async function ingestNewVaultScripts(
  accountId: string,
  vaultFolder: string,
  since: Date
): Promise<Script[]> {
  const dir = clientScriptsDir(vaultFolder);
  if (!fs.existsSync(dir)) return [];

  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => {
      const full = path.join(dir, f);
      const stat = fs.statSync(full);
      return { name: f, path: full, mtime: stat.mtime };
    })
    .filter((f) => f.mtime >= since);

  const inserted: Script[] = [];
  for (const file of files) {
    const content = fs.readFileSync(file.path, "utf8");
    const title = file.name.replace(/\.md$/, "");
    const format = detectFormat(file.name);

    const { data } = await supabaseAdmin
      .from("scripts")
      .upsert(
        {
          account_id: accountId,
          title,
          format,
          content,
          vault_path: file.path,
          status: "draft",
        },
        { onConflict: "vault_path" }
      )
      .select()
      .single();
    if (data) inserted.push(data as Script);
  }
  return inserted;
}

function detectFormat(filename: string): ScriptFormat {
  const lower = filename.toLowerCase();
  if (lower.includes("shortform") || lower.includes("short_form") || lower.includes("short-form"))
    return "short-form";
  if (lower.includes("youtube")) return "youtube";
  if (lower.includes("datapost") || lower.includes("data_post") || lower.includes("data-post"))
    return "data-post";
  if (lower.includes("news")) return "news-post";
  if (lower.includes("quote") || lower.includes("facts")) return "quote-post";
  return "short-form";
}
