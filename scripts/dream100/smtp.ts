// Free mailbox verification: ask the recipient's own mail server whether an address exists.
//
// One connection per domain: EHLO, MAIL FROM:<>, then RCPT TO for a random never-real address
// (the catch-all probe) followed by each candidate. Nothing is ever sent — the session QUITs
// before DATA.
//
// What the answers mean:
//   250 to the random probe   → catch-all: the server accepts everything, so "accepted" proves nothing
//   250 to a candidate        → valid (only when the probe was rejected)
//   550/553 + 5.1.x           → invalid
//   4xx, 5.7.x, timeouts      → unknown — usually greylisting or a residential-IP block (Microsoft 365
//                               rejects home IPs outright). Unknown is NOT invalid; those go to the
//                               hosted verifier instead.

import { promises as dns } from "node:dns";
import net from "node:net";
import os from "node:os";

export type SmtpVerdict = "valid" | "invalid" | "catchall" | "unknown" | "no_mx";

export interface DomainCheck {
  domain: string;
  mx: string | null;
  provider: string;            // google | microsoft | other — explains a wall of "unknown"
  catchAll: boolean | null;
  results: Record<string, { verdict: SmtpVerdict; code: number | null; line: string }>;
  error?: string;
}

const HELO = process.env.DREAM100_HELO || (os.hostname().includes(".") ? os.hostname() : "localhost.localdomain");
const TIMEOUT = 12_000;

export async function mxFor(domain: string): Promise<string | null> {
  try {
    const mx = await dns.resolveMx(domain);
    if (mx.length) return mx.sort((a, b) => a.priority - b.priority)[0].exchange;
  } catch {}
  try {
    const a = await dns.resolve4(domain);
    if (a.length) return domain; // RFC 5321 implicit MX
  } catch {}
  return null;
}

const providerOf = (mx: string | null) =>
  !mx ? "none"
  : /google|googlemail/i.test(mx) ? "google"
  : /outlook|protection\.outlook|microsoft/i.test(mx) ? "microsoft"
  : /zoho/i.test(mx) ? "zoho"
  : /mimecast|pphosted|proofpoint|barracuda|messagelabs/i.test(mx) ? "gateway"
  : "other";

/** Line-oriented SMTP client that resolves with the final line of each (possibly multi-line) reply. */
class Session {
  private buf = "";
  private waiters: ((l: string) => void)[] = [];
  private sock: net.Socket;
  private dead: string | null = null;
  constructor(host: string) {
    this.sock = net.connect({ host, port: 25 });
    this.sock.setTimeout(TIMEOUT);
    this.sock.setEncoding("utf8");
    this.sock.on("data", (d: string) => {
      this.buf += d;
      let i: number;
      while ((i = this.buf.indexOf("\n")) !== -1) {
        const line = this.buf.slice(0, i).replace(/\r$/, "");
        this.buf = this.buf.slice(i + 1);
        // "250-..." is a continuation; "250 ..." ends the reply.
        if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) this.waiters.shift()?.(line);
      }
    });
    // Once the socket is gone, every later read must answer at once — a waiter queued after the
    // close would otherwise never resolve and the whole run hangs.
    const fail = (why: string) => { this.dead ??= why; for (const w of this.waiters.splice(0)) w(`000 ${why}`); };
    this.sock.on("timeout", () => { fail("timeout"); this.sock.destroy(); });
    this.sock.on("error", (e) => fail(e.message));
    this.sock.on("close", () => fail("closed"));
  }
  next(): Promise<string> {
    if (this.dead) return Promise.resolve(`000 ${this.dead}`);
    return new Promise((res) => {
      this.waiters.push(res);
      setTimeout(() => { const i = this.waiters.indexOf(res); if (i !== -1) { this.waiters.splice(i, 1); res("000 timeout"); } }, TIMEOUT);
    });
  }
  async cmd(c: string): Promise<string> {
    const p = this.next();
    if (!this.dead) { try { this.sock.write(c + "\r\n"); } catch {} }
    return p;
  }
  close() {
    try { this.sock.write("QUIT\r\n"); } catch {}
    setTimeout(() => this.sock.destroy(), 300);
  }
}

const codeOf = (l: string) => Number(l.slice(0, 3)) || null;

function verdictOf(line: string): SmtpVerdict {
  const c = codeOf(line) ?? 0;
  if (c === 250 || c === 251) return "valid";
  if (c >= 500 && c < 600) {
    // 5.7.x / spam / blocklist / policy wording = they refused US, not the address.
    if (/5\.7\.\d|block|spamhaus|policy|reputation|not allowed|denied|banned|rbl|dnsbl|client host/i.test(line)) return "unknown";
    return "invalid";
  }
  return "unknown";
}

export async function verifyDomain(domain: string, emails: string[]): Promise<DomainCheck> {
  const mx = await mxFor(domain);
  const out: DomainCheck = { domain, mx, provider: providerOf(mx), catchAll: null, results: {} };
  const unknownAll = (why: string, verdict: SmtpVerdict = "unknown") => {
    for (const e of emails) out.results[e] = { verdict, code: null, line: why };
    out.error = why;
    return out;
  };
  if (!mx) return unknownAll("no MX record", "no_mx");

  const s = new Session(mx);
  try {
    const banner = await s.next();
    if (codeOf(banner) !== 220) return unknownAll(`banner: ${banner}`);
    let r = await s.cmd(`EHLO ${HELO}`);
    if (codeOf(r) !== 250) r = await s.cmd(`HELO ${HELO}`);
    if (codeOf(r) !== 250) return unknownAll(`helo: ${r}`);
    r = await s.cmd("MAIL FROM:<>");
    if (codeOf(r) !== 250) return unknownAll(`mail from: ${r}`);

    const probe = `zz${Math.random().toString(36).slice(2, 10)}q7@${domain}`;
    const pr = await s.cmd(`RCPT TO:<${probe}>`);
    const pv = verdictOf(pr);
    if (pv === "unknown") {
      // The server won't answer honestly for a fake address, so it won't for real ones either.
      return unknownAll(`probe: ${pr}`);
    }
    out.catchAll = pv === "valid";

    for (const e of emails) {
      const line = await s.cmd(`RCPT TO:<${e}>`);
      let v = verdictOf(line);
      if (v === "valid" && out.catchAll) v = "catchall";
      out.results[e] = { verdict: v, code: codeOf(line), line: line.slice(0, 160) };
      if (codeOf(line) === 421 || codeOf(line) === 0) {
        // Connection dropped mid-run (rate limit) — everything after is unknown, not invalid.
        for (const rest of emails.filter((x) => !out.results[x])) out.results[rest] = { verdict: "unknown", code: null, line: "connection dropped" };
        break;
      }
    }
    return out;
  } catch (e) {
    return unknownAll(String(e));
  } finally {
    s.close();
  }
}

/** Run verifyDomain over many domains with a small concurrency cap. */
export async function verifyMany(jobs: { domain: string; emails: string[] }[], concurrency = 4): Promise<Map<string, DomainCheck>> {
  const out = new Map<string, DomainCheck>();
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
      while (i < jobs.length) {
        const j = jobs[i++];
        // Max ~10 RCPTs per connection; servers start tarpitting past that.
        const chunks: string[][] = [];
        for (let k = 0; k < j.emails.length; k += 10) chunks.push(j.emails.slice(k, k + 10));
        const parts: DomainCheck[] = [];
        for (const c of chunks.length ? chunks : [[]]) parts.push(await verifyDomain(j.domain, c));
        out.set(j.domain, { ...parts[0], results: Object.assign({}, ...parts.map((x) => x.results)) });
      }
    })
  );
  return out;
}
