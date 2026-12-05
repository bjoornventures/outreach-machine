// Sign the Mac's YouTube downloads in with a spare Google account (2 Nov 2026): YouTube blocks anonymous downloads after about an hour,
// and clips are what limits the volume. Writes a cookie file outside the repo; every yt-dlp call picks it up from there.
// Never use his main, personal brand or UKJI accounts: a block must only ever hit the spare one.
//
//   npx tsx scripts/dream100/yt-cookies.mts "Profile 16"     (macOS asks for Chrome Safe Storage the first time: Always Allow)
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
const { YT_COOKIES } = await import("../../lib/runtime");
const profile = process.argv[2];
if (!profile) { console.error('Which Chrome profile? npx tsx scripts/dream100/yt-cookies.mts "Profile 16"'); process.exit(1); }
mkdirSync(dirname(YT_COOKIES), { recursive: true });
execFileSync("yt-dlp", ["--cookies-from-browser", `chrome:${profile}`, "--cookies", YT_COOKIES, "--skip-download", "--print", "%(title)s", "https://www.youtube.com/watch?v=jNQXAC9IVRw"], { stdio: "inherit", timeout: 180_000 });
console.log(`Saved to ${YT_COOKIES}`);
