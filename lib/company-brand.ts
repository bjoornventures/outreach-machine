// Pull a company's real logo off their own website.
//
// WHY THIS EXISTS
//
// Every LinkedIn company-logo URL we hold is DEAD. They are signed `media.licdn.com` links that
// expire, and on 2026-09-06 all four sampled leads returned HTTP 403. So no banner has ever used
// the real LinkedIn logo — every mark that appeared came from a favicon guessed off a domain, and
// every colour palette came from that same favicon.
//
// That is how Patrik Pike's banner ended up carrying an American company's maroon "W". Her
// employer, a Stockholm analytics firm, was matched by NAME SEARCH to `wingspan.app`. The favicon
// was fetched, the palette derived from it, and the wrong company's brand went out under her name.
//
// So this module does two things a favicon cannot:
//   1. VERIFIES the domain actually belongs to the company, by reading the page and looking for
//      the company's own name in the title, og:site_name or body. wingspan.app would fail that.
//   2. Returns a REAL logo — og:image, apple-touch-icon, a <link rel="icon"> with a usable size,
//      or an <img> in the header whose src/alt says "logo" — instead of a 256px icon.

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";

export interface CompanyBrand {
  /** Absolute URL of the best logo found, or null. */
  logoUrl: string | null;
  /** True when the page's own text confirms this domain belongs to the company we asked about. */
  verified: boolean;
  /** Why it was rejected, for logging. */
  reason: string | null;
  /**
   * Brand colours read off the site's own CSS, strongest first.
   *
   * ⚠ WHY THIS MATTERS MORE THAN IT SOUNDS. The palette was derived from the LOGO alone, so any
   * company with a monochrome mark got a monochrome banner — Hey Sid's logo is black-and-white, so
   * their banner came out flat black while their actual site runs a warm amber gradient, which is
   * exactly the thing that makes Blake's own banner look designed. A logo is one asset; the site
   * is the brand system.
   */
  colors: string[];
  /**
   * Typefaces the site actually sets, headings first — from @font-face names, font-family
   * declarations and any Google Fonts <link>. Their real type is a bigger part of "looks like their
   * brand" than any colour, and it was never looked at.
   */
  fonts: string[];
}

/** Strip legal suffixes and punctuation so "Wingspan AB" matches "wingspan". */
function nameTokens(company: string): string[] {
  return company
    .toLowerCase()
    .replace(/\b(ab|as|aps|oy|a\/s|ltd|limited|inc|llc|gmbh|plc|holding|group|sverige|sweden)\b/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3);
}

function absolutise(src: string, base: string): string | null {
  try { return new URL(src, base).toString(); } catch { return null; }
}

/**
 * Fetch the homepage and extract a verified logo.
 *
 * Deliberately ONE request with a short timeout: this runs inside banner generation, which already
 * costs a design pass, and a slow corporate site must not hold the batch. A failure returns
 * `{ logoUrl: null, verified: false }` and the caller falls back to what it had.
 */
export async function fetchCompanyBrand(
  website: string | null | undefined,
  companyName: string | null | undefined,
  /**
   * How the company was resolved, and where the PROSPECT is. Together these decide how much
   * corroboration the domain needs before we trust it — see the market check below.
   */
  opts: {
    resolvedBy?: "url" | "name" | null;
    countryCode?: string | null;
    /** Internal: set on the ccTLD retry below so it can never recurse a second time. */
    __retried?: boolean;
  } = {},
): Promise<CompanyBrand> {
  if (!website) return { logoUrl: null, verified: false, reason: "no website", colors: [], fonts: [] };

  let url: URL;
  try { url = new URL(website.startsWith("http") ? website : `https://${website}`); }
  catch { return { logoUrl: null, verified: false, reason: "unparseable website", colors: [], fonts: [] }; }

  let html: string;
  try {
    const r = await fetch(url.toString(), {
      redirect: "follow",
      headers: { "user-agent": UA, accept: "text/html,*/*" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) return { logoUrl: null, verified: false, reason: `HTTP ${r.status}`, colors: [], fonts: [] };
    html = (await r.text()).slice(0, 400_000);
  } catch (e) {
    return { logoUrl: null, verified: false, reason: e instanceof Error ? e.message : "fetch failed", colors: [], fonts: [] };
  }

  // ── 1. does this site actually belong to the company? ──────────────────────────────────────
  //
  // The check that would have caught wingspan.app. A single shared token is enough ("Wingspan" in
  // the title) but it must be a real token, not a two-letter fragment — see nameTokens.
  const tokens = nameTokens(companyName ?? "");
  const haystack = [
    /<title[^>]*>([\s\S]{0,300}?)<\/title>/i.exec(html)?.[1] ?? "",
    /<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']{0,120})["']/i.exec(html)?.[1] ?? "",
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']{0,300})["']/i.exec(html)?.[1] ?? "",
    url.hostname,
  ].join(" ").toLowerCase();

  const nameMatches = tokens.length === 0 || tokens.some((t) => haystack.includes(t));
  if (!nameMatches) {
    return { logoUrl: null, verified: false, reason: `page does not mention "${companyName}" — wrong company`, colors: [], fonts: [] };
  }

  // ⚠ A NAME MATCH IS NOT ENOUGH WHEN THE COMPANY WAS FOUND BY NAME.
  //
  // `wingspan.app` — the American company the name-search wrongly picked for a Stockholm analytics
  // firm — passes the name check, because it is also genuinely called Wingspan. Two companies, one
  // name, and the wrong one's maroon brand went out on a Swedish prospect's banner.
  //
  // So when the company was NOT resolved from its own LinkedIn URL, the domain must also corroborate
  // the prospect's MARKET: either the country's ccTLD, or the page carrying that language. A URL-
  // resolved company skips this — that domain came off the company page attached to their real job.
  const cc = (opts.countryCode ?? "").toUpperCase();
  if (opts.resolvedBy !== "url" && cc === "SE") {
    // ⚠ THE TEST IS "DOES THIS SITE BELONG TO A SWEDISH COMPANY", NOT "IS THIS SITE IN SWEDISH".
    //
    // The first version demanded a .se domain or Swedish prose and rejected streamanalyze.com and
    // heysid.com — both genuinely Swedish, both on .com, both publishing in English, which is
    // ordinary for Nordic B2B. A check that rejects the right answer is worse than no check.
    //
    // Mentioning the country or a major city is the signal that actually separates them: a Swedish
    // company names where it is (offices, contact page, "Stockholm-based"), and the American
    // fintech at wingspan.app never does.
    const svTld = url.hostname.endsWith(".se");
    const mentionsSweden = /\b(sweden|sverige|stockholm|göteborg|gothenburg|malmö|malmo|uppsala|linköping|västerås|örebro|lund|umeå|nordic|scandinavia)\b/i
      .test(html);
    if (!svTld && !mentionsSweden) {
      // ⚠ REJECTING IS CORRECT BUT NOT SUFFICIENT. Patrik Pike's LinkedIn points at wingspan.app —
      // the American company — so the check fires and her banner falls back to black and white,
      // losing the navy and mint her actual employer uses. The Swedish company is nearly always
      // sitting on the ccTLD, so try that once before giving up. The retry runs the SAME
      // verification, so a wrong guess is still rejected; the only thing that changes is that a
      // right one is now findable.
      const token = nameTokens(companyName ?? "")[0];
      if (!opts.__retried && token) {
        const retry = await fetchCompanyBrand(`https://${token}.se`, companyName, { ...opts, __retried: true });
        if (retry.verified) {
          console.log(`[company-brand] ${companyName}: ${url.hostname} rejected → found ${token}.se instead.`);
          return retry;
        }
      }
      return {
        logoUrl: null, verified: false,
        reason: `${url.hostname} never mentions Sweden and the company was matched by name — probably a different "${companyName}"`,
        colors: [],
        fonts: [],
      };
    }
  }

  // ── 2. the logo, best source first ─────────────────────────────────────────────────────────
  const base = url.toString();
  const candidates: (string | null)[] = [
    // A header <img> whose src or alt calls itself a logo is nearly always the real wordmark.
    (() => {
      const m = /<img[^>]+(?:src|data-src)=["']([^"']+)["'][^>]*>/gi;
      let hit: RegExpExecArray | null;
      while ((hit = m.exec(html))) {
        const tag = hit[0].toLowerCase();
        if (/logo/.test(tag) && !/sprite|placeholder/.test(tag)) return absolutise(hit[1], base);
      }
      return null;
    })(),
    // Apple touch icons are 180px+ and usually the brand mark on its brand colour.
    (() => {
      const m = /<link[^>]+rel=["'][^"']*apple-touch-icon[^"']*["'][^>]*>/i.exec(html)?.[0];
      const href = m ? /href=["']([^"']+)["']/i.exec(m)?.[1] : null;
      return href ? absolutise(href, base) : null;
    })(),
    // og:image is a real image, though it may be a photo rather than a mark — last of the good ones.
    (() => {
      const c = /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1]
        ?? /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i.exec(html)?.[1];
      return c ? absolutise(c, base) : null;
    })(),
    (() => {
      const m = /<link[^>]+rel=["'][^"']*\bicon\b[^"']*["'][^>]*>/i.exec(html)?.[0];
      const href = m ? /href=["']([^"']+)["']/i.exec(m)?.[1] : null;
      return href ? absolutise(href, base) : null;
    })(),
  ];

  // ⚠ PREFER VECTOR. A raster logo is usually exported WITH its background baked in — Hey Sid's
  // site serves a PNG on a dark tile, which lands on the banner as a little photo-looking box
  // instead of a mark. An SVG wordmark is transparent, scales to any size on a 1584x396 canvas,
  // and is what makes the difference between "a logo" and "a screenshot of a logo".
  const found = candidates.filter(Boolean) as string[];
  const svg = found.find((c) => /\.svg(\?|$)/i.test(c));

  // ── 3. the brand's colours, from the site's own CSS ────────────────────────────────────────
  const { colors, fonts } = await extractBrandStyle(html, base);

  if (svg) return { logoUrl: svg, verified: true, reason: null, colors, fonts };
  if (found.length) return { logoUrl: found[0], verified: true, reason: null, colors, fonts };
  return { logoUrl: null, verified: true, reason: "no logo found on the page", colors, fonts };
}

/** #abc / #aabbcc / rgb(1,2,3) → "#aabbcc", or null. */
function normaliseColor(raw: string): string | null {
  const t = raw.trim().toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(t);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  if (/^#[0-9a-f]{6}$/.test(t)) return t;
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/.exec(t);
  if (rgb) {
    const [r, g, b] = [rgb[1], rgb[2], rgb[3]].map((n) => Math.min(255, parseInt(n, 10)));
    return `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
  }
  return null;
}

/** Saturation and lightness, 0–1, from a #rrggbb string. */
function satLight(hex: string): { s: number; l: number } {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  return { s, l };
}

/**
 * Rank the brand colours a site actually uses.
 *
 * Reads the inline markup we already have, plus up to two same-origin stylesheets — that is where
 * a modern site keeps its brand tokens (`--brand: #ff6a1a`). Greys, near-black and near-white are
 * dropped: every site is full of them and none of them is a brand accent. A colour declared as a
 * CSS custom property is weighted heavily, because a name like `--primary` is the brand telling us
 * directly which colour it considers its own.
 */
async function extractBrandStyle(html: string, base: string): Promise<{ colors: string[]; fonts: string[] }> {
  let css = "";
  try {
    const hrefs = [...html.matchAll(/<link[^>]+rel=["']stylesheet["'][^>]*>/gi)]
      .map((m) => /href=["']([^"']+)["']/i.exec(m[0])?.[1])
      .map((h) => (h ? absolutise(h, base) : null))
      .filter((h): h is string => Boolean(h) && new URL(h!).origin === new URL(base).origin)
      .slice(0, 2);
    for (const h of hrefs) {
      const r = await fetch(h, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(6_000) });
      if (r.ok) css += (await r.text()).slice(0, 300_000);
    }
  } catch { /* stylesheets are a bonus; the inline markup alone still yields colours */ }

  const counts = new Map<string, number>();
  const bump = (raw: string, weight: number) => {
    const c = normaliseColor(raw);
    if (!c) return;
    const { s, l } = satLight(c);
    // A brand accent is chromatic and mid-toned. Greys, black and white are page furniture.
    if (s < 0.28 || l < 0.12 || l > 0.9) return;
    counts.set(c, (counts.get(c) ?? 0) + weight);
  };

  // The site telling us its colour outright.
  const theme = /<meta[^>]+name=["']theme-color["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1];
  if (theme) bump(theme, 12);

  // Named brand tokens: `--brand`, `--primary`, `--accent` and friends.
  for (const m of (html + css).matchAll(/--[\w-]*(brand|primary|accent|main|theme)[\w-]*\s*:\s*([^;}]{3,30})/gi)) {
    bump(m[2], 8);
  }
  // Everything else, by frequency.
  for (const m of (html + css).matchAll(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b|rgba?\([^)]{5,40}\)/g)) {
    bump(m[0], 1);
  }

  // ── typefaces ───────────────────────────────────────────────────────────────────────────────
  //
  // Type carries brand identity at least as strongly as colour, and the designer was picking a
  // Google font by vibe ("a grotesk for tech") with no idea what the company actually uses. Three
  // sources, best first: a Google Fonts <link> names the family outright; @font-face names a
  // licensed or custom family we can at least match against; font-family declarations catch the rest.
  const fontCounts = new Map<string, number>();
  const addFont = (raw: string, weight: number) => {
    let name = raw
      .replace(/["']/g, "")
      .replace(/!important/gi, "")
      .replace(/var\([^)]*\)/gi, "")   // `var(--font-primary)` names nothing
      .trim();
    // Next.js emits hashed local names: `__Lora_2bf810`, `__Manrope_f661ed`. The family is in there.
    const hashed = /^__([A-Za-z][A-Za-z_]*?)(?:_Fallback)?_[0-9a-z]{4,}$/i.exec(name);
    if (hashed) name = hashed[1].replace(/_/g, " ");
    // Icon fonts and fallback aliases are not brand typefaces, and telling the designer a company
    // "sets its type in FontAwesome" is worse than telling it nothing.
    if (/^(font ?awesome|fa[- ]|eicons|etmodules|dashicons|slick|swiper|revicons|ionicons|feather|material icons|bootstrap-?icons|glyphicons)/i.test(name)) return;
    if (/\bfallback\b/i.test(name)) return;
    // Drop the generic fallbacks and the system stacks — they describe nothing.
    if (!name || name.length > 40) return;
    if (/^(inherit|initial|unset|serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z-]+|-apple-system|blinkmacsystemfont|segoe ui|helvetica( neue)?|arial|roboto|noto [a-z ]+|apple color emoji|segoe ui emoji|symbol)$/i.test(name)) return;
    fontCounts.set(name, (fontCounts.get(name) ?? 0) + weight);
  };
  for (const m of html.matchAll(/fonts\.googleapis\.com\/css2?\?([^"'>]+)/gi)) {
    for (const f of m[1].matchAll(/family=([^&:]+)/g)) addFont(decodeURIComponent(f[1]).replace(/\+/g, " "), 10);
  }
  for (const m of (html + css).matchAll(/@font-face[^}]*font-family\s*:\s*([^;}]+)/gi)) addFont(m[1], 8);
  for (const m of (html + css).matchAll(/font-family\s*:\s*([^;}]+)/gi)) addFont(m[1].split(",")[0], 1);

  return {
    colors: [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([c]) => c),
    fonts: [...fontCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([f]) => f),
  };
}
