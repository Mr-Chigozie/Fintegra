import Link from "next/link";
import type { TenantContext } from "@/lib/context";
import type { Range } from "@/lib/reports";
import { formatMoney, type Minor } from "@/lib/accounting/money";
import type { StatementLine } from "@/lib/accounting/statements";
import { fmtDate } from "@/components/ui";
import { PrintButton } from "@/components/client";
import { ExportLinks } from "@/components/report-table";

export function ReportFrame({ ctx, title, range, asAt, report, children, warning }: {
  ctx: TenantContext; title: string; range: Range; asAt?: boolean; report: string; children: React.ReactNode; warning?: string | null;
}) {
  const t = ctx.tenant;
  const framework = t.reportingFramework === "IFRS" ? "IFRS" : "IFRS for SMEs";
  return (
    <>
      <div className="no-print mb-4 flex flex-wrap items-end justify-between gap-3">
        <form className="flex flex-wrap items-end gap-2">
          {!asAt && <label><span className="label">From</span><input type="date" name="from" defaultValue={range.fromStr} className="input" /></label>}
          {asAt && <input type="hidden" name="from" value={range.fromStr} />}
          <label><span className="label">{asAt ? "As at" : "To"}</span><input type="date" name="to" defaultValue={range.toStr} className="input" /></label>
          <button className="btn-secondary">Update</button>
        </form>
        <div className="flex gap-2">
          <ExportLinks ctx={ctx} query={`report=${report}&from=${range.fromStr}&to=${range.toStr}`} />
          <PrintButton />
        </div>
      </div>
      <div className="card mx-auto max-w-4xl p-8">
        <header className="mb-6 text-center">
          {t.reportHeader && <div className="mb-1 text-xs uppercase tracking-wide text-slate-500">{t.reportHeader}</div>}
          <div className="text-lg font-semibold">{t.legalName || t.name}</div>
          {t.rcNumber && <div className="text-xs text-slate-500">{t.rcNumber}</div>}
          <h1 className="mt-2 text-xl font-semibold">{title}</h1>
          <div className="text-sm text-slate-500">
            {asAt ? `As at ${fmtDate(range.to)}` : `For the period ${fmtDate(range.from)} to ${fmtDate(range.to)}`} · {t.baseCurrency} · Prepared under {framework}
          </div>
        </header>
        {warning && <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">{warning}</div>}
        {children}
        <footer className="mt-8 border-t border-slate-200 pt-3 text-xs text-slate-500">
          Generated from posted ledger entries on {new Date().toLocaleString("en-GB")} by {ctx.user.name}.{t.reportFooter ? ` ${t.reportFooter}` : ""}
        </footer>
      </div>
    </>
  );
}

export const M = ({ v, strong }: { v: Minor; strong?: boolean }) => (
  <td className={`num w-40 ${strong ? "font-semibold" : ""}`}>{formatMoney(v)}</td>
);

/** A statement section: one row per classification with account breakdown. */
export function Section({ lines, detail = true }: { lines: StatementLine[]; detail?: boolean }) {
  return (
    <>
      {lines.map((l) => (
        <FragmentRows key={l.label} line={l} detail={detail} />
      ))}
    </>
  );
}

function FragmentRows({ line, detail }: { line: StatementLine; detail: boolean }) {
  return (
    <>
      <tr><td className="pl-4">{line.label}</td><M v={line.amount} /></tr>
      {detail && line.accounts.length > 1 && line.accounts.map((a) => (
        <tr key={a.account.id} className="text-xs text-slate-500">
          <td className="pl-10">{a.account.code} {a.account.name}</td>
          <td className="num w-40">{formatMoney(a.amount)}</td>
        </tr>
      ))}
    </>
  );
}

export const Heading = ({ children }: { children: React.ReactNode }) => (
  <tr><td colSpan={2} className="pt-4 font-semibold uppercase tracking-wide text-slate-600 text-xs">{children}</td></tr>
);
export const Total = ({ label, v, grand }: { label: string; v: Minor; grand?: boolean }) => (
  <tr className={grand ? "grand" : "total"}><td>{label}</td><M v={v} strong /></tr>
);
