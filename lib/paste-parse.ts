// Turn a pasted conversation into message rows, without a model.
//
// Dominik's loop: the thread lives in LinkedIn or WhatsApp, you paste it, and from then on the
// record knows what was said. This parser is deterministic so it runs on the hosted hub; a Claude
// clean-up on the Mac worker is only asked for when it cannot read most of the lines.
//
// Formats handled:
//   WhatsApp export (iOS)      [24/10/2026, 10:15:33] Adam Bjöörn: text
//   WhatsApp export (Android)  24/10/2026, 10:15 - Adam Bjöörn: text      10/24/26, 10:15 AM - Name: text
//   LinkedIn / Instagram copy  a line that is a sender's name, an optional time line, then the body
// Continuation lines belong to the message above them.

export type PasteChannel = "whatsapp" | "linkedin_dm" | "instagram_dm";

export interface PastedMessage {
  /** ISO timestamp when the paste carried one; null when LinkedIn only said "Tuesday". */
  at: string | null;
  sender: string;
  body: string;
  direction: "inbound" | "outbound";
}

export interface ParseResult {
  messages: PastedMessage[];
  /** Lines that opened no message and continued none. */
  unparsed: number;
  total: number;
}

const WA_LINE = /^‎?\[?(\d{1,4}[./-]\d{1,2}[./-]\d{1,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?(?:\s?[APap]\.?[Mm]\.?)?)\]?\s?[-–—]?\s?([^:]{1,80}?):\s(.*)$/;
const TIME_LINE = /^(\d{1,2}:\d{2}(\s?[APap][Mm])?|today|yesterday|(mon|tues|wednes|thurs|fri|satur|sun)day|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(,\s*\d{4})?|\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(\s+\d{4})?|sent the following messages? at .*|\d{1,2}[./-]\d{1,2}[./-]\d{2,4}(,?\s+\d{1,2}:\d{2}.*)?)$/i;

function norm(s: string): string {
  return s.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** True when `line` names `person`: the full name, the name without a bracketed suffix, the first
 *  two words, or the first name alone (LinkedIn shows "Adam Bjöörn", WhatsApp the saved contact name). */
function isName(line: string, person: string): boolean {
  const l = norm(line).replace(/[:\u00a0]+$/, "");
  const p = norm(person);
  if (!l || !p || l.length > 80) return false;
  const bare = p.replace(/\s*[([].*$/, "").trim();
  const words = bare.split(" ");
  const candidates = new Set([p, bare, words.slice(0, 2).join(" "), words[0]].filter((c) => c && (c.includes(" ") || c.length >= 3)));
  return candidates.has(l);
}

function parseWaDate(d: string, t: string): string | null {
  const parts = d.split(/[./-]/).map((x) => parseInt(x, 10));
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return null;
  let y: number, m: number, day: number;
  if (String(parts[0]).length === 4 || parts[0] > 31) [y, m, day] = parts;          // 2026-10-24
  else if (parts[0] > 12) [day, m, y] = parts;                                        // 24/10/2026
  else if (parts[1] > 12) [m, day, y] = parts;                                        // 10/24/2026
  else [day, m, y] = parts;                                                           // ambiguous → day first (SE/ID)
  if (y < 100) y += 2000;
  const tm = t.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s?([APap])?/);
  if (!tm) return null;
  let h = parseInt(tm[1], 10);
  const min = parseInt(tm[2], 10), sec = tm[3] ? parseInt(tm[3], 10) : 0;
  if (tm[4]) { const pm = tm[4].toLowerCase() === "p"; if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
  const date = new Date(y, m - 1, day, h, min, sec);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function parseThread(text: string, opts: { owner: string; contact: string; channel: PasteChannel }): ParseResult {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const total = lines.filter((l) => l.trim()).length;
  const out: PastedMessage[] = [];
  let unparsed = 0;
  const dir = (sender: string): PastedMessage["direction"] => (isName(sender, opts.owner) ? "outbound" : "inbound");

  if (opts.channel === "whatsapp") {
    let cur: PastedMessage | null = null;
    for (const raw of lines) {
      const line = raw.replace(/‎/g, "");
      if (!line.trim()) continue;
      const m = line.match(WA_LINE);
      if (m) {
        cur = { at: parseWaDate(m[1], m[2]), sender: m[3].trim(), body: m[4].trim(), direction: dir(m[3]) };
        out.push(cur);
      } else if (cur) cur.body += `\n${line.trim()}`;
      else unparsed++;
    }
    return { messages: out.filter((x) => x.body), unparsed, total };
  }

  // LinkedIn / Instagram copy-paste: sender line → optional time line → body lines.
  let cur: PastedMessage | null = null;
  let expectTime = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (isName(line, opts.owner) || isName(line, opts.contact)) {
      cur = { at: null, sender: line, body: "", direction: dir(line) };
      out.push(cur);
      expectTime = true;
      continue;
    }
    if (cur && expectTime && TIME_LINE.test(line)) { expectTime = false; continue; }
    expectTime = false;
    if (cur) cur.body = cur.body ? `${cur.body}\n${line}` : line;
    else unparsed++;
  }
  return { messages: out.filter((x) => x.body), unparsed, total };
}
