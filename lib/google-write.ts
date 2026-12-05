// The two things the machine writes to Adam's Google after an intro call (18 Nov 2026, lib/worker/concept-jobs.ts):
//   createCallInvite()  the Call 2 invite, when it isn't in the diary yet: Meet link, the prospect as guest, Google emails them.
//   createGmailDraft()  the follow-up questions as a DRAFT. Never sent from here: Adam reads and sends.
// Both need the write scopes in lib/google-oauth.ts. A refresh token made before those were added gets 403 here:
// NeedsReauth is thrown so the caller can tell Adam to re-run `npx tsx scripts/google-auth.mts` instead of failing silently.
import { googleAccessToken, googleCreds } from "./google-oauth";

export class NeedsReauth extends Error {}

async function token(): Promise<string> {
  const creds = googleCreds();
  if (!creds) throw new Error("no GOOGLE_CLIENT_ID / SECRET / REFRESH_TOKEN set");
  return googleAccessToken(creds);
}

async function call(url: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status === 401 || res.status === 403) throw new NeedsReauth(`Google ${res.status}: ${text.slice(0, 200)}`);
  if (!res.ok) throw new Error(`Google ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text) as Record<string, unknown>;
}

export interface CallInvite {
  summary: string;
  /** Local wall-clock time in `timeZone`, e.g. "2027-01-18T11:00". */
  start: string;
  minutes: number;
  timeZone: string;
  guests: string[];
  description?: string;
}

function addMinutes(local: string, minutes: number): string {
  // Wall-clock arithmetic on the local string (no zone conversion needed, Google applies timeZone to both ends).
  const [d, t] = local.split("T");
  const [y, mo, da] = d.split("-").map(Number);
  const [h, mi] = t.split(":").map(Number);
  const x = new Date(Date.UTC(y, mo - 1, da, h, mi + minutes));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${x.getUTCFullYear()}-${p(x.getUTCMonth() + 1)}-${p(x.getUTCDate())}T${p(x.getUTCHours())}:${p(x.getUTCMinutes())}:00`;
}

export async function createCallInvite(i: CallInvite): Promise<{ id: string; link: string; meet: string | null }> {
  const start = i.start.length === 16 ? `${i.start}:00` : i.start;
  const ev = await call("https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all", {
    summary: i.summary,
    description: i.description ?? "",
    start: { dateTime: start, timeZone: i.timeZone },
    end: { dateTime: addMinutes(start, i.minutes), timeZone: i.timeZone },
    attendees: i.guests.map((email) => ({ email })),
    guestsCanInviteOthers: true,
    conferenceData: { createRequest: { requestId: `koncept-${Date.now()}`, conferenceSolutionKey: { type: "hangoutsMeet" } } },
  });
  return { id: String(ev.id), link: String(ev.htmlLink ?? ""), meet: (ev.hangoutLink as string | undefined) ?? null };
}

function b64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function createGmailDraft(d: { to: string[]; subject: string; body: string }): Promise<{ id: string }> {
  const subject = `=?UTF-8?B?${Buffer.from(d.subject, "utf8").toString("base64")}?=`;
  const mime = [
    `To: ${d.to.join(", ")}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    d.body,
  ].join("\r\n");
  const r = await call("https://gmail.googleapis.com/gmail/v1/users/me/drafts", { message: { raw: b64url(mime) } });
  return { id: String(r.id) };
}

async function get(url: string): Promise<Record<string, unknown>> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${await token()}` } });
  const text = await res.text();
  if (res.status === 401 || res.status === 403) throw new NeedsReauth(`Google ${res.status}: ${text.slice(0, 200)}`);
  if (!res.ok) throw new Error(`Google ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text) as Record<string, unknown>;
}

/**
 * 3 Dec 2026: SEND one email from his main account through the Gmail API (gmail.compose), for when the machine's browser shows
 * Google's login page (2 Dec: "Verifiera din identitet" stopped every email for 14 h+; the login needs his password, which the
 * machine never types). Plain text, the same words the browser would type. A reply goes into their thread (threadId + In-Reply-To),
 * read from the thread's HEADERS only (Message-ID, Subject, To, From): no body is ever fetched.
 */
export async function sendGmail(d: { to?: string[] | null; subject?: string | null; body: string; threadId?: string | null }): Promise<{ id: string; threadId: string; to: string[] }> {
  let to = (d.to ?? []).filter(Boolean), subject = d.subject ?? "", inReplyTo = "", refs = "";
  if (d.threadId) {
    const th = await get(`https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(d.threadId)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=Subject&metadataHeaders=To&metadataHeaders=From&metadataHeaders=References`);
    const msgs = (th.messages ?? []) as { payload?: { headers?: { name: string; value: string }[] } }[];
    if (!msgs.length) throw new Error(`thread ${d.threadId} has no messages`);
    const h = (m: (typeof msgs)[number], n: string) => m.payload?.headers?.find((x) => x.name.toLowerCase() === n.toLowerCase())?.value ?? "";
    const last = msgs[msgs.length - 1];
    inReplyTo = h(last, "Message-ID");
    refs = [h(last, "References"), inReplyTo].filter(Boolean).join(" ");
    const first = h(msgs[0], "Subject").replace(/^(re|sv|aw):\s*/i, "");
    subject = `Re: ${first || subject.replace(/^(re|sv|aw):\s*/i, "")}`;   // the thread's own subject keeps it one thread
    if (!to.length) {
      // the other party: whoever wrote last that is not him, else whom his first message went to
      // never a delivery robot (5 Dec 2026: a thread that holds a bounce has mailer-daemon as the last "From", and the reply went to it)
      const robot = /(mailer-daemon|postmaster|no-?reply)@/i;
      const theirs = [...msgs].reverse().map((m) => h(m, "From")).find((f) => f && !/bjoornventures\.com/i.test(f) && !robot.test(f));
      const raw = theirs || h(msgs[0], "To");
      to = raw.split(",").map((x) => (x.match(/<([^>]+)>/)?.[1] ?? x).trim()).filter((x) => /@/.test(x) && !robot.test(x));
    }
  }
  if (!to.length) throw new Error("no address to send to");
  if (!subject) throw new Error("no subject");
  const mime = [
    `To: ${to.join(", ")}`,
    `Subject: =?UTF-8?B?${Buffer.from(subject, "utf8").toString("base64")}?=`,
    ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`, `References: ${refs}`] : []),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    d.body,
  ].join("\r\n");
  const r = await call("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { raw: b64url(mime), ...(d.threadId ? { threadId: d.threadId } : {}) });
  return { id: String(r.id), threadId: String(r.threadId ?? ""), to };
}

/**
 * Every call in the diary with this guest from now on (180 days: a Call 2 can sit two months out, past the 60-day sync,
 * as Anders Sandberg's did on 18 Nov 2026). Read before writing, so an invite Adam made by hand is never doubled.
 */
export async function upcomingCallsWith(email: string, days = 180): Promise<{ summary: string; start: string; link: string }[]> {
  const now = new Date();
  const p = new URLSearchParams({
    timeMin: now.toISOString(), timeMax: new Date(now.getTime() + days * 86_400_000).toISOString(),
    singleEvents: "true", orderBy: "startTime", maxResults: "250", q: email,
  });
  const res = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${p}`, { headers: { Authorization: `Bearer ${await token()}` } });
  if (!res.ok) throw new Error(`Calendar API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const items = ((await res.json()) as { items?: { status?: string; summary?: string; htmlLink?: string; start?: { dateTime?: string }; attendees?: { email?: string }[] }[] }).items ?? [];
  const e = email.trim().toLowerCase();
  return items
    .filter((x) => x.status !== "cancelled" && x.start?.dateTime && (x.attendees ?? []).some((a) => a.email?.toLowerCase() === e))
    .map((x) => ({ summary: x.summary ?? "", start: x.start!.dateTime!, link: x.htmlLink ?? "" }));
}
