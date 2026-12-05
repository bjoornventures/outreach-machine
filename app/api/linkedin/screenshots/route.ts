import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { route, ok, fail } from "@/lib/api";
import { runClaude } from "@/lib/claude";
import { importAccepted } from "@/lib/accept-import";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

/**
 * Drop screenshots of your LinkedIn connections list → the people in them are imported.
 *
 * ⚠ WHY THIS EXISTS INSTEAD OF A TEXTAREA. The paste-the-names version of this shipped first and
 * was worthless: it asked Adam to read every screenshot and type the names out, which is the whole
 * job. The screenshots ARE the input. He takes them from the top of the newest-first connections
 * list down to the marker, drops them here in order, and stops thinking about it.
 *
 * Order matters and is the caller's responsibility: the FIRST name in the FIRST image becomes the
 * new marker (his most recent connection), so the files must arrive in the order they were taken.
 */

/** A plausible human name — the only shape we accept back from the model. */
const NAME = /^[\p{L}][\p{L}\p{M}'’\-. ]{1,60}$/u;

/**
 * Names come out of a vision pass over prospect-controlled pixels, so they are treated as untrusted
 * text: anything that is not name-shaped is dropped rather than passed on to the importer, which
 * matches on them. A LinkedIn display name can contain anything its owner typed.
 */
function sanitize(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of raw) {
    if (typeof v !== "string") continue;
    const n = v.trim().replace(/\s+/g, " ");
    // A single word cannot be matched against the contact list ("Troy" is not a person), and the
    // importer already learned that lesson the expensive way.
    if (!NAME.test(n) || !n.includes(" ")) continue;
    const k = n.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(n);
  }
  return out;
}

export const POST = route(async (req) => {
  const form = await req.formData().catch(() => null);
  if (!form) return fail("expected a multipart upload", 400);

  const files = form.getAll("images").filter((f): f is File => f instanceof File);
  if (!files.length) return fail("drop at least one screenshot", 400);
  if (files.length > 20) return fail("20 screenshots at a time, please — drop the rest after", 400);

  const dryRun = form.get("dryRun") === "true";

  // turbopackIgnore: a temp dir is not a project path; without the hint Turbopack traced the whole repo into this route.
  const dir = await mkdtemp(path.join(/*turbopackIgnore: true*/ tmpdir(), "li-connections-"));
  try {
    // Written with a zero-padded index so the on-disk order the model reads matches drop order.
    const paths: string[] = [];
    for (const [i, f] of files.entries()) {
      const ext = (f.type.split("/")[1] ?? "png").replace(/[^a-z0-9]/gi, "") || "png";
      const p = path.join(dir, `${String(i).padStart(2, "0")}.${ext}`);
      await writeFile(p, Buffer.from(await f.arrayBuffer()));
      paths.push(p);
    }

    const prompt = `Use the Read tool to look at each of these screenshots of a LinkedIn connections list, IN THIS ORDER:
${paths.map((p, i) => `${i + 1}. ${p}`).join("\n")}

Each screenshot shows a list of people. Extract the FULL NAME of every person, reading top to bottom within each image, and images in the order listed above.

Rules:
- Names only. Ignore job titles, company names, "Message" buttons, connection dates, "1st"/"2nd" degree labels, mutual-connection lines and any UI chrome.
- Keep the exact spelling and accents as shown. Do not translate, reorder or normalise them.
- A person may appear across two screenshots where they overlap — list them once.
- If an entry is cut off and you cannot read the whole name, skip it rather than guessing.

OUTPUT CONTRACT: respond with ONLY a JSON array of strings, in order. No prose, no markdown fences.`;

    // Read is scoped to the temp files we just wrote and nothing else is needed; no MCP.
    const raw = await runClaude({
      prompt, allowedTools: ["Read"], timeoutMs: 420_000, noMcp: true,
    });

    const match = raw.match(/\[[\s\S]*\]/);
    if (!match) return fail("could not read any names out of those screenshots", 422);

    let parsed: unknown;
    try { parsed = JSON.parse(match[0]); }
    catch { return fail("could not read any names out of those screenshots", 422); }

    const names = sanitize(parsed);
    if (!names.length) return fail("no readable names in those screenshots", 422);

    const result = await importAccepted(names.join("\n"), { dryRun });
    return ok({ ok: true, names, result });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});
