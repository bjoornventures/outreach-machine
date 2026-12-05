import { Suspense } from "react";
import { redirect } from "next/navigation";
import { isAuthed } from "@/lib/auth";
import Shell from "@/components/Shell";
import SectionTabs from "@/components/SectionTabs";
import PageHeadFallback from "@/components/PageHeadFallback";
import CommandPalette from "@/components/CommandPalette";
import { DashProvider } from "@/components/DashContext";
import QuickTodo from "@/components/QuickTodo";

export default async function DashLayout({ children }: { children: React.ReactNode }) {
  const authed = await isAuthed();
  if (!authed) redirect("/login");

  return (
    <DashProvider>
      <Shell>
        <div className="main">
          {/* Both read the URL (useSearchParams / usePathname), which needs a Suspense boundary
              in the App Router or the whole layout opts into client rendering. */}
          <Suspense fallback={null}><SectionTabs /></Suspense>
          <Suspense fallback={null}><PageHeadFallback /></Suspense>
          {children}
        </div>
      </Shell>
      <QuickTodo />
      <CommandPalette />
    </DashProvider>
  );
}
