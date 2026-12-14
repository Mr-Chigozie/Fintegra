import { NextResponse, after, type NextRequest } from "next/server";
import { bankFeedFromApi } from "@/lib/services/integration";
import { dispatchOutbox } from "@/lib/services/outbox";
import { apiAuth, readJson } from "../_shared";

/** Bank or aggregator pushes statement lines; duplicates (same line id) are ignored. */
export async function POST(req: NextRequest) {
  const a = await apiAuth(req, true);
  if (a.error) return a.error;
  const body = await readJson(req);
  if (body === undefined) return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  const r = await bankFeedFromApi(a.key, body);
  after(() => dispatchOutbox({ tenantId: a.key.tenantId }));
  return NextResponse.json(r.body, { status: r.status });
}
