import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { dispatchOutbox } from "@/lib/services/outbox";

/**
 * Sends pending webhook deliveries and alert emails, retrying failures.
 * Call every few minutes with Authorization: Bearer $CRON_SECRET
 * (on Netlify, netlify/functions/outbox-cron.mts does this).
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/, "") ?? "";
  if (!secret || given.length !== secret.length || !timingSafeEqual(Buffer.from(given), Buffer.from(secret))) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }
  return NextResponse.json(await dispatchOutbox({ limit: 200 }));
}
