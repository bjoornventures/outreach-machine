// The morning list as JSON: Dream 100 people whose value is ready (clip, leaks, first message) and the
// sourcer's new candidates waiting for Adam's yes/no. Feeds the morning page.
//
//   npx tsx scripts/dream100/morning.mts > /tmp/morning.json
const { loadEnv } = await import("../_env.mjs");
loadEnv();
const { db } = await import("../../lib/db");

const cols = "id,full_name,company,website,instagram_handle,email,linkedin_url,youtube_url,pointers,value_plan,tags,created_at";
const { data: d100, error } = await db.from("contacts").select(cols).eq("dream100", true);
if (error) { console.error(error.message); process.exit(1); }
const { data: cands } = await db.from("contacts").select(cols).contains("tags", ["candidate"]).eq("dream100", false);
const ids = (cands ?? []).map((c) => c.id);
const { data: notes } = ids.length
  ? await db.from("messages").select("contact_id,body,occurred_at").in("contact_id", ids).eq("channel", "note")
  : { data: [] as { contact_id: string; body: string }[] };

type Plan = { status?: string; kind?: string; message?: { channel: string; subject?: string | null; body: string }; after_yes?: { body: string };
  audit?: { leaks?: { title: string; saw: string; fix: string }[]; works?: string }; asset_url?: string; poster_url?: string; page_slug?: string;
  brief?: { title: string; source_url: string; text: string }; hook?: string; error?: string };
const ready = (d100 ?? []).map((c) => {
  const v = (c.value_plan ?? {}) as Plan;
  return {
    id: c.id, name: c.full_name, company: c.company, ig: c.instagram_handle, email: c.email, linkedin: c.linkedin_url, website: c.website,
    status: v.status, kind: v.kind, error: v.error ?? null, clip: v.asset_url ?? null, poster: v.poster_url ?? null,
    page: v.page_slug ? `https://hub.yourbrand.example/v/${v.page_slug}` : null,
    source: v.brief?.source_url ?? null, source_title: v.brief?.title ?? null, hook: v.hook ?? null,
    leaks: (v.audit?.leaks ?? []).map((l) => ({ title: l.title, saw: l.saw })), works: v.audit?.works ?? null,
    message: v.message ?? null, after_yes: v.after_yes?.body ?? null,
  };
}).filter((r) => r.status === "ready" || r.status === "failed");
const candidates = (cands ?? []).map((c) => ({
  id: c.id, name: c.full_name, company: c.company, ig: c.instagram_handle, website: c.website, youtube: c.youtube_url, linkedin: c.linkedin_url,
  pointers: c.pointers, notes: (notes ?? []).filter((n) => n.contact_id === c.id).map((n) => n.body),
}));
console.log(JSON.stringify({ at: new Date().toISOString(), ready, candidates }, null, 1));
