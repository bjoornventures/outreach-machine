// People: the CRM spine.
//
// A person is a `contacts` row. Clients, prospects, Dream 100 names and the people Adam meets in
// Bali all live here; an `accounts` row (the engagement) hangs off a person once a call is booked
// (lib/contact-accounts.ts) and stays 1:1 via accounts.contact_id. Everything here is a database
// query, so it runs on the hosted hub as well as on the Mac.

import { supabaseAdmin as db } from "@/lib/supabase";
import { scoreQualification, sanitizeQualification, type Qualification, type QualificationResult } from "@/lib/qualification";
import { parseThread, type PasteChannel } from "@/lib/paste-parse";
import { sanitizePointers, sanitizePlan, type Pointers, type ValuePlan } from "@/lib/value-plan";
import { cleanEmails, cleanLinks, normalizeFacebook, normalizeWhatsApp, type OtherLink } from "@/lib/contact-fields";
import { dayOf } from "@/lib/cadence";
import { VIDEOS_A_DAY } from "@/lib/send-flow";

export interface VideoSource { url: string; title?: string; kind?: "talk" | "podcast" | "interview" | "video"; added_by?: "sourcer" | "mac" | "adam" }
/** Only YouTube videos (a watch link): that is what the clip engine can cut. Deduped, at most 20. */
export function cleanSources(v: unknown): VideoSource[] {
  if (!Array.isArray(v)) return [];
  const out: VideoSource[] = [];
  for (const x of v) {
    const o = (x && typeof x === "object" ? x : { url: x }) as Record<string, unknown>;
    const url = typeof o.url === "string" ? o.url.trim() : "";
    if (!/youtube\.com\/watch\?v=[\w-]{11}|youtu\.be\/[\w-]{11}/i.test(url) || out.some((s) => s.url === url)) continue;
    out.push({ url, title: typeof o.title === "string" ? o.title.slice(0, 200) : "", kind: ["talk", "podcast", "interview", "video"].includes(String(o.kind)) ? (o.kind as VideoSource["kind"]) : "video",
      added_by: ["sourcer", "mac", "adam"].includes(String(o.added_by)) ? (o.added_by as VideoSource["added_by"]) : "adam" });
  }
  return out.slice(0, 20);
}

export const RELATIONSHIPS = ["lead", "prospect", "client", "network", "partner", "past"] as const;
export type Relationship = (typeof RELATIONSHIPS)[number];
export const RELATIONSHIP_LABEL: Record<Relationship, string> = {
  lead: "Lead", prospect: "Prospect", client: "Client", network: "Network", partner: "Partner", past: "Past",
};
/** The relationships a person has with Adam himself; machine-sourced leads are a separate pile. */
export const PEOPLE_DEFAULT: Relationship[] = ["client", "prospect", "network", "partner"];

export interface LinkedAccount { id: string; kind: "prospect" | "client"; status: string; name: string; slug?: string; portal_token?: string | null; company?: string | null; source?: string | null }

export interface PersonRow {
  id: string;
  full_name: string | null;
  first_name: string | null;
  last_name: string | null;
  title: string | null;
  headline: string | null;
  company: string | null;
  relationship: Relationship;
  tags: string[];
  dream100: boolean;
  qualification_score: number | null;
  /** The three-pointer scan and the value plan (0052). Always present, sanitized. */
  pointers: Pointers;
  value_plan: ValuePlan;
  email: string | null;
  linkedin_url: string | null;
  instagram_handle: string | null;
  whatsapp: string | null;
  phone: string | null;
  youtube_url: string | null;
  tiktok_handle: string | null;
  /** X (Twitter) handle, 0059 */
  x_handle: string | null;
  website: string | null;
  /** The CRM section, set by hand (0055); null = derived by lib/crm.ts. */
  crm_group: string | null;
  facebook_url: string | null;
  /** Addresses beyond `email` (support@, the assistant), 0054. */
  emails: string[];
  /** Skool, a community, a booking link: anything with no field of its own, 0054. */
  links: OtherLink[];
  /** talks, podcast episodes, interviews: where their clip can come from (0062); youtube_url stays their own channel */
  video_sources: VideoSource[];
  tier: "standard" | "high_value";
  status: string;
  /** 'sv' | 'en' from the pipeline; null when nothing ever set it. */
  language: string | null;
  /** 'sv' | 'en': which market's Dream 100 they are on (0063). Not their language: Brandco speaks English on the Swedish list. */
  market: string;
  location: string | null;
  country: string | null;
  met_where: string | null;
  met_at: string | null;
  last_outbound_at: string | null;
  last_inbound_at: string | null;
  created_at: string;
  updated_at?: string;
  /** derived */
  last_contact_at: string | null;
  next_touch_at: string | null;
  next_touch_label: string | null;
  /** the next touch is an old outreach-machine sequence step, not a reminder Adam set (31 Oct 2026) */
  next_touch_auto?: boolean;
  account: LinkedAccount | null;
  /** Dream 100 board only */
  stage?: Stage;
}

export type Stage = "not_contacted" | "opened" | "replied" | "booked" | "client";
export const STAGE_LABEL: Record<Stage, string> = {
  not_contacted: "Not contacted", opened: "Opened", replied: "Replied", booked: "Booked", client: "Client",
};

const LIST_COLS =
  "id,full_name,first_name,last_name,title,headline,company,relationship,tags,dream100,qualification_score,pointers,value_plan," +
  "email,linkedin_url,instagram_handle,whatsapp,phone,youtube_url,tiktok_handle,x_handle,website,facebook_url,emails,links,video_sources,crm_group,tier,status,language,market,location,country," +
  "met_where,met_at,last_outbound_at,last_inbound_at,created_at,updated_at,accounts(id,kind,status,name,slug,portal_token,company,source)";

/** ⌘K and other quick lookups: the row without the heavy JSON (the value plan is read for its status only). */
const LITE_COLS =
  "id,full_name,first_name,last_name,title,headline,company,relationship,tags,dream100,qualification_score," +
  "email,linkedin_url,instagram_handle,whatsapp,phone,youtube_url,tiktok_handle,x_handle,website,facebook_url,emails,links,crm_group,tier,status,language,market,location,country," +
  "met_where,met_at,last_outbound_at,last_inbound_at,created_at,updated_at,vp_status:value_plan->>status,accounts(id,kind,status,name,slug,portal_token,company,source)";

type Raw = Omit<PersonRow, "last_contact_at" | "next_touch_at" | "next_touch_label" | "account"> & { accounts?: LinkedAccount | LinkedAccount[] | null };

function shape(r: Raw): PersonRow {
  const acc = Array.isArray(r.accounts) ? r.accounts[0] ?? null : r.accounts ?? null;
  const { accounts: _drop, ...rest } = r;
  void _drop;
  const last = [r.last_outbound_at, r.last_inbound_at].filter(Boolean).sort().pop() ?? null;
  return {
    ...rest, tags: rest.tags ?? [], emails: rest.emails ?? [], links: cleanLinks(rest.links), video_sources: cleanSources(rest.video_sources),
    pointers: sanitizePointers((rest as { pointers?: unknown }).pointers),
    value_plan: sanitizePlan((rest as { value_plan?: unknown }).value_plan),
    last_contact_at: last, next_touch_at: null, next_touch_label: null, account: acc,
  };
}

export interface PeopleFilters {
  q?: string;
  relationship?: Relationship | "all" | "default";
  dream100?: boolean;
  market?: "sv" | "en";
  tag?: string;
  channel?: "email" | "linkedin" | "instagram" | "whatsapp" | "phone" | "youtube";
  minFit?: number;
  limit?: number;
  offset?: number;
  withStage?: boolean;
  /** CRM rows only (31 Oct 2026): the CRM loaded the 500 newest contacts with their whole value plan (1.5 MB, ~10 s)
   *  to keep about twenty, and anyone older than those 500 fell off it. */
  crm?: boolean;
  /** A quick lookup (⌘K): no exact count, no next touch, no heavy JSON, and only people he deals with (the Dream 100, or anyone who isn't a raw lead). */
  lite?: boolean;
}

export async function listPeople(f: PeopleFilters = {}): Promise<{ rows: PersonRow[]; total: number }> {
  const term = (f.q ?? "").trim().replace(/^@+/, "").replace(/[%,()"{}\\]/g, " ").trim();
  // a search runs on every keystroke: no exact count for it (that is a second scan of the whole table)
  const counted = !term && !f.lite;
  let q = db.from("contacts").select(f.lite ? LITE_COLS : LIST_COLS, counted ? { count: "exact" } : undefined);
  const rel = f.relationship ?? "default";
  if (rel === "default") q = q.in("relationship", PEOPLE_DEFAULT);
  else if (rel !== "all") q = q.eq("relationship", rel);
  if (f.lite) q = q.or("dream100.eq.true,relationship.neq.lead");
  if (f.dream100) q = q.eq("dream100", true);
  if (f.market) q = q.eq("market", f.market);
  if (f.crm) q = q.or("relationship.in.(prospect,network,partner),value_plan->>status.in.(yes,loom_owed,page_live,booked),value_plan->>later.not.is.null");
  if (f.tag) q = q.contains("tags", [f.tag]);
  if (f.minFit != null) q = q.gte("qualification_score", f.minFit);
  if (f.channel) {
    const col = { email: "email", linkedin: "linkedin_url", instagram: "instagram_handle", whatsapp: "whatsapp", phone: "phone", youtube: "youtube_url" }[f.channel];
    q = q.not(col, "is", null);
  }
  if (term) {
    // a name, a company, an @handle, a link or an address: any field it could be in
    const like = (c: string) => `${c}.ilike.%${term}%`;
    const parts = ["full_name", "first_name", "company", "email", "headline", "instagram_handle", "linkedin_url", "website"].map(like);
    if (term.includes("@") && term.includes(".") && !/\s/.test(term)) parts.push(`emails.cs.{${term.toLowerCase()}}`);
    q = q.or(parts.join(","));
  }
  const limit = Math.min(Math.max(f.limit ?? 200, 1), 500);
  const offset = Math.max(f.offset ?? 0, 0);
  q = q.order("updated_at", { ascending: false, nullsFirst: false }).range(offset, offset + limit - 1);
  const { data, error, count } = await q;
  if (error) throw new Error(error.message);
  const raws = (data ?? []) as unknown as (Raw & { vp_status?: string | null })[];
  const rows = raws.map((r) => shape(f.lite ? ({ ...r, value_plan: { status: r.vp_status ?? undefined } } as unknown as Raw) : r));
  if (!f.lite) await attachNextTouch(rows);
  if (f.withStage) await attachStage(rows);
  rows.sort((a, b) => (b.last_contact_at ?? b.created_at).localeCompare(a.last_contact_at ?? a.created_at));
  return { rows, total: count ?? rows.length };
}

async function attachNextTouch(rows: PersonRow[]): Promise<void> {
  const ids = rows.map((r) => r.id);
  if (!ids.length) return;
  const { data } = await db
    .from("touches").select("contact_id,due_at,label,channel,auto")
    .in("contact_id", ids).in("status", ["pending", "claimed"]).not("due_at", "is", null)
    .order("due_at", { ascending: true });
  // a reminder Adam set wins over an older automatic sequence step (31 Oct 2026: an August outreach step hid it)
  const first = new Map<string, { due_at: string; label: string; auto: boolean }>();
  for (const t of (data ?? []) as { contact_id: string; due_at: string; label: string; auto: boolean }[]) {
    const cur = first.get(t.contact_id);
    if (!cur || (cur.auto && !t.auto)) first.set(t.contact_id, t);
  }
  for (const r of rows) {
    const t = first.get(r.id);
    if (t) { r.next_touch_at = t.due_at; r.next_touch_label = t.label; r.next_touch_auto = !!t.auto; }
  }
}

/** Where each person is, read off the data rather than a hand-set field. */
async function attachStage(rows: PersonRow[]): Promise<void> {
  const ids = rows.map((r) => r.id);
  if (!ids.length) return;
  // Drafts are not contact: the worker's prepared first message sat here as "opened" before anyone
  // had sent anything (27 Oct 2026).
  const { data } = await db.from("messages").select("contact_id,direction").in("contact_id", ids).neq("direction", "note").neq("status", "draft");
  const out = new Set<string>(), inn = new Set<string>();
  for (const m of (data ?? []) as { contact_id: string; direction: string }[]) {
    (m.direction === "inbound" ? inn : out).add(m.contact_id);
  }
  for (const r of rows) {
    r.stage = r.account?.kind === "client" || r.relationship === "client" ? "client"
      : r.account ? "booked"
      : inn.has(r.id) || r.last_inbound_at ? "replied"
      : out.has(r.id) || r.last_outbound_at ? "opened"
      : "not_contacted";
  }
}

export interface PersonDetail extends PersonRow {
  notes: string | null;
  signals: Record<string, unknown> | null;
  registry: Record<string, unknown> | null;
  profile_snapshot: Record<string, unknown> | null;
  qualification: Qualification;
  fit: QualificationResult;
  score: number | null;
  score_tier: string | null;
  score_reason: string | null;
  loom_url: string | null;
  pending_touches: { id: string; due_at: string | null; label: string; channel: string; status: string }[];
  value_pages: { slug: string; headline: string; loom_id: string; created_at: string; for_name: string }[];
  /** Their own Drive folder (0078; an account's folder when they have one) and the Stories folder in it, 25 Nov 2026. */
  drive_folder_url: string | null;
  stories_folder_url: string | null;
}

export async function getPerson(id: string): Promise<PersonDetail | null> {
  const { data, error } = await db.from("contacts").select(`*,accounts(id,kind,status,name,slug,portal_token,company,source,drive_folder_url)`).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const accRaw = (data as { accounts?: unknown }).accounts;
  const accDrive = ((Array.isArray(accRaw) ? accRaw[0] : accRaw) as { drive_folder_url?: string | null } | null)?.drive_folder_url ?? null;
  const base = shape(data as unknown as Raw);
  const raw = data as Record<string, unknown>;
  const [touches, pages] = await Promise.all([
    db.from("touches").select("id,due_at,label,channel,status").eq("contact_id", id).in("status", ["pending", "claimed"]).order("due_at", { ascending: true, nullsFirst: false }),
    db.from("value_pages").select("slug,headline,loom_id,created_at,for_name").eq("contact_id", id).order("created_at", { ascending: false }),
  ]);
  const qualification = sanitizeQualification(raw.qualification);
  return {
    ...base,
    notes: (raw.notes as string | null) ?? null,
    signals: (raw.signals as Record<string, unknown> | null) ?? null,
    registry: (raw.registry as Record<string, unknown> | null) ?? null,
    profile_snapshot: (raw.profile_snapshot as Record<string, unknown> | null) ?? null,
    qualification,
    fit: scoreQualification(qualification),
    score: (raw.score as number | null) ?? null,
    score_tier: (raw.score_tier as string | null) ?? null,
    score_reason: (raw.score_reason as string | null) ?? null,
    loom_url: (raw.loom_url as string | null) ?? null,
    pending_touches: (touches.data ?? []) as PersonDetail["pending_touches"],
    value_pages: (pages.data ?? []) as PersonDetail["value_pages"],
    drive_folder_url: (raw.drive_folder_url as string | null) ?? accDrive,
    stories_folder_url: (raw.stories_folder_url as string | null) ?? null,
  };
}

/** The fields a form may write. Anything else on the row belongs to the machine. */
const EDITABLE = [
  "full_name", "first_name", "last_name", "title", "company", "relationship", "tags", "dream100",
  "email", "linkedin_url", "instagram_handle", "whatsapp", "phone", "youtube_url", "tiktok_handle", "x_handle", "website",
  "facebook_url", "emails", "links", "video_sources", "crm_group", "notes", "met_where", "met_at", "location", "country", "market", "language",
] as const;
export type PersonPatch = Partial<Record<(typeof EDITABLE)[number], unknown>>;

function cleanPatch(input: PersonPatch): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of EDITABLE) {
    if (!(k in input)) continue;
    let v = input[k];
    if (typeof v === "string") v = v.trim() || null;
    if (k === "relationship" && !RELATIONSHIPS.includes(v as Relationship)) continue;
    if (k === "tags") v = Array.isArray(v) ? [...new Set((v as unknown[]).map((t) => String(t).trim().toLowerCase()).filter(Boolean))] : [];
    if (k === "dream100") v = Boolean(v);
    if (k === "market") v = v === "en" ? "en" : "sv";
    if (k === "language" && v !== "en" && v !== "sv") v = null;
    if (k === "instagram_handle" || k === "tiktok_handle" || k === "x_handle") v = typeof v === "string" ? v.replace(/^@/, "").replace(/^https?:\/\/(www\.)?(instagram|tiktok|x|twitter)\.com\//, "").replace(/[/?].*$/, "") : v;
    if (k === "whatsapp" || k === "phone") v = typeof v === "string" ? normalizeWhatsApp(v).replace(/[^\d+]/g, "") || null : v;
    if (k === "facebook_url") v = typeof v === "string" ? normalizeFacebook(v) || null : v;
    if (k === "email") v = typeof v === "string" ? v.toLowerCase() : v;
    if (k === "emails") v = cleanEmails(v, typeof input.email === "string" ? input.email : null);
    if (k === "links") v = cleanLinks(v);
    if (k === "video_sources") v = cleanSources(v);
    if (k === "crm_group" && !["looms", "in_person", "warm", "outreach"].includes(String(v))) v = null;
    out[k] = v;
  }
  return out;
}

function splitName(full: string): { first_name: string | null; last_name: string | null } {
  const parts = full.trim().split(/\s+/);
  if (parts.length < 2) return { first_name: parts[0] ?? null, last_name: null };
  return { first_name: parts[0], last_name: parts.slice(1).join(" ") };
}

export async function createPerson(input: PersonPatch & { note?: string }): Promise<PersonRow> {
  const patch = cleanPatch(input);
  if (!patch.full_name) throw new Error("A name is required");
  if (!patch.first_name && !patch.last_name) Object.assign(patch, splitName(String(patch.full_name)));
  // On the Dream 100 = a lead, not someone Adam knows (4 Nov 2026: "a lot of people that I haven't even met, who say they're in the network")
  patch.relationship ??= patch.dream100 ? "lead" : "network";
  patch.source = "manual";
  const { data, error } = await db.from("contacts").insert(patch).select(LIST_COLS).single();
  if (error) throw new Error(error.message);
  const row = shape(data as unknown as Raw);
  if (typeof input.note === "string" && input.note.trim()) await addNote(row.id, input.note);
  return row;
}

export async function updatePerson(id: string, input: PersonPatch): Promise<PersonRow> {
  const patch = cleanPatch(input);
  if (!Object.keys(patch).length) throw new Error("Nothing to update");
  // a new name with no first or last name given: split it the way createPerson does, so "Hi {first name}" follows the new name
  if (typeof patch.full_name === "string" && !("first_name" in input) && !("last_name" in input)) {
    const cur = await db.from("contacts").select("full_name").eq("id", id).maybeSingle();
    if (cur.error) throw new Error(cur.error.message);
    const was = (cur.data as { full_name: string | null } | null)?.full_name ?? null;
    if ((was ?? "").trim() !== patch.full_name) Object.assign(patch, splitName(patch.full_name));
  }
  patch.updated_at = new Date().toISOString();
  const { data, error } = await db.from("contacts").update(patch).eq("id", id).select(LIST_COLS).single();
  if (error) throw new Error(error.message);
  return shape(data as unknown as Raw);
}

export async function saveQualification(id: string, answers: unknown): Promise<QualificationResult> {
  const qualification = sanitizeQualification(answers);
  const fit = scoreQualification(qualification);
  const { error } = await db.from("contacts")
    .update({ qualification, qualification_score: fit.answered ? fit.score : null, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
  return fit;
}

/** A dated note on the person. Lives in `messages` so the timeline is one query. */
/** The three-pointer scan, saved as answered. A "no" anywhere sinks the person in the morning order. */
export async function savePointers(id: string, input: unknown): Promise<Pointers> {
  const cur = await db.from("contacts").select("pointers").eq("id", id).maybeSingle();
  const prev = sanitizePointers((cur.data as { pointers?: unknown } | null)?.pointers);
  const next = sanitizePointers({ ...prev, ...(input && typeof input === "object" ? input : {}), scanned_by: "adam", scanned_at: new Date().toISOString() });
  const { error } = await db.from("contacts").update({ pointers: next, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(error.message);
  return next;
}

/** Merge a patch into the value plan. The caller decides the status; this only keeps the shape honest. */
export async function updateValuePlan(id: string, patch: Partial<ValuePlan>): Promise<ValuePlan> {
  const cur = await db.from("contacts").select("value_plan").eq("id", id).maybeSingle();
  if (cur.error) throw new Error(cur.error.message);
  const prev = sanitizePlan((cur.data as { value_plan?: unknown } | null)?.value_plan);
  // booked after the page: how many follow-ups it took, whichever way the booking came in (Cal.com sync, the Booked button). The Looms tab's split test reads it (9 Nov 2026).
  const fuAtBooking = patch.status === "booked" && prev.status !== "booked" && prev.page_sent_at && patch.booked_fu_n === undefined ? { booked_fu_n: prev.page_fu_n ?? 0 } : {};
  const next = sanitizePlan({ ...prev, ...patch, ...fuAtBooking });
  const { error } = await db.from("contacts").update({ value_plan: next, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(error.message);
  return next;
}

export async function addNote(id: string, body: string, at?: string): Promise<{ id: string }> {
  const { data, error } = await db.from("messages")
    .insert({ contact_id: id, channel: "note", direction: "note", body: body.trim(), status: "sent", source: "manual", occurred_at: at ?? new Date().toISOString() })
    .select("id").single();
  if (error) throw new Error(error.message);
  await db.from("contacts").update({ updated_at: new Date().toISOString() }).eq("id", id);
  return { id: data.id as string };
}

export interface PasteOutcome { inserted: number; skipped: number; unparsed: number; total: number; workOrderId: string | null }

/** Paste a WhatsApp export or a LinkedIn/Instagram thread; each message becomes a row, once. */
export async function pasteThread(id: string, channel: PasteChannel, text: string, owner: string): Promise<PasteOutcome> {
  const person = await getPerson(id);
  if (!person) throw new Error("Unknown person");
  const parsed = parseThread(text, { owner, contact: person.full_name ?? person.first_name ?? "", channel });
  let inserted = 0, skipped = 0;
  let lastIn: string | null = null, lastOut: string | null = null;
  for (const m of parsed.messages) {
    const { error } = await db.from("messages").insert({
      contact_id: id, channel, direction: m.direction, body: m.body, status: m.direction === "inbound" ? "received" : "sent",
      source: "paste", occurred_at: m.at,
    });
    if (error) {
      if (error.code === "23505") { skipped++; continue; }
      throw new Error(error.message);
    }
    inserted++;
    if (m.at) {
      if (m.direction === "inbound" && (!lastIn || m.at > lastIn)) lastIn = m.at;
      if (m.direction === "outbound" && (!lastOut || m.at > lastOut)) lastOut = m.at;
    }
  }
  const touch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (lastIn && (!person.last_inbound_at || lastIn > person.last_inbound_at)) touch.last_inbound_at = lastIn;
  if (lastOut && (!person.last_outbound_at || lastOut > person.last_outbound_at)) touch.last_outbound_at = lastOut;
  await db.from("contacts").update(touch).eq("id", id);

  // Mostly unreadable → ask the Mac worker to do it properly with Claude.
  let workOrderId: string | null = null;
  if (parsed.total > 3 && parsed.unparsed / parsed.total > 0.2) {
    const { data } = await db.from("work_orders").insert({
      contact_id: id, account_id: person.account?.id ?? null,
      title: `Clean the pasted ${channel.replace("_dm", "")} thread for ${person.full_name ?? "this person"}`,
      steps: [{ label: "Parse the thread with Claude", done: false }, { label: "Insert the messages", done: false }],
      status: "running", needs: "worker",
    }).select("id").single();
    workOrderId = (data?.id as string | undefined) ?? null;
    // Keep the raw text so the worker has something to work from.
    if (workOrderId) await addNote(id, `Pasted ${channel} thread (needs the worker's clean-up, work order ${workOrderId}):\n\n${text.slice(0, 20_000)}`);
  }
  return { inserted, skipped, unparsed: parsed.unparsed, total: parsed.total, workOrderId };
}

/** A manual follow-up on the person: a `touches` task so it shows up as "Next" and in the queues. */
export async function addReminder(id: string, input: { due_at: string; label: string; channel?: string }): Promise<{ id: string }> {
  const { data: last } = await db.from("touches").select("seq").eq("contact_id", id).eq("sequence_key", "manual").order("seq", { ascending: false }).limit(1);
  const seq = ((last?.[0] as { seq: number } | undefined)?.seq ?? 0) + 1;
  const { data, error } = await db.from("touches").insert({
    contact_id: id, sequence_key: "manual", seq, channel: input.channel ?? "task", day_offset: 0,
    label: input.label.trim() || "Follow up", auto: false, status: "pending", due_at: input.due_at,
  }).select("id").single();
  if (error) throw new Error(error.message);
  return { id: data.id as string };
}

export async function completeTouch(touchId: string, outcome?: string): Promise<void> {
  const { error } = await db.from("touches").update({ status: "done", outcome: outcome ?? null, completed_at: new Date().toISOString() }).eq("id", touchId);
  if (error) throw new Error(error.message);
}

/** Dominik's loop: ask the worker to draft the next message from the whole record. */
export async function requestNextMove(id: string, hint?: string): Promise<{ id: string }> {
  const person = await getPerson(id);
  if (!person) throw new Error("Unknown person");
  const { data, error } = await db.from("work_orders").insert({
    contact_id: id, account_id: person.account?.id ?? null,
    title: `Next move for ${person.full_name ?? "this person"}`,
    steps: [
      { label: "Read the record and the timeline", done: false },
      { label: "Draft the next message for the stage", done: false },
      { label: "Save it as a draft on the timeline", done: false },
    ],
    status: "running", needs: "worker", blocked_reason: hint?.trim() || null,
  }).select("id").single();
  if (error) throw new Error(error.message);
  return { id: data.id as string };
}

/** Bulk paste for the Dream 100: one person per line — "Name | Company | url", or just a name or a URL. */
export async function bulkCreate(text: string, opts: { relationship?: Relationship; dream100?: boolean; tags?: string[]; market?: "sv" | "en" }): Promise<{ created: PersonRow[]; skipped: string[] }> {
  const created: PersonRow[] = [];
  const skipped: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const urls = line.match(/https?:\/\/\S+/g) ?? [];
    const rest = line.replace(/https?:\/\/\S+/g, "").split(/\s*[|,—–]\s*|\s+-\s+/).map((s) => s.trim()).filter(Boolean);
    const patch: PersonPatch = { relationship: opts.relationship ?? (opts.dream100 ? "lead" : "prospect"), dream100: opts.dream100 ?? false, tags: opts.tags ?? [], ...(opts.market === "en" ? { market: "en", language: "en" } : {}) };
    for (const u of urls) {
      if (/linkedin\.com\/in\//i.test(u)) patch.linkedin_url = u;
      else if (/instagram\.com\//i.test(u)) patch.instagram_handle = u;
      else if (/youtube\.com|youtu\.be/i.test(u)) patch.youtube_url = u;
      else if (/tiktok\.com\/@/i.test(u)) patch.tiktok_handle = u.replace(/.*tiktok\.com\/@/, "");
      else if (/\/\/(www\.)?(x|twitter)\.com\/\w/i.test(u)) patch.x_handle = u;
      else patch.website = u;
    }
    let name = rest[0] ?? null;
    if (!name && patch.linkedin_url) name = String(patch.linkedin_url).replace(/.*\/in\//, "").replace(/[\/?#].*$/, "").replace(/-\w*\d+\w*$/, "").split("-").map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" ");
    if (!name && patch.instagram_handle) name = `@${String(patch.instagram_handle).replace(/^https?:\/\/(www\.)?instagram\.com\//, "").replace(/\/.*$/, "")}`;
    if (!name) { skipped.push(line); continue; }
    patch.full_name = name;
    if (rest[1]) patch.company = rest[1];
    // the same person twice is the same person
    const handle = patch.instagram_handle ? String(patch.instagram_handle).replace(/^@/, "").replace(/^https?:\/\/(www\.)?instagram\.com\//, "").replace(/\/.*$/, "") : null;
    let hit: { id: string }[] | null = null;
    if (patch.linkedin_url) hit = (await db.from("contacts").select("id").eq("linkedin_url", String(patch.linkedin_url)).limit(1)).data as { id: string }[] | null;
    else if (handle) hit = (await db.from("contacts").select("id").eq("instagram_handle", handle).limit(1)).data as { id: string }[] | null;
    else if (patch.company) hit = (await db.from("contacts").select("id").ilike("full_name", name).ilike("company", String(patch.company)).limit(1)).data as { id: string }[] | null;
    else hit = (await db.from("contacts").select("id").ilike("full_name", name).is("company", null).limit(1)).data as { id: string }[] | null;
    if (hit?.length) {
      await db.from("contacts").update({ dream100: opts.dream100 ?? false, updated_at: new Date().toISOString() }).eq("id", (hit[0] as { id: string }).id);
      skipped.push(`${line} (already here, flagged)`);
      continue;
    }
    created.push(await createPerson(patch));
  }
  return { created, skipped };
}

export interface PeopleSummary { people: number; clients: number; prospects: number; network: number; dream100: number; leads: number; dueToday: number; newCandidates: number; readyToSend: number; readyToSendEn: number }

export async function peopleSummary(): Promise<PeopleSummary> {
  const head = { count: "exact" as const, head: true };
  const n = (p: PromiseLike<{ count: number | null }>) => Promise.resolve(p).then((r) => r.count ?? 0);
  // a new card Send today can send: a clip (or "send it without one"), not started, no reply, not a test person
  const sendable = (market: "sv" | "en") => n(db.from("contacts").select("id", head).eq("dream100", true).eq("market", market).in("value_plan->>status", ["ready", "approved"])
    .or("value_plan->>asset_url.not.is.null,value_plan->>no_video_ok_at.not.is.null,value_plan->carousel->>ok_at.not.is.null").is("value_plan->>reply", null).is("value_plan->>sent_at", null).not("tags", "cs", "{test}"));
  const endOfDay = new Date(); endOfDay.setHours(23, 59, 59, 999);
  const [people, clients, prospects, network, dream100, leads, dueToday, newCandidates, readyToSend, readyToSendEn] = await Promise.all([
    n(db.from("contacts").select("id", head).in("relationship", PEOPLE_DEFAULT)),
    n(db.from("contacts").select("id", head).eq("relationship", "client")),
    n(db.from("contacts").select("id", head).eq("relationship", "prospect")),
    n(db.from("contacts").select("id", head).in("relationship", ["network", "partner"])),
    n(db.from("contacts").select("id", head).eq("dream100", true)),
    n(db.from("contacts").select("id", head).eq("relationship", "lead")),
    // Only reminders on people Adam has a relationship with; the outreach machine's thousands of
    // pending touches on raw leads are its own number, shown on its own screens.
    n(db.from("touches").select("id,contacts!inner(relationship)", head).in("status", ["pending", "claimed"]).eq("auto", false)
      .lte("due_at", endOfDay.toISOString()).in("contacts.relationship", PEOPLE_DEFAULT)),
    // the sidebar badges (29 Oct 2026): Dream 100 = new from the sourcer to review, Pipeline = value ready to send
    n(db.from("contacts").select("id", head).eq("dream100", false).eq("market", "sv").contains("tags", ["candidate"])),
    // Swedish / English: the videos he can still send today, as Send today counts them (9 Nov 2026: the rail said 6 when he had sent to everyone; those six were
    // cards with no video, status "ready" since 30 Oct, waiting on Prepare's No video step). A card counts once it has its clip, or he said send it without one
    sendable("sv"), sendable("en"),
  ]);
  // his ten a day count across both lists (lib/send-flow), test people left out
  const { data: first } = await db.from("contacts").select("id,tags,sent_at:value_plan->>sent_at").eq("dream100", true).gte("value_plan->>sent_at", new Date(Date.now() - 36 * 3_600_000).toISOString());
  const today = dayOf(new Date());
  const sentToday = ((first ?? []) as unknown as { tags: string[] | null; sent_at: string }[]).filter((r) => dayOf(new Date(r.sent_at)) === today && !(r.tags ?? []).includes("test")).length;
  const left = Math.max(0, VIDEOS_A_DAY - sentToday);
  return { people, clients, prospects, network, dream100, leads, dueToday, newCandidates, readyToSend: Math.min(readyToSend, left), readyToSendEn: Math.min(readyToSendEn, left) };
}
