import { redirect } from "next/navigation";

/** /kb has no page of its own — the sales book is the one you open before a call. */
export default function KbIndex() {
  redirect("/kb/sales-book");
}
