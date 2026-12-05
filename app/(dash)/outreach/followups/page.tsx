"use client";

/**
 * Follow-ups — the warm half of outreach, as a place.
 *
 * Adam, after Alessandro's 2026-09-06 call: "I need a separate place for people I've already sent
 * Looms to, so I don't forget to follow up with them. But most importantly, all the people where
 * I have their WhatsApp number."
 *
 * Both lists already existed; neither had anywhere to live. The WhatsApp queue was a card at the
 * top of /track and the Loom sequence was one of eleven columns further down it — and /track is
 * the COLD board, worked against a daily LinkedIn budget. So the two warmest lists in the
 * business could only be seen while doing something else, which is the same as not being seen.
 *
 * The order on this page is the order of warmth, and it is not a style choice: everyone in the
 * top lane handed over a phone number, which is the new definition of a yes. Everyone in the
 * bottom lane watched something made by hand for them. Nobody else in the pipeline has done
 * either.
 *
 * Nothing here is on a cap or a budget. The cold board rations LinkedIn because the account has
 * six restrictions on it; a weekly WhatsApp check-in costs nothing and answers to no quota.
 */

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import WhatsAppQueue from "@/components/WhatsAppQueue";
import LoomFollowups from "@/components/LoomFollowups";

export default function FollowupsPage() {
  return (
    <div className="space-y-5">
      <header>
        <h1 className="page-title">Follow-ups</h1>
        <p className="page-sub">
          Everyone who has already said yes to something. Both lanes open at conversation speed —
          every two or three days — and WhatsApp keeps going weekly after that, forever. This page
          is so neither one gets dropped.
        </p>
      </header>

      <WhatsAppQueue />
      <LoomFollowups />

      {/* Numbers arrive on the cold board, in a reply. The link is here because the question this
          page raises — "where do I add someone?" — has exactly one answer. */}
      <Link href="/track"
        className="inline-flex items-center gap-1.5 text-xs text-[var(--faint)] transition-colors hover:text-[var(--ember)]">
        Numbers and Looms are logged on the LinkedIn board <ArrowRight size={12} />
      </Link>
    </div>
  );
}
