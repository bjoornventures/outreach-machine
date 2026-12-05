"use client";

// Kept as a route because InboxBadge, the Today brief and lib/funnel all deep-link here. The
// screen itself now lives in components/RepliesPanel.tsx and is also rendered inside the Email
// tab, which is where this work actually belongs — the numbers, the queue, and the replies they
// produced, on one page.
import RepliesPanel from "@/components/RepliesPanel";

export default function RepliesPage() {
  return <RepliesPanel />;
}
