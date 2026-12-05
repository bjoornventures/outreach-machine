// The Companies page moved INSIDE Leads.
//
// A company is not a different kind of record here — it is the same leads grouped by employer —
// so a separate tab said the wrong thing about the pipeline. The view now lives at
// /outreach/leads behind the Persons/Companies switch (components/CompaniesView.tsx).
//
// This route stays as a redirect rather than being deleted: it is in the browser history and in
// bookmarks, and a 404 is a worse answer than the page it was asking for.

import { redirect } from "next/navigation";

export default function CompaniesRedirect() {
  redirect("/outreach/leads?view=companies");
}
