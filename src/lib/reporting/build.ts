/**
 * Builds any exportable report as a ReportTable from request parameters, so
 * the screen, CSV, Excel and PDF outputs all come from one place.
 */
import "server-only";
import { db } from "../db";
import type { TenantContext } from "../context";
import { buildReports, departmentalReport, reportRange, type Range } from "../reports";
import { parseDate } from "../services/ledger";
import { STANDARD_REPORTS, standardTable, type StandardReport } from "./standard";
import { runStatementLayout } from "./run";
import { runTable, type TableDefinition } from "./datasets";
import type { StatementDefinition } from "./layout";
import type { ReportMeta, ReportTable } from "./table";
import { statementOfAccount, statementOfAccountTable } from "../services/statements";
import { SCHEDULES, scheduleTable, type ScheduleKey } from "../services/tax";
import { consolidatedTable, CONSOLIDATED_REPORTS, type ConsolidatedReport } from "./consolidated";

export function reportMeta(ctx: TenantContext): ReportMeta {
  const t = ctx.tenant;
  return {
    company: t.legalName || t.name,
    header: t.reportHeader,
    footer: t.reportFooter,
    registration: [t.rcNumber, t.tin ? `TIN ${t.tin}` : null].filter(Boolean).join(" · ") || null,
    generatedBy: ctx.user.name,
  };
}

export class ReportError extends Error {}

/** Which permission/module a report needs. Returns an error message or null. */
function guard(ctx: TenantContext, report: string): string | null {
  const need = (perm: Parameters<TenantContext["permissions"]["has"]>[0], mod?: Parameters<TenantContext["modules"]["has"]>[0]) =>
    !ctx.permissions.has(perm) ? "You do not have permission to view that report." : mod && !ctx.modules.has(mod) ? "That module is not included in your plan." : null;
  if (report in STANDARD_REPORTS || report === "gl") return need("reports.view");
  if (report.startsWith("layout:")) return need("reports.view", "report_designer");
  if (report === "soa") return ctx.permissions.has("revenue.manage") || ctx.permissions.has("expenditure.manage") || ctx.permissions.has("reports.view") ? null : "You do not have permission to view statements of account.";
  if (report.startsWith("tax-")) return need("tax.manage", "tax");
  if (report.startsWith("group-")) return need("reports.view", "consolidation");
  return "Unknown report.";
}

export async function buildReportTable(ctx: TenantContext, params: Record<string, string>): Promise<{ table: ReportTable; name: string; range: Range }> {
  const report = params.report ?? "";
  const denied = guard(ctx, report);
  if (denied) throw new ReportError(denied);
  const range = reportRange(params, ctx.tenant.fyStartMonth);
  const cur = ctx.tenant.baseCurrency;

  if (report in STANDARD_REPORTS) {
    const r = await buildReports(ctx.tenant.id, range);
    const dept = report === "dept" ? await departmentalReport(ctx.tenant.id, range) : undefined;
    return { table: standardTable(report as StandardReport, r, range, cur, dept), name: report, range };
  }
  if (report.startsWith("layout:")) {
    const layout = await db.reportLayout.findFirst({ where: { id: report.slice(7), tenantId: ctx.tenant.id } });
    if (!layout) throw new ReportError("Layout not found.");
    if (layout.kind === "STATEMENT") {
      const run = await runStatementLayout(ctx.tenant, layout.definition as unknown as StatementDefinition, range, layout.name, params.dept || undefined);
      return { table: run.table, name: layout.code, range };
    }
    const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
    const table = await runTable(ctx.tenant.id, layout.dataset!, layout.definition as unknown as TableDefinition, range.from, range.to, layout.name, [`For the period ${fmt(range.from)} to ${fmt(range.to)} · amounts in ${cur}`]);
    return { table, name: layout.code, range };
  }
  if (report === "gl") return { table: await generalLedgerTable(ctx.tenant, params.account ?? "", range), name: "general-ledger", range };
  if (report === "soa") {
    const soa = await statementOfAccount(ctx.tenant.id, params.party ?? "", range.from, range.to);
    if (!soa) throw new ReportError("Customer or supplier not found.");
    const perm = soa.party.kind === "CUSTOMER" ? "revenue.manage" : "expenditure.manage";
    if (!ctx.permissions.has(perm) && !ctx.permissions.has("reports.view")) throw new ReportError("You do not have permission to view that statement.");
    return { table: statementOfAccountTable(soa, range.from, range.to, cur), name: `statement-${soa.party.code}`, range };
  }
  if (report.startsWith("tax-")) {
    const key = report.slice(4) as ScheduleKey;
    if (!(key in SCHEDULES)) throw new ReportError("Unknown schedule.");
    return { table: await scheduleTable(ctx.tenant, key, range.from, range.to), name: `${key}-schedule`, range };
  }
  const key = report.slice(6) as ConsolidatedReport;
  if (!(key in CONSOLIDATED_REPORTS)) throw new ReportError("Unknown group report.");
  return { table: await consolidatedTable(ctx.tenant.id, params.group ?? "", key, range, params.layout), name: `group-${key}`, range };
}

/**
 * The general ledger as a report: one account (by id) or all accounts, each
 * with balance brought forward, running balance and balance carried forward.
 */
export async function generalLedgerTable(tenant: { id: string; baseCurrency: string }, accountId: string, range: Range): Promise<ReportTable> {
  const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
  let filter = "", label = "All accounts";
  if (accountId && accountId !== "all") {
    const a = await db.account.findFirst({ where: { id: accountId, tenantId: tenant.id } });
    if (!a) throw new ReportError("Account not found.");
    filter = a.code; label = `${a.code} ${a.name}`;
  }
  const def: TableDefinition = {
    columns: [{ field: "date" }, { field: "journal" }, { field: "reference" }, { field: "description" }, { field: "debit" }, { field: "credit" }],
    sortBy: "date", sortDir: "asc", groupBy: "account", balances: true, totals: true, filters: filter ? { accounts: filter } : {},
  };
  return runTable(tenant.id, "gl_lines", def, range.from, range.to, "General ledger", [`${label} · ${fmt(range.from)} to ${fmt(range.to)} · amounts in ${tenant.baseCurrency}`]);
}

export { parseDate };
