// ── Core CRM ────────────────────────────────────────────────────────────────

export type AccountKind = "prospect" | "client";

/**
 * prospect: new → value_given → call_booked → sales_call_booked → proposal → won
 *           …and four ways out: lost, not_a_fit, partner, on_hold
 *  client:  active | paused | churned | internal
 *
 * `accounts.status` is a plain text column with no CHECK constraint, so this vocabulary lives here
 * and nowhere else. Five of these were added because the pipeline had no honest way to say what had
 * actually happened, and everyone piled up in "Call booked" forever:
 *   no_show   — the call was booked and they didn't turn up (or it moved again). Needs re-booking,
 *               which is a different action from prepping, so it can't share the call_booked status.
 *   discovery_done — Call 1 HAPPENED and Call 2 isn't in the diary yet. Without it, a prospect you
 *               have already interviewed still reads "Discovery booked — Call 1, prep the interview"
 *               for as long as it takes them to answer, which is exactly the board lying about
 *               where someone stands. The next action here is a follow-up, not preparation.
 *   sales_call_booked — Call 2 is in the diary. A different stage from call_booked because it is a
 *               different call and a different preparation: Call 1 is the discovery interview,
 *               Call 2 is the close — the concept gets walked and the price gets said. Collapsing
 *               the two meant Clientco's booked close read as "prep the discovery call".
 *   not_a_fit — you had the call and decided against it. Not "lost" (you didn't lose it).
 *   partner   — a real relationship that is never going to be a sale. Carl is the Clientone partner,
 *               not a PreMarkets prospect, and counting him as one overstated the pipeline by 25%.
 *   on_hold   — real, parked, not dead.
 * And on the client side:
 *   internal  — Adam's own brand. Needs an account (meetings, content, todos all key on one) but is
 *               not a paying client and must never appear in the client list or the money numbers.
 */
export type AccountStatus =
  | "new" | "value_given" | "call_booked" | "discovery_done" | "sales_call_booked" | "no_show" | "proposal" | "won"
  | "lost" | "not_a_fit" | "partner" | "on_hold"
  | "active" | "paused" | "churned" | "internal";

/**
 * What list endpoints actually return. `lib/accounts.ts` never selects the four fat jsonb bundles —
 * they'd be ~10 KB per row shipped to a sidebar that renders a name — so any list row has presence
 * booleans where the bundles would be. Declared here (types only, no server imports) so client
 * components can use the honest shape instead of `Account`.
 */
export type AccountListRow =
  Omit<Account, "profile_snapshot" | "call_prep" | "interview_catalog" | "potential_breakdown"> & {
    has_profile: boolean;
    has_call_prep: boolean;
    has_interview_catalog: boolean;
  };

/**
 * Who the Prospects board is allowed to hold: someone who booked a call, and everyone downstream
 * of that.
 *
 * `new` and `value_given` are deliberately absent. A lead that has only been connected with,
 * messaged, or sent a banner belongs in `leads` and is worked from the LinkedIn tabs — it does not
 * need a CRM account, a vault folder, call prep or a knowledge base. Treating "accepted my
 * connection request" as a relationship is what turned 2 471 leads into 514 prospects and 514
 * folders in the Obsidian vault in a single click.
 *
 * Manual adds are exempt (`source = 'manual'`): if Adam typed someone in by hand — a referral,
 * inbound, someone he met — that's a decision, and it stands whatever stage they're at.
 */
export const PROSPECT_MIN_STAGE: AccountStatus[] = [
  "call_booked", "discovery_done", "sales_call_booked", "no_show", "proposal", "on_hold",
  "won", "lost", "not_a_fit", "partner",
];

/** Does this account belong on the Prospects board at all? */
export function isTrackedProspect(a: { status: AccountStatus | string; source?: string }): boolean {
  return a.source === "manual" || PROSPECT_MIN_STAGE.includes(a.status as AccountStatus);
}

/** Prospect statuses still worth working. Anything else is out of the pipeline. */
export const OPEN_PROSPECT_STATUSES: AccountStatus[] =
  ["new", "value_given", "call_booked", "discovery_done", "sales_call_booked", "no_show", "proposal", "on_hold"];

/** Closed / parked — excluded from pipeline counts and from the sidebar picker. */
export const CLOSED_PROSPECT_STATUSES: AccountStatus[] =
  ["won", "lost", "not_a_fit", "partner"];

/**
 * Every option a prospect's status dropdown must offer, in pipeline order.
 *
 * Exported rather than re-typed per page for a concrete reason: three pages each kept their own
 * six-item copy, so the moment a prospect held a status not on one page's list, that page's <select>
 * silently fell back to rendering its FIRST option — showing "New" for someone who had no-showed,
 * and rewriting them to "New" on the next change.
 */
export const PROSPECT_STATUS_OPTIONS: AccountStatus[] = [
  ...OPEN_PROSPECT_STATUSES, ...CLOSED_PROSPECT_STATUSES,
];

/** The client side of the same list. `internal` is here so Adam's own brand can be set from the UI. */
export const CLIENT_STATUS_OPTIONS: AccountStatus[] = ["active", "paused", "churned", "internal"];

export interface MarketingOverview {
  who?: string;
  what_they_sell?: string;
  goal?: string;
  channels?: string[];
}

/**
 * One call's live notes — what Adam typed next to the plan while it was happening.
 *
 * Kept apart from CallPrep because the plan is the input and this is the output: regenerating or
 * editing the plan must never touch what was actually said, and one prospect has several calls
 * against one evolving plan.
 */
export interface CallNoteSession {
  id: string;
  /** "Discovery call", "Call 2 — close". Editable, because the second call isn't the first. */
  title: string;
  started_at: string;
  /** Null while the call is live. Set on "End call", which is also what writes it to the vault. */
  ended_at: string | null;
  /** Free text per phase, keyed by the phase's own key from the framework. `_top` is the scratch box. */
  notes: Record<string, string>;
  /** Questions ticked off as asked, as `${phaseKey}:${questionIndex}`. */
  asked: string[];
  /** Vault-relative path of the written notes doc, once the call has ended. */
  vault_path: string | null;
}

/** One cached research link. Mirrors ResearchLink in lib/research-links.ts (server-side). */
export interface ResearchLinkRow {
  url: string;
  label: string | null;
  text: string;
  chars: number;
  fetched_at: string | null;
  error: string | null;
}

export interface Account {
  /** The client portal's token (0028). Null for prospects — only a client gets a portal. */
  portal_token?: string | null;
  // The Brand Blueprint questionnaire (migration 0048). Optional because older rows never had them.
  onboarding_token?: string | null;
  onboarding_link_created_at?: string | null;
  onboarding_submission_id?: string | null;
  onboarding_submitted_at?: string | null;
  onboarding_assets_at?: string | null;
  /** The person behind the account (contacts.id, migration 0019). */
  contact_id?: string | null;
  id: string;
  kind: AccountKind;
  name: string;
  company: string | null;
  slug: string;
  email: string | null;
  linkedin_url: string | null;
  website: string | null;
  instagram_handle: string | null;
  telegram_channel: string | null;
  // Every way to reach them (0028 whatsapp/phone, 0030 tiktok/youtube handles, 0049 facebook).
  whatsapp?: string | null;
  phone?: string | null;
  facebook_url?: string | null;
  youtube_handle?: string | null;
  tiktok_handle?: string | null;
  /** 0054: addresses beyond `email`, and links with no field of their own (Skool, a community). */
  emails?: string[] | null;
  links?: { label: string; url: string }[] | null;
  vault_folder: string | null;
  bjoorn_client_slug: string | null;
  source: "manual" | "outreach";
  outreach_lead_id: string | null;
  status: AccountStatus;
  potential_score: number | null;
  potential_tier: string | null;
  potential_breakdown: Record<string, unknown> | null;
  marketing_overview: MarketingOverview | null;
  last_touch_at: string | null;
  /** The two halves of "who owes whom" (migration 0016). */
  last_outbound_at: string | null;
  last_inbound_at: string | null;
  /** The next call in the diary, and whether THEY accepted the invite (migration 0016). */
  next_call_at: string | null;
  next_call_kind: "discovery" | "sales" | null;
  next_call_confirmed: boolean;
  /** Which page in Adam's Notion (Business page, under the person's heading) belongs to which call (migration 0075, lib/notion-calls.ts). */
  notion_calls?: Record<string, { page_id: string; url: string; type: "Intro" | "Koncept"; written_at: string }> | null;
  notes: string | null;
  // ── prospect pipeline (migration 0012) ──
  /** Language for everything written for them — call prep, brand assets, the concept site. */
  language: "sv" | "en" | null;
  /**
   * The full LinkedIn/company scrape, carried over from the outreach lead (raw_profile +
   * search_profile merged) or captured by the Add-prospect enrich step. Everything downstream —
   * call prep, brand assets, the concept — is written from this, so it lives on the account rather
   * than staying stranded on the lead row.
   */
  profile_snapshot: Record<string, unknown> | null;
  /** Generated discovery-call plan. See lib/call-prep.ts. */
  call_prep: CallPrep | null;
  /** The wide interview-question bank. Regenerated and re-picked independently of the plan. */
  interview_catalog: InterviewCatalog | null;
  /** Where the concept build got to. See lib/concept.ts. */
  concept: ConceptState | null;
  /**
   * Extra research links with their fetched text (migration 0022). Anything about them that isn't
   * their LinkedIn or `website` — a second site, a podcast episode, a press piece. Read into the
   * call-prep brief. Detail-page only: deliberately not in ACCOUNT_LIST_COLUMNS.
   */
  research_links?: ResearchLinkRow[] | null;
  /**
   * Live notes from each call, newest last (migration 0023). Written next to the plan in call mode
   * rather than into a notebook. Detail-page only, like the other bundles.
   */
  call_notes?: CallNoteSession[] | null;
  created_at: string;
  updated_at: string;
}

/** One question on the call, adapted to this prospect. */
export interface PrepQuestion {
  question: string;
  /** One short follow-up if they answer shallow. */
  follow_up?: string;
  /** What this question is FOR — or what to do after they answer. */
  note?: string;
  /** For story questions: what the answer becomes as content. */
  clip_angle?: string;
}

/**
 * One phase of the call. Deliberately generic: the phases, their order and their names come from
 * Adam's own framework in the vault (lib/sales-book.ts:loadSalesFramework), NOT from this file.
 * If he adds a phase or renames one, the next plan has it — no code change.
 */
export interface PrepPhase {
  /** The phase's own label in the framework: "1", "1.5", "2"… */
  key: string;
  title: string;
  /** What this phase is for, in one line. */
  purpose: string;
  /** Lines Adam actually says out loud, in order. */
  spoken: string[];
  questions: PrepQuestion[];
  /** Likely replies and the move that holds the frame. */
  branches: { answer: string; response: string }[];
  /** The line into the next phase — what stops it feeling like a form. */
  bridge?: string;
  /** Standing rules from the framework that apply here, restated for this prospect. */
  notes: string[];
}

/**
 * Discovery-call prep — the whole Call-1 plan, adapted to one prospect.
 *
 * The STRUCTURE is Adam's, read live from the vault. This type is only a container for it. What's
 * generated is the prospect-specific layer: his questions rewritten in their numbers, the lines he
 * says written with their specifics in them — because a generic "what's stopping you?" gets a
 * generic answer.
 *
 * Rendered in the Prep tab and written to the vault as a phone-readable markdown plan.
 */
export interface CallPrep {
  /** 'sv' or 'en' — located in Sweden → Swedish, anywhere else → English. */
  language: string;
  /** Which vault docs the structure came from, and when they were last edited. */
  framework: { source: string; updated_at: string }[];

  /** Before the call. */
  frame: {
    impressive: string;      // one genuinely impressive thing about them
    competitor: string;      // one competitor worth naming
    cant_buy: string;        // what they can't buy — this sets the price
    /** Facts already known. The note in front of you that stops you asking what you can look up. */
    known_facts: string[];
  };
  research_notes: string;

  /** The call itself, one entry per phase in the framework. */
  phases: PrepPhase[];

  objections: { objection: string; response: string }[];

  /** Vault-relative path of the markdown plan. */
  vault_path?: string | null;
  generated_at?: string;

  /**
   * The discovery SHEET — Adam's own one-page template with this prospect's slots filled in.
   *
   * The plan above is the preparation; this is what he reads on the call. Stored alongside rather
   * than instead, because the plan still feeds call mode and the concept. See lib/discovery-doc.ts.
   */
  discovery_doc?: string | null;
  discovery_doc_path?: string | null;
}

/**
 * The wide interview catalog — many more questions than one call can hold, grouped by topic, each
 * with the clip it's meant to produce. Adam picks two or three for the discovery call; the rest is
 * the bank for the client interview later.
 *
 * Separate from CallPrep because it's regenerated and re-picked independently, and because the
 * catalog outlives the call it was written for.
 */
export interface InterviewCatalog {
  language: string;
  /** Things they've already said publicly. Quote these back — never ask them to repeat a claim. */
  known_quotes: string[];
  /** Topics an interviewer would ask that get rehearsed, unusable answers. */
  avoid: string[];
  categories: {
    key: string;             // "the moment", "the bullshit", …
    title: string;
    purpose: string;         // what this category is for
    questions: { question: string; why: string; clip_angle: string; follow_up?: string }[];
  }[];
  /** The two or three to actually use, and why these. */
  picks: { question: string; category: string; reason: string }[];
  vault_path?: string | null;
  generated_at?: string;
}

/** The brand documents generated for a prospect, in dependency order. See lib/prospect-assets.ts. */
export type ProspectAssetKey =
  | "Research" | "Brand Map" | "ICP" | "Communication Guidelines" | "Offer" | "Brand Blueprint";

export interface ConceptState {
  /** Absolute path of the scaffolded Next project. */
  dir: string | null;
  /** Live URL once deployed (deploy stays manual). */
  url: string | null;
  status: "none" | "assets" | "built" | "deployed";
  /** Which `_context/` docs have been generated, newest run wins. */
  assets: string[];
  generated_at: string | null;
}

export interface Deal {
  id: string;
  account_id: string;
  title: string;
  amount: number;
  currency: string;
  interval: "one_off" | "monthly";
  status: "proposed" | "active" | "ended";
  started_at: string | null;
  ended_at: string | null;
  notes: string | null;
  created_at: string;
}

export interface RevenueEntry {
  id: string;
  account_id: string;
  deal_id: string | null;
  amount: number;
  received_on: string;
  note: string | null;
  created_at: string;
}

// ── Data sources & metrics ──────────────────────────────────────────────────

export interface DataSource {
  id: string;
  account_id: string;
  type: string; // connector registry key: instagram | telegram | revenue_manual | ...
  config: Record<string, string>;
  enabled: boolean;
  sync_interval_hours: number;
  last_synced_at: string | null;
  last_error: string | null;
  created_at: string;
}

export interface MetricRow {
  id: string;
  source_id: string;
  account_id: string;
  metric: string;
  value: number;
  captured_on: string; // date
  meta: Record<string, unknown> | null;
}

// ── Meetings & extraction ───────────────────────────────────────────────────

export type MeetingStatus = "unmatched" | "matched" | "processed" | "ignored";

export interface Meeting {
  id: string;
  account_id: string | null;
  vault_path: string;
  title: string | null;
  meeting_date: string | null;
  fathom_url: string | null;
  participants: string[] | null;
  status: MeetingStatus;
  summary: string | null;
  happiness: number | null; // 1..10 client-satisfaction
  processed_at: string | null;
  created_at: string;
}

/**
 * Alessandro's calls are identified by where their transcript lives, not by a column — the
 * vault folder is what the /alessandro-kb skill and the Fathom sync both key off, so the file's
 * location stays the single source of truth. Lives here (a types-only, server-free module) so
 * both the client pages and lib/meetings/alessandro.ts can share one definition.
 */
export const ALESSANDRO_TRANSCRIPTS = "Alessandro/Transcripts";

export function isAlessandroPath(vaultPath: string | null | undefined): boolean {
  return !!vaultPath && vaultPath.startsWith(ALESSANDRO_TRANSCRIPTS + "/");
}

/**
 * Render a stored UTC instant as the calendar day it happened on *here*.
 * `iso.slice(0, 10)` would print the UTC day, which is a day behind for evening calls in
 * eastern timezones — the whole point of this helper is that "today's call" reads as today.
 */
export function fmtMeetingDate(iso: string | null | undefined): string {
  if (!iso) return "no date";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "no date";
  // sv-SE formats as YYYY-MM-DD, matching the existing look, but in local time.
  return d.toLocaleDateString("sv-SE");
}

/** Who has the ball. 'client' is what makes "5 at client" countable on the Today cards. */
export type TodoOwner = "me" | "client" | "team";
/** 'waiting' = handed off. 'blocked' = needs a named thing first. Neither belongs in "you today". */
export type TodoState = "open" | "waiting" | "blocked" | "done";
export type TodoPriority = "urgent" | "normal" | "later";

export interface Todo {
  id: string;
  account_id: string | null; // null since 0004 — "general" to-dos have no client
  meeting_id: string | null;
  text: string;
  due_on: string | null;
  /** Mirror of state === 'done', kept in sync by a DB trigger (migration 0027). */
  done: boolean;
  source: "meeting" | "manual";
  created_at: string;
  owner: TodoOwner;
  state: TodoState;
  priority: TodoPriority;
  /** An open question addressed to someone — counted separately from plain work. */
  question: string | null;
  blocked_reason: string | null;
  /** Fathom deep link with ?timestamp= so one click lands on the sentence that produced this. */
  source_url: string | null;
  source_quote: string | null;
  completed_at: string | null;
  /**
   * Parked until this date — out of every count, list and /execute run until then, at which point
   * lib/todo-wake.ts turns it back into open work due that day. Distinct from `due_on`: due_on is
   * when a thing should be FINISHED, snoozed_until is when it should be THOUGHT ABOUT again. See
   * migration 0044 for the Cole case that forced it.
   */
  snoozed_until: string | null;
  /** Why it was parked, so a row that comes back in three weeks still carries its conversation. */
  snooze_reason: string | null;
}

/**
 * 'dismissed' (0044) is the exit a failed order never had. Not 'done' — nothing was achieved — and
 * not a delete: the steps and the failure reason stay readable. It just stops being today.
 */
export type WorkOrderStatus = "running" | "blocked" | "done" | "failed" | "dismissed";

export interface WorkOrderStep {
  label: string;
  done: boolean;
}

/** Multi-step work in flight. A stalled one with no blocked_reason reads as crashed. */
export interface WorkOrder {
  id: string;
  account_id: string | null;
  title: string;
  steps: WorkOrderStep[];
  step_done: number;
  status: WorkOrderStatus;
  blocked_reason: string | null;
  needs: string | null;
  agent_run_id: string | null;
  dismissed_reason: string | null;
  created_at: string;
  updated_at: string;
}

export type KbCategory =
  | "fact" | "goal" | "offer" | "audience" | "pain_point" | "testimonial" | "decision";

export interface KbEntry {
  id: string;
  account_id: string;
  category: KbCategory;
  content: string;
  source_meeting_id: string | null;
  created_at: string;
}

// ── Generated assets ────────────────────────────────────────────────────────

export type AssetType = "landing_page" | "script" | "offer_doc" | "analysis" | "other";

export interface Asset {
  id: string;
  account_id: string;
  type: AssetType;
  title: string;
  content: string;
  format: "html" | "markdown" | "text";
  status: "draft" | "sent";
  created_at: string;
}

// ── Durable jobs ────────────────────────────────────────────────────────────

/**
 * One named step of a multi-step job.
 *
 * A long run that only reports a percentage is indistinguishable from a hung one: the prep
 * generation is three separate model runs back to back and takes minutes, so the UI has to be able
 * to say WHICH of the three is running rather than spinning a single anonymous bar.
 */
export interface RunStep {
  key: string;
  label: string;
  state: "pending" | "running" | "done" | "error";
}

export interface RunProgress {
  phase?: string;
  pct?: number;
  label?: string;
  partialOutput?: string;
  /** Persisted so a reload mid-run rehydrates the checklist, not just the bar. */
  steps?: RunStep[];
}

export interface AgentRun {
  id: string;
  account_id: string | null;
  skill: string;
  args: Record<string, unknown>;
  status: "running" | "done" | "error";
  output: string | null;
  error: string | null;
  progress: RunProgress | null;
  started_at: string;
  completed_at: string | null;
}
