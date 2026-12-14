import type { Department, Employee, PayGroup } from "@prisma/client";
import { Field } from "@/components/ui";
import { SubmitButton } from "@/components/client";
import { saveEmployeeAction } from "../enterprise-actions";

export function EmployeeForm({ departments, groups = [], e }: { departments: Department[]; groups?: PayGroup[]; e?: Employee }) {
  const v = (x: { toString(): string } | null | undefined) => (x == null ? "" : x.toString());
  return (
    <form action={saveEmployeeAction} className="space-y-3">
      {e && <input type="hidden" name="id" value={e.id} />}
      <div className="grid grid-cols-3 gap-2">
        <Field label="Staff no."><input name="staffNo" defaultValue={e?.staffNo} required className="input" /></Field>
        <Field label="Name" className="col-span-2"><input name="name" defaultValue={e?.name} required className="input" /></Field>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Email"><input name="email" type="email" defaultValue={v(e?.email)} className="input" /></Field>
        <Field label="Department"><select name="departmentId" defaultValue={v(e?.departmentId)} className="input"><option value="" />{departments.map((d) => <option key={d.id} value={d.id}>{d.code} {d.name}</option>)}</select></Field>
      </div>
      <Field label="Pay group" hint="Each pay group gets its own pay run"><select name="payGroupId" defaultValue={v(e?.payGroupId)} className="input"><option value="">General</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.code} {g.name}</option>)}</select></Field>
      <p className="label pt-2">Monthly pay</p>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Basic"><input name="basic" defaultValue={v(e?.basic)} required className="input text-right" /></Field>
        <Field label="Housing"><input name="housing" defaultValue={v(e?.housing) || "0"} className="input text-right" /></Field>
        <Field label="Transport"><input name="transport" defaultValue={v(e?.transport) || "0"} className="input text-right" /></Field>
        <Field label="Other allowances"><input name="otherAllowances" defaultValue={v(e?.otherAllowances) || "0"} className="input text-right" /></Field>
      </div>
      <Field label="Annual rent paid" hint="Used for rent relief"><input name="annualRent" defaultValue={v(e?.annualRent) || "0"} className="input text-right" /></Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Pension PIN"><input name="pensionPin" defaultValue={v(e?.pensionPin)} className="input" /></Field>
        <Field label="Pension administrator (PFA)"><input name="pfaName" defaultValue={v(e?.pfaName)} className="input" /></Field>
        <Field label="Tax ID"><input name="taxId" defaultValue={v(e?.taxId)} className="input" /></Field>
        <Field label="Bank"><input name="bankName" defaultValue={v(e?.bankName)} className="input" /></Field>
        <Field label="Account no."><input name="bankAccountNo" defaultValue={v(e?.bankAccountNo)} className="input" /></Field>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="nhfMember" defaultChecked={e?.nhfMember} /> Contributes to the National Housing Fund</label>
      {e && <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={e.active} /> Active (included in pay runs)</label>}
      <SubmitButton>{e ? "Save employee" : "Add employee"}</SubmitButton>
    </form>
  );
}
