/**
 * Table layouts: the administrator picks a dataset, then which fields appear,
 * in what order and under what headings, the sort, an optional grouping
 * (with subtotals) and filters. Datasets read posted records only, so lists
 * agree with the ledger.
 */
import "server-only";
import { db } from "../db";
import { toMinor, type Minor } from "../accounting/money";
import type { Cell, CellKind, Column, ReportTable, Row } from "./table";
import { matches, parseSelection } from "./layout";

export type FieldKind = "text" | "money" | "date" | "number";
export interface FieldDef { key: string; label: string; kind: FieldKind }
export interface FilterDef { key: string; label: string; options?: [string, string][]; hint?: string }
export interface TableDefinition {
  columns: { field: string; label?: string }[];
  sortBy?: string;
  sortDir?: "asc" | "desc";
  groupBy?: string;
  totals?: boolean;
  filters: Record<string, string>;
}
type Rec = Record<string, string | Minor | Date | number | null>;
interface Dataset {
  label: string;
  description: string;
  /** Whether the report period applies */
  dated: boolean;
  fields: FieldDef[];
  filters: FilterDef[];
  load(tenantId: string, from: Date, to: Date, f: Record<string, string>): Promise<Rec[]>;
}

const m = (v: { toString(): string } | null | undefined) => (v == null ? 0n : toMinor(v));

export const DATASETS: Record<string, Dataset> = {
  gl_lines: {
    label: "General ledger lines",
    description: "Posted journal lines in the period.",
    dated: true,
    fields: [
      { key: "date", label: "Date", kind: "date" }, { key: "journal", label: "Journal", kind: "text" }, { key: "source", label: "Source", kind: "text" },
      { key: "reference", label: "Reference", kind: "text" }, { key: "description", label: "Description", kind: "text" },
      { key: "accountCode", label: "Account code", kind: "text" }, { key: "accountName", label: "Account name", kind: "text" }, { key: "account", label: "Account", kind: "text" },
      { key: "department", label: "Department", kind: "text" }, { key: "branch", label: "Branch", kind: "text" }, { key: "costCentre", label: "Cost centre", kind: "text" },
      { key: "debit", label: "Debit", kind: "money" }, { key: "credit", label: "Credit", kind: "money" }, { key: "net", label: "Net (Dr − Cr)", kind: "money" },
    ],
    filters: [{ key: "accounts", label: "Accounts", hint: "Selection, e.g. 6000-6999 or subtype:REVENUE" }, { key: "department", label: "Department code" }],
    async load(tenantId, from, to, f) {
      const accounts = await db.account.findMany({ where: { tenantId } });
      let ids: string[] | undefined;
      if (f.accounts?.trim()) { const sel = parseSelection(f.accounts); ids = accounts.filter((a) => matches(sel, a)).map((a) => a.id); }
      const lines = await db.journalLine.findMany({
        where: { tenantId, ...(ids ? { accountId: { in: ids } } : {}), ...(f.department ? { department: { code: f.department.toUpperCase() } } : {}), journalEntry: { tenantId, status: "POSTED", date: { gte: from, lte: to } } },
        include: { journalEntry: true, account: true, department: true, branch: true, costCentre: true },
        orderBy: [{ journalEntry: { date: "asc" } }, { lineNo: "asc" }], take: 20000,
      });
      return lines.map((l) => ({
        date: l.journalEntry.date, journal: l.journalEntry.number, source: l.journalEntry.source, reference: l.journalEntry.reference, description: l.description ?? l.journalEntry.description,
        accountCode: l.account.code, accountName: l.account.name, account: `${l.account.code} ${l.account.name}`,
        department: l.department ? `${l.department.code} ${l.department.name}` : null, branch: l.branch?.name ?? null, costCentre: l.costCentre?.name ?? null,
        debit: m(l.debit), credit: m(l.credit), net: m(l.debit) - m(l.credit),
      }));
    },
  },
  documents: {
    label: "Invoices and bills",
    description: "Customer invoices and supplier bills dated in the period (drafts excluded).",
    dated: true,
    fields: [
      { key: "number", label: "Number", kind: "text" }, { key: "kind", label: "Type", kind: "text" }, { key: "date", label: "Date", kind: "date" }, { key: "dueDate", label: "Due", kind: "date" },
      { key: "partyCode", label: "Party code", kind: "text" }, { key: "party", label: "Party", kind: "text" }, { key: "tin", label: "TIN", kind: "text" },
      { key: "description", label: "Description", kind: "text" }, { key: "reference", label: "Reference", kind: "text" }, { key: "status", label: "Status", kind: "text" },
      { key: "subtotal", label: "Net", kind: "money" }, { key: "vat", label: "VAT", kind: "money" }, { key: "total", label: "Total", kind: "money" },
      { key: "paid", label: "Paid", kind: "money" }, { key: "outstanding", label: "Outstanding", kind: "money" }, { key: "daysOverdue", label: "Days overdue", kind: "number" },
    ],
    filters: [
      { key: "kind", label: "Type", options: [["", "Invoices and bills"], ["INVOICE", "Invoices"], ["BILL", "Bills"]] },
      { key: "openOnly", label: "Only open items", options: [["", "No"], ["yes", "Yes"]] },
    ],
    async load(tenantId, from, to, f) {
      const docs = await db.partyDocument.findMany({
        where: { tenantId, status: { in: ["POSTED", "PAID"] }, date: { gte: from, lte: to }, ...(f.kind === "INVOICE" || f.kind === "BILL" ? { kind: f.kind } : {}) },
        include: { party: true }, orderBy: { date: "asc" },
      });
      const today = Date.now();
      return docs.map((d) => {
        const out = m(d.total) - m(d.amountPaid);
        return {
          number: d.number, kind: d.kind === "INVOICE" ? "Invoice" : "Bill", date: d.date, dueDate: d.dueDate, partyCode: d.party.code, party: d.party.name, tin: d.party.tin,
          description: d.description, reference: d.reference, status: d.status, subtotal: m(d.subtotal), vat: m(d.taxAmount), total: m(d.total), paid: m(d.amountPaid), outstanding: out,
          daysOverdue: out > 0n ? Math.max(0, Math.floor((today - d.dueDate.getTime()) / 86_400_000)) : 0,
        };
      }).filter((r) => f.openOnly !== "yes" || (r.outstanding as Minor) > 0n);
    },
  },
  settlements: {
    label: "Receipts and payments",
    description: "Posted customer receipts and supplier payments in the period.",
    dated: true,
    fields: [
      { key: "number", label: "Number", kind: "text" }, { key: "kind", label: "Type", kind: "text" }, { key: "date", label: "Date", kind: "date" },
      { key: "party", label: "Party", kind: "text" }, { key: "tin", label: "TIN", kind: "text" }, { key: "bank", label: "Bank account", kind: "text" }, { key: "reference", label: "Reference", kind: "text" },
      { key: "amount", label: "Amount settled", kind: "money" }, { key: "wht", label: "WHT", kind: "money" }, { key: "cash", label: "Cash", kind: "money" }, { key: "status", label: "Status", kind: "text" },
    ],
    filters: [{ key: "kind", label: "Type", options: [["", "Receipts and payments"], ["RECEIPT", "Receipts"], ["PAYMENT", "Payments"]] }],
    async load(tenantId, from, to, f) {
      const rows = await db.settlement.findMany({
        where: { tenantId, status: "POSTED", date: { gte: from, lte: to }, ...(f.kind === "RECEIPT" || f.kind === "PAYMENT" ? { kind: f.kind } : {}) },
        include: { party: true, bankAccount: true }, orderBy: { date: "asc" },
      });
      return rows.map((s) => ({ number: s.number, kind: s.kind === "RECEIPT" ? "Receipt" : "Payment", date: s.date, party: s.party.name, tin: s.party.tin, bank: s.bankAccount.name, reference: s.reference, amount: m(s.amount), wht: m(s.whtAmount), cash: m(s.amount) - m(s.whtAmount), status: s.status }));
    },
  },
  payslips: {
    label: "Payslips",
    description: "Payslips of posted pay runs whose pay date falls in the period.",
    dated: true,
    fields: [
      { key: "period", label: "Period", kind: "text" }, { key: "payGroup", label: "Pay group", kind: "text" }, { key: "staffNo", label: "Staff no", kind: "text" }, { key: "name", label: "Name", kind: "text" },
      { key: "department", label: "Department", kind: "text" }, { key: "taxId", label: "Tax ID", kind: "text" }, { key: "pensionPin", label: "Pension PIN", kind: "text" }, { key: "pfa", label: "PFA", kind: "text" },
      { key: "gross", label: "Gross", kind: "money" }, { key: "pensionEmployee", label: "Pension (employee)", kind: "money" }, { key: "pensionEmployer", label: "Pension (employer)", kind: "money" },
      { key: "nhf", label: "NHF", kind: "money" }, { key: "paye", label: "PAYE", kind: "money" }, { key: "otherDeductions", label: "Loans and deductions", kind: "money" }, { key: "net", label: "Net pay", kind: "money" },
    ],
    filters: [{ key: "payGroup", label: "Pay group code" }],
    async load(tenantId, from, to, f) {
      const slips = await db.payslip.findMany({
        where: { tenantId, payRun: { tenantId, status: "POSTED", payDate: { gte: from, lte: to }, ...(f.payGroup ? { payGroup: { code: f.payGroup.toUpperCase() } } : {}) } },
        include: { payRun: { include: { payGroup: true } }, employee: { include: { department: true } } },
      });
      return slips.map((s) => ({
        period: s.payRun.period, payGroup: s.payRun.payGroup?.name ?? "General", staffNo: s.employee.staffNo, name: s.employee.name,
        department: s.employee.department ? `${s.employee.department.code} ${s.employee.department.name}` : null, taxId: s.employee.taxId, pensionPin: s.employee.pensionPin, pfa: s.employee.pfaName,
        gross: m(s.gross), pensionEmployee: m(s.pensionEmployee), pensionEmployer: m(s.pensionEmployer), nhf: m(s.nhf), paye: m(s.paye), otherDeductions: m(s.otherDeductions), net: m(s.net),
      }));
    },
  },
  accounts: {
    label: "Account balances",
    description: "Opening balance, movement and closing balance per account for the period.",
    dated: true,
    fields: [
      { key: "code", label: "Code", kind: "text" }, { key: "name", label: "Account", kind: "text" }, { key: "type", label: "Type", kind: "text" }, { key: "subtype", label: "Classification", kind: "text" },
      { key: "opening", label: "Opening (Dr − Cr)", kind: "money" }, { key: "debits", label: "Debits", kind: "money" }, { key: "credits", label: "Credits", kind: "money" }, { key: "closing", label: "Closing (Dr − Cr)", kind: "money" },
    ],
    filters: [{ key: "accounts", label: "Accounts", hint: "Selection, e.g. type:EXPENSE" }, { key: "nonZero", label: "Hide accounts with no activity", options: [["yes", "Yes"], ["", "No"]] }],
    async load(tenantId, from, to, f) {
      const accounts = await db.account.findMany({ where: { tenantId }, orderBy: { code: "asc" } });
      const sel = f.accounts?.trim() ? parseSelection(f.accounts) : null;
      const [before, during] = await Promise.all([
        db.journalLine.groupBy({ by: ["accountId"], where: { tenantId, journalEntry: { tenantId, status: "POSTED", date: { lt: from } } }, _sum: { debit: true, credit: true } }),
        db.journalLine.groupBy({ by: ["accountId"], where: { tenantId, journalEntry: { tenantId, status: "POSTED", date: { gte: from, lte: to } } }, _sum: { debit: true, credit: true } }),
      ]);
      const ob = new Map(before.map((r) => [r.accountId, m(r._sum.debit) - m(r._sum.credit)]));
      const mv = new Map(during.map((r) => [r.accountId, [m(r._sum.debit), m(r._sum.credit)] as const]));
      return accounts.filter((a) => !sel || matches(sel, a)).map((a) => {
        const o = ob.get(a.id) ?? 0n, [d, c] = mv.get(a.id) ?? [0n, 0n];
        return { code: a.code, name: a.name, type: a.type, subtype: a.subtype, opening: o, debits: d, credits: c, closing: o + d - c };
      }).filter((r) => f.nonZero === "" || r.opening !== 0n || r.debits !== 0n || r.credits !== 0n);
    },
  },
  parties: {
    label: "Customers and suppliers",
    description: "Master data with the outstanding balance at the end date.",
    dated: true,
    fields: [
      { key: "code", label: "Code", kind: "text" }, { key: "name", label: "Name", kind: "text" }, { key: "kind", label: "Type", kind: "text" }, { key: "email", label: "Email", kind: "text" },
      { key: "phone", label: "Phone", kind: "text" }, { key: "tin", label: "TIN", kind: "text" }, { key: "terms", label: "Terms (days)", kind: "number" }, { key: "balance", label: "Balance", kind: "money" },
    ],
    filters: [{ key: "kind", label: "Type", options: [["", "All"], ["CUSTOMER", "Customers"], ["SUPPLIER", "Suppliers"]] }],
    async load(tenantId, _from, to, f) {
      const parties = await db.party.findMany({ where: { tenantId, ...(f.kind === "CUSTOMER" || f.kind === "SUPPLIER" ? { kind: f.kind } : {}) }, orderBy: { code: "asc" } });
      const { partyBalances } = await import("../services/statements");
      const bal = await partyBalances(tenantId, to);
      return parties.map((p) => ({ code: p.code, name: p.name, kind: p.kind === "CUSTOMER" ? "Customer" : "Supplier", email: p.email, phone: p.phone, tin: p.tin, terms: p.paymentTermsDays, balance: bal.get(p.id) ?? 0n }));
    },
  },
};

const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
const kindOf = (k: FieldKind): CellKind => (k === "money" ? "money" : k === "number" ? "number" : "text");

function compare(a: Rec[string], b: Rec[string]): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  if (typeof a === "bigint" && typeof b === "bigint") return a < b ? -1 : 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

export function validateTable(dataset: string, def: TableDefinition): string[] {
  const ds = DATASETS[dataset];
  if (!ds) return ["Unknown dataset."];
  const keys = new Set(ds.fields.map((f) => f.key));
  const errors: string[] = [];
  if (!def.columns.length) errors.push("Choose at least one column.");
  for (const c of def.columns) if (!keys.has(c.field)) errors.push(`Unknown field ${c.field}.`);
  if (def.sortBy && !keys.has(def.sortBy)) errors.push("Unknown sort field.");
  if (def.groupBy && !keys.has(def.groupBy)) errors.push("Unknown grouping field.");
  if (def.filters.accounts) try { parseSelection(def.filters.accounts); } catch (e) { errors.push((e as Error).message); }
  return errors;
}

export async function runTable(tenantId: string, dataset: string, def: TableDefinition, from: Date, to: Date, title: string, subtitle: string[]): Promise<ReportTable> {
  const ds = DATASETS[dataset];
  const errors = validateTable(dataset, def);
  if (errors.length) throw new Error(errors.join(" "));
  const recs = await ds.load(tenantId, from, to, def.filters ?? {});
  const fields = new Map(ds.fields.map((f) => [f.key, f]));
  const cols = def.columns.map((c) => ({ ...fields.get(c.field)!, label: c.label?.trim() || fields.get(c.field)!.label }));
  const dir = def.sortDir === "desc" ? -1 : 1;
  const sorted = [...recs].sort((a, b) => {
    if (def.groupBy) { const g = compare(a[def.groupBy], b[def.groupBy]); if (g) return g; }
    return def.sortBy ? compare(a[def.sortBy], b[def.sortBy]) * dir : 0;
  });
  const cell = (r: Rec, f: FieldDef): Cell => { const v = r[f.key]; return v instanceof Date ? fmt(v) : (v as Cell) ?? null; };
  const sumRow = (rs: Rec[], label: string, style: Row["style"]): Row => ({
    style,
    cells: cols.map((f, i) => (f.kind === "money" ? rs.reduce((t, r) => t + ((r[f.key] as Minor | null) ?? 0n), 0n) : i === 0 ? label : null)),
  });
  const rows: Row[] = [];
  if (def.groupBy) {
    const gf = fields.get(def.groupBy)!;
    let i = 0;
    while (i < sorted.length) {
      const key = sorted[i][def.groupBy];
      const group: Rec[] = [];
      while (i < sorted.length && compare(sorted[i][def.groupBy], key) === 0) group.push(sorted[i++]);
      const label = key instanceof Date ? fmt(key) : key === null || key === undefined || key === "" ? `(no ${gf.label.toLowerCase()})` : String(key);
      rows.push({ cells: [label], style: "heading" });
      for (const r of group) rows.push({ cells: cols.map((f) => cell(r, f)), indent: 1 });
      if (def.totals && cols.some((c) => c.kind === "money")) rows.push(sumRow(group, `Total ${label}`, "subtotal"));
    }
  } else for (const r of sorted) rows.push({ cells: cols.map((f) => cell(r, f)) });
  if (def.totals && cols.some((c) => c.kind === "money")) rows.push(sumRow(sorted, `Total (${sorted.length} ${sorted.length === 1 ? "row" : "rows"})`, "grand"));
  const columns: Column[] = cols.map((f) => ({ label: f.label, kind: kindOf(f.kind) }));
  return { title, subtitle, columns, rows, landscape: columns.length > 6 };
}
