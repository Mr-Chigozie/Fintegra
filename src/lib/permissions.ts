export const PERMISSIONS = {
  "accounts.manage": "Create and edit chart of accounts",
  "journal.create": "Create and edit draft journals",
  "journal.approve": "Approve journals submitted by others",
  "journal.post": "Post journals to the ledger",
  "journal.reverse": "Reverse posted journals",
  "reports.view": "View ledger and financial reports",
  "periods.manage": "Lock, unlock and close accounting periods",
  "users.manage": "Manage users and roles",
  "settings.manage": "Manage company settings and dimensions",
  "audit.view": "View audit trail",
  "billing.manage": "View subscription and submit payments",
  "revenue.manage": "Customers, invoices and receipts",
  "expenditure.manage": "Suppliers, bills and payment requests",
  "documents.approve": "Act on approval-matrix steps assigned to your role",
  "budget.manage": "Prepare and submit budgets",
  "treasury.manage": "Bank accounts, statements, reconciliation and forecasts",
  "payroll.manage": "Employees and pay runs",
  "integrations.manage": "API keys, transaction rules and integration log",
  "policies.manage": "Approval matrix, account mappings and statutory policies",
  "data.import": "Import accounts, opening balances and master data",
  "tax.manage": "Tax schedules, filing exports and tax remittances",
  "reports.design": "Design report and table layouts",
  "consolidation.manage": "Group consolidation: members, eliminations and adjustments",
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

/** Roles created for every new company. Company admins can add more. */
export const SYSTEM_ROLES: { name: string; description: string; permissions: Permission[] }[] = [
  { name: "Company Administrator", description: "Full control of the company workspace", permissions: ALL_PERMISSIONS },
  {
    name: "Accountant",
    description: "Prepares and posts entries, runs reports",
    permissions: [
      "accounts.manage", "journal.create", "journal.post", "journal.reverse", "reports.view",
      "revenue.manage", "expenditure.manage", "budget.manage", "treasury.manage", "data.import", "tax.manage", "reports.design",
    ],
  },
  { name: "Approver", description: "Reviews and approves entries", permissions: ["journal.approve", "journal.post", "reports.view", "audit.view", "documents.approve"] },
  { name: "Payroll Officer", description: "Maintains employees and prepares pay runs", permissions: ["payroll.manage", "reports.view"] },
  { name: "Data Entry Clerk", description: "Prepares draft entries only", permissions: ["journal.create"] },
  { name: "Auditor (read-only)", description: "Read-only access to ledger, reports and audit trail", permissions: ["reports.view", "audit.view"] },
];

/**
 * System roles take their permissions from SYSTEM_ROLES at runtime, so a
 * product upgrade that adds permissions reaches existing companies too.
 */
export function effectivePermissions(role: { name: string; isSystem: boolean; permissions: string[] }): Permission[] {
  if (role.isSystem) {
    const sys = SYSTEM_ROLES.find((r) => r.name === role.name);
    if (sys) return sys.permissions;
  }
  return role.permissions.filter((p): p is Permission => p in PERMISSIONS);
}
