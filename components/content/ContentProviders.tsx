"use client";

import { ClientProvider } from "@/components/content/ClientContext";
import { GenerationProvider } from "@/components/content/GenerationContext";
import { UploadProvider } from "@/components/content/UploadContext";
import { PrepareProvider } from "@/components/content/PrepareContext";
import { ScrapeProvider } from "@/components/content/ScrapeContext";
import { AnalyzeProvider } from "@/components/content/AnalyzeContext";
import { RepurposeProvider } from "@/components/content/RepurposeContext";
import { DescribeProvider } from "@/components/content/DescribeContext";
import { CaptionProvider } from "@/components/content/CaptionContext";
import { YoutubeDraftProvider } from "@/components/content/YoutubeDraftContext";
import ActivityFeed from "@/components/content/ActivityFeed";

// The provider stack that used to be content-dashboard's whole (dash) layout, scoped down to the
// two tabs that need it.
//
// It stays a stack rather than one merged store because each of these providers owns a long-lived
// background job — a generation, an upload, a scrape, a repurpose — that must survive a tab switch
// inside the workspace. Merging them would mean one context value changing on every progress tick
// of any job, re-rendering all of them.
//
// It is mounted per tab and NOT in app/(dash)/layout.tsx on purpose: that layout wraps every screen
// in the hub, and the outreach and Today screens have no business paying for ten content contexts,
// or for the ActivityFeed's polling. The cost of that choice is that a job's in-page state resets
// if you navigate to Today and back — which is what the durable-job rehydration (lib/content/jobs)
// is there to absorb: the run row is in the database, so the feed picks it back up.

export default function ContentProviders({
  accountId,
  children,
}: {
  accountId: string;
  children: React.ReactNode;
}) {
  return (
    <ClientProvider accountId={accountId}>
      <GenerationProvider>
        <UploadProvider>
          <PrepareProvider>
            <ScrapeProvider>
              <AnalyzeProvider>
                <RepurposeProvider>
                  <DescribeProvider>
                    <CaptionProvider>
                      <YoutubeDraftProvider>
                        <div className="flex flex-1 overflow-hidden">
                          <div className="min-w-0 flex-1">{children}</div>
                          <ActivityFeed />
                        </div>
                      </YoutubeDraftProvider>
                    </CaptionProvider>
                  </DescribeProvider>
                </RepurposeProvider>
              </AnalyzeProvider>
            </ScrapeProvider>
          </PrepareProvider>
        </UploadProvider>
      </GenerationProvider>
    </ClientProvider>
  );
}
