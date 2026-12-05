import { PageHead } from "@/components/hub";
import ContentPlanner from "@/components/planner/ContentPlanner";

export const metadata = { title: "Content · Bjoorn Hub" };

// Every brand's content in one planner: Adam, Bjoorn Ventures, Clientb and every client after them.
export default function ContentPage() {
  return (
    <div className="mx-auto max-w-[1500px] fade-in">
      <PageHead title="Content" subtitle="What to make, what's due, what's ready to post. Every brand in one place." />
      <div className="mt-6"><ContentPlanner /></div>
    </div>
  );
}
