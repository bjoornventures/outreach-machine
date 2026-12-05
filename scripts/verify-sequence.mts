// Pure-logic checks for the sequence engine. No database, no network — runnable before the
// migrations are applied, which is the point: the dependency and eligibility rules are the
// part where a mistake shows up as a message sent to the wrong person at the wrong time.
//
//   npx tsx scripts/verify-sequence.mts     (or: npx tsc + node)

import {
  STANDARD_PLAN, HIGH_VALUE_PLAN, POST_LOOM_PLAN, planFor, isEligible, blockedReason,
  queueGroup, dueDateFor, emailSteps, linkedInSteps, firstEmailKeys, isColdSequence,
  bannerKeys, isBannerStep,
  type EligibilityTouch,
} from "../lib/sequence-plan";
import { renderTemplate, templateKeys, hasTemplate } from "../lib/copy/index";

let failed = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) { console.log(`  ok   ${name}`); return; }
  failed += 1;
  console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
}

const past = new Date(Date.now() - 60_000).toISOString();
const future = new Date(Date.now() + 86_400_000).toISOString();

console.log("\nPlan shape");
// LinkedIn runs to COMPLETION first. It is the only channel that has ever booked a call
// (85 replies and 5 calls from 500 messages, against 19 replies and zero calls from 343 emails).
check("standard is LinkedIn-first", STANDARD_PLAN[0].channel === "linkedin_dm",
  `starts with ${STANDARD_PLAN[0].channel}`);
const stdChannels = STANDARD_PLAN.map((s) => s.channel);
check("every LinkedIn step comes before every email step",
  Math.max(...stdChannels.map((c, i) => (c === "linkedin_dm" ? i : -1))) <
  Math.min(...stdChannels.map((c, i) => (c === "email" ? i : 99))),
  stdChannels.join(" → "));
check("every email step comes before every Instagram step",
  Math.max(...stdChannels.map((c, i) => (c === "email" ? i : -1))) <
  Math.min(...stdChannels.map((c, i) => (c.startsWith("instagram") ? i : 99))),
  stdChannels.join(" → "));
const hvChannels = HIGH_VALUE_PLAN.map((s) => s.channel);
check("high_value is LinkedIn-first too (after the prep tasks)",
  Math.max(...hvChannels.map((c, i) => (c === "linkedin_dm" ? i : -1))) <
  Math.min(...hvChannels.map((c, i) => (c === "email" ? i : 99))),
  hvChannels.join(" → "));
check("instagram_dm is the last standard step",
  STANDARD_PLAN[STANDARD_PLAN.length - 1].channel === "instagram_dm");
check("only email steps are auto in standard",
  STANDARD_PLAN.every((s) => !s.auto || s.channel === "email"));
check("only email steps are auto in high_value",
  HIGH_VALUE_PLAN.every((s) => !s.auto || s.channel === "email"));
check("no linkedin or instagram step is ever auto",
  [...STANDARD_PLAN, ...HIGH_VALUE_PLAN].every(
    (s) => !(s.auto && (s.channel.startsWith("linkedin") || s.channel.startsWith("instagram")))),
  "an automated LinkedIn send is what restricted the account four times");
check("seq numbers are unique and ordered",
  STANDARD_PLAN.every((s, i) => s.seq === i + 1));
check("high_value seq numbers are unique and ordered",
  HIGH_VALUE_PLAN.every((s, i) => s.seq === i + 1));
check("day offsets never go backwards",
  STANDARD_PLAN.every((s, i) => i === 0 || s.day_offset >= STANDARD_PLAN[i - 1].day_offset));
check("post-loom is 8 steps, 2 days apart",
  POST_LOOM_PLAN.length === 8 && POST_LOOM_PLAN[1].day_offset - POST_LOOM_PLAN[0].day_offset === 2);

console.log("\nDependencies");
const hv = planFor("high_value");
const firstEmail = hv.find((s) => s.channel === "email")!;
check("high_value first email depends on a prep task", firstEmail.depends_on_seq != null);
const prepTasks = hv.filter((s) => s.channel === "task");
check("prep tasks are chained in order",
  prepTasks.slice(1).every((s, i) => s.depends_on_seq === prepTasks[i].seq));
// The connect step was removed deliberately: connects are worked from a list outside the
// dashboard and are not tracked, and a person enters the LinkedIn lane only on acceptance. The
// invariant that replaces "the DM needs an accepted connect" is that the FOLLOW-UPS cannot jump
// the message — chasing someone who was never messaged is worse than not chasing at all.
check("no plan contains a connect step",
  ![...STANDARD_PLAN, ...HIGH_VALUE_PLAN].some((s) => s.channel === "linkedin_connect"));

const liSteps = linkedInSteps("standard");
check("LinkedIn is message → follow-up 1 → follow-up 2", liSteps.length === 3);
check("each LinkedIn follow-up depends on the message before it",
  liSteps.slice(1).every((s, i) => s.depends_on_seq === liSteps[i].seq),
  liSteps.map((s) => `${s.seq}<-${s.depends_on_seq ?? "none"}`).join(" "));
check("the follow-up gaps are the old /track cadence (+2 then +3)",
  liSteps[1].day_offset - liSteps[0].day_offset === 2 &&
  liSteps[2].day_offset - liSteps[1].day_offset === 3);

console.log("\nRenumbering");
// ⚠ THE ONE THAT MATTERS. contacts.generated.steps is indexed by the position of the step among
// the plan's EMAIL steps. A literal seq map (1→0, 2→1, 5→2) survived a renumbering once and sent
// the cold opener to people mid-sequence, and made the entire high-value tier unsendable.
// These assertions are the mapping written down independently of the code that derives it.
const stdEmails = emailSteps("standard");
check("standard has exactly 3 email steps (observation, proof, close)",
  stdEmails.length === 3, stdEmails.map((s) => s.template_key).join(", "));
check("standard generated.steps[0] is the observation",
  stdEmails[0].template_key === "email_observation", String(stdEmails[0].template_key));
check("standard generated.steps[1] is the proof", stdEmails[1].template_key === "email_proof");
check("standard generated.steps[2] is the close", stdEmails[2].template_key === "email_close");
const hvEmails = emailSteps("high_value");
check("high_value generated.steps[0] is the personalised first touch",
  hvEmails[0].template_key === "email_high_value_first", String(hvEmails[0].template_key));
check("high_value generated.steps[1] is the close", hvEmails[1]?.template_key === "email_close");
check("the send lane's first-touch keys are the plans' first emails",
  firstEmailKeys().includes("email_observation") && firstEmailKeys().includes("email_high_value_first"),
  firstEmailKeys().join(", "));
check("post_loom is NOT a cold cadence — its copy is never read from generated.steps",
  !isColdSequence("post_loom"),
  "mapping it by position sent the cold opener to somebody who had already replied");
// The email steps must be dateable behind the LinkedIn lane: their offsets are read relative to
// the FIRST email step, so the first one has to be the earliest.
check("the first email step is the earliest-dated email step",
  stdEmails.every((s) => s.day_offset >= stdEmails[0].day_offset));
check("the email lane starts after the last LinkedIn step",
  stdEmails[0].day_offset >= liSteps[liSteps.length - 1].day_offset,
  `email at day ${stdEmails[0].day_offset}, last LinkedIn at day ${liSteps[liSteps.length - 1].day_offset}`);

console.log("\nEligibility");
const bannerSeq = liSteps[0].seq;
const fu1Seq = liSteps[1].seq;
const bannerPending: EligibilityTouch = { seq: bannerSeq, status: "pending", due_at: past };
const fu1: EligibilityTouch = { seq: fu1Seq, status: "pending", due_at: past, depends_on_seq: bannerSeq };
check("follow-up 1 is NOT eligible while the banner message is unsent",
  !isEligible(fu1, [bannerPending, fu1]),
  "chasing someone who was never messaged is worse than not chasing");
check("blocked reason names the blocking step",
  (blockedReason(fu1, [bannerPending, fu1]) ?? "").includes(`step ${bannerSeq}`),
  blockedReason(fu1, [bannerPending, fu1]) ?? "no reason");

const bannerSent: EligibilityTouch = { seq: bannerSeq, status: "done", due_at: past, outcome: "sent" };
check("follow-up 1 IS eligible once the banner has gone out",
  isEligible(fu1, [bannerSent, fu1]));

const outcomeGated: EligibilityTouch = {
  seq: fu1Seq, status: "pending", due_at: past, depends_on_seq: bannerSeq, depends_on_outcome: "accepted",
};
check("an outcome-gated step still requires its exact outcome",
  !isEligible(outcomeGated, [bannerSent, outcomeGated]));

check("an unanchored touch is never eligible",
  !isEligible({ seq: 1, status: "pending", due_at: null }, []),
  "this is what lets the connect touch exist from save time without sending");
check("a future touch is not eligible",
  !isEligible({ seq: 1, status: "pending", due_at: future }, []));
check("a done touch is not eligible",
  !isEligible({ seq: 1, status: "done", due_at: past }, []));
check("a claimed touch is still eligible (mid-send)",
  isEligible({ seq: 1, status: "claimed", due_at: past }, []));

console.log("\nQueue grouping");
check("linkedin_connect and linkedin_dm share a group",
  queueGroup("linkedin_connect") === "linkedin" && queueGroup("linkedin_dm") === "linkedin");
check("task lands in prep", queueGroup("task") === "prep");

console.log("\nDue dates");
const anchor = "2026-08-22T09:14:00.000Z";
check("day 0 is the anchor instant", dueDateFor(anchor, 0) === anchor);
check("day 3 is exactly 3 days later",
  new Date(dueDateFor(anchor, 3)).getTime() - new Date(anchor).getTime() === 3 * 86_400_000);

// ── Which steps carry a banner ───────────────────────────────────────────────
//
// The Send screen mounts a per-card banner lookup, and each one costs four reads. Gated on the
// CHANNEL it mounted for all 154 workable LinkedIn cards — 145 of them follow-ups with no banner
// — and 154 requests against the browser's six-per-host limit left the page on "Loading the
// queue…" indefinitely. These checks keep the gate on the step, so a fourth follow-up can never
// silently re-widen it.
console.log("\nBanner steps");
check("only the FIRST LinkedIn step of each cold plan carries a banner",
  bannerKeys().length === 2 && bannerKeys().includes("li_dm_first") && bannerKeys().includes("li_dm_high_value"),
  bannerKeys().join(", "));
check("the follow-ups carry no banner",
  !isBannerStep("li_fu_1") && !isBannerStep("li_fu_2"));
check("no email or task step is ever a banner step",
  [...STANDARD_PLAN, ...HIGH_VALUE_PLAN, ...POST_LOOM_PLAN]
    .filter((s) => s.channel !== "linkedin_dm")
    .every((s) => !isBannerStep(s.template_key)));
check("a null template_key is not a banner step", !isBannerStep(null) && !isBannerStep(undefined));

console.log("\nCopy registry");
const planKeys = [...new Set(
  [...STANDARD_PLAN, ...HIGH_VALUE_PLAN, ...POST_LOOM_PLAN]
    .map((s) => s.template_key).filter((k): k is string => !!k))];
check(`every plan template_key exists (${planKeys.length} keys)`,
  planKeys.every(hasTemplate),
  planKeys.filter((k) => !hasTemplate(k)).join(", "));
check("registry has no orphan keys",
  templateKeys().every((k) => planKeys.includes(k)),
  templateKeys().filter((k) => !planKeys.includes(k)).join(", "));

const renderFails: string[] = [];
for (const key of planKeys) {
  for (const language of ["sv", "en"] as const) {
    const r = renderTemplate(key, {
      full_name: "Niklas Ljung", company: "Nordiska AB", language,
      value_snippet: "ni kör tre annonser med samma stillbild",
      asset_url: "https://example.com/audit", website: "https://site-f2fa.example",
    });
    if (!r.body.trim()) renderFails.push(`${key}/${language}: empty body`);
    if (/\{[a-z_]+\}/i.test(r.body)) renderFails.push(`${key}/${language}: unresolved placeholder`);
  }
}
check(`all ${planKeys.length * 2} renders produce clean copy`, renderFails.length === 0, renderFails.join("; "));

// House rules that are locked decisions, not preferences.
const BANNED = [/inget s[äa]lj/i, /not a pitch/i, /no strings/i, /\bhaster\b/i];
const banned: string[] = [];
for (const key of planKeys) {
  for (const language of ["sv", "en"] as const) {
    const body = renderTemplate(key, {
      full_name: "Niklas Ljung", company: "Nordiska AB", language,
      value_snippet: "x", asset_url: "https://example.com/a",
    }).body;
    for (const re of BANNED) if (re.test(body)) banned.push(`${key}/${language} matched ${re}`);
  }
}
check("no banned disclaimer or urgency phrasing in any template", banned.length === 0, banned.join("; "));

const touch1 = renderTemplate("email_observation", {
  full_name: "Niklas", company: "Nordiska AB", language: "sv",
  value_snippet: "x", asset_url: "https://example.com/portfolio",
});
check("proof never lands on touch 1", !touch1.body.includes("https://example.com/portfolio"),
  "locked rule: the portfolio link belongs on touch 2");

console.log(`\n${failed === 0 ? "ALL CHECKS PASSED" : `${failed} CHECK(S) FAILED`}\n`);
process.exit(failed === 0 ? 0 : 1);
