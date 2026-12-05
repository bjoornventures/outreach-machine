// The colour language, written down once.
//
// WHY THIS FILE EXISTS
//
// Every component in the outreach section picked its own hex per state. Green meant "fit grade A"
// in the contact table, "done" on the timeline, "call booked" in the status chip and "the accent
// button" on a queue card — four different meanings for one colour on one screen. Amber meant
// "overdue", "waiting on them", "a job is running" and "important". The result is a dashboard you
// have to READ rather than scan, which defeats the entire purpose of having a dashboard.
//
// So colour is now a vocabulary of seven words, and each word means exactly one thing:
//
//   done     green   #34D399  finished. Sent, accepted, ticked, succeeded. Nothing left to do.
//   auto     blue    var(--ember)  in flight, by itself. A sequence running, a job working. Not yours.
//   you      amber   #F59E0B  waiting on YOU. The manual queue, a reply needing an answer.
//   waiting  grey    var(--faint)     waiting on THEM, or parked. A sent connect, a snooze, a hold.
//   failed   red     #EF4444  failed, bounced, blocked, missing a channel it needs.
//   lane     violet  #A78BFA  the HIGH-VALUE LANE. Never a status — see the note below.
//   spend    gold    #c99a4a  this costs real money (Apify credits). Only sourcing.
//
// THE ONE RULE THAT MATTERS: `lane` is not a status.
//
// `tier` (standard | high_value) is which PLAN someone is on. `score_tier` (A | B | C) is how
// good a fit they are. These were one field once, and conflating them is how a high-value contact
// got styled as a weak-fit C. Violet is reserved for the lane and is used for nothing else, so a
// violet chip can only ever mean "high value" — and the fit grade deliberately does NOT use
// green/blue/grey any more, because a grade is not a state of progress.
//
// ACCESSIBILITY: colour is never the only signal. Every tone carries a `label` word, and every
// place that paints a tone also prints that word, an icon, or a shape (dashed vs solid, hollow vs
// filled). Adam is not colour-blind; the reason is simpler — a colour with no word next to it has
// to be remembered, and a dashboard you have to remember is one you stop trusting.
//
// TWO THINGS THAT ARE NOT TONES, and deliberately so:
//
//   The brand blue also paints CHROME — a selected filter chip, a focus ring, the primary button
//   in a modal. That is not a status claim about data, it is an affordance, and keeping the two
//   apart is easy in practice: a tone is applied to a NUMBER, a CHIP or a CARD that describes
//   someone in the pipeline; chrome is applied to a control you press.
//
//   The fit grade (A/B/C) gets no tone at all — see GRADE_STYLE below for why.
//
// The class strings below are written out in full rather than composed at runtime. Tailwind scans
// source text for class names; `text-[#${hex}]` would produce a class that never gets generated.

import {
  Check, Clock, Loader2, AlertTriangle, Star, Coins, Circle,
  type LucideIcon,
} from "lucide-react";

export type Tone = "done" | "auto" | "you" | "waiting" | "failed" | "lane" | "spend" | "neutral";

export interface ToneStyle {
  /** The raw colour, for the rare inline style (progress bar widths, SVG fills). */
  hex: string;
  /** The word that must appear wherever this colour does. Colour is never the only signal. */
  label: string;
  icon: LucideIcon;
  /** Text only. */
  text: string;
  /** A small chip: tinted background + text. */
  chip: string;
  /** A card or panel: border + faint tint. */
  card: string;
  /** Border only. */
  border: string;
  /** A filled dot / bar segment. */
  dot: string;
  /** The circular node on a timeline rail: border + tint + text. */
  ring: string;
  /** A button that performs this kind of action. */
  button: string;
}

export const TONE: Record<Tone, ToneStyle> = {
  done: {
    hex: "#34D399",
    label: "done",
    icon: Check,
    text: "text-[#34D399]",
    chip: "bg-[#34D399]/15 text-[#34D399]",
    card: "border-[#34D399]/30 bg-[#34D399]/[0.06]",
    border: "border-[#34D399]/40",
    dot: "bg-[#34D399]",
    ring: "border-[#34D399] bg-[#34D399]/15 text-[#34D399]",
    button: "border border-[#34D399]/40 bg-[#34D399]/10 text-[#34D399] hover:bg-[#34D399]/20",
  },
  auto: {
    hex: "var(--ember)",
    label: "running",
    icon: Loader2,
    text: "text-[var(--ember)]",
    chip: "bg-[var(--blue)]/10 text-[var(--ember)]",
    card: "border-[var(--ember)]/30 bg-[var(--blue)]/[0.06]",
    border: "border-[var(--ember)]/40",
    dot: "bg-[var(--blue)]",
    ring: "border-[var(--ember)] bg-[var(--blue)]/15 text-[var(--ember)]",
    button: "border border-[var(--ember)]/40 bg-[var(--blue)]/10 text-[var(--ember)] hover:bg-[var(--blue)]/20",
  },
  you: {
    hex: "#F59E0B",
    label: "needs you",
    icon: Star,
    text: "text-[#F59E0B]",
    chip: "bg-[#F59E0B]/15 text-[#F59E0B]",
    card: "border-[#F59E0B]/30 bg-[#F59E0B]/[0.05]",
    border: "border-[#F59E0B]/40",
    dot: "bg-[#F59E0B]",
    ring: "border-[#F59E0B] bg-[#F59E0B]/15 text-[#F59E0B]",
    button: "border border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#F59E0B] hover:bg-[#F59E0B]/20",
  },
  waiting: {
    hex: "var(--faint)",
    label: "waiting on them",
    icon: Clock,
    text: "text-[var(--dim)]",
    chip: "bg-[var(--panel-2)] text-[var(--dim)]",
    // Flat and unlit on purpose. 743 people sitting on an unaccepted connect is not a backlog —
    // nothing Adam does moves that number. Painting a waiting room as work is what made the old
    // board read as permanently behind.
    card: "border-[var(--line)] bg-[var(--panel-2)]",
    border: "border-[var(--line)]",
    dot: "bg-[var(--line)]",
    ring: "border-dashed border-[var(--line)] bg-[var(--panel-2)] text-[var(--faint)]",
    button: "border border-[var(--line)] text-[var(--dim)] hover:border-[var(--line)] hover:text-[var(--text)]",
  },
  failed: {
    hex: "#EF4444",
    label: "failed",
    icon: AlertTriangle,
    text: "text-[#EF4444]",
    chip: "bg-[#EF4444]/10 text-[#EF4444]",
    card: "border-[#EF4444]/30 bg-[#EF4444]/[0.05]",
    border: "border-[#EF4444]/40",
    dot: "bg-[#EF4444]",
    ring: "border-[#EF4444]/50 bg-[#EF4444]/10 text-[#EF4444]",
    button: "border border-[#EF4444]/40 bg-[#EF4444]/10 text-[#EF4444] hover:bg-[#EF4444]/20",
  },
  lane: {
    hex: "#A78BFA",
    label: "high value",
    icon: Star,
    text: "text-[#A78BFA]",
    chip: "bg-[#A78BFA]/15 text-[#A78BFA]",
    card: "border-[#A78BFA]/35 bg-[#A78BFA]/[0.06]",
    border: "border-[#A78BFA]/40",
    dot: "bg-[#A78BFA]",
    ring: "border-[#A78BFA] bg-[#A78BFA]/15 text-[#A78BFA]",
    button: "border border-[#A78BFA]/40 bg-[#A78BFA]/10 text-[#A78BFA] hover:bg-[#A78BFA]/20",
  },
  spend: {
    hex: "#c99a4a",
    label: "costs credits",
    icon: Coins,
    text: "text-[#c99a4a]",
    chip: "bg-[#c99a4a]/15 text-[#c99a4a]",
    card: "border-[#c99a4a]/40 bg-[#c99a4a]/10",
    border: "border-[#c99a4a]/40",
    dot: "bg-[#c99a4a]",
    ring: "border-[#c99a4a] bg-[#c99a4a]/15 text-[#c99a4a]",
    button: "border border-[#c99a4a]/40 bg-[#c99a4a]/10 text-[#c99a4a] hover:bg-[#c99a4a]/20",
  },
  neutral: {
    hex: "#888888",
    label: "",
    icon: Circle,
    text: "text-[var(--dim)]",
    chip: "bg-[var(--panel-2)] text-[var(--dim)]",
    card: "border-[var(--line)] bg-[var(--panel-2)]",
    border: "border-[var(--line)]",
    dot: "bg-[var(--line)]",
    ring: "border-[var(--line)] bg-[var(--panel-2)] text-[var(--faint)]",
    button: "border border-[var(--line)] text-[var(--muted)] hover:border-[var(--line)] hover:text-[var(--text)]",
  },
};

/** Shorthand — `t("done").chip` reads better inline than TONE.done.chip in a ternary chain. */
export function t(tone: Tone): ToneStyle {
  return TONE[tone];
}

// ── surfaces ─────────────────────────────────────────────────────────────────
//
// The greys were already consistent across the app; they are collected here so a new component
// does not have to go hunting for "which shade of near-black is a card".

export const SURFACE = {
  page: "bg-[var(--bg)]",
  card: "border border-[var(--line)] bg-[var(--panel-2)]",
  /** A panel nested inside a card. */
  inset: "border border-[var(--line)] bg-[var(--panel-2)]",
  input: "border border-[var(--line)] bg-[var(--bg)]",
  divider: "bg-[var(--line)]",
  hairline: "border-[var(--panel-2)]",
} as const;

export const TEXT = {
  primary: "text-[var(--text)]",
  body: "text-[var(--muted)]",
  muted: "text-[var(--dim)]",
  dim: "text-[var(--faint)]",
  faint: "text-[var(--faint)]",
} as const;

// ── the two axes that keep getting confused ──────────────────────────────────

/**
 * The LANE — which plan someone is on. Violet, and violet is used for nothing else.
 *
 * A standard contact gets no colour at all: 1,400 of the 1,453 live people are standard, so
 * painting them would make the twenty that matter invisible. Absence is the signal.
 */
export function laneStyle(tier: "standard" | "high_value"): ToneStyle {
  return tier === "high_value" ? TONE.lane : TONE.neutral;
}

export const LANE_LABEL: Record<"standard" | "high_value", string> = {
  standard: "Standard",
  high_value: "High value",
};

/**
 * The FIT GRADE — A/B/C, from the scorer.
 *
 * Deliberately NOT green/blue/grey. A grade is not a state of progress, and reusing the status
 * palette for it is exactly what made green ambiguous: an "A" chip sitting next to a "done" chip
 * in the same row, both green, meaning entirely unrelated things. Grades are a contrast ramp on
 * one neutral instead — A is bright and solid, C recedes — so the letter carries the meaning and
 * the weight carries the ranking.
 */
export const GRADE_STYLE: Record<"A" | "B" | "C", string> = {
  A: "bg-[var(--line)] text-[var(--text)] font-semibold",
  B: "bg-[var(--panel-2)] text-[var(--muted)]",
  C: "bg-[var(--panel-2)] text-[var(--faint)]",
};

export function gradeStyle(grade: string | null | undefined): string {
  return GRADE_STYLE[(grade ?? "") as "A" | "B" | "C"] ?? "bg-[var(--panel-2)] text-[var(--dim)]";
}

// ── state → tone ─────────────────────────────────────────────────────────────

/**
 * A contact's status, in the vocabulary.
 *
 * `active` is amber only because an active LinkedIn/Instagram sequence has manual steps in it;
 * `replied` and `booked` are green because the outbound job on that person is DONE — the work
 * that follows is a conversation, and it lives in Replies, not here.
 */
export function statusTone(status: string): Tone {
  switch (status) {
    case "replied": case "booked": case "completed": return "done";
    case "active": return "you";
    case "scored": case "ready": case "enriching": return "auto";
    case "bounced": case "unsubscribed": return "failed";
    case "disqualified": return "waiting";
    default: return "neutral";
  }
}

export function statusStyle(status: string): string {
  // `completed` is green as a tone but should not read as a win — it means the sequence ran out.
  if (status === "completed" || status === "disqualified") return "bg-[var(--panel-2)] text-[var(--faint)]";
  return TONE[statusTone(status)].chip;
}

/**
 * A touch's state, in the vocabulary. The single mapping every rail, dot and card uses.
 *
 * Order matters: a done touch is done whatever else is true of it, and a blocked touch is a
 * waiting room even though it is technically "pending".
 */
export function touchTone(s: {
  status: string;
  eligible?: boolean;
  blocked?: boolean;
  auto?: boolean;
  started?: boolean;
}): Tone {
  if (s.status === "done") return "done";
  if (s.status === "failed") return "failed";
  if (s.status === "skipped") return "waiting";
  if (s.blocked) return "waiting";
  // An eligible AUTO touch is the machine's job, not Adam's — it must not join the amber pile.
  // That distinction is the whole reason the email group is hidden from the Do-now queue.
  if (s.eligible) return s.auto ? "auto" : "you";
  return "neutral";
}

// ── the legend ───────────────────────────────────────────────────────────────

/**
 * Rendered on the Send page. A colour language nobody was taught is just decoration; one dense
 * row costs eight lines of markup and removes every "what does grey mean again".
 */
export const LEGEND: { tone: Tone; label: string; means: string }[] = [
  { tone: "done", label: "Done", means: "sent, accepted, ticked" },
  { tone: "auto", label: "Automatic", means: "running by itself — not yours" },
  { tone: "you", label: "Needs you", means: "by hand, today" },
  { tone: "waiting", label: "Waiting", means: "on them, or parked" },
  { tone: "failed", label: "Problem", means: "bounced, blocked, missing" },
  { tone: "lane", label: "High value", means: "the lane, never a status" },
  { tone: "spend", label: "Costs money", means: "Apify credits" },
];

// ── CHROME ───────────────────────────────────────────────────────────────────
//
// The colour vocabulary above describes DATA. This block describes the FURNITURE — the sidebar,
// the tab bar, the section headings — and it exists because the two were being drawn with the same
// pen.
//
// THE ACTUAL BUG THIS FIXES: a sidebar row and a section tab were both "blue-tinted rounded pill,
// 12px, var(--ember)". Two different levels of navigation, rendered identically, on the same flat
// var(--bg) as the page content, under group labels at var(--faint) that you could not read. So there was
// no way to tell a menu from a section from a control without reading every word. That is what
// "hard to navigate" means in practice.
//
// THE RULE: each level of navigation gets its own SHAPE, not just its own colour.
//
//   sidebar row   →  filled pill + a left indicator bar     (a place you go)
//   section tab   →  underline on a raised band             (a view of where you already are)
//   control       →  bordered button, never tinted like nav (a thing you press)
//
// Shape survives what colour cannot: it still reads at a glance, it still reads for someone who is
// colour-blind, and it does not spend any of the seven status colours on furniture. Only ONE
// accent is used here — the brand blue — and it means exactly one thing: "you are here".
//
// DEPTH INSTEAD OF MORE HUES. The regions are separated by surface, not by inventing a colour per
// region: the page floor is the darkest, the sidebar sits above it, and the client block is a
// panel inset within the sidebar. That is why standing inside a client feels like a different
// place while costing zero new colours — which matters, because every hue this file spends is one
// that can no longer mean a status.

export const CHROME = {
  // ── the surface ladder ─────────────────────────────────────────────────────
  //
  // ⚠ THE LADDER HAS TO BE VISIBLE, NOT TECHNICALLY PRESENT.
  //
  // The first attempt at this went #080808 / #0D0D0D / #121212 — three steps that are genuinely
  // different numbers and, on a laptop screen in daylight, one colour. Adam's words: "it's just
  // different shades of black." A ladder you cannot see does no work at all; it only lets the
  // person who wrote it believe the structure is there.
  //
  // So the steps are now far enough apart to survive a real screen, and the sidebar is clearly
  // LIGHTER than the content it frames — the rail is furniture, the content is the subject, and
  // you should be able to tell them apart from across the desk.
  //
  //   content  var(--bg)   the floor. Darkest, because the work sits on it.
  //   chrome   var(--panel-2)   topbar + tab band. Furniture.
  //   sidebar  var(--panel-2)   the rail. The lightest large surface — it frames everything else.
  //   card     var(--panel)   a thing on the floor.
  //   border   var(--line)   visible at a glance, not a hairline you have to look for.
  //
  // Widened once already: the first pass (#0B0B0E / #17171E) still read as one colour on Adam's
  // screen. A ladder is only as good as the smallest step you can actually see.
  page: "bg-[var(--bg)]",

  // ── sidebar ────────────────────────────────────────────────────────────────
  sidebar: "bg-[var(--panel-2)] border-r border-[var(--line)]",
  sidebarHead: "border-b border-[var(--line)]",
  /** A region heading (AGENCY / the client's name / SETUP). */
  groupLabel: "text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--dim)]",
  groupRule: "border-t border-[var(--line)]",

  /** A sidebar destination, at rest. Bright enough to READ, which var(--dim) on near-black was not. */
  navRest: "text-[var(--muted)] hover:bg-[var(--panel-2)] hover:text-[var(--text)]",
  /** A sidebar destination you are standing on. Pill AND bar — see the shape rule below. */
  navActive: "bg-[var(--blue)]/[0.18] text-[var(--ember-ink)] font-medium",
  /** The 2px indicator that makes the active row unmistakable without shouting. */
  navBar: "bg-[var(--blue)]",

  // ── the client block ───────────────────────────────────────────────────────
  //
  // It is NOT a permanent widget. Adam has two accounts and thirteen prospects, so a scope-switch
  // dropdown sitting in the rail all day was a control for choosing between things that mostly do
  // not exist — furniture for a future business. The block now appears only when you are actually
  // inside a client, headed by that client's NAME, the way Alessandro's second region is headed by
  // the client he is standing in. You get in from Clients or ⌘K.
  clientRail: "border-l-2 border-[var(--ember)]/35",
  clientName: "text-[12px] font-semibold text-[var(--text)]",
  clientKind: "text-[10px] text-[var(--dim)]",
  clientPanel: "",

  // ── the section tab bar ────────────────────────────────────────────────────
  tabBar: "border-b border-[var(--line)] bg-[var(--panel-2)]",
  /** Underline, never a pill — that shape belongs to the sidebar. */
  tabRest: "text-[var(--muted)] hover:text-[var(--text)] border-b-2 border-transparent",
  tabActive: "text-[var(--text)] font-medium border-b-2 border-[var(--ember)]",
  /** Call mode: a mode you enter, not a tab you browse. Keeps the underline shape. */
  tabAccent: "text-[#F59E0B] hover:text-[#FBBF24] border-b-2 border-transparent",

  // ── page furniture ─────────────────────────────────────────────────────────
  sectionHead: "text-[11px] font-semibold uppercase tracking-[0.12em]",
  sectionRule: "w-[3px] rounded-full",
  /** A card on the content floor. Visibly a card, not a slightly different black. */
  card: "rounded-[14px] border border-[var(--line)] bg-[var(--panel)]",
} as const;

/**
 * The tone that heads each band on Today.
 *
 * Deliberately reuses the status vocabulary rather than inventing heading colours: amber already
 * means "waiting on you", so the band of things waiting on Adam is headed amber and needs no
 * explaining. A heading colour that meant something *different* from the same colour six pixels
 * below it is the exact confusion this file was written to end.
 */
export const BAND_TONE = {
  you: "you",
  progress: "auto",
  clients: "neutral",
  waiting: "waiting",
  backlog: "neutral",
} as const satisfies Record<string, Tone>;
