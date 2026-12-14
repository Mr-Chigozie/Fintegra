/**
 * Sends everything written to the outbox by committed changes: webhook
 * deliveries and alert emails. Called after each response and by the
 * scheduled job (GET /api/cron/outbox), which also retries failures.
 */
import { deliverPending } from "./webhooks";
import { deliverNotifications } from "./notifications";

export async function dispatchOutbox(opts: { tenantId?: string; limit?: number } = {}) {
  const [webhooks, emails] = await Promise.all([
    deliverPending({ tenantId: opts.tenantId, limit: opts.limit }).catch((e) => { console.error("webhook dispatch", e); return null; }),
    deliverNotifications({ limit: opts.limit }).catch((e) => { console.error("alert email dispatch", e); return null; }),
  ]);
  return { webhooks, emails };
}
