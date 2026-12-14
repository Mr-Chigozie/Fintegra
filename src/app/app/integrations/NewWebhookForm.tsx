"use client";

import { useActionState } from "react";
import { createWebhookAction } from "../v3-actions";

/** The signing secret is shown once, here. */
export function NewWebhookForm({ events }: { events: [string, string][] }) {
  const [state, action, pending] = useActionState(createWebhookAction, undefined);
  return (
    <form action={action} className="space-y-2">
      <input name="name" placeholder="Receiving system, e.g. Data warehouse" required className="input" />
      <input name="url" type="url" placeholder="https://example.org/hooks/finance" required className="input" />
      <fieldset className="space-y-1 text-xs">
        <legend className="label">Events</legend>
        <label className="flex items-center gap-2"><input type="checkbox" name="events" value="*" /> All events</label>
        {events.map(([k, d]) => <label key={k} className="flex items-start gap-2"><input type="checkbox" name="events" value={k} className="mt-0.5" /><span><span className="font-mono">{k}</span> <span className="text-slate-500">{d}</span></span></label>)}
      </fieldset>
      <button className="btn-primary" disabled={pending}>{pending ? "Working…" : "Add endpoint"}</button>
      {state?.error && <p className="text-sm text-red-700">{state.error}</p>}
      {state?.secret && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
          <p className="font-medium text-amber-900">Copy the signing secret now. It will not be shown again.</p>
          <code className="mt-2 block break-all rounded bg-white p-2 text-xs">{state.secret}</code>
        </div>
      )}
    </form>
  );
}
