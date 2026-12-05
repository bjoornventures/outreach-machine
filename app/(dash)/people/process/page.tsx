import { redirect } from "next/navigation";
// The Process page became Processes (30 Oct 2026): client acquisition is one process among them.
export default function OldProcessPage() { redirect("/processes/client-acquisition"); }
