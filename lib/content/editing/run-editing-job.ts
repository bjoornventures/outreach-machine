import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import { HOME, vaultPath } from "@/lib/runtime";

/**
 * Shared editing orchestration used by BOTH the Editing tab (Mode: clips) and the
 * YouTube Repurpose tab (Mode: snippet). Extracted so the two paths can never diverge
 * again — previously the repurpose tab ran the deprecated /snippet-extractor skill (old
 * SnippetVideo.tsx scaffold, no music, no b-roll) while the Editing tab ran /video-editing
 * (video_kit UnifiedVideo.tsx + music + b-roll). Both now share this exact pipeline.
 *
 * Why a "recovery" scaffold step: run headless (`claude -p`), the /video-editing agent
 * builds work/manifest.json then YIELDS at the scaffold step expecting an interactive
 * re-invoke that never comes. So once we see a built manifest but no scaffolded edit/, we
 * run match_music → match_broll → scaffold.py → launch Studio ourselves.
 */

export const PROJECTS_DIR = `${HOME}/Documents/Claude/video-projects/video-editing`;
const SCAFFOLD = `${HOME}/.claude/lib/video_kit/scripts/scaffold.py`;
const TAG_MUSIC = `${HOME}/.claude/lib/video_kit/scripts/tag_music_library.py`;
const MATCH_MUSIC = `${HOME}/.claude/lib/video_kit/scripts/match_music.py`;
const MUSIC_LIB = `${HOME}/Documents/Claude/Brain/Business/Clients/_shared-assets/Music/Talking head background`;
const MATCH_BROLL = `${HOME}/.claude/lib/video_kit/scripts/match_broll.py`;
const BROLL_LIBRARY = "/Volumes/ADAM BJOORN/FOOTAGE/LIBRARY/B-ROLL";
const ENV_FILE = `${HOME}/Documents/Claude/.env.api`;
const CLAUDE = `${HOME}/.local/bin/claude`;

// scaffold.py needs ffmpeg (miniconda) for proxies AND npm/node (nvm) for `npm install`. Build a
// PATH that has both, since the dev server's own PATH may not include nvm.
function nvmBin(): string {
  try {
    const base = `${os.homedir()}/.nvm/versions/node`;
    const versions = fs.readdirSync(base).sort().reverse(); // newest version first
    if (versions[0]) return `${base}/${versions[0]}/bin`;
  } catch {}
  return "";
}
const FULL_PATH = [nvmBin(), `${os.homedir()}/miniconda3/bin`, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", process.env.PATH ?? ""].filter(Boolean).join(":");

function spawnStream(
  cmd: string, args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; stdin?: string; onData: (text: string) => void }
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: ["pipe", "pipe", "pipe"],
      cwd: opts.cwd ?? `${HOME}/Documents/Claude`,
      env: opts.env ?? { ...process.env, ENV_FILE },
    });
    if (opts.stdin) { child.stdin.write(opts.stdin); child.stdin.end(); }
    let full = "";
    child.stdout.on("data", d => { const s = d.toString(); full += s; opts.onData(s); });
    child.stderr.on("data", d => { const s = d.toString(); full += s; opts.onData(s); });
    child.on("close", (code) => {
      if (code === 0 || code === null) resolve(full);
      else {
        const tail = full.trim().split("\n").slice(-4).join("\n");
        reject(new Error(`${args[0]?.split("/").pop() ?? cmd} exited with code ${code}\n${tail}`));
      }
    });
    child.on("error", reject);
  });
}

export interface EditingJobOpts {
  mode: "clips" | "snippet";
  clientName: string;
  /** The `/video-editing` prompt fed to `claude -p` (caller composes mode/source lines). */
  prompt: string;
  /**
   * snippet mode: original source (URL or local path). The recovery scaffold prefers the
   * agent-downloaded work/source.mp4 when present and falls back to this. Ignored for clips
   * mode (which reads work/raw_list.txt written by the agent).
   */
  source?: string;
  /** snippet mode: delivery folder stem, e.g. `<stem>` → out/<stem>-snippets-<date>/. */
  deliveryStem?: string;
  /**
   * Opt the MAIN composition out of colour grading (set gradeEnabled=false per entry) before
   * scaffold. For the YouTube Repurpose path the source is already CapCut-graded, so baking the
   * client LUT again would double-grade. B-roll cues are left untouched — library B-roll is raw
   * and SHOULD be graded to match the graded talking head.
   */
  disableGrade?: boolean;
}

export interface EditingJobCallbacks {
  phase: (text: string) => void;
  output: (text: string) => void;
}

export interface EditingJobResult {
  complete: boolean;
  projectDir: string | null;
  brollReviewCount: number;
}

/**
 * Launch `/video-editing` headless, tail its log for progress, and once the manifest is
 * built, run the deterministic tail (music → b-roll → scaffold → Studio) ourselves.
 */
export async function runEditingJob(opts: EditingJobOpts, cb: EditingJobCallbacks): Promise<EditingJobResult> {
  const { mode, clientName } = opts;

  const MILESTONES: [RegExp, string][] = [
    [/transcrib/i,                                  "Transcribing…"],
    [/silence|\bvad\b|cutting|trim/i,               "Detecting silence & cutting…"],
    [/pillar|candidate|snippet select/i,            "Selecting snippets…"],
    [/scaffold|remotion project|composition|manifest/i, "Building the Remotion project…"],
    [/proxy|proxies/i,                              "Generating preview proxies…"],
    [/\blut\b|grading|graded/i,                     "Applying colour grade…"],
    [/studio|localhost:33|333[3-6]/i,              "Launching Remotion Studio…"],
    [/render/i,                                     "Rendering…"],
  ];
  const seen = new Set<string>();
  let stepLabel = "Starting the editor…";
  const t0 = Date.now();

  const { ANTHROPIC_API_KEY: _stripped, ...safeEnv } = process.env;

  // DETACHED launch: the edit is long and was being killed mid-scaffold by the request ending /
  // dev-server restarts. Spawn it detached, logging to a file, so it keeps running regardless. We
  // tail the log for progress and detect real completion (edit/src/Root.tsx appears).
  const logPath = path.join(PROJECTS_DIR, `.${mode}-edit-${t0}.log`);
  const logFd = fs.openSync(logPath, "a");
  const child = spawn(CLAUDE, ["-p"], { detached: true, stdio: ["pipe", logFd, logFd], env: safeEnv, cwd: `${HOME}/Documents/Claude` });
  child.stdin?.write(opts.prompt); child.stdin?.end();
  child.unref();
  try { fs.closeSync(logFd); } catch {}

  // Find this run's project dir (newest one created after launch).
  const findProject = (): string | null => {
    try {
      const dirs = fs.readdirSync(PROJECTS_DIR)
        .filter(n => !n.startsWith("."))
        .map(n => path.join(PROJECTS_DIR, n))
        .filter(d => { try { return fs.statSync(d).isDirectory() && fs.statSync(d).mtimeMs >= t0 - 5000; } catch { return false; } })
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      return dirs[0] ?? null;
    } catch { return null; }
  };
  const hasRoot = (dir: string) =>
    fs.existsSync(path.join(dir, "edit", "src", "Root.tsx")) && fs.existsSync(path.join(dir, "edit", "public", "manifest.json"));
  const hasManifest = (dir: string) => fs.existsSync(path.join(dir, "work", "manifest.json"));

  // Resolve the source file(s) the scaffold needs, per mode.
  const resolveSources = (proj: string): string[] => {
    if (mode === "clips") {
      try { return fs.readFileSync(path.join(proj, "work", "raw_list.txt"), "utf8").split("\n").map(s => s.trim()).filter(Boolean); }
      catch { return []; }
    }
    // snippet: the agent downloads URLs to work/source.mp4; local paths are used as-is.
    const downloaded = path.join(proj, "work", "source.mp4");
    if (fs.existsSync(downloaded)) return [downloaded];
    if (opts.source && !opts.source.includes("://") && fs.existsSync(opts.source)) return [opts.source];
    return fs.existsSync(downloaded) ? [downloaded] : [];
  };

  // Compute the vault delivery folder (where the dashboard's getExportedVideos scans), per mode.
  // If a scaffold already ran for THIS project (agent-side, possibly killed mid-run by the
  // single-writer guard), reuse the delivery dir it claimed via the edit/out symlink — minting
  // a fresh one here is what produced the duplicate short-form-<date> / -02 folder pairs.
  const computeDeliveryDir = (proj: string): string => {
    try {
      const claimed = fs.readlinkSync(path.join(proj, "edit", "out"));
      if (claimed) return claimed;
    } catch {}
    const VAULT = vaultPath();
    const base = path.join(VAULT, "Business", "Clients", clientName, "out");
    const date = new Date().toISOString().slice(0, 10);
    const stem = mode === "snippet" ? `${(opts.deliveryStem || "video").replace(/[^a-zA-Z0-9-]/g, "-")}-snippets-${date}` : `short-form-${date}`;
    let dir = path.join(base, stem);
    for (let i = 2; fs.existsSync(dir); i++) {
      dir = path.join(base, `${stem}-${String(i).padStart(2, "0")}`);
    }
    return dir;
  };

  let logPos = 0;
  const deadline = t0 + 30 * 60 * 1000; // tail for up to 30 min; the edit continues past it
  let complete = false;
  let scaffolded = false;
  let brollReviewCount = 0;

  while (!complete && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 3000));
    try {
      const size = fs.statSync(logPath).size;
      if (size > logPos) {
        const buf = Buffer.alloc(size - logPos);
        const fd = fs.openSync(logPath, "r"); fs.readSync(fd, buf, 0, buf.length, logPos); fs.closeSync(fd);
        logPos = size;
        const text = buf.toString();
        cb.output(text);
        for (const [re, label] of MILESTONES) {
          if (!seen.has(label) && re.test(text)) { seen.add(label); stepLabel = label; cb.phase(`✂️   ${label}`); }
        }
      }
    } catch {}

    const proj = findProject();
    if (proj && hasRoot(proj)) { complete = true; break; }

    // RECOVERY: agent built work/manifest.json then yielded. Run the deterministic tail ourselves.
    if (proj && !scaffolded && hasManifest(proj) && !hasRoot(proj)) {
      scaffolded = true;
      // Single-writer guard: the agent doesn't always yield cleanly — it can wander into npm
      // fixes and run its OWN b-roll match + scaffold, whose LLM cue picks differ from ours.
      // Two scaffolds racing leaves Studio's Root.tsx with different cues than work/manifest.json
      // (what the B-roll review reads). From here the tail is ours alone: kill the agent's
      // process group. Normally it has already exited (the expected yield) and this is a no-op.
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGTERM");
          cb.output("\nheadless agent stopped — deterministic tail is the single writer from here");
        } catch {} // ESRCH: already exited
      }
      const manifestPath = path.join(proj, "work", "manifest.json");

      // Music — warn-only, never block the edit. Uses process.env (has ANTHROPIC_API_KEY for the
      // match_music API call); miniconda python has the SDK.
      try {
        cb.phase("✂️   Picking background music…");
        const musicEnv = { ...process.env, ENV_FILE, PATH: FULL_PATH };
        await spawnStream("python3", [TAG_MUSIC, "--library", MUSIC_LIB], { env: musicEnv, onData: cb.output });
        const musicIndex = path.join(MUSIC_LIB, "music_index.json");
        if (fs.existsSync(musicIndex)) {
          await spawnStream("python3", [MATCH_MUSIC, "--manifest", manifestPath, "--music-index", musicIndex], { env: musicEnv, onData: cb.output });
        }
      } catch (e) { cb.output(`\nmusic step skipped: ${String(e)}`); }

      // B-roll — auto-match cutaways into the manifest before scaffold so Studio shows them on
      // first load. Pre-places cues (--merge-manifest) + leaves a review worklist. Non-fatal.
      try {
        const brollIndex = path.join(BROLL_LIBRARY, "broll_index.json");
        if (fs.existsSync(brollIndex)) {
          cb.phase("✂️   Matching B-roll…");
          const proposedPath = path.join(proj, "work", "broll_cues_proposed.json");
          await spawnStream("python3", [MATCH_BROLL, "--manifest", manifestPath, "--broll-index", brollIndex, "--out", proposedPath, "--density", "7", "--merge-manifest"], {
            env: { ...process.env, ENV_FILE, PATH: FULL_PATH },
            onData: cb.output,
          });
          try {
            const proposed = JSON.parse(fs.readFileSync(proposedPath, "utf8")) as Record<string, unknown[]>;
            brollReviewCount = Object.values(proposed).reduce((s, arr) => s + (Array.isArray(arr) ? arr.length : 0), 0);
          } catch {}
          cb.phase(`✓  B-roll matched — ${brollReviewCount} cue(s) to review`);
        } else {
          cb.output("\nno broll_index.json — skipping b-roll match");
        }
      } catch (e) { cb.output(`\nb-roll match skipped: ${String(e)}`); }

      // Pre-graded source (YouTube Repurpose): opt the main composition out of grading so the
      // client LUT isn't baked on top of the already-graded CapCut export. Done AFTER b-roll match
      // (which writes brollCues) and BEFORE scaffold (whose seeder only fills gradeEnabled when
      // absent, so an explicit false sticks). Cues are left alone — they grade to match.
      if (opts.disableGrade) {
        try {
          const m = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Array<Record<string, unknown>>;
          for (const entry of m) entry.gradeEnabled = false;
          fs.writeFileSync(manifestPath, JSON.stringify(m, null, 2));
          cb.output("\npre-graded source — composition grading disabled (no double-grade)");
        } catch (e) { cb.output(`\ngrade opt-out skipped: ${String(e)}`); }
      }

      cb.phase("✂️   Finishing the Remotion project (scaffolding)…");
      const sources = resolveSources(proj);
      const deliveryDir = computeDeliveryDir(proj);
      // --skip-install: scaffold's plain `npm install` hits an ERESOLVE peer conflict; we run it
      // ourselves with --legacy-peer-deps right after.
      const args = [SCAFFOLD, "--manifest", manifestPath, "--out", path.join(proj, "edit"), "--client", clientName, "--delivery-dir", deliveryDir, "--broll-library", BROLL_LIBRARY, "--skip-install"];
      for (const s of sources) { args.push("--source", s); }
      try {
        await spawnStream("python3", args, {
          env: { ...process.env, ENV_FILE, PATH: FULL_PATH },
          onData: cb.output,
        });
        cb.phase("✂️   Installing dependencies…");
        // --include=dev + NODE_ENV=development are BOTH required: this dashboard runs as a
        // production Next build, so npm inherits NODE_ENV=production and silently omits
        // devDependencies — which is where prettier lives. Without prettier in node_modules
        // Remotion Studio's "Save default props" fails with "Prettier cannot be found in the
        // current project". See also the same guard inside scaffold.py.
        await spawnStream("npm", ["install", "--include=dev", "--legacy-peer-deps", "--no-audit", "--no-fund"], {
          cwd: path.join(proj, "edit"),
          env: { ...process.env, PATH: FULL_PATH, NODE_ENV: "development" },
          onData: cb.output,
        });
      } catch (e) { cb.output(`\nscaffold error: ${String(e)}`); }
      if (hasRoot(proj)) {
        // Launch Studio on the first free port (3333–3336), detached so it stays up.
        const editDir = path.join(proj, "edit");
        const studioCmd = `for P in 3333 3334 3335 3336; do if ! lsof -iTCP:$P -sTCP:LISTEN >/dev/null 2>&1; then PORT=$P; break; fi; done; [ -n "$PORT" ] && (cd "${editDir}" && PORT=$PORT nohup npx remotion studio --port $PORT >/dev/null 2>&1 &)`;
        try { const s = spawn("bash", ["-c", studioCmd], { detached: true, stdio: "ignore" }); s.unref(); } catch {}
        cb.phase("✓  Remotion Studio launching");
        complete = true; break;
      }
    }
    cb.phase(`✂️   ${stepLabel}  ·  ${Math.round((Date.now() - t0) / 1000)}s elapsed`);
  }

  // Recover the b-roll review count from disk too, so the nudge fires whether b-roll was matched by
  // the agent's own Step 3.6 or by the recovery match above.
  const projectDir = findProject();
  if (brollReviewCount === 0 && projectDir) {
    try {
      const proposed = JSON.parse(fs.readFileSync(path.join(projectDir, "work", "broll_cues_proposed.json"), "utf8")) as Record<string, unknown[]>;
      brollReviewCount = Object.values(proposed).reduce((s, arr) => s + (Array.isArray(arr) ? arr.length : 0), 0);
    } catch {}
  }

  return { complete, projectDir, brollReviewCount };
}
