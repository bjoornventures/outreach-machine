// Can this company actually pay? One module, one answer, both lanes.
//
// THE PROBLEM. lib/brand-registry.ts has held a real affordability test since 2026-08-17 — filed
// Allabolag accounts against a band Adam agreed (10–200 MSEK revenue, 5–100 employees) — and it ran
// in exactly two sourcing engines, `brands` and `registry`. Measured 2026-09-08: of 3,334 contacts,
// ELEVEN carried a revenue figure, and of the 495 people who had been emailed, ZERO did. Everywhere
// else "can they afford 25–50k/mån" was a language model's impression of a job title or a homepage:
// `buying_power` is 24 of the 100 points in the service rubric and it was scored from a headline.
//
// So the gate existed and the pipeline it was built for never used it. This module makes the lookup
// available to every Swedish contact, not just brands.
//
// WHY IT COSTS ALMOST NOTHING TO TURN ON. lookupCompany() is cached in `registry_cache` by
// normalised name (migration 0021) and caches MISSES as well as hits, so a company is paid for once
// ever — across a re-score, across several people at the same employer, across both lanes. The
// marginal cost of adding it here is one Apify search per *new* Swedish company.
//
// ⚠ SWEDEN ONLY. Allabolag is the Swedish registry; there is no equivalent behind this lookup for
// the English cohort. A non-Swedish contact is `unknown`, permanently, and must never be treated as
// a rejection — see the state table below.
//
// ⚠ THE TWO LANES WANT OPPOSITE THINGS FROM THIS, AND THAT IS DELIBERATE.
//
//   LINKEDIN spends a hard daily budget of 8–25 profile loads (lib/limits.ts) and has been
//   restricted six times. A slot spent on a company that cannot pay is the whole day's outreach
//   wasted, so `rejected` is a HARD gate there and `confirmed` is ranked above `unknown`.
//
//   EMAIL has no such budget. Its cost per send is a fraction of a cent and its constraint is
//   volume, not scarcity. Blocking an email on "we could not find filed accounts" would delete the
//   entire English cohort and every Swedish company too young to have filed — for no saving. So
//   nothing in the email lane gates on this: affordability informs the SCORE (lib/brand-scoring.ts
//   already reads `registry.revenue_ksek` and outranks the model with it) and nothing else.

import { lookupCompany, BAND, type RegistryRecord } from "@/lib/brand-registry";
import { updateContact } from "@/lib/contacts";
import type { Contact } from "@/lib/types";

/**
 * What we know about a company's ability to pay.
 *
 *   confirmed — filed accounts, inside the band. The only state backed by evidence.
 *   rejected  — filed accounts, OUTSIDE the band. Also evidence: too small to have a budget line,
 *               or big enough to have an agency of record and a procurement process.
 *   unknown   — no Swedish record, no name match, not Swedish, or never looked up. NOT a verdict.
 */
export type AffordabilityState = "confirmed" | "rejected" | "unknown";

export interface Affordability {
  state: AffordabilityState;
  /** Human-readable, in the words the board should show. Null when confirmed. */
  reason: string | null;
  revenue_ksek: number | null;
  employees: number | null;
  orgnr: string | null;
  /** Allabolag's own verdict label, kept so a state can be traced back to its lookup. */
  lookup: "qualified" | "rejected" | "no_match" | "unverified" | "skipped";
  at: string;
}

const UNKNOWN = (reason: string, lookup: Affordability["lookup"] = "skipped"): Affordability => ({
  state: "unknown", reason, revenue_ksek: null, employees: null, orgnr: null, lookup,
  at: new Date().toISOString(),
});

/** Read a stored affordability back off a contact. Mirrors storedQualification() in lib/qualify.ts. */
export function storedAffordability(c: Pick<Contact, "raw">): Affordability | null {
  const raw = (c.raw ?? {}) as Record<string, unknown>;
  const a = raw.affordability;
  return a && typeof a === "object" ? (a as Affordability) : null;
}

/**
 * The affordability of a contact we already hold, without going to the network.
 *
 * Falls back to `contacts.registry` when there is no stored affordability: the brand lane has been
 * writing a RegistryRecord to that column since August (lib/brand-source.ts), and those 11 contacts
 * are real filed accounts that would otherwise read as `unknown` and be re-looked-up.
 */
export function affordabilityOf(c: Pick<Contact, "raw" | "registry">): Affordability {
  const stored = storedAffordability(c);
  if (stored) return stored;

  const reg = (c.registry ?? null) as RegistryRecord | null;
  if (reg && typeof reg.revenue_ksek === "number" && typeof reg.employees === "number") {
    return fromRecord(reg, "qualified");
  }
  return UNKNOWN("not looked up yet");
}

/**
 * Turn a filed-accounts record into a verdict against the band.
 *
 * ⚠ A MISSING FIELD IS NOT A REJECTION — IT IS A MISSING FIELD.
 *
 * This used to require BOTH numbers to be present and inside the band, so any filing that did not
 * report headcount came back `rejected` with "filed accounts are incomplete", and the connect gate
 * threw the company out. Allabolag leaves `employees` null routinely (holding companies, publ
 * structures, anything filing a short-form annual report). Company 80CA — 55 MSEK filed in
 * Stockholm, dead centre of Adam's band — was refused on 2026-09-09 for having no headcount line.
 *
 * So each number is judged on its own, and only a number that is PRESENT and OUTSIDE the band
 * rejects. If what is known fits and the rest is missing, the verdict is `unknown`: it passes the
 * gate and ranks below the companies that are fully verified, which is what "we do not know yet"
 * should cost someone — a lower place in the queue, not exclusion from it.
 */
export function fromRecord(r: RegistryRecord, lookup: Affordability["lookup"]): Affordability {
  const rev = r.revenue_ksek;
  const emp = r.employees;
  const revOut = rev !== null && (rev < BAND.minRevenueKsek || rev > BAND.maxRevenueKsek);
  const empOut = emp !== null && (emp < BAND.minEmployees || emp > BAND.maxEmployees);
  const msek = rev === null ? "?" : Math.round(rev / 1000);

  let state: AffordabilityState;
  let reason: string | null;
  if (revOut || empOut) {
    state = "rejected";
    reason =
      rev !== null && rev > BAND.maxRevenueKsek ? `${msek} MSEK — big enough to have an agency of record`
      : rev !== null && rev < BAND.minRevenueKsek ? `${msek} MSEK — below the band, no budget line for 50k/mån`
      : emp !== null && emp > BAND.maxEmployees ? `${emp} staff — in-house creative and a procurement process`
      : `${emp} staff — below the band`;
  } else if (rev !== null && emp !== null) {
    state = "confirmed";
    reason = null;
  } else {
    // Nothing known contradicts the band, but not enough is known to call it verified.
    state = "unknown";
    reason = rev !== null
      ? `${msek} MSEK filed, no headcount reported — inside the band on what is known`
      : emp !== null
        ? `${emp} staff, no revenue reported — inside the band on what is known`
        : "filed accounts report neither revenue nor headcount";
  }

  return {
    state,
    reason,
    revenue_ksek: rev,
    employees: emp,
    orgnr: r.orgnr,
    lookup,
    at: new Date().toISOString(),
  };
}

/**
 * Look a contact's company up if it has never been looked up, persist the answer, and hand back the
 * contact carrying it. Never throws — an Apify hiccup leaves the contact exactly as it was, and
 * `unknown` is what an un-looked-up contact already was.
 *
 * The RegistryRecord is ALSO written to `contacts.registry` when there is one, because
 * lib/brand-scoring.ts and lib/outreach-send.ts already read revenue off that column and would
 * otherwise not see any of this.
 */
export async function ensureAffordability(contact: Contact): Promise<Contact> {
  if (storedAffordability(contact)) return contact;

  // Allabolag is the SWEDISH registry. Asking it about a London or Dubai company burns an Apify
  // call to learn nothing, and a "no_match" on a British firm means only that Britain is not
  // Sweden — which must never read as "cannot afford it".
  if (contact.language !== "sv") {
    return persist(contact, UNKNOWN("not Swedish — Allabolag has no record to find"));
  }
  if (!contact.company?.trim()) {
    return persist(contact, UNKNOWN("no company name to look up"));
  }

  try {
    const hit = await lookupCompany(contact.company);
    if (hit.record) {
      const a = fromRecord(hit.record, hit.verdict);
      return persist(contact, a, hit.record);
    }
    return persist(contact, UNKNOWN(
      hit.verdict === "unverified"
        ? `no confident name match in Allabolag (${hit.reason ?? "—"})`
        : "no Allabolag record — foreign, or too young to have filed",
      hit.verdict,
    ));
  } catch (e) {
    // A lookup failure is NOT a rejection. In July, 421 of 653 disqualifications turned out to be
    // infrastructure failures rather than judgements; that mistake is not being repeated on a gate
    // that decides who gets one of 25 connection requests.
    console.error(`[affordability] lookup failed for "${contact.company}": ${e instanceof Error ? e.message : e}`);
    return contact;
  }
}

async function persist(contact: Contact, a: Affordability, record?: RegistryRecord): Promise<Contact> {
  const raw = { ...((contact.raw ?? {}) as Record<string, unknown>), affordability: a };
  const patch: Record<string, unknown> = { raw };
  if (record) patch.registry = record as unknown as Record<string, unknown>;
  try {
    await updateContact(contact.id, patch as never);
  } catch (e) {
    console.error(`[affordability] persist failed for ${contact.id}: ${e instanceof Error ? e.message : e}`);
    return contact;
  }
  return { ...contact, raw, ...(record ? { registry: record as unknown as Record<string, unknown> } : {}) } as Contact;
}

/** One line for a card: "12 MSEK · 24 anställda" when we know, the reason when we don't. */
export function affordabilityLabel(a: Affordability): string {
  if (a.revenue_ksek !== null) {
    const msek = (a.revenue_ksek / 1000);
    const rev = msek >= 10 ? `${Math.round(msek)} MSEK` : `${msek.toFixed(1)} MSEK`;
    return a.employees !== null ? `${rev} · ${a.employees} anställda` : rev;
  }
  return a.reason ?? "unknown";
}
