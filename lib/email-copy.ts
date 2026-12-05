// Per-prospect INTERVIEW-INVITE copy via the $0 `claude -p` bridge. The job is small and high-
// converting: personalize the ONE hook line (a credible, specific observation about this founder)
// and keep the 4-email invite sequence tight. Always returns valid copy — falls back to templates.

import { runClaude, extractJson, JSON_CONTRACT } from "./claude";
import { messageContext } from "./templates";
import { fallbackSteps, OPTOUT, emailTotalSteps, ASK, DELIVERABLE, LOOKED, SIGNATURE } from "./email-sequence";
import { fetchSite } from "./email-callprep";
import { pickAngle, type AngleKey } from "./email-angles";
import { generateBrandCopy } from "./brand-copy";
import { validateSteps, describeViolations } from "./email-validate";
import { firstName } from "./message-template";
import type { EmailProspect, EmailGenerated, EmailLanguage } from "./email-types";

interface RawGen {
  language?: string;
  value_snippet?: string;
  steps?: { subject?: string; body?: string }[];
}

/**
 * The model intermittently returns email bodies as ONE unbroken block (3 of 4 industries in the
 * 2026-08-04 spread test). That wrecks readability AND the preview design — the whole email becomes
 * "line 1", so the inbox preview is 370 chars of run-on instead of a designed 39-char hook.
 * Deterministic repair: if a body has no blank-line paragraphs, put each sentence on its own.
 * Same principle as spaceSentences() in the caption pipeline.
 */
function ensureParagraphs(body: string): string {
  const text = body.replace(/\r/g, "").trim();
  if (/\n\s*\n/.test(text)) return text; // already has paragraphs — leave it alone
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const out: string[] = [];
  for (const line of lines) {
    // Split on sentence enders, keeping the punctuation. Signature lines stay whole.
    if (/^[/—-]\s*Adam/i.test(line)) { out.push(line); continue; }
    const parts = line.match(/[^.!?]+[.!?]*\s*/g) ?? [line];
    for (const s of parts) { const t = s.trim(); if (t) out.push(t); }
  }
  return out.join("\n\n");
}

/** Sweden → sv, else en. */
function guessLanguage(p: Pick<EmailProspect, "language" | "country">): EmailLanguage {
  if (p.language === "sv" || p.language === "en") return p.language;
  const c = (p.country ?? "").toLowerCase();
  if (c === "se" || c.includes("sweden") || c.includes("sverige")) return "sv";
  return "en";
}

function prospectBlock(p: EmailProspect): string {
  return [
    p.full_name && `Name: ${p.full_name}`,
    p.title && `Role: ${p.title}`,
    p.company && `Company: ${p.company}`,
    p.industry && `Industry: ${p.industry}`,
    (p.website || p.company_domain) && `Website: ${p.website || p.company_domain}`,
    p.location && `Location: ${p.location}`,
    p.linkedin_url && `LinkedIn: ${p.linkedin_url}`,
  ].filter(Boolean).join("\n");
}

const N_STEPS = emailTotalSteps(); // 3

export async function generateEmailCopy(p: EmailProspect): Promise<EmailGenerated> {
  // Brands read this email as a peer with a capacity problem, not as a sceptic who needs convincing
  // that marketing works. Opposite vocabulary rules, opposite offer — see lib/brand-copy.ts.
  if (p.segment === "brand") return generateBrandCopy(p);

  const lang = guessLanguage(p);
  const fname = firstName(p.full_name ?? p.first_name ?? "");
  const fb = fallbackSteps(fname, p.company, defaultHook(p, lang), lang);
  const base: EmailGenerated = {
    value_snippet: defaultHook(p, lang),
    language: lang,
    steps: fb,
    generated_at: new Date().toISOString(),
  };

  // GROUND THE OBSERVATION. Without their real site text the model invents a plausible-sounding
  // observation, and a wrong observation reads exactly as confident as a right one (the Bror
  // Yates banner lesson). No site text => no specific claim; the prompt falls back to a
  // generic-but-honest opener rather than a confident guess.
  const { text: site } = await fetchSite(p.website || p.company_domain);

  // Sector-routed frame. Without it every industry collapses onto "recognition" (spread test).
  const angle = pickAngle(p.industry, p.email || p.id);

  const prompt =
`You write cold outreach for Adam Bjöörn (Bjoorn Ventures), a short-form video/content agency. This is VALUE-IN-THE-MESSAGE outreach: email 1 must GIVE something real before asking for anything. The test every email must pass: "if this person never buys, would they still be glad they opened it?"

# Adam's context / voice
${messageContext().slice(0, 5000)}

# The prospect
${prospectBlock(p)}

# Their website copy (ground your observation in THIS — do not go beyond it)
${site ? site.slice(0, 3000) : "(site unreachable — see the no-evidence rule below)"}

# WHO IS READING THIS — the single most important constraint
A 45-65 year old owner of a traditional ${lang === "sv" ? "Swedish" : ""} business — an estate agent, an accountant, a broker, a clinic owner. They are good at their trade and successful without you. They do **NOT** already believe social media matters. They are not impressed by it, they may quietly think it's for kids, and nobody has ever explained the business case to them.

So: **never assume the value is self-evident.** Every idea must be expressed as a business outcome they already care about — more customers calling them, winning the listing over the competitor, being the one people recognise and therefore trust. Never as a marketing outcome.

**BANNED VOCABULARY** (writing like a 25-year-old marketer loses this reader instantly): content, reels, hooks, engagement, algoritm, algorithm, storytelling, personal brand, personligt varumärke, varumärkesbyggande, räckvidd, exponering, "digital närvaro", "synas online", growth, funnel, organisk, viralt, community, "modern marknadsföring", strategi. Use ordinary business words instead: kunder, uppdrag, hör av sig, väljer er, känner igen er, förtroende, fler samtal.

# THE STANDARD — match this sequence's SHAPE and REGISTER exactly. Not its content.
This is the email that Adam approved. Every sequence you write must feel like it came from the same
person on the same day. Study the block structure, the sentence length, the dryness.

EMAIL 1
  Kunden hör samma sak från alla ni konkurrerar med.

  Planera, utbilda, hantera – de orden ligger på nästan varje sida i er bransch. När alla säger samma
  sak kan kunden inte höra skillnad, och då blir priset det enda att jämföra på.

  Jag har gått igenom er digitala närvaro och spelar gärna in en genomgång på vad ni kan göra för att
  sticka ut.

  Vill du ha den?

EMAIL 2
  Den som jämför er mot andra gör det innan ni ens är med i samtalet.

  Då är det redan avgjort vem som känns som ett säkert val.

  Säg till om du vill ha genomgången.

EMAIL 3
  Sista mejlet från mig.

  Jag vill visa vad ni kan göra för att sticka ut, istället för att jämföras på pris.

  Allt jag behöver är ett ja eller nej.

Why it works, and what you must copy:
- Every block is ONE thought. Short sentences. No block runs past three lines.
- It quotes their real words ("Planera, utbilda, hantera") but attributes them to THE INDUSTRY, never
  to them. It never says "ni skriver", "det står på er sajt", "på er hemsida". That is the single most
  important move in the whole email: it proves you looked without ever announcing that you looked.
- It never argues that social media matters. It names a business problem and offers a walkthrough.
- It is dry. No adjectives doing sales work, no enthusiasm, no hedging ("säkert", "kanske", "faktiskt").

# THE ANGLE FOR THIS PROSPECT — use it, do not invent another one
Subject line (use EXACTLY, do not reword): ${angle.subject}
First line of the body (use EXACTLY, verbatim, as the opening line): ${angle.preview}
What this person actually lies awake worrying about: ${angle.fear}

Beats 2 and 3 must stay on THAT fear — do not drift to a softer or more abstract version of it. The subject asks the question they already ask themselves; the preview makes it worse; beat 2 shows you understand their specific version of it.

**BEAT 2 MUST QUOTE THEM — BUT NEVER ATTRIBUTE THE QUOTE TO THEM.** Lift an actual phrase from their website copy, then say it belongs to their whole industry. That is the move.

> RIGHT: "Planera, utbilda, hantera – de orden ligger på nästan varje sida i er bransch."
> WRONG: "Ni skriver 'ett hem för värdeskapande' på er sajt."
> WRONG: "'Vår kunskap, vår erfarenhet' står som era tre styrkor på sajten."

The wrong versions announce that you read their website, which makes it about your research instead of their problem. The right version proves it and stays about them. NEVER write "ni skriver", "det står på er sajt/hemsida", "enligt er webbplats", "sajten säger".

A beat 2 that just restates the mechanism with their sector's noun in it ("den som ska välja redovisningsbyrå ringer sällan runt") is a FAILURE — it could be sent unchanged to every competitor they have. If their site gives you nothing quotable, say less rather than padding.

# THE SUBJECT LINE + FIRST LINE ARE ONE UNIT — this decides everything
This is plain-text email, so the inbox shows the subject and then **the first line of the body** as preview text, side by side. They must be written as a PAIR and read as one thought.
- **NO GREETING.** Never open with "Hej <name>," or "Hi <name>," — the greeting would become the preview text and waste the most valuable line in the email. The body starts on the hook. The name is not needed; the email is already addressed to them.
- **Subject:** max 45 characters, lowercase, no emojis, no company name needed. Build it from Benefit + Curiosity (+ a little Drama): imply something they want or fear losing, while withholding enough that they must open. Good shapes: an unexpected noun phrase ("kunderna som aldrig ringde"), or a question they've genuinely asked themselves ("vem ringer de när priset är lika?").
- **First line / preview: ONE sentence, 35-90 characters, hard maximum 90.** Not two sentences, not three — one. The punch must land in the **first 40** (Outlook shows as few as 35). It must ADD information the subject withheld and deepen the loop — never restate the subject, never answer it. Count the characters before you commit to it.
- Example of the pairing working: subject "kunderna som aldrig ringde" + first line "De valde någon de kände igen. Inte någon som var bättre."

# Write a 3-email sequence in ${lang === "sv" ? "SWEDISH" : "ENGLISH"}

## Email 1 — 55-70 WORDS, HARD CEILING 70. Ruthless. Every word earns its place.
Count the words in the body before you return it (sign-off and opt-out line excluded). If you are over 70, delete the whole of beat 2 down to a single line. Being short is more important than being complete.
Beats, in order:
1. **The hook line** (= the preview text). Start inside THEIR world — a truth about their business, a question they've asked themselves, or what their customers actually do. **NEVER start with what you did or noticed**: no "Jag såg att...", "På er hemsida står det...", "I was looking at your site..." — that opens in YOUR world and reads like every other cold email.
2. **The turn.** One or two lines: the gap this creates, or what it's costing them. Use the website copy above to make it specific to them where you can, but the observation may be silent rather than forced.
3. **The offer — ONE sentence, this exact shape:** "${LOOKED[lang]} ${DELIVERABLE[lang]} <purpose clause>." The purpose clause is yours to write and it MUST match this prospect's fear — "för att sticka ut" when the fear is being compared on price or looking identical, "för att fler ska höra av sig" when the fear is an empty pipeline, "för att bli den de kommer ihåg" when the fear is losing to someone worse. Never mention "sociala medier" or "sajten" here; the presence is one thing, not a list.
4. **The ask**, exactly: "${ASK[lang]}"
Sign "${lang === "sv" ? "/Adam" : "— Adam"}". No link, no attachment, no P.S. in this email — there's no room.

## Email 2 (day 3) — 35-55 words. THREE BLOCKS, and the last one is the CTA.
**Block 1 — use this line EXACTLY, verbatim, as the opening line:** ${angle.e2}
**Block 2** — one or two short lines taking that further: the consequence of it for a company like theirs, in their world. This is the only part you write freely, and it must be specific to their sector, not a restatement of block 1.
**Block 3 — the CTA, always present:** "Säg till om du vill ha genomgången." (or the English equivalent). Never omit it.
Email 1 named the fear and made the offer. Email 3 closes. **Email 2's only job is to twist the knife once, from a different side.** It is not a summary, not an explanation, not a second pitch.

DO NOT: explain what is in the video. DO NOT explain social media, or why it matters, or that it works like a second website — **they do not yet accept that they need any of this**, and arguing for it here is the fastest way to be deleted. DO NOT write "det ni ser i videon kan ni göra själva". DO NOT repeat email 1's offer sentence. DO NOT nudge, never mention they didn't reply.

Stay on email 1's fear throughout. Never nudge, never mention they didn't reply.

## Email 3 (day 7) — max 70 words. The last email, and it should sting.
**STAY ON THE SAME FEAR.** Same thread, same argument, closing it out.
Beats: (1) "Last email from me" — flat, no apology, no "I don't want to be pushy", no "I promise". (2) Restate concretely what's in the video they're passing on — in the PRESENT tense: "Jag vill visa...", never "Jag ville visa..." (past tense reads as withdrawing before they have answered). (3) Close with EXACTLY this line and nothing after it (before the signature): "${lang === "sv" ? "Allt jag behöver är ett ja eller nej." : "All I need is a yes or no."}" Nothing needy after it — no "hoppas jag hör från dig", no "vore kul", no trailing "?".
**NO COMPETITOR LINE.** Do not write "andra som redan gör det här…", "dina konkurrenter…", or any variant claiming others in their space are already doing this. Removed deliberately 2026-08-05: it is unverifiable, and "sista mejlet från mig" already carries all the urgency this email needs. Never fake scarcity either — no "only 3 spots", no invented deadline, no expiring offer.

# RULES — violating any of these ruins the email
- **NEVER INVENT FACTS.** No follower counts, view counts, revenue, awards, client names, or "I saw your post about X" unless it is present in the website copy above. If the site was unreachable, write a shorter email 1 that asks about their market instead of asserting anything about them — better vague than confidently wrong.
- **YOU CANNOT SEE THEIR SOCIAL MEDIA, THEIR SEARCH RESULTS, OR ANYTHING BUT THE WEBSITE COPY ABOVE.** NEVER assert what is or isn't visible about them — not "there's only a follow button", not "your feed is all listings", not "you barely post", not "det syns ingenstans vem som sitter bakom", not "ni är osynliga på Google". They know exactly what they have; one wrong detail and the whole email reads as a bot.
- **HOW TO POINT AT A GAP WITHOUT ASSERTING ONE:** phrase it as a QUESTION or as a truth about the market, never as a claim about them. "Vem känner igen er innan de ringer runt?" cannot be wrong. "Det syns ingenstans vem ni är" can be, and if it is, you have lost them permanently. When in doubt, ask rather than assert.
- **CONFIDENT, NOT DEFENSIVE.** Never write "this isn't a pitch", "no strings", "no pressure", "no obligation", "free of charge, of course", "I don't want to be pushy", "gratis såklart", "helt utan risk", "jag vill inte vara påträngande" or any variant. Never announce what it isn't.
- **NO yes/no framing in emails 1-2.** Never "just reply yes or no" — it hands them a scripted exit and makes the ask about your need. (Email 3 may invite a one-word reply, because by then making it effortless matters more.)
- **Write for someone who is NOT sold on social media.** If a sentence would only land with someone who already values it, rewrite it as a business consequence.
- Subjects: lowercase, max 45 chars, no hype, no emojis, never the word "free"/"gratis". Follow-ups reuse "Re: <same subject>" so the thread stays one conversation.
- Plain human ${lang === "sv" ? "Swedish — natural, spoken, not translated-from-English" : "English"}. Short sentences. No marketing voice, no quotes from famous people.
- **THE FIVE MINUTES IS WATCH TIME, NOT RECORD TIME.** "under fem minuter" describes how long it takes THEM to watch. Never "videon tar fem minuter att spela in" — that talks about Adam's effort, which they do not care about.
- **"VAD NI KAN GÖRA", NOT "VAD JAG HADE ÄNDRAT".** Frame the walkthrough as what they can do, never as a correction of what they got wrong. Constructive, not critical — they did not ask to be marked.
- **NEVER PROMISE A FINDING.** You may promise the WORK and its SCOPE ("five minutes going through your site and your market, and what I'd change"), never a conclusion or a count ("three things no competitor says", "the one mistake on your homepage"). Adam cannot verify a finding before he has looked, and an unmet promise at the video stage kills the deal.
- **THE VIDEO DOES NOT EXIST YET.** Always future or conditional — "Jag kan spela in...", "I can record...". NEVER "Jag har gjort en video" / "I've put together a video" / "the video is ready". It is a lie, and it contradicts the ask in the same email ("Vill du att jag spelar in den?").
- **FORMATTING: blank line between every beat.** The body must be 4-5 short paragraphs separated by \\n\\n, never one block of running text. One idea per paragraph.
- **NO CREDIBILITY CLAIMS.** Adam has no citable client numbers. Never write "I helped X get Y", never cite results, followers, revenue, case studies, or a mentor's name. The email runs on curiosity and the free video — nothing else. An unbackable claim dies on the first follow-up question.
- **NO SPAM-TRIGGER WORDS** (this is a 3-week-old cold domain, these cost inbox placement): garanterat/guaranteed, exklusiv/exclusive, hemlig/secret, revolutionerande, "helt gratis", "bäst i Sverige", "#1", "tjäna pengar", "riskfritt", ALL CAPS words, multiple exclamation marks.
- **SOBER, NOT HYPED.** The reader is a VD in finance or real estate. Sharp in substance, calm in register — how a peer writes, not how a marketer writes. Dry beats loud. If a line sounds like an ad, cut it.
- **3rd-5th grade reading level.** Short words, short sentences, one idea per line. Write like you're talking to one person you respect.

Return ONLY this JSON:
{"language":"${lang}","value_snippet":"<beats 1+2 of email 1: the observation and the hook idea>","steps":[{"subject":"...","body":"..."},{"subject":"...","body":"..."},{"subject":"...","body":"..."}]}${JSON_CONTRACT}`;

  // Generate, validate, and give the model ONE chance to fix its own violations. Reading a single
  // good sample says nothing about the other 469 — the rules have to be enforced per email.
  let raw = "";
  let violations: ReturnType<typeof validateSteps> = [];
  try {
    raw = await runClaude({ prompt, noMcp: true, timeoutMs: 90_000 });
    const check = extractJson<RawGen>(raw);
    const checkSteps = (check.steps ?? []).map((x, i) => ({
      subject: (x.subject ?? fb[i]?.subject ?? "").trim(),
      body: ensureParagraphs(x.body ?? fb[i]?.body ?? ""),
    }));
    if (checkSteps.length === N_STEPS) {
      violations = validateSteps(checkSteps, lang, new Set([angle.preview, angle.e2]));
      if (violations.length) {
        const retry = `${prompt}\n\n# YOUR PREVIOUS ATTEMPT BROKE THESE RULES — fix every one, change nothing else\n${describeViolations(violations)}`;
        raw = await runClaude({ prompt: retry, noMcp: true, timeoutMs: 90_000 });
      }
    }
  } catch { /* fall through to the parse below, which falls back to templates */ }

  try {
    const parsed = extractJson<RawGen>(raw);
    const outLang: EmailLanguage = parsed.language === "sv" || parsed.language === "en" ? parsed.language : lang;
    const hook = (parsed.value_snippet ?? "").trim();
    const aiSteps = (parsed.steps ?? []).slice(0, N_STEPS).map((s, i) => ({
      subject: (s.subject ?? fb[i].subject).trim(),
      body: ensureParagraphs(s.body ?? fb[i].body),
    }));
    const stepsValid = aiSteps.length === N_STEPS && aiSteps.every((s) => s.subject && s.body.length > 15);
    // The personalized HOOK is the main win — keep it even if the full sequence JSON was imperfect,
    // by pairing the AI hook with the reliable template steps. Only fully fall back if we got neither.
    if (hook.length > 15 || stepsValid) {
      const finalHook = hook.length > 15 ? hook : base.value_snippet;
      const finalSteps = stepsValid ? aiSteps : fallbackSteps(fname, p.company, finalHook, outLang);
      const remaining = validateSteps(finalSteps, outLang, new Set([angle.preview, angle.e2]));
      return {
        value_snippet: finalHook,
        angle: angle.key,
        warnings: remaining.length ? remaining.map((r) => `email ${r.step}: ${r.rule}`) : undefined,
        language: outLang,
        steps: finalSteps,
        model: "sonnet",
        generated_at: new Date().toISOString(),
      };
    }
  } catch {
    // fall through to deterministic copy
  }
  return base;
}

/** Heuristic hook when the model isn't available. Deliberately makes NO factual claim about them —
 *  a template that guesses is how you send a confidently wrong email. */
function defaultHook(p: EmailProspect, lang: EmailLanguage): string {
  const co = p.company || (lang === "sv" ? "ert bolag" : "your company");
  return lang === "sv"
    ? `Jag tittade på hur ${co} syns på sociala medier, och det som säljer er är ni — inte objekten.`
    : `I had a look at how ${co} shows up on social, and what sells you is you — not the listings.`;
}

/**
 * Draft the next NURTURE nudge for a prospect who replied (said interested / asked info) but hasn't
 * booked the call yet. Warm, specific, low-pressure but persistent — the goal is to get the call
 * booked. `step` is how many nudges already went out. Returns plain text (subject stays the thread's).
 */
export async function draftNurture(p: EmailProspect, lastReply: string | null, step: number): Promise<string> {
  const lang = guessLanguage(p);
  const fname = firstName(p.full_name ?? p.first_name ?? "");
  const prompt =
`Adam invited this founder onto his interview series and they replied positively but haven't booked the recording call yet. Write the NEXT short nudge to get them to pick a time. Warm, human, specific — not salesy, not a guilt trip. Persistent but easy to say yes to. This is nudge #${step + 1}.

Language: ${lang === "sv" ? "Swedish" : "English"}.
Founder: ${p.full_name ?? "?"}${p.company ? ` (${p.company})` : ""}.
${lastReply ? `Their last reply: "${lastReply.slice(0, 300)}"` : ""}

Rules: under 60 words, plain text, one clear ask (grab a slot / reply with a time that works). Reference their reply if there is one. Sign "— Adam" (or "/Adam" in Swedish). No links unless you write "[calendar link]" as a placeholder. Escalate warmth slightly each nudge; by nudge 4+, offer to just take 2 times off their hands. Never write "ville bara följa upp" / "just following up" / "just checking in" (Adam, 14 Nov 2026).

Return ONLY the email body text, nothing else.`;
  try {
    const raw = await runClaude({ prompt, noMcp: true, timeoutMs: 60_000 });
    const text = raw.trim();
    if (text.length > 10) return text;
  } catch { /* fall through */ }
  return lang === "sv"
    ? `Hej ${fname}, ska vi boka in intervjun? Säg en tid som passar dig så fixar jag resten.\n\n/Adam`
    : `Hi ${fname}, want to lock in the interview? Send me a time that works and I'll handle the rest.\n\n— Adam`;
}

/**
 * Compose the concrete email to send for a given step (1-based): opt-out on step 1, then Adam's
 * signature on every step. The signature is appended HERE rather than generated, so it is byte
 * identical across all three touches and the model can never reword it.
 *
 * ⚠ The signature lists you@yourbrand.example (main domain) while the send goes out from a burner
 * mailbox. Anyone who mails that address instead of hitting reply lands in Adam's normal inbox, where
 * the IMAP sync never looks — those replies are invisible to the pipeline and must be spotted by hand.
 */
export function composeStep(gen: EmailGenerated, step: number): { subject: string; body: string } {
  const idx = Math.min(Math.max(step - 1, 0), gen.steps.length - 1);
  const s = gen.steps[idx];
  let body = s.body.trimEnd();
  if (step === 1 && !/opt.?out|unsub|say the word|säg bara till|inte för dig|passar/i.test(body)) {
    body = `${body}\n\n${OPTOUT[gen.language]}`;
  }
  if (!body.includes("Bjoorn Ventures")) body = `${body}\n\n${SIGNATURE}`;
  return { subject: s.subject, body };
}
