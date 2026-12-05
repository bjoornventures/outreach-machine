import { db } from "@/lib/db";

/**
 * Views or clients (10 Nov 2026). A LinkedIn prospect: every DM looks like "I'll make a video for you", and data that it works is what tips people over. Adam: show
 * Clientb's video "as an example of what I've done", not as a match for theirs (his had a script, a lead magnet and a CTA; theirs is cut from a podcast), and
 * explain that this kind of video gets buyers, not just views. The numbers: Dd9TyC8ztdu on 10 Nov (views and comments public, the 280 leads are Adam's count),
 * against 623 reels with 5k+ views pulled with Apify that night (comments per 10,000 views: median 5, the 87 with a "comment …" ask 15).
 *
 * 13 Nov 2026, Adam: on the video page only (/c/<slug>, where the right kind of video is the point), with the car video of him and Clientb next to the reel,
 * "because we need to show that I did it for him as well"; off the value page, which has the results. Phones first: the two videos side by side at any width.
 */
const COPY = {
  sv: {
    label: "Visningar eller kunder", title: "Rätt video får köpare att *visa intresse*, inte bara ge visningar och likes.",
    sub: "Det här är en video jag gjorde åt Clientb Lowe.",
    stats: [["14 308", "visningar"], ["562", "kommentarer"], ["280", "leads"]],
    note: "En vanlig reel får 5 kommentarer per 10 000 visningar. De som ber om en kommentar får 15. Vi fick 393 per 10 000 visningar.",
    source: "623 reels med över 5 000 visningar, mätta i november 2026.",
    capReel: "Videon, oktober 2026", capSaid: "Clientb Lowe om att jobba med mig",
  },
  en: {
    label: "Views or clients", title: "The right video gets buyers to *show interest* instead of just views and likes.",
    sub: "This is a video I made for Clientb Lowe.",
    stats: [["14,308", "views"], ["562", "comments"], ["280", "leads"]],
    note: "A typical reel gets 5 comments per 10,000 views. Reels that ask for a comment get 15. We got 393 per 10,000 views.",
    source: "623 reels with 5,000+ views, measured November 2026.",
    capReel: "The video, October 2026", capSaid: "Clientb Lowe on working with me",
  },
} as const;

const proof = (file: string) => db.storage.from("value-assets").getPublicUrl(`proof/${file}`).data.publicUrl;
const em = (text: string) => text.split(/(\*[^*]+\*)/g).map((part, i) => part.startsWith("*") ? <span key={i} className="g">{part.slice(1, -1)}</span> : <span key={i}>{part}</span>);

export default function ViewsOrClients({ lang }: { lang: "sv" | "en" }) {
  const t = COPY[lang];
  return (
    <section className="vp-sec">
      <p className="vp-label">{t.label}</p>
      <h2 className="vp-h2">{em(t.title)}</h2>
      <p className="vp-sub">{t.sub}</p>
      <div className="vp-voc">
        <figure>
          <div className="vp-clip">
            <video controls playsInline preload="none" poster={proof("clientb-october-poster.jpg")} src={proof("clientb-october.mp4")} />
          </div>
          <figcaption>{t.capReel}</figcaption>
        </figure>
        <figure>
          <div className="vp-clip">
            <video controls playsInline preload="none" poster={proof("clientb-poster.jpg")} src={proof("clientb-testimonial.mp4")} />
          </div>
          <figcaption>{t.capSaid}</figcaption>
        </figure>
      </div>
      <div className="vp-stats">
        {t.stats.map(([n, label]) => <div key={label}><b>{n}</b><span>{label}</span></div>)}
      </div>
      <p className="vp-why-note">{t.note}</p>
      <p className="vp-why-src">{t.source}</p>
    </section>
  );
}
