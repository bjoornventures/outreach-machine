"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { fetchArray } from "@/lib/content/fetch-json";
import type { DashboardClient } from "@/lib/content/types";

// The content code's client scope, re-pointed at the hub's account workspace.
//
// In content-dashboard this provider OWNED the selection: it fetched every client, restored the
// last-used one from localStorage, and a switcher in the Topbar changed it. In the hub there is no
// switcher to own, because the scope is the URL — you are inside /accounts/<id>, and the Content
// and Ideas tabs are tabs OF that account. A second, independent notion of "the current client"
// living in localStorage is precisely the split that M5 exists to remove: it would let the tab
// render Clientco's pipeline while the page header, the sidebar and every other tab say Cole.
//
// So `accountId` comes in as a prop from the route and is authoritative. The shape of the context
// is unchanged, which is why the ported views need no edit: they still call `useClient()` and read
// `client`. `setClient` is kept as a no-op for the same reason — nothing may change the scope from
// inside a tab.

interface ClientContextValue {
  client: DashboardClient | null;
  clients: DashboardClient[];
  setClient: (c: DashboardClient | null) => void;
  setClients: (fn: (prev: DashboardClient[]) => DashboardClient[]) => void;
}

const ClientCtx = createContext<ClientContextValue>({
  client: null,
  clients: [],
  setClient: () => {},
  setClients: () => {},
});

export function useClient() {
  return useContext(ClientCtx);
}

export function ClientProvider({
  accountId,
  children,
}: {
  accountId: string;
  children: React.ReactNode;
}) {
  const [clients, setClients] = useState<DashboardClient[]>([]);
  const [client, setClientState] = useState<DashboardClient | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Retry a few times: a single transient failure here used to leave the whole session stuck on
    // "No clients found" with no recovery except a hard reload.
    (async () => {
      for (let attempt = 0; attempt < 3 && !cancelled; attempt++) {
        try {
          const data = await fetchArray<DashboardClient>("/api/content/clients");
          if (cancelled) return;
          setClients(data);
          // The URL wins. If this account is not a content client yet (a prospect, or one with no
          // vault folder), `client` stays null and the views render their empty state rather than
          // quietly falling back to somebody else's data.
          setClientState(data.find((c) => c.id === accountId) ?? null);
          return;
        } catch {
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        }
      }
    })();
    return () => { cancelled = true; };
  }, [accountId]);

  return (
    <ClientCtx.Provider value={{ client, clients, setClient: () => {}, setClients }}>
      {children}
    </ClientCtx.Provider>
  );
}
