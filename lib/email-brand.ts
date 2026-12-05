// Derive a prospect's brand ACCENT color from their website — $0, no vision, no API. Used to tint
// the neutral "interview" caption preset with the prospect's color when we clip their interview,
// without needing their full brand kit. Best-effort: returns null → the preset's default is used.

/** Normalize a css color token to #RRGGBB, or null. */
function toHex(token: string): string | null {
  const t = token.trim().toLowerCase();
  let m = t.match(/^#([0-9a-f]{6})$/);
  if (m) return `#${m[1]}`;
  m = t.match(/^#([0-9a-f]{3})$/);
  if (m) return `#${m[1][0]}${m[1][0]}${m[1][1]}${m[1][1]}${m[1][2]}${m[1][2]}`;
  m = t.match(/^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
  if (m) {
    const [r, g, b] = [m[1], m[2], m[3]].map((n) => Math.max(0, Math.min(255, parseInt(n, 10))));
    return `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
  }
  return null;
}

/** Is this color a usable ACCENT (saturated + mid-lightness, not white/black/gray)? */
function isAccent(hex: string): boolean {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  return s > 0.28 && l > 0.16 && l < 0.86; // reject grays + near-black/near-white
}

/**
 * Extract a brand accent from raw HTML. Priority: theme-color meta → CSS accent/brand variables →
 * most-frequent saturated color in inline styles. Returns #RRGGBB or null.
 */
export function extractAccentFromHtml(html: string): string | null {
  if (!html) return null;

  // 1. <meta name="theme-color" content="#...">
  const theme = html.match(/<meta[^>]+name=["']theme-color["'][^>]+content=["']([^"']+)["']/i)
    ?? html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']theme-color["']/i);
  if (theme) { const h = toHex(theme[1]); if (h && isAccent(h)) return h; }

  // 2. CSS variables that name a brand/accent/primary color.
  for (const m of html.matchAll(/--(?:color-)?(?:primary|accent|brand|main|theme)[a-z-]*\s*:\s*([^;}"']+)/gi)) {
    const h = toHex(m[1]); if (h && isAccent(h)) return h;
  }

  // 3. Most frequent saturated color across inline styles / <style> blocks.
  const counts = new Map<string, number>();
  const tokenRe = /#[0-9a-fA-F]{3,6}\b|rgba?\([^)]+\)/g;
  for (const raw of html.match(tokenRe) ?? []) {
    const h = toHex(raw);
    if (h && isAccent(h)) counts.set(h, (counts.get(h) ?? 0) + 1);
  }
  if (counts.size) {
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }
  return null;
}

/** Fetch a site and derive its accent color (best-effort, never throws). */
export async function deriveAccentColor(website: string | null): Promise<string | null> {
  if (!website) return null;
  const full = /^https?:\/\//.test(website) ? website : `https://${website}`;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 12_000);
    const res = await fetch(full, { signal: ctrl.signal, headers: { "user-agent": "Mozilla/5.0 BjoornBot" } });
    clearTimeout(t);
    if (!res.ok) return null;
    return extractAccentFromHtml((await res.text()).slice(0, 400_000));
  } catch {
    return null;
  }
}
