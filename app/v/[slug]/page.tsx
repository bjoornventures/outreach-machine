import { Fragment } from "react";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { db } from "@/lib/db";
import type { ValueBlock } from "@/lib/value-page";
import { loomThumbnail, minutesPhrase } from "@/lib/loom";
import { PLATFORM_NAME, followersLine } from "@/lib/page-steps";
import CopyButton from "./CopyButton";
import CalInline from "./CalInline";
import Track from "./Track";
import { isVia } from "@/lib/press-flow";
import { isV2Page } from "@/lib/loom-version";
import { Download } from "@/components/DownloadVideo";
import { brandFonts } from "@/app/brand-fonts";
import { BrandFoot } from "@/components/brand/BrandLockup";
import "./value.css";

// The value page, PUBLIC (outside the (dash) group; the slug is the key), rendered from a
// `value_pages` row with the service key server-side.
//
// Bjoorn Ventures branding, Dominik's structure (27 Oct 2026):
//   who looked at your profile (Adam's photo, name)
//   → a very short headline and one line on what the Loom is → THE LOOM, on the fold (a placeholder box only in ?preview=1)
//   → "want to talk now? pick a time" + the calendar (the line over it only on pages for the 9 Nov Loom)
//   → (9 Nov Loom) their profile, ready to take over: the name field, the new bio and their link, each with Copy
//   → the blocks, in the order the publisher wrote them: what to do today, account by account (the leaks are explained in the Loom; 4 Nov 2026), then the
//     reels Adam made (2 Nov 2026)
//   → Clientb, then how it works, then the calendar (2 Nov 2026, Adam: "their value first, and then the Clientb case study"; Alessandro,
//     31 Oct, on his founders page: "put it before how it works, so you can social proof quicker"). All on this one page, because a link away
//     is the leak he points out on theirs. The words and numbers are the ones on yourbrand.example.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Row = { slug: string; lang: "sv" | "en"; for_name: string; company: string; headline: string; loom_id: string; booking_url: string; agency: string; blocks: ValueBlock[]; created_at: string; contact_id: string | null };

type Extra = { full_name: string | null; loom_seconds: number | null; loom_version: string | null; open_question: string | null };

async function rowFor(slug: string): Promise<(Row & Extra) | null> {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(slug)) return null;
  const { data } = await db.from("value_pages").select("slug,lang,for_name,company,headline,loom_id,booking_url,agency,blocks,created_at,contact_id").eq("slug", slug).maybeSingle();
  if (!data) return null;
  const r = data as Row;
  r.blocks = Array.isArray(r.blocks) ? r.blocks : [];
  r.lang = r.lang === "en" ? "en" : "sv";
  let full_name: string | null = null, loom_seconds: number | null = null, loom_version: string | null = null, open_question: string | null = null;
  if (r.contact_id) {
    const { data: c } = await db.from("contacts").select("full_name,loom_seconds:value_plan->loom_seconds,loom_version:value_plan->>loom_version,open_question:value_plan->open_question->>text").eq("id", r.contact_id).maybeSingle();
    const row = c as { full_name?: string; loom_seconds?: unknown; loom_version?: string | null; open_question?: string | null } | null;
    full_name = row?.full_name ?? null;
    loom_seconds = typeof row?.loom_seconds === "number" ? row.loom_seconds : null;
    loom_version = row?.loom_version ?? null;
    open_question = row?.open_question?.trim() || null;
  }
  return { ...r, full_name, loom_seconds, loom_version, open_question };
}

const T = {
  sv: {
    looked: "har gått igenom din profil i detalj",
    lead: (m: string | null) => (m ? `${m} om var du tappar köpare och vad du kan göra åt det.` : "Var du tappar köpare och vad du kan göra åt det."),
    cta: "Vill du prata direkt? Välj en tid här.", book: "Boka ett samtal",
    fileName: "video", videoTitle: "Videon jag gjorde åt dig", videosTitle: "Videorna jag gjorde åt dig", download: "Ladda ner", open: "Öppna videon", getting: "Hämtar videon…", save: "Spara videon", appNote: "Går de inte att ladda ner? {app}-appen kan stoppa det. Tryck på ··· uppe i hörnet och öppna sidan i din webbläsare.",
    copyLabel: "Klart att använda", copyTitle: "Din profil, redo att ta över", copy: "Kopiera", copied: "Kopierat",
    doLabel: "Klart att använda", doTitle: "Det här kan du göra *redan idag*.", doSub: "Konto för konto, på det du redan har.",
    foundLabel: "Det jag hittade", saw: "Det jag såg", fix: "Gör så här",
    calLabel: "20 minuter på Google Meet", calTitle: "Boka ett samtal.", loomEmpty: "Loomen hamnar här",
    near: "Vill du prata direkt, välj en tid här. Allt under kan du kolla i lugn och ro.",
    nextLabel: "Nästa steg", nextSelf: "Det här kan du fixa själv idag, där behöver du inte mig.", nextShow: "Det jag inte hann visa på fem minuter:",
    nextCall: "20 minuter. Du går därifrån med dina 10 starkaste klipp ur arkivet, i den ordning jag skulle posta dem, oavsett om vi jobbar ihop.",
    proofLabel: "Resultat",
    proofBefore: "Clientb Lowe hade 79 000 följare, men de flesta av hans leads hade inte råd med erbjudandet.",
    proofAfter: "Vi skapade en ny målgrupp, ett nytt varumärke, ett nytt budskap och en webinarlansering, allt på en vecka. Alla samtalstider var bokade på under två minuter.",
    capVideo: "Clientb Lowe, UK Job Institute", capProfile: "Hugo Nyberg", capOwn: "Mitt eget Instagram", ownAlt: "Instagram-statistik för 90 dagar på Adams eget konto: 2 254 518 visningar",
    ownStat: ["2,2 miljoner", "organiska visningar på 90 dagar, inga annonser"],
    stats: [["79", "kom till webinaret"], ["64", "stannade till slutet"], ["38/38", "samtalstider bokade"]],
    howLabel: "Så funkar det", howTitle: "Du ställer dig framför kameran. *Jag gör resten.*",
    how: [["Varumärke och profil", "Den som hittar dig förstår på fem sekunder vem du är och vad du gör."], ["Innehåll som når rätt personer", "Manus, klipp, texter och publicering varje vecka, byggt på format som redan funkar."], ["Leads, konvertering och spårning", "Ett tydligt nästa steg i inlägg och stories, och du ser var varje lead kom ifrån."]],
    site: "Hemsida", shotAlt: "Clientb Asims Instagram-profil med 79 100 följare",
  },
  en: {
    looked: "went through your profile in detail",
    lead: (m: string | null) => (m ? `${m} on where you're losing buyers and what to do about it.` : "Where you're losing buyers and what to do about it."),
    cta: "Want to talk right away? Pick a time here.", book: "Book a call",
    fileName: "video", videoTitle: "The video I made for you", videosTitle: "The videos I made for you", download: "Download", open: "Open the video", getting: "Getting the video…", save: "Save the video", appNote: "Won't download? The {app} app can block it. Tap ··· in the corner and open this page in your browser.",
    copyLabel: "Ready to use", copyTitle: "Your profile, ready to take over", copy: "Copy", copied: "Copied",
    doLabel: "Ready to use", doTitle: "What you can do *today*.", doSub: "Account by account, on what you already have.",
    foundLabel: "What I found", saw: "What I saw", fix: "Do this",
    calLabel: "20 minutes on Google Meet", calTitle: "Book a call.", loomEmpty: "The Loom goes here",
    near: "Want to talk right away? Pick a time here. You can look through everything below at your own pace.",
    nextLabel: "Next step", nextSelf: "You can fix this yourself today, you don't need me for that.", nextShow: "What I didn't have time to show in five minutes:",
    nextCall: "20 minutes. You leave with your 10 strongest clips from your archive, in the order I would post them, whether or not we work together.",
    proofLabel: "Results",
    proofBefore: "Clientb Lowe had 79K followers, but most of his leads couldn't afford the offer.",
    proofAfter: "We created a new ICP, new brand, new messaging and a webinar launch, all in one week. All the call slots were booked in under two minutes.",
    capVideo: "Clientb Lowe, UK Job Institute", capProfile: "His Instagram", capOwn: "My own Instagram", ownAlt: "Instagram stats for 90 days on Adam's own account: 2,254,518 views",
    ownStat: ["2.2 million", "organic views in 90 days, no ads"],
    stats: [["79", "showed up to the webinar"], ["64", "stayed to the end"], ["38/38", "call slots booked"]],
    howLabel: "How it works", howTitle: "You show up on camera. *I do the rest.*",
    how: [["Brand and profile", "A stranger lands and understands you in five seconds."], ["Content for reach", "Scripts, edits, captions and posting, every week, built around proven formats."], ["Leads, conversion and tracking", "A clear next step on posts and stories, and you see where each lead came from."]],
    site: "Website", shotAlt: "Clientb Lowe's Instagram profile with 79.1K followers",
  },
} as const;

/** The testimonial lives in the same bucket as the clips, so the page never depends on another site being up. */
const proof = (file: string) => db.storage.from("value-assets").getPublicUrl(`proof/${file}`).data.publicUrl;

function em(text: string) {
  const joined = text.replace(/\*([^*]+)\*([.,!?;:…]+)/g, "*$1$2*");
  return joined.split(/(\*[^*]+\*)/g).map((part, i) =>
    part.startsWith("*") && part.endsWith("*") ? <span key={i} className="g">{part.slice(1, -1)}</span> : <span key={i}>{part}</span>,
  );
}

function videoOf(url: string): { type: "file" | "frame"; src: string; vertical: boolean } {
  const u = url.trim();
  const yt = u.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
  if (yt) return { type: "frame", src: `https://www.youtube.com/embed/${yt[1]}?rel=0&playsinline=1`, vertical: /\/shorts\//.test(u) };
  const drive = u.match(/drive\.google\.com\/(?:file\/d\/|open\?id=)([A-Za-z0-9_-]+)/);
  if (drive) return { type: "frame", src: `https://drive.google.com/file/d/${drive[1]}/preview`, vertical: true };
  const loom = u.match(/loom\.com\/(?:share|embed)\/([A-Za-z0-9]+)/);
  if (loom) return { type: "frame", src: `https://www.loom.com/embed/${loom[1]}`, vertical: false };
  return { type: "file", src: u, vertical: true };
}

/** The booking panel. Twice on the page, so each embed gets its own Cal.com namespace. */
function BookPanel({ id, ns, near, line, label, title, booking, slug, fallback }: { id: string; ns: string; near?: boolean; line?: string; label: string; title: string; booking: string; slug: string; fallback: string }) {
  return (
    <section id={id} className={`vp-sec vp-book${near ? " near" : ""}`}>
      {line && <p className="vp-near">{line}</p>}
      <div className="vp-book-panel">
        <p className="vp-book-label">{label}</p>
        <h2 className="vp-book-title">{title}</h2>
        <CalInline calLink={new URL(booking).pathname.slice(1)} slug={slug} namespace={ns} />
        <noscript><a className="vp-btn" href={booking} target="_blank" rel="noreferrer">{fallback}</a></noscript>
      </div>
    </section>
  );
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string; via?: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const r = await rowFor(slug);
  if (!r) return { title: "Not found", robots: { index: false, follow: false } };
  const t = T[r.lang];
  const title = r.lang === "sv" ? `För ${r.for_name} · Bjoorn Ventures` : `For ${r.for_name} · Bjoorn Ventures`;
  const description = `Adam Bjöörn ${t.looked}.`;
  // with no picture named here, Instagram took the first one on the page: his avatar, on the link to their review (Rhys, 6 Nov 2026)
  const image = r.loom_id ? await loomThumbnail(r.loom_id) : null;
  return {
    title, description,
    openGraph: { title, description, siteName: "Bjoorn Ventures", type: "website", ...(image ? { images: [{ url: image, width: 1152, height: 720 }] } : {}) },
    ...(image ? { twitter: { card: "summary_large_image" as const, title, description, images: [image] } } : {}),
    robots: { index: false, follow: false, nocache: true },
  };
}

// /v/<slug>/<via> is the same page: the end of the link says which platform it went out on (/v/<slug>/li), like the video page's (9 Nov 2026)
export default async function ValuePage({ params, searchParams }: { params: Promise<{ slug: string; via?: string }>; searchParams: Promise<{ preview?: string }> }) {
  const [{ slug, via: tail }, sp] = await Promise.all([params, searchParams]);
  if (tail !== undefined && !isVia(tail)) notFound();
  const via = isVia(tail) ? tail : null;
  const r = await rowFor(slug);
  if (!r) notFound();
  const t = T[r.lang];
  const preview = sp?.preview === "1";
  // the page for the 9 Nov Loom (Dominik's): a line over the calendar under the Loom, the ready bio first under it, the open question above the bottom calendar.
  // The v1 pages already sent (loom_version v1-garna) stay exactly as they went out.
  const v2 = !!r.contact_id && isV2Page(r.loom_version);
  const booking = r.booking_url && /^https:\/\/cal\.com\//.test(r.booking_url) ? r.booking_url : "https://cal.com/your-handle/20-min-intro";

  return (
    <main className={`vp ${brandFonts}`}>
      <div className="vp-wrap">
        <header className="vp-who">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="vp-avatar" src="/adam-avatar.jpg" alt="Adam Bjöörn" />
          <p className="vp-name">Adam Bjöörn</p>
          <p className="vp-looked">{t.looked}</p>
        </header>
        <hr className="vp-rule" />

        {r.headline && <h1 className="vp-h1">{em(r.headline.replace(/\s*\n\s*/g, " "))}</h1>}
        <p className="vp-lead">{t.lead(r.loom_id && r.loom_seconds ? minutesPhrase(r.loom_seconds, r.lang) : null)}</p>

        {r.loom_id ? (
          <div className="vp-loom">
            <iframe src={`https://www.loom.com/embed/${encodeURIComponent(r.loom_id)}?hide_owner=true&hide_share=true&hide_title=true&hideEmbedTopBar=true`} allowFullScreen title="Loom" />
          </div>
        ) : preview ? (
          <div className="vp-loom empty">{t.loomEmpty}</div>
        ) : null}

        {/* The calendar right under the Loom (Adam, 7 Nov 2026: "probably have a cal.com right under the Loom video in the value page"). He says "boka nedanför" at the end of
            every Loom; before this the calendar sat at the very bottom, under the steps, the videos, the results and how it works. It stays at the bottom too. */}
        {/* v2: Dominik's line over it, "Wenn Sie direkt sprechen möchten … Alles darunter können Sie sich in Ruhe anschauen" (9 Nov 2026). One calendar here, not a second. */}
        <BookPanel id="book" ns="book" near line={v2 ? t.near : undefined} label={t.calLabel} title={t.calTitle} booking={booking} slug={r.slug} fallback={t.book} />

        {/* Order: the videos (theirs to download) first, then the steps, whatever order the published blocks are in (Adam, 7 Nov 2026).
            v2: the ready bio before them, right under the calendar ("Ny bio ligger under videon", 9 Nov 2026). */}
        {(v2
          ? [...r.blocks.filter((b) => b.kind === "copy"), ...r.blocks.filter((b) => b.kind === "video"), ...r.blocks.filter((b) => b.kind !== "video" && b.kind !== "copy")]
          : [...r.blocks.filter((b) => b.kind === "video"), ...r.blocks.filter((b) => b.kind !== "video")]
        ).map((b, bi, blocks) => {
          if (b.kind === "findings") {
            const items = b.items.filter((i) => i.title?.trim() && i.saw?.trim());
            if (!items.length) return null;
            return (
              <section key={bi} className="vp-sec">
                <p className="vp-label">{t.foundLabel}</p>
                <h2 className="vp-h2">{em(b.title || t.foundLabel)}</h2>
                {b.intro && <p className="vp-sub">{b.intro}</p>}
                <ol className="vp-found">
                  {items.map((it, i) => (
                    <li key={i}>
                      <span className="n">{i + 1}</span>
                      <div>
                        <h3>{it.title}</h3>
                        <p className="k">{t.saw}</p>
                        <p>{it.saw}</p>
                        {it.fix && <><p className="k fix">{t.fix}</p><p>{it.fix}</p></>}
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            );
          }
          if (b.kind === "actions") {
            const accounts = b.accounts.filter((a) => a.steps?.length);
            if (!accounts.length) return null;
            return (
              <section key={bi} className="vp-sec">
                <p className="vp-label">{t.doLabel}</p>
                <h2 className="vp-h2">{em(b.title || t.doTitle)}</h2>
                <p className="vp-sub">{t.doSub}</p>
                <div className="vp-accts">
                  {accounts.map((a) => {
                    const count = followersLine(a, r.lang);
                    return (
                      <div key={a.url || a.label} className="vp-acct">
                        <a className="vp-acct-head" href={a.url} target="_blank" rel="noreferrer">
                          <span className="vp-acct-p">{a.title || (PLATFORM_NAME[a.platform]?.[r.lang] ?? a.platform)}</span>
                          <span className="vp-acct-n">{a.platform !== "site" && a.label}{a.platform !== "site" && count ? " · " : ""}{count}</span>
                          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M7 17 17 7M8 7h9v9" /></svg>
                        </a>
                        <ol className="vp-acts">
                          {a.steps.map((s, i) => (
                            <li key={i}>
                              <span className="n">{i + 1}</span>
                              <div>
                                <p>{s.do}</p>
                                {s.paste && <div className="vp-paste"><div className="v">{s.paste}</div><CopyButton text={s.paste} label={t.copy} done={t.copied} /></div>}
                              </div>
                            </li>
                          ))}
                        </ol>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          }
          if (b.kind === "copy") {
            const items = b.items.filter((i) => i.text?.trim());
            if (!items.length) return null;
            return (
              <section key={bi} className="vp-sec">
                <div className="vp-card">
                  <p className="vp-label">{t.copyLabel}</p>
                  <h2 className="vp-h2" style={{ marginBottom: 6 }}>{em(b.title || t.copyTitle)}</h2>
                  {b.intro && <p className="vp-sub" style={{ margin: "8px 0 4px" }}>{b.intro}</p>}
                  {items.map((it, i) => (
                    <div key={i} className="vp-item">
                      <div>
                        <p className="k">{it.label}</p>
                        {it.steps?.length ? <ul className="vp-steps">{it.steps.map((step) => <li key={step}>{step}</li>)}</ul> : <div className="v">{it.text}</div>}
                      </div>
                      {!it.steps?.length && <CopyButton text={it.text} label={t.copy} done={t.copied} />}
                    </div>
                  ))}
                </div>
              </section>
            );
          }
          if (b.kind === "video") {
            // all the reels in one place, under one plain heading (2 Nov 2026: "just say the video I made for you")
            const videos = blocks.filter((x): x is Extract<ValueBlock, { kind: "video" }> => x.kind === "video");
            if (blocks.findIndex((x) => x.kind === "video") !== bi) return null;
            return (
              <Fragment key={bi}>
                <section className="vp-sec">
                  <h2 className="vp-h2">{videos.length > 1 ? t.videosTitle : t.videoTitle}</h2>
                  <div className={videos.length > 1 ? "vp-reels" : undefined}>
                    {videos.map((one, vi) => {
                      const v = videoOf(one.url);
                      // the storage's own download link: a plain link only plays the file, a browser ignores "download" on another site's file. Inside an app the button uses the
                      // phone's share sheet (Simon Hart, iPhone, LinkedIn app, 4 Nov 2026)
                      const fileName = `${t.fileName}-${vi + 1}.mp4`;
                      const stored = one.url.includes("/storage/v1/object/public/");
                      return (
                        <div key={one.url}>
                          <div className={v.vertical ? "vp-clip" : "vp-wide"}>
                            {v.type === "file"
                              ? <video controls playsInline preload="metadata" poster={one.poster} src={v.src} />
                              : <iframe src={v.src} allow="autoplay; fullscreen; picture-in-picture" allowFullScreen title={t.videoTitle} />}
                          </div>
                          <div style={{ textAlign: "center" }}>
                            {v.type === "file"
                              ? <Download href={stored ? `${one.url}?download=${encodeURIComponent(fileName)}` : one.url} file={one.url} name={fileName} label={t.download} getting={t.getting} save={t.save} note={vi === 0 ? t.appNote : undefined} />
                              : <a className="vp-dl" href={one.url} target="_blank" rel="noreferrer">{t.open}</a>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              </Fragment>
            );
          }
          return null;
        })}

        {/* Views or clients (Clientb's reel and its numbers) moved to the video page, /c/<slug>, 13 Nov 2026: this page has the results */}

        <section className="vp-sec">
          {/* The same headline and words as their video page, plus Adam's own 2.2M (5 Nov 2026). That one is HIS account, not Clientb's, so each picture says whose it is. */}
          <h2 className="vp-h2 vp-results">{t.proofLabel}</h2>
          <p className="vp-sub">{t.proofBefore}<br />{t.proofAfter}</p>
          <div className="vp-trio">
            <figure>
              <div className="vp-clip">
                <video controls playsInline preload="none" poster={proof("clientb-poster.jpg")} src={proof("clientb-testimonial.mp4")} />
              </div>
              <figcaption>{t.capVideo}</figcaption>
            </figure>
            <figure>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="vp-shot" src={proof("clientb-profile.jpg")} alt={t.shotAlt} loading="lazy" />
              <figcaption>{t.capProfile}</figcaption>
            </figure>
            <figure>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="vp-shot" src={proof("adam-90days.jpg")} alt={t.ownAlt} loading="lazy" />
              <figcaption>{t.capOwn}</figcaption>
            </figure>
          </div>
          <div className="vp-stats">
            {t.stats.map(([n, label]) => <div key={label}><b>{n}</b><span>{label}</span></div>)}
          </div>
          <div className="vp-stats one">
            <div><b>{t.ownStat[0]}</b><span>{t.ownStat[1]}</span></div>
          </div>
        </section>

        <section className="vp-sec">
          <p className="vp-label">{t.howLabel}</p>
          <h2 className="vp-h2">{em(t.howTitle)}</h2>
          <ol className="vp-how">
            {t.how.map(([title, line], i) => <li key={title}><span className="n">{i + 1}</span><div><h3>{title}</h3><p>{line}</p></div></li>)}
          </ol>
        </section>

        {/* Nästa steg (9 Nov 2026): Dominik's "Der nächste Schritt", with the open question the Loom ended on, from what he said in it (value_plan.open_question).
            No question, no box: never a placeholder. */}
        {v2 && r.open_question && (
          <section className="vp-sec">
            <div className="vp-card vp-next">
              <p className="vp-label">{t.nextLabel}</p>
              <p>{t.nextSelf}</p>
              <p>{t.nextShow} <b>{r.open_question}</b>.</p>
              <p>{t.nextCall}</p>
            </div>
          </section>
        )}

        <BookPanel id="book-end" ns="bookend" label={t.calLabel} title={t.calTitle} booking={booking} slug={r.slug} fallback={t.book} />

        <BrandFoot site={t.site} />
      </div>
      {/* how far they get, for the split test on the Looms tab; ?preview=1 (Adam, "See the page") records nothing */}
      {!preview && <Track slug={r.slug} via={via} />}
    </main>
  );
}
