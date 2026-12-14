import { Card, PageHeader } from "@/components/ui";
import { requireTenant } from "@/lib/context";
import { CAPABILITY_AREAS, type CapabilityStatus } from "@/lib/capabilities";

export const metadata = { title: "Modules & readiness" };

const STATUS_STYLES: Record<CapabilityStatus, string> = {
  AVAILABLE: "bg-emerald-50 text-emerald-800",
  PARTIAL: "bg-amber-50 text-amber-800",
  PLANNED: "bg-slate-100 text-slate-700",
};

const STATUS_LABELS: Record<CapabilityStatus, string> = {
  AVAILABLE: "Available",
  PARTIAL: "Partial",
  PLANNED: "Planned",
};

export default async function ModulesPage() {
  await requireTenant();

  const counts = CAPABILITY_AREAS.flatMap((area) => area.capabilities).reduce(
    (result, capability) => {
      result[capability.status] += 1;
      return result;
    },
    { AVAILABLE: 0, PARTIAL: 0, PLANNED: 0 } satisfies Record<CapabilityStatus, number>,
  );

  return (
    <>
      <PageHeader
        title="Enterprise financial management"
        subtitle="Module catalogue and capability readiness. Planned items are not operational features; the status below describes the current product."
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        {(["AVAILABLE", "PARTIAL", "PLANNED"] as const).map((status) => (
          <Card key={status}>
            <div className="text-sm text-slate-500">{STATUS_LABELS[status]}</div>
            <div className="mt-1 text-2xl font-semibold">{counts[status]}</div>
            <div className="text-xs text-slate-500">capabilities</div>
          </Card>
        ))}
      </div>
      <div className="space-y-5">
        {CAPABILITY_AREAS.map((area) => (
          <Card key={area.name} title={area.name} pad={false}>
            <div className="divide-y divide-slate-100">
              {area.capabilities.map((capability) => (
                <div key={capability.name} className="grid gap-2 px-5 py-4 sm:grid-cols-[minmax(12rem,0.8fr)_7rem_minmax(0,2fr)] sm:items-start">
                  <div className="font-medium text-slate-800">{capability.name}</div>
                  <span className={`w-fit rounded-full px-2.5 py-1 text-xs font-medium ${STATUS_STYLES[capability.status]}`}>
                    {STATUS_LABELS[capability.status]}
                  </span>
                  <div className="text-sm text-slate-600">
                    <p>{capability.current}</p>
                    {capability.nextStep && <p className="mt-1 text-slate-500">Next: {capability.nextStep}</p>}
                  </div>
                </div>
              ))}
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}
