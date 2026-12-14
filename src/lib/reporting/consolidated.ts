/** Consolidated reports for a group, as ReportTables. */
import "server-only";
import { db } from "../db";
import type { Minor } from "../accounting/money";
import { financialPosition, incomeStatement, type StatementLine } from "../accounting/statements";
import { consolidate } from "../services/consolidation";
import type { Range } from "../reports";
import { evaluateWith, shiftYear } from "./run";
import type { StatementDefinition } from "./layout";
import type { ReportTable, Row } from "./table";

export const CONSOLIDATED_REPORTS = {
  tb: "Consolidation worksheet (trial balance by company)",
  is: "Consolidated statement of profit or loss",
  fp: "Consolidated statement of financial position",
  layout: "Consolidated report layout",
} as const;
export type ConsolidatedReport = keyof typeof CONSOLIDATED_REPORTS;

const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

const section = (title: string, lines: StatementLine[], rows: Row[]) => {
  if (!lines.length) return;
  rows.push({ cells: [title], style: "heading" });
  for (const l of lines) {
    rows.push({ cells: [l.label, l.amount], indent: 1 });
    if (l.accounts.length > 1) for (const a of l.accounts) rows.push({ cells: [`${a.account.code.startsWith("~") ? "" : a.account.code + " "}${a.account.name}`, a.amount], style: "detail", indent: 2 });
  }
};

export async function consolidatedTable(ownerId: string, groupId: string, key: ConsolidatedReport, range: Range, layoutId?: string): Promise<ReportTable> {
  const c = await consolidate(ownerId, groupId, range.from, range.to);
  const cur = c.group.currency;
  const membersLine = `Companies: ${c.members.map((m) => `${m.name}${m.ownershipBp < 10000 ? ` (${m.ownershipBp / 100}%)` : ""}`).join(", ")}`;
  const notes = [...c.warnings];
  const rows: Row[] = [];
  const total = (label: string, v: Minor, grand = false): Row => ({ cells: [label, v], style: grand ? "grand" : "total" });

  if (key === "tb") {
    const codes = c.accounts.filter((a) => (c.closing.get(a.code) ?? 0n) !== 0n || c.members.some((m) => (m.closing.get(a.code) ?? 0n) !== 0n));
    for (const a of codes) {
      const per = c.members.map((m) => m.closing.get(a.code) ?? 0n);
      const grp = c.closing.get(a.code) ?? 0n;
      rows.push({ cells: [a.code.startsWith("~") ? "" : a.code, a.name, ...per.map((v) => v || null), (grp - per.reduce((t, v) => t + v, 0n)) || null, grp] });
    }
    const sumCol = (f: (code: string) => Minor) => codes.reduce((t, a) => t + f(a.code), 0n);
    rows.push({ cells: ["", "Total (should be nil)", ...c.members.map((m) => sumCol((k) => m.closing.get(k) ?? 0n)), sumCol((k) => (c.closing.get(k) ?? 0n) - c.members.reduce((t, m) => t + (m.closing.get(k) ?? 0n), 0n)), sumCol((k) => c.closing.get(k) ?? 0n)], style: "grand" });
    return {
      title: CONSOLIDATED_REPORTS.tb, landscape: true,
      subtitle: [`${c.group.name} · as at ${fmt(range.to)} · ${cur} · balances Dr (Cr)`, membersLine],
      columns: [{ label: "Code", kind: "text" }, { label: "Account", kind: "text" }, ...c.members.map((m) => ({ label: m.name, kind: "money" as const })), { label: "Eliminations & adjustments", kind: "money" }, { label: "Group", kind: "money" }],
      rows, notes: [...notes, "Intercompany balances on the group's elimination codes are removed from each company's column; group adjustments and non-controlling interests appear in the eliminations column."],
    };
  }
  if (key === "is") {
    const s = incomeStatement(c.accounts, c.movement);
    section("Revenue", s.revenue, rows); rows.push(total("Total revenue", s.totalRevenue));
    section("Cost of sales", s.costOfSales, rows); rows.push(total("Gross profit", s.grossProfit));
    section("Other income", s.otherIncome, rows);
    section("Operating expenses", s.operatingExpenses, rows); rows.push(total("Operating profit", s.operatingProfit));
    section("Finance costs", s.financeCosts, rows); rows.push(total("Profit before tax", s.profitBeforeTax));
    section("Taxation", s.incomeTax, rows); rows.push(total("Profit / (loss) for the period", s.profitForPeriod, true));
    rows.push({ cells: [], style: "blank" }, { cells: ["Attributable to:"], style: "heading" },
      { cells: ["Owners of the parent", s.profitForPeriod - c.nciProfit], indent: 1 }, { cells: ["Non-controlling interests", c.nciProfit], indent: 1 });
    return { title: CONSOLIDATED_REPORTS.is, subtitle: [`${c.group.name} · for the period ${fmt(range.from)} to ${fmt(range.to)} · ${cur}`, membersLine], columns: [{ label: "", kind: "text" }, { label: "Amount", kind: "money" }], rows, notes };
  }
  if (key === "fp") {
    const f = financialPosition(c.accounts, c.closing);
    section("Non-current assets", f.nonCurrentAssets, rows); rows.push(total("Total non-current assets", f.totalNonCurrentAssets));
    section("Current assets", f.currentAssets, rows); rows.push(total("Total current assets", f.totalCurrentAssets)); rows.push(total("Total assets", f.totalAssets, true));
    section("Equity", f.equity, rows);
    if (f.unappropriatedProfit !== 0n) rows.push({ cells: ["Profit / (loss) not yet closed", f.unappropriatedProfit], indent: 1 });
    rows.push(total("Total equity", f.totalEquity));
    section("Non-current liabilities", f.nonCurrentLiabilities, rows);
    section("Current liabilities", f.currentLiabilities, rows); rows.push(total("Total liabilities", f.totalLiabilities));
    rows.push(total("Total equity and liabilities", f.totalEquityAndLiabilities, true));
    if (!f.balanced) notes.push("WARNING: assets do not equal equity and liabilities.");
    return { title: CONSOLIDATED_REPORTS.fp, subtitle: [`${c.group.name} · as at ${fmt(range.to)} · ${cur}`, membersLine], columns: [{ label: "", kind: "text" }, { label: "Amount", kind: "money" }], rows, notes };
  }
  // A designer statement layout run on consolidated figures
  const layout = await db.reportLayout.findFirst({ where: { id: layoutId ?? "", tenantId: ownerId, kind: "STATEMENT" } });
  if (!layout) throw new Error("Choose a statement layout.");
  const def = layout.definition as unknown as StatementDefinition;
  let prior: Awaited<ReturnType<typeof consolidate>> | null = null;
  const run = await evaluateWith(def, c.accounts, async (m, dept) => {
    if (dept || m === "BUDGET") return null; // departments and budgets are company-level
    if (m === "ACTUAL") return def.basis === "BALANCE" ? c.closing : c.movement;
    prior ??= await consolidate(ownerId, groupId, shiftYear(range.from, -1), shiftYear(range.to, -1));
    return def.basis === "BALANCE" ? prior.closing : prior.movement;
  }, `${layout.name} (consolidated)`, [`${c.group.name} · ${def.basis === "BALANCE" ? `as at ${fmt(range.to)}` : `for the period ${fmt(range.from)} to ${fmt(range.to)}`} · ${cur}`, membersLine]);
  return { ...run.table, notes: [...(run.table.notes ?? []), ...notes] };
}
