import Link from "next/link";
import { formatMoney, type Minor } from "@/lib/accounting/money";

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export const sp = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {actions && <div className="no-print flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

/** Shows ?error= and ?ok= messages set by server actions. */
export async function Flash({ searchParams }: { searchParams: SearchParams }) {
  const p = await searchParams;
  const error = sp(p.error);
  const ok = sp(p.ok);
  return (
    <>
      {error && <div role="alert" className="no-print mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}
      {ok && <div role="status" className="no-print mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{ok}</div>}
    </>
  );
}

export function Card({ title, actions, children, className = "", pad = true }: { title?: string; actions?: React.ReactNode; children: React.ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          {title && <h2 className="text-sm font-semibold">{title}</h2>}
          {actions}
        </div>
      )}
      <div className={pad ? "p-4" : ""}>{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint, tone = "default", href }: { label: string; value: string; hint?: string; tone?: "default" | "good" | "bad"; href?: string }) {
  const color = tone === "good" ? "text-emerald-700" : tone === "bad" ? "text-red-700" : "text-slate-900";
  const body = (
    <div className="card p-4 h-full">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`mt-1 text-xl font-semibold tabular-nums ${color}`}>{value}</div>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </div>
  );
  return href ? <Link href={href} className="block hover:opacity-90">{body}</Link> : body;
}

const BADGE: Record<string, string> = {
  green: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  amber: "bg-amber-50 text-amber-800 ring-amber-600/20",
  red: "bg-red-50 text-red-700 ring-red-600/20",
  slate: "bg-slate-100 text-slate-700 ring-slate-500/20",
  blue: "bg-sky-50 text-sky-700 ring-sky-600/20",
};
export function Badge({ children, color = "slate" }: { children: React.ReactNode; color?: keyof typeof BADGE }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${BADGE[color]}`}>{children}</span>;
}

export function StatusBadge({ status }: { status: string }) {
  const map: Record<string, keyof typeof BADGE> = {
    POSTED: "green", APPROVED: "green", ACTIVE: "green", OPEN: "green", PAID: "green", CONFIRMED: "green", FULL: "green",
    DRAFT: "slate", ISSUED: "blue", TRIAL: "blue", PENDING: "amber", PENDING_APPROVAL: "amber", LOCKED: "amber", PAST_DUE: "amber", READ_ONLY: "amber",
    CLOSED: "slate", VOID: "slate", SUPERSEDED: "slate", CANCELLED: "slate", SUSPENDED: "red", REJECTED: "red", BLOCKED: "red",
  };
  return <Badge color={map[status] ?? "slate"}>{status.replace(/_/g, " ").toLowerCase()}</Badge>;
}

export function Money({ value, currency, blankZero }: { value: Minor; currency?: string; blankZero?: boolean }) {
  return <span className={value < 0n ? "text-red-700" : undefined}>{formatMoney(value, currency, { blankZero })}</span>;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="px-4 py-10 text-center text-sm text-slate-500">{children}</div>;
}

export function Field({ label, children, hint, className = "" }: { label: string; children: React.ReactNode; hint?: string; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

export const fmtDate = (d: Date | null | undefined) =>
  d ? d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "—";
export const fmtDateTime = (d: Date | null | undefined) =>
  d ? d.toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
