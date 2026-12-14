/**
 * Data import and migration from CSV: chart of accounts, opening balances,
 * customers, suppliers, employees, invoices and bills (as drafts), opening
 * open items and journals. Every file is checked in full before anything is
 * written: a bad row rejects the whole file with its row number. Documents
 * and journals carry an import reference, so re-running a file skips what
 * was already imported.
 */
import { db } from "../db";
import { toDecimalString, toMinor } from "../accounting/money";
import { csvRecords } from "../finance/calc";
import { SUBTYPES_BY_TYPE, type AccountSubtype, type AccountType } from "../accounting/types";
import { UserError } from "../errors";
import { auditTenant } from "../audit";
import { isoDate, parseDate, postJournal, saveDraft, submitForApproval, type Actor } from "./ledger";
import { importOpenItem, saveDocument } from "./subledger";
import { getPolicy } from "../policies";

export const IMPORT_TEMPLATES = {
  accounts: { label: "Chart of accounts", header: "code,name,type,subtype,parent_code", example: "6400,Generator Diesel,EXPENSE,OPERATING_EXPENSE," },
  opening: { label: "Opening balances (creates a draft journal)", header: "account_code,debit,credit,department_code", example: "1020,25000000,,\n3000,,25000000," },
  customers: { label: "Customers", header: "code,name,email,phone,tin,address,payment_terms_days", example: "DISCO01,Abuja Electricity Distribution Plc,ar@example.com,,,Abuja,30" },
  suppliers: { label: "Suppliers", header: "code,name,email,phone,tin,address,payment_terms_days,bank_name,bank_account_no", example: "GENCO01,Sample Generation Company,ap@example.com,,,Lagos,30,," },
  employees: { label: "Employees", header: "staff_no,name,email,department_code,basic,housing,transport,other_allowances,annual_rent,pension_pin,tax_id,nhf_member,bank_name,bank_account_no", example: "E001,Ada Obi,ada@example.com,FIN,450000,150000,60000,40000,1800000,PEN100,TIN100,yes,," },
  invoices: { label: "Invoices (as drafts)", header: "document_ref,customer_code,date,due_date,description,account_code,line_description,quantity,unit_price,vat_percent,department_code", example: "PB-0001,DISCO01,2026-12-01,,December energy,4000,Energy 1200 MWh,1200,85000,7.5,\nPB-0001,DISCO01,2026-12-01,,December energy,4010,Capacity charge,1,2500000,7.5," },
  bills: { label: "Bills (as drafts)", header: "document_ref,supplier_code,date,due_date,description,account_code,line_description,quantity,unit_price,vat_percent,department_code", example: "GN-7781,GENCO01,2026-12-03,,Diesel supply,6110,Diesel 30000 litres,30000,1150,7.5,OPS" },
  open_items: { label: "Opening open items (unpaid invoices and bills at cut-over)", header: "type,document_ref,party_code,date,due_date,amount_outstanding,description,department_code", example: "INVOICE,INV-0912,DISCO01,2026-10-31,2026-11-30,48500000,October energy,\nBILL,GN-0455,GENCO01,2026-11-15,2026-12-15,12750000,Fuel," },
  journals: { label: "Journals", header: "journal_ref,date,description,reference,account_code,debit,credit,line_description,department_code,branch_code", example: "JV-001,2026-12-31,December accruals,ACR-12,6170,1500000,,Audit fee accrual,,\nJV-001,2026-12-31,December accruals,ACR-12,2100,,1500000,Audit fee accrual,," },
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

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dateOf = (v: string, row: number, label: string) => {
  const s = (v ?? "").trim();
  if (!DATE_RE.test(s)) throw new UserError(`Row ${row}: ${label} must be a date as YYYY-MM-DD.`);
  try { return parseDate(s); } catch { throw new UserError(`Row ${row}: ${label} is not a valid date.`); }
};
const vatBp = (v: string, row: number) => {
  const s = (v ?? "").trim().replace(/%$/, "");
  if (!s) return 0;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new UserError(`Row ${row}: vat_percent must be 0–100.`);
  return Math.round(n * 100);
};

/** Groups rows by a reference column, keeping file order and row numbers. */
function groupRows(recs: Record<string, string>[], key: string) {
  const groups = new Map<string, { row: number; r: Record<string, string> }[]>();
  recs.forEach((r, i) => {
    const row = i + 2;
    const k = need(r, key, row);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push({ row, r });
  });
  return groups;
}

/** Every distinct date must fall in an open accounting period. */
async function assertOpenPeriods(tenantId: string, dates: Date[]) {
  const periods = await db.accountingPeriod.findMany({ where: { tenantId } });
  for (const d of new Map(dates.map((x) => [isoDate(x), x])).values()) {
    const p = periods.find((x) => x.startDate <= d && x.endDate >= d);
    if (!p) throw new UserError(`There is no accounting period for ${isoDate(d)}. Create the fiscal year under Periods first.`);
    if (p.status !== "OPEN") throw new UserError(`Period ${p.name} (for ${isoDate(d)}) is ${p.status.toLowerCase()}; reopen it or change the dates.`);
  }
}

export interface ImportOptions { date?: string; mode?: string; canPost?: boolean }

export async function runImport(actor: Actor, kind: ImportKind, csv: string, opts: ImportOptions = {}): Promise<string> {
  const recs = csvRecords(csv);
  if (!recs.length) throw new UserError(`Upload a CSV file or paste rows with the header row: ${IMPORT_TEMPLATES[kind].header}`);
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

  if (kind === "invoices" || kind === "bills") summary = await importDocuments(actor, kind, recs);
  if (kind === "open_items") summary = await importOpenItems(actor, recs, opts.date);
  if (kind === "journals") summary = await importJournals(actor, recs, opts);

  await auditTenant({ ...actor, action: `import.${kind}`, details: { rows: recs.length, summary } });
  return summary;
}

// ─────────────────────────── invoices and bills (drafts) ───────────────────────────

async function importDocuments(actor: Actor, kind: "invoices" | "bills", recs: Record<string, string>[]): Promise<string> {
  const tenantId = actor.tenantId;
  const docKind = kind === "invoices" ? "INVOICE" : "BILL";
  const partyCol = kind === "invoices" ? "customer_code" : "supplier_code";
  const [parties, accounts, depts, done] = await Promise.all([
    db.party.findMany({ where: { tenantId, kind: docKind === "INVOICE" ? "CUSTOMER" : "SUPPLIER" } }),
    db.account.findMany({ where: { tenantId } }),
    db.department.findMany({ where: { tenantId } }),
    db.partyDocument.findMany({ where: { tenantId, externalRef: { startsWith: `import:${docKind}:` } }, select: { externalRef: true } }),
  ]);
  const partyBy = new Map(parties.map((p) => [p.code, p]));
  const acctBy = new Map(accounts.map((a) => [a.code, a]));
  const deptBy = new Map(depts.map((d) => [d.code, d]));
  const imported = new Set(done.map((d) => d.externalRef));

  // Validate every row first.
  const docs = [...groupRows(recs, "document_ref")].map(([ref, rows]) => {
    const first = rows[0];
    const code = need(first.r, partyCol, first.row).toUpperCase();
    const party = partyBy.get(code);
    if (!party) throw new UserError(`Row ${first.row}: unknown ${kind === "invoices" ? "customer" : "supplier"} ${code}. Import them first.`);
    if (!party.active) throw new UserError(`Row ${first.row}: ${code} is inactive.`);
    const date = dateOf(first.r.date, first.row, "date");
    const due = first.r.due_date?.trim() ? dateOf(first.r.due_date, first.row, "due_date") : null;
    if (due && due < date) throw new UserError(`Row ${first.row}: due_date is before date.`);
    const lines = rows.map(({ row, r }) => {
      if ((r[partyCol] ?? "").trim().toUpperCase() !== code || (r.date ?? "").trim() !== first.r.date.trim())
        throw new UserError(`Row ${row}: every line of ${ref} must have the same ${partyCol} and date.`);
      const a = acctBy.get(need(r, "account_code", row));
      if (!a) throw new UserError(`Row ${row}: unknown account ${r.account_code}.`);
      if (!a.isActive || !a.isPostable) throw new UserError(`Row ${row}: account ${a.code} cannot receive postings.`);
      const qty = Number((r.quantity || "1").replace(/,/g, ""));
      if (!Number.isFinite(qty) || qty <= 0) throw new UserError(`Row ${row}: quantity must be greater than zero.`);
      const price = amount(r.unit_price, row, "unit_price");
      if (price <= 0n) throw new UserError(`Row ${row}: unit_price must be greater than zero.`);
      const dc = r.department_code?.trim().toUpperCase();
      const dept = dc ? deptBy.get(dc) : undefined;
      if (dc && !dept) throw new UserError(`Row ${row}: unknown department ${dc}.`);
      return { accountId: a.id, departmentId: dept?.id ?? "", description: r.line_description?.trim() || r.description?.trim() || "-", quantity: String(qty), unitPrice: toDecimalString(price), taxRateBp: vatBp(r.vat_percent, row) };
    });
    return { ref, externalRef: `import:${docKind}:${ref}`, partyId: party.id, date: isoDate(date), dueDate: due ? isoDate(due) : undefined, description: first.r.description?.trim() || ref, lines };
  });

  let created = 0, skipped = 0;
  for (const d of docs) {
    if (imported.has(d.externalRef)) { skipped++; continue; }
    await saveDocument(actor, docKind, { partyId: d.partyId, date: d.date, dueDate: d.dueDate, reference: d.ref, description: d.description, lines: d.lines, externalRef: d.externalRef });
    created++;
  }
  const what = kind === "invoices" ? "invoice" : "bill";
  return `${created} draft ${what}(s) created from ${recs.length} line(s)${skipped ? `; ${skipped} already imported and skipped` : ""}. Review and submit them under ${kind === "invoices" ? "Revenue" : "Expenditure"} → ${kind === "invoices" ? "Invoices" : "Bills"}.`;
}

// ─────────────────────────── opening open items ───────────────────────────

async function importOpenItems(actor: Actor, recs: Record<string, string>[], cutover?: string): Promise<string> {
  const tenantId = actor.tenantId;
  if (!cutover || !DATE_RE.test(cutover)) throw new UserError("Enter the cut-over date (the date of your opening balances).");
  const [parties, accounts, depts, map] = await Promise.all([
    db.party.findMany({ where: { tenantId } }),
    db.account.findMany({ where: { tenantId } }),
    db.department.findMany({ where: { tenantId } }),
    getPolicy(tenantId, "accounts"),
  ]);
  const obe = accounts.find((a) => a.code === "3900" && a.isActive && a.isPostable);
  if (!obe) throw new UserError("Opening open items post against 3900 Opening Balance Equity, which is missing or inactive.");
  for (const role of ["receivables", "payables"] as const)
    if (!accounts.some((a) => a.code === map[role] && a.isActive && a.isPostable)) throw new UserError(`The ${role} account mapping (${map[role]}) is not an active postable account.`);
  await assertOpenPeriods(tenantId, [parseDate(cutover)]);
  const deptBy = new Map(depts.map((d) => [d.code, d]));
  const seen = new Set<string>();
  const items = recs.map((r, i) => {
    const row = i + 2;
    const type = need(r, "type", row).toUpperCase();
    if (type !== "INVOICE" && type !== "BILL") throw new UserError(`Row ${row}: type must be INVOICE or BILL.`);
    const ref = need(r, "document_ref", row);
    const key = `${type}:${ref}`;
    if (seen.has(key)) throw new UserError(`Row ${row}: ${type} ${ref} appears twice. Give one row per document with its outstanding amount.`);
    seen.add(key);
    const code = need(r, "party_code", row).toUpperCase();
    const party = parties.find((p) => p.code === code && p.kind === (type === "INVOICE" ? "CUSTOMER" : "SUPPLIER"));
    if (!party) throw new UserError(`Row ${row}: unknown ${type === "INVOICE" ? "customer" : "supplier"} ${code}. Import them first.`);
    const date = dateOf(r.date, row, "date");
    const due = r.due_date?.trim() ? dateOf(r.due_date, row, "due_date") : new Date(date.getTime() + party.paymentTermsDays * 86_400_000);
    const amt = amount(need(r, "amount_outstanding", row), row, "amount_outstanding");
    if (amt <= 0n) throw new UserError(`Row ${row}: amount_outstanding must be greater than zero.`);
    const dc = r.department_code?.trim().toUpperCase();
    const dept = dc ? deptBy.get(dc) : undefined;
    if (dc && !dept) throw new UserError(`Row ${row}: unknown department ${dc}.`);
    return { type: type as "INVOICE" | "BILL", ref, partyId: party.id, originalDate: isoDate(date), dueDate: isoDate(due), amount: amt, description: r.description?.trim() ?? "", departmentId: dept?.id ?? null };
  });

  let created = 0, skipped = 0, ar = 0n, ap = 0n;
  for (const it of items) {
    const res = await importOpenItem(actor, it.type, { partyId: it.partyId, cutoverDate: cutover, originalDate: it.originalDate, dueDate: it.dueDate, reference: it.ref, description: it.description, amount: it.amount, openingAccountId: obe.id, departmentId: it.departmentId, externalRef: `import:open:${it.type}:${it.ref}` });
    if (res.skipped) { skipped++; continue; }
    created++;
    if (it.type === "INVOICE") ar += it.amount; else ap += it.amount;
  }
  return `${created} open item(s) posted at ${cutover} against Opening Balance Equity: receivables ${toDecimalString(ar)}, payables ${toDecimalString(ap)}${skipped ? `; ${skipped} already imported and skipped` : ""}. Leave Trade Receivables and Payables out of your opening-balances file so they are not counted twice.`;
}

// ─────────────────────────── journals ───────────────────────────

async function importJournals(actor: Actor, recs: Record<string, string>[], opts: ImportOptions): Promise<string> {
  const tenantId = actor.tenantId;
  const post = opts.mode === "post";
  if (post && !opts.canPost) throw new UserError("You do not have permission to post journals. Import them as drafts instead.");
  const [accounts, depts, branches, done, tenant] = await Promise.all([
    db.account.findMany({ where: { tenantId } }),
    db.department.findMany({ where: { tenantId } }),
    db.branch.findMany({ where: { tenantId } }),
    db.journalEntry.findMany({ where: { tenantId, externalRef: { startsWith: "import:journal:" } }, select: { externalRef: true } }),
    db.tenant.findUniqueOrThrow({ where: { id: tenantId } }),
  ]);
  const acctBy = new Map(accounts.map((a) => [a.code, a]));
  const deptBy = new Map(depts.map((d) => [d.code, d]));
  const branchBy = new Map(branches.map((b) => [b.code, b]));
  const imported = new Set(done.map((d) => d.externalRef));

  const journals = [...groupRows(recs, "journal_ref")].map(([ref, rows]) => {
    const first = rows[0];
    const date = dateOf(first.r.date, first.row, "date");
    let dr = 0n, cr = 0n;
    const lines = rows.map(({ row, r }) => {
      if ((r.date ?? "").trim() !== first.r.date.trim()) throw new UserError(`Row ${row}: every line of ${ref} must have the same date.`);
      const a = acctBy.get(need(r, "account_code", row));
      if (!a) throw new UserError(`Row ${row}: unknown account ${r.account_code}.`);
      if (!a.isActive || !a.isPostable) throw new UserError(`Row ${row}: account ${a.code} cannot receive postings.`);
      const d = amount(r.debit, row, "debit"), c = amount(r.credit, row, "credit");
      if (d < 0n || c < 0n) throw new UserError(`Row ${row}: amounts cannot be negative.`);
      if ((d > 0n) === (c > 0n)) throw new UserError(`Row ${row}: enter either a debit or a credit.`);
      dr += d; cr += c;
      const dc = r.department_code?.trim().toUpperCase(), bc = r.branch_code?.trim().toUpperCase();
      const dept = dc ? deptBy.get(dc) : undefined, br = bc ? branchBy.get(bc) : undefined;
      if (dc && !dept) throw new UserError(`Row ${row}: unknown department ${dc}.`);
      if (bc && !br) throw new UserError(`Row ${row}: unknown branch ${bc}.`);
      return { accountId: a.id, debit: toDecimalString(d), credit: toDecimalString(c), description: r.line_description?.trim() || undefined, departmentId: dept?.id, branchId: br?.id };
    });
    if (dr !== cr) throw new UserError(`Journal ${ref} does not balance: debits ${toDecimalString(dr)}, credits ${toDecimalString(cr)}.`);
    if (dr === 0n) throw new UserError(`Journal ${ref} has no amounts.`);
    return { ref, externalRef: `import:journal:${ref}`, date, description: first.r.description?.trim() || `Imported journal ${ref}`, reference: first.r.reference?.trim() || ref, lines };
  });
  await assertOpenPeriods(tenantId, journals.filter((j) => !imported.has(j.externalRef)).map((j) => j.date));

  let created = 0, posted = 0, submitted = 0, skipped = 0;
  for (const j of journals) {
    if (imported.has(j.externalRef)) { skipped++; continue; }
    const id = await saveDraft(actor, { date: isoDate(j.date), description: j.description, reference: j.reference, source: "MANUAL", lines: j.lines, externalRef: j.externalRef });
    created++;
    if (post) {
      if (tenant.requireApproval) { await submitForApproval(actor, id); submitted++; }
      else { await postJournal(actor, id); posted++; }
    }
  }
  const tail = skipped ? `; ${skipped} already imported and skipped` : "";
  if (!post) return `${created} draft journal(s) created${tail}. Review and post them under Journal entries.`;
  return `${created} journal(s) imported: ${posted} posted${submitted ? `, ${submitted} submitted for approval (your company requires journal approval)` : ""}${tail}.`;
}
