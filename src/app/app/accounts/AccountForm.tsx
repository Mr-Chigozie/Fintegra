"use client";

import { useState } from "react";
import { saveAccountAction } from "../actions";
import { SUBTYPES_BY_TYPE, SUBTYPE_LABELS, type AccountType } from "@/lib/accounting/types";
import { SubmitButton } from "@/components/client";

interface Initial {
  id: string; code: string; name: string; type: AccountType; subtype: string;
  description: string | null; isPostable: boolean; isActive: boolean; isSystem: boolean; hasPostings: boolean;
}

export function AccountForm({ initial }: { initial?: Initial }) {
  const [type, setType] = useState<AccountType>(initial?.type ?? "EXPENSE");
  return (
    <form action={saveAccountAction} className="space-y-3">
      {initial && <input type="hidden" name="id" value={initial.id} />}
      <label className="block"><span className="label">Code</span><input name="code" required defaultValue={initial?.code} readOnly={initial?.isSystem} className="input font-mono" /></label>
      <label className="block"><span className="label">Name</span><input name="name" required defaultValue={initial?.name} className="input" /></label>
      <label className="block"><span className="label">Type</span>
        <select name="type" value={type} onChange={(e) => setType(e.target.value as AccountType)} disabled={initial?.hasPostings} className="input">
          {Object.keys(SUBTYPES_BY_TYPE).map((t) => <option key={t} value={t}>{t.charAt(0) + t.slice(1).toLowerCase()}</option>)}
        </select>
        {initial?.hasPostings && <input type="hidden" name="type" value={type} />}
      </label>
      <label className="block"><span className="label">Statement classification</span>
        <select name="subtype" key={type} defaultValue={initial?.type === type ? initial.subtype : undefined} className="input">
          {SUBTYPES_BY_TYPE[type].map((s) => <option key={s} value={s}>{SUBTYPE_LABELS[s]}</option>)}
        </select>
      </label>
      <label className="block"><span className="label">Description</span><textarea name="description" defaultValue={initial?.description ?? ""} rows={2} className="input" /></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isPostable" defaultChecked={initial?.isPostable ?? true} /> Accepts postings (untick for a header/grouping account)</label>
      {initial && !initial.isSystem && <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isActive" defaultChecked={initial.isActive} /> Active</label>}
      {initial?.isSystem && <input type="hidden" name="isActive" value="on" />}
      <SubmitButton>{initial ? "Save changes" : "Add account"}</SubmitButton>
    </form>
  );
}
