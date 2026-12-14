/**
 * Payroll computation (pure). Statutory rates come from the tenant's payroll
 * policy (Configuration → Policies), never from code, so each deployment
 * profile can carry its own rates.
 *
 * DEFAULT_PAYROLL_POLICY reflects the Nigeria Tax Act 2025 personal income tax
 * bands effective 1 January 2026, the Pension Reform Act 2014 minimum
 * contribution rates (8% employee, 10% employer on basic + housing + transport)
 * and NHF at 2.5% of basic. Confirm these with the organisation's tax advisers
 * before go-live.
 */
import type { Minor } from "../accounting/money";
import { toMinor } from "../accounting/money";
import { applyBp } from "./calc";

export interface PayrollPolicy {
  /** Annual taxable income bands, lowest first. width null = the rest. Amounts are decimal strings. */
  bands: { width: string | null; rateBp: number }[];
  pensionEmployeeBp: number;
  pensionEmployerBp: number;
  nhfBp: number;
  /** Rent relief: share of annual rent paid, capped */
  rentReliefBp: number;
  rentReliefCap: string;
}

export const DEFAULT_PAYROLL_POLICY: PayrollPolicy = {
  bands: [
    { width: "800000", rateBp: 0 },
    { width: "2200000", rateBp: 1500 },
    { width: "9000000", rateBp: 1800 },
    { width: "13000000", rateBp: 2100 },
    { width: "25000000", rateBp: 2300 },
    { width: null, rateBp: 2500 },
  ],
  pensionEmployeeBp: 800,
  pensionEmployerBp: 1000,
  nhfBp: 250,
  rentReliefBp: 2000,
  rentReliefCap: "500000",
};

export interface PayInput { basic: Minor; housing: Minor; transport: Minor; other: Minor; annualRent: Minor; nhfMember: boolean }

export interface PayResult {
  gross: Minor;
  pensionEmployee: Minor;
  pensionEmployer: Minor;
  nhf: Minor;
  paye: Minor;
  net: Minor;
  annualTaxable: Minor;
  annualTax: Minor;
  rentRelief: Minor;
}

/** Progressive tax on an annual taxable amount. */
export function annualTax(taxable: Minor, bands: PayrollPolicy["bands"]): Minor {
  let remaining = taxable > 0n ? taxable : 0n;
  let tax = 0n;
  for (const b of bands) {
    if (remaining <= 0n) break;
    const width = b.width === null ? remaining : toMinor(b.width);
    const slice = remaining < width ? remaining : width;
    tax += applyBp(slice, b.rateBp);
    remaining -= slice;
  }
  return tax;
}

/** Monthly payslip. PAYE is the annualised tax divided by 12. */
export function computePay(input: PayInput, policy: PayrollPolicy): PayResult {
  return computePayFull(input, NO_ITEMS, policy);
}

export interface PayItem { amount: Minor; taxable: boolean; pensionable: boolean }
export interface PayItems {
  /** Recurring earnings (allowances) */
  earnings: PayItem[];
  /** One-off earnings this month: arrears, bonus */
  oneOff: PayItem[];
  /** Post-tax deductions, including one-off deductions */
  deductions: Minor[];
  /** Loan instalments recovered this month */
  loans: Minor[];
}
export const NO_ITEMS: PayItems = { earnings: [], oneOff: [], deductions: [], loans: [] };

export interface FullPayResult extends PayResult {
  recurringGross: Minor;
  oneOffGross: Minor;
  /** PAYE attributable to one-off earnings (marginal method) */
  oneOffTax: Minor;
  otherDeductions: Minor;
}

const total = (xs: Minor[]) => xs.reduce((t, x) => t + x, 0n);

/**
 * Full payslip. Recurring pay is annualised (×12) for tax. One-off earnings
 * (arrears, bonuses) are taxed at the marginal rate: the extra annual tax they
 * cause, charged entirely this month, so a one-off is not wrongly multiplied
 * by twelve. Post-tax deductions and loan instalments reduce net pay only.
 */
export function computePayFull(input: PayInput, items: PayItems, policy: PayrollPolicy): FullPayResult {
  const sumItems = (xs: PayItem[], f: (x: PayItem) => boolean) => total(xs.filter(f).map((x) => x.amount));
  const recurringGross = input.basic + input.housing + input.transport + input.other + sumItems(items.earnings, () => true);
  const pensionable = input.basic + input.housing + input.transport + sumItems(items.earnings, (x) => x.pensionable);
  const pensionEmployeeRegular = applyBp(pensionable, policy.pensionEmployeeBp);
  const pensionEmployerRegular = applyBp(pensionable, policy.pensionEmployerBp);
  const nhf = input.nhfMember ? applyBp(input.basic, policy.nhfBp) : 0n;
  const relief = applyBp(input.annualRent, policy.rentReliefBp);
  const cap = toMinor(policy.rentReliefCap);
  const rentRelief = relief > cap ? cap : relief;
  const taxableRecurring = recurringGross - sumItems(items.earnings, (x) => !x.taxable);
  let annualTaxable = (taxableRecurring - pensionEmployeeRegular - nhf) * 12n - rentRelief;
  if (annualTaxable < 0n) annualTaxable = 0n;
  const tax = annualTax(annualTaxable, policy.bands);
  const regularPaye = (tax + 6n) / 12n;

  // One-offs
  const oneOffGross = sumItems(items.oneOff, () => true);
  const oneOffPensionable = sumItems(items.oneOff, (x) => x.pensionable);
  const pensionOneOff = applyBp(oneOffPensionable, policy.pensionEmployeeBp);
  const pensionEmployerOneOff = applyBp(oneOffPensionable, policy.pensionEmployerBp);
  let oneOffTaxable = sumItems(items.oneOff, (x) => x.taxable) - pensionOneOff;
  if (oneOffTaxable < 0n) oneOffTaxable = 0n;
  const oneOffTax = oneOffTaxable > 0n ? annualTax(annualTaxable + oneOffTaxable, policy.bands) - tax : 0n;

  const gross = recurringGross + oneOffGross;
  const pensionEmployee = pensionEmployeeRegular + pensionOneOff;
  const pensionEmployer = pensionEmployerRegular + pensionEmployerOneOff;
  const paye = regularPaye + oneOffTax;
  const otherDeductions = total(items.deductions) + total(items.loans);
  return {
    gross, pensionEmployee, pensionEmployer, nhf, paye, net: gross - pensionEmployee - nhf - paye - otherDeductions,
    annualTaxable, annualTax: tax, rentRelief, recurringGross, oneOffGross, oneOffTax, otherDeductions,
  };
}
