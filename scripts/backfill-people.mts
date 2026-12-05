// One-off: every account (prospect or client) gets a person row in `contacts`, so /people is the
// whole book and not just the outreach pipeline. Links an existing contact when the email or the
// LinkedIn URL already matches; otherwise creates one from the account's own fields.
//
//   npx tsx scripts/backfill-people.mts [--dry]
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { CLOSED_PROSPECT_STATUSES } = await import("../lib/tracking-types");

const DRY = process.argv.includes("--dry");
type Acc = { id: string; name: string; company: string | null; email: string | null; linkedin_url: string | null; instagram_handle: string | null; phone: string | null; whatsapp: string | null; website: string | null; socials: Record<string, string> | null; kind: "prospect" | "client"; status: string; notes: string | null };

const { data, error } = await db.from("accounts")
  .select("id,name,company,email,linkedin_url,instagram_handle,phone,whatsapp,website,socials,kind,status,notes")
  .is("contact_id", null);
if (error) throw new Error(error.message);
const accounts = (data ?? []) as Acc[];
console.log(`${accounts.length} account(s) without a person`);

let linked = 0, created = 0, skipped = 0;
for (const a of accounts) {
  if (a.status === "internal") { skipped++; console.log(`  skip  ${a.name} (internal)`); continue; }
  const relationship = a.kind === "client" ? "client" : (CLOSED_PROSPECT_STATUSES as string[]).includes(a.status) ? "past" : "prospect";

  // an existing, unlinked person with the same email or LinkedIn URL is the same person
  let contactId: string | null = null;
  const tries: Array<["email" | "linkedin_url", string]> = [];
  if (a.email) tries.push(["email", a.email.trim().toLowerCase()]);
  if (a.linkedin_url) tries.push(["linkedin_url", a.linkedin_url.trim()]);
  for (const [col, val] of tries) {
    const { data: hit } = await db.from("contacts").select("id,accounts(id)").ilike(col, val).limit(5);
    const free = (hit ?? []).find((c) => { const acc = (c as { accounts?: unknown[] | null }).accounts; return !acc || (Array.isArray(acc) && acc.length === 0); });
    if (free) { contactId = (free as { id: string }).id; break; }
  }

  if (!contactId) {
    const parts = a.name.trim().split(/\s+/);
    const row = {
      full_name: a.name.trim(), first_name: parts[0] ?? null, last_name: parts.length > 1 ? parts.slice(1).join(" ") : null,
      company: a.company, email: a.email?.trim().toLowerCase() ?? null, linkedin_url: a.linkedin_url, instagram_handle: a.instagram_handle?.replace(/^@/, "") ?? null,
      phone: a.phone, whatsapp: a.whatsapp, website: a.website, youtube_url: a.socials?.youtube ?? null, tiktok_handle: a.socials?.tiktok?.replace(/^@/, "") ?? null,
      relationship, source: "account", status: "booked",
    };
    if (DRY) { created++; console.log(`  create ${a.name} → ${relationship}`); continue; }
    const { data: ins, error: e2 } = await db.from("contacts").insert(row).select("id").single();
    if (e2) { console.error(`  FAIL  ${a.name}: ${e2.message}`); continue; }
    contactId = ins.id as string; created++;
    console.log(`  create ${a.name} → ${relationship}`);
  } else {
    linked++; console.log(`  link   ${a.name} → existing person`);
    if (DRY) continue;
  }
  const { error: e3 } = await db.from("accounts").update({ contact_id: contactId }).eq("id", a.id);
  if (e3) { console.error(`  FAIL link ${a.name}: ${e3.message}`); continue; }
  // the trigger just set prospect/client from the account kind; closed prospects are "past"
  if (relationship === "past") await db.from("contacts").update({ relationship: "past" }).eq("id", contactId);
}
console.log(`${DRY ? "would " : ""}create ${created}, link ${linked}, skip ${skipped}`);
