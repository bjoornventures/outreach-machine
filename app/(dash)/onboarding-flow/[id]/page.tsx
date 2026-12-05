"use client";
import { use } from "react";
import OnboardingReview from "@/components/accounts/OnboardingReview";

// The review for anyone, client or not yet: Adam prepares it while they are still a prospect
// (terms after the decision call), and the Onboarding tab on a client's page shows the same thing.
export default function OnboardingFlowPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <OnboardingReview accountId={id} />;
}
