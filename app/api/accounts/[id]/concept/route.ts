import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import { getAccount } from "@/lib/accounts";
import {
  generateConceptContentFor, scaffoldConcept, findCallTranscriptFor, findClipFiles, conceptDirFor,
  type ConceptSource,
} from "@/lib/concept";
import { readContextDoc, writeContextDoc, writeIndexNote } from "@/lib/prospect-vault";
import type { Account, ConceptState } from "@/lib/tracking-types";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

/**
 * POST /api/accounts/[id]/concept
 *
 * Step 2 of the concept flow: build the concept website.
 *
 * The primary input is the Brand Blueprint written in step 1 — the site PRESENTS a concept, it does
 * not invent one. That ordering is the whole point: the thinking lands in a document Adam can read
 * and correct before it becomes a page he walks a prospect through live.
 *
 * Deploy stays manual. It's outward-facing, and an unlinked folder resolves to the wrong Netlify
 * site unless a local .netlify/state.json is written first.
 */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;

  const account = await getAccount(id);
  if (!account) return NextResponse.json({ error: "account not found" }, { status: 404 });

  const source: ConceptSource = {
    id: account.id,
    full_name: account.name,
    company: account.company,
    website: account.website,
    language: account.language,
    accent: (account.profile_snapshot as { accent_color?: string } | null)?.accent_color ?? null,
  };

  // Blueprint first, transcript second — see generateConceptContentFor.
  const blueprint = readContextDoc(account, "Brand Blueprint");
  const call = findCallTranscriptFor({ full_name: account.name, company: account.company });
  if (!blueprint && !call) {
    return NextResponse.json(
      { error: "Nothing to build from — generate the brand assets first, or attach their call transcript." },
      { status: 400 }
    );
  }

  const clips = findClipFiles({ id: account.id });
  const content = await generateConceptContentFor(
    source,
    call?.transcript ?? "",
    Math.max(1, Math.min(clips.length || 3, 4)),
    blueprint
  );

  const dir = scaffoldConcept(source, content, clips);

  // A readable copy of the page copy lands in the vault too, so the concept can be reviewed in
  // Obsidian next to the blueprint it came from rather than only by running a dev server.
  try {
    writeContextDoc(account, "Concept", conceptMarkdown(account, content, dir));
    writeIndexNote(account);
  } catch (e) {
    console.error(`[concept] vault write for ${account.name} failed:`, e);
  }

  const prev = (account.concept ?? {}) as Partial<ConceptState>;
  const concept: ConceptState = {
    dir,
    url: prev.url ?? null,
    status: prev.status === "deployed" ? "deployed" : "built",
    assets: prev.assets ?? [],
    generated_at: new Date().toISOString(),
  };
  await db.from("accounts").update({ concept }).eq("id", id);

  return NextResponse.json({ dir, concept, clips: clips.length, usedBlueprint: !!blueprint });
}

/** PATCH — record the live URL once Adam has deployed it by hand. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const { url } = (await req.json().catch(() => ({}))) as { url?: string };

  const account = await getAccount(id);
  if (!account) return NextResponse.json({ error: "account not found" }, { status: 404 });

  const prev = (account.concept ?? {}) as Partial<ConceptState>;
  const concept: ConceptState = {
    dir: prev.dir ?? conceptDirFor({ id: account.id, company: account.company, full_name: account.name }),
    url: url?.trim() || null,
    status: url?.trim() ? "deployed" : prev.status ?? "built",
    assets: prev.assets ?? [],
    generated_at: prev.generated_at ?? null,
  };
  await db.from("accounts").update({ concept }).eq("id", id);
  return NextResponse.json(concept);
}

type Content = Awaited<ReturnType<typeof generateConceptContentFor>>;

function conceptMarkdown(account: Account, c: Content, dir: string): string {
  const lines = [
    "---",
    "type: prospect-asset",
    "asset: Concept",
    `prospect: ${account.company ?? account.name}`,
    `language: ${c.lang}`,
    `project: ${dir}`,
    `generated: ${new Date().toISOString().slice(0, 10)}`,
    "---",
    "",
    `# Concept — ${c.brand.name}`,
    "",
    `**${c.hero.headline.replace(/\*/g, "")}**`,
    "",
    c.hero.sub,
    "",
    `## ${c.situation.title}`,
    "",
    c.situation.intro,
    "",
    ...c.situation.pains.flatMap((p) => [`**${p.title}**`, "", p.body, ""]),
    c.situation.closer,
    "",
    `## ${c.plan.title.replace(/\*/g, "")}`,
    "",
    c.plan.intro,
    "",
    ...c.plan.phases.flatMap((p) => [`**${p.n} · ${p.tag} — ${p.title}**`, "", p.body, ""]),
    c.plan.vision.replace(/\*/g, ""),
    "",
    `## ${c.deliver.title.replace(/\*/g, "")}`,
    "",
    c.deliver.body,
    "",
    ...c.deliver.bullets.map((b) => `- ${b}`),
    "",
    "---",
    "",
    `*Page project: \`${dir}\` — \`npm run dev\` on port 4320. Deploy by hand.*`,
    "",
  ];
  return lines.join("\n");
}
