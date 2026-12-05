"use client";

import { use } from "react";
import ContentTab from "@/components/content/ContentTab";

// A real route as well as a tab. The account page renders <ContentTab> for `?tab=Content`, and
// this URL renders the same component directly — so /accounts/<id>/content is linkable from the
// vault, from a Loom description, or from anywhere outside the app, without knowing the query
// string convention the workspace tabs happen to use.

export default function AccountContentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <ContentTab accountId={id} />;
}
