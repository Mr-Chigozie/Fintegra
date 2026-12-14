import Link from "next/link";
import type { TenantContext } from "@/lib/context";
import { cellText, type ReportTable } from "@/lib/reporting/table";

/** Excel / PDF / CSV download links for a report query (see /app/reports/export). */
export function ExportLinks({ ctx, query }: { ctx: TenantContext; query: string }) {
  if (!ctx.modules.has("export")) return null;
  const href = (f: string) => `/app/reports/export?${query}&format=${f}`;
  return (
    <span className="inline-flex gap-2">
      <Link href={href("xlsx")} prefetch={false} className="btn-secondary">Excel</Link>
      <Link href={href("pdf")} prefetch={false} className="btn-secondary">PDF</Link>
      <Link href={href("csv")} prefetch={false} className="btn-secondary">CSV</Link>
    </span>
  );
}

/** Renders a ReportTable on screen with the same rows the exports contain. */
export function ReportTableView({ t, company }: { t: ReportTable; company?: string }) {
  return (
    <div className="card mx-auto max-w-5xl p-6 sm:p-8">
      <header className="mb-5">
        {company && <div className="text-sm font-semibold">{company}</div>}
        <h2 className="text-xl font-semibold">{t.title}</h2>
        {t.subtitle?.map((s) => <div key={s} className="text-sm text-slate-500">{s}</div>)}
        {t.info && t.info.length > 0 && (
          <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {t.info.map(([k, v]) => <div key={k} className="flex gap-2"><dt className="w-32 shrink-0 font-medium text-slate-600">{k}</dt><dd>{v}</dd></div>)}
          </dl>
        )}
      </header>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b-2 border-slate-300 text-xs uppercase tracking-wide text-slate-500">
              {t.columns.map((c, i) => <th key={i} className={`px-2 py-2 ${c.kind === "text" ? "text-left" : "text-right"}`}>{c.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {t.rows.length === 0 && <tr><td colSpan={t.columns.length} className="px-2 py-8 text-center text-slate-500">No data for the selected filters.</td></tr>}
            {t.rows.map((r, ri) => {
              if (r.style === "blank") return <tr key={ri}><td colSpan={t.columns.length} className="h-3" /></tr>;
              const cls = r.style === "heading" ? "font-semibold text-slate-700 pt-3"
                : r.style === "detail" ? "text-xs text-slate-500"
                : r.style === "grand" ? "font-bold border-t-2 border-b-4 border-double border-slate-800"
                : r.style === "total" ? "font-semibold border-t border-slate-700"
                : r.style === "subtotal" ? "font-semibold border-t border-slate-300" : "";
              return (
                <tr key={ri} className={`${cls} ${r.style === "normal" || !r.style ? "border-b border-slate-100" : ""}`}>
                  {t.columns.map((c, ci) => {
                    const v = r.cells[ci] ?? null;
                    const neg = typeof v === "bigint" && v < 0n;
                    return (
                      <td key={ci} className={`px-2 py-1.5 ${c.kind === "text" ? "" : "num whitespace-nowrap"} ${neg ? "text-red-700" : ""}`} style={ci === 0 && r.indent ? { paddingLeft: `${0.5 + r.indent * 1.25}rem` } : undefined}>
                        {cellText(v, c.kind)}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {t.notes?.map((n) => <p key={n} className={`mt-3 text-xs ${/WARNING|DIFFERENCE|do not agree|No .* rate/.test(n) ? "text-red-700" : "text-slate-500"}`}>{n}</p>)}
    </div>
  );
}

/** Period filter form for report pages. */
export function RangeForm({ from, to, asAt, extra }: { from: string; to: string; asAt?: boolean; extra?: React.ReactNode }) {
  return (
    <form className="no-print flex flex-wrap items-end gap-2">
      {!asAt && <label><span className="label">From</span><input type="date" name="from" defaultValue={from} className="input" /></label>}
      {asAt && <input type="hidden" name="from" value={from} />}
      <label><span className="label">{asAt ? "As at" : "To"}</span><input type="date" name="to" defaultValue={to} className="input" /></label>
      {extra}
      <button className="btn-secondary">Update</button>
    </form>
  );
}
