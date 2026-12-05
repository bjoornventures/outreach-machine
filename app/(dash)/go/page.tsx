import { redirect } from "next/navigation";

// One way to send (7 Nov 2026): /go was a second list of the same sends. Old links and bookmarks land on Send today.
// components/people/GoView.tsx stays: the Looms tab uses its Who replied? box. go.css stays too: the Looms page loads it.
export default function GoPage() { redirect("/people/send"); }
