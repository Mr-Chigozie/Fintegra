import { describe, expect, it } from "vitest";
import { inflateRawSync } from "node:zlib";
import type { LedgerAccount, NetBalances } from "../accounting/types";
import { coverage, evaluateStatement, parseFormula, parseSelection, matches, statementTable, validateDefinition, evalFormula, type StatementDefinition } from "./layout";
import { STATEMENT_TEMPLATES } from "./templates";
import { crc32, toXlsx, zip } from "./xlsx";
import { toCsv } from "./table";
import { computePay, computePayFull, DEFAULT_PAYROLL_POLICY, NO_ITEMS } from "../finance/payroll";
import { maturityBucket, rateToScaled, revaluation, simpleInterest, translate } from "../finance/treasury";
import { sign, verifySignature } from "../services/webhooks";

const A = (id: string, code: string, type: LedgerAccount["type"], subtype: LedgerAccount["subtype"]): LedgerAccount => ({ id, code, name: `Acct ${code}`, type, subtype });
const accounts = [
  A("rev", "4000", "INCOME", "REVENUE"), A("svc", "4010", "INCOME", "REVENUE"), A("int", "4100", "INCOME", "OTHER_INCOME"),
  A("cos", "5000", "EXPENSE", "COST_OF_SALES"), A("sal", "6000", "EXPENSE", "OPERATING_EXPENSE"), A("rent", "6100", "EXPENSE", "OPERATING_EXPENSE"),
  A("bank", "1020", "ASSET", "CASH_AND_BANK"), A("cap", "3000", "EQUITY", "SHARE_CAPITAL"),
];

describe("account selection", () => {
  it("handles codes, ranges, prefixes, types, subtypes and exclusions", () => {
    const pick = (s: string) => accounts.filter((a) => matches(parseSelection(s), a)).map((a) => a.code);
    expect(pick("4000-4099")).toEqual(["4000", "4010"]);
    expect(pick("6*")).toEqual(["6000", "6100"]);
    expect(pick("type:INCOME !4100")).toEqual(["4000", "4010"]);
    expect(pick("subtype:REVENUE, 5000")).toEqual(["4000", "4010", "5000"]);
    expect(pick("all !type:EXPENSE !type:INCOME")).toEqual(["1020", "3000"]);
    expect(() => parseSelection("type:FOO")).toThrow(/Unknown account type/);
  });
});

describe("formulas", () => {
  it("adds, subtracts and scales by constants", () => {
    const vals: Record<string, bigint> = { a: 100_00n, b: 30_00n };
    expect(evalFormula(parseFormula("a - b"), (k) => vals[k])).toBe(70_00n);
    expect(evalFormula(parseFormula("-(a + b) + a"), (k) => vals[k])).toBe(-30_00n);
    expect(evalFormula(parseFormula("a * 0.3"), (k) => vals[k])).toBe(30_00n);
    expect(evalFormula(parseFormula("a / 3"), (k) => vals[k])).toBe(33_33n);
    expect(() => parseFormula("a * b")).toThrow(/only by a number/);
  });
  it("rejects references to rows below", () => {
    const def: StatementDefinition = { basis: "PERIOD", columns: [{ label: "A", measure: "ACTUAL" }], rows: [{ id: "x", type: "formula", label: "X", formula: "y" }, { id: "y", type: "accounts", label: "Y", select: "4000" }] };
    expect(validateDefinition(def).join(" ")).toMatch(/row above/);
  });
});

describe("statement evaluation", () => {
  const actual: NetBalances = new Map([["rev", -1000_00n], ["svc", -500_00n], ["cos", 600_00n], ["sal", 300_00n], ["rent", 100_00n], ["int", -50_00n]]);
  const prior: NetBalances = new Map([["rev", -800_00n], ["cos", 400_00n], ["sal", 250_00n]]);
  const budget: NetBalances = new Map([["rev", -1200_00n], ["svc", -300_00n], ["cos", 700_00n], ["sal", 300_00n], ["rent", 120_00n]]);
  const source = (m: string) => (m === "ACTUAL" ? actual : m === "PRIOR" ? prior : budget);

  it("runs the IFRS profit or loss template and agrees with a hand calculation", () => {
    const def = STATEMENT_TEMPLATES.find((t) => t.code === "PL-IFRS")!.definition;
    expect(validateDefinition(def)).toEqual([]);
    const ev = evaluateStatement(def, accounts, source);
    const byId = Object.fromEntries(ev.filter((e) => e.row.id).map((e) => [e.row.id, e.values]));
    expect(byId.revenue).toEqual([1500_00n, 800_00n]);
    expect(byId.gross).toEqual([900_00n, 400_00n]);
    expect(byId.profit).toEqual([550_00n, 150_00n]); // 1500 - 600 + 50 - 400
    const t = statementTable(def, ev, "P&L", []);
    expect(t.rows.find((r) => r.cells[0] === "Revenue")?.cells[1]).toBe(1500_00n);
  });

  it("computes budget variance and utilisation", () => {
    const def = STATEMENT_TEMPLATES.find((t) => t.code === "IE-BUDGET")!.definition;
    const ev = evaluateStatement(def, accounts, source);
    const income = ev.find((e) => e.row.id === "income")!.values;
    expect(income[0]).toBe(1550_00n); // actual income incl. interest
    expect(income[1]).toBe(1500_00n);
    expect(income[2]).toBe(50_00n);
    expect(income[3]).toBeCloseTo(1550 / 1500, 4);
    const surplus = ev.find((e) => e.row.id === "surplus")!.values;
    expect(surplus[0]).toBe(1550_00n - 1000_00n);
  });

  it("reports income or expense accounts no row picks up", () => {
    const def: StatementDefinition = { basis: "PERIOD", columns: [{ label: "A", measure: "ACTUAL" }], rows: [{ id: "r", type: "accounts", label: "Revenue", select: "subtype:REVENUE", sign: -1 }, { id: "r2", type: "accounts", label: "Again", select: "4000" }] };
    const c = coverage(def, accounts, actual);
    expect(c.missing.map((a) => a.code)).toEqual(["4100", "5000", "6000", "6100"]);
    expect(c.doubled.map((a) => a.code)).toEqual(["4000"]);
  });

  it("does not allow budget columns on a balance-sheet layout", () => {
    expect(validateDefinition({ basis: "BALANCE", columns: [{ label: "B", measure: "BUDGET" }], rows: [] }).join()).toMatch(/period statements only/);
  });
});

describe("Excel and CSV output", () => {
  it("writes a valid zip whose entries inflate back with matching CRC", () => {
    const buf = zip([["a.txt", "hello"], ["b/c.xml", "<x/>"]]);
    // walk local headers
    let off = 0; const names: string[] = [];
    while (buf.readUInt32LE(off) === 0x04034b50) {
      const comp = buf.readUInt32LE(off + 18), nlen = buf.readUInt16LE(off + 26), crc = buf.readUInt32LE(off + 14);
      const name = buf.subarray(off + 30, off + 30 + nlen).toString();
      const data = inflateRawSync(buf.subarray(off + 30 + nlen, off + 30 + nlen + comp));
      expect(crc32(data)).toBe(crc);
      names.push(name);
      off += 30 + nlen + comp;
    }
    expect(names).toEqual(["a.txt", "b/c.xml"]);
    expect(buf.readUInt32LE(buf.length - 22)).toBe(0x06054b50);
  });
  it("puts money in as exact numbers and escapes text", () => {
    const x = toXlsx({ title: "T", columns: [{ label: "Name", kind: "text" }, { label: "Amt", kind: "money" }], rows: [{ cells: ["A & <B>", 12345678901234_56n] }] }, { company: "Co" });
    let off = 0, sheet = "";
    while (x.readUInt32LE(off) === 0x04034b50) {
      const comp = x.readUInt32LE(off + 18), nlen = x.readUInt16LE(off + 26);
      const name = x.subarray(off + 30, off + 30 + nlen).toString();
      if (name === "xl/worksheets/sheet1.xml") sheet = inflateRawSync(x.subarray(off + 30 + nlen, off + 30 + nlen + comp)).toString();
      off += 30 + nlen + comp;
    }
    expect(sheet).toContain("<v>12345678901234.56</v>");
    expect(sheet).toContain("A &amp; &lt;B&gt;");
  });
  it("neutralises formula injection in CSV", () => {
    const csv = toCsv({ title: "T", columns: [{ label: "x", kind: "text" }], rows: [{ cells: ["=HYPERLINK(1)"] }] }, { company: "C" });
    expect(csv).toContain(`"'=HYPERLINK(1)"`);
  });
});

describe("payroll one-offs and deductions", () => {
  const base = { basic: 300_000_00n, housing: 100_000_00n, transport: 50_000_00n, other: 0n, annualRent: 0n, nhfMember: false };
  it("is unchanged without items", () => {
    expect(computePayFull(base, NO_ITEMS, DEFAULT_PAYROLL_POLICY).paye).toBe(computePay(base, DEFAULT_PAYROLL_POLICY).paye);
  });
  it("taxes a bonus at the marginal rate, not annualised", () => {
    const plain = computePay(base, DEFAULT_PAYROLL_POLICY);
    const withBonus = computePayFull(base, { ...NO_ITEMS, oneOff: [{ amount: 100_000_00n, taxable: true, pensionable: false }] }, DEFAULT_PAYROLL_POLICY);
    // annual taxable 4,968,000 sits in the 18% band, so the bonus costs 18% tax
    expect(withBonus.oneOffTax).toBe(18_000_00n);
    expect(withBonus.paye).toBe(plain.paye + 18_000_00n);
    expect(withBonus.gross).toBe(plain.gross + 100_000_00n);
  });
  it("deducts loans and deductions after tax", () => {
    const r = computePayFull(base, { ...NO_ITEMS, deductions: [5_000_00n], loans: [20_000_00n] }, DEFAULT_PAYROLL_POLICY);
    const plain = computePay(base, DEFAULT_PAYROLL_POLICY);
    expect(r.paye).toBe(plain.paye);
    expect(r.net).toBe(plain.net - 25_000_00n);
  });
  it("adds pensionable taxable allowances to pension and tax", () => {
    const r = computePayFull(base, { ...NO_ITEMS, earnings: [{ amount: 50_000_00n, taxable: true, pensionable: true }] }, DEFAULT_PAYROLL_POLICY);
    expect(r.pensionEmployee).toBe(40_000_00n); // 8% of 500,000
    expect(r.gross).toBe(500_000_00n);
  });
});

describe("treasury", () => {
  it("computes simple interest on ACT/365 and ACT/360", () => {
    expect(simpleInterest(10_000_000_00n, 1500, 91)).toBe(373_972_60n);
    expect(simpleInterest(10_000_000_00n, 1200, 30, 360)).toBe(100_000_00n);
  });
  it("translates and revalues monetary balances", () => {
    const r1500 = rateToScaled("1500.25");
    expect(translate(1000_00n, r1500)).toBe(1_500_250_00n);
    const rv = revaluation([
      { accountId: "usdBank", foreignNet: 1000_00n, rateScaled: r1500, ledgerNet: 1_450_000_00n },
      { accountId: "usdLoan", foreignNet: -2000_00n, rateScaled: r1500, ledgerNet: -2_900_000_00n },
    ]);
    expect(rv.gains).toBe(50_250_00n);
    expect(rv.losses).toBe(100_500_00n);
  });
  it("buckets maturities", () => {
    const asAt = new Date("2026-01-01T00:00:00Z");
    expect(maturityBucket(new Date("2025-12-31T00:00:00Z"), asAt)).toBe(0);
    expect(maturityBucket(new Date("2026-03-01T00:00:00Z"), asAt)).toBe(2);
    expect(maturityBucket(new Date("2028-01-01T00:00:00Z"), asAt)).toBe(5);
  });
});

describe("webhook signatures", () => {
  it("verifies its own signature and rejects tampering", () => {
    const body = JSON.stringify({ event: "journal.posted" });
    const h = sign("whsec_test", body);
    expect(verifySignature("whsec_test", body, h)).toBe(true);
    expect(verifySignature("whsec_test", body + " ", h)).toBe(false);
    expect(verifySignature("other", body, h)).toBe(false);
  });
});
