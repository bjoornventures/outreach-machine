// The outreach machine's own browser (18 Nov 2026). Until then the machine borrowed a browser that belonged to something else: Orca's (gone),
// then T3 Code's (lost its debugging port on every T3 restart, and T3 can only be restarted when Adam is not working in it). This is a tiny
// Electron app that belongs to the machine alone: no Dock icon, no visible windows, one cookie store holding Adam's logins (copied once from
// T3's browser, Electron keeps them unencrypted), Chrome's debugging port on this Mac only (127.0.0.1:9353). launchd keeps it running
// (com.outreach.machinebrowser). Installed copy: ~/Library/Application Support/outreach/machine-browser/ (launchd cannot read ~/Documents).
// A small control port (127.0.0.1:9354) opens hidden windows: GET /new?url=… (Electron's CDP cannot create windows itself).
const { app, BrowserWindow, session } = require("electron");
const http = require("node:http");
const path = require("node:path");

const PORT = process.env.MB_PORT || "9353";
const CTRL = Number(process.env.MB_CTRL || 9354);
app.setPath("userData", path.join(__dirname, "data"));
app.commandLine.appendSwitch("remote-debugging-port", PORT);
app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
if (!app.requestSingleInstanceLock()) app.quit();

const PARTITION = "persist:machine";
const UA = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
const prefs = { partition: PARTITION, backgroundThrottling: false, contextIsolation: true, sandbox: true };

function open(url, show = false) {
  const w = new BrowserWindow({ show, width: 1280, height: 900, webPreferences: prefs });
  w.webContents.setUserAgent(UA);
  w.webContents.setAudioMuted(true);
  w.webContents.setWindowOpenHandler(() => ({ action: "allow", overrideBrowserWindowOptions: { show: false, width: 1280, height: 900, webPreferences: prefs } }));
  // a page may never pop a dialog that blocks the run
  w.webContents.on("will-prevent-unload", (e) => e.preventDefault());
  w.loadURL(url || "about:blank").catch(() => {});
  return w;
}

app.on("window-all-closed", () => { /* stays alive with no windows */ });
app.on("web-contents-created", (_e, wc) => { wc.setUserAgent(UA); wc.on("will-prevent-unload", (e) => e.preventDefault()); });
app.whenReady().then(() => {
  if (app.dock) app.dock.hide();
  session.fromPartition(PARTITION).setUserAgent(UA);
  open("about:blank#machine-0");
  http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/new") { const url = u.searchParams.get("url") || "about:blank"; if (!/^(https?:|about:)/.test(url)) { res.writeHead(400); return res.end("bad url"); } const w = open(url); res.end(JSON.stringify({ ok: true, wc: w.webContents.id })); return; }
    // GET /show?url=… : a VISIBLE window, only for Adam to look at or fix a login by hand (18 Nov: the Messenger PIN check)
    if (u.pathname === "/show") { const url = u.searchParams.get("url") || "about:blank"; if (!/^https?:/.test(url)) { res.writeHead(400); return res.end("bad url"); } const w = open(url, true); w.focus(); app.focus({ steal: true }); res.end(JSON.stringify({ ok: true, wc: w.webContents.id })); return; }
    if (u.pathname === "/health") { res.end(JSON.stringify({ ok: true, windows: BrowserWindow.getAllWindows().length, chrome: process.versions.chrome })); return; }
    res.writeHead(404); res.end();
  }).listen(CTRL, "127.0.0.1");
});
