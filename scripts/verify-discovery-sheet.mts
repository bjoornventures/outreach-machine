/**
 * Verify the discovery sheet generates correctly for an ENGLISH prospect.
 *
 * The Swedish path is safe by construction: the file on disk IS the document and only the `[slot]`
 * values are written. The English path is not — the whole skeleton is handed to a model and asked
 * to come back translated with its structure and its Swedish slot labels intact. Every line Adam
 * adds to his template is another line that translation can drop, merge or re-bullet, and the
 * failure is invisible until he is reading the sheet mid-call.
 *
 * Run after ANY edit to `Discovery call template.md`:  npm run verify:discovery
 */
import { readDiscoveryTemplate, DISCOVERY_TEMPLATE_PATH } from "../lib/sales-book";
import {
  buildDiscoveryPrompt, templateSlots, slotOccurrences, unfilledSlots, restoreSlotLabels, matchSlotValues, fillSlots,
  translationFault, fixedSlotValues, conceptCallDays, callClock,
} from "../lib/discovery-doc";
import { runClaude, extractJson } from "../lib/claude";

const STUB_BRIEF = `Name: Cole Gran
Company: Northfield Roofing (Leeds, UK)
What they do: commercial roofing contractor, 14 employees, works with facilities managers and
property developers. Average contract £18–40k. Gets work through word of mouth and a Checkatrade
listing. Has a dormant LinkedIn page, no video anywhere. Says referrals have "gone quiet" this year.
Language: English (UK).`;

const tpl = readDiscoveryTemplate();
if (!tpl) throw new Error(`template not found — ${DISCOVERY_TEMPLATE_PATH}`);

const slots = templateSlots(tpl.content);
const srcLines = tpl.content.split("\n").length;
console.log(`Template: ${srcLines} lines, ${slots.length} slots → ${JSON.stringify(slots)}\n`);

// The name and the two weekdays come from the account, in code. The model is asked for the rest.
const fixed = fixedSlotValues({ name: "Cole Gran", next_call_at: "2026-11-18T10:30:00Z" }, true);
const ask = slots.filter((s) => !(s in fixed));

const prompt = buildDiscoveryPrompt({
  template: tpl.content, slots: ask, english: true, brief: STUB_BRIEF,
  picks: "1. What made you start Northfield rather than staying on the tools for someone else?\n2. What do people in roofing say that you think is nonsense?",
});

const raw = await runClaude({ prompt, model: "sonnet", timeoutMs: 240_000, noMcp: true });
const out = extractJson<{ slots?: Record<string, string>; template?: string }>(raw);

const fails: string[] = [];
const check = (ok: boolean, label: string, detail = "") => {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail && !ok ? ` — ${detail}` : ""}`);
  if (!ok) fails.push(label);
};

console.log("Translation guards (these decide whether the English sheet ships at all):");
const translated = out.template ?? "";
check(!!translated, "a translated skeleton came back");
const fault = translationFault(translated, tpl.content, slots.length);
check(fault === "", "translation is structurally faithful", fault);

const skeleton = fault ? tpl.content : restoreSlotLabels(translated, tpl.content);
check(skeleton !== tpl.content, "English skeleton accepted (not silently falling back to Swedish)");

const markdown = fillSlots(skeleton, { ...matchSlotValues(ask, out.slots ?? {}), ...fixed });

console.log("\nWeekdays for the concept call (answers in 24 h, the call two days after):");
const days = (iso: string) => conceptCallDays(new Date(iso), false);
// 18 Nov 2026, Adam: 2 or 3 days after the intro call, never a weekend. Anders Wed 18 Nov → Friday or Monday.
check(days("2026-11-18T10:30:00Z") === "Fredag eller måndag", "a Wednesday call offers Friday or Monday", days("2026-11-18T10:30:00Z"));
check(days("2026-11-19T10:00:00Z") === "Måndag eller tisdag", "a Thursday call offers Monday or Tuesday", days("2026-11-19T10:00:00Z"));
check(days("2026-11-23T10:20:00Z") === "Onsdag eller torsdag", "a Monday call offers Wednesday or Thursday", days("2026-11-23T10:20:00Z"));
check(days("2026-11-20T23:30:00Z") === "Måndag eller tisdag", "counted on the Swedish date: Friday 23:30 UTC is Saturday there", days("2026-11-20T23:30:00Z"));
check(callClock(new Date("2026-11-18T10:30:00Z"), false) === "11:30", "same time = the intro's Swedish time (Anders 11:30)", callClock(new Date("2026-11-18T10:30:00Z"), false));
check(fixed["förnamn"] === "Marcus" && fixed["namn"] === "Cole Gran", "first name and full name come from the account");

console.log("\nFinished sheet:");
check(unfilledSlots(markdown).length === 0, "every slot filled", unfilledSlots(markdown).join(", "));
check(/\[DREAM\]/.test(markdown) && /\[WHY\]/.test(markdown), "the live blanks stay blank for Adam ([DREAM], [WHY])");

// The whole point of the English path: no Swedish reaches a sheet read aloud to a British roofer.
const SWEDISH = [
  "fråga", "Djupare", "Avslut", "Spela in", "Innan avslut", "Marknadsföring", "Nyfiken", "Avsikt",
  "Största", "utmaning", "Testat", "hantera", "kunder/mån", "röstmeddelande", "Gå igenom", "kostym",
  "Tid/vecka", "framför kamera", "framför kameran", "siffror", "besultet", "beslutet", "eran", "funkar",
  "Skitsnack", "Varför", "Hur går", "Hör av sig", "Vet inte", "Jobbar du", "Bäst?", "Sämst?", "Mål?",
  "samma tid", "Boka nu", "inbjudan", "Bästa sättet", "skräddarsytt", "Inget händer",
];
const leaked = SWEDISH.filter((w) => markdown.toLowerCase().includes(w.toLowerCase()));
check(leaked.length === 0, "no Swedish left in the English sheet", leaked.join(", "));

// Every block Adam wrote has to still be there, including the ones added on 8 Sept.
// Highlight markers are asserted RELATIVE TO THE TEMPLATE, never against a remembered version of
// it. `==Spela in==` used to be the first line and translation silently dropped it — that is the
// class of bug this catches — but Adam removed both markers from his sheet on 8 Sept, and a test
// that insists on lines he deleted is a test that fails forever for being out of date.
const srcMarks = (tpl.content.match(/==/g) ?? []).length;
const outMarks = (markdown.match(/==/g) ?? []).length;
check(outMarks === srcMarks, "==highlight== markers survived translation", `${outMarks} vs ${srcMarks}`);
if (srcMarks === 0) console.log("        (template currently has no ==markers== — nothing to preserve)");
// Stems, not words: the model writes "Close" one run and "Closing" the next (11 Nov 2026), "Curious" or "Curiosity".
// 18 Nov 2026: the sheet is Adam's Tage layout now. "Avsikt" is a heading of its own ("Intention" / "Purpose" / "Aim").
const BLOCKS = ["background", "curio", "discover", "deep", "before", "clos"];
const lower = markdown.toLowerCase();
const missing = BLOCKS.filter((b) => !lower.includes(b));
check(missing.length === 0, "the block headings all survived", missing.join(", "));
const NEW = [
  ["where the customers come from", /custom|client/i],
  ["marketing-today question", /market/i],
  ["time-on-camera question", /camera|film|record/i],
  ["what-exists question", /already|exist/i],
  ["decision-maker question", /decision|decid/i],
  ["voice-message ask", /voice/i],
  ["answers within 24 h", /24/],
  ["best-way-to-reach-you question", /reach/i],
  ["the two weekdays to offer", /friday or monday/i],
  ["the same time, from the intro call", /18:30 Bali/],
  ["the heading carries the first name", /^## marcus /im],
];
for (const [label, re] of NEW) check((re as RegExp).test(markdown), `carried over: ${label}`);

console.log("\n──────── THE ENGLISH SHEET ────────\n" + markdown + "\n───────────────────────────────────");
console.log(fails.length ? `\n${fails.length} FAILED: ${fails.join(" · ")}` : "\nALL PASS");
process.exit(fails.length ? 1 : 0);
