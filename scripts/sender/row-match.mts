// Who an inbox row is, from the name it shows. The inbox lists of Instagram and Messenger show a display name and nothing else (no handle, no link:
// measured on the live page, 14 Nov 2026), so a reply reaches a card only if this finds the person. Pure: tests/row-match.test.ts replays real rows.
//
// 12 Nov 2026: exact display names never matched, so replies were dropped. 14 Nov 2026, in this order:
//   1. the name their chat showed when the machine wrote to them, remembered on the card (value_plan.chat_names): "Sefer Grant Holmgren" is Brandco
//   2. a part between separators that is someone's full name: "ERIK BERG | Executive Lifestyle Coach"
//   3. any run of words in a row that is someone's full name: "Wealth Creator | Anders Falk, Jr", "Onlinecoach | Reid Anders'tröm" (the name came
//      second and only the first part was tried, so their replies were skipped as "no card for this name")
//   4. the display name written together is their Instagram handle: "Tage Östlund" = handle-f6920
//   5. a one-word name only when the card's name is that one word
// 16 Nov 2026: Messenger's row is the name and the start of the message in one line ("Traders Support Club Hi Adam, "), so the remembered chat
// name never equalled the row and Simon Pryce' reply sat unread for two days as "no card for this chat". A remembered chat name the row
// STARTS with, or that stands in it as a run of two or more words, is that person (rule 1b).
export interface RowPerson { id: string; name: string; ig?: string | null; chatNames?: Record<string, string> | null }

export const normName = (s: string) => (s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

/**
 * The row BEGINS with a chat name a card remembers (rule 1b): that person, and how many words of the row are the name (the rest is what they
 * wrote). `platform` keeps it to the names remembered for that platform. The longest name wins; two different people with the same one = nobody.
 */
export function matchStart<P extends RowPerson>(display: string, people: P[], platform?: string): { p: P; words: number } | undefined {
  const whole = normName((display ?? "").normalize("NFC"));
  if (!whole) return undefined;
  const hits: { n: string; p: P }[] = [];
  for (const p of people) for (const [pl, name] of Object.entries(p.chatNames ?? {})) {
    const n = normName(name);
    if ((!platform || pl === platform) && n.length >= 5 && (whole === n || whole.startsWith(`${n} `))) hits.push({ n, p });
  }
  hits.sort((a, b) => b.n.length - a.n.length);
  if (!hits.length || (hits.length > 1 && hits[1].n.length === hits[0].n.length && hits[1].p !== hits[0].p)) return undefined;
  return { p: hits[0].p, words: hits[0].n.split(" ").length };
}

export function matchRow<P extends RowPerson>(display: string, people: P[]): P | undefined {
  const names = new Map<string, P>(), shown = new Map<string, P>();
  for (const p of people) {
    if (p.name) names.set(normName(p.name), p);
    for (const n of Object.values(p.chatNames ?? {})) if (normName(n).length >= 3) shown.set(normName(n), p);
  }
  const raw = (display ?? "").normalize("NFC");
  const whole = normName(raw);
  if (!whole) return undefined;
  const exact = shown.get(whole);
  if (exact) return exact;
  // 1b. the row begins with a remembered chat name
  const starts = matchStart(raw, people);
  if (starts) return starts.p;
  const parts = raw.split(/\s[|·•–—-]\s|\s\||\|\s|\s\(|,/).map((x) => normName(x)).filter(Boolean);
  for (const part of parts) { const p = shown.get(part) ?? names.get(part); if (p) return p; }
  const words = whole.split(" ").filter(Boolean);
  for (let k = Math.min(words.length, 6); k >= 2; k--) for (let i = 0; i + k <= words.length; i++) { const run = words.slice(i, i + k).join(" "); const p = shown.get(run) ?? names.get(run); if (p) return p; }
  for (const part of parts) {
    const g = part.replace(/ /g, "");
    if (g.length < 7) continue;
    const p = people.find((x) => normName((x.ig ?? "").replace(/^@/, "")).replace(/ /g, "") === g);
    if (p) return p;
  }
  const one = (parts[0] ?? "").split(" ")[0] ?? "";
  const solo = one.length >= 5 ? names.get(one) : undefined;
  return solo && !normName(solo.name).includes(" ") ? solo : undefined;
}
