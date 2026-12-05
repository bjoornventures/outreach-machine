import { route, ok } from "@/lib/api";
import { getStep } from "@/lib/playbook";
import { AFTER_PAGE, CHECK_IN, FU1_TEMPLATE, FU2_TEMPLATE, NEW_PLATFORM, afterLoomPlan } from "@/lib/outreach-templates";
import { PAGE_FOLLOWUP_DAYS } from "@/lib/press-flow";

export const runtime = "nodejs";

/**
 * GET /api/followup-words → every follow-up, both kinds, for the Follow-ups page; the words in the code until he has saved his own, so the page is never empty.
 * Saving goes through PATCH /api/playbook (steps followups and reply; the intro in reply's templates).
 */
export const GET = route(async () => {
  const [first, reply] = await Promise.all([getStep("followups"), getStep("reply")]);
  const firstRows = first.sequence.length ? first.sequence : [{ day: 2, channel: "Any", what: "", ...FU1_TEMPLATE }, { day: 5, channel: "Any", what: "The close", ...FU2_TEMPLATE }];
  const afterRows = reply.sequence.length ? reply.sequence : [
    ...PAGE_FOLLOWUP_DAYS.map((day, i) => ({ day, channel: "Same platform", what: "", sv: AFTER_PAGE.sv[i], en: AFTER_PAGE.en[i] })),
    { day: 7, channel: "Same platform", what: "weekly", sv: CHECK_IN.sv, en: CHECK_IN.en },
  ];
  // the intro on a platform he has never written to them on: saved in the step's templates, these words until he has
  const intro = { sv: reply.templates?.sv || NEW_PLATFORM.sv, en: reply.templates?.en || NEW_PLATFORM.en };
  return ok({ first: firstRows, afterLoom: afterRows, intro, days: afterLoomPlan(reply.sequence, "sv").days });
});
