import { Suspense } from "react";
import PipelineView from "@/components/people/PipelineView";
export const metadata = { title: "Pipeline · Bjoorn Hub" };
// Suspense: the view reads ?f= and ?view= (useSearchParams).
export default function PipelinePage() { return <Suspense fallback={null}><PipelineView /></Suspense>; }
