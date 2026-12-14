import type { Minor } from "./money";

export type AccountType = "ASSET" | "LIABILITY" | "EQUITY" | "INCOME" | "EXPENSE";

export type AccountSubtype =
  | "CASH_AND_BANK" | "RECEIVABLE" | "INVENTORY" | "PREPAYMENT" | "OTHER_CURRENT_ASSET"
  | "PROPERTY_PLANT_EQUIPMENT" | "ACCUMULATED_DEPRECIATION" | "INTANGIBLE_ASSET" | "OTHER_NON_CURRENT_ASSET"
  | "PAYABLE" | "ACCRUAL" | "TAX_PAYABLE" | "OTHER_CURRENT_LIABILITY" | "NON_CURRENT_LIABILITY"
  | "SHARE_CAPITAL" | "RETAINED_EARNINGS" | "OTHER_EQUITY"
  | "REVENUE" | "OTHER_INCOME" | "COST_OF_SALES" | "OPERATING_EXPENSE" | "DEPRECIATION_EXPENSE"
  | "FINANCE_COST" | "INCOME_TAX_EXPENSE";

export interface LedgerAccount {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: AccountSubtype;
}

export interface EntryLine {
  accountId: string;
  debit: Minor;
  credit: Minor;
  description?: string | null;
}

/** accountId → net balance expressed as (debits − credits). */
export type NetBalances = Map<string, Minor>;

/** Which subtypes are valid for each account type. */
export const SUBTYPES_BY_TYPE: Record<AccountType, AccountSubtype[]> = {
  ASSET: [
    "CASH_AND_BANK", "RECEIVABLE", "INVENTORY", "PREPAYMENT", "OTHER_CURRENT_ASSET",
    "PROPERTY_PLANT_EQUIPMENT", "ACCUMULATED_DEPRECIATION", "INTANGIBLE_ASSET", "OTHER_NON_CURRENT_ASSET",
  ],
  LIABILITY: ["PAYABLE", "ACCRUAL", "TAX_PAYABLE", "OTHER_CURRENT_LIABILITY", "NON_CURRENT_LIABILITY"],
  EQUITY: ["SHARE_CAPITAL", "RETAINED_EARNINGS", "OTHER_EQUITY"],
  INCOME: ["REVENUE", "OTHER_INCOME"],
  EXPENSE: ["COST_OF_SALES", "OPERATING_EXPENSE", "DEPRECIATION_EXPENSE", "FINANCE_COST", "INCOME_TAX_EXPENSE"],
};

export const SUBTYPE_LABELS: Record<AccountSubtype, string> = {
  CASH_AND_BANK: "Cash and cash equivalents",
  RECEIVABLE: "Trade and other receivables",
  INVENTORY: "Inventories",
  PREPAYMENT: "Prepayments",
  OTHER_CURRENT_ASSET: "Other current assets",
  PROPERTY_PLANT_EQUIPMENT: "Property, plant and equipment",
  ACCUMULATED_DEPRECIATION: "Accumulated depreciation",
  INTANGIBLE_ASSET: "Intangible assets",
  OTHER_NON_CURRENT_ASSET: "Other non-current assets",
  PAYABLE: "Trade and other payables",
  ACCRUAL: "Accruals",
  TAX_PAYABLE: "Current tax payable",
  OTHER_CURRENT_LIABILITY: "Other current liabilities",
  NON_CURRENT_LIABILITY: "Non-current liabilities",
  SHARE_CAPITAL: "Share capital",
  RETAINED_EARNINGS: "Retained earnings",
  OTHER_EQUITY: "Other reserves",
  REVENUE: "Revenue",
  OTHER_INCOME: "Other income",
  COST_OF_SALES: "Cost of sales",
  OPERATING_EXPENSE: "Operating expenses",
  DEPRECIATION_EXPENSE: "Depreciation and amortisation",
  FINANCE_COST: "Finance costs",
  INCOME_TAX_EXPENSE: "Income tax expense",
};

/** Debit-normal accounts show a positive balance when debits exceed credits. */
export function isDebitNormal(type: AccountType): boolean {
  return type === "ASSET" || type === "EXPENSE";
}
