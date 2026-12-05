import { notFound, redirect } from "next/navigation";
import { buildPortal, PORTAL_COPY } from "@/lib/portal";
import PortalView from "@/components/portal/PortalView";
import { isAuthed } from "@/lib/auth";

// The client-facing portal. PUBLIC — this route sits outside the (dash) group on purpose, so it
// never inherits the auth gate. The token IS the authentication.
//
// Server-rendered and never cached: a client opening the link an hour after a call must see that
// call's summary and next steps, which is the entire promise of the page.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function generateMetadata({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ preview?: string }> }) {
  const { token } = await params;
  const portal = await load(token, (await searchParams).preview === "1", await isAuthed());
  // Deliberately generic when the token is bad — a title saying "Unknown portal" confirms to a
  // scanner that the URL shape is real.
  if (!portal) return { title: "Not found", robots: { index: false, follow: false } };
  return {
    title: `${portal.account.name} · Bjoorn Ventures`,
    // A portal is private by URL. Search engines must never hold one.
    robots: { index: false, follow: false, nocache: true },
  };
}

// With Adam's session a portal that is not open to the client yet (a prospect, nothing sent)
// opens as the preview even without ?preview=1: a dropped query string must not read as "gone".
async function load(token: string, wantPreview: boolean, authed: boolean) {
  const portal = await buildPortal(token, { preview: authed && wantPreview });
  if (portal || !authed) return portal;
  return buildPortal(token, { preview: true });
}

export default async function PortalPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ preview?: string }> }) {
  const { token } = await params;
  // ?preview=1 is Adam looking at it before it is sent. It only works with his session; for anyone
  // else the flag is ignored and the page behaves as if it were not there.
  const wantPreview = (await searchParams).preview === "1";
  const authed = await isAuthed();
  // Adam opening his preview link in a browser where he is not logged in: send him to the login,
  // not to a 404 that looks like a broken build. Says nothing about whether the token is real.
  if (wantPreview && !authed) redirect("/login");
  const portal = await load(token, wantPreview, authed);
  if (!portal) notFound();

  const copy = PORTAL_COPY[portal.account.language as "en" | "sv"] ?? PORTAL_COPY.en;
  return <PortalView portal={portal} copy={copy} />;
}
