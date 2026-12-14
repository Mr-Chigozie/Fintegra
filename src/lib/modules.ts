/**
 * Product modules the platform owner can switch on per plan or per tenant.
 * Plans store module keys in Plan.modules; tenants may get extras via
 * Subscription.extraModules.
 */
export const MODULES = [
  { key: "core", name: "Core accounting", description: "Chart of accounts, journals, general ledger, trial balance", locked: true },
  { key: "statements", name: "Financial statements", description: "P&L, financial position, cash flow, changes in equity, ratios", locked: true },
  { key: "periods", name: "Period control", description: "Fiscal years, period locking, year-end close" , locked: true },
  { key: "approvals", name: "Approval workflow", description: "Maker-checker approval before posting" },
  { key: "dimensions", name: "Branches, departments & cost centres", description: "Analyse postings by branch, department and cost centre" },
  { key: "receivables", name: "Revenue & receivables", description: "Customers, invoices, receipts, ageing and revenue reporting" },
  { key: "payables", name: "Expenditure & payables", description: "Suppliers, bills, payment requests, approvals and ageing" },
  { key: "banking", name: "Treasury & bank reconciliation", description: "Bank accounts, statement import, reconciliation, cash position and forecasting" },
  { key: "payroll", name: "Payroll", description: "Employees, pay runs, PAYE, pension and NHF, posted to the ledger" },
  { key: "integrations", name: "Integration API", description: "API keys, transaction rules and idempotent posting from external modules" },
  { key: "tax", name: "Tax management", description: "VAT and WHT return schedules, PAYE, pension and NHF remittance schedules, filing exports and remittances" },
  { key: "report_designer", name: "Report designer", description: "Administrator-defined statement and table layouts with Excel and PDF output" },
  { key: "consolidation", name: "Group consolidation", description: "Consolidated statements across group companies with translation, eliminations and non-controlling interests" },
  { key: "import", name: "Data import & migration", description: "CSV import of accounts, opening balances, customers, suppliers and employees" },
  { key: "fixed_assets", name: "Fixed assets", description: "Asset register and depreciation runs (roadmap)" },
  { key: "inventory", name: "Inventory", description: "Stock items and valuation (roadmap)" },
  { key: "budgets", name: "Budgets", description: "Budget preparation, approval, control, commitments and budget vs actual" },
  { key: "projects", name: "Project / contract accounting", description: "Project costing for construction & engineering (roadmap)" },
  { key: "export", name: "Report export", description: "CSV, Excel and PDF export of reports" },
  { key: "white_label", name: "White label", description: "Customer branding on reports and documents" },
] as const;

export type ModuleKey = (typeof MODULES)[number]["key"];

export const ALWAYS_ON: ModuleKey[] = MODULES.filter((m) => "locked" in m && m.locked).map((m) => m.key);
