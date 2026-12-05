"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen } from "lucide-react";

/* ------------------------------------------------------------------ *
 * A small markdown reader. The playbook lives in the vault as one .md
 * file; rather than pull in a renderer dependency we handle the subset
 * the playbook actually uses: headings, quotes (script lines), lists,
 * tables, rules and inline bold/italic/code.
 * ------------------------------------------------------------------ */

type Block =
  | { kind: "h2"; id: string; text: string }
  | { kind: "h3"; text: string }
  | { kind: "p"; text: string }
  | { kind: "quote"; lines: string[] }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] }
  | { kind: "table"; head: string[]; rows: string[][] }
  | { kind: "hr" };

const slug = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

function stripFrontmatter(md: string): string {
  if (!md.startsWith("---")) return md;
  const end = md.indexOf("\n---", 3);
  return end === -1 ? md : md.slice(md.indexOf("\n", end + 1) + 1);
}

function parse(md: string): { title: string; blocks: Block[] } {
  const lines = stripFrontmatter(md).split("\n");
  const blocks: Block[] = [];
  let title = "Sales Book";
  let i = 0;

  const row = (l: string) =>
    l.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) { i++; continue; }

    if (line.startsWith("# ")) { title = line.slice(2).trim(); i++; continue; }

    if (line.startsWith("## ")) {
      const text = line.slice(3).trim();
      blocks.push({ kind: "h2", id: slug(text), text });
      i++; continue;
    }

    if (line.startsWith("### ")) { blocks.push({ kind: "h3", text: line.slice(4).trim() }); i++; continue; }

    if (/^(---|\*\*\*)\s*$/.test(line)) { blocks.push({ kind: "hr" }); i++; continue; }

    if (line.startsWith(">")) {
      const acc: string[] = [];
      while (i < lines.length && lines[i].startsWith(">")) {
        const t = lines[i].replace(/^>\s?/, "").trim();
        if (t) acc.push(t);
        i++;
      }
      blocks.push({ kind: "quote", lines: acc });
      continue;
    }

    if (line.trimStart().startsWith("|")) {
      const tbl: string[][] = [];
      while (i < lines.length && lines[i].trimStart().startsWith("|")) {
        if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) tbl.push(row(lines[i].trim()));
        i++;
      }
      if (tbl.length) blocks.push({ kind: "table", head: tbl[0], rows: tbl.slice(1) });
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, "").trim());
        i++;
      }
      blocks.push({ kind: "ul", items });
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, "").trim());
        i++;
      }
      blocks.push({ kind: "ol", items });
      continue;
    }

    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,3}\s|>|\s*[-*]\s|\s*\d+\.\s|\s*\||---\s*$)/.test(lines[i])
    ) {
      para.push(lines[i].trim());
      i++;
    }
    if (para.length) blocks.push({ kind: "p", text: para.join(" ") });
  }

  return { title, blocks };
}

/** Inline **bold**, *italic* and `code`. */
function Inline({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g).filter(Boolean);
  return (
    <>
      {parts.map((p, k) => {
        if (p.startsWith("**") && p.endsWith("**"))
          return <strong key={k} className="font-semibold text-[var(--text)]">{p.slice(2, -2)}</strong>;
        if (p.startsWith("*") && p.endsWith("*"))
          return <em key={k} className="italic text-[#e8e8e8]">{p.slice(1, -1)}</em>;
        if (p.startsWith("`") && p.endsWith("`"))
          return (
            <code key={k} className="rounded bg-[#1A1A1A] px-1 py-0.5 font-mono text-[11px] text-[var(--ember)]">
              {p.slice(1, -1)}
            </code>
          );
        return <span key={k}>{p}</span>;
      })}
    </>
  );
}

export default function SalesBookPage() {
  const [md, setMd] = useState<string | null>(null);
  const [updated, setUpdated] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState<string>("");
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void (async () => {
      const onMac = "The Sales Book is read from your notes on the Mac. Open the hub on the Mac to see it.";
      let res: Response;
      try { res = await fetch("/api/sales-book"); }
      catch { setError("Couldn't load the Sales Book. Check your connection and reload."); return; }
      // The hosted hub answers 202 {reason:"worker"}: the playbook lives in the vault on the Mac.
      if (res.status === 202) { setError(onMac); return; }
      if (!res.ok) {
        setError("Playbook not found. Expected Brain/Adam/Knowledge Base/Sales Call Playbook.md");
        return;
      }
      const d = (await res.json().catch(() => ({}))) as { content?: unknown; updated_at?: unknown };
      if (typeof d.content !== "string") { setError(onMac); return; }
      setMd(d.content);
      setUpdated(typeof d.updated_at === "string" ? d.updated_at.slice(0, 10) : "");
    })();
  }, []);

  const { title, blocks } = useMemo(() => (md ? parse(md) : { title: "Sales Book", blocks: [] as Block[] }), [md]);
  const sections = useMemo(
    () => blocks.filter((b): b is Extract<Block, { kind: "h2" }> => b.kind === "h2"),
    [blocks],
  );

  // The dash layout owns the scroll container (<main>), so spy on that rather than the page.
  const spy = useCallback(() => {
    const box = root.current;
    if (!box) return;
    const top = box.getBoundingClientRect().top;
    let current = "";
    for (const s of box.querySelectorAll<HTMLElement>("[data-section]")) {
      if (s.getBoundingClientRect().top - top <= 110) current = s.dataset.section ?? "";
    }
    setActive(current);
  }, []);

  useEffect(() => {
    const pane = root.current?.closest("main");
    if (!pane) return;
    pane.addEventListener("scroll", spy, { passive: true });
    spy();
    return () => pane.removeEventListener("scroll", spy);
  }, [spy, md]);

  function jump(id: string) {
    root.current
      ?.querySelector<HTMLElement>(`[data-section="${id}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div ref={root} className="fade-in">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="page-title">Sales Book</h1>
        <span className="text-xs text-[var(--dim)]">
          The full call, start to finish. Read it before you drill.
        </span>
        {updated && <span className="ml-auto text-[10px] tabular-nums text-[var(--faint)]">updated {updated}</span>}
      </div>

      {error && (
        <div className="mt-4 rounded border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-xs text-[var(--muted)]">{error}</div>
      )}

      {!md && !error && <div className="mt-12 text-center text-sm text-[var(--faint)] pulse-soft">Loading…</div>}

      {md && (
        <div className="mt-5 grid items-start gap-8 lg:grid-cols-[210px_1fr]">
          {/* Stage nav */}
          <aside className="hidden max-h-[calc(100vh-8rem)] overflow-y-auto lg:sticky lg:top-0 lg:block">
            <div className="mb-2 flex items-center gap-2 px-2 text-[10px] font-medium uppercase tracking-wider text-[var(--faint)]">
              <BookOpen size={11} /> Stages
            </div>
            <nav className="space-y-0.5">
              {sections.map((s) => (
                <button
                  key={s.id}
                  onClick={() => jump(s.id)}
                  className={[
                    "block w-full rounded-md px-2 py-1.5 text-left text-[11px] leading-snug transition-colors cursor-pointer",
                    active === s.id
                      ? "bg-[var(--blue)]/12 text-[var(--ember)]"
                      : "text-[#7a7a7a] hover:bg-[var(--panel-2)] hover:text-[var(--text)]",
                  ].join(" ")}
                >
                  {s.text}
                </button>
              ))}
            </nav>
          </aside>

          {/* Reader */}
          <div className="pb-16">
            <div className="max-w-[74ch]">
              <h2 className="text-2xl font-semibold tracking-tight text-[var(--text)]">{title}</h2>

              {blocks.map((b, k) => {
                switch (b.kind) {
                  case "h2":
                    return (
                      <h3
                        key={k}
                        data-section={b.id}
                        className="mt-11 scroll-mt-4 border-b border-[var(--panel-2)] pb-2 text-[15px] font-semibold tracking-tight text-[var(--text)]"
                      >
                        {b.text}
                      </h3>
                    );
                  case "h3":
                    return (
                      <h4 key={k} className="mt-7 text-[13px] font-semibold text-[var(--ember)]">
                        <Inline text={b.text} />
                      </h4>
                    );
                  case "p":
                    return (
                      <p key={k} className="mt-3 text-[13px] leading-[1.75] text-[#c8c8c8]">
                        <Inline text={b.text} />
                      </p>
                    );
                  case "quote":
                    return (
                      <blockquote
                        key={k}
                        className="mt-4 rounded-r-lg border-l-2 border-[var(--ember)] bg-[#101617] px-4 py-3 text-[13px] leading-[1.7] text-[#e2e2e2]"
                      >
                        {b.lines.map((l, j) => (
                          <p key={j} className={j ? "mt-2" : ""}>
                            <Inline text={l} />
                          </p>
                        ))}
                      </blockquote>
                    );
                  case "ul":
                    return (
                      <ul key={k} className="mt-3 space-y-1.5">
                        {b.items.map((it, j) => (
                          <li key={j} className="flex gap-2.5 text-[13px] leading-[1.7] text-[#c8c8c8]">
                            <span className="mt-[9px] h-1 w-1 flex-shrink-0 rounded-full bg-[#3f3f3f]" />
                            <span><Inline text={it} /></span>
                          </li>
                        ))}
                      </ul>
                    );
                  case "ol":
                    return (
                      <ol key={k} className="mt-3 space-y-1.5">
                        {b.items.map((it, j) => (
                          <li key={j} className="flex gap-2.5 text-[13px] leading-[1.7] text-[#c8c8c8]">
                            <span className="mt-[1px] w-4 flex-shrink-0 text-right text-[11px] tabular-nums text-[var(--ember)]">
                              {j + 1}
                            </span>
                            <span><Inline text={it} /></span>
                          </li>
                        ))}
                      </ol>
                    );
                  case "table":
                    return (
                      <div key={k} className="mt-4 overflow-x-auto rounded-lg border border-[var(--panel-2)]">
                        <table className="w-full border-collapse text-[12px]">
                          <thead>
                            <tr className="bg-[var(--panel-2)]">
                              {b.head.map((h, j) => (
                                <th key={j} className="border-b border-[var(--panel-2)] px-3 py-2 text-left font-medium text-[var(--dim)]">
                                  <Inline text={h} />
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {b.rows.map((r, j) => (
                              <tr key={j} className="align-top">
                                {r.map((c, m) => (
                                  <td
                                    key={m}
                                    className={[
                                      "border-b border-[var(--panel-2)] px-3 py-2 leading-[1.6]",
                                      m === 0 ? "w-[34%] text-[#e2e2e2]" : "text-[#b4b4b4]",
                                    ].join(" ")}
                                  >
                                    <Inline text={c} />
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    );
                  case "hr":
                    return <div key={k} className="mt-9 h-px bg-[var(--panel-2)]" />;
                }
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
