// Build LinkedIn banners for the whole /track "to contact" board, one prospect at a time.
//
// ⚠ WHY THIS IS A SCRIPT AND NOT A LOOP INSIDE ONE PROCESS.
//
// A banner is a brand study, an art-direction pass under vision, a copy pass, then a geometry gate
// and a taste gate — each of the last two launching headless Chrome. Node never hands those
// allocations back mid-process, so a 50-prospect loop grows without bound and on an 8 GB machine
// already running several Claude sessions it is OOM-killed somewhere around the fifth banner. That
// happened five times on 2026-09-08. Exiting between prospects returns everything to the OS, so the
// run's memory use is flat no matter how long the queue is.
//
// It is also RESUMABLE by construction: a prospect whose banner is already newer than --since is
// skipped, so re-running after any kill picks up exactly where it stopped. Nothing is lost.
//
//   npx tsx scripts/banners.mts                  # the whole board, skipping today's rebuilds
//   npx tsx scripts/banners.mts --since 2026-09-08T00:00
//   npx tsx scripts/banners.mts --only <contactId> [...]
//   npx tsx scripts/banners.mts --one <contactId>   # internal: the single-prospect child
//
// NOTHING HERE SENDS ANYTHING. It renders PNGs and writes DM copy for Adam to attach by hand.

import { spawnSync } from "node:child_process";
import { loadEnv } from "./_env.mjs";

const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
loadEnv(ROOT);

const argv = process.argv.slice(2);
const flag = (name: string) => {
  const i = argv.indexOf(name);
  return i === -1 ? null : (argv[i + 1] ?? "");
};
const list = (name: string) => {
  const i = argv.indexOf(name);
  if (i === -1) return [];
  const out: string[] = [];
  for (let j = i + 1; j < argv.length && !argv[j].startsWith("--"); j++) out.push(argv[j]);
  return out;
};

/** The render timestamp baked into /banners/<leadId>-<ts>.png, or 0 when there is no banner. */
const stampOf = (p?: string | null) => Number(/-(\d{10,})\.png$/.exec(p ?? "")?.[1] ?? 0);

// A prospect whose banner is already newer than this is left alone. Defaults to the start of today
// so a resumed run never rebuilds what this run already built.
const since = new Date(flag("--since") ?? new Date().toISOString().slice(0, 10) + "T00:00:00").getTime();

// ── the child: exactly one prospect, then exit ───────────────────────────────────────────────
const one = flag("--one");
if (one) {
  const { loadContact, leadForGeneration } = await import("../lib/outreach-banner");
  const { generateBatch } = await import("../lib/pipeline");
  const { getAssets } = await import("../lib/leads");

  const contact = await loadContact(one);
  if (!contact) { console.log("RESULT skip no-contact-row"); process.exit(0); }

  let lead;
  try {
    lead = await leadForGeneration(contact);
  } catch (err) {
    // No usable LinkedIn URL. Not a failure to retry — the company would be guessed from the name
    // and the banner would come out in a stranger's brand colours. Adam pastes the URL on the card.
    console.log("RESULT skip " + (err instanceof Error ? err.message : String(err)).slice(0, 100));
    process.exit(0);
  }

  const before = await getAssets(lead.id);
  if (stampOf(before.find((a) => a.type === "banner")?.content?.trim()) > since) {
    console.log("RESULT skip already-fresh"); process.exit(0);
  }

  try {
    await generateBatch([lead.id]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // A quota wall is not this prospect's fault and retrying the rest just burns the queue against
    // a closed door — the driver stops the whole run on this code and resumes cleanly later.
    const quota = /session limit|usage limit|rate limit|quota|credit balance|overloaded/i.test(msg);
    // ⚠ "THE INTERNET IS DOWN" IS NOT THIS PROSPECT'S FAULT.
    //
    // Adam's connection dropped at ~19:55 on 2026-09-08 and came back at ~09:50 the next morning.
    // The driver kept marching the queue into a dead network and burned NINE prospects, each one
    // spending up to five 600-second art-direction timeouts before giving up: fourteen hours of
    // wall clock for nothing. Reported separately so the driver can hold the queue and retry the
    // SAME person once the network is back.
    // EAGAIN is the machine refusing to fork at all — no memory or no process slot. On 2026-09-09 it
    // took out prospects 26-47 in about a minute: every `npx tsx` failed instantly, the driver read
    // that as 22 individual failures, and the queue was spent without a single design being tried.
    // It belongs in the same class as a dead network: nothing about THIS prospect is wrong, so wait
    // for the machine instead of burning them.
    const offline = /fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ETIMEDOUT|socket hang up|network|Can't reach the API server|getaddrinfo|EAGAIN|ENOMEM|spawn \S+ EAGAIN/i.test(msg);
    console.log("RESULT " + (quota ? "quota " : offline ? "offline " : "error ") + msg.slice(0, 160));
    process.exit(quota ? 9 : offline ? 8 : 1);
  }

  const after = await getAssets(lead.id);
  const banner = after.find((a) => a.type === "banner")?.content?.trim();
  // generateBatch leaves the old banner in place when the gates never pass, so "there is a banner"
  // is not proof this run made one. Only a newer stamp is.
  console.log(stampOf(banner) > since ? `RESULT ok ${banner}` : "RESULT nobanner design-gates-never-passed");
  process.exit(0);
}

// ── the driver ───────────────────────────────────────────────────────────────────────────────
const only = list("--only");
let queue: { id: string; name: string; company: string }[];

if (only.length) {
  const { loadContact } = await import("../lib/outreach-banner");
  queue = [];
  for (const id of only) {
    const c = await loadContact(id);
    queue.push({ id, name: c?.full_name ?? "?", company: c?.company ?? "?" });
  }
} else {
  const { buildTrackBoard } = await import("../lib/track-board");
  const board = await buildTrackBoard();
  // The board row has been through two naming conventions; read both so the log says who is being
  // built rather than "? — Hey Sid".
  queue = (board.stages ?? (board as never as { toContact: unknown[] })).toContact.map(
    (c: { contactId?: string; id?: string; fullName?: string; full_name?: string; company?: string }) => ({
      id: (c.contactId ?? c.id)!, name: c.fullName ?? c.full_name ?? "?", company: c.company ?? "?",
    }));
}

console.log(`[banners] ${queue.length} prospect(s); skipping any banner newer than ${new Date(since).toISOString()}`);

let ok = 0, skipped = 0, failed = 0;
const failures: string[] = [];

/** Is the network actually back? One cheap HEAD against the API the design pass needs. */
async function online(): Promise<boolean> {
  try {
    await fetch("https://api.anthropic.com/v1/models", { method: "HEAD", signal: AbortSignal.timeout(8000) });
    return true;  // any HTTP answer, 401 included, means we can reach it
  } catch { return false; }
}

for (const [i, p] of queue.entries()) {
  console.log(`\n=== [${i + 1}/${queue.length}] ${p.name} — ${p.company} ===`);
  // Never inherit a browser the previous prospect leaked; that is free memory back before the
  // heaviest step of the next one.
  spawnSync("pkill", ["-f", "chrome-mac-arm64"], { stdio: "ignore" });

  // Up to four goes at THIS prospect, but only ever because the network died under them. Every
  // other outcome is decided on the first run — a design that fails on taste is not made better by
  // being run again immediately.
  let verdict = "RESULT error no-output";
  for (let go = 1; go <= 4; go++) {
    const r = spawnSync("npx", ["tsx", "scripts/banners.mts", "--one", p.id, "--since", new Date(since).toISOString()], {
      cwd: ROOT, encoding: "utf8", env: { ...process.env, CLAUDE_MAX_CONCURRENT: "1" },
    });
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    for (const line of out.split("\n")) {
      if (/^\[(brand-study|banner_design|generate|critique)/.test(line) || line.startsWith("RESULT")) console.log("   " + line);
    }
    verdict = out.split("\n").filter((l) => l.startsWith("RESULT")).pop() ?? "";
    if (!verdict) {
      // ⚠ THE CHILD'S REAL ERROR USED TO BE DISCARDED HERE. Only lines matching the pretty-printer
      // above were echoed, so a child that died before printing anything logged NOTHING but a
      // running total — and 22 prospects failed silently. Always show why.
      const tail = out.trim().split("\n").slice(-4).join(" / ").slice(0, 300);
      console.log(`   child produced no RESULT: ${tail || "(no output at all)"}`);
      verdict = /EAGAIN|ENOMEM|Cannot allocate|fork/i.test(out) ? "RESULT offline could not spawn the child (machine out of resources)"
                                                               : "RESULT error no-output";
    }
    if (!verdict.startsWith("RESULT offline")) break;

    // Wait for the connection rather than spending the queue on it. 2, 5, then 15 minutes —
    // long enough to sit out a router reboot or a sleeping laptop without hammering anything.
    const waitMin = [2, 5, 15][go - 1] ?? 15;
    console.log(`   ⏸ holding ${p.name} — the network or the machine is unavailable. Waiting ${waitMin} min (attempt ${go}/4).`);
    // Drop any browser this prospect leaked before waiting; if the problem is memory, that is the
    // single biggest thing we can give back.
    spawnSync("pkill", ["-f", "chrome-mac-arm64"], { stdio: "ignore" });
    const until = Date.now() + waitMin * 60_000;
    while (Date.now() < until) {
      await new Promise((res) => setTimeout(res, 30_000));
      if (await online()) { console.log("   ▶ back — retrying."); break; }
    }
  }

  if (verdict.startsWith("RESULT ok")) ok++;
  else if (verdict.startsWith("RESULT skip")) skipped++;
  else if (verdict.startsWith("RESULT quota")) {
    console.log("\n⛔ QUOTA WALL — stopping here. Re-run this same command to resume; nothing built is rebuilt.");
    break;
  } else if (verdict.startsWith("RESULT offline")) {
    failed++; failures.push(`${p.name} (${p.company}) — network never came back`);
    console.log("   the connection did not return after four waits; leaving this one for a re-run.");
  } else { failed++; failures.push(`${p.name} (${p.company}) — ${verdict.replace(/^RESULT \w+ ?/, "")}`); }

  console.log(`   running totals — built:${ok} skipped:${skipped} failed:${failed}`);
}

console.log(`\n===== DONE — built:${ok} skipped:${skipped} failed:${failed} =====`);
if (failures.length) {
  console.log("failed:");
  for (const f of failures) console.log("  - " + f);
  console.log("\nRe-run the same command to retry the failures — each attempt re-rolls the art direction,\nand the ones that succeeded are skipped.");
}
