"use client";

import ContentProviders from "@/components/content/ContentProviders";
import ResearchView from "@/components/content/ResearchView";

// The Ideas tab: content-dashboard's Research screen, unchanged.
//
// It is called Ideas rather than Research because that is what it produces. The screen scrapes the
// client's own reels and their inspiration accounts, scores the outliers, deconstructs the ones
// that worked and turns each into three concepts that can be pushed straight onto the Content tab's
// board. "Research" named the mechanism; "Ideas" names the output, which is the half a client
// workspace should be organised around.

export default function IdeasTab({ accountId }: { accountId: string }) {
  return (
    <ContentProviders accountId={accountId}>
      <ResearchView />
    </ContentProviders>
  );
}
