import type { ReactNode } from "react";

export default function TabPlaceholder({
  title,
  phase,
  children,
}: {
  title: string;
  phase: string;
  children?: ReactNode;
}) {
  return (
    <div className="mx-auto max-w-3xl fade-in">
      <div className="rounded-[14px] border border-dashed border-[var(--line)] bg-[var(--panel-2)] p-10 text-center">
        <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-lg bg-[var(--blue)]/15 text-[var(--ember)] text-xs font-semibold">
          {phase}
        </div>
        <h2 className="text-base font-semibold text-[var(--text)]">{title}</h2>
        <p className="page-sub">{children}</p>
      </div>
    </div>
  );
}
