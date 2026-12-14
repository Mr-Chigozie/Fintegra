export const BUSINESS_TYPES: [string, string][] = [
  ["GENERAL", "General commercial"],
  ["CONSTRUCTION", "Construction / contracting"],
  ["ENGINEERING", "Engineering"],
  ["MANUFACTURING", "Manufacturing"],
  ["RETAIL", "Retail / distribution"],
  ["PROFESSIONAL_SERVICES", "Professional services"],
  ["NON_PROFIT", "Non-profit / NGO"],
  ["OTHER", "Other"],
];

export const CURRENCIES = ["NGN", "USD", "GBP", "EUR", "GHS", "KES", "ZAR"];

export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export const SOURCE_LABELS: Record<string, string> = {
  MANUAL: "General journal",
  OPENING_BALANCE: "Opening balance",
  ADJUSTMENT: "Adjustment",
  ACCRUAL: "Accrual",
  PREPAYMENT: "Prepayment",
  DEPRECIATION: "Depreciation",
  PROVISION: "Provision (e.g. bad debts)",
  REVERSAL: "Reversal",
  CLOSING: "Year-end closing",
  RECEIVABLES: "Revenue / receivables",
  PAYABLES: "Expenditure / payables",
  BANKING: "Treasury / banking",
  PAYROLL: "Payroll",
  INTEGRATION: "Integration",
  TREASURY: "Treasury (investments, borrowings, FX)",
  TAX: "Tax remittance",
};
