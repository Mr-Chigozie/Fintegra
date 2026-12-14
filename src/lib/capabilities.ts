export type CapabilityStatus = "AVAILABLE" | "PARTIAL" | "PLANNED";

export interface Capability {
  name: string;
  status: CapabilityStatus;
  current: string;
  nextStep?: string;
}

export interface CapabilityArea {
  name: string;
  capabilities: Capability[];
}

export const CAPABILITY_AREAS: CapabilityArea[] = [
  {
    name: "Configuration engine",
    capabilities: [
      { name: "Organisation and departments", status: "AVAILABLE", current: "Company profile, branches, cost centres and a department hierarchy (parent departments). Departments flow through invoices, bills, payroll and budgets. Companies can be grouped for consolidation." },
      { name: "Chart of accounts", status: "AVAILABLE", current: "Tenant-specific accounts, classifications, header accounts and posting controls; CSV import." },
      { name: "Financial years and periods", status: "AVAILABLE", current: "Fiscal years, monthly periods, locking, reopening and year-end close." },
      { name: "Roles and permissions", status: "AVAILABLE", current: "Granular permissions per module, system roles (including Payroll Officer) and custom roles." },
      { name: "Approval matrix", status: "AVAILABLE", current: "Administrator-defined, multi-level, amount-based approval rules by role for invoices, bills, receipts, payments, budgets and pay runs, with segregation of duties. Journal maker-checker remains available." },
      { name: "Transaction rules and policies", status: "AVAILABLE", current: "Account mappings for every module, event-to-entry posting rules for integrations, VAT and payment terms, and the payroll statutory policy are company configuration." },
      { name: "Report templates and format engine", status: "AVAILABLE", current: "Report designer: administrator-defined statement layouts (rows by account selection, formulas and headings; columns for actual, prior year, budget and variances, optionally by department) with a completeness check against the ledger, and table layouts over ledger, document, settlement, payroll, account and party data with chosen columns, filters, sorting, grouping and totals. Headers, footers and branding are configurable." },
    ],
  },
  {
    name: "Financial accounting",
    capabilities: [
      { name: "General ledger, journals and double-entry posting", status: "AVAILABLE", current: "Balanced postings, immutable posted entries, linked reversals, period controls and audit history. Every module posts through the same validated boundary." },
      { name: "Accounts payable and receivable", status: "AVAILABLE", current: "Customer and supplier subledgers, invoices, bills, receipts, payments with allocation, cancellation by reversal, and ageing." },
      { name: "Income and expenditure tracking", status: "AVAILABLE", current: "Subledger documents by account and department, plus the departmental income and expenditure report." },
      { name: "Bank reconciliation", status: "AVAILABLE", current: "Statement CSV import, automatic and manual matching, posting of statement-only items, and an unexplained-difference check." },
      { name: "Financial statements", status: "AVAILABLE", current: "Trial balance, profit or loss, financial position, cash flow and changes in equity from posted ledger data." },
      { name: "Tax management", status: "AVAILABLE", current: "VAT on invoices and bills, WHT on receipts and payments, PAYE, pension and NHF in payroll. VAT return (output less input), WHT, PAYE, pension and NHF schedules reconciled to the ledger, exported to Excel, PDF or CSV, and remittances posted through the approval matrix." },
    ],
  },
  {
    name: "Budget management",
    capabilities: [
      { name: "Budget preparation, allocation and approval", status: "AVAILABLE", current: "Annual budgets by account and department, revisions copied from earlier versions, and approval through the matrix. Approving a revision supersedes the earlier version." },
      { name: "Budget control, utilisation and commitments", status: "AVAILABLE", current: "Supplier bills are checked against the approved budget (warn or block); bills awaiting approval count as commitments." },
      { name: "Budget versus actual reporting", status: "AVAILABLE", current: "Budget, phased budget to date, actual, committed, available and utilisation per line." },
    ],
  },
  {
    name: "Treasury and cash management",
    capabilities: [
      { name: "Bank accounts and cash position", status: "AVAILABLE", current: "Bank accounts linked to ledger accounts and a cash position from posted entries." },
      { name: "Cash forecasting and obligation monitoring", status: "AVAILABLE", current: "13-week forecast from open invoices, bills, unpaid payroll and planned items, highlighting the lowest balance." },
      { name: "Treasury reporting, investments and borrowings", status: "AVAILABLE", current: "Cash position, forecast, reconciliation, investment and borrowing registers with interest accrual, repayment and maturity profile, foreign-currency revaluation, and bank feeds through the API." },
    ],
  },
  {
    name: "Revenue and expenditure",
    capabilities: [
      { name: "Revenue recording, invoicing and receivables", status: "AVAILABLE", current: "Invoices with VAT, receipts, ageing, overdue monitoring and the revenue dashboard. Power billing can submit invoices through the API." },
      { name: "Expenditure, supplier payments and approvals", status: "AVAILABLE", current: "Bills by department, payment requests through the approval matrix, WHT deduction and budget control." },
    ],
  },
  {
    name: "Payroll",
    capabilities: [
      { name: "Salaries, allowances and statutory deductions", status: "AVAILABLE", current: "Employees, monthly pay runs, PAYE (configurable bands), pension, NHF and rent relief." },
      { name: "Payroll posting to the general ledger", status: "AVAILABLE", current: "Pay runs post by department after approval; paying net salaries posts from a bank account." },
      { name: "Payroll reports", status: "AVAILABLE", current: "Pay run summary, payslip register, PDF payslips (download or email), PAYE, pension and NHF remittance schedules. Pay groups, recurring earnings and deductions, staff loans with balances, and arrears or one-off adjustments." },
    ],
  },
  {
    name: "Reporting and integration",
    capabilities: [
      { name: "Financial reports and dashboards", status: "AVAILABLE", current: "Core statements, departmental report, budget performance, ageing, cash forecast and a consolidated dashboard." },
      { name: "Report export", status: "AVAILABLE", current: "Excel, PDF and CSV export of statements, schedules, statements of account and designed layouts when the export module is enabled; statements of account can be emailed." },
      { name: "External APIs and transaction posting", status: "AVAILABLE", current: "API keys, event posting through transaction rules, balanced journal posting, draft invoices and bills, idempotency on externalRef, and an integration log. Outbound signed webhooks notify other systems of postings, with retries. Connectors inside the external systems are built by those systems." },
      { name: "Data import and migration", status: "AVAILABLE", current: "CSV import of accounts, opening balances (as a draft journal), customers, suppliers and employees." },
    ],
  },
  {
    name: "Enterprise controls",
    capabilities: [
      { name: "Multi-tenant isolation, users and access control", status: "AVAILABLE", current: "Company workspaces are tenant-isolated and use role-based permissions." },
      { name: "Audit trails and transaction history", status: "AVAILABLE", current: "Append-only audit records for financial, approval, integration and administrative actions." },
      { name: "Multi-company consolidation", status: "AVAILABLE", current: "A parent company invites subsidiaries, which accept from their own workspace. Consolidated statements combine ledgers by account code with currency translation, intercompany elimination, non-controlling interests and top-side adjustments." },
    ],
  },
];
