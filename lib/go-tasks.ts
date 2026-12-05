// The one list behind /go (2 Nov 2026, Adam: "a five-year-old boy should be able to send outreach from this one"). Everything to do today,
// Swedish and English together, one thing at a time, the money first: they said yes, the clips to watch, LinkedIn, then the messages one
// platform at a time. No clip goes out unwatched, and the daily limits from the plan stop the list by themselves.
import type { CheckIn, Item, Li, State, Touch, Yes } from "../components/people/SendView";

export const LIMITS = { connects: 15, instagram: 50 };
/** Instagram first, it has the most people, and doing one platform at a time is far quicker than switching apps per person. */
const PLATFORMS = ["instagram", "linkedin", "facebook", "whatsapp", "x", "other"];

export type GoTask =
  | { key: string; kind: "ask" | "loom" | "page"; p: Yes }
  | { key: string; kind: "watch"; i: Item }
  | { key: string; kind: "checkin"; p: CheckIn }
  | { key: string; kind: "connect" | "contact"; c: Li }
  | { key: string; kind: "send"; i: Item; t: Touch };

export interface GoList {
  tasks: GoTask[];
  /** messages waiting for the send block */
  sendLater: number;
  /** stopped by today's limit */
  overLimit: { instagram: number; connects: number };
  /** emails: the machine's job, never a task */
  emails: number;
}

export function buildTasks(states: State[], o: {
  done: ReadonlySet<string>; watched: ReadonlySet<string>; gone: ReadonlySet<string>;
  sendOpen: boolean; sessionSent?: Record<string, number>;
}): GoList {
  const sent = (ch: string) => states.reduce((n, s) => n + (s.sentToday?.[ch] ?? 0), 0) + (o.sessionSent?.[ch] ?? 0);
  const yes: GoTask[] = [];
  for (const p of states.flatMap((s) => s.yes ?? [])) {
    if (o.gone.has(p.id)) continue;
    const kind = !p.whatsapp && !o.done.has(`ask:${p.id}`) ? "ask" : !p.hasLoom && !o.done.has(`loom:${p.id}`) ? "loom" : "page";
    const key = `${kind}:${p.id}`;
    if (!o.done.has(key)) yes.push({ key, kind, p });
  }
  const items = states.flatMap((s) => s.today ?? []).filter((i) => !o.gone.has(i.id));
  const unwatched = (i: Item) => i.review && !i.approved && !o.watched.has(i.id);
  const watch: GoTask[] = items.filter(unwatched).filter((i, n, all) => all.findIndex((x) => x.id === i.id) === n)
    .sort((a, b) => String(b.clipAt ?? "").localeCompare(String(a.clipAt ?? "")))   // the newest first, across both markets
    .map((i) => ({ key: `watch:${i.id}`, kind: "watch" as const, i })).filter((t) => !o.done.has(t.key));
  const contact: GoTask[] = states.flatMap((s) => s.contact ?? []).filter((c) => !o.gone.has(c.id))
    .map((c) => ({ key: `contact:${c.id}`, kind: "contact" as const, c })).filter((t) => !o.done.has(t.key));
  const toConnect = states.flatMap((s) => s.connect ?? []).filter((c: Li) => !o.gone.has(c.id) && !o.done.has(`connect:${c.id}`));
  const connectsLeft = Math.max(0, LIMITS.connects - states.reduce((n, s) => n + (s.connectsToday ?? 0), 0) - (o.sessionSent?.connect ?? 0));
  const connect: GoTask[] = toConnect.slice(0, connectsLeft).map((c) => ({ key: `connect:${c.id}`, kind: "connect" as const, c }));

  let emails = 0;
  const raw: { i: Item; t: Touch }[] = [];
  for (const i of items) {
    if (unwatched(i)) continue;
    for (const t of i.touches) {
      if (t.done) continue;
      if (t.ch === "email") { emails++; continue; }
      // Facebook strangers land in Message requests: the first round only, until it brings replies (the plan)
      if (!t.href || (t.ch === "facebook" && i.step > 0)) continue;
      if (!o.done.has(`send:${i.id}:${i.step}:${t.ch}`)) raw.push({ i, t });
    }
  }
  raw.sort((a, b) => PLATFORMS.indexOf(a.t.ch) - PLATFORMS.indexOf(b.t.ch) || Number(b.i.step > 0) - Number(a.i.step > 0) || a.i.name.localeCompare(b.i.name));
  const igLeft = Math.max(0, LIMITS.instagram - sent("instagram"));
  let ig = 0, igOver = 0;
  const send: GoTask[] = [];
  for (const { i, t } of raw) {
    if (t.ch === "instagram" && ig++ >= igLeft) { igOver++; continue; }
    send.push({ key: `send:${i.id}:${i.step}:${t.ch}`, kind: "send", i, t });
  }
  const checkins: GoTask[] = states.flatMap((s) => s.checkins ?? []).filter((p) => !o.gone.has(p.id))
    .map((p) => ({ key: `checkin:${p.id}`, kind: "checkin" as const, p })).filter((t) => !o.done.has(t.key));
  const prep = [...yes, ...watch, ...contact, ...connect];
  return {
    tasks: o.sendOpen ? [...prep, ...checkins, ...send] : prep,
    sendLater: o.sendOpen ? 0 : checkins.length + send.length,
    overLimit: { instagram: igOver, connects: toConnect.length - connect.length },
    emails,
  };
}

/** About how long the rest takes, from the plan's numbers: a clip 40 seconds, a message 25, a connect 15, a Loom 5 minutes. */
export function minutesLeft(tasks: GoTask[]): number {
  const secs = tasks.reduce((n, t) => n + ({ watch: 40, send: 25, connect: 15, contact: 45, ask: 45, loom: 300, page: 20, checkin: 25 } as const)[t.kind], 0);
  return Math.ceil(secs / 60);
}

/** The send block opens when they are up: 15:00 in Bali is 08:00 in Sweden and 07:00 in the UK. */
export function sendBlockOpen(now = new Date()): boolean {
  return Number(now.toLocaleString("en-GB", { hour: "2-digit", hour12: false, timeZone: "Asia/Makassar" })) >= 15;
}
