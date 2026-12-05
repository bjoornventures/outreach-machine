// The thread gate: before a single key is typed into a chat, the open conversation has to be THEIR conversation (11 Nov 2026).
// That day the sender typed Isak Ahl's follow-up and Grant Sharp's first message into Tradeco's chat, and Vilgot
// Owen's first message into School of Attraction's: a Facebook profile page shows chats that are already open, and a
// Messenger link that doesn't resolve shows the latest chat instead. Nothing checked whose chat it was. Adam: "You need to be
// sending the right follow-ups and right videos to the right people."
//
// Every chat send now passes four checks, in the conversation column only (the part of the page around the box, never the
// list of other chats beside it):
//   1. who: the header names them (full name, their brand, their handle) or links to their profile
//   2. fingerprint: no other prospect's page link (hub.yourbrand.example/c|v/<slug>) anywhere in the conversation
//   3. a follow-up needs our first message (their own link) in the conversation, and the last word in it must be ours
//   4. the words are in their language
// After Send, the same column is read again: a message that landed anywhere else stops every lane (STOP file).
// Pure functions: tests/thread-gate.test.ts runs them on conversations captured from the live inboxes.

export type Person = {
  id: string; name: string; company: string | null; lang: "sv" | "en";
  slug: string | null; ig: string | null; fb: string | null; li: string | null;
  ours: string[]; // every text we have written them (cadence steps, dm + email), for "was the last word ours?"
  aka?: Record<string, string> | null; // value_plan.chat_names: the name their chat shows per platform ("Tax Auction Ted" is Grant Hallgren, 19 Nov 2026)
  // the Instagram first message went WITHOUT the page link (value_plan.ig_variant "no_link_file", 20 Nov 2026): its first line is the fingerprint there
  firstWords?: string | null;
};
/** `blocks`: each message's text with the side it sits on (ours hug the right edge, theirs the left, the app's notices the middle). */
export type Pane = { url: string; head: string; text: string; hrefs: string[]; err?: string; blocks?: { t: string; side: "me" | "them" | "mid" }[] };
// badLink: hard evidence the link opens someone else's conversation (another prospect's link is in it): the channel closes now.
// unverified: the conversation can't be confirmed as theirs ("Facebook user", a page name unlike their name or brands): nothing is
// typed; three such runs and the channel closes with a note (the sender counts them).
export type Verdict = { ok: boolean; why: string; badLink?: boolean; unverified?: boolean; theyWrote?: string; theyAt?: string | null; fromBubbles?: boolean };

/** The conversation column around the chat box: the largest ancestor that holds no other text field (the chat list has a search box). */
export const paneJs = (sel: string) => `(() => {
  const vis = (e) => e.getClientRects().length > 0;
  // LinkedIn draws its chat window inside a shadow root (12 Nov 2026): the page itself first, the shadow roots only when it has no box
  const deepAll = (q) => { const out = []; const walk = (r) => { out.push(...r.querySelectorAll(q)); for (const e of r.querySelectorAll("*")) if (e.shadowRoot) walk(e.shadowRoot); }; walk(document); return out; };
  let boxes = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(vis), shadow = false;
  if (!boxes.length) { boxes = deepAll(${JSON.stringify(sel)}).filter(vis); shadow = true; }
  if (!boxes.length) return JSON.stringify({ err: "no box", url: location.href, head: "", text: "", hrefs: [] });
  let box = boxes[boxes.length - 1];
  // with several chat windows open, the one checked is the one being typed into: the focused box
  if (shadow) { let a = document.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; if (a && boxes.includes(a)) box = a; }
  const inputs = [...box.getRootNode().querySelectorAll('[contenteditable="true"], textarea, input[type="text"], input[type="search"], input:not([type]), [role="textbox"], [role="searchbox"], [role="combobox"]')].filter(vis);
  // in a shadow root (LinkedIn's chat window) the conversation is the window the box sits in: its header, its messages, its box
  const bubble = box.getRootNode() !== document ? box.closest('.msg-overlay-conversation-bubble, [role="dialog"]') : null;
  let col = bubble || box;
  // a chat window on a page ends where the wrappers have no height, or turn page-wide once it holds messages (see bubblesJs)
  const outside = (a, c) => { const r = a.getBoundingClientRect(); return r.height < 1 || (r.width > c.getBoundingClientRect().width * 2 && (c.innerText || "").length > 60); };
  if (!bubble) for (let a = box.parentElement; a && a !== document.body; a = a.parentElement) {
    if (inputs.some((i) => i !== box && !box.contains(i) && !i.contains(box) && a.contains(i))) break;
    if (outside(a, col)) break;
    col = a;
  }
  const text = col.innerText || "";
  const hrefs = [...col.querySelectorAll('a[href]')].map((a) => { try { const u = new URL(a.href); return decodeURIComponent(u.searchParams.get("u") || a.href); } catch { return a.href; } });
  const cr = col.getBoundingClientRect();
  const leaves = [...col.querySelectorAll('div[dir="auto"], span[dir="auto"]')].filter((e) => vis(e) && !box.contains(e) && !e.querySelector('div[dir="auto"], span[dir="auto"]') && (e.innerText || "").trim());
  const blocks = leaves.map((e) => { const r = e.getBoundingClientRect(); const fromLeft = r.left - cr.left, fromRight = cr.right - r.right; return { t: e.innerText.trim().slice(0, 600), y: r.top, side: Math.abs(fromLeft - fromRight) < 24 ? "mid" : (fromRight < fromLeft ? "me" : "them") }; }).sort((a, b) => a.y - b.y).slice(-60).map((b) => ({ t: b.t, side: b.side }));
  return JSON.stringify({ url: location.href, head: text.slice(0, 240), text: text.slice(-6000), hrefs: hrefs.slice(0, 80), blocks });
})()`;

export const norm = (s: string) => (s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const SLUG_RE = /bjoornventures\.com\/(?:c|v)\/([a-z0-9-]+)/g;
// invisible characters and odd hyphens a chat may put inside a long link while it draws it
const clean = (s: string) => s.normalize("NFKC").replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, "").replace(/[\u2010-\u2015\u2212]/g, "-");
export const slugsIn = (p: Pane): string[] => [...new Set([...clean(`${p.text}\n${p.head}\n${p.hrefs.join("\n")}`).matchAll(SLUG_RE)].map((m) => m[1].replace(/-+$/, "")))];
/** Another prospect's link, not a piece of their own: Instagram drew Wilmer Johnson's "handle-0eb10" as "marlon" for a moment
 *  right after Send (11 Nov 2026), and that stopped every lane for nothing. */
export const otherSlugs = (p: Person, pane: Pane): string[] =>
  slugsIn(pane).filter((x) => x.length >= 4 && x !== p.slug && !(p.slug && (p.slug.startsWith(x) || x.startsWith(p.slug))));

/** The Messenger id or username in any Facebook link we keep on a card. Groups, posts and the like are not a person. */
export function fbTarget(href: string | null | undefined): string | null {
  if (!href) return null;
  let u: URL;
  try { u = new URL(/^https?:/i.test(href) ? href : `https://${href}`); } catch { return null; }
  const parts = u.pathname.split("/").filter(Boolean);
  if (/^(www\.)?m\.me$/i.test(u.hostname)) return parts[0] ?? null;
  const host = u.hostname.replace(/^(www|m|web|business)\./, "");
  if (!/(^|\.)facebook\.com$/.test(host)) return null;
  if (parts[0] === "messages" && parts[1] === "t" && parts[2]) return parts[2];
  if (parts[0] === "profile.php") return u.searchParams.get("id");
  if (parts[0] === "people" && parts[2] && /^\d+$/.test(parts[2])) return parts[2];
  if (parts[0] === "pages" && /^\d+$/.test(parts[parts.length - 1] ?? "")) return parts[parts.length - 1];
  // facebook.com/p/Some-Coach-Page-61554670103912/: a profile without a username, the number is its id (12 Nov 2026)
  if (parts[0] === "p" && parts[1]?.match(/-(\d{6,})$/)) return parts[1].match(/-(\d{6,})$/)![1];
  if (["groups", "events", "watch", "reel", "reels", "photo", "photo.php", "story.php", "share", "hashtag", "p", "permalink.php", "login", "home.php"].includes(parts[0] ?? "")) return null;
  if (!parts[0]) return null;
  const withId = parts[0].match(/-(\d{6,})$/); // facebook.com/Some-Page-173926439913747
  return withId ? withId[1] : parts[0];
}
/** Their own conversation page. Never a profile page: chats left open there belong to other people. */
export const fbMessagesUrl = (href: string | null | undefined): string | null => { const t = fbTarget(href); return t ? `https://www.facebook.com/messages/t/${t}/` : null; };

const LEGAL = new Set(["ltd", "llc", "inc", "ab", "aps", "as", "gmbh", "co", "corp", "company", "group", "the", "international", "limited", "holding", "holdings", "pty", "plc", "bv"]);
function brandPhrases(company: string | null): string[] {
  if (!company) return [];
  // "The Roofing Academy (Brothers Consulting Group, Inc.) / Elite Roofing & Solar": every brand on its own
  const inner = [...company.matchAll(/\(([^)]+)\)/g)].map((m) => m[1]);
  return [company.replace(/\([^)]*\)/g, " "), ...inner]
    .flatMap((s) => s.split(/\s*[/|·,;]\s*|\s+[-–—]\s+/))
    .map((s) => norm(s).split(" ").filter((w) => w && !LEGAL.has(w)).join(" "))
    .filter((s) => s.replace(/ /g, "").length >= 5);
}
/** What their conversation header can say: their full name, their brand, their handle on this platform. */
export function identityTokens(p: Person, ch: string): string[] {
  const t = new Set<string>();
  const full = norm(p.name.replace(/\(.*?\)/g, " "));
  if (full.split(" ").length >= 2) t.add(full);
  for (const b of brandPhrases(p.company)) t.add(b);
  if (ch === "instagram" && p.ig) t.add(norm(p.ig.replace(/^@/, "")));
  // the chat name for THIS platform, set on the card by the machine after a send or by hand after a check: never another platform's name
  if (p.aka?.[ch]) t.add(norm(p.aka[ch]));
  // never the Facebook username: a card pointing at facebook.com/zoom would then "match" Zoom's own chat
  return [...t].filter((x) => x.replace(/ /g, "").length >= 5);
}
function linksToThem(p: Person, ch: string, hrefs: string[]): boolean {
  const low = hrefs.map((h) => h.toLowerCase());
  if (ch === "instagram" && p.ig) { const h = p.ig.replace(/^@/, "").toLowerCase(); return low.some((x) => new RegExp(`instagram\\.com/${h.replace(/[.]/g, "\\.")}/?(\\?|$)`).test(x)); }
  if (ch === "linkedin" && p.li) { const s = p.li.replace(/\/+$/, "").split("/in/")[1]?.toLowerCase(); return !!s && low.some((x) => x.includes(`/in/${s}`)); }
  return false;
}
/**
 * The conversation's own title, read off the header ("Conversation with Brandco" / the first line that is not that). A one-word name
 * ("Brandco") proves nothing by being somewhere in the header, but a title that IS the name does; a page titled with the first words of
 * their company does too ("Conscious Breathing" for Conscious Breathing Institute Sweden AB). 12 Nov 2026: both were held back.
 */
function titleIsThem(p: Person, pane: Pane): boolean {
  const lines = pane.head.split("\n").map((l) => l.trim()).filter(Boolean);
  const titles = [...lines.map((l) => l.match(/^conversation with (.+)$/i)?.[1]).filter((x): x is string => !!x), lines.find((l) => !/^conversation with/i.test(l)) ?? ""]
    .map((t) => norm(t)).filter(Boolean);
  const name = norm(p.name.replace(/\(.*?\)/g, " "));
  if (!name.includes(" ") && name.length >= 5 && titles.includes(name)) return true;
  return brandPhrases(p.company).some((b) => titles.some((t) => t.split(" ").length >= 2 && t.length >= 10 && (b === t || b.startsWith(`${t} `))));
}
export function isThem(p: Person, ch: string, pane: Pane): boolean {
  const head = ` ${norm(pane.head)} `;
  return identityTokens(p, ch).some((tok) => head.includes(` ${tok} `)) || linksToThem(p, ch, pane.hrefs) || titleIsThem(p, pane);
}

// lines that are the app talking, not a person: time stamps, "Seen", composer labels, link previews, our own domain
const DAY = "(mon|tue|wed|thu|fri|sat|sun)(day|sday|nesday|rsday|urday)?|today|yesterday|idag|igår|mån|tis|ons|tors?|fre|lör|sön";
const NOISE: RegExp[] = [
  /^\s*$/,
  /^(you sent|you:|seen|seen by .*|seen \d+\s*\w+ ago|delivered|sent|sent \d+\s*\w+ ago|new messages?|message\.\.\.|aa|compose|loading\.\.\.|active now|active \d+\s*\w+ ago|view profile|unread message:?|messages|·|send|open send options|press enter to send|write a message…?|meddelande\.\.\.)$/i,
  /^(enter,|write to |conversation with |conversation titled |attach |open (gif|emoji) |maximize |minimize |close your conversation )/i,
  new RegExp(`^(${DAY})( \\d{1,2}[:.]\\d{2}( ?(am|pm))?)?$`, "i"),
  /^\d{1,2}[:.]\d{2}( ?(am|pm))?$/i,
  /^\d{1,2} (jan|feb|mar|apr|may|maj|jun|jul|aug|sep|oct|okt|nov|dec)\w* (\d{4})?.*$/i,
  /^(for|till) .{1,60} · bjoorn ventures$/i,
  /^app\.bjoornventures\.com$/i,
  /· instagram$/i,
  /people follow this/i,
  /^you('re| are) not friends on facebook/i,
  /^when you send a message, .* will see your public info\.?$/i,
];
const isNoise = (line: string) => NOISE.some((r) => r.test(line.trim()));
/** The last line a person wrote in the conversation (theirs or ours), with the app's own labels taken out. */
export function lastWords(text: string): string {
  const lines = text.split("\n").map((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) if (!isNoise(lines[i])) return lines[i];
  return "";
}
/** Facebook labels every message: "Message sent 16:31 by You: …" / "… by Ecomverse". The last label says who wrote last. */
export function fbLastAuthor(text: string): string | null {
  const all = [...text.matchAll(/Message sent [^\n]*? by ([^:\n]+?)(?::|\n|$)/g)];
  return all.length ? all[all.length - 1][1].trim() : null;
}
/**
 * LinkedIn heads every group of messages with the sender's name, and draws both sides on the left: the last name heading says who wrote last.
 * "me" = Adam's name comes after theirs. 15-16 Nov 2026: Cole Lowe's follow-up 2 after the Loom was held three runs in a row as
 * `they wrote last: "cal.com"`: the last line in the chat was the caption of the link preview under OUR follow-up 1. And Reid Pike's
 * last follow-up was held by Adam's own hand-typed answer. Whatever stands under Adam's heading is ours.
 */
/** Is this line the heading LinkedIn puts over one sender's messages? Three shapes seen live: the bare name; the name, their headline and
 *  the time on ONE line ("Adam Bjöörn  (Social media expert)  8:20 PM", 17 Nov 2026: with only the bare name known, Cole Lowe's chat, in
 *  which he never wrote a word, read as "they wrote last" for three days and held his follow-up after the Loom); and the screen reader's
 *  "X sent the following messages at 8:20 PM". */
export function liHeading(line: string, name: string): boolean {
  const l = norm(line), who = norm(name);
  if (!who || !l) return false;
  if (l === who) return true;
  if (!l.startsWith(`${who} `)) return false;
  return /\d{1,2}[:.]\d{2}(\s*[ap]\.?m\.?)?$/i.test(line.trim()) || /sent the following messages? at|skickade följande meddelanden?/i.test(line);
}
const liMine = (l: string) => norm(l) === "you" || liHeading(l, "Adam Bjöörn");
export function liLastAuthor(p: { name: string }, text: string): "me" | "them" | null {
  const lines = text.split("\n").map((l) => l.trim());
  const mine = lines.reduce((k, l, i) => (liMine(l) ? i : k), -1);
  const them = lines.reduce((k, l, i) => (liHeading(l, p.name) ? i : k), -1);
  if (mine < 0 && them < 0) return null;
  return mine > them ? "me" : "them";
}
const AUTO_REPLY = /thanks? (you )?for (contacting|reaching out|your message|getting in touch)|tack för (att du (kontakta|hörde)|ditt meddelande)|we('ve| have) received your message|vi har (fått|tagit emot) ditt meddelande|auto-?reply|get back to you (soon|as soon|shortly)|återkommer (så snart|inom)|out of (the )?office/i;
const ours = (p: Person, line: string, body: string) => {
  if (/bjoornventures\.com/i.test(line)) return true;
  const l = norm(line);
  if (l.length < 2) return true;
  return [body, ...p.ours].some((t) => norm(t).includes(l));
};

export function langOfText(s: string): "sv" | "en" | null {
  const t = ` ${(s ?? "").toLowerCase().replace(/[^a-zåäö0-9]+/g, " ")} `;
  const sv = ((s ?? "").match(/[åäö]/gi) ?? []).length + (t.match(/ (och|jag|det|att|du|har|inte|för|som|den|vill|din|ditt|är|på|med|till|kan|så|från|hej|tack|sista|meddelandet|genomgången|videon) /g) ?? []).length;
  const en = (t.match(/ (the|and|you|your|have|just|made|for|want|send|it|of|to|how|where|fix|hey|last|message|from|me|this|that|is|video|breakdown) /g) ?? []).length;
  if (sv >= 3 && sv > en * 1.5) return "sv";
  if (en >= 3 && en > sv * 1.5) return "en";
  return null;
}

// ── who wrote last, by where the bubble sits (11 Nov 2026) ─────────────────────────────────────────────────────────────
// Text matching against our templates misread Adam's own hand-typed answers (Tage Vik, Robin Pryce), our after-Loom follow-ups
// (Rhys Norberg), link-preview captions (Rhys Pryce) and Instagram's own notices (Tage Ekström) as replies. A chat draws THEIR
// bubbles from the left edge and OURS against the right edge; time labels span the middle. That is what decides now.
export type Bubble = { kind: "in" | "out" | "time" | "center"; text: string; y: number };
export type Bubbles = { url: string; head: string; items: Bubble[]; err?: string };
export const bubblesJs = (sel: string) => `(() => {
  const vis = (e) => e.getClientRects().length > 0;
  const box = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(vis).pop();
  if (!box) return JSON.stringify({ err: "no box", url: location.href, head: "", items: [] });
  const inputs = [...document.querySelectorAll('[contenteditable="true"], textarea, input, [role="textbox"], [role="searchbox"], [role="combobox"]')].filter(vis);
  // the conversation column: up from the box until another input, or until the chat window ends (12 Nov 2026: Instagram's chat window
  // on a profile page, 360 px wide, sits in page-wide zero-height wrappers, so every bubble, theirs too, read as ours): a wrapper with
  // no height, or one more than twice as wide once the column already holds messages, is the page around the window
  const outside = (a, col) => { const r = a.getBoundingClientRect(); return r.height < 1 || (r.width > col.getBoundingClientRect().width * 2 && (col.innerText || "").length > 60); };
  let col = box; for (let a = box.parentElement; a && a !== document.body; a = a.parentElement) { if (inputs.some((i) => i !== box && !box.contains(i) && !i.contains(box) && a.contains(i))) break; if (outside(a, col)) break; col = a; }
  const cr = col.getBoundingClientRect(); const boxTop = box.getBoundingClientRect().top;
  // a message is a run of text with inline bits in it (an emoji, a link, a line break): taken whole. 12 Nov 2026: only elements without
  // children were read, so "… on the marketing side 🙌" (the emoji is an element) and our own multi-line first message were invisible
  const INLINE = "span,a,img,br,b,i,em,strong,u,s,small,mark,abbr,code,sub,sup,wbr,font,time";
  const notInline = ":scope *:not(" + INLINE.split(",").join("):not(") + ")";
  const ownText = (e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  const textOf = (e) => { let s = ""; for (const n of e.childNodes) { if (n.nodeType === 3) s += n.textContent; else if (n.nodeType === 1) { s += n.tagName === "BR" ? "\\n" : n.tagName === "IMG" ? (n.getAttribute("alt") || "") : textOf(n); } } return s; };
  const items = [], taken = [];
  for (const e of col.querySelectorAll('*')) {
    if (!vis(e) || taken.some((t) => t.contains(e))) continue;
    const media = /^(IMG|VIDEO|AUDIO)$/.test(e.tagName) && e.getBoundingClientRect().width > 60;
    const block = !media && ownText(e) && !e.querySelector(notInline);
    if (!media && !block && !(e.children.length === 0 && (e.innerText || "").trim())) continue;
    const r = e.getBoundingClientRect();
    if (r.top < cr.top + 70 || r.top >= boxTop - 4 || r.width < 4) continue;
    if (block) taken.push(e);
    const l = (r.left - cr.left) / cr.width, g = (cr.right - r.right) / cr.width;
    // in a narrow chat window (360 px on a profile page) their avatar column alone is 17 %: clearly nearer the left edge counts too
    const kind = l < 0.04 && g < 0.04 ? "time" : (l < 0.16 && g > 0.18) || l < g - 0.15 ? "in" : (g < 0.12 && l > 0.18) || g < l - 0.15 ? "out" : "center";
    const text = media ? "[" + (e.tagName === "AUDIO" ? "voice message" : e.tagName === "VIDEO" ? "video" : "image") + "]" : block ? textOf(e).replace(/[ \\t]*\\n[ \\t]*/g, "\\n").trim() : e.innerText.trim();
    // Facebook's screen-reader line under every message ("Enter, Message sent Monday 7:50pm by You: …") repeats it: not a bubble
    if (/^[\\s\\u200b-\\u200f\\u2066-\\u2069]*(enter,?\\s+)?message\\s+sent\\b/i.test(text)) continue;
    if (text) items.push({ kind, text: text.slice(0, 1200), y: Math.round(r.top - cr.top) });
  }
  return JSON.stringify({ url: location.href, head: (col.innerText || "").slice(0, 240), items });
})()`;

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const SV_DAYS: Record<string, string> = { sön: "sun", mån: "mon", tis: "tue", ons: "wed", tor: "thu", fre: "fri", lör: "sat" };
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const SV_MONTHS: Record<string, string> = { maj: "may", okt: "oct" };
/** A chat's time label ("Mon 19:39", "Yesterday 08:10", "21:45", "Nov 3, 2026, 10:00 AM", "3 nov. 2026 10:00") → ISO, read as Bali time. */
export function labelTime(label: string, now = new Date()): string | null {
  const t = label.trim().toLowerCase().replace(/\./g, "");
  const hm = t.match(/(\d{1,2}):(\d{2})\s*(am|pm)?/);
  if (!hm) return null;
  let h = Number(hm[1]); const m = Number(hm[2]);
  if (hm[3] === "pm" && h < 12) h += 12; if (hm[3] === "am" && h === 12) h = 0;
  // Bali (UTC+8) calendar date of "now"
  const bali = new Date(now.getTime() + 8 * 3600_000);
  let y = bali.getUTCFullYear(), mo = bali.getUTCMonth(), d = bali.getUTCDate();
  const wd = t.match(/^(sun|mon|tue|wed|thu|fri|sat|sön|mån|tis|ons|tor|fre|lör)/);
  const md = t.match(/\b(\d{1,2})\s+([a-zåäö]{3})[a-z]*\.?(?:\s+(\d{4}))?/) ?? null;
  const dm = t.match(/\b([a-z]{3})[a-z]*\s+(\d{1,2}),?(?:\s+(\d{4}))?/) ?? null;
  if (/^(yesterday|igår)/.test(t)) { const x = new Date(Date.UTC(y, mo, d - 1)); y = x.getUTCFullYear(); mo = x.getUTCMonth(); d = x.getUTCDate(); }
  else if (wd) {
    const want = WEEKDAYS.indexOf(SV_DAYS[wd[1]] ?? wd[1]);
    const today = new Date(Date.UTC(y, mo, d)).getUTCDay();
    const back = (today - want + 7) % 7;
    const x = new Date(Date.UTC(y, mo, d - back)); y = x.getUTCFullYear(); mo = x.getUTCMonth(); d = x.getUTCDate();
  } else if (md && (MONTHS.includes(SV_MONTHS[md[2]] ?? md[2]))) { d = Number(md[1]); mo = MONTHS.indexOf(SV_MONTHS[md[2]] ?? md[2]); if (md[3]) y = Number(md[3]); }
  else if (dm && MONTHS.includes(dm[1])) { mo = MONTHS.indexOf(dm[1]); d = Number(dm[2]); if (dm[3]) y = Number(dm[3]); }
  let iso = new Date(Date.UTC(y, mo, d, h - 8, m)).toISOString();
  // a bare "21:45" read at 01:20 is last night's
  if (Date.parse(iso) > now.getTime() + 60_000 && !wd && !md && !dm) iso = new Date(Date.parse(iso) - 86_400_000).toISOString();
  return Date.parse(iso) > now.getTime() + 60_000 ? null : iso;
}

const SYSTEM_LINE = /^(seen|sett|delivered|levererat|sent|active|aktiv|this account can't receive|you can't reply|du kan inte svara|message request|meddelandeförfrågan|unsent a message|tog tillbaka|liked a message|reacted|reagerade)/i;
/** Their words after our last bubble, with the time label above them; null when ours is the last bubble (or nothing readable). */
export function lastInbound(b: Bubbles, now = new Date()): { text: string; at: string | null } | null {
  const items = b.items.filter((i) => !SYSTEM_LINE.test(i.text) && !/^(for|till) .{1,60} · bjoorn ventures$/i.test(i.text) && !/^app\.bjoornventures\.com$/i.test(i.text));
  let k = items.length - 1;
  while (k >= 0 && (items[k].kind === "time" || items[k].kind === "center")) k--;
  if (k < 0 || items[k].kind !== "in") return null;
  // everything they wrote since our last bubble, across the time labels between their messages (12 Nov 2026: Grant Sharp's soft no and
  // his question came as two messages with a time between them, and only the question reached the card)
  // a time label: full width on Instagram, a short centred line on Facebook ("Mon 7:50 PM", "10:04")
  const isLabel = (i: Bubble) => i.kind === "time" || (i.kind === "center" && i.text.length <= 32 && /\d{1,2}[:.]\d{2}/.test(i.text) && labelTime(i.text, now) !== null);
  const run: string[] = [];
  let lastLabel: string | null = null;
  while (k >= 0 && items[k].kind !== "out") {
    if (items[k].kind === "in") run.unshift(items[k].text);
    else if (isLabel(items[k]) && !lastLabel && run.length) lastLabel = items[k].text;
    k--;
  }
  // when they last wrote: the label above their newest message, else the one above the run
  let at: string | null = lastLabel ? labelTime(lastLabel, now) : null;
  if (!at) for (let j = k; j >= 0; j--) { if (items[j].kind === "out") continue; if (isLabel(items[j])) { at = labelTime(items[j].text, now); break; } }
  // the label sits above the first of their bubbles in that group: look between our last bubble and their run too
  if (!at) for (let j = items.length - 1; j >= 0; j--) if (isLabel(items[j])) { at = labelTime(items[j].text, now); break; }
  // a page's instant reply is the page, not the person (12 Nov 2026: Mattias Moss's Facebook page answered "Hej, tack för att du kontaktat
  // oss. Vi har fått ditt meddelande …" and it came to Adam as Mattias writing); only the strict phrases, so "thanks for reaching out, send it!" stays
  const said = run.filter((t) => !PAGE_AUTO_REPLY.test(t));
  if (!said.length) return null;
  return { text: said.join("\n").slice(0, 1500), at };
}
/** What only a page's or a mailbox's automatic answer says. */
export const PAGE_AUTO_REPLY = /we('ve| have) received your message|vi har (fått|tagit emot) ditt meddelande|tack för att du (har )?kontakta(t|r) oss|thanks? (you )?for (contacting|messaging) us|auto-?reply|automatiskt svar|out of (the )?office|instant reply/i;
/** Is the conversation surely theirs, judged on the header text? */
export const bubblesAreThem = (p: Person, ch: string, b: Bubbles) => !b.err && isThem(p, ch, { url: b.url, head: b.head, text: b.head, hrefs: [] });

/** What they wrote after our last message, if they wrote last: every line of it, oldest first. null when our words are last or the
 *  conversation is not surely theirs. Robin Pryce, 11 Nov 2026: his question sat two days under newer chats, unseen. */
/**
 * Who wrote the last message, read from where it sits rather than from its words. 12 Nov 2026: a text-only read took Adam's own typed
 * messages (his questions to Tage Vik, his answer to Robin Pryce), our page's link card ("För Rhys · Bjoorn Ventures") and
 * Instagram's "This account can't receive your message" for their replies, and told him "X wrote" five times in one sweep.
 * null when the pane gave no blocks (an older page layout): the callers fall back to the words.
 */
export function lastSide(pane: Pane): "me" | "them" | null {
  const bs = (pane.blocks ?? []).filter((b) => b.side !== "mid" && !isNoise(b.t));
  return bs.length ? (bs[bs.length - 1].side as "me" | "them") : null;
}

export function theirLastMessage(p: Person, ch: string, pane: Pane, body = ""): string | null {
  if (pane.err || !isThem(p, ch, pane)) return null;
  if (ch === "facebook") { const a = fbLastAuthor(pane.text); if (a === "You") return null; }
  if (pane.blocks?.length) {
    const bs = pane.blocks.filter((b) => b.side !== "mid" && !isNoise(b.t));
    if (bs.length) {
      if (bs[bs.length - 1].side === "me") return null;
      const theirs: string[] = [];
      for (let i = bs.length - 1; i >= 0 && bs[i].side === "them" && theirs.length < 8; i--) theirs.unshift(bs[i].t);
      const said = theirs.join("\n").trim();
      return said && !AUTO_REPLY.test(said) && !ours(p, said, body) ? said.slice(0, 600) : null;
    }
  }
  const lines = pane.text.split("\n").map((l) => l.trim());
  // LinkedIn heads every group of messages with the sender's name: Adam's name after theirs means he wrote last (12 Nov 2026: his
  // hand-typed "Varsågod Reid, …" read as Reid's words and held every LinkedIn follow-up back)
  if (ch === "linkedin") {
    if (liLastAuthor(p, pane.text) === "me") return null;
  }
  const theirs: string[] = [];
  for (let i = lines.length - 1; i >= 0 && theirs.length < 8; i--) {
    const l = lines[i];
    if (isNoise(l)) continue;
    if (/^(you sent|you:)/i.test(l) || ours(p, l, body)) break;
    theirs.unshift(l);
  }
  const text = theirs.join("\n").trim();
  return text && !AUTO_REPLY.test(text) ? text.slice(0, 600) : null;
}

/** Before typing. A wrong link (someone else's conversation) is `badLink`: the channel closes on the card; nothing else stops. */
export function checkBefore(p: Person, ch: string, step: number, body: string, pane: Pane, lastIn?: { text: string; at: string | null } | null): Verdict {
  const said = langOfText(body);
  if (said && said !== p.lang) return { ok: false, why: `words are ${said === "sv" ? "Swedish" : "English"}, ${p.name} is ${p.lang === "sv" ? "Swedish" : "English"}` };
  if (ch === "email") return { ok: true, why: "email (recipient checked in the compose)" };
  if (pane.err) return { ok: false, why: `no chat box (${pane.err})` };
  // From 23 Nov 2026 a FIRST message to someone with no chat yet opens, after the end-to-end "Continue", as Messenger's new-message page
  // (/messages/new?initial_e2ee_toggle_position=true) with them already chosen as the recipient: Arvid Ahl and Reid Björk were
  // stopped here. Allowed only for a first message and only when the recipient line under "Messages" is exactly their name.
  const fbNewToThem = ch === "facebook" && step === 0 && /facebook\.com\/messages\/new\b/.test(pane.url)
    && norm(pane.head.split("\n").map((l) => l.trim()).filter((l) => l && !/^messages$/i.test(l))[0] ?? "") === norm(p.name);
  if (ch === "facebook" && !fbNewToThem && !/facebook\.com\/messages\/(e2ee\/)?t\//.test(pane.url)) return { ok: false, why: `Facebook outside a conversation page (${pane.url.slice(0, 80)})` };
  const others = otherSlugs(p, pane);
  if (others.length) return { ok: false, badLink: true, why: `this conversation holds another prospect's link (${others.join(", ")})` };
  if (!isThem(p, ch, pane)) return { ok: false, unverified: true, why: `the open conversation is "${pane.head.split("\n").find((l) => l.trim() && !/^conversation with/i.test(l))?.slice(0, 60) ?? "?"}", not ${p.name}` };
  // 1000+: a message sent BECAUSE of them (an answer to what they wrote, the breakdown after their yes, a call reminder): their chat is
  // enough, and them having written last is expected, not a stop (12 Nov 2026)
  if (step >= 1 && step < 1000) {
    // after the Loom they are warm and Adam may have written them by hand: their chat (checked above) is enough
    // the Instagram test without the link (20 Nov 2026): no slug in that chat by design, so the first message's own first line stands in for it
    const firstHere = ch === "instagram" && !!p.firstWords && norm(pane.text).includes(norm(p.firstWords).slice(0, 40));
    if (step < 100 && p.slug && !firstHere && !slugsIn(pane).some((x) => x === p.slug || p.slug!.startsWith(x) || x.startsWith(p.slug!))) return { ok: false, why: "a follow-up, but our first message to them is not in this conversation" };
    // who wrote last, by where the bubbles sit (11 Nov 2026): our own hand-typed answers no longer read as theirs
    if (lastIn !== undefined) {
      if (lastIn && !AUTO_REPLY.test(lastIn.text)) return { ok: false, theyWrote: lastIn.text.slice(0, 600), theyAt: lastIn.at, fromBubbles: true, why: `they wrote last: "${lastIn.text.slice(0, 80)}"` };
      return { ok: true, why: "their conversation, our words last" };
    }
    // LinkedIn says who wrote each group: under Adam's name it is ours, whatever the last line reads (a link preview's "cal.com", his own typed answer)
    if (ch === "linkedin" && liLastAuthor(p, pane.text) === "me") return { ok: true, why: "their conversation, our words last (under Adam's name)" };
    const author = ch === "facebook" ? fbLastAuthor(pane.text) : null;
    const last = lastWords(pane.text);
    const side = ch === "linkedin" ? null : lastSide(pane);   // LinkedIn draws both sides on the left
    const theirs = side ? side === "them" : (author !== null && author !== "You") || !ours(p, last, body);
    if (theirs && !AUTO_REPLY.test(last)) return { ok: false, theyWrote: last.slice(0, 160), why: `they wrote last: "${last.slice(0, 80)}"` };
  }
  return { ok: true, why: "their conversation" };
}

/** After Send: the words are in THEIR conversation. `wrongThread` stops every lane. */
export function checkAfter(p: Person, ch: string, body: string, pane: Pane): { ok: boolean; wrongThread: boolean; why: string } {
  if (ch === "email") return { ok: true, wrongThread: false, why: "email" };
  const first = norm(body.split("\n").find((l) => l.trim()) ?? "").slice(0, 40);
  const landed = !!first && norm(pane.text).includes(first);
  const others = otherSlugs(p, pane);
  const them = isThem(p, ch, pane);
  if (landed && (!them || others.length)) return { ok: false, wrongThread: true, why: `the words landed in a conversation that is not ${p.name}'s${others.length ? ` (holds ${others.join(", ")})` : ""}` };
  if (!landed) return { ok: false, wrongThread: false, why: "words not seen in the conversation after Send" };
  return { ok: true, wrongThread: false, why: "landed in their conversation" };
}

/**
 * No chat box, and it is the browser's doing, not the person's: the platform's login page, a profile seen from outside ("Log in Sign up"
 * where the chat should be), or a page that never loaded. `where` is "location.href | document.title", `seen` the first words on the page,
 * as the sender logs them. 18 Nov 2026: the machine moved into T3 Code's browser, Facebook was logged out there and new tabs opened
 * Instagram logged out, and each miss was counted against the person (Reid Anders'tröm and Patrik Pike Lundgren were one run from
 * having Facebook taken off their cards). A miss with a fault here is never theirs.
 */
export const LOGIN_PAGE = /login\.php|\/accounts\/login|\/login\/|\/checkpoint\/|\/challenge\/|accounts\.google\.com\/(signin|v3\/signin)|\/uas\/login|\/authwall/i;
export function browserFault(where: string | null | undefined, seen: string | null | undefined): "login page" | "page did not load" | null {
  const url = (where ?? "").split(" | ")[0].trim(), text = (seen ?? "").trim();
  if (LOGIN_PAGE.test(url) || /^(Log in Sign up|Logga in Registrera dig)\b/i.test(text) || /(^|\|)\s*Log in Sign up\b/i.test(text)) return "login page";
  if (!url || /^(chrome-error:|about:blank|chrome:\/\/)/i.test(url)) return "page did not load";
  return null;
}
