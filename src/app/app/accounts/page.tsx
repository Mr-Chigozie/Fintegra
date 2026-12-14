import Link from "next/link";
import { db } from "@/lib/db";
import { can, requireTenant } from "@/lib/context";
import { netBalances } from "@/lib/services/ledger";
import { naturalBalance } from "@/lib/accounting/statements";
import { formatMoney } from "@/lib/accounting/money";
import { SUBTYPE_LABELS, type AccountType } from "@/lib/accounting/types";
import { Badge, Card, Flash, PageHeader, type SearchParams } from "@/components/ui";
import { AccountForm } from "./AccountForm";

export const metadata = { title: "Chart of accounts" };
const TYPES: [AccountType, string][] = [["ASSET", "Assets"], ["LIABILITY", "Liabilities"], ["EQUITY", "Equity"], ["INCOME", "Income"], ["EXPENSE", "Expenses"]];

export default async function Accounts({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireTenant();
  const [accounts, balances] = await Promise.all([
    db.account.findMany({ where: { tenantId: ctx.tenant.id }, orderBy: { code: "asc" } }),
    can(ctx, "reports.view") ? netBalances(ctx.tenant.id) : Promise.resolve(new Map<string, bigint>()),
  ]);
  const manage = can(ctx, "accounts.manage") && ctx.access.level === "FULL";
  return (
    <>
      <PageHeader title="Chart of accounts" subtitle={`${accounts.length} accounts · balances are cumulative posted balances in ${ctx.tenant.baseCurrency}`} />
      <Flash searchParams={searchParams} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {TYPES.map(([type, label]) => (
            <Card key={type} title={label} pad={false}>
              <table className="table">
                <thead><tr><th className="w-20">Code</th><th>Name</th><th>Classification</th><th className="text-right">Balance</th></tr></thead>
                <tbody>
                  {accounts.filter((a) => a.type === type).map((a) => (
                    <tr key={a.id} className={a.isActive ? "" : "opacity-50"}>
                      <td className="font-mono">{a.code}</td>
                      <td>
                        {manage ? <Link href={`/app/accounts/${a.id}`} className="link">{a.name}</Link> : a.name}{" "}
                        {!a.isActive && <Badge>inactive</Badge>} {!a.isPostable && <Badge color="blue">header</Badge>} {a.isSystem && <Badge color="slate">system</Badge>}
                      </td>
                      <td className="text-xs text-slate-500">{SUBTYPE_LABELS[a.subtype]}</td>
                      <td className="num">
                        <Link href={`/app/ledger?account=${a.id}`} className="hover:underline">{formatMoney(naturalBalance(a, balances.get(a.id) ?? 0n), undefined, { blankZero: true })}</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          ))}
        </div>
        {manage && (
          <div><Card title="Add account"><AccountForm /></Card></div>
        )}
      </div>
    </>
  );
}
