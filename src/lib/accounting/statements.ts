/**
 * Financial statements generated purely from ledger balances.
 *
 * Inputs are always NetBalances maps (accountId → debits − credits) produced
 * from posted journal lines, so every figure reconciles to the ledger by
 * construction. The database layer decides which journals are included
 * (e.g. period-movement maps exclude CLOSING entries).
 */
import { ratio, sum, type Minor } from "./money";
import {
  SUBTYPE_LABELS, isDebitNormal,
  type AccountSubtype, type LedgerAccount, type NetBalances,
} from "./types";

// ─────────────────────────── Trial balance ───────────────────────────

export interface TrialBalanceRow {
  account: LedgerAccount;
  debit: Minor;
  credit: Minor;
}

export interface TrialBalance {
  rows: TrialBalanceRow[];
  totalDebit: Minor;
  totalCredit: Minor;
  balanced: boolean;
}

export function trialBalance(accounts: LedgerAccount[], balances: NetBalances, opts: { includeZero?: boolean } = {}): TrialBalance {
  const rows: TrialBalanceRow[] = [];
  for (const account of [...accounts].sort((a, b) => a.code.localeCompare(b.code))) {
    const net = balances.get(account.id) ?? 0n;
    if (net === 0n && !opts.includeZero) continue;
    rows.push({ account, debit: net > 0n ? net : 0n, credit: net < 0n ? -net : 0n });
  }
  const totalDebit = sum(rows.map((r) => r.debit));
  const totalCredit = sum(rows.map((r) => r.credit));
  return { rows, totalDebit, totalCredit, balanced: totalDebit === totalCredit };
}

/** Balance in the account's natural direction (positive = normal). */
export function naturalBalance(account: LedgerAccount, net: Minor): Minor {
  return isDebitNormal(account.type) ? net : -net;
}

// ─────────────────────────── Sections helper ───────────────────────────

export interface StatementLine {
  label: string;
  amount: Minor;
  accounts: { account: LedgerAccount; amount: Minor }[];
}

/** Group accounts of the given subtypes; `sign` converts net debit → presented amount. */
function section(
  accounts: LedgerAccount[], balances: NetBalances, subtypes: AccountSubtype[], sign: 1n | -1n,
): StatementLine[] {
  return subtypes
    .map((st) => {
      const items = accounts
        .filter((a) => a.subtype === st)
        .map((account) => ({ account, amount: (balances.get(account.id) ?? 0n) * sign }))
        .filter((i) => i.amount !== 0n)
        .sort((a, b) => a.account.code.localeCompare(b.account.code));
      return { label: SUBTYPE_LABELS[st], amount: sum(items.map((i) => i.amount)), accounts: items };
    })
    .filter((l) => l.accounts.length > 0);
}

const total = (lines: StatementLine[]) => sum(lines.map((l) => l.amount));

// ─────────────────────────── Profit or loss ───────────────────────────

export interface IncomeStatement {
  revenue: StatementLine[]; totalRevenue: Minor;
  costOfSales: StatementLine[]; totalCostOfSales: Minor;
  grossProfit: Minor;
  otherIncome: StatementLine[]; totalOtherIncome: Minor;
  operatingExpenses: StatementLine[]; totalOperatingExpenses: Minor;
  operatingProfit: Minor;
  financeCosts: StatementLine[]; totalFinanceCosts: Minor;
  profitBeforeTax: Minor;
  incomeTax: StatementLine[]; totalIncomeTax: Minor;
  profitForPeriod: Minor;
}

/** `movements` = net movement per account over the period, excluding closing entries. */
export function incomeStatement(accounts: LedgerAccount[], movements: NetBalances): IncomeStatement {
  const revenue = section(accounts, movements, ["REVENUE"], -1n);
  const costOfSales = section(accounts, movements, ["COST_OF_SALES"], 1n);
  const otherIncome = section(accounts, movements, ["OTHER_INCOME"], -1n);
  const operatingExpenses = section(accounts, movements, ["OPERATING_EXPENSE", "DEPRECIATION_EXPENSE"], 1n);
  const financeCosts = section(accounts, movements, ["FINANCE_COST"], 1n);
  const incomeTax = section(accounts, movements, ["INCOME_TAX_EXPENSE"], 1n);

  const totalRevenue = total(revenue);
  const totalCostOfSales = total(costOfSales);
  const grossProfit = totalRevenue - totalCostOfSales;
  const totalOtherIncome = total(otherIncome);
  const totalOperatingExpenses = total(operatingExpenses);
  const operatingProfit = grossProfit + totalOtherIncome - totalOperatingExpenses;
  const totalFinanceCosts = total(financeCosts);
  const profitBeforeTax = operatingProfit - totalFinanceCosts;
  const totalIncomeTax = total(incomeTax);
  return {
    revenue, totalRevenue, costOfSales, totalCostOfSales, grossProfit,
    otherIncome, totalOtherIncome, operatingExpenses, totalOperatingExpenses, operatingProfit,
    financeCosts, totalFinanceCosts, profitBeforeTax, incomeTax, totalIncomeTax,
    profitForPeriod: profitBeforeTax - totalIncomeTax,
  };
}

/** Profit = −(net debit of all income and expense accounts). */
export function profitFromBalances(accounts: LedgerAccount[], balances: NetBalances): Minor {
  return -sum(accounts.filter((a) => a.type === "INCOME" || a.type === "EXPENSE").map((a) => balances.get(a.id) ?? 0n));
}

// ─────────────────────────── Financial position ───────────────────────────

export interface FinancialPosition {
  nonCurrentAssets: StatementLine[]; totalNonCurrentAssets: Minor;
  currentAssets: StatementLine[]; totalCurrentAssets: Minor;
  totalAssets: Minor;
  equity: StatementLine[];
  /** Income/expense balances not yet closed to retained earnings */
  unappropriatedProfit: Minor;
  totalEquity: Minor;
  nonCurrentLiabilities: StatementLine[]; totalNonCurrentLiabilities: Minor;
  currentLiabilities: StatementLine[]; totalCurrentLiabilities: Minor;
  totalLiabilities: Minor;
  totalEquityAndLiabilities: Minor;
  balanced: boolean;
}

/** `balances` = cumulative balances as at the reporting date (all posted entries). */
export function financialPosition(accounts: LedgerAccount[], balances: NetBalances): FinancialPosition {
  const nonCurrentAssets = section(accounts, balances,
    ["PROPERTY_PLANT_EQUIPMENT", "ACCUMULATED_DEPRECIATION", "INTANGIBLE_ASSET", "OTHER_NON_CURRENT_ASSET"], 1n);
  const currentAssets = section(accounts, balances,
    ["INVENTORY", "RECEIVABLE", "PREPAYMENT", "OTHER_CURRENT_ASSET", "CASH_AND_BANK"], 1n);
  const equity = section(accounts, balances, ["SHARE_CAPITAL", "RETAINED_EARNINGS", "OTHER_EQUITY"], -1n);
  const nonCurrentLiabilities = section(accounts, balances, ["NON_CURRENT_LIABILITY"], -1n);
  const currentLiabilities = section(accounts, balances,
    ["PAYABLE", "ACCRUAL", "TAX_PAYABLE", "OTHER_CURRENT_LIABILITY"], -1n);

  const totalNonCurrentAssets = total(nonCurrentAssets);
  const totalCurrentAssets = total(currentAssets);
  const totalAssets = totalNonCurrentAssets + totalCurrentAssets;
  const unappropriatedProfit = profitFromBalances(accounts, balances);
  const totalEquity = total(equity) + unappropriatedProfit;
  const totalNonCurrentLiabilities = total(nonCurrentLiabilities);
  const totalCurrentLiabilities = total(currentLiabilities);
  const totalLiabilities = totalNonCurrentLiabilities + totalCurrentLiabilities;
  const totalEquityAndLiabilities = totalEquity + totalLiabilities;
  return {
    nonCurrentAssets, totalNonCurrentAssets, currentAssets, totalCurrentAssets, totalAssets,
    equity, unappropriatedProfit, totalEquity,
    nonCurrentLiabilities, totalNonCurrentLiabilities, currentLiabilities, totalCurrentLiabilities,
    totalLiabilities, totalEquityAndLiabilities,
    balanced: totalAssets === totalEquityAndLiabilities,
  };
}

// ─────────────────────────── Cash flow (indirect) ───────────────────────────

export interface CashFlowItem { label: string; amount: Minor }

export interface CashFlowStatement {
  profitForPeriod: Minor;
  adjustments: CashFlowItem[];
  workingCapital: CashFlowItem[];
  netOperating: Minor;
  investing: CashFlowItem[];
  netInvesting: Minor;
  financing: CashFlowItem[];
  netFinancing: Minor;
  netChangeInCash: Minor;
  openingCash: Minor;
  closingCash: Minor;
  /** Net change derived from the three activities equals the actual cash movement */
  reconciles: boolean;
}

/**
 * Indirect method. Every non-cash line is presented as −Δ(net debit) of the
 * accounts behind it: an increase in an asset consumes cash, an increase in a
 * liability or equity provides it. Because posted journals always balance,
 * the activities sum to the change in cash.
 *
 * @param opening  cumulative balances at the day before the period starts
 * @param movement movements during the period, EXCLUDING closing entries
 */
export function cashFlowStatement(accounts: LedgerAccount[], opening: NetBalances, movement: NetBalances): CashFlowStatement {
  const delta = (subtypes: AccountSubtype[]): CashFlowItem[] =>
    subtypes
      .map((st) => ({
        label: st,
        amount: -sum(accounts.filter((a) => a.subtype === st).map((a) => movement.get(a.id) ?? 0n)),
      }))
      .filter((i) => i.amount !== 0n);

  const label = (items: CashFlowItem[], f: (st: AccountSubtype) => string) =>
    items.map((i) => ({ ...i, label: f(i.label as AccountSubtype) }));

  const profitForPeriod = profitFromBalances(accounts, movement);
  const adjustments = label(delta(["ACCUMULATED_DEPRECIATION"]), () => "Depreciation and amortisation");
  const workingCapital = label(
    delta(["INVENTORY", "RECEIVABLE", "PREPAYMENT", "OTHER_CURRENT_ASSET", "PAYABLE", "ACCRUAL", "TAX_PAYABLE", "OTHER_CURRENT_LIABILITY"]),
    (st) => `(Increase)/decrease in ${SUBTYPE_LABELS[st].toLowerCase()}`.replace(
      /^\(Increase\)\/decrease in (trade and other payables|accruals|current tax payable|other current liabilities)$/,
      "Increase/(decrease) in $1",
    ),
  );
  const netOperating = profitForPeriod + sum(adjustments.map((i) => i.amount)) + sum(workingCapital.map((i) => i.amount));

  const investing = label(delta(["PROPERTY_PLANT_EQUIPMENT", "INTANGIBLE_ASSET", "OTHER_NON_CURRENT_ASSET"]),
    (st) => `Net (purchase)/disposal of ${SUBTYPE_LABELS[st].toLowerCase()}`);
  const netInvesting = sum(investing.map((i) => i.amount));

  const financing = label(delta(["SHARE_CAPITAL", "OTHER_EQUITY", "NON_CURRENT_LIABILITY", "RETAINED_EARNINGS"]),
    (st) => ({
      SHARE_CAPITAL: "Proceeds from/(repayment of) share capital",
      OTHER_EQUITY: "Movement in other reserves",
      NON_CURRENT_LIABILITY: "Proceeds from/(repayment of) borrowings",
      RETAINED_EARNINGS: "Dividends and other distributions",
    } as Record<string, string>)[st] ?? st);
  const netFinancing = sum(financing.map((i) => i.amount));

  const cashIds = accounts.filter((a) => a.subtype === "CASH_AND_BANK").map((a) => a.id);
  const openingCash = sum(cashIds.map((id) => opening.get(id) ?? 0n));
  const actualChange = sum(cashIds.map((id) => movement.get(id) ?? 0n));
  const netChangeInCash = netOperating + netInvesting + netFinancing;
  return {
    profitForPeriod, adjustments, workingCapital, netOperating, investing, netInvesting,
    financing, netFinancing, netChangeInCash, openingCash, closingCash: openingCash + actualChange,
    reconciles: netChangeInCash === actualChange,
  };
}

// ─────────────────────────── Changes in equity ───────────────────────────

export interface EquityColumn { label: string; opening: Minor; profit: Minor; otherMovements: Minor; closing: Minor }
export interface ChangesInEquity { columns: EquityColumn[]; total: EquityColumn }

/**
 * @param opening  cumulative balances at the day before the period starts
 * @param movement movements during the period, EXCLUDING closing entries
 */
export function changesInEquity(accounts: LedgerAccount[], opening: NetBalances, movement: NetBalances): ChangesInEquity {
  const eq = (st: AccountSubtype, m: NetBalances) =>
    -sum(accounts.filter((a) => a.subtype === st).map((a) => m.get(a.id) ?? 0n));

  const profit = profitFromBalances(accounts, movement);
  const col = (label: string, st: AccountSubtype, extraOpening = 0n, p = 0n): EquityColumn => {
    const o = eq(st, opening) + extraOpening;
    const other = eq(st, movement);
    return { label, opening: o, profit: p, otherMovements: other, closing: o + p + other };
  };
  const columns = [
    col("Share capital", "SHARE_CAPITAL"),
    col("Retained earnings", "RETAINED_EARNINGS", profitFromBalances(accounts, opening), profit),
    col("Other reserves", "OTHER_EQUITY"),
  ];
  const t = (k: keyof Omit<EquityColumn, "label">) => sum(columns.map((c) => c[k]));
  return {
    columns,
    total: { label: "Total equity", opening: t("opening"), profit: t("profit"), otherMovements: t("otherMovements"), closing: t("closing") },
  };
}

// ─────────────────────────── Ratios ───────────────────────────

export interface FinancialRatios {
  currentRatio: number | null;
  quickRatio: number | null;
  grossMargin: number | null;
  netMargin: number | null;
  debtToEquity: number | null;
  returnOnEquity: number | null;
}

export function financialRatios(fp: FinancialPosition, is: IncomeStatement): FinancialRatios {
  const inventory = sum(fp.currentAssets.filter((l) => l.label === SUBTYPE_LABELS.INVENTORY).map((l) => l.amount));
  return {
    currentRatio: ratio(fp.totalCurrentAssets, fp.totalCurrentLiabilities),
    quickRatio: ratio(fp.totalCurrentAssets - inventory, fp.totalCurrentLiabilities),
    grossMargin: ratio(is.grossProfit, is.totalRevenue),
    netMargin: ratio(is.profitForPeriod, is.totalRevenue),
    debtToEquity: ratio(fp.totalLiabilities, fp.totalEquity),
    returnOnEquity: ratio(is.profitForPeriod, fp.totalEquity),
  };
}
