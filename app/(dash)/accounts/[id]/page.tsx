"use client";
import { use } from "react";
import AccountPageGate from "@/components/accounts/AccountPageGate";
import ClientWorkspace from "@/components/accounts/ClientWorkspace";

export default function AccountPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <AccountPageGate id={id}><ClientWorkspace id={id} /></AccountPageGate>;
}
