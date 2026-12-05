"use client";

import { use } from "react";
import IdeasTab from "@/components/content/IdeasTab";

// See the sibling content/page.tsx: a linkable route for the tab of the same name.

export default function AccountIdeasPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <IdeasTab accountId={id} />;
}
