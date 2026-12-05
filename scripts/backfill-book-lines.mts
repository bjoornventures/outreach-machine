// The booking follow-up after the Loom (9 Nov 2026). Adam's mentor: don't ask, tell them to book and say one thing you'll bring to the call. Follow-up 1 becomes
// "Boka 20 minuter längst ner på sidan, så hörs vi den här veckan. {bring} {url}". The Looms with the old ending (v1-garna) get Adam's own sentence, word for word,
// in their NEXT follow-up whatever number it is, once (value_plan.book_line with no `fu`). Simon Hart handed Adam to his agency: no more follow-ups, not a no.
// Tage Ekström's intro on WhatsApp today carried the page link: recorded as P:whatsapp, so WhatsApp is a normal platform from his next one.
// Axel Moss's follow-ups go to Folke at Fundco by email only (value_plan.followups_to).
// Safe to run again: a sentence already there, a Simon already off, a P: key already there, or follow-up 1's words already changed are left alone.
//   npx tsx scripts/backfill-book-lines.mts [--dry]
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { addNote, getPerson, updateValuePlan } = await import("../lib/people");
const { getStep } = await import("../lib/playbook");
const { BOOK_CALL, afterLoomPlan } = await import("../lib/outreach-templates");
const { bookingFu, firstTimeOn, nextFollowupAt, pageChannels, pageWentOn } = await import("../lib/press-flow");
const dry = process.argv.includes("--dry");

const LINES: Record<string, { name: string; text: string; to?: string }> = {
  "aa804b66-6f0a-494c-8626-399d726db038": { name: "Axel Moss", to: "Folke at Fundco", text: "Jag tar med mig ett förslag på hur nyhetsbrevet i era videos kan ge Fundco nya investerare, inte bara fler prenumeranter." },
  "2519a13b-ec02-4c76-90b4-162f65415abb": { name: "Mattias Moss", to: "Tobias and Mattias", text: "Jag visar hur den som ser Anders' klipp kan boka en föreläsning eller köpa en kurs direkt, utan att behöva leta." },
  "b46fc893-e936-4b78-9e6c-c12c303345a1": { name: "Hugo Nash", text: "Jag visar hur ditt gratiswebinarium kan bli den enda vägen in. När jag gjorde det för en kund var alla samtalstider bokade på under två minuter." },
  "066adf54-a49d-454c-bf8b-732fbc7bf76d": { name: "Anders Sandberg", text: "Jag tar med mig ett förslag på hur en HR-chef som ser dina inlägg kan boka en föreläsning i ett enda steg." },
  "f0180794-c61e-4da3-8362-0860c8522542": { name: "Rhys Pryce", to: "Lyle", text: "Jag visar hur klippen från TV4 kan skicka fler hundägare till Rhys Pryce Play." },
  "afe93802-e53b-43c9-84dd-938fb320f8f1": { name: "Arvid Nash", text: "Jag tar med mig hur varje utbildning kan få en egen video och en egen väg in, så att säljchefen hamnar rätt direkt." },
  "18aa2f8f-b239-44e9-9618-6684494ba6ef": { name: "Tage Ekström", text: "Jag visar hur ett enda ord i dina inlägg kan ge dig kontaktuppgifterna till männen som vill veta mer, till exempel om Toskana." },
  "17b31c57-15c4-4f1a-a120-83f41b37d62b": { name: "Rhys Norberg", text: "Jag tar med mig vilka tre YouTube-videos alla dina andra videos ska skicka folk till, och varför." },
  "7169da0f-44ff-4859-86c1-bb5b18226a1e": { name: "Robin Pryce", text: "Dina intervjuer är det starkaste beviset du har, och jag visar var de ska ligga så att de faktiskt säljer." },
};
const PETER = "eeba7163-9d9d-44bb-bcb9-3118a7f6e52b";
const PETER_WHY = "he handed you to his agency, Company EBCC";
const now = new Date().toISOString();
const reply = await getStep("reply");
const plan = afterLoomPlan(reply.sequence, "sv");
const bali = (d: Date) => d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Makassar" });

// 1. follow-up 1's words on the Follow-ups page: the booking words, only where his saved row is still the old question
const seq = reply.sequence.map((r) => ({ ...r }));
const first = seq.findIndex((r) => r.what !== "weekly");
if (first >= 0 && /Hunnit kolla på genomgången/i.test(seq[first].sv ?? "")) {
  console.log(`follow-up 1: "${seq[first].sv}" → "${BOOK_CALL.sv}"`);
  seq[first] = { ...seq[first], sv: BOOK_CALL.sv, en: BOOK_CALL.en };
  if (!dry) {
    const { error } = await db.from("process_steps").update({ sequence: seq, updated_at: now }).eq("key", "reply");
    if (error) throw new Error(error.message);
  }
} else console.log(`follow-up 1 already: "${seq[first]?.sv}"`);

// 2. the nine sentences
for (const [id, l] of Object.entries(LINES)) {
  const p = await getPerson(id);
  if (!p) { console.log(`${l.name}: not found`); continue; }
  const v = p.value_plan;
  if (v.status !== "page_live") { console.log(`${l.name}: ${v.status}, skipped`); continue; }
  if (v.book_line?.text) console.log(`${l.name}: already has a sentence`);
  else if (!dry) await updateValuePlan(id, { book_line: { text: l.text, at: now, from: "adam", ...(l.to ? { to: l.to } : {}) } });
  const after = dry ? { ...v, book_line: { text: l.text, at: now, from: "adam" as const } } : (await getPerson(id))!.value_plan;
  const n = after.page_fu_n ?? 0;
  const at = nextFollowupAt(after.page_sent_at!, n, after.checkin_at, plan.days);
  console.log(`${l.name}: next is follow-up ${n + 1}${n + 1 > plan.days.length ? " (weekly)" : ""}, the booking one: ${bookingFu(after) === n + 1}, due ${bali(at)} Bali`);
}

// 3. Simon Hart: off the follow-ups after the Loom, with why. Not a no
{
  const p = await getPerson(PETER);
  const v = p?.value_plan;
  if (!p || !v) console.log("Simon: not found");
  else if (v.followups_off) console.log("Simon: already off");
  else if (v.status !== "page_live") console.log(`Simon: ${v.status}, nothing queued`);
  else {
    console.log(`Simon: page_live, ${v.page_fu_n ?? 0} follow-ups sent, next due ${bali(nextFollowupAt(v.page_sent_at!, v.page_fu_n ?? 0, v.checkin_at, plan.days))} Bali: taking him off`);
    if (!dry) {
      await updateValuePlan(PETER, { followups_off: { at: now, why: PETER_WHY } });
      await addNote(PETER, "No more follow-ups after the Loom: he handed Adam to his agency, Company EBCC. Not a no, the card stays as it is.");
    }
  }
}

// 4. an intro after the Loom already took the link to a new platform (Tage on WhatsApp today): P:<ch> at that press, the page's own platform first
const { data: live } = await db.from("contacts").select("id,full_name").eq("dream100", true).eq("value_plan->>status", "page_live");
for (const r of (live ?? []) as { id: string; full_name: string }[]) {
  const p = await getPerson(r.id);
  const v = p?.value_plan;
  if (!v?.cadence) continue;
  const done = { ...v.cadence.done };
  let changed = false;
  for (const [k, d] of Object.entries(v.cadence.done).sort((a, b) => a[1].at.localeCompare(b[1].at))) {
    if (!/^L\d+:/.test(k) || d.skipped) continue;
    const ch = k.split(":")[1] as never;
    if (pageChannels({ ...v, cadence: { ...v.cadence, done } }).includes(ch)) continue;
    // as the card was at that press: what was done before it
    const then = { ...v, cadence: { ...v.cadence, done: Object.fromEntries(Object.entries(done).filter(([kk, dd]) => kk === k || dd.at < d.at)) } };
    if (!firstTimeOn(ch, then, k)) continue;
    const went = pageWentOn(v);
    if (went && !Object.keys(done).some((x) => x.startsWith("P:"))) done[`P:${went}`] = { at: v.page_sent_at ?? d.at };
    done[`P:${ch}`] = { at: d.at };
    changed = true;
    console.log(`${r.full_name}: the intro on ${k} (${d.at}) carried the link: P:${ch}${went ? `, the page itself P:${went}` : ""}`);
  }
  if (changed && !dry) await updateValuePlan(r.id, { cadence: { ...v.cadence, done } });
}
// 5. Axel Moss: every follow-up after the Loom goes to Folke at Fundco, by email only, in the thread Adam started with him on 6 Nov ("Mattias bad mig att skriva till dig")
{
  const ERIC = "aa804b66-6f0a-494c-8626-399d726db038";
  const to = { email: "person-bd35f@example.com", name: "Folke", who: "Folke at Fundco, by email", thread: "1a1b15cc5859efe1", subject: "Mattias bad mig att skriva till dig" };
  const v = (await getPerson(ERIC))?.value_plan;
  if (v?.followups_to?.email === to.email) console.log("Mattias: already to Folke");
  else if (v) {
    console.log("Mattias: follow-ups after the Loom go to Folke, by email, in the 6 Nov thread");
    if (!dry) {
      await updateValuePlan(ERIC, { followups_to: to });
      await addNote(ERIC, "Follow-ups after the Loom go to Folke (person-bd35f@example.com) by email only, as replies in the \"Mattias bad mig att skriva till dig\" thread. Mattias asked Adam to write to Folke.");
    }
  }
}
console.log(dry ? "\n(dry run, nothing written)" : "\ndone");
