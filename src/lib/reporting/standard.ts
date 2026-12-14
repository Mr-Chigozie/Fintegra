/** The built-in statements as ReportTables, for Excel and PDF export. */
import type { Minor } from "../accounting/money";
import type { StatementLine } from "../accounting/statements";
import type { buildReports, departmentalReport } from "../reports";
import type { ReportTable, Row } from "./table";

type Reports = Awaited<ReturnType<typeof buildReports>>;
type Dept = Awaited<ReturnType<typeof departmentalReport>>;
const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

const section = (title: string, lines: StatementLine[], rows: Row[]) => {
  if (!lines.length) return;
  rows.push({ cells: [title], style: "heading" });
  for (const l of lines) {
    rows.push({ cells: [l.label, l.amount], indent: 1 });
    if (l.accounts.length > 1) for (const a of l.accounts) rows.push({ cells: [`${a.account.code} ${a.account.name}`, a.amount], style: "detail", indent: 2 });
  }
};
const total = (label: string, v: Minor, grand = false): Row => ({ cells: [label, v], style: grand ? "grand" : "total" });

export const STANDARD_REPORTS = {
  tb: "Trial balance",
  is: "Statement of profit or loss",
  fp: "Statement of financial position",
  cf: "Statement of cash flows",
  ce: "Statement of changes in equity",
  dept: "Income and expenditure by department",
} as const;
export type StandardReport = keyof typeof STANDARD_REPORTS;

export function standardTable(report: StandardReport, r: Reports, range: { from: Date; to: Date }, currency: string, dept?: Dept): ReportTable {
  const period = `For the period ${fmt(range.from)} to ${fmt(range.to)} · ${currency}`;
  const asAt = `As at ${fmt(range.to)} · ${currency}`;
  const title = STANDARD_REPORTS[report];
  const rows: Row[] = [];
  switch (report) {
    case "tb":
      for (const x of r.trialBalance.rows) rows.push({ cells: [x.account.code, x.account.name, x.debit || null, x.credit || null] });
      rows.push({ cells: ["", r.trialBalance.balanced ? "Totals (balanced)" : "Totals (NOT BALANCED)", r.trialBalance.totalDebit, r.trialBalance.totalCredit], style: "grand" });
      return { title, subtitle: [asAt], columns: [{ label: "Code", kind: "text" }, { label: "Account", kind: "text" }, { label: "Debit", kind: "money" }, { label: "Credit", kind: "money" }], rows };
    case "is": {
      const s = r.incomeStatement;
      section("Revenue", s.revenue, rows); rows.push(total("Total revenue", s.totalRevenue));
      section("Cost of sales", s.costOfSales, rows); rows.push(total("Gross profit", s.grossProfit));
      section("Other income", s.otherIncome, rows);
      section("Operating expenses", s.operatingExpenses, rows); rows.push(total("Total operating expenses", s.totalOperatingExpenses)); rows.push(total("Operating profit", s.operatingProfit));
      section("Finance costs", s.financeCosts, rows); rows.push(total("Profit before tax", s.profitBeforeTax));
      section("Taxation", s.incomeTax, rows); rows.push(total("Profit / (loss) for the period", s.profitForPeriod, true));
      return { title, subtitle: [period], columns: [{ label: "", kind: "text" }, { label: "Amount", kind: "money" }], rows };
    }
    case "fp": {
      const f = r.financialPosition;
      section("Non-current assets", f.nonCurrentAssets, rows); rows.push(total("Total non-current assets", f.totalNonCurrentAssets));
      section("Current assets", f.currentAssets, rows); rows.push(total("Total current assets", f.totalCurrentAssets)); rows.push(total("Total assets", f.totalAssets, true));
      section("Equity", f.equity, rows);
      if (f.unappropriatedProfit !== 0n) rows.push({ cells: ["Profit / (loss) not yet closed", f.unappropriatedProfit], indent: 1 });
      rows.push(total("Total equity", f.totalEquity));
      section("Non-current liabilities", f.nonCurrentLiabilities, rows);
      section("Current liabilities", f.currentLiabilities, rows); rows.push(total("Total liabilities", f.totalLiabilities));
      rows.push(total("Total equity and liabilities", f.totalEquityAndLiabilities, true));
      return { title, subtitle: [asAt], columns: [{ label: "", kind: "text" }, { label: "Amount", kind: "money" }], rows, notes: f.balanced ? undefined : ["WARNING: assets do not equal equity and liabilities."] };
    }
    case "cf": {
      const c = r.cashFlow;
      rows.push({ cells: ["Operating activities"], style: "heading" }, { cells: ["Profit for the period", c.profitForPeriod], indent: 1 });
      for (const i of [...c.adjustments, ...c.workingCapital]) rows.push({ cells: [i.label, i.amount], indent: 1 });
      rows.push(total("Net cash from operating activities", c.netOperating));
      rows.push({ cells: ["Investing activities"], style: "heading" });
      for (const i of c.investing) rows.push({ cells: [i.label, i.amount], indent: 1 });
      rows.push(total("Net cash from investing activities", c.netInvesting));
      rows.push({ cells: ["Financing activities"], style: "heading" });
      for (const i of c.financing) rows.push({ cells: [i.label, i.amount], indent: 1 });
      rows.push(total("Net cash from financing activities", c.netFinancing));
      rows.push(total("Net change in cash", c.netChangeInCash), { cells: ["Cash at the beginning of the period", c.openingCash] }, total("Cash at the end of the period", c.closingCash, true));
      return { title, subtitle: [period], columns: [{ label: "", kind: "text" }, { label: "Amount", kind: "money" }], rows, notes: c.reconciles ? undefined : ["WARNING: the activities do not reconcile to the movement in cash."] };
    }
    case "ce": {
      const cols = [...r.changesInEquity.columns, r.changesInEquity.total];
      const line = (label: string, k: "opening" | "profit" | "otherMovements" | "closing", style?: Row["style"]) => rows.push({ cells: [label, ...cols.map((c) => c[k])], style });
      line(`Balance at ${fmt(range.from)}`, "opening", "subtotal"); line("Profit / (loss) for the period", "profit"); line("Other movements", "otherMovements"); line(`Balance at ${fmt(range.to)}`, "closing", "grand");
      return { title, subtitle: [period], columns: [{ label: "", kind: "text" }, ...cols.map((c) => ({ label: c.label, kind: "money" as const }))], rows };
    }
    case "dept": {
      for (const x of dept?.rows ?? []) rows.push({ cells: [x.code, x.name, x.income, x.expense, x.income - x.expense] });
      if (dept) rows.push({ cells: ["", "Total", dept.totalIncome, dept.totalExpense, dept.totalIncome - dept.totalExpense], style: "grand" });
      return { title, subtitle: [period], columns: [{ label: "Code", kind: "text" }, { label: "Department", kind: "text" }, { label: "Income", kind: "money" }, { label: "Expenditure", kind: "money" }, { label: "Surplus / (deficit)", kind: "money" }], rows };
    }
  }
}
