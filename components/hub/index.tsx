// The hub's furniture, in one vocabulary (import from "@/components/hub"; components/ui.tsx is the legacy set).
//
// Every piece here is a thin wrapper over a CSS class in app/globals.css (the system ported from
// the Clientb dashboard onto the hub's dark surfaces). No Tailwind inside: the classes carry the
// tokens, so a change to the palette or the radius happens in one file and every screen follows.
// Shape rule (see lib/ui-tokens.ts CHROME): a sidebar row is a pill, a tab is an underline, a
// control is a bordered button. Nothing here borrows another level's shape.

import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TableHTMLAttributes, TextareaHTMLAttributes } from "react";

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/** The 44px page title, with an optional one-line subtitle and an actions slot on the right. */
export function PageHead({ title, subtitle, actions, className }: {
  title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; className?: string;
}) {
  return (
    <div className={cx("page-head fade-up", className)}>
      <div className="min-w-0">
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

/** A card on the floor. `pad` adds the standard inner padding. */
export function Panel({ children, pad = false, className, ...rest }: {
  children: ReactNode; pad?: boolean; className?: string; id?: string; style?: React.CSSProperties;
}) {
  return <section className={cx("panel", pad && "panel-pad", className)} {...rest}>{children}</section>;
}

/** The small uppercase heading row at the top of a panel, with an optional right-hand slot. */
export function PanelHead({ title, right, className }: { title: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <div className={cx("panel-head", className)}>
      <h2>{title}</h2>
      {right && <div className="panel-right">{right}</div>}
    </div>
  );
}

/** A number tile: label, big value, optional delta and hint. `lead` makes it the blue one. */
export function Tile({ label, value, delta, hint, lead = false, className }: {
  label: ReactNode; value: ReactNode; delta?: ReactNode; hint?: ReactNode; lead?: boolean; className?: string;
}) {
  return (
    <div className={cx("panel tile", lead && "lead", className)}>
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      {delta && <div className="delta">{delta}</div>}
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

export type ButtonVariant = "default" | "primary" | "danger" | "ghost";

/** A bordered pill. `primary` is the blue fill with dark text; never tinted like a nav row. */
export function Button({ variant = "default", small = false, className, type = "button", ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; small?: boolean }) {
  return (
    <button
      type={type}
      className={cx("btn", variant !== "default" && variant, small && "small", className)}
      {...rest}
    />
  );
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cx("input", className)} {...rest} />;
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cx("textarea", className)} {...rest} />;
}

export function Select({ className, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cx("select", className)} {...rest} />;
}

/** A small bordered label. `on` lights it in the accent; `tone` paints a status. */
export function Chip({ children, on = false, tone, className, title }: {
  children: ReactNode; on?: boolean; tone?: "good" | "bad" | "gold" | "dim"; className?: string; title?: string;
}) {
  return <span title={title} className={cx("chip", on && "on", tone && `chip-${tone}`, className)}>{children}</span>;
}

/** A score badge. hot = the accent, up = good, down = bad, flat = quiet. */
export function Score({ children, tone = "flat", className, title }: {
  children: ReactNode; tone?: "hot" | "up" | "flat" | "down"; className?: string; title?: string;
}) {
  return <span title={title} className={cx("score", tone, className)}>{children}</span>;
}

/** A data table inside a horizontal scroller, so a wide table scrolls itself and not the page. */
export function Table({ className, children, ...rest }: TableHTMLAttributes<HTMLTableElement>) {
  return (
    <div className="table-wrap">
      <table className={cx("table", className)} {...rest}>{children}</table>
    </div>
  );
}

/** What a screen says when it has nothing to show. One strong line, then the next step. */
export function Empty({ title, children, action, className }: {
  title: ReactNode; children?: ReactNode; action?: ReactNode; className?: string;
}) {
  return (
    <div className={cx("empty", className)}>
      <strong>{title}</strong>
      {children && <div>{children}</div>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

/** A message row at the top of a screen. `bad` is the red one; `info` is quiet. */
export function Banner({ children, tone = "info", icon, className }: {
  children: ReactNode; tone?: "bad" | "info" | "gold"; icon?: ReactNode; className?: string;
}) {
  return (
    <div className={cx("banner", tone, className)} role={tone === "bad" ? "alert" : undefined}>
      {icon}
      <div className="min-w-0">{children}</div>
    </div>
  );
}
