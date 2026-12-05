import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { getPerson } from "@/lib/people";
import { ensureAccountForContact } from "@/lib/contact-accounts";

// "Make prospect" on the CRM page: a person in the book gets a prospect page (an accounts row) so
// the questionnaire, brand assets and the convert button exist for them. Idempotent.
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const person = await getPerson(id);
  if (!person) return NextResponse.json({ error: "not found" }, { status: 404 });
  try {
    const result = await ensureAccountForContact(person as unknown as Parameters<typeof ensureAccountForContact>[0], {});
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
