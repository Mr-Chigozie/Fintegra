"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireTenant } from "@/lib/context";

/** Personal settings only: any signed-in user, also in read-only subscriptions. */
export async function notificationAction(form: FormData) {
  const ctx = await requireTenant();
  const intent = String(form.get("intent") ?? "");
  let msg = "";
  if (intent === "readAll") {
    const r = await db.notification.updateMany({ where: { userId: ctx.user.id, tenantId: ctx.tenant.id, readAt: null }, data: { readAt: new Date() } });
    msg = `${r.count} alert(s) marked as read.`;
  } else if (intent === "emailAlerts") {
    const on = form.get("on") === "true";
    await db.user.update({ where: { id: ctx.user.id }, data: { emailAlerts: on } });
    msg = on ? "Email alerts turned on." : "Email alerts turned off. You will still see alerts here.";
  }
  revalidatePath("/app", "layout");
  redirect(`/app/notifications?ok=${encodeURIComponent(msg)}`);
}
