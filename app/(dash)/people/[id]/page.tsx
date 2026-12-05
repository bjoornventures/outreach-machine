import PersonView from "@/components/people/PersonView";
export default async function PersonPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PersonView id={id} />;
}
