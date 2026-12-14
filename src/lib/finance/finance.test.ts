import { describe, expect, it } from "vitest";
import { toMinor as m } from "../accounting/money";
import { validateJournalLines } from "../accounting/journal";
import {
  ageing, applyBp, approvalBlocker, autoMatch, chainFor, checkBudget, csvRecords, documentJournalLines, nextApprovalLevel,
  parseCsv, percentToBp, phasedBudget, priceLines, requiredLevels, settlementJournalLines, validateAllocations, weeklyForecast,
} from "./calc";
import { annualTax, computePay, DEFAULT_PAYROLL_POLICY } from "./payroll";

const d = (s: string) => new Date(`${s}T00:00:00Z`);

describe("documents", () => {
  const priced = priceLines([
    { accountId: "4000", description: "Energy", quantity: "2.5", unitPrice: "1000", taxRateBp: 750 },
    { accountId: "4010", description: "Service", quantity: "1", unitPrice: "333.33", taxRateBp: 0 },
  ]);
  it("prices lines with VAT in minor units", () => {
    expect(priced.subtotal).toBe(m("2833.33"));
    expect(priced.taxAmount).toBe(m("187.50"));
    expect(priced.total).toBe(m("3020.83"));
  });
  it("builds balanced invoice and bill journals", () => {
    const inv = documentJournalLines("INVOICE", priced, { control: "1100", tax: "2200" }, "Cust");
    expect(validateJournalLines(inv).ok).toBe(true);
    expect(inv[0]).toMatchObject({ accountId: "1100", debit: m("3020.83") });
    const bill = documentJournalLines("BILL", priced, { control: "2000", tax: "1140" }, "Supp");
    expect(validateJournalLines(bill).ok).toBe(true);
    expect(bill[0]).toMatchObject({ accountId: "2000", credit: m("3020.83") });
  });
  it("builds balanced settlements with withholding tax", () => {
    const pay = settlementJournalLines("PAYMENT", m("1000"), m("50"), { bank: "1020", control: "2000", wht: "2210" }, "x");
    expect(validateJournalLines(pay).ok).toBe(true);
    expect(pay.find((l) => l.accountId === "1020")?.credit).toBe(m("950"));
    const rec = settlementJournalLines("RECEIPT", m("1000"), 0n, { bank: "1020", control: "1100", wht: "1130" }, "x");
    expect(validateJournalLines(rec).ok).toBe(true);
    expect(() => settlementJournalLines("PAYMENT", m("10"), m("10"), { bank: "a", control: "b", wht: "c" }, "x")).toThrow();
  });
  it("rejects over-allocation", () => {
    expect(validateAllocations([{ documentId: "a", amount: m("10"), outstanding: m("10") }])).toBe(m("10"));
    expect(() => validateAllocations([{ documentId: "a", amount: m("11"), outstanding: m("10") }])).toThrow();
    expect(() => validateAllocations([{ documentId: "a", amount: 0n, outstanding: m("10") }])).toThrow();
  });
  it("parses percentages", () => {
    expect(percentToBp("7.5")).toBe(750);
    expect(applyBp(m("100"), 750)).toBe(m("7.5"));
    expect(() => percentToBp("101")).toThrow();
  });
});

describe("approval matrix", () => {
  const rules = [
    { id: "a", level: 1, minAmount: 0n, roleId: "manager" },
    { id: "b", level: 1, minAmount: m("1000000"), roleId: "director" },
    { id: "c", level: 2, minAmount: m("5000000"), roleId: "md" },
  ];
  it("escalates by amount", () => {
    expect(requiredLevels(rules, m("500")).map((r) => r.roleId)).toEqual(["manager"]);
    expect(requiredLevels(rules, m("2000000")).map((r) => r.roleId)).toEqual(["director"]);
    expect(requiredLevels(rules, m("9000000")).map((r) => r.roleId)).toEqual(["director", "md"]);
  });
  it("advances level by level and enforces segregation", () => {
    const req = requiredLevels(rules, m("9000000"));
    expect(nextApprovalLevel(req, [])?.level).toBe(1);
    expect(nextApprovalLevel(req, [{ level: 1, userId: "u1", decision: "APPROVED" }])?.level).toBe(2);
    expect(nextApprovalLevel(req, [{ level: 1, userId: "u1", decision: "APPROVED" }, { level: 2, userId: "u2", decision: "APPROVED" }])).toBeNull();
    expect(approvalBlocker(req[0], { id: "u1", roleId: "director" }, ["u1"], [])).toMatch(/Segregation/);
    expect(approvalBlocker(req[0], { id: "u2", roleId: "manager" }, ["u1"], [])).toMatch(/different role/);
    expect(approvalBlocker(req[0], { id: "u2", roleId: "director" }, ["u1"], [])).toBeNull();
  });
});

describe("budget control", () => {
  const line = { key: "6000", label: "Salaries", budget: m("1000"), actual: m("600"), committed: m("300") };
  it("blocks or warns when spend exceeds what is available", () => {
    expect(checkBudget("BLOCK", [{ ...line, amount: m("100") }]).blocked).toBe(false);
    expect(checkBudget("BLOCK", [{ ...line, amount: m("101") }]).blocked).toBe(true);
    const w = checkBudget("WARN", [{ ...line, amount: m("60") }, { ...line, amount: m("60") }]);
    expect(w.blocked).toBe(false);
    expect(w.messages).toHaveLength(1);
    expect(checkBudget("BLOCK", [{ ...line, budget: null, amount: 1n }]).messages[0]).toMatch(/no budget/);
    expect(checkBudget("NONE", [{ ...line, amount: m("99999") }]).blocked).toBe(false);
  });
  it("phases evenly", () => {
    expect(phasedBudget(m("1200"), 3)).toBe(m("300"));
    expect(phasedBudget(m("1200"), 20)).toBe(m("1200"));
  });
});

describe("treasury", () => {
  it("ages balances", () => {
    const b = ageing([
      { dueDate: d("2026-03-01"), outstanding: 1n },
      { dueDate: d("2026-02-15"), outstanding: 2n },
      { dueDate: d("2025-10-01"), outstanding: 4n },
    ], d("2026-03-01"));
    expect(b).toEqual([1n, 2n, 0n, 0n, 4n]);
  });
  it("matches statement lines to ledger lines once each, nearest date first", () => {
    const pairs = autoMatch(
      [{ id: "s1", date: d("2026-01-09"), amount: m("100") }, { id: "s2", date: d("2026-01-11"), amount: m("100") }, { id: "s3", date: d("2026-01-11"), amount: m("-5") }],
      [{ id: "l1", date: d("2026-01-11"), amount: m("100") }, { id: "l2", date: d("2026-01-09"), amount: m("100") }, { id: "l3", date: d("2026-03-01"), amount: m("-5") }],
    );
    expect(pairs).toEqual([["s1", "l2"], ["s2", "l1"]]);
  });
  it("forecasts weekly with overdue flows in week one", () => {
    const w = weeklyForecast(m("100"), [
      { date: d("2025-12-01"), amount: m("50") },
      { date: d("2026-01-09"), amount: m("-30") },
    ], d("2026-01-01"), 3);
    expect(w[0].inflow).toBe(m("50"));
    expect(w[1].outflow).toBe(m("30"));
    expect(w[2].closing).toBe(m("120"));
  });
});

describe("csv", () => {
  it("parses quotes, commas and CRLF", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n\n')).toEqual([["a", "b"], ["x, y", 'say "hi"']]);
    expect(csvRecords("Account Code,Debit\n1020,5")).toEqual([{ account_code: "1020", debit: "5" }]);
  });
});

describe("payroll", () => {
  it("applies progressive bands", () => {
    expect(annualTax(m("800000"), DEFAULT_PAYROLL_POLICY.bands)).toBe(0n);
    expect(annualTax(m("3000000"), DEFAULT_PAYROLL_POLICY.bands)).toBe(m("330000"));
    // 0 + 330,000 + 1,620,000 + 2,730,000 + 5,750,000 + 25% × 10,000,000
    expect(annualTax(m("60000000"), DEFAULT_PAYROLL_POLICY.bands)).toBe(m("12930000"));
  });
  it("computes a payslip that reconciles", () => {
    const p = computePay({ basic: m("300000"), housing: m("100000"), transport: m("50000"), other: m("50000"), annualRent: m("1200000"), nhfMember: true }, DEFAULT_PAYROLL_POLICY);
    expect(p.gross).toBe(m("500000"));
    expect(p.pensionEmployee).toBe(m("36000"));
    expect(p.pensionEmployer).toBe(m("45000"));
    expect(p.nhf).toBe(m("7500"));
    expect(p.rentRelief).toBe(m("240000"));
    expect(p.annualTaxable).toBe(m("5238000"));
    expect(p.net).toBe(p.gross - p.pensionEmployee - p.nhf - p.paye);
    expect(p.paye).toBe((p.annualTax + 6n) / 12n);
  });
  it("exempts income below the first band", () => {
    const p = computePay({ basic: m("60000"), housing: 0n, transport: 0n, other: 0n, annualRent: 0n, nhfMember: false }, DEFAULT_PAYROLL_POLICY);
    expect(p.paye).toBe(0n);
  });
});

// ─────────────────────────── department chains and named approvers ───────────────────────────

describe("department approval chains", () => {
  const r = (id: string, level: number, min: bigint, roleId: string, departmentId: string | null = null, approverUserId: string | null = null) =>
    ({ id, level, minAmount: min, roleId, departmentId, approverUserId });
  const rules = [r("c1", 1, 0n, "approver"), r("c2", 2, 100_000_00n, "cfo"), r("o1", 1, 0n, "opsmgr", "OPS"), r("o2", 2, 0n, "cfo", "OPS", "u-cfo")];

  it("uses the company-wide chain when the department has none", () => {
    const c = chainFor(rules, ["FIN"]);
    expect(c.departmentId).toBeNull();
    expect(c.rules.map((x) => x.id)).toEqual(["c1", "c2"]);
  });
  it("uses the department's own chain instead of the company one", () => {
    const c = chainFor(rules, ["OPS"]);
    expect(c.departmentId).toBe("OPS");
    expect(requiredLevels(c.rules, 5_000_00n).map((x) => x.id)).toEqual(["o1", "o2"]);
  });
  it("a sub-department inherits its parent's chain", () => {
    expect(chainFor(rules, ["OPS-PLANT", "OPS"]).departmentId).toBe("OPS");
  });
  it("items with no department use the company chain", () => {
    expect(chainFor(rules, []).rules.map((x) => x.id)).toEqual(["c1", "c2"]);
  });
  it("a named approver level blocks others holding the same role", () => {
    const lvl = r("o2", 2, 0n, "cfo", "OPS", "u-cfo");
    expect(approvalBlocker(lvl, { id: "u-other", roleId: "cfo" }, [], [])).toMatch(/named approver/);
    expect(approvalBlocker(lvl, { id: "u-cfo", roleId: "cfo" }, [], [])).toBeNull();
  });
});
