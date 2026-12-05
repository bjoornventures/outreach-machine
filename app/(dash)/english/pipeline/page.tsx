import { Suspense } from "react";
import PipelineView from "@/components/people/PipelineView";
export const metadata = { title: "Pipeline · English · Bjoorn Hub" };
// Suspense: the view reads ?f= and ?view= (useSearchParams).
export default function EnglishPipelinePage() { return <Suspense fallback={null}><PipelineView market="en" /></Suspense>; }
