// Gmail, read as EVIDENCE — did Adam actually send this person the thing he said he would?
//
// WHY THIS EXISTS: the board kept telling him to email people he had already emailed. The send
// happened in his own Gmail, which no code could see, so the to-do stayed open until he ticked it
// by hand — which is the copy-paste Alessandro's first elimination rule is about. The account rows
// already carry the other half of the join (accounts.email), so all that was missing was somebody
// asking Gmail the question.
//
// ── TWO DIRECTIONS, TWO DIFFERENT LEVELS OF ACCESS ───────────────────────────────────────────
//
// OUTBOUND (sentTo) is HEADERS ONLY — To, Cc, Date, Subject, nothing else. It answers "did Adam
// write to this person", and knowing THAT he wrote is the whole question; WHAT he wrote is none of
// the loop's business.
//
// INBOUND (receivedFrom) DOES read the body, and that is a deliberate widening, not an oversight.
// Adam: "if he sends me an email that we need to reschedule, then that gets into a to-do" — and
// you cannot find a commitment in a message you have not read. The blast radius is held down
// instead by WHO, not by how much: it queries `from:` a specific list of addresses that are
// already on accounts in this dashboard, never the inbox at large. Nothing from a stranger, a
// newsletter or a recruiter is ever fetched, and no body is stored — it is passed to the
// commitment filter and dropped.

import { googleAccessToken, googleCreds } from "./google-oauth";

const API = "https://gmail.googleapis.com/gmail/v1/users/me";

export interface SentMail {
  id: string;
  threadId: string;
  to: string;
  subject: string;
  /** Gmail's first lines of the mail, for the record */
  snippet?: string;
  at: string;
}

/** Gmail's `after:` takes seconds since the epoch. */
function epochSeconds(iso: string): number {
  return Math.floor(new Date(iso).getTime() / 1000);
}

function headerOf(headers: { name?: string; value?: string }[], name: string): string {
  return headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "";
}

/**
 * The most recent mail Adam SENT to any of `addresses`, after `since`.
 *
 * One query for every address rather than one per address: Gmail's search takes an OR, and a
 * dozen round trips an hour to answer "has he written to anyone" is a dozen too many.
 *
 * `in:sent` is doing real work here. Without it an INBOUND mail from the same person matches, and
 * a to-do saying "email Dean" would close itself the moment Dean emailed HIM — the exact
 * opposite of the fact being checked.
 */
export async function sentTo(addresses: string[], since: string, opts: { cc?: boolean } = {}): Promise<SentMail[]> {
  const creds = googleCreds();
  if (!creds) throw new Error("Google credentials missing — set GOOGLE_CLIENT_ID / _SECRET / _REFRESH_TOKEN");
  const clean = [...new Set(addresses.map((a) => a.trim().toLowerCase()).filter(Boolean))];
  if (!clean.length) return [];

  const token = await googleAccessToken(creds);
  // opts.cc: a CC counts too, and a bare domain (site-63ce.example) finds anyone there
  const q = `in:sent after:${epochSeconds(since)} (${clean.map((a) => (opts.cc ? `to:${a} OR cc:${a}` : `to:${a}`)).join(" OR ")})`;

  const listRes = await fetch(`${API}/messages?maxResults=100&q=${encodeURIComponent(q)}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!listRes.ok) {
    const body = await listRes.text();
    // ⚠ THERE ARE TWO COMPLETELY DIFFERENT 403s HERE, AND GUESSING BETWEEN THEM WASTES AN HOUR.
    //
    //   accessNotConfigured — the Gmail API is switched off in the Cloud project. Consent is fine,
    //                         the scopes are granted, and nothing about re-authorising helps.
    //   anything else       — the token genuinely lacks the Gmail scope, so re-consent is the fix.
    //
    // The first version of this assumed the second cause and said "re-run google-auth.mts". Adam
    // did, both scopes came back granted, and it still 403'd — because the real message was in a
    // response body this code was throwing away. Read the body; say which one it is.
    if (listRes.status === 403) {
      if (body.includes("accessNotConfigured") || body.includes("has not been used in project")) {
        const project = body.match(/project (\d+)/)?.[1];
        throw new Error(
          "Gmail API is not enabled in the Google Cloud project" +
          (project ? ` (${project})` : "") +
          ". Enable it at https://console.developers.google.com/apis/api/gmail.googleapis.com/overview" +
          (project ? `?project=${project}` : "") +
          " and give it a minute to propagate. Consent and scopes are fine — this is a project setting.",
        );
      }
      throw new Error(
        "Gmail refused the read (403) and the token appears to lack the Gmail scope — re-run `npx tsx scripts/google-auth.mts`.",
      );
    }
    throw new Error(`Gmail list failed (${listRes.status}): ${body.slice(0, 300)}`);
  }
  const list = (await listRes.json()) as { messages?: { id: string }[] };
  const ids = (list.messages ?? []).map((m) => m.id);
  if (!ids.length) return [];

  // Serial, not Promise.all: this runs inside the hourly cron next to everything else, and a
  // hundred simultaneous requests is how you find Gmail's rate limiter.
  const out: SentMail[] = [];
  for (const id of ids) {
    const res = await fetch(
      `${API}/messages/${id}?format=metadata&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Date&metadataHeaders=Subject`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    if (!res.ok) continue;
    const m = (await res.json()) as { threadId?: string; internalDate?: string; snippet?: string; payload?: { headers?: { name?: string; value?: string }[] } };
    const headers = m.payload?.headers ?? [];
    out.push({
      id,
      threadId: m.threadId ?? id,
      to: `${headerOf(headers, "To")} ${headerOf(headers, "Cc")}`.toLowerCase(),
      subject: headerOf(headers, "Subject"),
      snippet: m.snippet ?? "",
      // internalDate is Gmail's own receipt time in ms. The Date header is written by the sending
      // client and can be wrong by hours across timezones; the evidence loop compares against a
      // to-do's created_at, so an hour of drift is the difference between proof and nonsense.
      at: new Date(Number(m.internalDate ?? 0)).toISOString(),
    });
  }
  return out;
}

/** Is Gmail reachable with the token we hold? Used by the setup check, so a 403 is reported once. */
export async function gmailReachable(): Promise<{ ok: boolean; reason?: string }> {
  try {
    await sentTo(["nobody@example.invalid"], new Date(Date.now() - 86_400_000).toISOString());
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Everyone Adam has SENT mail to since `since`, as display name + address.
 *
 * The evidence loop is only ever as good as the addresses on file, and 10 of 15 accounts had
 * none — which is Alessandro's whole point restated as a data gap: "you need in your database
 * your client names and all emails that they're using to have calls with you." Those addresses
 * are not missing, they are in the sent folder. This is what lets a backfill find them.
 *
 * Gmail has no "search by display name", so this walks recent sent mail and parses the To header.
 * Bounded by `max` because the point is to identify a dozen known people, not to mirror a mailbox.
 */
export async function sentRecipients(
  since: string, max = 300,
): Promise<{ name: string; email: string; at: string }[]> {
  const creds = googleCreds();
  if (!creds) throw new Error("Google credentials missing");
  const token = await googleAccessToken(creds);

  const out: { name: string; email: string; at: string }[] = [];
  let pageToken: string | undefined;

  while (out.length < max) {
    const u = new URL(`${API}/messages`);
    u.searchParams.set("maxResults", "100");
    u.searchParams.set("q", `in:sent after:${epochSeconds(since)}`);
    if (pageToken) u.searchParams.set("pageToken", pageToken);
    const listRes = await fetch(u, { headers: { authorization: `Bearer ${token}` } });
    if (!listRes.ok) throw new Error(`Gmail list failed (${listRes.status})`);
    const list = (await listRes.json()) as { messages?: { id: string }[]; nextPageToken?: string };
    const ids = (list.messages ?? []).map((m) => m.id);
    if (!ids.length) break;

    for (const id of ids) {
      if (out.length >= max) break;
      const res = await fetch(
        `${API}/messages/${id}?format=metadata&metadataHeaders=To&metadataHeaders=Date`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      if (!res.ok) continue;
      const m = (await res.json()) as { internalDate?: string; payload?: { headers?: { name?: string; value?: string }[] } };
      const to = headerOf(m.payload?.headers ?? [], "To");
      const at = new Date(Number(m.internalDate ?? 0)).toISOString();
      // "Cole Vik <person-71cd2@example.com>, someone@else.com" — take every addressee.
      for (const part of to.split(",")) {
        const withName = part.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
        if (withName) out.push({ name: withName[1].trim(), email: withName[2].trim().toLowerCase(), at });
        else {
          const bare = part.trim().toLowerCase();
          if (bare.includes("@")) out.push({ name: "", email: bare, at });
        }
      }
    }
    pageToken = list.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

export interface InboundMail {
  id: string;
  from: string;
  subject: string;
  at: string;
  /** Plain-text body, already de-quoted. Never persisted — read, filtered, dropped. */
  body: string;
  /** Its own headers say a machine sent it (an autoresponder, an out-of-office): never a person's answer. */
  auto?: boolean;
}

/** A mail no person wrote, by its headers: Auto-Submitted (RFC 3834, anything but "no"), the older X-Autoreply / X-Autorespond, Precedence: auto_reply. */
function autoSent(headers: { name?: string; value?: string }[]): boolean {
  const h = (n: string) => headerOf(headers, n).trim().toLowerCase();
  const sub = h("Auto-Submitted");
  return (!!sub && sub !== "no") || !!h("X-Autoreply") || !!h("X-Autorespond") || !!h("X-Autoresponder") || /auto[_-]?reply/.test(h("Precedence"));
}

/** Walk the MIME tree for the plain-text part. HTML-only mail falls back to a tag strip. */
function plainTextOf(payload: unknown): string {
  const p = payload as { mimeType?: string; body?: { data?: string }; parts?: unknown[] } | undefined;
  if (!p) return "";
  const decode = (d?: string) => (d ? Buffer.from(d.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8") : "");
  if (p.mimeType === "text/plain" && p.body?.data) return decode(p.body.data);
  if (p.parts) {
    for (const child of p.parts) {
      const got = plainTextOf(child);
      if (got) return got;
    }
  }
  if (p.mimeType === "text/html" && p.body?.data) {
    return decode(p.body.data).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  }
  return "";
}

/**
 * Strip the quoted thread below a reply.
 *
 * Without this, every reply carries the entire conversation, so the commitment filter re-reads
 * promises from three weeks ago and raises them again as new to-dos. The heuristic is crude on
 * purpose — the common client prefixes plus the "On <date> X wrote:" line, in English and Swedish.
 */
function withoutQuotedThread(body: string): string {
  const cut = body.search(
    /(^|\n)\s*(>|On .{0,80}wrote:|Den .{0,80}skrev:|-----Original Message-----|From: .{0,80}Sent:)/,
  );
  return (cut > 0 ? body.slice(0, cut) : body).trim();
}

/**
 * Mail RECEIVED from any of `addresses`, after `since`.
 *
 * `-in:sent` rather than `in:inbox`: archived mail is still mail Adam received, and a message he
 * filed before the hourly tick ran should not vanish from the loop for having been tidy.
 */
export async function receivedFrom(addresses: string[], since: string, max = 40): Promise<InboundMail[]> {
  const creds = googleCreds();
  if (!creds) throw new Error("Google credentials missing");
  const clean = [...new Set(addresses.map((a) => a.trim().toLowerCase()).filter(Boolean))];
  if (!clean.length) return [];

  const token = await googleAccessToken(creds);
  const q = `-in:sent -in:chats after:${epochSeconds(since)} (${clean.map((a) => `from:${a}`).join(" OR ")})`;

  const listRes = await fetch(`${API}/messages?maxResults=${max}&q=${encodeURIComponent(q)}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!listRes.ok) throw new Error(`Gmail inbound list failed (${listRes.status})`);
  const list = (await listRes.json()) as { messages?: { id: string }[] };
  const ids = (list.messages ?? []).map((m) => m.id);

  const out: InboundMail[] = [];
  for (const id of ids) {
    const res = await fetch(`${API}/messages/${id}?format=full`, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) continue;
    const m = (await res.json()) as {
      internalDate?: string;
      payload?: { headers?: { name?: string; value?: string }[] };
    };
    const headers = m.payload?.headers ?? [];
    const body = withoutQuotedThread(plainTextOf(m.payload));
    if (!body) continue;
    out.push({
      id,
      from: headerOf(headers, "From").toLowerCase(),
      subject: headerOf(headers, "Subject"),
      at: new Date(Number(m.internalDate ?? 0)).toISOString(),
      body: body.slice(0, 20_000),
      auto: autoSent(headers),
    });
  }
  return out;
}

/**
 * Every message in one of OUR threads that someone other than Adam wrote after `since` (10 Nov 2026: Anders answered from a third
 * address and Mattias's wife answered for him; neither address was on the card, so `receivedFrom` never saw them).
 */
export async function repliesInThread(threadId: string, since: string): Promise<InboundMail[]> {
  const creds = googleCreds();
  if (!creds) throw new Error("Google credentials missing");
  const token = await googleAccessToken(creds);
  const res = await fetch(`${API}/threads/${encodeURIComponent(threadId)}?format=full`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) return [];
  const t = (await res.json()) as { messages?: { id: string; internalDate?: string; payload?: { headers?: { name?: string; value?: string }[] } }[] };
  const out: InboundMail[] = [];
  for (const m of t.messages ?? []) {
    const headers = m.payload?.headers ?? [];
    const from = headerOf(headers, "From").toLowerCase();
    const at = new Date(Number(m.internalDate ?? 0)).toISOString();
    if (from.includes("you@yourbrand.example") || at <= since) continue;
    const body = withoutQuotedThread(plainTextOf(m.payload));
    if (!body) continue;
    out.push({ id: m.id, from, subject: headerOf(headers, "Subject"), at, body: body.slice(0, 20_000), auto: autoSent(headers) });
  }
  return out;
}
