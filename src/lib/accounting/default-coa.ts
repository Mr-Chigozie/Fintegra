import type { AccountSubtype, AccountType } from "./types";

export interface CoaTemplateRow {
  code: string;
  name: string;
  type: AccountType;
  subtype: AccountSubtype;
  isSystem?: boolean;
}

/**
 * Standard IFRS-oriented chart of accounts with Nigerian statutory accounts
 * (VAT, WHT, PAYE, pension, CIT, education tax). Seeded for every new tenant;
 * companies extend or deactivate accounts from Settings → Chart of Accounts.
 *
 * Numbering: 1xxx assets · 2xxx liabilities · 3xxx equity · 4xxx income · 5xxx–6xxx expenses
 */
export const DEFAULT_CHART_OF_ACCOUNTS: CoaTemplateRow[] = [
  // Current assets
  { code: "1000", name: "Cash in Hand", type: "ASSET", subtype: "CASH_AND_BANK" },
  { code: "1010", name: "Petty Cash", type: "ASSET", subtype: "CASH_AND_BANK" },
  { code: "1020", name: "Bank — Current Account", type: "ASSET", subtype: "CASH_AND_BANK" },
  { code: "1030", name: "Bank — Savings / Domiciliary", type: "ASSET", subtype: "CASH_AND_BANK" },
  { code: "1100", name: "Trade Receivables", type: "ASSET", subtype: "RECEIVABLE", isSystem: true },
  { code: "1110", name: "Allowance for Expected Credit Losses", type: "ASSET", subtype: "RECEIVABLE" },
  { code: "1120", name: "Staff Loans and Advances", type: "ASSET", subtype: "RECEIVABLE" },
  { code: "1130", name: "Withholding Tax Receivable", type: "ASSET", subtype: "RECEIVABLE" },
  { code: "1140", name: "VAT Input (Recoverable)", type: "ASSET", subtype: "OTHER_CURRENT_ASSET" },
  { code: "1200", name: "Inventory — Goods for Resale", type: "ASSET", subtype: "INVENTORY" },
  { code: "1210", name: "Inventory — Raw Materials", type: "ASSET", subtype: "INVENTORY" },
  { code: "1300", name: "Prepaid Expenses", type: "ASSET", subtype: "PREPAYMENT" },
  // Non-current assets
  { code: "1500", name: "Land and Buildings", type: "ASSET", subtype: "PROPERTY_PLANT_EQUIPMENT" },
  { code: "1510", name: "Plant and Machinery", type: "ASSET", subtype: "PROPERTY_PLANT_EQUIPMENT" },
  { code: "1520", name: "Motor Vehicles", type: "ASSET", subtype: "PROPERTY_PLANT_EQUIPMENT" },
  { code: "1530", name: "Office Equipment", type: "ASSET", subtype: "PROPERTY_PLANT_EQUIPMENT" },
  { code: "1540", name: "Furniture and Fittings", type: "ASSET", subtype: "PROPERTY_PLANT_EQUIPMENT" },
  { code: "1550", name: "Computer Equipment", type: "ASSET", subtype: "PROPERTY_PLANT_EQUIPMENT" },
  { code: "1600", name: "Accumulated Depreciation — Buildings", type: "ASSET", subtype: "ACCUMULATED_DEPRECIATION" },
  { code: "1610", name: "Accumulated Depreciation — Plant and Machinery", type: "ASSET", subtype: "ACCUMULATED_DEPRECIATION" },
  { code: "1620", name: "Accumulated Depreciation — Motor Vehicles", type: "ASSET", subtype: "ACCUMULATED_DEPRECIATION" },
  { code: "1630", name: "Accumulated Depreciation — Office Equipment", type: "ASSET", subtype: "ACCUMULATED_DEPRECIATION" },
  { code: "1640", name: "Accumulated Depreciation — Furniture and Fittings", type: "ASSET", subtype: "ACCUMULATED_DEPRECIATION" },
  { code: "1650", name: "Accumulated Depreciation — Computer Equipment", type: "ASSET", subtype: "ACCUMULATED_DEPRECIATION" },
  { code: "1700", name: "Intangible Assets — Software", type: "ASSET", subtype: "INTANGIBLE_ASSET" },
  // Current liabilities
  { code: "2000", name: "Trade Payables", type: "LIABILITY", subtype: "PAYABLE", isSystem: true },
  { code: "2010", name: "Other Payables", type: "LIABILITY", subtype: "PAYABLE" },
  { code: "2100", name: "Accrued Expenses", type: "LIABILITY", subtype: "ACCRUAL" },
  { code: "2110", name: "Deferred Income", type: "LIABILITY", subtype: "OTHER_CURRENT_LIABILITY" },
  { code: "2200", name: "VAT Output Payable", type: "LIABILITY", subtype: "TAX_PAYABLE" },
  { code: "2210", name: "Withholding Tax Payable", type: "LIABILITY", subtype: "TAX_PAYABLE" },
  { code: "2220", name: "PAYE Payable", type: "LIABILITY", subtype: "TAX_PAYABLE" },
  { code: "2230", name: "Pension Contributions Payable", type: "LIABILITY", subtype: "OTHER_CURRENT_LIABILITY" },
  { code: "2240", name: "Company Income Tax Payable", type: "LIABILITY", subtype: "TAX_PAYABLE" },
  { code: "2250", name: "Tertiary Education Tax Payable", type: "LIABILITY", subtype: "TAX_PAYABLE" },
  { code: "2300", name: "Short-term Loans and Overdrafts", type: "LIABILITY", subtype: "OTHER_CURRENT_LIABILITY" },
  // Non-current liabilities
  { code: "2500", name: "Long-term Borrowings", type: "LIABILITY", subtype: "NON_CURRENT_LIABILITY" },
  { code: "2510", name: "Lease Liabilities", type: "LIABILITY", subtype: "NON_CURRENT_LIABILITY" },
  { code: "2520", name: "Deferred Tax Liability", type: "LIABILITY", subtype: "NON_CURRENT_LIABILITY" },
  // Equity
  { code: "3000", name: "Share Capital", type: "EQUITY", subtype: "SHARE_CAPITAL" },
  { code: "3010", name: "Share Premium", type: "EQUITY", subtype: "OTHER_EQUITY" },
  { code: "3100", name: "Retained Earnings", type: "EQUITY", subtype: "RETAINED_EARNINGS", isSystem: true },
  { code: "3200", name: "Revaluation Reserve", type: "EQUITY", subtype: "OTHER_EQUITY" },
  { code: "3900", name: "Opening Balance Equity", type: "EQUITY", subtype: "OTHER_EQUITY", isSystem: true },
  // Income
  { code: "4000", name: "Sales Revenue", type: "INCOME", subtype: "REVENUE" },
  { code: "4010", name: "Service Revenue", type: "INCOME", subtype: "REVENUE" },
  { code: "4020", name: "Contract Revenue", type: "INCOME", subtype: "REVENUE" },
  { code: "4050", name: "Sales Returns and Discounts", type: "INCOME", subtype: "REVENUE" },
  { code: "4100", name: "Interest Income", type: "INCOME", subtype: "OTHER_INCOME" },
  { code: "4110", name: "Gain on Disposal of Assets", type: "INCOME", subtype: "OTHER_INCOME" },
  { code: "4120", name: "Foreign Exchange Gain", type: "INCOME", subtype: "OTHER_INCOME" },
  { code: "4190", name: "Sundry Income", type: "INCOME", subtype: "OTHER_INCOME" },
  // Cost of sales
  { code: "5000", name: "Cost of Goods Sold", type: "EXPENSE", subtype: "COST_OF_SALES" },
  { code: "5010", name: "Direct Labour", type: "EXPENSE", subtype: "COST_OF_SALES" },
  { code: "5020", name: "Direct Materials", type: "EXPENSE", subtype: "COST_OF_SALES" },
  { code: "5030", name: "Subcontractor Costs", type: "EXPENSE", subtype: "COST_OF_SALES" },
  // Operating expenses
  { code: "6000", name: "Salaries and Wages", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6010", name: "Employer Pension Contribution", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6020", name: "Staff Welfare and Training", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6100", name: "Rent and Rates", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6110", name: "Electricity and Power (incl. Diesel)", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6120", name: "Telephone and Internet", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6130", name: "Repairs and Maintenance", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6140", name: "Motor Running Expenses", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6150", name: "Travel and Transport", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6160", name: "Printing and Stationery", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6170", name: "Professional and Audit Fees", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6180", name: "Insurance", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6190", name: "Advertising and Marketing", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6200", name: "Bank Charges", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6210", name: "Impairment of Receivables (Bad Debts)", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6220", name: "Foreign Exchange Loss", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6290", name: "Sundry Expenses", type: "EXPENSE", subtype: "OPERATING_EXPENSE" },
  { code: "6300", name: "Depreciation Expense", type: "EXPENSE", subtype: "DEPRECIATION_EXPENSE" },
  { code: "6310", name: "Amortisation Expense", type: "EXPENSE", subtype: "DEPRECIATION_EXPENSE" },
  { code: "6400", name: "Interest Expense", type: "EXPENSE", subtype: "FINANCE_COST" },
  { code: "6410", name: "Lease Interest", type: "EXPENSE", subtype: "FINANCE_COST" },
  { code: "6500", name: "Company Income Tax Expense", type: "EXPENSE", subtype: "INCOME_TAX_EXPENSE" },
  { code: "6510", name: "Tertiary Education Tax Expense", type: "EXPENSE", subtype: "INCOME_TAX_EXPENSE" },
  { code: "6520", name: "Deferred Tax Expense", type: "EXPENSE", subtype: "INCOME_TAX_EXPENSE" },
];

export const RETAINED_EARNINGS_CODE = "3100";
