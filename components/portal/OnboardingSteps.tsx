"use client";

// The top of a new client's portal: six steps from "yes" to the onboarding call. Sign and pay are
// gates; the questions and the payment open together at signing. Written for someone who has never seen the hub: no internal words,
// one thing to do per step, and what is done stays visible as done.
//
// In a preview (Adam, before sending) every step is laid open and nothing can be submitted.

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Download, ExternalLink, Lock, Upload } from "lucide-react";
import CalInline from "@/app/v/[slug]/CalInline";
import type { PortalOnboarding } from "@/lib/portal-onboarding";
import type { ClientDetails, StepKey } from "@/lib/client-onboarding";

const TITLES: Record<StepKey, { title: string; sub: string }> = {
  details: { title: "Dina uppgifter", sub: "Företagets uppgifter till avtalet och fakturan." },
  sign: { title: "Avtalet", sub: "Läs igenom och signera." },
  questions: { title: "Frågorna", sub: "30 till 45 minuter. Svara med rösten eller i text." },
  pay: { title: "Betalning", sub: "Första betalningen startar arbetet." },
  upload: { title: "Ladda upp ditt material", sub: "Bilder, filmer och det du redan har." },
  book: { title: "Boka onboardingsamtalet", sub: "En timme på Google Meet." },
};

const EMPTY: ClientDetails = { company: "", orgNo: "", address: "", postcode: "", city: "", vatRegistered: true, invoiceEmail: "", signerName: "" };

type UpFile = { id: string; name: string; size: number; pct: number; state: "up" | "done" | "fail"; note?: string };
const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

/** Send one file's bytes straight to Google on a session URL. Picks up where it stopped if the line drops. */
function putFile(url: string, file: File, onPct: (p: number) => void): Promise<void> {
  const send = (from: number) => new Promise<void>((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("PUT", url);
    if (from > 0) x.setRequestHeader("Content-Range", `bytes ${from}-${file.size - 1}/${file.size}`);
    x.upload.onprogress = (e) => onPct(Math.min(99, Math.round(((from + e.loaded) / file.size) * 100)));
    x.onload = () => (x.status === 200 || x.status === 201 ? resolve() : reject(new Error(String(x.status))));
    x.onerror = () => reject(new Error("network"));
    x.send(from > 0 ? file.slice(from) : file);
  });
  // How much Google already has: "308" with a Range header means "continue after this byte".
  const got = () => new Promise<number>((resolve) => {
    const x = new XMLHttpRequest();
    x.open("PUT", url);
    x.setRequestHeader("Content-Range", `bytes */${file.size}`);
    x.onload = () => {
      if (x.status === 200 || x.status === 201) return resolve(file.size);
      const m = /-(\d+)$/.exec(x.getResponseHeader("Range") ?? "");
      resolve(m ? Number(m[1]) + 1 : 0);
    };
    x.onerror = () => resolve(-1);
    x.send();
  });
  return (async () => {
    let from = 0;
    for (let attempt = 0; ; attempt++) {
      try { await send(from); return; } catch (e) {
        if (attempt >= 5) throw e;
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
        const have = await got();
        if (have >= file.size) return;
        from = Math.max(0, have);
      }
    }
  })();
}

const day = (iso: string) => new Date(iso.length > 10 ? iso : iso + "T12:00:00Z").toLocaleDateString("sv-SE", { day: "numeric", month: "long", year: "numeric" });

export default function OnboardingSteps({ initial, token }: { initial: PortalOnboarding; token: string }) {
  const [ob, setOb] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState<ClientDetails>({ ...EMPTY, ...(initial.details ?? {}), invoiceEmail: initial.details?.invoiceEmail || initial.prefill.email || "", signerName: initial.details?.signerName || initial.prefill.name });
  const [signName, setSignName] = useState("");
  const [accept, setAccept] = useState(false);
  const [editDetails, setEditDetails] = useState(false);
  const [files, setFiles] = useState<UpFile[]>([]);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const patchFile = (id: string, p: Partial<UpFile>) => setFiles((fs) => fs.map((f) => (f.id === id ? { ...f, ...p } : f)));
  const uploadFiles = async (list: FileList | File[]) => {
    if (ob.preview) { setErr("Förhandsvisning: inget skickas härifrån."); return; }
    // One at a time: a phone on mobile data finishes one film sooner than it finishes five at once.
    const batch = Array.from(list).filter((f) => f.size > 0).map((file) => ({ file, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}` }));
    setFiles((fs) => [...fs, ...batch.map(({ file, id }) => ({ id, name: file.name, size: file.size, pct: 0, state: "up" as const }))]);
    for (const { file, id } of batch) {
      try {
        const res = await fetch(`/api/p/${token}/onboarding`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "upload_start", name: file.name, type: file.type, size: file.size }) });
        const json = await res.json();
        if (!res.ok || !json.uploadUrl) throw new Error(json.error || "Något gick fel.");
        await putFile(json.uploadUrl as string, file, (pct) => patchFile(id, { pct }));
        patchFile(id, { pct: 100, state: "done" });
      } catch (e) {
        const m = (e as Error).message;
        patchFile(id, { state: "fail", note: /^\d+$|network/.test(m) ? "Gick inte att ladda upp. Försök igen, eller lägg filen i Google Drive-mappen." : m });
      }
    }
  };
  const uploading = files.some((f) => f.state === "up");
  const uploaded = files.filter((f) => f.state === "done").length;

  const act = useCallback(async (body: Record<string, unknown>, quiet = false) => {
    if (ob.preview) { if (!quiet) setErr("Förhandsvisning: inget skickas härifrån."); return; }
    if (!quiet) { setBusy(true); setErr(null); }
    try {
      const res = await fetch(`/api/p/${token}/onboarding`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Något gick fel.");
      setOb(json as PortalOnboarding);
      setEditDetails(false);
    } catch (e) {
      if (!quiet) setErr((e as Error).message);
    } finally {
      if (!quiet) setBusy(false);
    }
  }, [ob.preview, token]);

  // Step 2 with eSignatures: ask for the sign page and go there. They come back to ?signerat=1.
  const startEsign = useCallback(async () => {
    if (ob.preview) { setErr("Förhandsvisning: inget skickas härifrån."); return; }
    setBusy(true); setErr(null);
    try {
      const res = await fetch(`/api/p/${token}/onboarding`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "esign_start" }) });
      const json = await res.json();
      if (!res.ok || !json.signUrl) throw new Error(json.error || "Något gick fel.");
      window.location.href = json.signUrl as string;
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }, [ob.preview, token]);

  const step = (k: StepKey) => ob.steps.find((s) => s.key === k)!;
  const paid = step("pay").done;

  // While the payment or the questions are outstanding, ask every 20 s whether Stripe (or Adam)
  // has recorded the payment, or whether the questions came in from their own page.
  const waitingForPayment = step("sign").done && (!paid || !step("questions").done || !step("book").done) && !ob.preview;
  // Back from eSignatures (or a contract is open): the signature lands by webhook, so ask every 5 s until it shows.
  const waitingForSignature = ob.esign && !step("sign").done && step("sign").open && ob.esignOpen && !ob.preview;
  useEffect(() => {
    if (!waitingForSignature) return;
    const t = setInterval(() => void act({ action: "status" }, true), 5_000);
    return () => clearInterval(t);
  }, [waitingForSignature, act]);
  useEffect(() => {
    if (!waitingForPayment) return;
    const t = setInterval(() => void act({ action: "status" }, true), 20_000);
    return () => clearInterval(t);
  }, [waitingForPayment, act]);

  // Cal.com's embed announces a finished booking to the page.
  const canBook = paid && !step("book").done && !ob.preview;
  useEffect(() => {
    if (!canBook) return;
    const on = (e: MessageEvent) => {
      const d = e.data as { originator?: string; type?: string; data?: Record<string, unknown> } | null;
      if (d?.originator === "CAL" && typeof d.type === "string" && /bookingSuccessful/i.test(d.type)) void act({ action: "booked", booking: d.data ?? {} }, true);
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [canBook, act]);

  const first = ob.invoices.find((i) => i.n === 1);
  // Later instalments open on their date, long after the pay step is ticked: without this the client had no
  // pay button for invoice 2 and 3 anywhere (24 Nov 2026).
  const laterDue = ob.invoices.filter((i) => i.n > 1 && i.status === "open" && i.hostedUrl);
  const show = (k: StepKey) => ob.preview || step(k).open || (k === "details" && editDetails);
  const input = "w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-3 py-2.5 text-[14px] text-[var(--text)] outline-none focus:border-[var(--text)]";
  const primary = "inline-flex items-center justify-center gap-2 rounded-md bg-[var(--text)] px-4 py-2.5 text-[13px] font-medium [color:var(--bg)]! disabled:opacity-40";
  const ghost = "inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] px-3 py-2 text-[12px] text-[var(--text)] hover:border-[var(--text)]";

  const laterDueBlock = laterDue.length > 0 && !ob.preview && (
    <div className="mb-3 space-y-2">
      {laterDue.map((i) => (
        <div key={i.n} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--text)]/40 bg-[var(--panel)] px-5 py-4">
          <div className="min-w-0">
            <div className="text-[14px] font-medium">Betalning {i.n} av {i.of}{i.number ? ` · faktura ${i.number}` : ""}: {i.total}</div>
            <div className="mt-0.5 text-[12px] text-[var(--faint)]">{i.exVat} + moms {i.vat} · förfaller {day(i.payBy ?? i.dueOn)}{ob.bankLine ? ` · Banköverföring: ${ob.bankLine}. Ange fakturanumret.` : ""}</div>
          </div>
          <div className="flex flex-wrap gap-2">
            <a href={i.hostedUrl!} target="_blank" rel="noreferrer" className={primary}>Betala med kort <ExternalLink size={13} /></a>
            {i.pdfUrl && <a href={i.pdfUrl} target="_blank" rel="noreferrer" className={ghost}>Ladda ner fakturan <Download size={12} /></a>}
          </div>
        </div>
      ))}
    </div>
  );

  if (ob.allDone && !ob.preview) {
    return (
      <section>
        {laterDueBlock}
        <div className="rounded-xl border border-[var(--line)] bg-[var(--panel)] px-5 py-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="inline-flex items-center gap-2 text-[13px] font-medium"><Check size={14} className="text-[var(--good)]" /> Allt är klart. Vi är igång.</span>
          <a href={`/p/${token}/avtal`} target="_blank" rel="noreferrer" className={ghost}>Avtalet <ExternalLink size={11} /></a>
          {ob.uploadUrl && <a href={ob.uploadUrl} target="_blank" rel="noreferrer" className={ghost}>Ladda upp material <ExternalLink size={11} /></a>}
          <a href={`https://cal.com/${ob.calLink}`} target="_blank" rel="noreferrer" className={ghost}>Boka samtal <ExternalLink size={11} /></a>
          {ob.invoices.filter((i) => i.pdfUrl).map((i) => (
            <a key={i.n} href={i.pdfUrl!} target="_blank" rel="noreferrer" className={ghost}>Faktura {i.n} <Download size={11} /></a>
          ))}
        </div>
        </div>
      </section>
    );
  }

  return (
    <section>
      {laterDueBlock}
      {ob.preview && (
        <div className="mb-4 rounded-lg border border-[var(--gold)]/40 bg-[var(--gold-soft)] px-4 py-2.5 text-[12px] text-[var(--text)]">
          Preview: this is what the client sees. Every step is laid open here; for them one opens at a time.
        </div>
      )}
      <h1 className="text-[26px] font-medium leading-tight tracking-tight">{ob.welcome.title}</h1>
      <p className="mt-2 max-w-xl text-[14px] leading-relaxed text-[var(--muted)]">
        Sex steg. Avtalet och betalningen tar tio minuter, frågorna 30 till 45. När allt är klart har jag det jag behöver, och det första innehållet är klart att posta inom {ob.firstContentDays} dagar.
      </p>
      {err && <p className="mt-4 rounded-md border border-[var(--bad)]/40 bg-[var(--bad-soft)] px-3 py-2 text-[13px]">{err}</p>}

      <ol className="mt-6 space-y-2.5">
        {ob.steps.map((s, idx) => {
          const t = TITLES[s.key];
          const locked = !s.done && !s.open && !ob.preview;
          // The agreement needs their company details in it: say so in red until they are saved.
          const needsDetails = s.key === "sign" && !s.done && (!ob.details || editDetails);
          return (
            <li key={s.key} className={`rounded-xl border px-5 py-4 ${s.open || ob.preview ? "border-[var(--text)]/40 bg-[var(--panel)]" : "border-[var(--line)]"} ${locked && !needsDetails ? "opacity-55" : ""}`}>
              <div className="flex items-center gap-3">
                <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[12px] font-medium ${s.done ? "bg-[var(--good)] [color:var(--bg)]!" : "border border-[var(--line-2)] text-[var(--muted)]"}`}>
                  {s.done ? <Check size={14} /> : locked ? <Lock size={11} /> : idx + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[15px] font-medium">{t.title}</div>
                  <div className={`text-[12px] ${needsDetails ? "font-medium text-[var(--bad)]" : "text-[var(--faint)]"}`}>
                    {needsDetails ? "Fyll i och spara ”Dina uppgifter” i steg 1 först. Sedan kan du signera avtalet." : s.key === "sign" && ob.signed ? `Signerat ${day(ob.signed.at)} av ${ob.signed.name}` : s.key === "pay" && s.done ? "Betald. Tack!" : s.key === "questions" && s.done ? "Svaren har kommit in. Tack!" : t.sub}
                  </div>
                </div>
                {s.key === "details" && s.done && !ob.signed && !editDetails && !ob.preview && (
                  <button className="text-[12px] text-[var(--faint)] underline" onClick={() => setEditDetails(true)}>Ändra</button>
                )}
                {s.key === "sign" && s.done && <a href={`/p/${token}/avtal`} target="_blank" rel="noreferrer" className={ghost}>Öppna <ExternalLink size={11} /></a>}
              </div>

              {s.key === "details" && show("details") && (
                <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void act({ action: "details", details: form }); }}>
                  {([
                    ["company", "Företagets namn", "sm:col-span-2"], ["orgNo", "Organisationsnummer", ""], ["invoiceEmail", "Mejl för fakturor", ""],
                    ["address", "Adress", "sm:col-span-2"], ["postcode", "Postnummer", ""], ["city", "Ort", ""], ["signerName", "Ditt namn (den som signerar)", "sm:col-span-2"],
                  ] as const).map(([k, label, span]) => (
                    <label key={k} className={`block ${span}`}>
                      <span className="mb-1 block text-[12px] text-[var(--muted)]">{label}</span>
                      <input className={input} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} required />
                    </label>
                  ))}
                  <label className="flex items-center gap-2 text-[13px] text-[var(--muted)] sm:col-span-2">
                    <input type="checkbox" checked={form.vatRegistered} onChange={(e) => setForm({ ...form, vatRegistered: e.target.checked })} /> Företaget är momsregistrerat
                  </label>
                  <div className="sm:col-span-2">
                    <button className={primary} disabled={busy}>Spara och gå vidare till avtalet</button>
                    <p className="mt-2 text-[12px] text-[var(--muted)]">Uppgifterna skrivs in i avtalet och på fakturan när du sparar. Avtalet går inte att signera innan dess.</p>
                  </div>
                </form>
              )}

              {s.key === "sign" && show("sign") && (
                <div className="mt-4">
                  <iframe key={JSON.stringify(ob.details ?? {})} title="Avtalet" src={`/p/${token}/avtal${ob.preview ? "?preview=1" : ""}`} className="h-[520px] w-full rounded-lg border border-[var(--line)] bg-white" />
                  <div className="mt-2"><a href={`/p/${token}/avtal${ob.preview ? "?preview=1" : ""}`} target="_blank" rel="noreferrer" className="text-[12px] text-[var(--faint)] underline">Öppna avtalet i ett eget fönster</a></div>
                  {ob.esign ? (
                    <div className="mt-4 grid gap-3 sm:max-w-md">
                      <p className="text-[13px] leading-snug text-[var(--muted)]">
                        {ob.esignOpen
                          ? "Har du redan signerat? Det kan ta en liten stund innan det syns här. Annars öppnar knappen signeringen igen."
                          : "Du signerar hos eSignatures. Efteråt får både du och jag det signerade avtalet som PDF på mejlen."}
                      </p>
                      <div><button className={primary} disabled={busy || needsDetails} onClick={() => void startEsign()}>{ob.esignOpen ? "Fortsätt signera" : "Signera avtalet"}</button></div>
                    </div>
                  ) : (
                  <div className="mt-4 grid gap-3 sm:max-w-md">
                    <label className="block">
                      <span className="mb-1 block text-[12px] text-[var(--muted)]">Skriv ditt fullständiga namn</span>
                      <input className={input} value={signName} onChange={(e) => setSignName(e.target.value)} placeholder={ob.details?.signerName || ob.prefill.name} />
                    </label>
                    <label className="flex items-start gap-2 text-[13px] leading-snug text-[var(--muted)]">
                      <input type="checkbox" className="mt-0.5" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
                      Jag har läst avtalet och godkänner det för {ob.details?.company || "företaget"}. Min signatur sparas med datum och tid.
                    </label>
                    <div><button className={primary} disabled={busy || !signName.trim() || !accept || needsDetails} onClick={() => void act({ action: "sign", name: signName, accept })}>Signera avtalet</button></div>
                  </div>
                  )}
                </div>
              )}

              {s.key === "questions" && show("questions") && (
                <div className="mt-4">
                  <p className="max-w-xl text-[13px] leading-relaxed text-[var(--muted)]">
                    Dina svar är grunden för allt jag skriver och gör åt dig. Enklast är att prata in svaren: spela in direkt på sidan eller ladda upp en ljudfil. Du kan pausa och fortsätta senare, det du har svarat sparas i din webbläsare.
                    {ob.questionsSkipped > 0 ? ` ${ob.questionsSkipped} frågor har du redan svarat på tidigare, så de är borttagna.` : ""}
                  </p>
                  <div className="mt-3">
                    {ob.questionsUrl
                      ? <a href={ob.questionsUrl} target="_blank" rel="noreferrer" className={primary}>Öppna frågorna <ExternalLink size={13} /></a>
                      : <span className="text-[13px] text-[var(--faint)]">Frågorna görs klara.</span>}
                  </div>
                  <p className="mt-3 text-[12px] text-[var(--faint)]">Du behöver inte vara klar med frågorna för att betala, men svara innan vårt onboardingsamtal.</p>
                </div>
              )}

              {s.key === "pay" && show("pay") && (
                <div className="mt-4">
                  {first && (first.status === "open" || ob.preview) ? (
                    <>
                      <div className="rounded-lg border border-[var(--line)] px-4 py-3">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <span className="text-[13px] text-[var(--muted)]">Betalning 1 av {first.of}{first.number ? ` · faktura ${first.number}` : ""}</span>
                          <span className="text-[20px] font-medium tabular-nums">{first.total}</span>
                        </div>
                        <div className="mt-1 text-[12px] text-[var(--faint)]">{first.exVat} + moms {first.vat} · förfaller {day(first.payBy ?? first.dueOn)}</div>
                      </div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {first.hostedUrl && <a href={first.hostedUrl} target="_blank" rel="noreferrer" className={primary}>Betala med kort <ExternalLink size={13} /></a>}
                        {first.pdfUrl && <a href={first.pdfUrl} target="_blank" rel="noreferrer" className={ghost}>Ladda ner fakturan <Download size={12} /></a>}
                      </div>
                      {ob.bankLine && <p className="mt-3 text-[13px] leading-relaxed text-[var(--muted)]">Eller betala med banköverföring: <span className="text-[var(--text)]">{ob.bankLine}</span>. Ange fakturanumret. Sidan uppdateras när betalningen är registrerad.</p>}
                    </>
                  ) : (
                    <p className="text-[13px] text-[var(--muted)]">Fakturan görs klar nu. Den dyker upp här inom kort.</p>
                  )}
                  {ob.invoices.length > 1 && (
                    <div className="mt-4 space-y-1 text-[12px] text-[var(--faint)]">
                      {ob.invoices.filter((i) => i.n > 1).map((i) => <div key={i.n}>Betalning {i.n} av {i.of}: {i.total}, faktureras {day(i.dueOn)}</div>)}
                    </div>
                  )}
                </div>
              )}

              {s.key === "upload" && show("upload") && (
                <div className="mt-4">
                  <p className="max-w-xl text-[13px] leading-relaxed text-[var(--muted)]">Bilder på dig, filmer och klipp du redan har, logotyp och annat material. Stora filer går bra, och du kan fylla på när som helst. Välj det som är enklast för dig:</p>
                  <div
                    role="button" tabIndex={0}
                    onClick={() => picker.current?.click()}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); picker.current?.click(); } }}
                    onDragOver={(e) => { e.preventDefault(); setOver(true); }}
                    onDragLeave={() => setOver(false)}
                    onDrop={(e) => { e.preventDefault(); setOver(false); void uploadFiles(e.dataTransfer.files); }}
                    className={`mt-3 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-4 py-8 text-center ${over ? "border-[var(--text)] bg-[var(--bg)]" : "border-[var(--line-2)] hover:border-[var(--text)]"}`}
                  >
                    <Upload size={20} className="text-[var(--muted)]" />
                    <div className="text-[14px] font-medium">Dra hit dina filer, eller klicka för att välja</div>
                    <div className="text-[12px] text-[var(--faint)]">De sparas direkt i din mapp. Du behöver inget Google-konto.</div>
                    <input ref={picker} type="file" multiple className="hidden" onChange={(e) => { if (e.target.files?.length) void uploadFiles(e.target.files); e.target.value = ""; }} />
                  </div>
                  {files.length > 0 && (
                    <ul className="mt-3 space-y-1.5">
                      {files.map((f) => (
                        <li key={f.id} className="rounded-md border border-[var(--line)] px-3 py-2">
                          <div className="flex items-center justify-between gap-3 text-[13px]">
                            <span className="min-w-0 truncate">{f.name}</span>
                            <span className={`shrink-0 text-[12px] ${f.state === "fail" ? "text-[var(--bad)]" : "text-[var(--faint)]"}`}>
                              {f.state === "done" ? <span className="inline-flex items-center gap-1 text-[var(--good)]"><Check size={12} /> Uppladdad</span> : f.state === "fail" ? "Misslyckades" : `${f.pct} % av ${mb(f.size)}`}
                            </span>
                          </div>
                          {f.state === "up" && <div className="mt-1.5 h-1 overflow-hidden rounded bg-[var(--line)]"><div className="h-full bg-[var(--text)] transition-[width]" style={{ width: `${f.pct}%` }} /></div>}
                          {f.note && <div className="mt-1 text-[12px] text-[var(--bad)]">{f.note}</div>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {uploading && <p className="mt-2 text-[12px] text-[var(--faint)]">Håll sidan öppen tills allt är uppladdat.</p>}
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    {ob.uploadUrl
                      ? <a href={ob.uploadUrl} target="_blank" rel="noreferrer" className={ghost}>Öppna din Google Drive-mapp <ExternalLink size={12} /></a>
                      : <span className="text-[13px] text-[var(--faint)]">Din mapp görs klar.</span>}
                    <button className={uploaded > 0 && !uploading ? primary : ghost} disabled={busy || uploading} onClick={() => void act({ action: "uploads_done" })}>Jag har laddat upp allt</button>
                  </div>
                </div>
              )}

              {s.key === "book" && show("book") && (
                <div className="mt-4">
                  <p className="max-w-xl text-[13px] leading-relaxed text-[var(--muted)]">Välj en tid för vårt onboardingsamtal, en timme på Google Meet. Där går vi igenom dina svar, ordnar inloggningar och konton och bestämmer hur inspelningarna går till.</p>
                  <div className="mt-3 overflow-hidden rounded-lg border border-[var(--line)]"><CalInline calLink={ob.calLink} namespace="onboarding" /></div>
                  <p className="mt-3 text-[12px] text-[var(--faint)]">När du har bokat blir steget klart av sig självt.</p>
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {(paid || ob.preview) && (
        <div className="mt-6 rounded-xl border border-[var(--line)] bg-[var(--panel)] px-5 py-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--dim)]">Så jobbar vi</div>
          <p className="mt-2 max-w-xl text-[14px] leading-relaxed text-[var(--muted)]">{ob.welcome.lead}</p>
          <div className="mt-4 grid gap-5 sm:grid-cols-2">
            <div><div className="text-[13px] font-medium">Det du gör</div><ul className="mt-1.5 space-y-1 text-[13px] text-[var(--muted)]">{ob.welcome.you.map((x) => <li key={x}>· {x}</li>)}</ul></div>
            <div><div className="text-[13px] font-medium">Det jag gör</div><ul className="mt-1.5 space-y-1 text-[13px] text-[var(--muted)]">{ob.welcome.me.map((x) => <li key={x}>· {x}</li>)}</ul></div>
          </div>
          <p className="mt-4 max-w-xl text-[13px] leading-relaxed text-[var(--muted)]">{ob.welcome.contact}</p>
          <p className="mt-2 max-w-xl text-[13px] leading-relaxed text-[var(--muted)]">{ob.welcome.judged}</p>
        </div>
      )}
    </section>
  );
}
