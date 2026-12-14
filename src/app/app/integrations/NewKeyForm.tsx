"use client";

import { useActionState } from "react";
import { createApiKeyAction } from "../enterprise-actions";

/** The key is shown once, here, and never stored in plain text. */
export function NewKeyForm() {
  const [state, action, pending] = useActionState(createApiKeyAction, undefined);
  return (
    <form action={action} className="space-y-2">
      <input name="name" placeholder="System name, e.g. Power Billing" required className="input" />
      <button className="btn-primary" disabled={pending}>{pending ? "Working…" : "Create key"}</button>
      {state?.error && <p className="text-sm text-red-700">{state.error}</p>}
      {state?.key && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
          <p className="font-medium text-amber-900">Copy this key now. It will not be shown again.</p>
          <code className="mt-2 block break-all rounded bg-white p-2 text-xs">{state.key}</code>
        </div>
      )}
    </form>
  );
}
