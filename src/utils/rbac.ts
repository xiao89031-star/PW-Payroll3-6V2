import { AdminRoleValue, BuiltInAdminRole, Language, RoleDefinition } from '../types';

export interface CmsPermissionMeta {
  id: string;
  label: string;
  labelZh: string;
  category: 'core' | 'payroll_tax' | 'leave' | 'system';
  description: string;
  descriptionZh: string;
  viewerAllowed?: boolean;
}

export const CMS_PERMISSIONS: readonly CmsPermissionMeta[] = [
  {
    id: 'employees',
    label: 'Employees',
    labelZh: '员工档案管理',
    category: 'core',
    description: 'View and manage employee directory profiles',
    descriptionZh: '查看与维护员工档案信息',
    viewerAllowed: true,
  },
  {
    id: 'payroll',
    label: 'Monthly Payroll',
    labelZh: '月度薪资管理',
    category: 'payroll_tax',
    description: 'Manage monthly payroll cycles, Excel imports, and salary records',
    descriptionZh: '管理月度薪资周期、表格导入及工资记录',
    viewerAllowed: true,
  },
  {
    id: 'tax_settings',
    label: 'Tax & FX Settings',
    labelZh: '税率与汇率设置',
    category: 'payroll_tax',
    description: 'Configure USD/KHR exchange rate, salary tax brackets, and Social Security',
    descriptionZh: '配置 USD/KHR 汇率、个人薪资税阶及社保扣款规则',
    viewerAllowed: false,
  },
  {
    id: 'telegram_send',
    label: 'Send Telegram',
    labelZh: '发送 Telegram 工资单',
    category: 'payroll_tax',
    description: 'Send salary notifications to employees via Telegram bot',
    descriptionZh: '通过 Telegram 机器人向员工发送工资单通知',
    viewerAllowed: false,
  },
  {
    id: 'audit_logs',
    label: 'Audit Logs',
    labelZh: '操作审计日志',
    category: 'system',
    description: 'View system activity and security audit logs',
    descriptionZh: '查看系统操作与安全审计日志',
    viewerAllowed: true,
  },
  {
    id: 'leave_view',
    label: 'Leave View',
    labelZh: '查看年假与请假',
    category: 'leave',
    description: 'View annual leave balances and leave requests',
    descriptionZh: '查看员工年假余额与请假申请记录',
    viewerAllowed: true,
  },
  {
    id: 'leave_requests',
    label: 'Leave Requests',
    labelZh: '提交/管理请假申请',
    category: 'leave',
    description: 'Create and submit employee leave requests',
    descriptionZh: '创建与提交员工请假申请',
    viewerAllowed: false,
  },
  {
    id: 'leave_approve',
    label: 'Approve Leave',
    labelZh: '审批请假申请',
    category: 'leave',
    description: 'Approve or reject employee leave requests',
    descriptionZh: '批准或驳回员工请假申请',
    viewerAllowed: false,
  },
  {
    id: 'leave_adjust',
    label: 'Adjust Balance',
    labelZh: '调整假期余额',
    category: 'leave',
    description: 'Manually adjust employee annual leave balances',
    descriptionZh: '手动调整员工年假余额',
    viewerAllowed: false,
  },
  {
    id: 'leave_policies',
    label: 'Leave Policies',
    labelZh: '配置年假政策',
    category: 'leave',
    description: 'Create, edit, and assign annual leave policies',
    descriptionZh: '创建、修改与分配年假政策',
    viewerAllowed: false,
  },
  {
    id: 'leave_expire',
    label: 'Year-End Expire',
    labelZh: '年末年假清零',
    category: 'leave',
    description: 'Preview and execute year-end annual leave expiration',
    descriptionZh: '预览并执行年末剩余年假清零',
    viewerAllowed: false,
  },
] as const;

export const ALL_ASSIGNABLE_PERMISSION_IDS: string[] = CMS_PERMISSIONS.map((p) => p.id);

export const ALL_SUPERADMIN_PERMISSIONS: string[] = [
  ...ALL_ASSIGNABLE_PERMISSION_IDS,
  'telegram_settings',
  'admin_manage',
];

export const VIEWER_ALLOWED_PERMISSIONS: string[] = CMS_PERMISSIONS.filter((p) => p.viewerAllowed).map(
  (p) => p.id
);

export const SYSTEM_ROLE_IDS: readonly BuiltInAdminRole[] = [
  'superadmin',
  'hr_manager',
  'hr_staff',
  'viewer',
] as const;

export const DEFAULT_HR_MANAGER_PERMISSIONS: string[] = [
  'employees',
  'payroll',
  'telegram_send',
  'audit_logs',
  'leave_view',
  'leave_requests',
  'leave_approve',
];

export const DEFAULT_HR_STAFF_PERMISSIONS: string[] = [
  'employees',
  'payroll',
  'leave_view',
  'leave_requests',
];

export const DEFAULT_VIEWER_PERMISSIONS: string[] = [
  'employees',
  'payroll',
  'leave_view',
  'audit_logs',
];

export const DEFAULT_ROLE_DEFINITIONS: Record<BuiltInAdminRole, RoleDefinition> = {
  superadmin: {
    id: 'superadmin',
    roleId: 'superadmin',
    name: 'Super Admin',
    description: 'Full access to all CMS modules, RBAC role configuration, and system settings.',
    permissions: [...ALL_SUPERADMIN_PERMISSIONS],
    isSystem: true,
    isReadOnly: false,
  },
  hr_manager: {
    id: 'hr_manager',
    roleId: 'hr_manager',
    name: 'HR Manager',
    description: 'Manages employees, monthly payroll, Telegram notifications, and leave approvals.',
    permissions: [...DEFAULT_HR_MANAGER_PERMISSIONS],
    isSystem: true,
    isReadOnly: false,
  },
  hr_staff: {
    id: 'hr_staff',
    roleId: 'hr_staff',
    name: 'HR Staff',
    description: 'Handles day-to-day employee records, payroll entries, and leave requests.',
    permissions: [...DEFAULT_HR_STAFF_PERMISSIONS],
    isSystem: true,
    isReadOnly: false,
  },
  viewer: {
    id: 'viewer',
    roleId: 'viewer',
    name: 'Viewer (Read-Only)',
    description: 'Read-only access to inspect allowed modules without making changes.',
    permissions: [...DEFAULT_VIEWER_PERMISSIONS],
    isSystem: true,
    isReadOnly: true,
  },
};

export function isSystemRoleId(roleId: string): roleId is BuiltInAdminRole {
  return (SYSTEM_ROLE_IDS as readonly string[]).includes(roleId);
}

export function normalizeRoleId(rawRole: unknown): AdminRoleValue {
  if (typeof rawRole !== 'string') return 'hr_manager';
  const cleaned = rawRole.trim().toLowerCase();
  if (!cleaned) return 'hr_manager';
  if (cleaned === 'superadmin' || cleaned === 'hr_manager' || cleaned === 'hr_staff' || cleaned === 'viewer') {
    return cleaned;
  }
  if (/^[a-z0-9_-]{1,64}$/.test(cleaned)) {
    return cleaned;
  }
  return 'hr_manager';
}

export function slugifyRoleName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return slug;
}

export function sanitizeRolePermissions(
  roleId: string,
  rawPermissions: unknown,
  isReadOnly?: boolean
): string[] {
  const normalizedRole = normalizeRoleId(roleId);
  if (normalizedRole === 'superadmin') {
    return [...ALL_SUPERADMIN_PERMISSIONS];
  }
  const input = Array.isArray(rawPermissions) ? rawPermissions : [];
  const allowedSet = new Set(
    normalizedRole === 'viewer' || isReadOnly
      ? VIEWER_ALLOWED_PERMISSIONS
      : ALL_ASSIGNABLE_PERMISSION_IDS
  );
  const seen = new Set<string>();
  for (const item of input) {
    if (typeof item === 'string' && allowedSet.has(item)) {
      seen.add(item);
    }
  }
  return Array.from(seen);
}

export function buildRolesMap(customOrPersistedRoles?: RoleDefinition[] | null): Record<string, RoleDefinition> {
  const map: Record<string, RoleDefinition> = {};
  for (const key of SYSTEM_ROLE_IDS) {
    const def = DEFAULT_ROLE_DEFINITIONS[key];
    map[key] = {
      ...def,
      permissions: [...def.permissions],
    };
  }

  if (Array.isArray(customOrPersistedRoles)) {
    for (const item of customOrPersistedRoles) {
      if (!item || typeof item !== 'object') continue;
      const roleId = normalizeRoleId(item.roleId || item.id);
      if (!roleId) continue;

      if (roleId === 'superadmin') {
        map.superadmin = {
          ...DEFAULT_ROLE_DEFINITIONS.superadmin,
          permissions: [...ALL_SUPERADMIN_PERMISSIONS],
          updatedAt: item.updatedAt,
          updatedBy: item.updatedBy,
        };
        continue;
      }

      const fallbackDef = isSystemRoleId(roleId) ? DEFAULT_ROLE_DEFINITIONS[roleId] : undefined;
      const isReadOnly = roleId === 'viewer' ? true : Boolean(item.isReadOnly);
      map[roleId] = {
        id: roleId,
        roleId,
        name:
          (typeof item.name === 'string' && item.name.trim()) ||
          fallbackDef?.name ||
          roleId.replace(/_/g, ' '),
        description:
          typeof item.description === 'string'
            ? item.description
            : fallbackDef?.description || '',
        permissions: sanitizeRolePermissions(roleId, item.permissions, isReadOnly),
        isSystem: isSystemRoleId(roleId) ? true : Boolean(item.isSystem),
        isReadOnly,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        updatedBy: item.updatedBy,
      };
    }
  }

  return map;
}

export function getSortedRolesList(rolesMap: Record<string, RoleDefinition>): RoleDefinition[] {
  const ordered: RoleDefinition[] = [];
  for (const sysId of SYSTEM_ROLE_IDS) {
    if (rolesMap[sysId]) {
      ordered.push(rolesMap[sysId]);
    }
  }
  const custom = Object.values(rolesMap)
    .filter((r) => !isSystemRoleId(r.roleId))
    .sort((a, b) => a.name.localeCompare(b.name));
  return [...ordered, ...custom];
}

export function resolveEffectivePermissionsForRole(
  role: AdminRoleValue | null | undefined,
  rolesMap?: Record<string, RoleDefinition>
): {
  roleId: AdminRoleValue | null;
  roleName: string;
  permissions: string[];
  isSuperAdmin: boolean;
  isReadOnly: boolean;
} {
  if (!role) {
    return {
      roleId: null,
      roleName: '',
      permissions: [],
      isSuperAdmin: false,
      isReadOnly: false,
    };
  }

  const roleId = normalizeRoleId(role);
  if (roleId === 'superadmin') {
    return {
      roleId: 'superadmin',
      roleName: 'Super Admin',
      permissions: [...ALL_SUPERADMIN_PERMISSIONS],
      isSuperAdmin: true,
      isReadOnly: false,
    };
  }

  const map = rolesMap || buildRolesMap();
  const matched = map[roleId];
  if (!matched) {
    // Unknown/deleted custom role fails closed with zero permissions
    return {
      roleId,
      roleName: roleId,
      permissions: [],
      isSuperAdmin: false,
      isReadOnly: false,
    };
  }

  const isReadOnly = roleId === 'viewer' || Boolean(matched.isReadOnly);
  return {
    roleId,
    roleName: matched.name,
    permissions: sanitizeRolePermissions(roleId, matched.permissions, isReadOnly),
    isSuperAdmin: false,
    isReadOnly,
  };
}

export function getDefaultPermissionsForRole(role: AdminRoleValue): string[] {
  return resolveEffectivePermissionsForRole(role).permissions;
}

export function formatRoleDisplayName(
  role: AdminRoleValue | null | undefined,
  rolesMap?: Record<string, RoleDefinition>,
  language: Language = 'en'
): string {
  if (!role) return '';
  const roleId = normalizeRoleId(role);
  if (language === 'zh') {
    if (roleId === 'superadmin') return '超级管理员';
    if (roleId === 'hr_manager') return 'HR 经理';
    if (roleId === 'hr_staff') return 'HR 专员';
    if (roleId === 'viewer') return '只读审计员';
  }
  const map = rolesMap || buildRolesMap();
  return map[roleId]?.name || DEFAULT_ROLE_DEFINITIONS[roleId as BuiltInAdminRole]?.name || roleId;
}
