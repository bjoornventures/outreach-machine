// Turning a prospect into a client is a STATE CHANGE, not a project.
//
// "Immediately my system turns him into a client. So it then makes the portal, the contract, it
// makes everything." Today that is four manual jobs done in four places on four different days —
// a Drive folder made by hand (or not), a vault folder that only appears when someone generates a
// document into it, and no portal at all. The gap between "they said yes" and "their workspace
// exists" is where the first week of a new client goes.
//
// So: one function, called the moment `accounts.kind` becomes 'client', and callable again by hand
// from POST /api/accounts/[id]/provision.
//
// ── TWO PROPERTIES THIS FILE EXISTS TO GUARANTEE ─────────────────────────────
//
// 1. IDEMPOTENT. Every step is find-or-create, and none of them regenerates what is already there.
//    This is not tidiness: rotating portal_token on a second run would kill a link the client
//    already has, and creating a second Drive folder would leave half the app writing into an empty
//    one. The status change that triggers this can fire more than once (a stray PATCH, a re-save,
//    the backfill), so "run twice" is the normal case, not the edge case.
//
// 2. NEVER FATAL. Drive can be unconfigured, rate-limited or simply down. None of that is a reason
//    for a prospect to fail to become a client — the state change is the important part and it has
//    already happened by the time we get here. Every step is caught individually and reported in
//    the step map; the function only returns ok:false if the account itself can't be read or the
//    final patch fails.

import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import type { Account } from "@/lib/tracking-types";
import type { ProvisionResult } from "@/lib/client-record-types";
import { ensureProspectFolders, promoteToClientFolder } from "@/lib/prospect-vault";

/** Fields provisioning reads and writes. Selected explicitly — `select *` drags the fat jsonb bundles. */
const PROVISION_COLUMNS =
  "id, name, company, kind, status, vault_folder, portal_token, drive_folder_id, drive_folder_url, provisioned_at";

type ProvisionAccount = Pick<
  Account,
  "id" | "name" | "company" | "kind" | "status" | "vault_folder"
> & {
  portal_token: string | null;
  drive_folder_id: string | null;
  drive_folder_url: string | null;
  provisioned_at: string | null;
};

/**
 * 24 random bytes, base64url. Long enough that the link is the credential — there is no login on
 * the portal, which is the whole UX, so guessability is the only threat model that matters.
 * base64url keeps it copy-pasteable and safe in a path segment.
 */
function newPortalToken(): string {
  return randomBytes(24).toString("base64url");
}

/**
 * Which Drive bucket this account files under.
 *
 * Deliberately not a 1:1 map of `accounts.status`: Drive is how Adam BROWSES clients, so it wants
 * three coarse drawers, not sixteen pipeline stages. `internal` (his own brand) counts as Active —
 * it is worked on every week even though it never pays.
 */
function driveBucket(account: Pick<ProvisionAccount, "kind" | "status">): "ACTIVE" | "INACTIVE" | "LEADS" {
  // UPPERCASE: Drive name matching is case-sensitive and the buckets Adam browses under
  // 03 - CLIENT SUCCESS/00 - CLIENTS are ACTIVE / INACTIVE / LEADS. Title case here would quietly
  // create a second, parallel set of bucket folders next to the real ones.
  if (account.kind !== "client") return "LEADS";
  return account.status === "paused" || account.status === "churned" ? "INACTIVE" : "ACTIVE";
}

/** The folder name in Drive. Company if we have one, otherwise the person — same rule as the vault. */
function driveFolderName(account: Pick<ProvisionAccount, "name" | "company">): string {
  const raw = (account.company || account.name || "").trim();
  return raw.replace(/[/\\:*?"<>|]/g, "-").replace(/\s+/g, " ").slice(0, 80) || "Unknown";
}

type DriveTree = Awaited<ReturnType<typeof import("@/lib/onboarding/google-drive").ensureClientTree>>;

/**
 * The account's canonical Drive tree, made or adopted, its folder ids recorded in `drive_folders`. Writes the
 * account's own drive_folder_id/url into `patch` (the caller saves it). Shared by provisioning and by anything
 * that files a document into the person's folder (the Brand Blueprint, 25 Nov 2026: they were made loose in
 * 00 - CLIENTS and Adam could not find one).
 */
async function syncAccountTree(
  accountId: string,
  account: Pick<ProvisionAccount, "name" | "company" | "kind" | "status" | "drive_folder_id" | "drive_folder_url">,
  patch: Record<string, unknown>,
): Promise<{ tree: DriveTree; dfErr: { message: string } | null }> {
  const { ensureClientTree } = await import("@/lib/onboarding/google-drive");
  // The recorded folder is passed in so a lead's folder is moved to ACTIVE at the convert, not doubled.
  const tree = await ensureClientTree(driveFolderName(account), driveBucket(account), account.drive_folder_id);
  // The tree only ends on another folder than the recorded one when the recorded one is deleted or in the bin
  // (it was then found or made by name). Point the account at the live one: the upload folder is made under
  // drive_folder_id, and under a dead id it would land in the bin or fail (24 Nov 2026, Clientone's was gone).
  if (tree.folderId !== account.drive_folder_id) {
    patch.drive_folder_id = tree.folderId;
    patch.drive_folder_url = tree.folderUrl;
  } else if (!account.drive_folder_url) patch.drive_folder_url = tree.folderUrl;

  // Upsert, never insert: provisioning is expected to run more than once, and a second run
  // must not leave two rows claiming to be the same client's "01 Brand".
  const rows = Object.entries(tree.subfolders).map(([name, folder_id]) => ({
    account_id: accountId,
    name,
    folder_id,
    folder_url: `https://drive.google.com/drive/folders/${folder_id}`,
  }));
  const { error: dfErr } = await db
    .from("drive_folders")
    .upsert(rows, { onConflict: "account_id,name" });
  return { tree, dfErr };
}

/**
 * Only the Drive step of provisioning: the account's folder (LEADS / ACTIVE / INACTIVE by its stage), made or
 * adopted and recorded on the account. Nothing else is touched (no portal token, no vault folder), so it is safe
 * on any prospect. Throws when Drive is not configured or the account can't be read.
 */
export async function ensureAccountDrive(accountId: string): Promise<DriveTree> {
  const { driveConfigured } = await import("@/lib/onboarding/google-drive");
  if (!driveConfigured()) throw new Error("Drive credentials not configured");
  const { data, error } = await db.from("accounts").select(PROVISION_COLUMNS).eq("id", accountId).single();
  if (error || !data) throw new Error(error?.message ?? "account not found");
  const account = data as unknown as ProvisionAccount;
  const patch: Record<string, unknown> = {};
  const { tree } = await syncAccountTree(accountId, account, patch);
  if (Object.keys(patch).length) {
    const { error: upErr } = await db.from("accounts").update(patch).eq("id", accountId);
    if (upErr) throw new Error(upErr.message);
  }
  return tree;
}

/**
 * Provision everything a client needs: portal token, canonical Drive tree, vault folder.
 *
 * Safe to call on a prospect too (it files them under Drive `Leads`), and safe to call repeatedly.
 * Returns a per-step status map so the caller can show what actually happened rather than a bare
 * "done" that hides a skipped Drive step.
 */
export async function provisionClient(accountId: string): Promise<ProvisionResult> {
  const steps: Record<string, string> = {};

  const { data, error } = await db
    .from("accounts").select(PROVISION_COLUMNS).eq("id", accountId).single();
  if (error || !data) return { ok: false, steps, error: error?.message ?? "account not found" };
  const account = data as unknown as ProvisionAccount;

  const patch: Record<string, unknown> = {};

  // ── 1. Portal token ────────────────────────────────────────────────────────
  // Generated once and never rotated here. The unique partial index in 0028 is the backstop; a
  // collision on 24 random bytes is not a real scenario, but the index means it would fail loudly
  // rather than hand two clients the same link.
  if (account.portal_token) {
    steps.portal = "existing";
  } else {
    patch.portal_token = newPortalToken();
    steps.portal = "created";
  }

  // ── 2. Drive tree ──────────────────────────────────────────────────────────
  // Skipped, not failed, when Drive isn't configured. A missing refresh token must not stop a
  // client from being a client — the backfill script re-runs this once credentials are back and
  // fills the folder in then.
  //
  // ⚠ This runs even when drive_folder_id is already set. It used to return early, which was fine
  // when the only thing recorded was the client's ROOT folder — but the subfolder ids now go into
  // `drive_folders`, and an account provisioned before that table existed would never get them.
  // ensureClientTree is find-or-create throughout, so the re-run costs a few list calls and fixes
  // any subfolder someone deleted by hand.
  try {
    const { driveConfigured } = await import("@/lib/onboarding/google-drive");
    if (!driveConfigured()) {
      steps.drive = "skipped: Drive credentials not configured";
    } else {
      const { tree, dfErr } = await syncAccountTree(accountId, account, patch);

      // `created:false` means the folder was already in Drive and we simply adopted it — which is
      // the common case for the backfill over clients Adam filed by hand.
      steps.drive = dfErr
        ? `partial: tree ok, drive_folders failed (${dfErr.message})`
        : account.drive_folder_id === tree.folderId ? "existing" : tree.created ? "created" : "existing";
    }
  } catch (e) {
    steps.drive = `failed: ${String(e instanceof Error ? e.message : e)}`;
  }

  // ── 3. Vault folder ────────────────────────────────────────────────────────
  // ensureProspectFolders() is already find-or-adopt (see prospect-vault.ts: it matches an existing
  // folder under BOTH Clients and Potential Clients before creating). promoteToClientFolder() moves
  // a folder that is still under Potential Clients, and returns null when there is nothing to move —
  // so the order here is: move if needed, then ensure, then record wherever we landed.
  try {
    const moved = account.kind === "client" ? promoteToClientFolder(account as unknown as Account) : null;
    const folder = ensureProspectFolders(account);
    if (folder !== account.vault_folder) patch.vault_folder = folder;
    steps.vault = moved ? "created" : account.vault_folder === folder ? "existing" : "created";
  } catch (e) {
    steps.vault = `failed: ${String(e instanceof Error ? e.message : e)}`;
  }

  // ── 4. The receipt ─────────────────────────────────────────────────────────
  // Stamped once. Re-running a provisioned account leaves the original timestamp alone, so it keeps
  // meaning "when did this client's workspace come into existence".
  if (account.provisioned_at) {
    steps.stamp = "existing";
  } else {
    patch.provisioned_at = new Date().toISOString();
    steps.stamp = "created";
  }

  if (Object.keys(patch).length) {
    const { error: upErr } = await db.from("accounts").update(patch).eq("id", accountId);
    if (upErr) return { ok: false, steps, error: upErr.message };
  }

  return { ok: true, steps };
}
