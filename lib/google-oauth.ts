// Google OAuth for the dashboard's own calendar reads.
//
// Not the same thing as the Google connector in a Claude session: that one is bound to a chat and
// cannot run in the hourly cron. This is the dashboard holding its own refresh token so the board
// keeps itself honest without anyone being in the room.
//
// A refresh token is long-lived but not eternal. Two things kill it: the app being left in
// "Testing" on the Google Auth Platform (Google expires those after 7 days — publish to Production,
// unverified is fine for a single user), and the user revoking access. Both surface here as a 400
// with invalid_grant, which is reported as "re-run scripts/google-auth.mts" rather than as a
// mystery zero-events sync.

const TOKEN_URL = "https://oauth2.googleapis.com/token";

/** Read-only is all this needs: it looks at the diary, it never writes to it. */
export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";

/**
 * Gmail, also read-only — and `gmail.readonly` rather than `gmail.metadata` on purpose.
 *
 * Metadata scope returns headers only, which sounds like exactly enough (who, when, subject) and
 * is: the evidence loop matches on recipient + date and never needs a body. But metadata scope
 * cannot run a search query, so finding "sent mail to person-e49af@example.com" would mean listing
 * the whole mailbox and filtering locally, every hour. readonly can ask Gmail the question.
 *
 * ⚠ NOTHING IN THIS CODEBASE READS AN EMAIL BODY. The only fields lib/gmail.ts keeps are To, Date
 * and Subject; the body is never fetched, stored or sent anywhere. That restraint is a choice, not
 * an accident of scope, and it should stay true if this file ever grows.
 */
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

/**
 * ⚠ ADDING A SCOPE INVALIDATES THE EXISTING REFRESH TOKEN'S REACH, NOT THE TOKEN.
 *
 * The old token keeps working for CALENDAR and simply gets 403 on Gmail — which looks like a Gmail
 * bug rather than a missing consent. So `scripts/google-auth.mts` must be re-run and the new
 * refresh token pasted in, or the email half of the evidence loop silently does nothing.
 */
/**
 * Write scopes (18 Nov 2026): after an intro call the machine sends the Call 2 invite when it isn't in the diary yet,
 * and drafts (never sends) the follow-up questions in Gmail (lib/google-write.ts). Adam: "if we don't have booked the call
 * yet, then we make sure to send the invitation on Google Calendar."
 */
export const CALENDAR_EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events";
export const GMAIL_COMPOSE_SCOPE = "https://www.googleapis.com/auth/gmail.compose";

export const SCOPES = [CALENDAR_SCOPE, GMAIL_SCOPE, CALENDAR_EVENTS_SCOPE, GMAIL_COMPOSE_SCOPE].join(" ");

export interface GoogleCreds {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export function googleCreds(): GoogleCreds | null {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const refreshToken = process.env.GOOGLE_REFRESH_TOKEN?.trim();
  if (!clientId || !clientSecret || !refreshToken) return null;
  return { clientId, clientSecret, refreshToken };
}

/** Access tokens last an hour; the cron runs hourly. Cached so a burst of calls is one exchange. */
let cached: { token: string; expiresAt: number } | null = null;

export async function googleAccessToken(creds: GoogleCreds): Promise<string> {
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: creds.refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const body = (await res.json()) as { access_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !body.access_token) {
    const hint = body.error === "invalid_grant"
      ? " — the refresh token is dead (app still in Testing, or access revoked). Re-run: npx tsx scripts/google-auth.mts"
      : "";
    throw new Error(`Google token refresh failed (${res.status}): ${body.error ?? "unknown"}${hint}`);
  }
  cached = { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
  return cached.token;
}

/** Exchange the one-time consent code for a refresh token. Used by scripts/google-auth.mts. */
export async function exchangeCode(
  clientId: string, clientSecret: string, code: string, redirectUri: string,
): Promise<{ refresh_token?: string; access_token?: string; error?: string }> {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId, client_secret: clientSecret, code,
      redirect_uri: redirectUri, grant_type: "authorization_code",
    }),
  });
  return (await res.json()) as { refresh_token?: string; access_token?: string; error?: string };
}

export function consentUrl(clientId: string, redirectUri: string): string {
  const p = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: SCOPES,
    // offline + consent is what actually returns a refresh token. Without prompt=consent Google
    // hands back an access token only on the second and later authorisations, which reads as
    // "it worked" and then silently has nothing to refresh with.
    access_type: "offline",
    prompt: "consent",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}
