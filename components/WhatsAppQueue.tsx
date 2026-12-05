"use client";

/**
 * The WhatsApp lane — the warmest people in the pipeline, and until now the only ones with
 * nowhere to live.
 *
 * WHY IT SITS ABOVE THE LINKEDIN BOARD. Everyone on this list gave Adam a phone number, which is
 * the new definition of a yes (2026-09-07): the first DM asks for the number instead of a thumbs
 * up, because a thumbs up commits them to nothing and keeps the conversation inside the inbox
 * where every other agency already is — and where this account has six restrictions on it. These
 * are the conversations most likely to become clients, so they are the first work on the page.
 *
 * THE ROSTER COUNT IS THE POINT. Alessandro's mechanic is "if you have 20 or 30 people on
 * WhatsApp, just by following up weekly it's gonna land you a client". So the number of active
 * numbers is shown whether or not anything is due today — it is the thing being built, and a queue
 * that empties to nothing would hide it.
 *
 * NO SEND BUTTONS, same rule as the rest of this page. Copy, paste into WhatsApp, mark it sent.
 */

import { useCallback, useEffect, useState } from "react";
import { Copy, Check, MessageSquareReply, CalendarCheck, Ban, Link2, RotateCcw } from "lucide-react";
import GifStep from "@/components/GifStep";
import { Button, Card, Empty, SectionTitle, Stat } from "@/components/ui";
import { jget, jpost } from "@/lib/clientapi";
import PageBuilder from "@/components/PageBuilder";

interface WaPerson {
  id: string; full_name: string; company: string | null; headline: string | null;
  whatsapp: string; linkedin_url: string | null;
  step: number; status: string | null; next_at: string | null;
  page_url: string | null; note: string | null; language: "sv" | "en";
  label: string; nurturing: boolean; blocked: boolean; message: string | null;
  attach: { search: string; note: string } | null;
}

function waLink(number: string, text: string | null): string {
  const n = number.replace(/[^\d]/g, "");
  return `https://wa.me/${n}${text ? `?text=${encodeURIComponent(text)}` : ""}`;
}

export default function WhatsAppQueue() {
  const [due, setDue] = useState<WaPerson[]>([]);
  const [roster, setRoster] = useState<WaPerson[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [d, a] = [
        await jget<{ people: WaPerson[] }>("/api/whatsapp"),
        await jget<{ people: WaPerson[] }>("/api/whatsapp?all=1"),
      ];
      setDue(d.people ?? []);
      setRoster(a.people ?? []);
      setErr(null);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }, []);

  // Deferred a tick on purpose: react-hooks/set-state-in-effect rejects a load that can settle
  // synchronously inside the effect body. The queue is never wanted before paint anyway.
  useEffect(() => {
    const t = setTimeout(() => { void refresh(); }, 0);
    return () => clearTimeout(t);
  }, [refresh]);

  const act = async (id: string, body: Record<string, unknown>) => {
    setBusy(id);
    try { await jpost("/api/whatsapp", { id, ...body }); await refresh(); setErr(null); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };

  const copy = async (p: WaPerson) => {
    if (!p.message) return;
    await navigator.clipboard.writeText(p.message);
    setCopied(p.id);
    setTimeout(() => setCopied((c) => (c === p.id ? null : c)), 1500);
  };

  const active = roster.filter((p) => p.status === "active").length;
  const booked = roster.filter((p) => p.status === "booked").length;
  const list = showAll ? roster : due;

  return (
    <Card className="p-5">
      <SectionTitle right={
        <button onClick={() => setShowAll((v) => !v)} className="text-xs text-[var(--dim)] hover:text-[var(--text)]">
          {showAll ? "Show due only" : `Show all ${roster.length}`}
        </button>
      }>WhatsApp</SectionTitle>

      <div className="mb-4 mt-3 grid grid-cols-3 gap-3">
        <Stat label="On WhatsApp" value={active} accent />
        <Stat label="Due today" value={due.length} />
        <Stat label="Booked from here" value={booked} />
      </div>

      {err && <p className="mb-3 text-xs text-[#E5484D]">{err}</p>}

      {!list.length ? (
        <Empty>
          {showAll
            ? "Nobody has given you a number yet. The first DM asks for it — they land here the moment it arrives."
            : "Nothing due. Every number you hold is a conversation you can restart any week."}
        </Empty>
      ) : (
        <div className="space-y-2">
          {list.map((p) => (
            <div key={p.id} className="rounded-lg border border-[#242424] bg-[var(--panel-2)] p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-[var(--text)]">{p.full_name}</span>
                {p.company && <span className="text-xs text-[var(--dim)]">{p.company}</span>}
                <span className="rounded bg-[var(--panel-2)] px-2 py-0.5 text-[11px] text-[#AAA]">{p.label}</span>
                {/* Which of the two speeds this person is on. The arc runs every few days and
                    ends; the check-in is weekly and does not. Saying so on the row is the only
                    place the difference is visible while working the queue. */}
                <span className={`rounded px-2 py-0.5 text-[11px] ${p.nurturing
                  ? "bg-[var(--blue)]/15 text-[var(--ember)]"
                  : "bg-[var(--panel-2)] text-[var(--dim)]"}`}>
                  {p.nurturing ? "weekly" : "opening arc"}
                </span>
                {p.status && p.status !== "active" && (
                  <span className="rounded bg-[var(--panel-2)] px-2 py-0.5 text-[11px] text-[var(--dim)]">{p.status}</span>
                )}
                <span className="ml-auto font-mono text-xs text-[var(--faint)]">{p.whatsapp}</span>
              </div>

              {/* Step 0 is the only step with a prerequisite — there is nothing to send until the
                  page exists, so the card asks for the link instead of offering an empty message. */}
              {p.blocked ? (
                <PageBuilder subject={p} onDone={refresh} />
              ) : (
                <>
                  {/* A GIF step has no text, so there is nothing to paste and nothing to prefill
                      into wa.me. The card hands over the search term instead — he types it into
                      WhatsApp's own GIF picker, which is the only way it arrives playing rather
                      than as a link to a file. */}
                  {p.attach ? (
                    <GifStep attach={p.attach} />
                  ) : (
                    <pre className="mt-2 whitespace-pre-wrap rounded bg-[var(--panel-2)] p-3 text-xs leading-relaxed text-[var(--muted)]">{p.message}</pre>
                  )}
                  <div className="mt-2 flex flex-wrap gap-2">
                    {!p.attach && (
                      <Button onClick={() => copy(p)}>
                        {copied === p.id ? <><Check size={14} /> Copied</> : <><Copy size={14} /> Copy</>}
                      </Button>
                    )}
                    <a href={waLink(p.whatsapp, p.attach ? "" : p.message)} target="_blank" rel="noreferrer">
                      <Button>Open WhatsApp</Button>
                    </a>
                    <Button disabled={busy === p.id} onClick={() => act(p.id, { action: "sent" })}>
                      <Check size={14} /> Sent
                    </Button>
                    <Button disabled={busy === p.id} onClick={() => act(p.id, { status: "replied" })}>
                      <MessageSquareReply size={14} /> Replied
                    </Button>
                    <Button disabled={busy === p.id} onClick={() => act(p.id, { status: "booked" })}>
                      <CalendarCheck size={14} /> Booked
                    </Button>
                    <Button disabled={busy === p.id} onClick={() => act(p.id, { status: "stopped" })}>
                      <Ban size={14} /> Stop
                    </Button>
                    {p.status !== "active" && (
                      <Button disabled={busy === p.id} onClick={() => act(p.id, { status: "active" })}>
                        <RotateCcw size={14} /> Resume
                      </Button>
                    )}
                    {p.page_url && (
                      <>
                        <a href={p.page_url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-xs text-[var(--faint)] hover:text-[var(--ember)]">
                          <Link2 size={13} /> page
                        </a>
                        <button onClick={() => setEditing((e) => (e === p.id ? null : p.id))}
                          className="text-xs text-[var(--faint)] hover:text-[var(--ember)]">
                          {editing === p.id ? "close" : "edit / add Loom"}
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
              {editing === p.id && !p.blocked && <PageBuilder subject={p} onDone={() => { setEditing(null); void refresh(); }} />}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
