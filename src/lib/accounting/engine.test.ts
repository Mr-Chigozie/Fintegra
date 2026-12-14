import { describe, expect, it } from "vitest";
import { formatMoney, toDecimalString, toMinor } from "./money";
import { buildClosingLines, buildReversalLines, netByAccount, validateJournalLines } from "./journal";
import {
  cashFlowStatement, changesInEquity, financialPosition, financialRatios, incomeStatement, trialBalance,
} from "./statements";
import { DEFAULT_CHART_OF_ACCOUNTS } from "./default-coa";
import type { EntryLine, LedgerAccount } from "./types";
import { SUBTYPES_BY_TYPE } from "./types";
import { accessFor, addCycle } from "../subscription";

const accounts: LedgerAccount[] = DEFAULT_CHART_OF_ACCOUNTS.map((r) => ({ id: r.code, ...r }));
const L = (accountId: string, debit: string | number, credit: string | number): EntryLine => ({
  accountId, debit: toMinor(debit), credit: toMinor(credit),
});

describe("money", () => {
  it("parses and formats without floating point error", () => {
    expect(toMinor("500,000")).toBe(50_000_000n);
    expect(toMinor("0.1") + toMinor("0.2")).toBe(toMinor("0.3"));
    expect(toDecimalString(toMinor("-1234.5"))).toBe("-1234.50");
    expect(formatMoney(toMinor("1234567.8"), "NGN")).toBe("₦1,234,567.80");
    expect(formatMoney(toMinor("-50"), "NGN")).toBe("(₦50.00)");
  });
  it("rejects more than 2 decimal places and garbage", () => {
    expect(() => toMinor("1.234")).toThrow();
    expect(() => toMinor("abc")).toThrow();
  });
});

describe("journal validation", () => {
  it("accepts the ₦500,000 office equipment purchase", () => {
    const v = validateJournalLines([L("1530", "500000", 0), L("1020", 0, "500000")]);
    expect(v.ok).toBe(true);
    expect(v.totalDebit).toBe(v.totalCredit);
  });
  it("rejects unbalanced, one-line, two-sided, negative and zero entries", () => {
    expect(validateJournalLines([L("1530", 500000, 0), L("1020", 0, 400000)]).ok).toBe(false);
    expect(validateJournalLines([L("1530", 100, 0)]).ok).toBe(false);
    expect(validateJournalLines([L("1530", 100, 100), L("1020", 0, 0)]).ok).toBe(false);
    expect(validateJournalLines([L("1530", -100, 0), L("1020", -100, 0)]).ok).toBe(false);
    expect(validateJournalLines([L("1530", 0, 0), L("1020", 0, 0)]).ok).toBe(false);
  });
  it("reversal is equal and opposite, and nets the ledger to nil", () => {
    const orig = [L("1530", 500000, 0), L("1020", 0, 500000)];
    const rev = buildReversalLines(orig);
    expect(validateJournalLines(rev).ok).toBe(true);
    const net = netByAccount([...orig, ...rev]);
    expect([...net.values()].every((v) => v === 0n)).toBe(true);
  });
});

describe("chart of accounts template", () => {
  it("has unique codes and valid type/subtype pairs", () => {
    const codes = DEFAULT_CHART_OF_ACCOUNTS.map((a) => a.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const a of DEFAULT_CHART_OF_ACCOUNTS) expect(SUBTYPES_BY_TYPE[a.type]).toContain(a.subtype);
  });
});

describe("full accounting cycle", () => {
  // Year 1 transactions
  const year1: EntryLine[][] = [
    [L("1020", 10_000_000, 0), L("3000", 0, 10_000_000)], // share capital
    [L("1020", 5_000_000, 0), L("2500", 0, 5_000_000)], // bank loan
    [L("1530", 500_000, 0), L("1020", 0, 500_000)], // office equipment
    [L("1520", 4_000_000, 0), L("1020", 0, 4_000_000)], // vehicle
    [L("1200", 3_000_000, 0), L("2000", 0, 3_000_000)], // inventory on credit
    [L("1100", 6_450_000, 0), L("4000", 0, 6_000_000), L("2200", 0, 450_000)], // credit sale + VAT 7.5%
    [L("5000", 2_400_000, 0), L("1200", 0, 2_400_000)], // cost of goods sold
    [L("1020", 4_000_000, 0), L("1100", 0, 4_000_000)], // receipt from customers
    [L("2000", 0 + 2_000_000, 0), L("1020", 0, 2_000_000)], // pay suppliers
    [L("6000", 1_200_000, 0), L("1020", 0, 1_200_000)], // salaries
    [L("6100", 1_200_000, 0), L("1300", 0, 0 + 0), L("1020", 0, 1_200_000)].filter((l) => l.debit + l.credit > 0n), // rent
    [L("1300", 300_000, 0), L("6100", 0, 300_000)], // prepayment adjustment
    [L("6110", 150_000, 0), L("2100", 0, 150_000)], // accrual
    [L("6300", 900_000, 0), L("1620", 0, 800_000), L("1630", 0, 100_000)], // depreciation
    [L("6400", 400_000, 0), L("1020", 0, 400_000)], // interest
    [L("6210", 50_000, 0), L("1110", 0, 50_000)], // ECL provision
    [L("6500", 120_000, 0), L("2240", 0, 120_000)], // income tax
  ];
  const all = year1.flat();
  const balances = netByAccount(all);

  it("every transaction balances", () => {
    for (const e of year1) expect(validateJournalLines(e).errors).toEqual([]);
  });

  it("trial balance balances", () => {
    const tb = trialBalance(accounts, balances);
    expect(tb.balanced).toBe(true);
    expect(tb.totalDebit).toBeGreaterThan(0n);
  });

  it("profit or loss is computed from the ledger", () => {
    const is = incomeStatement(accounts, balances);
    expect(is.totalRevenue).toBe(toMinor(6_000_000));
    expect(is.grossProfit).toBe(toMinor(3_600_000));
    // opex: 1.2m salaries + 0.9m rent net + 0.15m power + 0.9m depreciation + 0.05m ECL
    expect(is.totalOperatingExpenses).toBe(toMinor(3_200_000));
    expect(is.profitBeforeTax).toBe(toMinor(3_600_000 - 3_200_000 - 400_000));
    expect(is.profitForPeriod).toBe(toMinor(-120_000));
  });

  it("statement of financial position balances and includes unappropriated profit", () => {
    const fp = financialPosition(accounts, balances);
    expect(fp.balanced).toBe(true);
    expect(fp.unappropriatedProfit).toBe(toMinor(-120_000));
    expect(fp.totalNonCurrentAssets).toBe(toMinor(4_500_000 - 900_000));
  });

  it("cash flow reconciles to the actual movement in cash", () => {
    const cf = cashFlowStatement(accounts, new Map(), balances);
    expect(cf.reconciles).toBe(true);
    expect(cf.closingCash).toBe(balances.get("1020"));
    expect(cf.netInvesting).toBe(toMinor(-4_500_000));
    expect(cf.netFinancing).toBe(toMinor(15_000_000));
  });

  it("changes in equity closing equals SoFP total equity", () => {
    const ce = changesInEquity(accounts, new Map(), balances);
    expect(ce.total.closing).toBe(financialPosition(accounts, balances).totalEquity);
  });

  it("ratios compute", () => {
    const r = financialRatios(financialPosition(accounts, balances), incomeStatement(accounts, balances));
    expect(r.grossMargin).toBeCloseTo(0.6, 4);
    expect(r.currentRatio).not.toBeNull();
  });

  it("year-end close zeroes P&L accounts and keeps the SoFP unchanged", () => {
    const closing = buildClosingLines(accounts, balances, "3100");
    expect(validateJournalLines(closing).ok).toBe(true);
    const after = netByAccount([...all, ...closing]);
    for (const a of accounts.filter((x) => x.type === "INCOME" || x.type === "EXPENSE")) {
      expect(after.get(a.id) ?? 0n).toBe(0n);
    }
    const before = financialPosition(accounts, balances);
    const fpAfter = financialPosition(accounts, after);
    expect(fpAfter.unappropriatedProfit).toBe(0n);
    expect(fpAfter.totalEquity).toBe(before.totalEquity);
    expect(fpAfter.balanced).toBe(true);

    // Year 2: opening balances carry, period movements exclude closing entry
    const y2 = [[L("1020", 1_000_000, 0), L("4010", 0, 1_000_000)], [L("3100", 200_000, 0), L("1020", 0, 200_000)]];
    const y2Move = netByAccount(y2.flat());
    const cf2 = cashFlowStatement(accounts, after, y2Move);
    expect(cf2.reconciles).toBe(true);
    expect(cf2.openingCash).toBe(balances.get("1020"));
    const ce2 = changesInEquity(accounts, after, y2Move);
    expect(ce2.total.opening).toBe(before.totalEquity);
    expect(ce2.total.closing).toBe(financialPosition(accounts, netByAccount([...all, ...closing, ...y2.flat()])).totalEquity);
  });
});

describe("subscription access", () => {
  const base = { status: "ACTIVE" as const, trialEndsAt: null, currentPeriodEnd: new Date("2026-06-30"), graceDays: 7 };
  it("full during period and grace, read-only after, blocked when suspended", () => {
    expect(accessFor(base, "ACTIVE", new Date("2026-06-15")).level).toBe("FULL");
    expect(accessFor(base, "ACTIVE", new Date("2026-07-05")).level).toBe("FULL");
    expect(accessFor(base, "ACTIVE", new Date("2026-07-08T01:00:00Z")).level).toBe("READ_ONLY");
    expect(accessFor({ ...base, status: "SUSPENDED" }, "ACTIVE").level).toBe("BLOCKED");
    expect(accessFor({ ...base, status: "CANCELLED" }, "ACTIVE", new Date("2026-06-15")).level).toBe("READ_ONLY");
    expect(accessFor(base, "SUSPENDED").level).toBe("BLOCKED");
  });
  it("trial uses trialEndsAt", () => {
    const t = { ...base, status: "TRIAL" as const, trialEndsAt: new Date("2026-01-15") };
    expect(accessFor(t, "ACTIVE", new Date("2026-01-30")).level).toBe("READ_ONLY");
  });
  it("adds billing cycles clamping month ends", () => {
    expect(addCycle(new Date("2026-01-31T00:00:00Z"), "MONTHLY").toISOString().slice(0, 10)).toBe("2026-02-28");
    expect(addCycle(new Date("2026-01-15T00:00:00Z"), "ANNUAL").toISOString().slice(0, 10)).toBe("2027-01-15");
  });
});
