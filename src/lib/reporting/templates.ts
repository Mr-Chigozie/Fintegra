/**
 * Starting layouts an administrator can copy and then edit in the report
 * designer. They use IFRS classifications (subtypes), so they work with any
 * chart of accounts that classifies its accounts.
 */
import type { StatementDefinition } from "./layout";
import type { TableDefinition } from "./datasets";

export const STATEMENT_TEMPLATES: { code: string; name: string; description: string; definition: StatementDefinition }[] = [
  {
    code: "PL-IFRS",
    name: "Statement of profit or loss (by function)",
    description: "Revenue to profit for the period, with prior-year comparative.",
    definition: {
      basis: "PERIOD",
      columns: [{ label: "Current period", measure: "ACTUAL" }, { label: "Prior year", measure: "PRIOR" }],
      rows: [
        { id: "revenue", type: "accounts", label: "Revenue", select: "subtype:REVENUE", sign: -1, detail: true },
        { id: "cos", type: "accounts", label: "Cost of sales", select: "subtype:COST_OF_SALES", sign: -1, detail: true },
        { id: "gross", type: "formula", label: "Gross profit", formula: "revenue + cos", style: "total" },
        { type: "blank", label: "" },
        { id: "other", type: "accounts", label: "Other income", select: "subtype:OTHER_INCOME", sign: -1, hideIfZero: true },
        { id: "opex", type: "accounts", label: "Operating expenses", select: "subtype:OPERATING_EXPENSE subtype:DEPRECIATION_EXPENSE", sign: -1, detail: true },
        { id: "operating", type: "formula", label: "Operating profit", formula: "gross + other + opex", style: "total" },
        { id: "finance", type: "accounts", label: "Finance costs", select: "subtype:FINANCE_COST", sign: -1, hideIfZero: true },
        { id: "pbt", type: "formula", label: "Profit before tax", formula: "operating + finance", style: "total" },
        { id: "tax", type: "accounts", label: "Income tax expense", select: "subtype:INCOME_TAX_EXPENSE", sign: -1, hideIfZero: true },
        { id: "profit", type: "formula", label: "Profit / (loss) for the period", formula: "pbt + tax", style: "grand" },
      ],
      notes: "Expenses are shown in brackets.",
    },
  },
  {
    code: "SOFP",
    name: "Statement of financial position",
    description: "Assets, equity and liabilities at the end date, with prior-year comparative.",
    definition: {
      basis: "BALANCE",
      columns: [{ label: "This year", measure: "ACTUAL" }, { label: "Prior year", measure: "PRIOR" }],
      rows: [
        { type: "heading", label: "Assets" },
        { id: "ppe", type: "accounts", label: "Property, plant and equipment", select: "subtype:PROPERTY_PLANT_EQUIPMENT subtype:ACCUMULATED_DEPRECIATION", indent: 1 },
        { id: "intang", type: "accounts", label: "Intangible assets", select: "subtype:INTANGIBLE_ASSET", indent: 1, hideIfZero: true },
        { id: "onca", type: "accounts", label: "Other non-current assets", select: "subtype:OTHER_NON_CURRENT_ASSET", indent: 1, hideIfZero: true },
        { id: "nca", type: "formula", label: "Total non-current assets", formula: "ppe + intang + onca", style: "bold" },
        { id: "inv", type: "accounts", label: "Inventories", select: "subtype:INVENTORY", indent: 1, hideIfZero: true },
        { id: "rec", type: "accounts", label: "Trade and other receivables", select: "subtype:RECEIVABLE subtype:PREPAYMENT subtype:OTHER_CURRENT_ASSET", indent: 1 },
        { id: "cash", type: "accounts", label: "Cash and cash equivalents", select: "subtype:CASH_AND_BANK", indent: 1 },
        { id: "ca", type: "formula", label: "Total current assets", formula: "inv + rec + cash", style: "bold" },
        { id: "assets", type: "formula", label: "Total assets", formula: "nca + ca", style: "total" },
        { type: "blank", label: "" },
        { type: "heading", label: "Equity and liabilities" },
        { id: "capital", type: "accounts", label: "Share capital", select: "subtype:SHARE_CAPITAL", sign: -1, indent: 1 },
        { id: "reserves", type: "accounts", label: "Retained earnings and reserves", select: "subtype:RETAINED_EARNINGS subtype:OTHER_EQUITY type:INCOME type:EXPENSE", sign: -1, indent: 1 },
        { id: "equity", type: "formula", label: "Total equity", formula: "capital + reserves", style: "bold" },
        { id: "ncl", type: "accounts", label: "Non-current liabilities", select: "subtype:NON_CURRENT_LIABILITY", sign: -1, indent: 1, hideIfZero: true },
        { id: "cl", type: "accounts", label: "Current liabilities", select: "subtype:PAYABLE subtype:ACCRUAL subtype:TAX_PAYABLE subtype:OTHER_CURRENT_LIABILITY", sign: -1, indent: 1, detail: true },
        { id: "liabilities", type: "formula", label: "Total liabilities", formula: "ncl + cl", style: "bold" },
        { id: "eqliab", type: "formula", label: "Total equity and liabilities", formula: "equity + liabilities", style: "grand" },
        { id: "check", type: "formula", label: "Difference (should be nil)", formula: "assets - eqliab", hideIfZero: true },
      ],
      notes: "Retained earnings include the result of the current year until it is closed.",
    },
  },
  {
    code: "IE-BUDGET",
    name: "Income and expenditure against budget",
    description: "Public-sector style performance statement: actual, budget, variance and utilisation.",
    definition: {
      basis: "PERIOD",
      columns: [
        { label: "Actual", measure: "ACTUAL" }, { label: "Budget", measure: "BUDGET" },
        { label: "Variance", measure: "VAR_BUDGET" }, { label: "Utilised", measure: "PCT_BUDGET" },
      ],
      rows: [
        { type: "heading", label: "Income" },
        { id: "income", type: "accounts", label: "Total income", select: "type:INCOME", sign: -1, detail: true, style: "bold" },
        { type: "heading", label: "Expenditure" },
        { id: "personnel", type: "accounts", label: "Personnel costs", select: "6000-6099", detail: true, indent: 1 },
        { id: "overheads", type: "accounts", label: "Overheads", select: "type:EXPENSE !6000-6099 !subtype:DEPRECIATION_EXPENSE !subtype:FINANCE_COST !subtype:INCOME_TAX_EXPENSE", detail: true, indent: 1 },
        { id: "depr", type: "accounts", label: "Depreciation", select: "subtype:DEPRECIATION_EXPENSE", indent: 1, hideIfZero: true },
        { id: "fin", type: "accounts", label: "Finance and tax", select: "subtype:FINANCE_COST subtype:INCOME_TAX_EXPENSE", indent: 1, hideIfZero: true },
        { id: "spend", type: "formula", label: "Total expenditure", formula: "personnel + overheads + depr + fin", style: "bold" },
        { id: "surplus", type: "formula", label: "Surplus / (deficit)", formula: "income - spend", style: "grand" },
      ],
      notes: "Budget is the approved budget for the financial year, phased evenly by month over the report period.",
    },
  },
];

export const TABLE_TEMPLATES: { code: string; name: string; description: string; dataset: string; definition: TableDefinition }[] = [
  {
    code: "GL-BALANCES",
    name: "General ledger with running balances",
    description: "Each account with its balance brought forward, every posted line with a running balance, and the balance carried forward.",
    dataset: "gl_lines",
    definition: { columns: [{ field: "date" }, { field: "journal" }, { field: "reference" }, { field: "description" }, { field: "debit" }, { field: "credit" }], sortBy: "date", sortDir: "asc", groupBy: "account", balances: true, totals: true, filters: {} },
  },
  {
    code: "GL-DETAIL",
    name: "General ledger detail by account",
    description: "Every posted line in the period, grouped by account with subtotals.",
    dataset: "gl_lines",
    definition: { columns: [{ field: "date" }, { field: "journal" }, { field: "reference" }, { field: "description" }, { field: "department" }, { field: "debit" }, { field: "credit" }], sortBy: "date", sortDir: "asc", groupBy: "account", totals: true, filters: {} },
  },
  {
    code: "AR-OPEN",
    name: "Open customer invoices",
    description: "Posted invoices with an outstanding balance, grouped by customer.",
    dataset: "documents",
    definition: { columns: [{ field: "number" }, { field: "date" }, { field: "dueDate" }, { field: "description" }, { field: "total" }, { field: "paid" }, { field: "outstanding" }], sortBy: "dueDate", sortDir: "asc", groupBy: "party", totals: true, filters: { kind: "INVOICE", openOnly: "yes" } },
  },
  {
    code: "PAYROLL-REG",
    name: "Payroll register",
    description: "Payslips for posted pay runs in the period, grouped by department.",
    dataset: "payslips",
    definition: { columns: [{ field: "period" }, { field: "staffNo" }, { field: "name" }, { field: "gross" }, { field: "pensionEmployee" }, { field: "nhf" }, { field: "paye" }, { field: "otherDeductions" }, { field: "net" }], sortBy: "staffNo", sortDir: "asc", groupBy: "department", totals: true, filters: {} },
  },
];
