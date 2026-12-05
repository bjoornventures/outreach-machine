// The discovery-call SHEET — the document Adam actually reads during the call.
//
// The generated Call-1 plan (lib/call-prep.ts) is the preparation: long, thorough, written from the
// framework and everything we know about the prospect. This is what that preparation has to END as —
// Adam's own compact bullet outline, the one he wrote by hand, with the prospect-specific slots
// filled in and nothing else changed.
//
// ── THE TEMPLATE IS HIS AND IT LIVES IN THE VAULT ────────────────────────────
//
// Read live from `Business/Potential Clients/Discovery call template.md`. Everything in square
// brackets is a slot; everything else is fixed. This module fills the slots by STRING REPLACEMENT
// rather than letting a model rewrite the document, because "everything else stays the same" is the
// requirement, and a model asked to reproduce a document will quietly improve it. The only case
// where the fixed text is regenerated at all is an English prospect, where the whole skeleton has to
// be translated — and even then the result is checked to have the same number of slots and lines.

import { runClaude, extractJson, JSON_CONTRACT } from "./claude";
import { buildBrief } from "./call-prep";
import { readDiscoveryTemplate, DISCOVERY_TEMPLATE_PATH } from "./sales-book";
import { writeCallDoc } from "./prospect-vault";
import type { Account, InterviewCatalog } from "./tracking-types";

/** Every `[slot]` occurrence in the template, in order, duplicates included. */
export function slotOccurrences(template: string): string[] {
  return [...template.matchAll(/\[([^\]\n]+)\]/g)].map((m) => m[1]);
}

/** Every `[slot]` in the template, in order, de-duplicated. */
export function templateSlots(template: string): string[] {
  return [...new Set(slotOccurrences(template))];
}

/**
 * Put the ORIGINAL slot labels back into a translated skeleton, matched by position.
 *
 * The prompt asks for the `[slot]` labels to survive translation untouched, and the model complies
 * about half the time. When it doesn't — `[fråga 1]` comes back as `[question 1]` — every lookup in
 * `fillSlots` misses and the sheet ships with its blanks still showing: literally `[question 1]`,
 * `[question 2]`, `[Extra info/questions]` on the page Adam reads during the call. Asking the model
 * more firmly is not a fix for something that has to be right every time. The slots are in the same
 * order in both versions, so the i-th marker in the translation IS the i-th marker in the original,
 * whatever it now says inside the brackets.
 */
export function restoreSlotLabels(translated: string, original: string): string {
  const originals = slotOccurrences(original);
  const found = slotOccurrences(translated);
  if (found.length !== originals.length) return translated;
  let i = 0;
  return translated.replace(/\[([^\]\n]+)\]/g, () => `[${originals[i++]}]`);
}

interface RawFill {
  /** slot label → the text that replaces it. */
  slots?: Record<string, string>;
  /** The fixed text, translated. Only used for non-Swedish prospects. */
  template?: string;
}

/**
 * Why a translated skeleton is not usable — or "" if it is.
 *
 * The old guard allowed the line count to drift by two, which is exactly how a real sheet shipped
 * missing `- **==Spela in==** - inte missa`. That line is the reminder to hit record, and without a
 * recording there are no clips, so the whole Phase 1.5 play dies quietly on English prospects. The
 * checks are structural on purpose: the model is translating words, so every bullet, every nesting
 * level and every ==highlight== marker must come back, exactly.
 */
export function translationFault(translated: string, original: string, slotCount: number): string {
  if (!translated.trim()) return "nothing came back";
  const bullets = (t: string) =>
    t.split("\n").filter((l) => /^\s*[-*]\s/.test(l)).map((l) => l.match(/^\s*/)![0].length);
  const a = bullets(original), b = bullets(translated);
  if (a.length !== b.length) return `${b.length} bullets vs ${a.length}`;
  if (a.some((d, i) => d !== b[i])) return "nesting changed";
  const marks = (t: string) => (t.match(/==/g) ?? []).length;
  if (marks(original) !== marks(translated)) return `${marks(translated)} ==markers== vs ${marks(original)}`;
  if (templateSlots(translated).length !== slotCount) return "slot count changed";
  return "";
}

const WEEKDAYS = {
  sv: ["söndag", "måndag", "tisdag", "onsdag", "torsdag", "fredag", "lördag"],
  en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
};

/**
 * The two days Adam offers for the concept call, at the end of every intro call: "Fredag eller måndag".
 *
 * Adam, 18 Nov 2026: "2 or 3 days after the intro call, and not on weekends". So the first two
 * weekdays from two days after the call: Wednesday gives Friday or Monday, Thursday gives Monday or
 * Tuesday, Monday gives Wednesday or Thursday. Counted on the Swedish calendar date of the call, not
 * the Mac's, which is seven hours ahead.
 */
export function conceptCallDays(callAt: Date, english: boolean): string {
  const [y, m, d] = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm" })
    .format(callAt).split("-").map(Number);
  const day = new Date(Date.UTC(y, m - 1, d + 2));
  const picks: string[] = [];
  while (picks.length < 2) {
    const wd = day.getUTCDay();
    if (wd !== 0 && wd !== 6) picks.push(WEEKDAYS[english ? "en" : "sv"][wd]);
    day.setUTCDate(day.getUTCDate() + 1);
  }
  const first = picks[0][0].toUpperCase() + picks[0].slice(1);
  return `${first} ${english ? "or" : "eller"} ${picks[1]}`;
}

/**
 * "Samma tid": the intro call's own time, so the concept call is offered at it. Swedish time for a
 * Swedish prospect (Anders, 18 Nov: 11:30). For anyone else his own Bali time, marked as such,
 * because the hub does not know their time zone.
 */
export function callClock(callAt: Date, english: boolean): string {
  const tz = english ? "Asia/Makassar" : "Europe/Stockholm";
  const hm = new Intl.DateTimeFormat("sv-SE", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(callAt);
  return english ? `${hm} Bali` : hm;
}

/**
 * The slots the code answers itself. A name and a date are facts on the account, and a model asked
 * for them gets them wrong often enough to matter on a sheet read live.
 */
/**
 * Blanks Adam fills in himself DURING the call, so neither the model nor the code may fill them.
 * Adam, 18 Nov 2026: "Hur vi [DRÖM], så att [VARFÖR]" in Avslut — he writes the prospect's dream and
 * why while they talk and reads it back at the close (after Tage's intro he had them on paper and
 * forgot them). They stay on the sheet as brackets; English sheets get the English word.
 */
export const LIVE_BLANKS: Record<string, { sv: string; en: string }> = {
  "DRÖM": { sv: "[DRÖM]", en: "[DREAM]" },
  "VARFÖR": { sv: "[VARFÖR]", en: "[WHY]" },
};

/** Slot labels still on a finished sheet that are NOT the live blanks, i.e. real misses. */
export function unfilledSlots(markdown: string): string[] {
  const live = new Set(Object.values(LIVE_BLANKS).flatMap((b) => [b.sv.slice(1, -1), b.en.slice(1, -1)]));
  return slotOccurrences(markdown).filter((s) => !live.has(s));
}

export function fixedSlotValues(
  account: Pick<Account, "name" | "next_call_at">, english: boolean, now = new Date(),
): Record<string, string> {
  const name = (account.name ?? "").trim();
  return {
    ...Object.fromEntries(Object.entries(LIVE_BLANKS).map(([k, v]) => [k, english ? v.en : v.sv])),
    "förnamn": name.split(/\s+/)[0] ?? name,
    "namn": name,
    "dag eller dag": conceptCallDays(account.next_call_at ? new Date(account.next_call_at) : now, english),
    "tid": callClock(account.next_call_at ? new Date(account.next_call_at) : now, english),
  };
}

/**
 * The prompt that fills the sheet, as its own function so it can be exercised without a database.
 *
 * `generateDiscoveryDoc` needs a real Account to build the prospect brief, which means the English
 * translation path — the fragile one, where the whole skeleton is regenerated by a model — could
 * only ever be tested by generating a document for a real prospect and overwriting theirs. This
 * seam lets `scripts/verify-discovery-sheet.mts` run the identical prompt against a stub brief.
 */
export function buildDiscoveryPrompt(o: {
  template: string; slots: string[]; english: boolean; brief: string; picks: string;
}): string {
  const { template: tplContent, slots, english, brief, picks } = o;
  return `Adam Bjöörn (Bjoorn Ventures — done-for-you organic social content) has a discovery call with the
prospect below. He runs the call off ONE sheet, which he wrote himself. Fill in its blanks.

# His sheet (do not restructure it — it is his, and he reads it live)
\`\`\`
${tplContent}
\`\`\`

# The slots to fill
${slots.map((s) => `- [${s}]`).join("\n")}

Any other [slot] in the sheet (a name, a weekday) is filled in by code. Leave those exactly as they are.

How to fill them:
${slots.some((x) => /^fråga/i.test(x)) ? `- "fråga 1" / "fråga 2" — the two questions that open THIS person up. They are genuine curiosity about
  them and what they've built, never discovery questions in disguise.
${picks ? `  Use these two, already chosen from Adam's own question bank, written out in full:\n${picks}` : "  There is no question bank for them yet — write two that are specific to their business."}
` : ""}- "deras target audience" — who they actually sell to, as a short noun phrase ("en man runt 40 som
  vill förbättra sitt liv", "en säljchef som bokar utbildningar"). Not a category, the real buyer.
  ONE buyer, at most ten words: Adam says it in one breath.
- "bara för dem" — the questions ONLY this person gets: a number to check, a claim to test, something
  they said they want to talk about, a constraint that changes the call. At most 3 lines, one per
  line, each starting with "- ". If there is nothing genuinely specific, return an EMPTY STRING.
  Never pad this with generic sales questions, and never repeat something the sheet already asks
  (where the customers come from, how many become customers, what they tested, who they work with,
  the goal, time on camera, what already exists, who decides).
  If the brief has "What they wrote when booking", the FIRST line here picks that up, their words
  quoted short, then the question it opens: "Inbjudan: 'sälja kursen i april, insta/FB'. Vilken kurs,
  pris, platser?" It is never left out.
  If the brief says someone else booked (a partner, an assistant), address them as "ni", not "du".
  Write them the way the rest of the sheet is written: a cue, not a sentence. The topic, a colon, the
  question in a few words, said TO them (du/din), never a note about them.
    WRONG: "Bokas hon idag mest inbound eller aktivt uppsökande?"   ← about her, unsayable
    WRONG: "Du sa att du ligger lite lågt med teatern. Vad är det som ligger bakom det beslutet?"   ← a script
    RIGHT: "Teatern: du ligger lågt, vad ligger bakom?"
- "fakta om dem" — the ONE measured fact about their own channels that shows the gap, as plain numbers
  in the sheet's clipped style: "Nästan 100k följare, 4 inlägg 90 dagarna". Only numbers that are in
  the brief below. No adjectives, no judgement, no advice. At most THREE numbers and twelve words:
  pick the ones that show the gap and leave the rest out.
- "påstående" — the one statement Adam makes straight after that fact. One line, this shape: what they
  already have, a colon, what is missing. "Räckvidd har du: men visningar betalar inga räkningar".
  It says only what the fact above itself shows, never a guess about a result nobody measured.
    WRONG: "Följare har du: men chefen som bokar hittar inte hit"   ← nobody measured that
    RIGHT: "Följare har du: men inläggen pratar inte med chefen som bokar dig"   ← what 1 of 12 shows
  No promise, no number that is not in the brief.
- "vad som kan finnas" — the two things this person already has on film or in writing, as a clipped
  question: "Podcasts, inspelade föreläsningar?" Only what the brief shows they do or have. A speaker
  has recorded talks; do not give them a podcast the brief never mentions.
- Any other slot — fill it with the shortest thing that is true and specific to them.

Every value must read grammatically in the sentence it sits in. "Om jag var [deras target audience]"
takes a SINGULAR noun phrase — "Om jag var en säljchef som bokar utbildningar", never a plural list.
Read the finished line back before you answer.

Keep every answer SHORT. This is a sheet glanced at mid-conversation, not a script: a slot is one
line, in the same clipped style as the rest of the sheet.

EVERY line on this sheet is glanced at and said to the person on the call. Fragments are right, that
is how the sheet is written, but any pronoun points at them (du/din), never at a third person.

# Language
EVERY slot value is read out loud off this sheet, so every one of them is written in ${english ? "ENGLISH" : "SWEDISH"} —
all of them, including the target-audience noun phrase. Not one word of ${english ? "Swedish" : "English"} anywhere in
your answer, even where you are describing a ${english ? "Swedish-sounding" : "foreign"} business.

${english
  ? `This prospect is NOT Swedish. Also return "template": the sheet translated into English —
   the SAME lines in the SAME order with the SAME bullet nesting and the SAME markdown (including
   the ==highlight== markers), only the Swedish words replaced. Keep every [slot] label EXACTLY as
   it appears in the original, in Swedish, so it can still be matched. Write the slot VALUES in
   English. ("kostym" is a tailored suit, never a costume.)`
  : `This prospect is Swedish. Write every slot value in Swedish. Do NOT return "template".`}

# The prospect
${brief}

Return ONLY this JSON:
{
 "slots": { ${slots.map((s) => `"${s}": "…"`).join(", ")} }${english ? `,\n "template": "the sheet, translated to English, slots left as [slot]"` : ""}
}${JSON_CONTRACT}`;
}

/**
 * Fill the template for one prospect.
 *
 * The two "Nyfiken" questions come from the interview catalog's picks where there are any — that
 * bank is the whole reason the picks exist, and inventing questions here instead is what made every
 * prospect get the same three shapes.
 */
export async function generateDiscoveryDoc(
  account: Account,
  catalog?: InterviewCatalog | null,
): Promise<{ markdown: string; template_updated_at: string }> {
  const tpl = readDiscoveryTemplate();
  if (!tpl) {
    throw new Error(
      `Discovery call template not found in the vault — expected ${DISCOVERY_TEMPLATE_PATH}. ` +
      "The sheet is generated FROM your template, so there's nothing to generate from."
    );
  }

  const slots = templateSlots(tpl.content);
  const english = account.language !== "sv";
  const fixed = fixedSlotValues(account, english);
  const ask = slots.filter((s) => !(s in fixed));
  const brief = await buildBrief(account);
  const picks = (catalog?.picks ?? []).map((p, i) => `${i + 1}. ${p.question}`).join("\n");

  const prompt = buildDiscoveryPrompt({ template: tpl.content, slots: ask, english, brief, picks });

  const raw = await runClaude({ prompt, model: "sonnet", timeoutMs: 240_000, noMcp: true });
  const out = extractJson<RawFill>(raw);

  // Swedish prospects never take a model-produced skeleton — the file on disk IS the document.
  let skeleton = tpl.content;
  if (english) {
    let translated = out.template ?? "";
    let why = translationFault(translated, tpl.content, slots.length);
    if (why) {
      // One retry, because the failure mode is a dropped line rather than an inability to translate,
      // and it is worth another $0 call before handing a British prospect a Swedish sheet.
      console.warn(`[discovery-doc] ${account.name}: translation rejected (${why}) — retrying once`);
      const retry = extractJson<RawFill>(
        await runClaude({ prompt: `${prompt}\n\n⚠ RETRY. The previous attempt was rejected: ${why}. The translated sheet must have the SAME number of bullet lines as the original, in the same order, with the ==highlight== markers intact. Translate the words; change nothing else.`, model: "sonnet", timeoutMs: 240_000, noMcp: true })
      );
      translated = retry.template ?? "";
      why = translationFault(translated, tpl.content, slots.length);
    }
    // Labels are restored by position whether or not the model kept them — see restoreSlotLabels.
    if (!why) skeleton = restoreSlotLabels(translated, tpl.content);
    else console.warn(`[discovery-doc] ${account.name}: translation still faulty (${why}) — keeping the Swedish sheet`);
  }

  const markdown = fillSlots(skeleton, { ...matchSlotValues(ask, out.slots ?? {}), ...fixed });
  // A sheet that still shows its blanks is not a sheet — it is the template with a date on it, and
  // it gets read mid-call. Say so loudly rather than filing it silently.
  const unfilled = unfilledSlots(markdown);
  if (unfilled.length) {
    console.warn(`[discovery-doc] ${account.name}: slots left unfilled — ${unfilled.join(", ")}`);
  }
  return { markdown, template_updated_at: tpl.updated_at };
}

/**
 * Line the model's returned slot keys up with the template's real labels.
 *
 * Exact-key lookup is the fragile part: the model rounds "fråga 1" to "Fråga 1", or answers with the
 * English label it just invented while translating. Try exact, then case/space-insensitive, then
 * fall back to position — it was asked for the slots in order, and an answer in the right order with
 * the wrong names still fills the sheet correctly.
 */
export function matchSlotValues(labels: string[], returned: Record<string, string>): Record<string, string> {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const byNorm = new Map(Object.entries(returned).map(([k, v]) => [norm(k), v]));
  const leftover = Object.entries(returned).filter(([k]) => !labels.some((l) => norm(l) === norm(k)));

  const out: Record<string, string> = {};
  let spare = 0;
  for (const label of labels) {
    const hit = returned[label] ?? byNorm.get(norm(label));
    if (hit !== undefined) { out[label] = hit; continue; }
    if (spare < leftover.length) out[label] = leftover[spare++][1];
  }
  return out;
}

/**
 * Replace each `[slot]` with its value.
 *
 * A slot whose value comes back empty takes its whole line with it — an empty bullet on a sheet read
 * mid-call is worse than no bullet. A slot with no value at all is left as-is, visibly unfilled,
 * because silently deleting something Adam wrote into his own template would hide the failure.
 */
export function fillSlots(template: string, slots: Record<string, string>): string {
  const lines: string[] = [];

  for (const line of template.split("\n")) {
    const marks = [...line.matchAll(/\[([^\]\n]+)\]/g)];
    if (!marks.length) { lines.push(line); continue; }

    // Multi-line values (the extra-questions block) replace the bullet they sit on, keeping its
    // indentation so the outline doesn't break.
    const only = marks.length === 1 ? marks[0] : null;
    if (only && only[0].trim() === line.trim().replace(/^[-*]\s*/, "")) {
      const value = slots[only[1]];
      if (value === undefined) { lines.push(line); continue; }
      if (!value.trim()) continue; // empty slot → drop the line
      const indent = line.slice(0, line.length - line.trimStart().length);
      // A slot sitting ON a bullet inherits that bullet, so nesting survives. A slot on a bare line
      // (the extra-questions block at the bottom) keeps whatever markers the value brought with it —
      // stripping them there turned a list into a wall of sentences.
      const onBullet = /^[-*]\s/.test(line.trim());
      for (const v of value.split("\n")) {
        const clean = onBullet ? v.replace(/^[-*]\s*/, "").trim() : v.trim();
        if (clean) lines.push(`${indent}${onBullet ? "- " : ""}${clean}`);
      }
      continue;
    }

    let filled = line;
    for (const m of marks) {
      const value = slots[m[1]];
      if (value !== undefined) filled = filled.replace(m[0], value.trim());
    }
    lines.push(filled.trimEnd());
  }

  return lines.join("\n");
}

/** Write the sheet into the prospect's vault Calls/ folder, next to the plan it came from. */
export function writeDiscoveryDoc(account: Account, markdown: string, date = new Date()): string {
  const day = date.toLocaleDateString("sv-SE");
  return writeCallDoc(account, `${day} — Discovery call`, markdown);
}
