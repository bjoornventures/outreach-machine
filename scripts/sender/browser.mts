// The machine's browser: the one door every lane goes through (orca-send.mts, operator.mts, audit.mts).
//
// Until 16 Nov 2026 that browser was Orca's built-in one, driven with Orca's `orca` command. Adam: "Fix it so that orca doesn't get opened all
// the time, as soon as I quit it it gets reopened. I wanna uninstall it." Orca's command is a thin wrapper around an open engine, agent-browser
// (the binary sits inside Orca.app; the snapshots, refs and clicks the lanes rely on come from it). So the machine keeps that same engine and
// points it at a Chrome of its own:
//
//   - Google Chrome itself (so his blocker's rules and Chrome's managed settings apply to it like to any Chrome), with its own profile folder
//     (~/Library/Application Support/outreach/browser-profile) and no window: nothing appears on his screen or in his Dock, nothing to quit.
//   - Started by the machine when a lane needs it, plainly (no automation switches: the pages see `navigator.webdriver === false`), and the engine
//     connects to it over the debugging port on this Mac only.
//   - Every run (a send lane, the every-minute breakdown job, a reader) gets its own engine session pinned to its own tab, so two runs side by
//     side never touch each other's tab (tested 16 Nov: a tab opened or closed by one run does not move the other).
//   - He logs in once, in a normal window of that same profile opened WITHOUT the debugging port (`browser.mts login`): Google refuses sign-in
//     in a browser that is being driven, and a login he does himself is his say-so for his own accounts.
//
// 17 Nov 2026, Adam refused that Chrome ("I don't wanna use chrome like that") and asked for the browser built into T3 Code, the app he works
// in: "I just want it to be ran in the background so we can have it running all the time. And then once this is tested as well, we can just
// delete Orca." So there is a third browser, `t3`:
//
//   - T3 Code is started with Chrome's debugging port on this Mac only (127.0.0.1:9352; scripts/sender/t3-switch.sh, run every 10 s by com.outreach.t3switch, keeps it on at every
//     start). The same engine connects to it; a T3 browser tab is a `webview` target there, and his logins in T3's browser are its logins.
//   - T3 does not let a tab be made or closed over that port (Electron: "Not supported"). So the machine keeps a small pool of its own hidden
//     tabs in one T3 chat, "Machine browser" (thread id in ~/Library/Application Support/outreach/t3-tabs/pool.json): a run borrows a free
//     one (a lock file with its pid), sends it to about:blank when done and gives it back. A new tab = `window.open` inside a machine tab (T3
//     opens it hidden in that same chat); when there is none at all, that chat's agent is asked to open one (`t3 thread send`).
//   - A hidden T3 tab reports itself visible to the page (measured 17 Nov: visibilityState "visible", navigator.webdriver false).
//
// Which browser is in use: the file ~/Library/Application Support/outreach/browser holding `t3` or `chrome` (or MACHINE_BROWSER=…). Anything
// else = Orca, exactly as before. The callers keep saying it in Orca's words (`tab create`, `goto --url`, `click --element @e3`, …); this file turns
// that into the engine's own commands and gives the answer back in the shape they already read.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type BrowserResult = { ok: boolean; result?: unknown; error?: unknown };

const APP = path.join(os.homedir(), "Library", "Application Support", "outreach");
const ORCA = process.env.ORCA_CLI_COMMAND || "/Applications/Orca.app/Contents/Resources/bin/orca";
export const ENGINE = process.env.MACHINE_BROWSER_ENGINE || path.join(APP, "bin", "agent-browser");
export const PROFILE = process.env.MACHINE_BROWSER_PROFILE || path.join(APP, "browser-profile");
export const PORT = Number(process.env.MACHINE_BROWSER_PORT ?? 9351);
const CHROME = process.env.MACHINE_BROWSER_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SWITCH = path.join(APP, "browser");
const SESSION = `outreach-${process.pid}`;

export const T3_PORT = Number(process.env.T3_BROWSER_PORT ?? 9352);
const T3_CLI = process.env.T3_CLI || path.join(os.homedir(), ".t3", "bin", "t3");
const T3_PROJECT = process.env.T3_MACHINE_PROJECT || path.join(os.homedir(), "Documents", "Claude");
const POOL = path.join(APP, "t3-tabs");
const POOL_MAX = 6;

/** Which browser the machine uses right now. */
export function backend(): "orca" | "chrome" | "t3" | "machine" {
  const v = (process.env.MACHINE_BROWSER ?? (() => { try { return fs.readFileSync(SWITCH, "utf8"); } catch { return ""; } })()).trim().toLowerCase();
  return v === "chrome" ? "chrome" : v === "t3" ? "t3" : v === "machine" ? "machine" : "orca";
}
// 18 Nov 2026: the machine's OWN browser (scripts/machine-browser/main.cjs, LaunchAgent com.outreach.machinebrowser): a windowless Electron
// app with Adam's logins, its debugging port 127.0.0.1:9353 and a control port 9354 that opens hidden windows. It belongs to nothing else, so
// neither T3 restarting nor Orca closing takes it away. It goes through the same door as the machine's Chrome below.
export const MB_PORT = Number(process.env.MACHINE_BROWSER_MB_PORT ?? 9353);
const MB_CTRL = Number(process.env.MACHINE_BROWSER_MB_CTRL ?? 9354);
const port = (): number => (backend() === "t3" ? T3_PORT : backend() === "machine" ? MB_PORT : PORT);

// ── Orca's command into the engine's ────────────────────────────────────────────────────────────────────────────────────────────────────────
export type Call = { cmd: string; sub?: string; page?: string; flags: Record<string, string | true> };
/** `["wait", "--selector", "div", "--timeout", "25000", "--page", "X"]` → { cmd: "wait", page: "X", flags: { selector: "div", timeout: "25000" } }. */
export function parseCall(args: string[]): Call {
  const BOOL = new Set(["interactive", "compact", "urls", "json"]);
  const call: Call = { cmd: args[0] ?? "", flags: {} };
  let i = 1;
  if (call.cmd === "tab" && args[1] && !args[1].startsWith("--")) { call.sub = args[1]; i = 2; }
  for (; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("--")) continue;
    const k = a.slice(2);
    if (BOOL.has(k)) { call.flags[k] = true; continue; }
    const v = args[++i] ?? "";
    if (k === "page") call.page = v; else call.flags[k] = v;
  }
  return call;
}
const str = (v: string | true | undefined) => (typeof v === "string" ? v : "");
/**
 * The engine's arguments for one call, or a step the door does itself (`poll`: a wait it runs by asking the page). Pure, tested in
 * tests/browser.test.ts. Typing is real key strokes, as Orca did it; a wait never trusts the engine's own time-out and is polled instead.
 */
export function toEngine(c: Call): { argv: string[] } | { poll: { js: string; ms: number } } | { own: string } {
  const f = c.flags;
  switch (c.cmd) {
    case "goto": return { argv: ["open", str(f.url)] };
    case "eval": return { argv: ["eval", str(f.expression)] };
    case "snapshot": return { argv: ["snapshot", ...(f.interactive ? ["-i"] : []), ...(f.compact ? ["-c"] : []), ...(f.urls ? ["-u"] : [])] };
    case "click": return { argv: ["click", str(f.element)] };
    case "keypress": return { argv: ["press", str(f.key)] };
    case "type": return { argv: ["keyboard", "type", str(f.input)] };
    case "scroll": return { argv: ["scroll", str(f.direction) || "down", ...(f.amount ? [str(f.amount)] : [])] };
    case "upload": return { argv: ["upload", str(f.element), str(f.files)] };
    case "screenshot": return { argv: ["screenshot", str(f.path)] };
    case "wait": {
      const ms = Number(str(f.timeout)) || (f.load ? 30_000 : 15_000);
      if (f.selector) return { poll: { js: `!!document.querySelector(${JSON.stringify(str(f.selector))})`, ms } };
      if (f.text) return { poll: { js: `((document.body && document.body.innerText) || "").toLowerCase().includes(${JSON.stringify(str(f.text).toLowerCase())})`, ms } };
      return { poll: { js: `document.readyState === "complete"`, ms } };
    }
    case "status": return { own: "status" };
    case "tab": return { own: `tab ${c.sub ?? "list"}` };
    default: return { own: `unknown ${c.cmd}` };
  }
}

// ── the machine's own Chrome ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
const sleepMs = (ms: number) => { try { execFileSync("/bin/sleep", [String(ms / 1000)]); } catch { /* interrupted */ } };
function version(p = PORT): { Browser?: string; "User-Agent"?: string } | null {
  try { return JSON.parse(execFileSync("/usr/bin/curl", ["-s", "-m", "3", `http://127.0.0.1:${p}/json/version`], { encoding: "utf8" })); } catch { return null; }
}
export const chromeUp = (): boolean => !!version(backend() === "machine" ? MB_PORT : PORT)?.Browser;
/** T3 Code is running with its debugging port: its browser answers. */
export const t3Up = (): boolean => /Electron/.test(version(T3_PORT)?.["User-Agent"] ?? "");
/** The address a normal Chrome of this version gives: a windowless one says "HeadlessChrome", which the machine's must never say. */
export function plainUserAgent(): string {
  let v = "";
  try { v = execFileSync(CHROME, ["--version"], { encoding: "utf8", timeout: 15_000 }).match(/(\d+)\./)?.[1] ?? ""; } catch { /* Chrome missing */ }
  return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v || "140"}.0.0.0 Safari/537.36`;
}
/** Start it if it is not running: no window, its own profile, the debugging port on this Mac only. True when it answers. */
export function ensureChrome(): boolean {
  if (chromeUp()) return true;
  if (backend() === "machine") {
    // launchd keeps it alive; a kick in case it is between restarts
    try { execFileSync("/bin/launchctl", ["kickstart", `gui/${process.getuid?.() ?? 501}/com.outreach.machinebrowser`], { stdio: "ignore", timeout: 10_000 }); } catch { /* not loaded */ }
    for (let i = 0; i < 40 && !chromeUp(); i++) sleepMs(500);
    return chromeUp();
  }
  if (!fs.existsSync(CHROME) || !fs.existsSync(ENGINE)) return false;
  fs.mkdirSync(PROFILE, { recursive: true });
  // a window is only ever wanted for looking at what the machine sees while fixing something: the file `browser-window` in the app folder
  const windowed = fs.existsSync(path.join(APP, "browser-window"));
  // without a window Chrome says its screen is 800 by 600, smaller than its own window: a laptop screen is given instead (the size is in
  // real pixels: 2880 by 1800 at 2x is the 1440 by 900 a page sees, with the 1280 by 800 window inside it)
  const args = [...(windowed ? [] : ["--headless=new", `--user-agent=${plainUserAgent()}`, "--screen-info={2880x1800 devicePixelRatio=2}"]), `--remote-debugging-port=${PORT}`, "--remote-debugging-address=127.0.0.1",
    `--user-data-dir=${PROFILE}`, "--no-first-run", "--no-default-browser-check", "--window-size=1280,800",
    // two runs = two windows on top of each other, and Chrome treats a covered window as out of view (its page turns "hidden", timers slow
    // down): measured 16 Nov 2026 with two runs side by side. A covered window stays a working one.
    "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling", "about:blank"];
  const log = fs.openSync(path.join(os.homedir(), "Library", "Logs", "outreach", "machine-browser.log"), "a");
  spawn(CHROME, args, { detached: true, stdio: ["ignore", log, log] }).unref();
  for (let i = 0; i < 40 && !chromeUp(); i++) sleepMs(500);
  if (!chromeUp()) return false;
  sleepMs(8000); // Chrome's managed rules (his blocker's block list) take a few seconds to load after a start: nothing is opened before that
  return true;
}

// ── the engine, one session per run, pinned to that run's tab ───────────────────────────────────────────────────────────────────────────────
type Engine = { success?: boolean; data?: Record<string, unknown> | null; error?: unknown };
const NO_ANSWER = /reached the daemon but no response came back|Resource temporarily unavailable/i;
function engine(argv: string[], timeoutMs = 90_000): Engine {
  const run = (): Engine => {
    try { return JSON.parse(execFileSync(ENGINE, ["--session", SESSION, ...argv, "--json"], { encoding: "utf8", timeout: timeoutMs, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, AGENT_BROWSER_NAMESPACE: "outreach" } })) as Engine; }
    catch (e) { const out = (e as { stdout?: string }).stdout ?? ""; try { return JSON.parse(out) as Engine; } catch { return { success: false, error: String((e as Error).message).slice(0, 300) }; } }
  };
  return run();
}
let connected = false;
let current = "";            // the tab this run is pinned to (a CDP target id: Orca's "browserPageId" for the callers)
const mine = new Set<string>();
/**
 * Steps that are safe to repeat (connecting, listing, choosing a tab, opening an address, reading the page) are asked again, up to three times,
 * when the engine's own helper gave no answer: its first commands after it starts often don't come back (16 Nov 2026, "the command reached the
 * daemon but no response came back"). A click, a key or typed words are never asked twice: they may have happened.
 */
function ask(argv: string[], again: boolean, timeoutMs?: number): Engine {
  let r = engine(argv, timeoutMs);
  for (let i = 0; i < 2 && !r.success && again && NO_ANSWER.test(String(r.error ?? "")); i++) { sleepMs(1500); r = engine(argv, timeoutMs); }
  return r;
}
function connect(): boolean {
  const t3 = backend() === "t3";
  if (connected && (t3 ? t3Up() : chromeUp())) return true;
  if (t3 ? !t3Up() : !ensureChrome()) return false;
  connected = ask(["connect", String(port())], true).success === true;
  return connected;
}

// ── T3 Code: the machine's pool of hidden tabs ──────────────────────────────────────────────────────────────────────────────────────────────
type Target = { id: string; type: string; url: string; webSocketDebuggerUrl?: string };
type Pool = { thread?: string; tabs: string[] };
function t3Targets(): Target[] {
  try { return JSON.parse(execFileSync("/usr/bin/curl", ["-s", "-m", "5", `http://127.0.0.1:${T3_PORT}/json/list`], { encoding: "utf8" })) as Target[]; } catch { return []; }
}
const poolFile = () => path.join(POOL, "pool.json");
function readPool(): Pool { try { const p = JSON.parse(fs.readFileSync(poolFile(), "utf8")) as Pool; return { thread: p.thread, tabs: Array.isArray(p.tabs) ? p.tabs : [] }; } catch { return { tabs: [] }; } }
const writePool = (p: Pool) => fs.writeFileSync(poolFile(), JSON.stringify(p, null, 1));
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };
const lockOf = (id: string) => path.join(POOL, `${id}.lock`);
/** Borrow one tab: true when this run now holds it (a lock left by a run that is gone is taken over). */
function tryLock(id: string): boolean {
  const f = lockOf(id);
  try { fs.writeFileSync(f, String(process.pid), { flag: "wx" }); return true; } catch { /* held */ }
  const pid = Number((() => { try { return fs.readFileSync(f, "utf8"); } catch { return "0"; } })());
  if (pid && alive(pid)) return false;
  try { fs.unlinkSync(f); fs.writeFileSync(f, String(process.pid), { flag: "wx" }); return true; } catch { return false; }
}
const unlock = (id: string) => { try { if (fs.readFileSync(lockOf(id), "utf8") === String(process.pid)) fs.unlinkSync(lockOf(id)); } catch { /* gone */ } };
/** Only one run changes the pool at a time (a mutex older than 3 minutes is from a run that died). */
function withPoolMutex<T>(fn: () => T): T {
  const m = path.join(POOL, ".mutex");
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(m); break; } catch {
      try { if (Date.now() - fs.statSync(m).mtimeMs > 180_000) { fs.rmdirSync(m); continue; } } catch { continue; }
      if (i > 400) throw new Error("the T3 tab pool stayed busy");
      sleepMs(500);
    }
  }
  try { return fn(); } finally { try { fs.rmdirSync(m); } catch { /* already gone */ } }
}
/** Run a line of JS in one T3 tab over its own debugging socket (not through the engine, so a tab another run holds can still open a window). */
function evalIn(t: Target, expression: string): boolean {
  if (!t.webSocketDebuggerUrl) return false;
  const js = `const ws = new WebSocket(${JSON.stringify(t.webSocketDebuggerUrl)});
ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: ${JSON.stringify(expression)}, userGesture: true } }));
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === 1) { ws.close(); process.exit(d.error ? 1 : 0); } };
ws.onerror = () => process.exit(3);
setTimeout(() => process.exit(2), 8000);`;
  try { execFileSync(process.execPath, ["--input-type=module", "-e", js], { timeout: 12_000, stdio: "ignore" }); return true; } catch { return false; }
}
/** Ask the "Machine browser" chat's agent to open one hidden tab at `url`. Starts that chat when it does not exist yet. */
function seedTab(pool: Pool, url: string): void {
  const msg = `Open one hidden browser tab for the outreach machine. Call mcp__t3-code__preview_open with url "${url}", open=false, reuseExistingTab=false. Reply with only the tabId. Never close a tab.`;
  const run = (args: string[]) => { try { return JSON.parse(execFileSync(T3_CLI, args, { encoding: "utf8", timeout: 240_000, cwd: T3_PROJECT, stdio: ["ignore", "pipe", "pipe"] })) as { threadId?: string; status?: string }; } catch { return null; } };
  const sent = pool.thread ? run(["thread", "send", pool.thread, msg, "--wait", "--json"]) : null;
  if (sent && sent.status !== "failed") return;
  const started = run(["thread", "start", T3_PROJECT, msg, "--title", "Machine browser (outreach, keep open)", "--provider", "claudeAgent", "--model", "claude-haiku-5-5", "--wait", "--json"]);
  if (started?.threadId) pool.thread = started.threadId;
}
/** A free machine tab in T3, borrowed by this run: its target id, or "" with the reason in `t3Error`. */
let t3Error = "";
function t3Borrow(): string {
  fs.mkdirSync(POOL, { recursive: true });
  return withPoolMutex(() => {
    const live = new Map(t3Targets().filter((t) => t.type === "webview").map((t) => [t.id, t]));
    const pool = readPool();
    pool.tabs = pool.tabs.filter((id) => live.has(id));
    for (const id of pool.tabs) if (tryLock(id)) { writePool(pool); return id; }
    if (pool.tabs.length >= POOL_MAX) { writePool(pool); t3Error = `all ${POOL_MAX} machine tabs in T3 are in use`; return ""; }
    const mark = `machine-${process.pid}-${Date.now()}`;
    const url = `https://example.com/?${mark}`;
    const opener = pool.tabs.map((id) => live.get(id)).find((t): t is Target => !!t);
    if (!opener || !evalIn(opener, `window.open(${JSON.stringify(url)}, "_blank"); true`)) seedTab(pool, url);
    let made: Target | undefined;
    for (let i = 0; i < 40 && !made; i++) { made = t3Targets().find((t) => t.type === "webview" && t.url.includes(mark)); if (!made) sleepMs(500); }
    if (!made) { writePool(pool); t3Error = "T3 did not open a tab for the machine"; return ""; }
    pool.tabs.push(made.id);
    writePool(pool);
    return tryLock(made.id) ? made.id : "";
  });
}
let bindError = "";
function bind(page: string): boolean {
  if (!page) return true;
  if (page === current) return true;
  const r = ask(["--pin-tab", "tab", page], true);
  if (r.success) current = page; else bindError = String(r.error ?? "no answer").slice(0, 200);
  return r.success === true;
}
/** A new window in the machine's Chrome, made over Chrome's own debugging socket; its id, or "" when Chrome did not answer. */
function newWindow(): string {
  if (backend() === "machine") {
    const mark = `mk-${process.pid}-${Date.now()}`;
    try { execFileSync("/usr/bin/curl", ["-s", "-m", "5", `http://127.0.0.1:${MB_CTRL}/new?url=${encodeURIComponent(`about:blank#${mark}`)}`], { encoding: "utf8" }); } catch { return ""; }
    for (let i = 0; i < 30; i++) {
      try { const t = (JSON.parse(execFileSync("/usr/bin/curl", ["-s", "-m", "5", `http://127.0.0.1:${MB_PORT}/json/list`], { encoding: "utf8" })) as Target[]).find((x) => String(x.url ?? "").includes(mark)); if (t) return t.id; } catch { /* not yet */ }
      sleepMs(300);
    }
    return "";
  }
  const js = `const v = await (await fetch("http://127.0.0.1:${PORT}/json/version")).json();
const ws = new WebSocket(v.webSocketDebuggerUrl);
ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Target.createTarget", params: { url: "about:blank", newWindow: true } }));
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === 1) { console.log(d.result?.targetId ?? ""); ws.close(); process.exit(0); } };
ws.onerror = () => process.exit(3);
setTimeout(() => process.exit(2), 8000);`;
  try { return execFileSync(process.execPath, ["--input-type=module", "-e", js], { encoding: "utf8", timeout: 12_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; }
}
/** Close one of this run's tabs: through the engine, and if that does not answer, through Chrome's own address for it. True when it is gone. */
function closeTab(id: string): boolean {
  if (ask(["tab", "close", id], true, 20_000).success) return true;
  try { execFileSync("/usr/bin/curl", ["-s", "-m", "5", `http://127.0.0.1:${port()}/json/close/${id}`], { encoding: "utf8" }); } catch { /* Chrome is gone: so is the tab */ }
  try { return !(JSON.parse(execFileSync("/usr/bin/curl", ["-s", "-m", "5", `http://127.0.0.1:${port()}/json/list`], { encoding: "utf8" })) as { id?: string }[]).some((t) => t.id === id); } catch { return true; }
}
/**
 * Pressing Escape in this Chrome sometimes opens an "About Chrome" tab of its own (chrome://settings/help; measured 16 Nov 2026, one per window
 * at the first Escape). They are never a run's page: every one is closed when a run ends, so they can't pile up.
 */
function sweep(): void {
  try {
    const pages = JSON.parse(execFileSync("/usr/bin/curl", ["-s", "-m", "5", `http://127.0.0.1:${port()}/json/list`], { encoding: "utf8" })) as { id?: string; type?: string; url?: string }[];
    for (const t of pages) if (t.type === "page" && t.id && /^chrome:\/\/settings\/help/.test(t.url ?? "")) execFileSync("/usr/bin/curl", ["-s", "-m", "5", `http://127.0.0.1:${PORT}/json/close/${t.id}`], { encoding: "utf8" });
  } catch { /* Chrome is not running: nothing to sweep */ }
}
/** A T3 tab is never closed (T3 would not let it be): it is emptied and given back to the pool. */
function giveBack(id: string): void {
  if (connected && bind(id)) ask(["open", "about:blank"], true, 20_000);
  unlock(id);
  if (current === id) current = "";
}
function leave(): void {
  if (backend() === "t3") { for (const t of mine) giveBack(t); mine.clear(); current = ""; if (connected) { engine(["close"], 20_000); connected = false; } return; }
  for (const t of mine) closeTab(t);
  sweep();
  mine.clear(); current = "";
  if (connected) { engine(["close"], 20_000); connected = false; } // ends this run's engine session; the Chrome itself stays for the next run
}
process.on("exit", () => { try { if (connected || mine.size) leave(); } catch { /* going down anyway */ } });

function chrome(args: string[]): BrowserResult {
  const c = parseCall(args.filter((a) => a !== "--json"));
  const plan = toEngine(c);
  if ("own" in plan && backend() === "t3") {
    if (plan.own === "status") { const up = t3Up(); return { ok: true, result: { app: { running: up, desktopWindowStatus: up ? "available" : "none" }, runtime: { reachable: up } } }; }
    if (plan.own === "tab list") return { ok: t3Up() };
    if (plan.own === "tab create") {
      if (!connect()) return { ok: false, error: "T3 Code is not running with the machine's browser switch" };
      const id = t3Borrow();
      if (!id) return { ok: false, error: t3Error || "no machine tab in T3" };
      mine.add(id); current = "";
      let pinned = bind(id);
      for (let i = 0; i < 8 && !pinned && !/tab_locked/.test(bindError); i++) { sleepMs(400); pinned = bind(id); }
      if (!pinned) { unlock(id); mine.delete(id); return { ok: false, error: `the T3 tab could not be pinned (${bindError})` }; }
      const url = str(c.flags.url);
      ask(["open", url || "about:blank"], true);
      return { ok: true, result: { browserPageId: id } };
    }
    if (plan.own === "tab close") {
      const id = c.page || current;
      if (!id) return { ok: true };
      giveBack(id); mine.delete(id);
      if (!mine.size) leave();
      return { ok: true };
    }
    return { ok: false, error: `the machine's browser has no "${plan.own}"` };
  }
  if ("own" in plan) {
    if (plan.own === "status") { const up = ensureChrome(); return { ok: true, result: { app: { running: up, desktopWindowStatus: up ? "available" : "none" }, runtime: { reachable: up } } }; }
    if (plan.own === "tab list") return { ok: chromeUp() };
    if (plan.own === "tab create") {
      if (!connect()) return { ok: false, error: "the machine's Chrome did not start" };
      // Its own WINDOW, not a tab beside the others: only the front tab of a window counts as in view, and a page that is not in view gets a
      // short list from Instagram (about 15 chats, measured in Orca on 14 Nov 2026) and slowed timers. Tested 16 Nov: two runs, two windows,
      // both pages "visible" at once.
      // The window is made by asking Chrome itself, which answers with that window's own id: the run then pins exactly that one. (The engine's
      // `window new` names the new tab by a number, and with three runs starting in the same second the number pointed at another run's tab;
      // the engine refused the pin, "tab_locked: pinned by session …", so nothing was shared, but two of three runs got no tab. 16 Nov 2026.)
      const id = newWindow();
      if (!id) return { ok: false, error: "Chrome did not open a window for this run" };
      mine.add(id); current = "";
      // the engine learns of the new window a moment after Chrome made it
      let pinned = bind(id);
      for (let i = 0; i < 8 && !pinned && !/tab_locked/.test(bindError); i++) { sleepMs(400); pinned = bind(id); }
      // a session that was closed (the run's last tab went) and connected again does not learn of new windows: "No tab with target id"
      // (19 Nov 2026, the Swedish email lane stopped after 2 sends). A fresh engine session sees them.
      if (!pinned && /No tab with target id/i.test(bindError)) {
        engine(["close"], 20_000); connected = false; current = "";
        if (connect()) { pinned = bind(id); for (let i = 0; i < 6 && !pinned && !/tab_locked/.test(bindError); i++) { sleepMs(500); pinned = bind(id); } }
      }
      if (!pinned) {
        closeTab(id); // the engine says "closed" for a window it never knew; Chrome's own address closes it for sure (two blank windows were left 19 Nov)
        { try { execFileSync("/usr/bin/curl", ["-s", "-m", "5", `http://127.0.0.1:${port()}/json/close/${id}`], { encoding: "utf8" }); } catch { /* gone */ } }
        mine.delete(id); return { ok: false, error: `the new tab could not be pinned (${bindError})` };
      }
      const url = str(c.flags.url);
      if (url && url !== "about:blank") ask(["open", url], true);
      return { ok: true, result: { browserPageId: id } };
    }
    if (plan.own === "tab close") {
      const id = c.page || current;
      if (!id) return { ok: true };
      const gone = closeTab(id);
      mine.delete(id); if (current === id) current = "";
      if (!mine.size) leave();
      return gone ? { ok: true } : { ok: false, error: "the tab did not close" };
    }
    return { ok: false, error: `the machine's browser has no "${plan.own}"` };
  }
  if (!connected && !connect()) return { ok: false, error: backend() === "t3" ? "T3 Code is not running with the machine's browser switch" : "the machine's Chrome is not running" };
  if (c.page && !bind(c.page)) return { ok: false, error: `tab ${c.page.slice(0, 8)} is gone` };
  if (!current) return { ok: false, error: "no tab is open for this run" };
  if ("poll" in plan) {
    const end = Date.now() + plan.poll.ms;
    for (;;) {
      const r = ask(["eval", plan.poll.js], true, 30_000);
      if (r.success && (r.data?.result === true || r.data?.result === "true")) return { ok: true, result: { waited: true } };
      if (Date.now() >= end) return { ok: false, error: "timed out waiting" };
      sleepMs(500);
    }
  }
  const readOnly = ["open", "eval", "snapshot"].includes(plan.argv[0]);
  const r = ask(plan.argv, readOnly);
  if (!r.success) return { ok: false, error: r.error ?? "failed" };
  const d = r.data ?? {};
  if (c.cmd === "eval") return { ok: true, result: { result: d.result } };
  if (c.cmd === "snapshot") return { ok: true, result: { refs: d.refs ?? {}, snapshot: d.snapshot ?? "", browserPageId: current } };
  return { ok: true, result: d };
}

function orcaCli(args: string[]): BrowserResult {
  try { return JSON.parse(execFileSync(ORCA, [...args, "--json"], { encoding: "utf8", timeout: 90_000, stdio: ["ignore", "pipe", "pipe"] })) as BrowserResult; }
  catch (e) { const stdout = (e as { stdout?: string }).stdout ?? ""; try { return JSON.parse(stdout) as BrowserResult; } catch { return { ok: false, error: String((e as Error).message).slice(0, 300) }; } }
}

/** One browser step, said in Orca's words, answered in Orca's shape, whichever browser is behind it. */
export function browser(...args: string[]): BrowserResult {
  return backend() === "orca" ? orcaCli(args) : chrome(args);
}

// ── by hand: `npx tsx scripts/sender/browser.mts <login|logged|stop|which>` ─────────────────────────────────────────────────────────────────
const SITES: [string, string, string][] = [
  ["Instagram", "https://www.instagram.com/direct/inbox/", `!/accounts\\/login/.test(location.href) && !document.querySelector('input[name="username"]')`],
  ["Facebook", "https://www.facebook.com/messages/", `!/login/.test(location.pathname) && !document.querySelector('input[name="pass"]')`],
  ["LinkedIn", "https://www.linkedin.com/messaging/", `!/\\/(login|uas|checkpoint|authwall)/.test(location.pathname)`],
  ["Gmail", "https://mail.google.com/mail/u/0/#inbox", `/^mail\\.google\\.com$/.test(location.host)`],
];
/** Is the debugging-port Chrome, or a login window on the same profile, running? Chrome allows one process per profile folder. */
// "--" first: the pattern itself begins with two dashes and pgrep would read it as an option (16 Nov 2026: "stop" stopped nothing and said it had)
const profileBusy = (): boolean => { try { return execFileSync("/usr/bin/pgrep", ["-f", "--", `--user-data-dir=${PROFILE}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().length > 0; } catch { return false; } };
/** Stop the machine's Chrome (and a login window on its profile). True when nothing holds the profile any more. */
export function stopChrome(): boolean {
  try { execFileSync("/usr/bin/pkill", ["-f", "--", `--user-data-dir=${PROFILE}`], { stdio: "ignore" }); } catch { /* not running */ }
  for (let i = 0; i < 20 && profileBusy(); i++) sleepMs(500);
  return !profileBusy();
}
/** Which of the four sites the machine's profile is logged in to (opens each once, in the windowless Chrome). */
export function loggedIn(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const prev = process.env.MACHINE_BROWSER; process.env.MACHINE_BROWSER = backend() === "orca" ? "chrome" : backend();
  try {
    const t = browser("tab", "create", "--url", "about:blank");
    if (!t.ok) { for (const [n] of SITES) out[n] = false; return out; }
    for (const [name, url, ok] of SITES) {
      browser("goto", "--url", url); browser("wait", "--load", "load", "--timeout", "30000"); sleepMs(4000);
      out[name] = String((browser("eval", "--expression", ok).result as { result?: unknown } | undefined)?.result) === "true";
    }
    browser("tab", "close");
  } finally { if (prev === undefined) delete process.env.MACHINE_BROWSER; else process.env.MACHINE_BROWSER = prev; }
  return out;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const what = process.argv[2] ?? "which";
  if (what === "which") console.log(`browser: ${backend()} · machine browser ${version(MB_PORT)?.Browser ? "on" : "off"} · T3 browser switch ${t3Up() ? "on" : "off"} · the machine's Chrome ${chromeUp() ? "is running" : "is not running"} · T3 tab pool ${JSON.stringify(readPool())}`);
  else if (what === "stop") console.log(stopChrome() ? "the machine's Chrome is stopped" : "the machine's Chrome is STILL running");
  else if (what === "logged") console.log(JSON.stringify(loggedIn()));
  else if (what === "login") {
    // a normal window on the machine's profile, with NO debugging port and nothing attached: he logs in, closes the window, done
    stopChrome();
    fs.mkdirSync(PROFILE, { recursive: true });
    spawn("/usr/bin/open", ["-n", "-a", "Google Chrome", "--args", `--user-data-dir=${PROFILE}`, "--no-first-run", "--no-default-browser-check", ...SITES.map((s) => s[1])], { detached: true, stdio: "ignore" }).unref();
    console.log("a Chrome window is open on the machine's profile: log in to Instagram, Facebook, LinkedIn and Gmail, then close that window");
  } else { console.error("browser.mts <which|login|logged|stop>"); process.exit(1); }
}
