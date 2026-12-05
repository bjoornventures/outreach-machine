// "Tell me what happened" (31 Oct 2026). Adam, about the CRM: "If I have any meetings in person … I can just
// tell it to you here in the CRM, getting as much information about the client in theirs as possible."
//
// The note lands on the person's timeline at once (lib/crm-log.ts, works hosted too). This job is the Mac's
// half: Claude reads the note against the record and files it. It fills EMPTY fields only (company, phone,
// Instagram…), adds the facts to the standing notes, sets where/when they met, sets the next step as a
// reminder (plus a to-do when they have an engagement), and counts a real conversation as a touch so the
// CRM's warmth moves. What it did goes back on the timeline as one short line.
//
// Its own lane and lock, not the person drain: that one can sit on a 20-minute clip render, and a note
// should be filed in seconds.

import { supabaseAdmin as db } from "@/lib/supabase";
import { runClaude, extractJson, JSON_CONTRACT } from "@/lib/claude";
import { requireWorker } from "@/lib/runtime";
import { getPerson, updatePerson, addNote, addReminder, type PersonPatch } from "@/lib/people";
import { ensureTodo } from "@/lib/path-todos";

export const NOTE_ORDER = "Read the note for ";

type Order = { id: string; title: string; contact_id: string; steps: { label: string; done?: boolean }[]; blocked_reason: string | null };

interface Filed {
  summary?: string;
  interaction?: boolean;
  happened_on?: string | null;
  met_in_person?: boolean;
  met_where?: string | null;
  fields?: Partial<Record<(typeof FIELDS)[number], string | null>>;
  facts?: string[];
  relationship?: "prospect" | "network" | "partner" | null;
  next_step?: { text?: string; due_on?: string | null } | null;
}

const FIELDS = ["company", "title", "email", "phone", "whatsapp", "instagram_handle", "linkedin_url", "website", "youtube_url", "tiktok_handle", "facebook_url", "location", "country"] as const;

let draining = false;

export async function drainNoteOrders(limit = 5): Promise<{ done: number; failed: number }> {
  requireWorker("reading notes");
  if (draining) return { done: 0, failed: 0 };
  draining = true;
  let done = 0, failed = 0;
  try {
    const { data } = await db.from("work_orders").select("id,title,contact_id,steps,blocked_reason")
      .eq("needs", "worker").eq("status", "running").like("title", `${NOTE_ORDER}%`).not("contact_id", "is", null)
      .order("created_at", { ascending: true }).limit(limit);
    for (const o of (data ?? []) as Order[]) {
      try {
        const line = await readNote(o);
        await db.from("work_orders").update({
          status: "done", step_done: o.steps.length, steps: o.steps.map((s) => ({ ...s, done: true })),
          blocked_reason: line.slice(0, 500), updated_at: new Date().toISOString(),
        }).eq("id", o.id);
        done++;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        await db.from("work_orders").update({ status: "failed", blocked_reason: msg.slice(0, 500), updated_at: new Date().toISOString() }).eq("id", o.id);
        failed++;
      }
    }
  } finally { draining = false; }
  return { done, failed };
}

const iso = (d: string | null | undefined) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) ? d : null);
/** Adam lives in Bali: "today" and "Tuesday" are his days, not UTC's. */
const baliToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

async function readNote(o: Order): Promise<string> {
  const noteId = o.blocked_reason?.match(/note ([0-9a-f-]{36})/)?.[1];
  const person = await getPerson(o.contact_id);
  if (!person) throw new Error("person no longer exists");
  const { data: noteRow } = noteId
    ? await db.from("messages").select("id,body,occurred_at").eq("id", noteId).maybeSingle()
    : { data: null };
  const note = noteRow as { id: string; body: string; occurred_at: string } | null;
  if (!note?.body?.trim()) throw new Error("the note is gone");

  const today = baliToday();
  const weekday = new Date(`${today}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
  const known = FIELDS.map((k) => `${k}: ${(person as unknown as Record<string, unknown>)[k] ?? "(empty)"}`).join("\n");

  const prompt = `Adam Bjöörn runs Bjoorn Ventures (personal brands and content for coaches and founders). He just told his CRM what happened with one person, by voice, so the words can be messy (speech-to-text, Swedish or English, half sentences). File it.

TODAY: ${weekday} ${today} (Bali time). Resolve "yesterday", "on Tuesday", "next week" against this date.

THE PERSON
Name: ${person.full_name ?? "unknown"}
Relationship: ${person.relationship}${person.dream100 ? " (Dream 100)" : ""}${person.account ? `, engagement: ${person.account.kind} (${person.account.status})` : ""}
Met: ${[person.met_where, person.met_at].filter(Boolean).join(", ") || "(not recorded)"}
${known}
Standing notes so far:
${person.notes?.trim() || "(none)"}

WHAT ADAM SAID
${note.body.slice(0, 8000)}

Return a JSON object:
{
 "summary": "one plain line of what happened, max 15 words",
 "interaction": true if Adam actually talked to or met them (call, meeting, chat, message); false for a plan or a thought,
 "happened_on": "YYYY-MM-DD" when the interaction was, or null,
 "met_in_person": true only when they met face to face,
 "met_where": "where they met (café, event, gym, a dinner…)" or null,
 "fields": { ${FIELDS.map((k) => `"${k}": null`).join(", ")} }  // ONLY values Adam actually said (a number, a handle, a company name). Never guess, never repeat what is already there.
 "facts": ["short facts worth remembering about them: what they do, their business and numbers, goals, problems, budget, family, interests, what they asked for"],  // each under 20 words, only from what he said, nothing already in the standing notes
 "relationship": "prospect" when they could become a paying client, "partner" for a collaborator or referral source, "network" for everyone else, or null to leave it,
 "next_step": { "text": "the one next thing Adam should do, starting with a verb, max 12 words", "due_on": "YYYY-MM-DD" or null } or null when there is nothing to do
}${JSON_CONTRACT}`;

  const out = await runClaude({ prompt, noMcp: true, timeoutMs: 180_000 });
  const f = extractJson(out) as Filed | null;
  if (!f) throw new Error("nothing came back from the note");

  const filled: string[] = [];
  const patch: PersonPatch = {};
  for (const k of FIELDS) {
    const v = f.fields?.[k];
    if (typeof v !== "string" || !v.trim()) continue;
    const cur = (person as unknown as Record<string, unknown>)[k];
    if (cur != null && String(cur).trim()) continue;   // never overwrite what is there
    patch[k] = v.trim();
    filled.push(`${k.replace(/_(handle|url)$/, "").replace("_", " ")} ${v.trim()}`);
  }
  const happened = iso(f.happened_on) ?? (f.interaction ? today : null);
  if (f.met_in_person) {
    if (!person.met_where && f.met_where?.trim()) { patch.met_where = f.met_where.trim(); filled.push(`met at ${f.met_where.trim()}`); }
    if (!person.met_at && happened) patch.met_at = happened;
    if (!person.crm_group && !person.dream100) patch.crm_group = "in_person";
  }
  // only ever lift the relationship (a lead met over coffee becomes network or a prospect, never the other way)
  const RANK: Record<string, number> = { lead: 0, past: 0, network: 1, partner: 2, prospect: 2, client: 3 };
  if (f.relationship && (RANK[f.relationship] ?? 0) > (RANK[person.relationship] ?? 0)) patch.relationship = f.relationship;
  const facts = (f.facts ?? []).map((s) => String(s).trim()).filter((s) => s && !(person.notes ?? "").includes(s)).slice(0, 12);
  if (facts.length) {
    patch.notes = `${person.notes?.trim() ? `${person.notes.trim()}\n\n` : ""}${today}\n${facts.map((s) => `- ${s}`).join("\n")}`;
  }
  if (Object.keys(patch).length) await updatePerson(person.id, patch);

  // A real conversation is a touch: the CRM's warmth reads the last one.
  if (f.interaction && happened) {
    const at = new Date(`${happened}T12:00:00+08:00`).toISOString();
    if (!person.last_inbound_at || person.last_inbound_at < at) {
      await db.from("contacts").update({ last_inbound_at: at }).eq("id", person.id);
    }
  }

  let next = "";
  const step = f.next_step?.text?.trim();
  if (step) {
    const due = iso(f.next_step?.due_on) ?? new Date(Date.parse(`${today}T12:00:00Z`) + 864e5).toISOString().slice(0, 10);
    await addReminder(person.id, { label: step, due_at: new Date(`${due}T09:00:00+08:00`).toISOString() });
    if (person.account) await ensureTodo(person.account.id, { text: `${person.first_name ?? person.full_name}: ${step}`, dueOn: due });
    next = `next: ${step} (${due})`;
  }

  const line = [f.summary?.trim(), filled.length ? `filled ${filled.join(", ")}` : null, facts.length ? `${facts.length} fact${facts.length > 1 ? "s" : ""} to the notes` : null, next || null]
    .filter(Boolean).join(" · ");
  await addNote(person.id, `Filed by the Mac: ${line || "nothing new to file"}`);
  return line || "nothing new to file";
}
