// The client-facing portal — everything a client can see, resolved from one token.
//
// WHY THIS EXISTS: from the 6 Sept mentor call — "when my client is like, Alessandro, please send
// me the to-dos, which is something I had to always get in a browser and then send to them, I
// just say, go to your portal, get it yourself." Every one of those asks is an interruption that
// produces nothing, and answering them by hand does not scale past a couple of clients.
//
// TWO RULES, because this is the only surface in the app a non-employee reads:
//
//   1. WHITELIST, never blacklist. Every field returned below is named explicitly. The account row
//      carries call prep, potential scores, internal notes and outreach provenance; a `select("*")`
//      here would hand a client the file Adam keeps ON them. Nothing reaches this file that was not
//      deliberately put here.
//   2. The token is the whole authentication. It is long and random, resolved server-side only —
//      the browser never talks to Supabase, so there is no anon policy to get wrong.

import { supabaseAdmin as db } from "./supabase";
import { bjoornDb } from "./db";
import { getOnboarding, partyOf } from "./client-onboarding";
import { portalOnboardingFor, type PortalOnboarding } from "./portal-onboarding";

export interface PortalMeeting {
  id: string;
  title: string | null;
  date: string | null;
  /** The Fathom recording, when there is one — "Aufzeichnung ansehen" on Alessandro's page. */
  recordingUrl: string | null;
  summary: string | null;
  /** The client's own next steps from that call. Never Adam's. */
  nextSteps: { id: string; text: string; dueOn: string | null; done: boolean }[];
}

export interface PortalRoadmapItem {
  id: string;
  title: string;
  detail: string | null;
  phase: string | null;
  status: "planned" | "in_progress" | "done" | "blocked";
  targetDate: string | null;
}

export interface PortalMetric {
  metric: string;
  points: { date: string; value: number }[];
}

export interface Portal {
  account: { id: string; name: string; company: string | null; language: string };
  meetings: PortalMeeting[];
  roadmap: PortalRoadmapItem[];
  metrics: PortalMetric[];
  /** Open items assigned to the client across every call — the "what do you owe me" list. */
  openForClient: { id: string; text: string; dueOn: string | null; meetingTitle: string | null }[];
  /** The Brand Blueprint Google Doc, once the assets were generated from their questionnaire. */
  blueprintUrl: string | null;
  /** The steps from "yes" to the first weekly call. Null until Adam has sent them. */
  onboarding: PortalOnboarding | null;
  /** The portal token, for the client's own actions (sign, details, booking). */
  token: string;
}

/**
 * Resolve a portal token to everything that client may see. Returns null for an unknown token —
 * the caller must render a plain 404 and NOT say "no such portal", which would confirm to a
 * scanner that the endpoint is real and token-shaped.
 */
export async function buildPortal(token: string, opts: { preview?: boolean } = {}): Promise<Portal | null> {
  // Guard before touching the database: a token is base64url from randomBytes(24), so anything
  // short or oddly-shaped is a probe, not a typo.
  if (!token || token.length < 16 || token.length > 128 || !/^[A-Za-z0-9_-]+$/.test(token)) return null;

  const { data: acctRow } = await db
    .from("accounts")
    .select("id, name, email, company, language, kind, onboarding_submission_id")
    .eq("portal_token", token)
    .maybeSingle();

  const account = acctRow as
    | { id: string; name: string; email?: string | null; company: string | null; language: string | null; kind: string; onboarding_submission_id?: string | null }
    | null;
  // Only clients get a portal. A prospect holding a leaked token must see the same 404 as a
  // stranger — the portal is part of what they are buying.
  // The one exception is Adam's own preview before sending (the page checks his session): he
  // reviews the portal while they are still a prospect.
  if (!account || (account.kind !== "client" && !opts.preview)) return null;

  const [{ data: meetingRows }, { data: todoRows }, { data: roadmapRows }, { data: metricRows }] =
    await Promise.all([
      db
        .from("meetings")
        .select("id, title, meeting_date, fathom_url, summary")
        .eq("account_id", account.id)
        .eq("status", "processed")
        .order("meeting_date", { ascending: false })
        .limit(50),
      // owner='client' only. Adam's own to-dos are his working notes and are none of the client's
      // business — showing them would turn the portal into a status report on Adam.
      db
        .from("todos")
        .select("id, text, due_on, state, meeting_id, created_at")
        .eq("account_id", account.id)
        .eq("owner", "client")
        .order("due_on", { ascending: true, nullsFirst: false }),
      db
        .from("roadmap_items")
        .select("id, title, detail, phase, status, target_date")
        .eq("account_id", account.id)
        .eq("visible", true)
        .order("position", { ascending: true })
        .order("target_date", { ascending: true, nullsFirst: false }),
      db
        .from("metrics")
        .select("metric, value, captured_on")
        .eq("account_id", account.id)
        .order("captured_on", { ascending: true })
        .limit(1000),
    ]);

  // Someone who came in through the onboarding flow sees only the collaboration: the sales calls
  // and what was said about price before the yes are not theirs to read back. The line is the
  // moment the portal opened for them; in Adam's preview before sending, that moment is now.
  const onboardingRow = await getOnboarding(account.id).catch(() => null);
  const since = onboardingRow ? new Date(onboardingRow.sent_at ?? Date.now()).getTime() : null;
  const after = (iso: string | null | undefined) => since == null || (iso != null && new Date(iso).getTime() >= since);

  const todos = ((todoRows ?? []) as {
    id: string; text: string; due_on: string | null; state: string; meeting_id: string | null; created_at: string | null;
  }[]).filter((t) => after(t.created_at));

  const byMeeting = new Map<string, typeof todos>();
  for (const t of todos) {
    if (!t.meeting_id) continue;
    const list = byMeeting.get(t.meeting_id) ?? [];
    list.push(t);
    byMeeting.set(t.meeting_id, list);
  }

  const meetings: PortalMeeting[] = ((meetingRows ?? []) as {
    id: string; title: string | null; meeting_date: string | null; fathom_url: string | null; summary: string | null;
  }[]).filter((m) => after(m.meeting_date)).map((m) => ({
    id: m.id,
    title: m.title,
    date: m.meeting_date,
    recordingUrl: m.fathom_url,
    summary: m.summary,
    nextSteps: (byMeeting.get(m.id) ?? []).map((t) => ({
      id: t.id,
      text: t.text,
      dueOn: t.due_on,
      done: t.state === "done",
    })),
  }));

  const meetingTitle = new Map(meetings.map((m) => [m.id, m.title]));

  // The blueprint link lives on the questionnaire submission (the hub's `submissions` table; the
  // old second Supabase project was merged in and deleted 7 Nov 2026). Best effort: a failed read
  // here must not take the whole portal down.
  let blueprintUrl: string | null = null;
  if (account.onboarding_submission_id) {
    try {
      const { data: sub } = await bjoornDb.from("submissions").select("drive_folder_url").eq("id", account.onboarding_submission_id).maybeSingle();
      blueprintUrl = ((sub as { drive_folder_url?: string | null } | null)?.drive_folder_url) ?? null;
    } catch { /* no link, no section */ }
  }

  const series = new Map<string, { date: string; value: number }[]>();
  for (const r of (metricRows ?? []) as { metric: string; value: number; captured_on: string }[]) {
    const list = series.get(r.metric) ?? [];
    list.push({ date: r.captured_on, value: Number(r.value) });
    series.set(r.metric, list);
  }

  return {
    account: {
      id: account.id,
      name: account.name,
      company: account.company,
      // Swedish is the working language for most of this book; English is the fallback, never a
      // guess from the name.
      language: account.language === "sv" ? "sv" : "en",
    },
    meetings,
    // Mapped rather than cast: the portal's shape is camelCase and the row's is snake_case, and a
    // cast would have shipped `targetDate: undefined` to every roadmap row without complaint.
    roadmap: ((roadmapRows ?? []) as {
      id: string; title: string; detail: string | null; phase: string | null;
      status: PortalRoadmapItem["status"]; target_date: string | null;
    }[]).map((r) => ({
      id: r.id, title: r.title, detail: r.detail, phase: r.phase,
      status: r.status, targetDate: r.target_date,
    })),
    metrics: [...series.entries()].map(([metric, points]) => ({ metric, points })),
    blueprintUrl,
    onboarding: await portalOnboardingFor(account.id, partyOf(account), Boolean(opts.preview)).catch(() => null),
    token,
    openForClient: todos
      .filter((t) => t.state !== "done")
      .map((t) => ({
        id: t.id,
        text: t.text,
        dueOn: t.due_on,
        meetingTitle: t.meeting_id ? meetingTitle.get(t.meeting_id) ?? null : null,
      })),
  };
}

/**
 * The portal's copy, in the client's language. Kept here so the page has no strings of its own.
 *
 * Typed explicitly rather than inferred from `as const`: inference would make each language its
 * own literal type, so the Swedish block would not be assignable where the English one is expected
 * and every caller would need a cast. The interface is the contract; the blocks implement it.
 */
export interface PortalCopy {
  meetings: string;
  nextSteps: string;
  watchRecording: string;
  showMore: string;
  showLess: string;
  roadmap: string;
  yourItems: string;
  performance: string;
  yourBrand: string;
  brandIntro: string;
  openBlueprint: string;
  noMeetings: string;
  noRoadmap: string;
  nothingOpen: string;
  status: Record<PortalRoadmapItem["status"], string>;
}

export const PORTAL_COPY: Record<"en" | "sv", PortalCopy> = {
  en: {
    meetings: "Our meetings",
    nextSteps: "Next steps",
    watchRecording: "Watch the recording",
    showMore: "Show more",
    showLess: "Show less",
    roadmap: "Roadmap",
    yourItems: "Waiting on you",
    performance: "Performance",
    yourBrand: "Your brand",
    brandIntro: "The Brand Blueprint we built from your questionnaire: story, ideal client, voice, offer and the concept.",
    openBlueprint: "Open the Brand Blueprint",
    noMeetings: "No meetings yet. This fills in after our first call.",
    noRoadmap: "The roadmap goes up here once we have agreed the plan.",
    nothingOpen: "Nothing is waiting on you right now.",
    status: { planned: "Planned", in_progress: "In progress", done: "Done", blocked: "Blocked" },
  },
  sv: {
    meetings: "Våra möten",
    nextSteps: "Nästa steg",
    watchRecording: "Se inspelningen",
    showMore: "Visa mer",
    showLess: "Visa mindre",
    roadmap: "Färdplan",
    yourItems: "Väntar på dig",
    performance: "Resultat",
    yourBrand: "Ditt varumärke",
    brandIntro: "Den Brand Blueprint vi byggt från ditt frågeformulär: berättelse, idealkund, röst, erbjudande och koncept.",
    openBlueprint: "Öppna din Brand Blueprint",
    noMeetings: "Inga möten än. Det här fylls i efter vårt första samtal.",
    noRoadmap: "Färdplanen hamnar här när vi har enats om upplägget.",
    nothingOpen: "Inget väntar på dig just nu.",
    status: { planned: "Planerat", in_progress: "Pågår", done: "Klart", blocked: "Blockerat" },
  },
};
