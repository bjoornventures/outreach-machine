// Build the one Google Drive structure, and sweep today's sprawl into an archive.
//
// Alessandro, 6 Sept: "my Google Drive is messed up. It's so unorganized. So I gave Claude access
// to my Google Drive and I said, based on all clients, everything you know about me, all the files
// I receive, the meetings I have, the logos I have from clients, I need a Google Drive structure
// that stays the same every time when I have a new client... I now have a clients folder. I have
// active, inactive, or leads. And with active clients, I have the same folder structure in every
// single client."
//
// The reason this is worth a script rather than an afternoon of dragging: "so my Claude wants to
// get a logo from a client, it's not going to have me giving it feedback a thousand times to find
// the right logo." A structure that is identical per client is a structure an agent can address
// without searching, which is the entire point.
//
// ── WHAT IT DOES NOT DO ──────────────────────────────────────────────────────
//
// It never deletes and it never merges. Today's Drive holds THREE folders called "Clientone" and FOUR
// called "Clients", scattered under old backup trees; which of them is current is not something a
// script can know. So everything that exists is MOVED, whole, into `99 - _ARCHIVE`, and the ones
// that look like client material are listed at the end for Adam to fold in by hand. A wrong guess
// here loses a client's logo quietly, and quietly is the worst way to lose one.
//
//   npx tsx scripts/drive-restructure.mts             dry run — prints the plan, touches nothing
//   npx tsx scripts/drive-restructure.mts --apply     do it
//
// Safe to re-run: every step is find-or-create / already-in-place, so a second run is a no-op.

const { loadEnv } = await import("./_env.mjs");
loadEnv();

const { getDrive } = await import("../lib/onboarding/google-drive");
const drive = getDrive();
const apply = process.argv.includes("--apply");

const FOLDER = "application/vnd.google-apps.folder";
const ARCHIVE = "99 - _ARCHIVE";

/** The five top-level names are Alessandro's own (24 Jan call). The numbering is ours — it forces
 *  one sort order for both a human scanning the list and an agent walking it. */
const TREE: Record<string, unknown> = {
  "_PRIVATE": {},
  "01 - CONTENT VAULT": { "Finished": {}, "Edited": {}, "Photos": {}, "Videos": {} },
  "02 - PERSONAL BRAND": {},
  "03 - CLIENT SUCCESS": {
    "_TO SORT": {},
    "00 - CLIENTS": { ACTIVE: {}, INACTIVE: {}, LEADS: {} },
    "01 - ONBOARDING": {},
    "02 - CONCEPTS": {},
    "03 - CASE STUDIES & TESTIMONIALS": {},
  },
  "04 - OPS & TEAM": { "Media Library": {}, "Backups": {}, "Prompts": {} },
  [ARCHIVE]: {},
};

const created: string[] = [];
const moved: string[] = [];
const clientish: string[] = [];

async function findChild(name: string, parent: string): Promise<string | null> {
  const q = `'${parent}' in parents and name = ${JSON.stringify(name)} and mimeType = '${FOLDER}' and trashed = false`;
  const res = await drive.files.list({ q, fields: "files(id, name)", pageSize: 10 });
  return res.data.files?.[0]?.id ?? null;
}

async function ensureFolder(name: string, parent: string, path: string): Promise<string> {
  const existing = await findChild(name, parent);
  if (existing) return existing;
  created.push(`${path}/${name}`);
  if (!apply) return `DRY-${path}/${name}`; // a fake id; nothing is written in dry-run anyway
  const res = await drive.files.create({
    requestBody: { name, mimeType: FOLDER, parents: [parent] },
    fields: "id",
  });
  return res.data.id!;
}

/** Path → Drive folder id for every folder in TREE. In dry-run the ids are fake `DRY-…` markers,
 *  which is fine: nothing is written, and every read is guarded on the prefix. */
const ids = new Map<string, string>();

async function buildTree(spec: Record<string, unknown>, parent: string, path: string): Promise<void> {
  for (const [name, children] of Object.entries(spec)) {
    const id = await ensureFolder(name, parent, path);
    ids.set(`${path}/${name}`, id);
    if (!children || !Object.keys(children as object).length) continue;
    // In dry-run a folder that does not exist yet has a fake id, and querying Drive for ITS
    // children 404s. Report the descendants as to-create and move on — the point of the dry run
    // is the plan, and every child of a missing parent is by definition also missing.
    if (id.startsWith("DRY-")) { listAsCreate(children as Record<string, unknown>, `${path}/${name}`); continue; }
    await buildTree(children as Record<string, unknown>, id, `${path}/${name}`);
  }
}

function listAsCreate(spec: Record<string, unknown>, path: string): void {
  for (const [name, children] of Object.entries(spec)) {
    created.push(`${path}/${name}`);
    ids.set(`${path}/${name}`, `DRY-${path}/${name}`);
    if (children && Object.keys(children as object).length) listAsCreate(children as Record<string, unknown>, `${path}/${name}`);
  }
}

async function moveInto(fileId: string, newParent: string, oldParent: string): Promise<void> {
  if (!apply || fileId.startsWith("DRY-")) return;
  await drive.files.update({ fileId, addParents: newParent, removeParents: oldParent, fields: "id" });
}

// ── 1. the tree ──────────────────────────────────────────────────────────────

console.log(apply ? "Applying.\n" : "DRY RUN — nothing is written. Re-run with --apply.\n");
await buildTree(TREE, "root", "");
const archiveId = ids.get(`/${ARCHIVE}`)!;
const clientsId = ids.get("/03 - CLIENT SUCCESS/00 - CLIENTS")!;
const activeId = ids.get("/03 - CLIENT SUCCESS/00 - CLIENTS/ACTIVE")!;

// ── 2. rescue the tree that was provisioned into the wrong place ─────────────
//
// GOOGLE_DRIVE_CLIENTS_FOLDER_ID pointed at `Brand Marketing / Onboardings`, a leftover from the
// onboarding portal, so provisionClient() built its first real client tree in there on 7 Sept.
// Move it before the archive sweep, or it disappears into 99 - _ARCHIVE with its parent.

const rescueable = !activeId.startsWith("DRY-");
const onboardings = rescueable ? await drive.files.list({
  q: `name = 'Onboardings' and mimeType = '${FOLDER}' and trashed = false`,
  fields: "files(id, name)", pageSize: 5,
}) : null;
for (const ob of onboardings?.data.files ?? []) {
  const obActive = await findChild("Active", ob.id!);
  if (!obActive) continue;
  const kids = await drive.files.list({
    q: `'${obActive}' in parents and mimeType = '${FOLDER}' and trashed = false`,
    fields: "files(id, name)", pageSize: 100,
  });
  for (const k of kids.data.files ?? []) {
    // The company is "Bjoorn Ventures", plain o's. Only the PERSON keeps the umlauts, and the
    // provisioner took the name from an account row that spells it the other way.
    const name = k.name === "Bjöörn Ventures" ? "Bjoorn Ventures" : k.name!;
    if (await findChild(name, activeId)) { console.log(`  already in place: ACTIVE/${name}`); continue; }
    moved.push(`Onboardings/Active/${k.name} → 00 - CLIENTS/ACTIVE/${name}`);
    if (apply) {
      await drive.files.update({ fileId: k.id!, addParents: activeId, removeParents: obActive,
                                 requestBody: name !== k.name ? { name } : {}, fields: "id" });
    }
  }
}

// ── 3. the archive sweep ─────────────────────────────────────────────────────

const keep = new Set(Object.keys(TREE));
const rootItems = await drive.files.list({
  q: `'root' in parents and trashed = false`,
  fields: "files(id, name, mimeType)", pageSize: 200,
});
for (const f of rootItems.data.files ?? []) {
  if (keep.has(f.name!)) continue;
  moved.push(`${f.name}${f.mimeType === FOLDER ? "/" : ""} → ${ARCHIVE}/`);
  await moveInto(f.id!, archiveId, "root");
}

// ── 4. tell Adam what he has to fold in himself ──────────────────────────────

const suspects = await drive.files.list({
  q: `mimeType = '${FOLDER}' and trashed = false and (name contains 'Client' or name contains 'Clientone' or name contains 'Kund')`,
  fields: "files(id, name, parents)", pageSize: 100,
});
for (const s of suspects.data.files ?? []) {
  clientish.push(`  ${s.name}  https://drive.google.com/drive/folders/${s.id}`);
}

// ── report ───────────────────────────────────────────────────────────────────

console.log(`Folders ${apply ? "created" : "to create"} (${created.length}):`);
created.forEach((c) => console.log(`  ${c}`));
console.log(`\nItems ${apply ? "moved" : "to move"} (${moved.length}):`);
moved.forEach((m) => console.log(`  ${m}`));

if (apply) {
  console.log(`\n00 - CLIENTS folder id (set GOOGLE_DRIVE_CLIENTS_FOLDER_ID to this):\n  ${clientsId}`);
}
if (clientish.length) {
  console.log(`\n${clientish.length} client-looking folder(s) exist. NOTHING was merged — decide by hand:`);
  clientish.forEach((c) => console.log(c));
}
