import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";
import { Badge, Card, Empty, Flash, PageHeader, StatusBadge, fmtDateTime, type SearchParams } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { ModuleOff } from "@/components/enterprise";
import { integrationAction } from "../enterprise-actions";
import { NewKeyForm } from "./NewKeyForm";
import { NewWebhookForm } from "./NewWebhookForm";
import { webhookAction } from "../v3-actions";
import { WEBHOOK_EVENTS } from "@/lib/services/webhooks";

export const metadata = { title: "Integrations" };

const EXAMPLE_EVENT = `POST /api/v1/events
Authorization: Bearer efm_…
Content-Type: application/json

{
  "externalRef": "PB-INV-2026-01-000123",
  "sourceSystem": "power-billing",
  "eventCode": "power_billing.invoice",
  "date": "2026-01-31",
  "amount": "125000000.00",
  "description": "January energy invoice, DISCO 01",
  "departmentCode": "MKT"
}`;
const EXAMPLE_JOURNAL = `POST /api/v1/journals
{ "externalRef": "PROC-GRN-8841", "sourceSystem": "procurement", "date": "2026-02-03",
  "description": "Goods received, PO 5512",
  "lines": [ { "accountCode": "1200", "debit": "450000" },
             { "accountCode": "2000", "credit": "450000" } ] }`;
const EXAMPLE_FEED = `POST /api/v1/bank-feed
{ "account": "0123456789",
  "lines": [ { "id": "TXN-88231", "date": "2026-03-02", "description": "DISCO 01 transfer",
               "reference": "INV-000123", "amount": "125000000.00" },
             { "id": "TXN-88232", "date": "2026-03-02", "description": "Bank charges",
               "amount": "-2150.00" } ],
  "autoReconcile": true }`;
const EXAMPLE_VERIFY = `// Webhook receiver (Node): verify X-EFM-Signature: t=<unix>,v1=<hex>
const [t, v1] = header.split(",").map((p) => p.split("=")[1]);
const expected = crypto.createHmac("sha256", secret).update(\`\${t}.\${rawBody}\`).digest("hex");
const ok = crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(expected))
  && Math.abs(Date.now() / 1000 - Number(t)) < 300;`;
const EXAMPLE_DOC = `POST /api/v1/documents
{ "externalRef": "PB-2026-02-DISCO01", "sourceSystem": "power-billing", "kind": "INVOICE",
  "partyCode": "DISCO01", "date": "2026-02-28", "description": "February energy",
  "lines": [ { "accountCode": "4000", "description": "Energy 1,200 MWh",
               "quantity": 1200, "unitPrice": "85000", "vatPercent": 7.5 } ] }`;

export default async function Integrations({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant("integrations.manage");
  if (!ctx.modules.has("integrations")) return <><PageHeader title="Integrations" /><ModuleOff module="integrations" /></>;
  const tid = ctx.tenant.id;
  const [keys, rules, events, hooks, deliveries] = await Promise.all([
    db.apiKey.findMany({ where: { tenantId: tid }, orderBy: { createdAt: "desc" } }),
    db.postingRule.findMany({ where: { tenantId: tid }, orderBy: { eventCode: "asc" } }),
    db.integrationEvent.findMany({ where: { tenantId: tid }, orderBy: { createdAt: "desc" }, take: 50, include: { apiKey: true } }),
    db.webhookEndpoint.findMany({ where: { tenantId: tid }, orderBy: { createdAt: "desc" }, select: { id: true, name: true, url: true, events: true, active: true, createdAt: true } }),
    db.webhookDelivery.findMany({ where: { tenantId: tid }, orderBy: { createdAt: "desc" }, take: 30, include: { endpoint: { select: { name: true } } } }),
  ]);
  const ro = ctx.access.level !== "FULL";
  return (
    <>
      <PageHeader title="Integration with other modules" subtitle="Procurement, stores, HR, power billing and project systems post transactions through this API. Nothing writes to the ledger directly: every posting is validated, mapped by transaction rules and is idempotent on its externalRef." />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Transaction rules (event → automatic entry)" pad={false}>
            {rules.length === 0 ? <Empty>No rules yet.</Empty> : (
              <table className="table">
                <thead><tr><th>Event code</th><th>Description</th><th>Debit</th><th>Credit</th><th /></tr></thead>
                <tbody>{rules.map((r) => <tr key={r.id} className={r.active ? "" : "opacity-50"}><td className="font-mono text-xs">{r.eventCode}</td><td>{r.description}</td><td>{r.debitAccountCode}</td><td>{r.creditAccountCode}</td><td>{!r.active && <Badge>inactive</Badge>}</td></tr>)}</tbody>
              </table>
            )}
            {!ro && (
              <form action={integrationAction} className="grid gap-2 border-t border-slate-200 p-4 sm:grid-cols-6">
                <input type="hidden" name="intent" value="rule" />
                <input name="eventCode" placeholder="power_billing.invoice" required className="input sm:col-span-2" />
                <input name="description" placeholder="Description" className="input sm:col-span-2" />
                <input name="debitAccountCode" placeholder="Dr code" required className="input" />
                <input name="creditAccountCode" placeholder="Cr code" required className="input" />
                <label className="flex items-center gap-2 text-sm sm:col-span-4"><input type="checkbox" name="active" defaultChecked /> Active (saving an existing code updates it)</label>
                <SubmitButton className="btn-secondary sm:col-span-2">Save rule</SubmitButton>
              </form>
            )}
          </Card>
          <Card title="Integration log (latest 50)" pad={false}>
            {events.length === 0 ? <Empty>No calls yet.</Empty> : (
              <table className="table">
                <thead><tr><th>When</th><th>Source</th><th>External ref</th><th>Event</th><th>Status</th><th>Detail</th></tr></thead>
                <tbody>
                  {events.map((e) => (
                    <tr key={e.id}><td className="whitespace-nowrap text-xs">{fmtDateTime(e.createdAt)}</td><td>{e.sourceSystem}</td><td className="font-mono text-xs">{e.externalRef.split("#rejected-")[0]}</td><td className="text-xs">{e.eventCode}</td><td><StatusBadge status={e.status} /></td>
                      <td className="text-xs">{e.error ?? (e.journalId ? <a className="link" href={`/app/journals/${e.journalId}`}>journal</a> : "")}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          <Card title="Outbound webhooks" pad={false} actions={!ro && deliveries.some((d) => d.status === "PENDING") ? (
            <form action={webhookAction}><input type="hidden" name="intent" value="deliver" /><SubmitButton className="btn-secondary btn-sm">Deliver now</SubmitButton></form>
          ) : undefined}>
            {hooks.length === 0 ? <Empty>No endpoints. Add one to notify other systems when journals, documents, payments, pay runs, budgets or tax remittances are posted.</Empty> : (
              <table className="table">
                <thead><tr><th>Endpoint</th><th>Events</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {hooks.map((h) => (
                    <tr key={h.id} className={h.active ? "" : "opacity-60"}>
                      <td><div className="font-medium">{h.name}</div><div className="break-all font-mono text-xs text-slate-500">{h.url}</div></td>
                      <td className="text-xs">{h.events.includes("*") ? "All events" : h.events.join(", ")}</td>
                      <td>{h.active ? <Badge color="green">active</Badge> : <Badge>paused</Badge>}</td>
                      <td className="text-right">{!ro && <form action={webhookAction}><input type="hidden" name="intent" value="toggle" /><input type="hidden" name="id" value={h.id} /><input type="hidden" name="active" value={h.active ? "false" : "true"} /><SubmitButton className="btn-ghost btn-sm">{h.active ? "Pause" : "Resume"}</SubmitButton></form>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {deliveries.length > 0 && (
              <table className="table border-t border-slate-200">
                <thead><tr><th>When</th><th>Endpoint</th><th>Event</th><th>Status</th><th>Attempts</th><th>Detail</th><th /></tr></thead>
                <tbody>
                  {deliveries.map((d) => (
                    <tr key={d.id}>
                      <td className="whitespace-nowrap text-xs">{fmtDateTime(d.createdAt)}</td><td className="text-xs">{d.endpoint.name}</td><td className="font-mono text-xs">{d.event}</td>
                      <td><Badge color={d.status === "DELIVERED" ? "green" : d.status === "FAILED" ? "red" : "amber"}>{d.status.toLowerCase()}</Badge></td>
                      <td className="num">{d.attempts}</td>
                      <td className="text-xs">{d.lastError ?? (d.responseCode ? `HTTP ${d.responseCode}` : "")}{d.status === "PENDING" && d.attempts > 0 && <div className="text-slate-500">next try {fmtDateTime(d.nextAttemptAt)}</div>}</td>
                      <td>{!ro && d.status === "FAILED" && <form action={webhookAction}><input type="hidden" name="intent" value="retry" /><input type="hidden" name="id" value={d.id} /><SubmitButton className="btn-ghost btn-sm">Retry</SubmitButton></form>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div className="space-y-2 border-t border-slate-200 p-4 text-xs text-slate-600">
              <p>Each event is sent as a JSON POST with the header <code>X-EFM-Signature</code>. Verify it with the endpoint&apos;s secret before trusting the payload. Failed deliveries are retried with increasing delays, up to 8 attempts. Deliveries are sent straight after the change and by the scheduled job <code>/api/cron/webhooks</code>.</p>
              <pre className="overflow-x-auto rounded bg-slate-900 p-3 text-xs text-slate-100">{EXAMPLE_VERIFY}</pre>
            </div>
          </Card>
          <Card title="API reference">
            <div className="space-y-4 text-sm">
              <p>Authenticate with <code>Authorization: Bearer &lt;key&gt;</code>. Dates are YYYY-MM-DD; amounts are decimal strings. A repeated <code>externalRef</code> returns the original result with <code>&quot;replay&quot;: true</code>. When the company requires journal approval, API journals arrive awaiting approval.</p>
              <pre className="overflow-x-auto rounded bg-slate-900 p-3 text-xs text-slate-100">{EXAMPLE_EVENT}</pre>
              <pre className="overflow-x-auto rounded bg-slate-900 p-3 text-xs text-slate-100">{EXAMPLE_JOURNAL}</pre>
              <pre className="overflow-x-auto rounded bg-slate-900 p-3 text-xs text-slate-100">{EXAMPLE_DOC}</pre>
              <p><b>Bank feeds.</b> A bank or aggregator pushes statement lines to <code>/api/v1/bank-feed</code> with an API key. Lines are de-duplicated by their <code>id</code>; with <code>autoReconcile</code> they are matched to ledger entries straight away. Positive amounts are receipts, negative are payments.</p>
              <pre className="overflow-x-auto rounded bg-slate-900 p-3 text-xs text-slate-100">{EXAMPLE_FEED}</pre>
              <p className="text-xs text-slate-500">Documents arrive as drafts in Revenue or Expenditure and follow the approval matrix when submitted. <code>GET /api/v1/accounts</code> lists postable account codes. Responses: 201 created, 200 replay, 400 invalid payload, 401 bad key, 403 not permitted, 422 rejected by a ledger rule (logged above).</p>
            </div>
          </Card>
        </div>
        <div className="space-y-6">
          {!ro && <Card title="New API key"><NewKeyForm /></Card>}
          {!ro && <Card title="New webhook endpoint"><NewWebhookForm events={Object.entries(WEBHOOK_EVENTS)} /></Card>}
          <Card title="API keys" pad={false}>
            {keys.length === 0 ? <Empty>No keys.</Empty> : (
              <ul className="divide-y divide-slate-100 text-sm">
                {keys.map((k) => (
                  <li key={k.id} className="flex items-center justify-between gap-2 px-4 py-2">
                    <div><div className="font-medium">{k.name}</div><div className="font-mono text-xs text-slate-500">{k.prefix}… · last used {fmtDateTime(k.lastUsedAt)}</div></div>
                    {k.revokedAt ? <Badge color="red">revoked</Badge> : !ro && (
                      <form action={integrationAction}><input type="hidden" name="intent" value="revoke" /><input type="hidden" name="id" value={k.id} /><SubmitButton className="btn-ghost btn-sm" confirm={`Revoke ${k.name}? Calls using it will fail.`}>Revoke</SubmitButton></form>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Suggested rules for NBET Version 2">
            <ul className="space-y-1 text-xs text-slate-600">
              <li><b>power_billing.invoice</b>: Dr 1100 receivables / Cr 4000 revenue</li>
              <li><b>procurement.grn</b>: Dr 1200 inventory / Cr 2000 payables</li>
              <li><b>stores.issue</b>: Dr 5020 materials / Cr 1200 inventory</li>
              <li><b>projects.cost</b>: Dr 5030 project costs / Cr 2100 accruals</li>
            </ul>
            <p className="mt-2 text-xs text-slate-500">Adjust the account codes to your chart of accounts.</p>
          </Card>
        </div>
      </div>
    </>
  );
}
