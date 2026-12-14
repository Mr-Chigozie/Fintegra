/**
 * Data import and migration from CSV: chart of accounts, opening balances,
 * customers, suppliers and employees. Imports are all-or-nothing: a bad row
 * rejects the whole file with its row number.
 */
import { db } from "../db";
import { toDecimalString, toMinor } from "../accounting/money";
import { csvRecords } from "../finance/calc";
import { SUBTYPES_BY_TYPE, type AccountSubtype, type AccountType } from "../accounting/types";
import { UserError } from "../errors";
import { auditTenant } from "../audit";
import { saveDraft, type Actor } from "./ledger";

export const IMPORT_TEMPLATES = {
  accounts: { label: "Chart of accounts", header: "code,name,type,subtype,parent_code", example: "6400,Generator Diesel,EXPENSE,OPERATING_EXPENSE," },
  opening: { label: "Opening balances (creates a draft journal)", header: "account_code,debit,credit,department_code", example: "1020,25000000,,\n3000,,25000000," },
  customers: { label: "Customers", header: "code,name,email,phone,tin,address,payment_terms_days", example: "DISCO01,Abuja Electricity Distribution Plc,ar@example.com,,,Abuja,30" },
  suppliers: { label: "Suppliers", header: "code,name,email,phone,tin,address,payment_terms_days,bank_name,bank_account_no", example: "GENCO01,Sample Generation Company,ap@example.com,,,Lagos,30,," },
  employees: { label: "Employees", header: "staff_no,name,email,department_code,basic,housing,transport,other_allowances,annual_rent,pension_pin,tax_id,nhf_member,bank_name,bank_account_no", example: "E001,Ada Obi,ada@example.com,FIN,450000,150000,60000,40000,1800000,PEN100,TIN100,yes,," },
} as const;
export type ImportKind = keyof typeof IMPORT_TEMPLATES;

const need = (r: Record<string, string>, k: string, row: number) => {
  const v = (r[k] ?? "").trim();
  if (!v) throw new UserError(`Row ${row}: ${k} is required.`);
  return v;
};
const amount = (v: string, row: number, label: string) => {
  try { return toMinor(v || "0"); } catch { throw new UserError(`Row ${row}: invalid ${label}.`); }
};

export async function runImport(actor: Actor, kind: ImportKind, csv: string, opts: { date?: string } = {}): Promise<string> {
  const recs = csvRecords(csv);
  if (!recs.length) throw new UserError(`Paste CSV with the header row: ${IMPORT_TEMPLATES[kind].header}`);
  const tenantId = actor.tenantId;
  let summary = "";

  if (kind === "accounts") {
    const existing = new Map((await db.account.findMany({ where: { tenantId } })).map((a) => [a.code, a]));
    const rows = recs.map((r, i) => {
      const row = i + 2;
      const code = need(r, "code", row), name = need(r, "name", row);
      const type = need(r, "type", row).toUpperCase() as AccountType;
      const subtype = need(r, "subtype", row).toUpperCase() as AccountSubtype;
      if (!SUBTYPES_BY_TYPE[type]?.includes(subtype)) throw new UserError(`Row ${row}: ${subtype} is not a valid classification for ${type}.`);
      if (!/^[0-9A-Za-z.-]{2,20}$/.test(code)) throw new UserError(`Row ${row}: invalid account code.`);
      return { code, name, type, subtype, parent: r.parent_code?.trim() || null };
    });
    const fresh = rows.filter((r) => !existing.has(r.code));
    await db.$transaction(async (tx) => {
      await tx.account.createMany({ data: fresh.map((r) => ({ tenantId, code: r.code, name: r.name, type: r.type, subtype: r.subtype })) });
      const all = new Map((await tx.account.findMany({ where: { tenantId } })).map((a) => [a.code, a.id]));
      for (const r of fresh.filter((x) => x.parent)) {
        const pid = all.get(r.parent!);
        if (!pid) throw new UserError(`Parent account ${r.parent} for ${r.code} does not exist.`);
        await tx.account.update({ where: { id: all.get(r.code)! }, data: { parentId: pid } });
        await tx.account.update({ where: { id: pid }, data: { isPostable: false } });
      }
    });
    summary = `${fresh.length} account(s) created, ${rows.length - fresh.length} already existed and were left unchanged.`;
  }

  if (kind === "opening") {
    if (!opts.date) throw new UserError("Enter the opening balance date.");
    const accts = new Map((await db.account.findMany({ where: { tenantId } })).map((a) => [a.code, a]));
    const depts = new Map((await db.department.findMany({ where: { tenantId } })).map((d) => [d.code, d.id]));
    let net = 0n;
    const lines = recs.map((r, i) => {
      const row = i + 2;
      const a = accts.get(need(r, "account_code", row));
      if (!a) throw new UserError(`Row ${row}: unknown account ${r.account_code}.`);
      const debit = amount(r.debit, row, "debit"), credit = amount(r.credit, row, "credit");
      net += debit - credit;
      const dept = r.department_code ? depts.get(r.department_code.toUpperCase()) : undefined;
      if (r.department_code && !dept) throw new UserError(`Row ${row}: unknown department ${r.department_code}.`);
      return { accountId: a.id, debit: toDecimalString(debit), credit: toDecimalString(credit), departmentId: dept, description: "Opening balance" };
    });
    if (net !== 0n) {
      const obe = accts.get("3900");
      if (!obe) throw new UserError(`Balances differ by ${toDecimalString(net)} and there is no Opening Balance Equity account (3900) to absorb it.`);
      lines.push({ accountId: obe.id, debit: net < 0n ? toDecimalString(-net) : "0", credit: net > 0n ? toDecimalString(net) : "0", departmentId: undefined, description: "Opening balance difference" });
    }
    const id = await saveDraft(actor, { date: opts.date, description: "Opening balances (imported)", source: "OPENING_BALANCE", reference: "MIGRATION", lines });
    summary = `Draft opening-balance journal created with ${lines.length} lines${net !== 0n ? " (difference taken to Opening Balance Equity)" : ""}. Review and post it: /app/journals/${id}`;
  }

  if (kind === "customers" || kind === "suppliers") {
    const pk = kind === "customers" ? "CUSTOMER" : "SUPPLIER";
    const existing = new Set((await db.party.findMany({ where: { tenantId, kind: pk } })).map((p) => p.code));
    const rows = recs.map((r, i) => {
      const row = i + 2;
      const terms = Number(r.payment_terms_days || 30);
      if (!Number.isInteger(terms) || terms < 0 || terms > 365) throw new UserError(`Row ${row}: payment_terms_days must be 0–365.`);
      return {
        tenantId, kind: pk as "CUSTOMER", code: need(r, "code", row).toUpperCase(), name: need(r, "name", row),
        email: r.email || null, phone: r.phone || null, tin: r.tin || null, address: r.address || null, paymentTermsDays: terms,
        bankName: r.bank_name || null, bankAccountNo: r.bank_account_no || null,
      };
    }).filter((r) => !existing.has(r.code));
    await db.party.createMany({ data: rows });
    summary = `${rows.length} ${kind} created, ${recs.length - rows.length} already existed.`;
  }

  if (kind === "employees") {
    const existing = new Set((await db.employee.findMany({ where: { tenantId } })).map((e) => e.staffNo));
    const depts = new Map((await db.department.findMany({ where: { tenantId } })).map((d) => [d.code, d.id]));
    const rows = recs.map((r, i) => {
      const row = i + 2;
      const basic = amount(r.basic, row, "basic");
      if (basic <= 0n) throw new UserError(`Row ${row}: basic must be greater than zero.`);
      const dept = r.department_code ? depts.get(r.department_code.toUpperCase()) : null;
      if (r.department_code && !dept) throw new UserError(`Row ${row}: unknown department ${r.department_code}.`);
      return {
        tenantId, staffNo: need(r, "staff_no", row).toUpperCase(), name: need(r, "name", row), email: r.email || null, departmentId: dept ?? null,
        basic: toDecimalString(basic), housing: toDecimalString(amount(r.housing, row, "housing")), transport: toDecimalString(amount(r.transport, row, "transport")),
        otherAllowances: toDecimalString(amount(r.other_allowances, row, "other_allowances")), annualRent: toDecimalString(amount(r.annual_rent, row, "annual_rent")),
        pensionPin: r.pension_pin || null, taxId: r.tax_id || null, nhfMember: /^(y|yes|true|1)$/i.test(r.nhf_member ?? ""),
        bankName: r.bank_name || null, bankAccountNo: r.bank_account_no || null,
      };
    }).filter((r) => !existing.has(r.staffNo));
    await db.employee.createMany({ data: rows });
    summary = `${rows.length} employee(s) created, ${recs.length - rows.length} already existed.`;
  }

  await auditTenant({ ...actor, action: `import.${kind}`, details: { rows: recs.length, summary } });
  return summary;
}
