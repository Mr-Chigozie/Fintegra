/**
 * Database-level ledger integrity rules (defence in depth: the application
 * enforces the same rules, but these hold even if application code is wrong
 * or someone connects to the database directly).
 *
 * Idempotent: safe to run after every `prisma db push` / migration.
 *   npm run db:harden
 */
import { PrismaClient } from "@prisma/client";

const statements = [
  `CREATE SEQUENCE IF NOT EXISTS sub_invoice_seq START 1`,

  // ── Journal header guard ────────────────────────────────────────────
  `CREATE OR REPLACE FUNCTION ledger_journal_guard() RETURNS trigger AS $$
   DECLARE d numeric; c numeric; n int; p RECORD;
   BEGIN
     IF TG_OP = 'DELETE' THEN
       IF OLD.status::text = 'POSTED' THEN
         RAISE EXCEPTION 'LEDGER_RULE: Posted journals cannot be deleted. Reverse them instead.';
       END IF;
       RETURN OLD;
     END IF;

     IF TG_OP = 'UPDATE' AND OLD.status::text = 'POSTED' THEN
       RAISE EXCEPTION 'LEDGER_RULE: Posted journals are immutable. Reverse them instead.';
     END IF;

     IF NEW.status::text = 'POSTED' THEN
       SELECT COALESCE(SUM(debit), 0), COALESCE(SUM(credit), 0), COUNT(*)
         INTO d, c, n FROM "JournalLine" WHERE "journalEntryId" = NEW.id;
       IF n < 2 OR d <> c OR d <= 0 THEN
         RAISE EXCEPTION 'LEDGER_RULE: Journal does not balance (debits %, credits %).', d, c;
       END IF;
       IF NEW."totalDebit" <> d OR NEW."totalCredit" <> c THEN
         RAISE EXCEPTION 'LEDGER_RULE: Journal totals do not agree with its lines.';
       END IF;
       SELECT status::text AS status, "startDate", "endDate", "tenantId" INTO p
         FROM "AccountingPeriod" WHERE id = NEW."periodId";
       IF p IS NULL OR p."tenantId" <> NEW."tenantId" THEN
         RAISE EXCEPTION 'LEDGER_RULE: Invalid accounting period.';
       END IF;
       IF p.status <> 'OPEN' THEN
         RAISE EXCEPTION 'LEDGER_RULE: The accounting period is not open for posting.';
       END IF;
       IF NEW.date < p."startDate" OR NEW.date > p."endDate" THEN
         RAISE EXCEPTION 'LEDGER_RULE: Journal date is outside its accounting period.';
       END IF;
     END IF;
     RETURN NEW;
   END $$ LANGUAGE plpgsql`,

  `DROP TRIGGER IF EXISTS journal_guard ON "JournalEntry"`,
  `CREATE TRIGGER journal_guard BEFORE INSERT OR UPDATE OR DELETE ON "JournalEntry"
     FOR EACH ROW EXECUTE FUNCTION ledger_journal_guard()`,

  // ── Journal line guard ──────────────────────────────────────────────
  `CREATE OR REPLACE FUNCTION ledger_line_guard() RETURNS trigger AS $$
   DECLARE j RECORD; acct_tenant text;
   BEGIN
     IF TG_OP IN ('UPDATE', 'DELETE') THEN
       SELECT status::text AS status INTO j FROM "JournalEntry" WHERE id = OLD."journalEntryId";
       IF j.status = 'POSTED' THEN
         RAISE EXCEPTION 'LEDGER_RULE: Lines of a posted journal cannot be changed.';
       END IF;
       IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
     END IF;

     SELECT status::text AS status, "tenantId" INTO j FROM "JournalEntry" WHERE id = NEW."journalEntryId";
     IF j.status = 'POSTED' THEN
       RAISE EXCEPTION 'LEDGER_RULE: Lines cannot be added to a posted journal.';
     END IF;
     IF j."tenantId" <> NEW."tenantId" THEN
       RAISE EXCEPTION 'LEDGER_RULE: Line and journal belong to different companies.';
     END IF;
     SELECT "tenantId" INTO acct_tenant FROM "Account" WHERE id = NEW."accountId";
     IF acct_tenant IS DISTINCT FROM NEW."tenantId" THEN
       RAISE EXCEPTION 'LEDGER_RULE: Account belongs to a different company.';
     END IF;
     IF NEW.debit < 0 OR NEW.credit < 0 OR (NEW.debit > 0 AND NEW.credit > 0) THEN
       RAISE EXCEPTION 'LEDGER_RULE: Each line must be a single non-negative debit or credit.';
     END IF;
     RETURN NEW;
   END $$ LANGUAGE plpgsql`,

  `DROP TRIGGER IF EXISTS line_guard ON "JournalLine"`,
  `CREATE TRIGGER line_guard BEFORE INSERT OR UPDATE OR DELETE ON "JournalLine"
     FOR EACH ROW EXECUTE FUNCTION ledger_line_guard()`,

  // ── Audit logs are append-only ──────────────────────────────────────
  `CREATE OR REPLACE FUNCTION audit_append_only() RETURNS trigger AS $$
   BEGIN
     RAISE EXCEPTION 'LEDGER_RULE: Audit records cannot be modified or deleted.';
   END $$ LANGUAGE plpgsql`,
  `DROP TRIGGER IF EXISTS audit_append_only ON "AuditLog"`,
  `CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON "AuditLog"
     FOR EACH ROW EXECUTE FUNCTION audit_append_only()`,
  `DROP TRIGGER IF EXISTS platform_audit_append_only ON "PlatformAuditLog"`,
  `CREATE TRIGGER platform_audit_append_only BEFORE UPDATE OR DELETE ON "PlatformAuditLog"
     FOR EACH ROW EXECUTE FUNCTION audit_append_only()`,
];

async function main() {
  const db = new PrismaClient();
  try {
    for (const sql of statements) await db.$executeRawUnsafe(sql);
    console.log(`Ledger integrity rules applied (${statements.length} statements).`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
