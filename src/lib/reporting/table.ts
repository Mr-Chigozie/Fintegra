/**
 * Neutral report model. Every report (standard statements, designer layouts,
 * tax schedules, statements of account, payslips) is built as a ReportTable
 * and rendered from it to screen, CSV, Excel and PDF, so all formats show the
 * same figures.
 */
import { formatMoney, toDecimalString, type Minor } from "../accounting/money";

export type CellKind = "text" | "money" | "pct" | "number";
export type Cell = string | Minor | number | null;
export type RowStyle = "heading" | "normal" | "detail" | "subtotal" | "total" | "grand" | "blank";

export interface Column { label: string; kind: CellKind; /** relative width hint */ width?: number }
export interface Row { cells: Cell[]; style?: RowStyle; indent?: number }

export interface ReportTable {
  title: string;
  /** Lines under the title: period, currency, filters */
  subtitle?: string[];
  /** Key/value block above the table (statements of account, payslips) */
  info?: [string, string][];
  columns: Column[];
  rows: Row[];
  /** Notes after the table */
  notes?: string[];
  landscape?: boolean;
}

export interface ReportMeta {
  company: string;
  header?: string | null;
  footer?: string | null;
  registration?: string | null;
  generatedBy?: string;
}

/** Text shown for a cell in HTML/PDF (Excel writes numbers natively). */
export function cellText(c: Cell, kind: CellKind): string {
  if (c === null || c === undefined) return "";
  if (kind === "money" && typeof c === "bigint") return formatMoney(c);
  if (kind === "pct" && typeof c === "number") return Number.isFinite(c) ? `${(c * 100).toFixed(1)}%` : "";
  if (kind === "number" && typeof c === "number") return c.toLocaleString("en-GB");
  return String(c);
}

/** Plain value for CSV: money as an unformatted decimal. */
export function cellPlain(c: Cell, kind: CellKind): string {
  if (c === null || c === undefined) return "";
  if (typeof c === "bigint") return toDecimalString(c);
  if (kind === "pct" && typeof c === "number") return Number.isFinite(c) ? (c * 100).toFixed(2) : "";
  return String(c);
}

const csvCell = (v: string) => {
  // Neutralise spreadsheet formula injection, then quote
  const safe = /^[=+\-@\t\r]/.test(v) && !/^-?\d/.test(v) ? `'${v}` : v;
  return `"${safe.replace(/"/g, '""')}"`;
};

export function toCsv(t: ReportTable, meta: ReportMeta): string {
  const lines: string[] = [];
  const row = (cells: string[]) => lines.push(cells.map(csvCell).join(","));
  row([meta.company]);
  row([t.title]);
  for (const s of t.subtitle ?? []) row([s]);
  for (const [k, v] of t.info ?? []) row([k, v]);
  lines.push("");
  row(t.columns.map((c) => c.label));
  for (const r of t.rows) row(r.cells.map((c, i) => (i === 0 && r.indent ? "  ".repeat(r.indent) : "") + cellPlain(c, t.columns[i]?.kind ?? "text")));
  for (const n of t.notes ?? []) row([n]);
  return "﻿" + lines.join("\r\n");
}

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "report";
