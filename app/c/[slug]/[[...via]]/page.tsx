import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { db } from "@/lib/db";
import { brandFonts } from "@/app/brand-fonts";
import { BrandFoot, BrandLockup } from "@/components/brand/BrandLockup";
import { isVia, type Via } from "@/lib/press-flow";
import { langOf as personLang } from "@/lib/outreach-templates";
import { Download } from "@/components/DownloadVideo";
import ViewsOrClients from "@/components/ViewsOrClients";
import { Press, Seen } from "./ClipButtons";
import { CarouselSlides } from "./CarouselSlides";
import { carouselReady, type Carousel } from "@/lib/value-plan";
import "../../../v/[slug]/value.css";

// /c/<slug>, the link in the first message. PUBLIC (the clip is theirs, the slug is the key). It used to redirect straight to the file; now it's a page with the video,
// a download button, who made it and the Clientb case (4 Nov 2026, Adam: "we might as well have some branding on that as well and give them the video in there so that
// they can download it … having my company and so on in there, like maybe even the launch, the case study for some social proof"). The words and numbers are the ones on
// the value page and yourbrand.example.
// The end of the link says which platform they opened it on (/c/<slug>/ig, lib/press-flow), a press is a yes (lib/press.ts): "I can just see where they opened from and pressed"
// (Adam, 4 Nov 2026). The list they are on decides the language, unless he picked one by hand. ?preview=1 records nothing: for Adam and for "See it" links.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const COPY = {
  sv: {
    title: (n: string) => `Till ${n} · Bjoorn Ventures`, head: (n: string) => `${n}, jag gjorde den här videon *åt dig.*`,
    lead: "Den är din. Posta den gärna.", download: "Ladda ner videon", retry: "Det gick inte. Försök igen.",
    getting: "Hämtar videon…", save: "Spara videon", appNote: "Går den inte att ladda ner? {app}-appen kan stoppa det. Tryck på ··· uppe i hörnet och öppna sidan i din webbläsare.",
    proofLabel: "Resultat",
    ctaLead: "Jag har också gjort en genomgång av var du tappar köpare och hur du kan fixa det.", cta: "Ja, skicka genomgången", ctaHow: "Visa hur jag gör samma sak",
    done: (n: string) => `Klart, ${n}.`, doneSub: "Du får den på samma ställe som jag skrev till dig.", dm: "Skriv till mig på Instagram",
    slots: "Alla samtalstider var bokade på under två minuter.",
    proofBefore: "Clientb Lowe hade 79 000 följare, men de flesta av hans leads hade inte råd med erbjudandet.",
    proofAfter: "Vi skapade en ny målgrupp, ett nytt varumärke, ett nytt budskap och en webinarlansering, allt på en vecka.",
    stats: [["79", "kom till webinaret"], ["64", "stannade till slutet"], ["38/38", "samtalstider bokade"]], shotAlt: "Clientb Asims Instagram-profil med 79 100 följare", site: "Hemsida",
    // the carousel gift (27 Nov 2026)
    cHead: (n: string) => `${n}, jag gjorde den här karusellen *åt dig.*`, cLead: "Dina egna tips, dina egna bilder. Den är din, posta den gärna.",
    cSave: "Spara alla bilder", cGetting: "Hämtar bilderna…", cAlt: "Bild",
    howHead: "Så ger den dig *leads*", how: (w: string, give: string) => [`Posta karusellen på ditt Instagram.`, `Folk kommenterar ${w}.`, `Skicka dem ${give} i ett DM.`],
    howEnd: "Alla som kommenterar visar intresse och är ett lead: någon du kan börja prata med.", howLink: "Länken du skickar:",
  },
  en: {
    title: (n: string) => `For ${n} · Bjoorn Ventures`, head: (n: string) => `${n}, I made this video *for you.*`,
    lead: "It's yours. Feel free to post it.", download: "Download the video", retry: "That didn't go through. Try again.",
    getting: "Getting the video…", save: "Save the video", appNote: "Won't download? The {app} app can block it. Tap ··· in the corner and open this page in your browser.",
    proofLabel: "Results",
    ctaLead: "I also made you a breakdown of where you're leaking buyers and how to fix it.", cta: "Yes, send me the breakdown", ctaHow: "Show me how to do the same",
    done: (n: string) => `Done, ${n}.`, doneSub: "You'll get it in the same place I messaged you.", dm: "Message me on Instagram",
    slots: "All the call slots were booked in under two minutes.",
    proofBefore: "Clientb Lowe had 79K followers, but most of his leads couldn't afford the offer.",
    proofAfter: "We created a new ICP, new brand, new messaging and a webinar launch, all in one week.",
    stats: [["79", "showed up to the webinar"], ["64", "stayed to the end"], ["38/38", "call slots booked"]], shotAlt: "Clientb Lowe's Instagram profile with 79.1K followers", site: "Website",
    cHead: (n: string) => `${n}, I made this carousel *for you.*`, cLead: "Your own tips, your own photos. It's yours, feel free to post it.",
    cSave: "Save all the slides", cGetting: "Getting the slides…", cAlt: "Slide",
    howHead: "How it brings you *leads*", how: (w: string, give: string) => [`Post the carousel on your Instagram.`, `People comment ${w}.`, `Send them ${give} in a DM.`],
    howEnd: "Everyone who comments shows interest and is a lead: someone you can start a conversation with.", howLink: "The link you send:",
  },
} as const;

type Row = { full_name: string | null; first_name: string | null; language: string | null; market: string | null; value_plan: { asset_url?: string; poster_url?: string; pressed?: unknown; lang_locked?: boolean; carousel?: Carousel | null; gift_first?: string | null } | null };

async function rowFor(slug: string): Promise<Row | null> {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(slug)) return null;
  const { data } = await db.from("contacts").select("full_name,first_name,language,market,value_plan").eq("value_plan->>page_slug", slug).maybeSingle();
  const v = (data as Row | null)?.value_plan;
  // the video, or a carousel: made and cleared, or made and shown to Adam (?preview=1) before his yes
  return v?.asset_url || v?.carousel?.slides?.length ? (data as Row) : null;
}

// one language per person, the same as their messages and their value page (lib/outreach-templates langOf)
const langOf = (r: Row): "sv" | "en" => personLang({ market: r.market, language: r.language, lang_locked: r.value_plan?.lang_locked === true });
const firstOf = (r: Row) => r.first_name || String(r.full_name ?? "").split(/\s+/)[0] || "";
const em = (text: string) => text.split(/(\*[^*]+\*)/g).map((part, i) => part.startsWith("*") ? <span key={i} className="g">{part.slice(1, -1)}</span> : <span key={i}>{part}</span>);
const proof = (file: string) => db.storage.from("value-assets").getPublicUrl(`proof/${file}`).data.publicUrl;

export async function generateMetadata({ params }: { params: Promise<{ slug: string; via?: string[] }> }): Promise<Metadata> {
  const r = await rowFor((await params).slug);
  if (!r) return { title: "Bjoorn Ventures", robots: { index: false, follow: false } };
  const t = COPY[langOf(r)], title = t.title(firstOf(r));
  return { title, description: t.lead, openGraph: { title, description: t.lead, siteName: "Bjoorn Ventures", type: "website", images: r.value_plan?.poster_url ? [r.value_plan.poster_url] : r.value_plan?.carousel?.slides?.[0] ? [r.value_plan.carousel.slides[0]] : undefined }, robots: { index: false, follow: false, nocache: true } };
}

export default async function ClipPage({ params, searchParams }: { params: Promise<{ slug: string; via?: string[] }>; searchParams: Promise<{ preview?: string; gift?: string }> }) {
  const { slug, via: tail } = await params;
  if ((tail?.length ?? 0) > 1) notFound();
  const r = await rowFor(slug);
  if (!r) notFound();
  const via: Via | null = isVia(tail?.[0]) ? tail![0] as Via : null;
  const sp = await searchParams;
  const preview = !!sp.preview;
  const t = COPY[langOf(r)], first = firstOf(r), already = !!r.value_plan?.pressed && !preview;
  // the carousel is the gift when there is no video, or the follow-up gift to someone who had the video (?gift=carousel, sent by Adam)
  const car = (!r.value_plan?.asset_url || sp.gift === "carousel" || r.value_plan?.gift_first === "carousel") ? r.value_plan?.carousel ?? null : null;
  // a first-message carousel Adam has not cleared yet is only for his own look (?preview=1)
  if (car && !preview && !r.value_plan?.asset_url && !carouselReady({ carousel: car })) notFound();
  const url = r.value_plan?.asset_url ?? "";
  const press = { slug, via, preview, already, done: t.done(first), doneSub: t.doneSub, dm: via === "ig" ? t.dm : null, retry: t.retry };
  const fileName = `${String(r.full_name ?? "video").replace(/\s+/g, "_")}.mp4`;
  const download = `${url}?download=${encodeURIComponent(fileName)}`;
  return (
    <main className={`vp ${brandFonts}`}>
      <div className="vp-wrap">
        <header className="vp-who">
          <BrandLockup />
        </header>
        <hr className="vp-rule" />
        {car ? (
          <>
            <h1 className="vp-h1">{em(t.cHead(first))}</h1>
            <CarouselSlides slides={car.slides} zip={car.zip ?? null} name={String(r.full_name ?? "carousel").replace(/\s+/g, "_")} label={t.cSave} getting={t.cGetting} alt={t.cAlt} />
            {!preview && <Seen slug={slug} via={via} />}
            <p className="vp-by" style={{ fontSize: 16, margin: "14px 0 0" }}>{t.cLead}</p>
            {/* how the comment word turns into leads, with THEIR carousel as the example (Adam, 27 Nov 2026: "Getting interested leads you know") */}
            <section className="vp-card" style={{ marginTop: 22 }}>
              <h2 className="vp-h2" style={{ marginBottom: 12 }}>{em(t.howHead)}</h2>
              <div style={{ lineHeight: 1.6, fontSize: 16 }}>
                {t.how(car.word, car.link_title || car.give).map((x, i) => <p key={x} style={{ margin: 0 }}><b>{i + 1}.</b> {x}</p>)}
              </div>
              <p className="vp-sub" style={{ margin: "12px 0 0" }}>{t.howEnd}</p>
              {car.link && <p className="vp-sub" style={{ margin: "8px 0 0", wordBreak: "break-all" }}>{t.howLink} <a href={car.link} style={{ color: "inherit" }}>{car.link}</a></p>}
            </section>
          </>
        ) : (
          <>
            <h1 className="vp-h1">{em(t.head(first))}</h1>
            <div className="vp-clip" style={{ margin: "0 auto", maxWidth: 360 }}>
              <video controls playsInline preload="metadata" poster={r.value_plan?.poster_url} src={url} />
            </div>
            {!preview && <Seen slug={slug} via={via} />}
            <p className="vp-by" style={{ fontSize: 16, margin: "14px 0 0" }}>{t.lead}</p>
            <div style={{ textAlign: "center" }}>
              <Download href={download} file={url} name={fileName} label={t.download} getting={t.getting} save={t.save} note={t.appNote} />
            </div>
          </>
        )}
        <div className="vp-card" style={{ marginTop: 26, textAlign: "center" }}>
          <p style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>{t.ctaLead}</p>
          <Press {...press} button="breakdown" label={t.cta} />
        </div>

        {/* the right kind of video gets clients: the reel we made with Clientb, him on working with Adam, the numbers (13 Nov 2026) */}
        <ViewsOrClients lang={langOf(r)} />

        <section className="vp-sec">
          <h2 className="vp-h2 vp-results">{t.proofLabel}</h2>
          <p className="vp-sub">{t.proofBefore}<br />{t.proofAfter} {t.slots}</p>
          {/* the car video is in Views or clients just above, so only his account here */}
          <div className="vp-clip" style={{ width: "min(240px, 100%)" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="vp-shot" src={proof("clientb-profile.jpg")} alt={t.shotAlt} loading="lazy" />
          </div>
          <p className="vp-by">Clientb Lowe · UK Job Institute</p>
          <div className="vp-stats">
            {t.stats.map(([n, label]) => <div key={label}><b>{n}</b><span>{label}</span></div>)}
          </div>
          <Press {...press} button="how" label={t.ctaHow} />
        </section>

        <BrandFoot site={t.site} />
      </div>
    </main>
  );
}
