// The sentence in the booking follow-up after the Loom (9 Nov 2026). Adam's mentor, 8 Nov: don't ask if they've seen it, tell them to book ("book your call below,
// we'll chat this week") and say one specific thing you'll bring to the call. Follow-up 1 is "Boka 20 minuter längst ner på sidan, så hörs vi den här veckan.
// {bring} {url}"; {bring} is written here, once per person, from the open question his Loom ends on (the 9 Nov script): what he said in the Loom when its transcript
// is in, the → line in his notes before that. Stored as value_plan.book_line, read by Send today (lib/press-flow afterLoomWords). Worker only (claude -p),
// started by the 5-minute tick (/api/cron/value).
import { db } from "@/lib/db";
import { runClaude, extractJson, JSON_CONTRACT } from "@/lib/claude";
import { getPerson, updateValuePlan, type PersonDetail } from "@/lib/people";
import { langOf } from "@/lib/outreach-templates";
import { questionOf } from "@/lib/loom-notes";
import { requireWorker } from "@/lib/runtime";

/** The Looms recorded with the old ending ("gärna 20 min"): Adam wrote their sentences himself (scripts/backfill-book-lines.mts). */
const OLD_ENDING = "v1-garna";

// Adam's own sentences for the old-ending Looms, 9 Nov 2026: the shape the Mac copies.
const EXAMPLES = {
  sv: [
    "Jag tar med mig ett förslag på hur en HR-chef som ser dina inlägg kan boka en föreläsning i ett enda steg.",
    "Jag visar hur klippen från TV4 kan skicka fler hundägare till Rhys Pryce Play.",
    "Jag tar med mig vilka tre YouTube-videos alla dina andra videos ska skicka folk till, och varför.",
    "Dina intervjuer är det starkaste beviset du har, och jag visar var de ska ligga så att de faktiskt säljer.",
  ],
  en: [
    "I'll bring a plan for how an HR manager who sees your posts can book a talk in one step.",
    "I'll show you how the TV clips can send more dog owners to your online course.",
    "I'll bring the three YouTube videos every other video of yours should send people to, and why.",
    "Your interviews are the strongest proof you have, and I'll show you where they should sit so they actually sell.",
  ],
};

export async function writeBookLine(person: PersonDetail, lang: "sv" | "en", src: { transcript: string; noted: string | null } | { noted: string }): Promise<string | null> {
  const sv = lang === "sv";
  const said = "transcript" in src;
  const prompt = `Adam Bjöörn recorded a short Loom for ${person.full_name}${person.company ? ` (${person.company})` : ""} about their social media and sent them a page with it and his calendar. The Loom ends on one open question about them: the one thing he didn't have time to show, or really wants to look at with them. That is what a 20-minute call with him is about.

${said ? `WHAT HE SAID IN THE LOOM (an automatic transcript, it can mishear names; the question is near the end)\n${src.transcript.slice(-7000)}\n${src.noted ? `\nTHE QUESTION IN HIS NOTES BEFORE HE RECORDED\n${src.noted}\n` : ""}` : `THE QUESTION IN HIS NOTES FOR THE LOOM\n${src.noted}\n`}
His first follow-up after the page tells them to book, and then says what he will bring to the call:
"${sv ? "Boka 20 minuter längst ner på sidan, så hörs vi den här veckan." : "Book 20 minutes at the bottom of the page and we'll talk this week."} ___"
Write the sentence that goes in the blank, in ${sv ? "Swedish" : "English"}: the one specific thing he will bring or show them on the call, about THEM, taken from that open question.

RULES
- One sentence, at most 25 words, ending with a full stop. Never a question.
- Only what he ${said ? "said" : "wrote"}. Never a new topic, number, promise or result.
- About them: their accounts, their offer, their buyers, by name where he used one. Not about Adam's services.
- ${sv ? 'Natural Swedish, the way Adam talks: "du", "din", "dina", never "ni". Start like his own do, "Jag tar med mig…" or "Jag visar…", or open with the thing about them.' : 'Plain words, "you" and "your". Start like his own do, "I\'ll bring…" or "I\'ll show you…", or open with the thing about them.'} No dashes, no marketing words, no price.
- His own, for other people: ${EXAMPLES[lang].map((e) => `"${e}"`).join(" ")}
${said ? "- If he ends without any open question about them and his notes have none either, found is false.\n" : ""}
Return a JSON object: { "found": boolean, "line": string }${JSON_CONTRACT}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const out = await runClaude({ prompt, noMcp: true, model: "sonnet", timeoutMs: 120_000 });
    const d = extractJson(out) as { found?: unknown; line?: unknown } | null;
    if (d?.found === false) return null;
    let line = typeof d?.line === "string" ? d.line : "";
    line = line.replace(/^[\s"'“”„→]+|[\s"'“”]+$/g, "").replace(/\s*[—–]\s*/g, ", ").trim();
    if (line && !/[.!]$/.test(line)) line = `${line.replace(/[,:;…\s]+$/, "")}.`;
    const words = line.split(/\s+/).filter(Boolean).length;
    if (line && !line.endsWith("?") && words <= 32) return line;
  }
  return null;
}

/**
 * One person: the sentence once, when the Loom is in. From what he said once the transcript is in (the steps are written from the same transcript, so it belongs
 * to this Loom); from the notes' question line once the page has gone out without one. Nothing found is stored too (empty text), so it is never asked again.
 */
export async function ensureBookLine(contactId: string, log: (l: string) => void = () => {}): Promise<boolean> {
  const person = await getPerson(contactId);
  if (!person) return false;
  const v = person.value_plan;
  if (!v.loom_id || v.loom_version === OLD_ENDING || v.book_line || v.followups_off) return false;
  const lang = langOf({ market: person.market, language: person.language, lang_locked: v.lang_locked });
  const transcript = v.page_steps?.loom_id === v.loom_id ? v.loom_transcript?.trim() || null : null;
  const noted = questionOf(v.loom_outline ?? []);
  if (!transcript && !v.page_sent_at) return false;   // the transcript usually comes with the steps, before the page goes out: wait for it
  if (!transcript && !noted) {
    await updateValuePlan(contactId, { book_line: { text: "", at: new Date().toISOString(), from: "notes", fu: 1 } });
    log("booking follow-up: no open question in the Loom or the notes");
    return true;
  }
  let from: "transcript" | "notes" = transcript ? "transcript" : "notes";
  let text = transcript ? await writeBookLine(person, lang, { transcript, noted }) : null;
  if (!text && noted) { text = await writeBookLine(person, lang, { noted }); from = "notes"; }
  // written meanwhile (two ticks at once): the first one stays
  if ((await getPerson(contactId))?.value_plan.book_line) return false;
  await updateValuePlan(contactId, { book_line: { text: text ?? "", at: new Date().toISOString(), from, fu: 1 } });
  log(`booking follow-up: ${text ? `"${text}" (from the ${from === "transcript" ? "Loom" : "notes"})` : "nothing about them found"}`);
  return true;
}

const g = globalThis as unknown as { __bookLines?: boolean };
/** Everyone past the yes whose Loom is in and who has no sentence yet, a few per tick. */
export async function drainBookLines(max = 3): Promise<{ written: number }> {
  requireWorker("booking follow-up sentences");
  if (g.__bookLines) return { written: 0 };
  g.__bookLines = true;
  try {
    const { data, error } = await db.from("contacts").select("id,loom_version:value_plan->>loom_version").eq("dream100", true)
      .not("value_plan->>loom_id", "is", null).in("value_plan->>status", ["loom_owed", "page_live"]).is("value_plan->>book_line", null);
    if (error) throw new Error(error.message);
    let written = 0;
    for (const r of ((data ?? []) as { id: string; loom_version: string | null }[]).filter((x) => x.loom_version !== OLD_ENDING)) {
      if (written >= max) break;
      try { if (await ensureBookLine(r.id)) written++; } catch { /* the next tick tries again */ }
    }
    return { written };
  } finally { g.__bookLines = false; }
}
