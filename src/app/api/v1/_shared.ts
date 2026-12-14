import { NextResponse, type NextRequest } from "next/server";
import { authenticateKey } from "@/lib/services/integration";
import { accessFor } from "@/lib/subscription";
import { ALWAYS_ON, type ModuleKey } from "@/lib/modules";

/** Authenticate a bearer key and check the company's access level and Integration module. */
export async function apiAuth(req: NextRequest, write: boolean) {
  const key = await authenticateKey(req.headers.get("authorization"));
  if (!key) return { error: NextResponse.json({ error: "Invalid or revoked API key" }, { status: 401 }) };
  const sub = key.tenant.subscription;
  const modules = new Set<ModuleKey>([...ALWAYS_ON, ...((sub?.plan.modules ?? []) as ModuleKey[]), ...((sub?.extraModules ?? []) as ModuleKey[])]);
  if (!modules.has("integrations")) return { error: NextResponse.json({ error: "The Integration API is not included in this company's plan" }, { status: 403 }) };
  const access = accessFor(sub, key.tenant.status);
  if (access.level === "BLOCKED" || (write && access.level !== "FULL")) return { error: NextResponse.json({ error: `Access restricted: ${access.reason}` }, { status: 403 }) };
  return { key };
}

export async function readJson(req: NextRequest) {
  try { return await req.json(); } catch { return undefined; }
}
