"use client";
import { use } from "react";
import AccountPageGate from "@/components/accounts/AccountPageGate";
import ProspectWorkspace from "@/components/accounts/ProspectWorkspace";

export default function ProspectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <AccountPageGate id={id}><ProspectWorkspace id={id} /></AccountPageGate>;
}
