import { notFound } from "next/navigation";
import { resolveQuestionnaire } from "@/lib/onboarding/questionnaire";
import { sectionsFor } from "@/lib/onboarding/questions";
import QuestionnaireView from "@/components/questionnaire/QuestionnaireView";
import { getUploadFolder } from "@/lib/client-uploads";

// The Brand Blueprint questionnaire. PUBLIC: this route sits outside the (dash) group on purpose,
// so it never inherits the auth gate. The token IS the authentication (lib/onboarding/questionnaire).
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const account = await resolveQuestionnaire(token);
  // Generic when the token is bad: a title that says "questionnaire not found" confirms to a
  // scanner that the URL shape is real.
  if (!account) return { title: "Not found", description: "", robots: { index: false, follow: false } };
  // What WhatsApp, iMessage and LinkedIn show under the link. Without an explicit description the
  // hub's own one ("people, clients, delivery") leaked into the preview a prospect sees.
  const title = "Brand Blueprint Questionnaire";
  const n = sectionsFor(account.set, Object.keys(account.prefill)).length;
  const description = account.language === "sv"
    ? `För ${account.name}. ${n} avsnitt, räkna med 30 till 45 minuter. Svara med en röstinspelning eller i text.`
    : `For ${account.name}. ${n} sections, plan 30 to 45 minutes. Answer with a voice recording or in writing.`;
  return {
    title,
    description,
    openGraph: { title, description, siteName: "Bjoorn Ventures", type: "website" },
    twitter: { card: "summary", title, description },
    robots: { index: false, follow: false, nocache: true },
  };
}

export default async function QuestionnairePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const account = await resolveQuestionnaire(token);
  if (!account) notFound();
  // The Drive upload folder, when Adam minted one: the only thing from the account that goes to the page besides the whitelist.
  const upload = await getUploadFolder(account.id).catch(() => null);
  return (
    <QuestionnaireView
      token={token}
      uploadFolderUrl={upload?.folderUrl ?? null}
      account={{
        name: account.name,
        company: account.company,
        email: account.email,
        website: account.website,
        language: account.language,
      }}
      set={account.set}
      skip={Object.keys(account.prefill)}
      submittedLangs={account.submittedLangs}
      submittedAt={account.submittedAt}
    />
  );
}
