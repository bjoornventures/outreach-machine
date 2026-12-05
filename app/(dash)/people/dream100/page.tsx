import { Suspense } from "react";
import Dream100View from "@/components/people/Dream100View";
export const metadata = { title: "Dream 100 · Bjoorn Hub" };
// Suspense: the view reads ?f= and ?view= (useSearchParams).
export default function Dream100Page() { return <Suspense fallback={null}><Dream100View /></Suspense>; }
