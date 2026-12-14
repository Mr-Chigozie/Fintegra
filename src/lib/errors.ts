import { redirect, unstable_rethrow } from "next/navigation";
import { Prisma } from "@prisma/client";

/** An error whose message is safe to show to the user. */
export class UserError extends Error {}

export function messageFor(e: unknown): string {
  unstable_rethrow(e); // let Next.js redirect/notFound signals through
  if (e instanceof UserError) return e.message;
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
    const target = (e.meta?.target as string[] | undefined)?.join(", ");
    return `That value is already in use${target ? ` (${target})` : ""}.`;
  }
  // Integrity triggers raise with a recognisable prefix (see prisma/harden.ts)
  const msg = e instanceof Error ? e.message : String(e);
  const m = /LEDGER_RULE: ([^\n"]+)/.exec(msg);
  if (m) return m[1];
  console.error(e);
  return "Something went wrong. The error has been logged.";
}

/** Redirect back with an error message (use inside a catch block). */
export function fail(path: string, e: unknown): never {
  redirect(withParam(path, "error", messageFor(e)));
}

export function withParam(path: string, key: string, value: string) {
  return `${path}${path.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(value)}`;
}
