"use client";

// The old /prospects/:id and /accounts/:id addresses (30 Oct 2026). Adam: "I only want one page for the prospect or the
// client … everything should be in one." When the deal belongs to a person, their page IS the page: go there (with the
// tab, if a link named one). A deal without a person (an old company-only account) still shows on its own.

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";

export default function AccountPageGate({ id, children }: { id: string; children: ReactNode }) {
  const router = useRouter();
  const [alone, setAlone] = useState(false);
  useEffect(() => {
    let off = false;
    fetch(`/api/accounts/${id}`).then((r) => r.json()).then((d: { account?: { contact_id?: string | null } }) => {
      if (off) return;
      const cid = d.account?.contact_id;
      if (cid) router.replace(`/people/${cid}${window.location.search}`);
      else setAlone(true);
    }).catch(() => { if (!off) setAlone(true); });
    return () => { off = true; };
  }, [id, router]);
  return alone ? <>{children}</> : <div className="dim">Opening…</div>;
}
