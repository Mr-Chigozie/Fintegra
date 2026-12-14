/**
 * Netlify scheduled function: every 5 minutes, send pending approval-alert
 * emails and webhook deliveries (and retry failures) by calling the app's
 * protected cron route. Needs CRON_SECRET in the site's environment variables.
 */
export default async () => {
  const base = process.env.URL;
  const secret = process.env.CRON_SECRET;
  if (!base || !secret) {
    console.error("outbox-cron: URL or CRON_SECRET is not set");
    return new Response("not configured", { status: 500 });
  }
  const r = await fetch(`${base}/api/cron/outbox`, { headers: { authorization: `Bearer ${secret}` } });
  console.log("outbox-cron", r.status, await r.text());
  return new Response(null, { status: r.ok ? 200 : 502 });
};

export const config = { schedule: "*/5 * * * *" };
