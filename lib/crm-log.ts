// "Tell me what happened" (31 Oct 2026): the hub's half, so it works on the hosted hub too. The note goes on
// the person's timeline right away (a new person is created first when the name is new) and a work order
// asks the Mac to file it (lib/worker/note-jobs.ts). On the Mac the job starts at once; hosted, the 5-minute
// tick picks it up.

import { db } from "@/lib/db";
import { isHosted } from "@/lib/runtime";
import { addNote, createPerson, getPerson } from "@/lib/people";

export interface LogInput { person_id?: string | null; name?: string | null; text: string }
export interface LogResult { person_id: string; name: string; created: boolean; note_id: string; order_id: string | null }

export async function logWhatHappened(input: LogInput): Promise<LogResult> {
  const text = (input.text ?? "").trim();
  if (!text) throw new Error("Say what happened first.");
  let id = input.person_id?.trim() || null;
  let name = "";
  let created = false;
  if (id) {
    const p = await getPerson(id);
    if (!p) throw new Error("That person is gone.");
    name = p.full_name ?? "this person";
  } else {
    const n = (input.name ?? "").trim();
    if (!n) throw new Error("Who was it? Type a name.");
    // someone told about by voice is someone Adam knows: CRM, never the Dream 100 or its outreach
    const p = await createPerson({ full_name: n, relationship: "prospect", dream100: false });
    id = p.id; name = p.full_name ?? n; created = true;
  }
  const note = await addNote(id, text);
  const { data, error } = await db.from("work_orders").insert({
    contact_id: id,
    title: `Read the note for ${name}`,
    steps: [{ label: "Read the note against the record", done: false }, { label: "Fill the gaps, the facts and the next step", done: false }],
    status: "running", needs: "worker", blocked_reason: `note ${note.id}`,
  }).select("id").single();
  if (error) console.error("crm log work order:", error.message);
  if (!isHosted()) {
    const { drainNoteOrders } = await import("@/lib/worker/note-jobs");
    void drainNoteOrders().catch((e) => console.error("note drain:", e));
  }
  return { person_id: id, name, created, note_id: note.id, order_id: (data?.id as string | undefined) ?? null };
}
