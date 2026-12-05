import { Suspense } from "react";
import Dream100View from "@/components/people/Dream100View";
export const metadata = { title: "Dream 100 · English · Bjoorn Hub" };
// Suspense: the view reads ?f= and ?view= (useSearchParams).
export default function EnglishDream100Page() { return <Suspense fallback={null}><Dream100View market="en" /></Suspense>; }
