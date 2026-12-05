"use client";

// The right-hand drawer: the hub's one modal pattern for forms and detail that should not take you
// off the page you are on. Escape closes it, the scrim closes it, focus lands inside it.

import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export function Drawer({ open, onClose, title, children, footer, width }: {
  open: boolean; onClose: () => void; title?: ReactNode; children: ReactNode; footer?: ReactNode; width?: number;
}) {
  const panel = useRef<HTMLDivElement>(null);
  // Callers pass an inline onClose, so it is a new function on every render. Held in a ref so typing in the
  // drawer (which re-renders the caller) never re-runs the focus below and yanks the cursor to the first field.
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close.current(); };
    window.addEventListener("keydown", onKey);
    const first = panel.current?.querySelector<HTMLElement>("input,textarea,select,button:not([data-close])");
    first?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;
  return (
    <>
      <div className="scrim" onClick={onClose} aria-hidden />
      <div ref={panel} className="drawer" role="dialog" aria-modal="true" style={width ? { width: `min(${width}px, 100vw)` } : undefined}>
        <div className="drawer-head">
          {title && <h2>{title}</h2>}
          <button data-close type="button" className="btn small" onClick={onClose} aria-label="Close">
            <X />
          </button>
        </div>
        <div className="drawer-body">{children}</div>
        {footer && <div className="drawer-foot">{footer}</div>}
      </div>
    </>
  );
}
