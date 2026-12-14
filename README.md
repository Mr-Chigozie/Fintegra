# Fintegra

Enterprise finance on one controlled ledger. (Formerly the Enterprise Financial Management Engine.)

A configurable, multi-tenant financial management platform built around a central double-entry ledger.
Each customer company has an isolated workspace prepared to **IFRS** or **IFRS for SMEs**, with
revenue, expenditure, budget, treasury, payroll and integration modules that all post through the
same validated ledger. Business rules (approval matrix, account mappings, statutory rates, transaction
rules) are company configuration, so NBET is the first deployment profile rather than the only one.

> Product name, tagline, support details, trial/grace defaults and payment instructions are configurable
> from **Admin → Platform settings**.

## Quick start (local)

Requirements: Node.js 20+ and PostgreSQL 14+.

```bash
npm install
cp .env.example .env          # set DATABASE_URL and SESSION_SECRET
npm run db:setup              # tables, ledger triggers, admin + plans (+ demo company), V2 upgrade
npm run dev                   # http://localhost:3000
```

No PostgreSQL installed? `npx prisma dev --name accown --detach` starts a local one (PGlite) and prints its URL.
Add `&pgbouncer=true&connection_limit=1` to that URL. PGlite serves one connection at a time, so stop the app
before running scripts against it.

| Who | Where | Seed credentials |
|---|---|---|
| Platform super admin (SaaS owner) | `/admin/login` | `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` from `.env` |
| Demo company admin | `/login`, company code `demo` | `admin@demo.test` / `DemoPass2026` |

Change both before any real use.

### Upgrading an existing database to the enterprise modules

```bash
npx prisma db push            # adds the new tables and columns. V3 also widens the PayRun unique key to
                              # (tenant, period, pay group) and adds a bank-feed line id; Prisma warns about
                              # the new unique keys and needs --accept-data-loss, but nothing is dropped
npm run db:harden
npm run db:upgrade            # adds modules to the Enterprise plan, creates new system roles
```
Then enable modules for other plans or companies in **Admin → Plans / Companies**. Module keys:
`receivables`, `payables`, `banking`, `budgets`, `payroll`, `integrations`, `import`, `tax`,
`report_designer`, `consolidation`.

### Environment variables (V3)

| Variable | Purpose |
|---|---|
| `SMTP_URL`, `MAIL_FROM` | Email of statements of account and payslips (e.g. `smtps://user:pass@smtp.example.org:465`). Without them the email buttons explain that mail is not configured. Every attempt is logged. |
| `CRON_SECRET` | Bearer token for `GET /api/cron/outbox` (alias `/api/cron/webhooks`), which sends pending approval-alert emails and webhook deliveries and retries failures. On Netlify, `netlify/functions/outbox-cron.mts` calls it every 5 minutes. |
| `APP_URL` | Public site address used for links in alert emails. On Netlify it defaults to the site's `URL`. |
| `WEBHOOK_ALLOW_PRIVATE` | `true` allows webhook URLs on private networks / plain http in production (internal systems). Off by default: production webhooks must be https to public addresses. |

## Checks

```bash
npm test                                   # engine unit tests (no database)
npx tsx scripts/integrity-check.ts         # ledger rules against a live DB (needs demo company)
npx tsx --env-file=.env scripts/e2e-enterprise.ts   # 35 module checks: approvals, budget control, WHT, cancellations,
                                           # payroll, reconciliation, API idempotency, import (TEST DATABASE ONLY)
npm run e2e:v3                             # 43 V3 checks: statements of account, tax schedules reconcile to the ledger,
                                           # remittances, loans/arrears/pay groups, payslip PDF, interest accrual,
                                           # FX revaluation, layouts and exports, signed webhooks, consolidation with NCI
                                           # (run after e2e-enterprise, TEST DATABASE ONLY)
npx tsx --env-file=.env scripts/smoke-pages.ts   # every page renders; tenant/admin isolation (app running on :3456)
```

## Product architecture

```
src/lib/accounting/     Central double-entry engine: validation, reversal, trial balance, statements,
                        ratios, year-end closing entry and default IFRS chart of accounts.
src/lib/finance/        Pure business rules with unit tests: document pricing and journals, approval
                        matrix, budget control, ageing, reconciliation matching, cash forecast, CSV,
                        payroll (PAYE bands, pension, NHF, rent relief).
src/lib/services/       Database-backed services. ledger.ts holds postSourceJournal, the single posting
                        boundary every module uses (validation, dimensions, idempotent externalRef).
                        subledger.ts (revenue/expenditure), approvals.ts, budgets.ts, budget-workflow.ts,
                        treasury.ts, payroll.ts, integration.ts, import.ts.
src/lib/policies.ts     Configuration engine: per-company account mappings, payroll and document policies.
src/app/api/v1/         Integration API: events (via transaction rules), journals, documents, accounts.
src/lib/capabilities.ts Requirements readiness catalogue used by the tenant workspace.
src/lib/context.ts      Tenant identity, permissions, module entitlements and subscription access.
prisma/schema.prisma    Platform administration and tenant accounting, configuration and audit records.
prisma/harden.ts        Database safeguards for balanced posting, open periods, tenant consistency,
                        immutable posted journals and append-only audit logs.
src/app/admin/          Platform administration: companies, plans, platform settings, users and audit.
src/app/app/            Tenant workspace: accounting engine, statements, revenue, expenditure, budgets,
                        treasury, payroll, approvals inbox, configuration engine, integrations, import,
                        departmental report, roles, audit trail and the Modules & readiness catalogue.
```

### Ledger rules (enforced in the application and again in the database)
1. Every posted entry balances (Σ debits = Σ credits > 0) with at least one debit and one credit line.
2. Posted entries cannot be edited or deleted; corrections are made by a linked reversal.
3. Posted entries get a permanent, gap-free per-company number (`JV-000123`); drafts use `DRAFT-n`.
4. Every action is traceable to a user in an append-only audit trail.
5. Periods can be locked; a year-end close posts the closing entry and closes the year permanently.
6. Reports are computed from posted ledger lines only, so they always reconcile to the ledger.

### Commercial rules
- Platform staff manage subscriptions, never customer accounting records (no admin route reads ledgers).
- Expired subscriptions get a configurable grace period, then become **read-only**. Records are never deleted, and export keeps working.
- Super admins manage company licenses and subscriptions: plan, status, contract price, dates, modules,
  user/branch limit overrides, discounts, grace period and renewal settings. Billing staff process invoices
  and payments but cannot change a company's license or subscription.
- Payments: customers submit a transfer reference and staff verify it, or staff mark an invoice paid.

### Module flow
Invoices, bills, receipts, payments, budgets and pay runs go **draft → awaiting approval → posted**.
Submitting checks the approval matrix: with no applicable rule the document posts at once; otherwise
each level must be approved by a user in the rule's role who did not prepare it. Supplier bills are
checked against the approved budget for their year (warn or block); bills awaiting approval count as
commitments. Posted documents are corrected by **cancelling** them, which reverses their journal;
their journals cannot be reversed directly from the journal screen, so subledgers and ledger stay in step.

### Roles
Platform: Super admin · Billing · Support (read-only).
Company: Company Administrator · Accountant · Approver · Payroll Officer · Data Entry Clerk · Auditor, plus custom roles.
System roles take their permissions from code (`SYSTEM_ROLES`), so new permissions reach existing companies.
With approval switched on, a journal must be approved by someone other than its preparer (maker-checker).

## NBET Version 2 requirements assessment

The tenant workspace shows the same assessment at **Modules & readiness**. Statuses describe what this
codebase implements.

| Requirement area | Current fit | Assessment |
|---|---|---|
| General ledger, chart of accounts, journals, posting and reversals | Available | Validated double entry, immutable posted entries, reversals, period controls, audit history. |
| Accounts payable and receivable | Available | Customer and supplier subledgers, invoices, bills, receipts and payments with allocation, cancellation by reversal, ageing. |
| Income and expenditure tracking | Available | Documents carry account and department; departmental income and expenditure report. |
| Bank reconciliation | Available | Statement CSV import, auto and manual matching, posting of bank-only items, difference check. |
| Financial statements and reporting | Available | Trial balance, profit or loss, financial position, cash flow, changes in equity, departmental report, statements of account for customers and suppliers (with ageing; email). Excel, PDF and CSV export. |
| Tax management | Available | VAT return (output less input), WHT, PAYE, pension and NHF schedules, each reconciled to its control account and exportable for filing; remittances post through the approval matrix. |
| Budget preparation, approval, control, commitments, budget vs actual | Available | Budgets by account and department, approval and revisions, warn/block control on bills, commitments, phased budget vs actual. |
| Treasury: bank accounts, cash position, inflow/outflow, forecasting | Available | Bank accounts, cash position, 13-week forecast, investment and borrowing registers (interest accrual, repayment, maturity profile), FX rates and revaluation, bank feeds through the API. |
| Revenue: recording, invoicing, receivables, outstanding monitoring | Available | Invoices, receipts, ageing and dashboard tiles. Power billing can submit invoices through the API. |
| Expenditure: classification, payment requests, approvals, budget monitoring | Available | Bills by account and department, payment requests through the approval matrix, budget control. |
| Payroll: salaries, allowances, PAYE, pension, NHF, posting | Available | Configurable statutory policy; pay groups; recurring earnings and deductions; staff loans with balances; arrears and bonuses taxed at the marginal rate; PDF payslips (download or email); remittance schedules. |
| Dashboards and real-time monitoring | Available | Dashboard combines ledger, receivables, payables, cash, budget utilisation and approvals. |
| Integration with procurement, stores, HR, power billing, projects | Available | API keys, transaction rules, journal, document and bank-feed endpoints, idempotent externalRef, integration log, signed outbound webhooks with retries. The connectors inside those systems still need building against this API. |
| Roles, approval workflows, audit trails, secure data | Available | Granular permissions, multi-level amount-based approval matrix, append-only audit, tenant isolation. |
| Data import, export and migration | Available | CSV import of accounts, opening balances (as a draft journal), customers, suppliers, employees; Excel, PDF and CSV report export. |
| Multi-company consolidation | Available | A parent invites subsidiaries, which accept from their own workspace. Consolidated statements combine ledgers by account code with translation (closing / average rate, translation reserve), intercompany elimination, non-controlling interests and top-side adjustments. |
| Report format engine | Available | Report designer: statement layouts (rows by account selection, formulas, headings; columns for actual, prior year, budget, variances, by department) with a completeness check, and table layouts over ledger, document, settlement, payroll, account and party data. Layouts run on single companies and on consolidation groups. |

### Configuration engine

Administrators control, per company and without code changes: organisation and department hierarchy,
chart of accounts, financial years and periods, the approval matrix (document type × level × minimum
amount × role), account mappings each module posts to, transaction rules for integration events, VAT and
payment terms, the payroll statutory policy (PAYE bands, pension, NHF, rent relief), roles and permissions,
and report headers and branding.

The payroll defaults follow the Nigeria Tax Act 2025 bands effective 1 January 2026 and Pension Reform Act
minimum rates. **Confirm them with NBET's tax advisers before go-live**; they are editable under
Configuration → Policies.

### Integration API

```
POST /api/v1/events     { externalRef, sourceSystem, eventCode, date, amount, description, departmentCode? }
POST /api/v1/journals   { externalRef, sourceSystem, date, description, lines: [{ accountCode, debit|credit, departmentCode? }] }
POST /api/v1/documents  { externalRef, sourceSystem, kind: INVOICE|BILL, partyCode, date, description, lines: [...] }
POST /api/v1/bank-feed  { account, lines: [{ id, date, description, reference?, amount }], autoReconcile? }
GET  /api/v1/accounts
Authorization: Bearer efm_…   (keys are created under Integrations and stored hashed)
```
A repeated `externalRef` returns the original result (`"replay": true`). Rejections return 422 and are
logged, and the same reference can be retried once corrected. When the company requires journal
approval, API journals arrive awaiting approval.

**Webhooks.** Endpoints registered under Integrations receive a JSON POST per event (`journal.posted`,
`document.posted`, `document.cancelled`, `settlement.posted`, `settlement.cancelled`, `payrun.posted`,
`budget.approved`, `tax.remitted`, `facility.transaction`, `bank.feed.received`). Each carries
`X-EFM-Signature: t=<unix>,v1=<hex>`, where `v1 = HMAC-SHA256(secret, "<t>.<raw body>")`. Receivers
should compare in constant time and reject timestamps older than five minutes. Events are written in the
same transaction as the change (outbox), sent straight after commit, and retried with backoff up to 8 times.

### Approval alerts

When an invoice, bill, receipt, payment, budget, pay run or tax remittance is submitted, every active user in
the role for the first approval level gets an alert. After each approval the next level's role is alerted.
The preparer and submitter hear about the final approval or a return (with the reason). Journals awaiting
approval alert every user whose role may approve journals. Alerts appear under **Notifications**, with an
unread count in the sidebar, and are emailed when SMTP is configured; each user can turn email off.
Open requests are marked read once someone acts on the item.

### Report designer syntax

Account selection in a statement row: `4000` · `4000-4999` · `41*` · `type:INCOME` · `subtype:CASH_AND_BANK` ·
`all`, combined with commas or spaces, with `!` to exclude (`type:EXPENSE,!6300-6310`). A formula row
adds and subtracts rows above it by their row id (`REV - COS`); it may multiply or divide by a constant
(`TAX * 0.3`).

## Remaining work

| Area | Scope |
|---|---|
| Integration | Connectors inside procurement, stores, HR, power billing and project systems (they call this API and receive its webhooks). Live bank feeds need a bank or aggregator agreement to push to `/api/v1/bank-feed`. |
| Tax filing | Schedules export for upload; direct electronic filing to FIRS / state IRS portals is not integrated. |
| Cross-cutting hardening | Postgres row-level security, login rate limiting and 2FA, Prisma migrations, document storage, notifications. |
