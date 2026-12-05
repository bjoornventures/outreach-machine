import ProcessDetail from "@/components/processes/ProcessDetail";
export const metadata = { title: "Process · Bjoorn Hub" };
export default async function ProcessPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <ProcessDetail slug={slug} />;
}
