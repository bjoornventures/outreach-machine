"use client";

// Replies — the most expensive thing in the pipeline.
//
// Lives in components/ rather than as a page because it is now rendered in TWO places: inside the
// Email tab (the one screen for the email lane — numbers, queue, then the replies those produced)
// and still at /outreach/replies, because InboxBadge, the Today brief and lib/funnel all deep-link
// there and a dead link is a worse trade than one component with two mounts.
//
// Someone who answered and is waiting is worth more than a hundred people who have not been
// contacted, and until now they were scattered across /track, /email/inbox and /brands with no
// single view. Sorted by how long they have been waiting, because that is the only ordering
// that reflects what it costs to leave one sitting.
//
// The arc is fixed and it is Alessandro's: reply → record a Loom → book the call. Marking the
// Loom sent enrols the eight-step post-Loom sequence, because before that existed the funnel
// simply stopped at the Loom and the most invested people went quiet.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, AlertTriangle, Video, CalendarCheck, ExternalLink, Mail, Briefcase, ArrowRight, Clock, Link2, Check, Network } from "lucide-react";
import { LaneBadge } from "@/components/outreach-ui";
// The one link the whole funnel converges on. It lived only inside the Loom follow-up copy, so
// the screen whose entire job is "turn this reply into a booked call" never showed it.
import { BOOKING_URL } from "@/lib/booking";
// One colour language — lib/ui-tokens.ts. Amber on this page means exactly one thing: this person
// is waiting on YOU. It is not used for "stale", "warning" or "in progress" anywhere else.
import { TONE, SURFACE } from "@/lib/ui-tokens";
import type { Contact, OutreachMessage } from "@/lib/types";

interface Row {
  contact: Contact;
  lastMessage: OutreachMessage | null;
  body: string | null;
  waitingSince: string | null;
}

const days = (iso: string | null) =>
  iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000) : null;

// Reply intent is a fact about what they said, not a state of the pipeline, so it deliberately
// avoids the status tones: "interested" is not "done" and painting it green implied a win that
// has not happened yet. One neutral ramp, the word doing the work.
const INTENT_STYLE: Record<string, string> = {
  interested: "bg-[var(--line)] text-[var(--text)] font-medium",
  not_now: "bg-[var(--panel-2)] text-[var(--muted)]",
  no: "bg-[var(--panel-2)] text-[var(--faint)]",
  auto_reply: "bg-[var(--panel-2)] text-[var(--faint)]",
  unclear: "bg-[var(--panel-2)] text-[var(--dim)]",
};

export default function RepliesPanel({ embedded = false }: { embedded?: boolean } = {}) {
  const [data, setData] = useState<{ toAnswer: Row[]; loomSent: Row[]; bookedCount: number; linkedInCount: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loomUrl, setLoomUrl] = useState<Record<string, string>>({});
  /** Contact id → the prospect account that booking them just created, so the next click is here. */
  const [bookedAccount, setBookedAccount] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState<string | null>(null);
  /** Contact id → the datetime typed on their card before "Call booked" is pressed. */
  const [callAt, setCallAt] = useState<Record<string, string>>({});

  // The booking link, on the card. Not a mailto and not a template — Adam writes the reply
  // himself, in LinkedIn or in his mail client, and the only thing he needs from this screen is
  // the URL that puts the call in the diary.
  const copyBooking = useCallback(async (id: string) => {
    try {
      await navigator.clipboard.writeText(BOOKING_URL);
      setCopied(id);
      setTimeout(() => setCopied((s) => (s === id ? null : s)), 1500);
    } catch { /* clipboard blocked — the link is still an anchor below */ }
  }, []);

  const reload = useCallback(async () => {
    try {
      // Two independent requests, deliberately not awaited together: the reminder box rebuilds
      // the whole LinkedIn board server-side to keep its numbers identical to /track, so it is
      // the slower of the two. Blocking the email list on it would make this page feel like the
      // board it is trying to replace.
      const r = await fetch("/api/outreach/replies");
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? `HTTP ${r.status}`); return; }
      setData(d); setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not reach the server");
    }
  }, []);

  // The LinkedIn reminder box that used to sit at the top of this screen is gone. It existed
  // because LinkedIn had no home of its own; now it has a whole tab, and a second copy of its
  // counts on the email screen was one more place for the two lanes to blur into each other.
  //
  // ⚠ /api/outreach/waiting now has NO CALLER — this box was its only one. It is left on disk
  // rather than deleted because it is a clean, cheap read over buildTrackBoard() that a LinkedIn
  // summary would want again; delete it if that never happens.
  useEffect(() => { void reload(); }, [reload]);

  const act = useCallback(async (id: string, action: string, extra: Record<string, unknown> = {}) => {
    setBusy(id + action);
    try {
      const r = await fetch(`/api/outreach/contacts/${id}`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? `HTTP ${r.status}`); return; }
      // Booking creates the prospect account and the endpoint hands it back. Holding on to the id
      // turns the next step into one click — the card said "Prepare the call" and dumped him on
      // the whole Prospects list to find the person he had just clicked.
      const acct = (d as { account?: { accountId?: string | null } | null }).account;
      if (action === "booked" && acct?.accountId) {
        const accountId = acct.accountId;
        setBookedAccount((s) => ({ ...s, [id]: accountId }));
      }
      await reload();
    } finally { setBusy(null); }
  }, [reload]);

  const card = (r: Row, lane: "answer" | "loom" | "booked") => {
    const c = r.contact;
    const waited = days(r.waitingSince);
    // Three days is where a warm reply starts going cold. Say so rather than printing a date.
    const stale = waited !== null && waited >= 3;
    return (
      <div key={c.id}
        className={`rounded-md border p-3 ${
          // Amber only in the lane where the ball is actually in Adam's court, and only once it
          // has gone stale. A reply that came in an hour ago is not a fire.
          stale && lane === "answer" ? TONE.you.card : SURFACE.inset
        } ${c.tier === "high_value" ? "border-l-2 border-l-[#A78BFA]" : ""}`}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <Link href={`/outreach/${c.id}`} className="text-sm font-medium text-neutral-100 hover:underline">
              {c.full_name ?? c.email ?? "(unnamed)"}
            </Link>
            <div className="flex items-center gap-1.5 text-xs text-[var(--faint)]">
              {[c.title, c.company].filter(Boolean).join(" · ") || "—"}
              <LaneBadge tier={c.tier} />
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {c.reply_intent && (
              <span className={`rounded px-1.5 py-0.5 text-[11px] ${INTENT_STYLE[c.reply_intent] ?? "bg-neutral-800 text-neutral-400"}`}>
                {c.reply_intent.replace("_", " ")}
              </span>
            )}
            {waited !== null && (
              <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] ${stale ? TONE.you.chip : "bg-[var(--panel-2)] text-[var(--dim)]"}`}
                title={stale ? "A warm reply goes cold in about three days" : undefined}>
                <Clock className="h-2.5 w-2.5" /> {waited === 0 ? "today" : `${waited}d waiting`}
              </span>
            )}
          </div>
        </div>

        {r.body ? (
          <p className="mt-2 max-h-28 overflow-y-auto whitespace-pre-wrap rounded border border-neutral-800 bg-neutral-950/60 p-2 text-xs text-neutral-300">
            {r.body.slice(0, 900)}
          </p>
        ) : (
          /* An empty card is the worst thing this page can show: it says "someone answered" and
             then gives you nothing to answer. Almost every reply here came in on LinkedIn, where
             nothing reads the inbox (that IS the restriction), so the text genuinely is not here.
             Say that, and say where it is, instead of rendering a blank. */
          <p className="mt-2 rounded border border-dashed border-neutral-800 bg-neutral-950/40 p-2 text-xs text-neutral-500">
            {c.email
              ? "Reply text wasn't captured — open the thread in your mail client to read it."
              : "They answered on LinkedIn. Nothing here reads that inbox, so the message is only in the chat — open the profile and read it there."}
          </p>
        )}

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {c.email && (
            <a href={`mailto:${c.email}`}
              className="inline-flex items-center gap-1 rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800">
              <Mail className="h-3 w-3" /> Reply
            </a>
          )}
          {c.linkedin_url && (
            <a href={c.linkedin_url} target="_blank" rel="noreferrer"
              className="inline-flex items-center gap-1 rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800">
              <Briefcase className="h-3 w-3" /> Open chat <ExternalLink className="h-3 w-3" />
            </a>
          )}

          {/* The link that ends the conversation the right way. Copy it, paste it into whatever
              thread you are already standing in. */}
          <button onClick={() => void copyBooking(c.id)}
            title={BOOKING_URL}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs cursor-pointer ${TONE.done.button}`}>
            {copied === c.id ? <><Check className="h-3 w-3" /> Copied</> : <><Link2 className="h-3 w-3" /> Booking link</>}
          </button>

          {lane === "answer" && (
            <>
              <input
                value={loomUrl[c.id] ?? ""}
                onChange={(e) => setLoomUrl((s) => ({ ...s, [c.id]: e.target.value }))}
                placeholder="Loom URL"
                className="w-44 rounded border border-neutral-700 bg-neutral-950 px-2 py-1 text-xs text-neutral-200 placeholder:text-neutral-600"
              />
              <button disabled={busy === c.id + "loom_sent"}
                onClick={() => void act(c.id, "loom_sent", { loom_url: loomUrl[c.id] || null })}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs disabled:opacity-50 cursor-pointer ${TONE.auto.button}`}>
                {busy === c.id + "loom_sent" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Video className="h-3 w-3" />}
                Loom sent
              </button>
            </>
          )}

          {lane !== "booked" && (
            <>
              {/* WHEN the call is, recorded at the moment it is booked. Without it the account is
                  created with next_call_at = null, and a booked call with no date never appears in
                  Today's calls lane — the one call in the pipeline becomes invisible the moment it
                  is won. Optional: leave it empty and it behaves exactly as before. */}
              <input type="datetime-local" value={callAt[c.id] ?? ""}
                onChange={(e) => setCallAt((s) => ({ ...s, [c.id]: e.target.value }))}
                title="When is the call? Optional — but without it the call won't show up on Today."
                className="rounded border border-neutral-700 bg-neutral-950 px-2 py-1 text-xs text-neutral-300" />
              <button disabled={busy === c.id + "booked"}
                onClick={() => void act(c.id, "booked", callAt[c.id]
                  ? { call_at: new Date(callAt[c.id]).toISOString() } : {})}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs disabled:opacity-50 cursor-pointer ${TONE.done.button}`}>
                {busy === c.id + "booked" ? <Loader2 className="h-3 w-3 animate-spin" /> : <CalendarCheck className="h-3 w-3" />}
                Call booked
              </button>
            </>
          )}

          {/* Straight to the person just booked, not to the list they are somewhere in. */}
          {bookedAccount[c.id] && (
            <Link href={`/prospects/${bookedAccount[c.id]}`}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs ${TONE.done.button}`}>
              Open prospect <ArrowRight className="h-3 w-3" />
            </Link>
          )}

          {lane === "booked" && !bookedAccount[c.id] && (
            <Link href="/prospects"
              className="inline-flex items-center gap-1 rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800">
              Prepare the call <ArrowRight className="h-3 w-3" />
            </Link>
          )}

          {/* Same person, other board. Everyone here with no email is a LinkedIn lead whose
              working card — reply text, one-click stage moves, the pasteable follow-up — is on
              /track, because the two tables were never merged. Until they are, link across rather
              than leaving him to find the name again by hand. */}
          {!c.email && (
            <Link href="/track" title="This person's LinkedIn card, with the follow-up copy"
              className="inline-flex items-center gap-1 rounded border border-neutral-800 px-2 py-1 text-xs text-neutral-500 hover:text-[var(--text)]">
              <Network className="h-3 w-3" /> LinkedIn board
            </Link>
          )}

          {lane !== "booked" && (
            <button disabled={busy === c.id + "stop"} onClick={() => void act(c.id, "stop")}
              className="rounded border border-neutral-800 px-2 py-1 text-xs text-neutral-500 hover:bg-neutral-800">
              Not a fit
            </button>
          )}
        </div>
      </div>
    );
  };

  const section = (title: string, hint: string, rows: Row[], lane: "answer" | "loom" | "booked") => (
    <section>
      <div className="mb-2 flex items-baseline gap-2">
        <h2 className="text-sm font-medium text-neutral-200">{title}</h2>
        <span className={`rounded px-1.5 py-0.5 text-xs tabular-nums ${
          lane === "answer" && rows.length ? TONE.you.chip : lane === "loom" && rows.length ? TONE.auto.chip : "bg-[var(--panel-2)] text-[var(--dim)]"}`}>
          {rows.length}
        </span>
        <span className="text-xs text-neutral-600">{hint}</span>
      </div>
      {rows.length === 0
        ? (
          // "Nothing here" on an email-only screen reads as a broken page when every reply you
          // have ever had came in on LinkedIn. Say which inbox is empty, and where the answers
          // actually are.
          <div className="rounded-md border border-neutral-800 bg-neutral-900/40 p-3 text-xs text-neutral-500">
            No email replies{lane === "loom" ? " after a Loom" : ""}.
            {data && data.linkedInCount > 0 && (
              <>
                {" "}Every reply so far came in on LinkedIn —{" "}
                <Link href="/track" className="text-neutral-300 underline decoration-neutral-700 underline-offset-2 hover:text-[var(--text)]">
                  work them on the follow-ups board
                </Link>.
              </>
            )}
          </div>
        )
        : <div className="grid gap-2 lg:grid-cols-2">{rows.map((r) => card(r, lane))}</div>}
    </section>
  );

  // ── the reminder box ────────────────────────────────────────────────────────
  //
  // Numbers with somewhere to click, not a second copy of the board. Every figure here is
  // computed by the same buildTrackBoard() that draws /track, so the reminder and the pipeline
  // can never tell Adam two different things.


  return (
    <div className="space-y-6">
      <header>
        {embedded
          ? <h2 className="text-sm font-medium text-[var(--text)]">Replies</h2>
          : <h1 className="text-xl font-semibold text-neutral-100">Replies</h1>}
        <p className={embedded ? "text-xs text-neutral-400" : "text-sm text-neutral-400"}>
          Email replies only.{" "}
          {data
            ? `${data.toAnswer.length} waiting on you · ${data.loomSent.length} after a Loom`
            : "Loading…"}
          {data && data.linkedInCount > 0 && (
            <>
              {" · "}
              <Link href="/track" className="underline decoration-neutral-700 underline-offset-2 hover:text-neutral-200">
                {data.linkedInCount} answered on LinkedIn
              </Link>
            </>
          )}
        </p>
      </header>


      {error && (
        <div className={`flex items-start gap-2 rounded-md border p-3 text-sm ${TONE.failed.card} ${TONE.failed.text}`}>
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><div>{error}</div>
        </div>
      )}

      {!data ? (
        <div className="flex items-center gap-2 text-sm text-neutral-400">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </div>
      ) : (
        <div className="space-y-6">
          {section("Waiting on you", "newest first — check the waiting badge, a warm reply goes cold in about three days", data.toAnswer, "answer")}
          {section("Loom sent", "the eight-step follow-up is running; book the call or get an explicit no", data.loomSent, "loom")}
          {data.bookedCount > 0 && (
            <Link href="/prospects"
              className="flex items-center justify-between rounded-md border border-[#34D399]/30 bg-[#34D399]/5 p-3 text-sm hover:border-[#34D399]/60">
              <span className="text-[#34D399]">
                {data.bookedCount} booked {data.bookedCount === 1 ? "call" : "calls"} — they live in Prospects now
              </span>
              <ArrowRight className="h-4 w-4 text-[#34D399]" />
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
