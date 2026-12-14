/**
 * Configuration engine: per-company policies stored in TenantSetting.
 * Business rules read these instead of hardcoding account codes or rates,
 * so a new deployment profile is a change of configuration, not of code.
 */
import { db, type Tx } from "./db";
import { UserError } from "./errors";
import { DEFAULT_PAYROLL_POLICY, type PayrollPolicy } from "./finance/payroll";

/** Ledger accounts each module posts to, by account code. */
export const ACCOUNT_ROLES = {
  receivables: { label: "Trade receivables (control)", default: "1100" },
  payables: { label: "Trade payables (control)", default: "2000" },
  vatOutput: { label: "VAT output payable", default: "2200" },
  vatInput: { label: "VAT input recoverable", default: "1140" },
  whtReceivable: { label: "WHT receivable (deducted by customers)", default: "1130" },
  whtPayable: { label: "WHT payable (deducted from suppliers)", default: "2210" },
  salaries: { label: "Salaries and wages expense", default: "6000" },
  pensionExpense: { label: "Employer pension expense", default: "6010" },
  payePayable: { label: "PAYE payable", default: "2220" },
  pensionPayable: { label: "Pension payable", default: "2230" },
  nhfPayable: { label: "NHF payable", default: "2010" },
  netPayPayable: { label: "Net salaries payable", default: "2010" },
  staffLoans: { label: "Staff loans and advances", default: "1120" },
  otherDeductions: { label: "Other payroll deductions payable", default: "2010" },
  interestIncome: { label: "Interest income (investments)", default: "4100" },
  interestExpense: { label: "Interest expense (borrowings)", default: "6400" },
  fxGain: { label: "Foreign exchange gain", default: "4120" },
  fxLoss: { label: "Foreign exchange loss", default: "6220" },
  defaultRevenue: { label: "Default revenue account", default: "4000" },
  defaultExpense: { label: "Default expense account", default: "6290" },
} as const;
export type AccountRole = keyof typeof ACCOUNT_ROLES;
export type AccountMap = Record<AccountRole, string>;

export interface DocumentPolicy {
  /** Default VAT rate in basis points */
  vatRateBp: number;
  invoiceTermsDays: number;
  billTermsDays: number;
}
export const DEFAULT_DOCUMENT_POLICY: DocumentPolicy = { vatRateBp: 750, invoiceTermsDays: 30, billTermsDays: 30 };

const DEFAULTS = {
  accounts: Object.fromEntries(Object.entries(ACCOUNT_ROLES).map(([k, v]) => [k, v.default])) as AccountMap,
  payroll: DEFAULT_PAYROLL_POLICY,
  documents: DEFAULT_DOCUMENT_POLICY,
};
type PolicyKey = keyof typeof DEFAULTS;

export async function getPolicy<K extends PolicyKey>(tenantId: string, key: K, client: Tx | typeof db = db): Promise<(typeof DEFAULTS)[K]> {
  const row = await client.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key } } });
  const base = DEFAULTS[key];
  if (!row) return base;
  return (Array.isArray(base) ? row.value : { ...base, ...(row.value as object) }) as (typeof DEFAULTS)[K];
}

export async function setPolicy<K extends PolicyKey>(tenantId: string, key: K, value: (typeof DEFAULTS)[K], client: Tx | typeof db = db) {
  await client.tenantSetting.upsert({
    where: { tenantId_key: { tenantId, key } },
    create: { tenantId, key, value: value as never },
    update: { value: value as never },
  });
}

/** Resolve mapped account codes to ids for this tenant; fails clearly if a mapping is broken. */
export async function resolveAccounts<R extends AccountRole>(tx: Tx | typeof db, tenantId: string, roles: R[]): Promise<Record<R, string>> {
  const map = await getPolicy(tenantId, "accounts", tx);
  const codes = roles.map((r) => map[r]);
  const rows = await tx.account.findMany({ where: { tenantId, code: { in: codes }, isActive: true, isPostable: true } });
  const byCode = new Map(rows.map((a) => [a.code, a.id]));
  const out = {} as Record<R, string>;
  for (const r of roles) {
    const id = byCode.get(map[r]);
    if (!id) throw new UserError(`Account mapping "${ACCOUNT_ROLES[r].label}" points to ${map[r]}, which is not an active postable account. Fix it under Configuration → Policies.`);
    out[r] = id;
  }
  return out;
}
