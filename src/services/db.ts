import {
  collection,
  doc,
  getDocs,
  getDoc,
  getDocFromServer,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  writeBatch,
  runTransaction,
  deleteField,
  onSnapshot,
  Unsubscribe,
} from 'firebase/firestore';
import { db, auth, handleFirestoreError, OperationType } from '../firebase';
import {
  Admin,
  AdminRoleValue,
  AdminStatus,
  AnnualLeavePolicy,
  Employee,
  EmployeeLeaveBalance,
  LeaveBalanceTransaction,
  LeaveExpirationRun,
  LeavePolicyChangeLog,
  LeaveRequest,
  LeaveType,
  PayrollMonth,
  PayrollRecord,
  PayrollTaxSettings,
  PayrollTaxSnapshot,
  RoleDefinition,
  AuditLog,
  TelegramSettings,
  MessageLog,
  ConfirmationRecord,
  MessageStatus,
} from '../types';
import { getTelegramBindingStatus } from '../utils/excelParser';
import { buildAdminAuthHeaders, getApiUrl } from '../utils/apiClient';
import {
  buildPayrollAuditDiff,
  buildSyncedProfileUpdateForRecord,
  calculatePayrollBreakdown,
  mergeImportedPayrollRecords,
  sanitizeCustomSalaryItems,
  sanitizeOvertimeRecords,
} from '../utils/payrollCalculator';
import {
  DEFAULT_PAYROLL_TAX_SETTINGS,
  normalizePayrollTaxSettings,
  sanitizePayrollTaxSnapshot,
  validatePayrollTaxSettings,
} from '../utils/payrollTaxEngine';
import {
  aggregateEmployeeLeaveDaysForMonth,
  buildLeaveExpirationPreview,
  buildLeaveMigrationPreview,
  calculateAnnualLeaveEntitlement,
  daysBetweenInclusive,
  evaluateLeaveRequestBalance,
  getAffectedPayrollMonths,
  getNextLeaveYearPeriod,
  parseIsoDateParts,
  resolveLeaveYearPeriod,
  roundToTwoDecimals,
} from '../utils/leaveCalculator';
import {
  buildCleanEmployeeCreatePayload,
  buildCleanEmployeeUpdatePayload,
  extractUserFriendlyFirestoreError,
  OptionalEmployeeStringField,
  sanitizeLeavePolicyForFirestore,
} from '../utils/employeePayload';
import {
  buildRolesMap,
  DEFAULT_ROLE_DEFINITIONS,
  getDefaultPermissionsForRole,
  getSortedRolesList,
  isSystemRoleId,
  normalizeRoleId,
  sanitizeRolePermissions,
  slugifyRoleName,
  SYSTEM_ROLE_IDS,
} from '../utils/rbac';

export { getDefaultPermissionsForRole };

export const BOOTSTRAP_ADMIN_EMAIL = 'tttaaa220011@gmail.com';
export const BOOTSTRAP_ADMIN_EMAILS = ['tttaaa220011@gmail.com', 'xiao89031@gmail.com'];

export function isBootstrapAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  return BOOTSTRAP_ADMIN_EMAILS.includes(email.toLowerCase().trim());
}

// ---------------------- ADMIN SERVICE ----------------------

// Local storage cache keys for offline/demo robustness
const STORAGE_KEYS = {
  EMPLOYEES: 'hr_cms_employees_cache',
  MONTHS: 'hr_cms_months_cache',
  RECORDS: 'hr_cms_records_cache',
  AUDIT: 'hr_cms_audit_cache',
  ADMINS: 'hr_cms_admins_cache',
  ROLES: 'hr_cms_roles_cache',
  TELEGRAM_SETTINGS: 'hr_cms_telegram_settings_cache',
  PAYROLL_TAX_SETTINGS: 'hr_cms_payroll_tax_settings_cache',
  CONFIRMATIONS: 'hr_cms_confirmations_cache',
  MESSAGE_LOGS: 'hr_cms_message_logs_cache',
  TELEGRAM_UPDATES: 'hr_cms_telegram_updates_cache',
  LEAVE_POLICIES: 'hr_cms_leave_policies_cache',
  LEAVE_BALANCES: 'hr_cms_leave_balances_cache',
  LEAVE_POLICY_LOGS: 'hr_cms_leave_policy_logs_cache',
  LEAVE_REQUESTS: 'hr_cms_leave_requests_cache',
  LEAVE_TRANSACTIONS: 'hr_cms_leave_transactions_cache',
  LEAVE_EXPIRATION_RUNS: 'hr_cms_leave_expiration_runs_cache',
};

function getLocal<T>(key: string, defaultVal: T): T {
  try {
    if (typeof localStorage === 'undefined') return defaultVal;
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : defaultVal;
  } catch {
    return defaultVal;
  }
}

function setLocal<T>(key: string, val: T): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, JSON.stringify(val));
  } catch {}
}

export interface AdminProfileCheckResult {
  isAuthorized: boolean;
  isDisabled?: boolean;
  role: AdminRoleValue | null;
  admin?: Admin;
}

function sanitizeAdminDocForRbac(docId: string, data: Record<string, unknown>, fallbackEmail?: string): Admin {
  const { permissions: _ignoredLegacyPerms, ...rest } = data;
  const role = normalizeRoleId(data.role);
  const status: AdminStatus = data.status === 'disabled' ? 'disabled' : 'active';
  const email = (typeof data.email === 'string' && data.email.trim() ? data.email : fallbackEmail || '')
    .toLowerCase()
    .trim();
  return {
    ...(rest as Omit<Admin, 'id' | 'email' | 'role' | 'status'>),
    id: docId,
    email,
    role,
    status,
  };
}

export async function getAdminProfile(
  email: string | null | undefined,
  uid?: string | null
): Promise<AdminProfileCheckResult> {
  if (!email) return { isAuthorized: false, isDisabled: false, role: null };
  const normalizedEmail = email.toLowerCase().trim();

  if (isBootstrapAdminEmail(normalizedEmail)) {
    return {
      isAuthorized: true,
      isDisabled: false,
      role: 'superadmin',
      admin: {
        id: normalizedEmail,
        email: normalizedEmail,
        role: 'superadmin',
        status: 'active',
      },
    };
  }

  const mapDoc = (docId: string, data: Omit<Admin, 'id'>): AdminProfileCheckResult => {
    const adminObj = sanitizeAdminDocForRbac(docId, data as Record<string, unknown>, normalizedEmail);

    if (adminObj.status === 'disabled') {
      return {
        isAuthorized: false,
        isDisabled: true,
        role: null,
        admin: adminObj,
      };
    }

    return {
      isAuthorized: true,
      isDisabled: false,
      role: adminObj.role,
      admin: adminObj,
    };
  };

  try {
    // 1. Canonical lookup by normalized email doc ID (/admins/{email})
    const directSnap = await getDoc(doc(db, 'admins', normalizedEmail));
    if (directSnap.exists()) {
      return mapDoc(directSnap.id, directSnap.data() as Omit<Admin, 'id'>);
    }

    // 2. Direct UID fallback lookup (permitted by allow get)
    if (uid) {
      const uidSnap = await getDoc(doc(db, 'admins', uid));
      if (uidSnap.exists()) {
        return mapDoc(uidSnap.id, uidSnap.data() as Omit<Admin, 'id'>);
      }
    }
  } catch (error) {
    console.warn('Error checking admin profile in Firestore:', error);
  }

  return { isAuthorized: false, isDisabled: false, role: null };
}

/**
 * Real-time listener for the signed-in admin's own /admins/{email} document.
 * Immediately revokes access if the Super Admin disables or deletes the account.
 */
export function subscribeOwnAdminProfile(
  email: string,
  uid: string | null | undefined,
  onUpdate: (result: AdminProfileCheckResult) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const normalizedEmail = email.toLowerCase().trim();
  if (isBootstrapAdminEmail(normalizedEmail)) {
    onUpdate({
      isAuthorized: true,
      isDisabled: false,
      role: 'superadmin',
      admin: {
        id: normalizedEmail,
        email: normalizedEmail,
        role: 'superadmin',
        status: 'active',
      },
    });
    return () => {};
  }

  return onSnapshot(
    doc(db, 'admins', normalizedEmail),
    async (snap) => {
      if (snap.exists()) {
        const adminObj = sanitizeAdminDocForRbac(
          snap.id,
          snap.data() as Record<string, unknown>,
          normalizedEmail
        );
        if (adminObj.status === 'disabled') {
          onUpdate({ isAuthorized: false, isDisabled: true, role: null, admin: adminObj });
        } else {
          onUpdate({ isAuthorized: true, isDisabled: false, role: adminObj.role, admin: adminObj });
        }
        return;
      }

      if (uid) {
        try {
          const fallback = await getAdminProfile(normalizedEmail, uid);
          onUpdate(fallback);
          return;
        } catch {
          // Fall through to unauthorized
        }
      }
      onUpdate({ isAuthorized: false, isDisabled: false, role: null });
    },
    (error) => {
      console.warn('Real-time admin profile subscription warning:', error);
      if (onError) onError(error);
    }
  );
}

export async function checkIsAdmin(email: string | null | undefined): Promise<boolean> {
  const profile = await getAdminProfile(email);
  return profile.isAuthorized;
}

function normalizeAdminSnapshot(snapshot: { forEach: (cb: (docSnap: any) => void) => void }): {
  list: Admin[];
  legacyDocs: Array<{ docId: string; admin: Admin }>;
} {
  const byEmail = new Map<string, Admin>();
  const legacyDocs: Array<{ docId: string; admin: Admin }> = [];

  snapshot.forEach((docSnap: any) => {
    const data = docSnap.data() as Record<string, unknown>;
    const normEmail = (typeof data.email === 'string' ? data.email : '').toLowerCase().trim();
    if (!normEmail) return;

    const item = sanitizeAdminDocForRbac(docSnap.id, data, normEmail);

    const existing = byEmail.get(normEmail);
    if (!existing || docSnap.id === normEmail) {
      byEmail.set(normEmail, item);
    }

    if (docSnap.id !== normEmail) {
      legacyDocs.push({ docId: docSnap.id, admin: item });
    }
  });

  return {
    list: Array.from(byEmail.values()).sort((a, b) => a.email.localeCompare(b.email)),
    legacyDocs,
  };
}

export async function getAdmins(): Promise<Admin[]> {
  try {
    const snapshot = await getDocs(collection(db, 'admins'));
    const { list, legacyDocs } = normalizeAdminSnapshot(snapshot);

    // Seamlessly migrate any legacy underscore-keyed admin docs to /admins/{email}
    for (const legacy of legacyDocs) {
      const canonicalId = legacy.admin.email;
      const canonicalRef = doc(db, 'admins', canonicalId);
      const canonicalSnap = await getDoc(canonicalRef);
      if (!canonicalSnap.exists()) {
        await setDoc(canonicalRef, {
          email: canonicalId,
          name: legacy.admin.name || '',
          role: legacy.admin.role,
          status: legacy.admin.status || 'active',
          createdAt: legacy.admin.createdAt || new Date().toISOString(),
        });
      }
    }

    setLocal(STORAGE_KEYS.ADMINS, list);
    return list;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'admins');
  }
}

export function subscribeAdmins(
  onData: (admins: Admin[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'admins'),
    (snapshot) => {
      const { list } = normalizeAdminSnapshot(snapshot);
      setLocal(STORAGE_KEYS.ADMINS, list);
      onData(list);
    },
    (error) => {
      if (onError) onError(error);
    }
  );
}

export async function addAdmin(admin: Admin, actedByEmail?: string): Promise<void> {
  const normalizedEmail = admin.email.toLowerCase().trim();
  if (!normalizedEmail) {
    throw new Error('Admin email is required.');
  }

  const id = normalizedEmail;
  const now = new Date().toISOString();
  const actor = actedByEmail || auth.currentUser?.email || 'superadmin';
  const status: AdminStatus = admin.status === 'disabled' ? 'disabled' : 'active';
  const role = normalizeRoleId(admin.role);

  const record: Record<string, unknown> = {
    email: normalizedEmail,
    name: (admin.name || '').trim(),
    role,
    status,
    createdAt: admin.createdAt || now,
    updatedAt: now,
    updatedBy: actor,
    ...(typeof admin.skipEmailVerification === 'boolean'
      ? { skipEmailVerification: admin.skipEmailVerification }
      : {}),
    ...(typeof admin.createdBySuperAdmin === 'boolean'
      ? { createdBySuperAdmin: admin.createdBySuperAdmin }
      : {}),
    ...(typeof admin.authProvisionedBy === 'string' && admin.authProvisionedBy.trim()
      ? { authProvisionedBy: admin.authProvisionedBy.trim().toLowerCase() }
      : {}),
  };

  try {
    const ref = doc(db, 'admins', id);
    let existed = false;
    try {
      const existing = await getDoc(ref);
      existed = existing.exists();
    } catch {
      // Do not fail the write if the optional pre-read check encounters a transient offline state
      existed = false;
    }
    await setDoc(ref, record, { merge: true });
    const local = getLocal<Admin[]>(STORAGE_KEYS.ADMINS, []);
    const filtered = local.filter(a => a.email.toLowerCase() !== normalizedEmail);
    setLocal(STORAGE_KEYS.ADMINS, [...filtered, { id, ...(record as Omit<Admin, 'id'>) }]);

    await addAuditLog(
      existed ? 'admin_updated' : 'admin_added',
      `${existed ? 'Updated' : 'Added'} admin ${normalizedEmail} (Role: ${role}, Status: ${status})`,
      actor
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `admins/${id}`);
  }
}

/**
 * Best-effort background sync for the bootstrap Super Admin document.
 * Skips redundant writes when the active superadmin record already exists and
 * ignores transient offline states without emitting false Firestore errors.
 */
export async function ensureBootstrapAdminRecord(email: string, name?: string): Promise<void> {
  const normalizedEmail = email.toLowerCase().trim();
  if (!normalizedEmail || !isBootstrapAdminEmail(normalizedEmail)) return;

  try {
    const ref = doc(db, 'admins', normalizedEmail);
    const existing = await getDoc(ref);
    if (existing.exists()) {
      const data = existing.data() as Partial<Admin>;
      if (data.role === 'superadmin' && data.status === 'active') {
        return;
      }
    }
    const now = new Date().toISOString();
    await setDoc(
      ref,
      {
        email: normalizedEmail,
        name: (name || 'Super Admin').trim(),
        role: 'superadmin',
        status: 'active',
        createdAt: now,
        updatedAt: now,
        updatedBy: normalizedEmail,
      },
      { merge: true }
    );
  } catch {
    // Non-blocking: bootstrap superadmin is already authorized directly by Firestore rules
  }
}

// ---------------------- CENTRALIZED ROLES (RBAC) ----------------------

export async function getRoles(): Promise<RoleDefinition[]> {
  if (isUnauthenticatedDemoMode()) {
    const cached = getLocal<RoleDefinition[]>(STORAGE_KEYS.ROLES, []);
    return getSortedRolesList(buildRolesMap(cached));
  }
  try {
    const snapshot = await getDocs(collection(db, 'roles'));
    const docs: RoleDefinition[] = [];
    snapshot.forEach((docSnap) => {
      const data = docSnap.data() as Omit<RoleDefinition, 'id'>;
      docs.push({ id: docSnap.id, ...data, roleId: data.roleId || docSnap.id });
    });
    const sorted = getSortedRolesList(buildRolesMap(docs));
    setLocal(STORAGE_KEYS.ROLES, sorted);
    return sorted;
  } catch (error) {
    console.warn('Error loading roles from Firestore:', error);
    const cached = getLocal<RoleDefinition[]>(STORAGE_KEYS.ROLES, []);
    return getSortedRolesList(buildRolesMap(cached));
  }
}

export function subscribeRoles(
  onData: (roles: RoleDefinition[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'roles'),
    (snapshot) => {
      const docs: RoleDefinition[] = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data() as Omit<RoleDefinition, 'id'>;
        docs.push({ id: docSnap.id, ...data, roleId: data.roleId || docSnap.id });
      });
      const sorted = getSortedRolesList(buildRolesMap(docs));
      setLocal(STORAGE_KEYS.ROLES, sorted);
      onData(sorted);
    },
    (error) => {
      console.warn('Roles subscription warning:', error);
      if (onError) onError(error);
    }
  );
}

export async function ensureDefaultRolesSeeded(actedByEmail?: string): Promise<void> {
  if (isUnauthenticatedDemoMode() || !auth.currentUser) return;
  try {
    const snapshot = await getDocs(collection(db, 'roles'));
    const existingIds = new Set<string>();
    snapshot.forEach((d) => existingIds.add(d.id));
    const missing = SYSTEM_ROLE_IDS.filter((id) => !existingIds.has(id));
    if (missing.length === 0) return;

    const now = new Date().toISOString();
    const actor = actedByEmail || auth.currentUser.email || 'superadmin';
    const batch = writeBatch(db);
    for (const sysId of missing) {
      const def = DEFAULT_ROLE_DEFINITIONS[sysId];
      batch.set(doc(db, 'roles', sysId), {
        roleId: def.roleId,
        name: def.name,
        description: def.description || '',
        permissions: [...def.permissions],
        isSystem: true,
        isReadOnly: Boolean(def.isReadOnly),
        createdAt: now,
        updatedAt: now,
        updatedBy: actor,
      });
    }
    await batch.commit();
  } catch (error) {
    console.warn('Non-blocking default roles seed warning:', error);
  }
}

export async function saveRoleDefinition(
  input: {
    roleId?: string;
    name: string;
    description?: string;
    permissions: string[];
    isReadOnly?: boolean;
  },
  actedByEmail?: string
): Promise<RoleDefinition> {
  const cleanName = String(input.name || '').trim();
  if (!cleanName) {
    throw new Error('Role name is required.');
  }

  const rawRoleId = input.roleId ? normalizeRoleId(input.roleId) : slugifyRoleName(cleanName);
  const roleId = rawRoleId && /^[a-z0-9_-]{1,64}$/.test(rawRoleId) ? rawRoleId : '';
  if (!roleId) {
    throw new Error('Role identifier must contain letters or numbers.');
  }

  if (roleId === 'superadmin') {
    throw new Error('Super Admin always has full access and cannot be restricted.');
  }

  const isSystem = isSystemRoleId(roleId);
  const fallbackDef = isSystem ? DEFAULT_ROLE_DEFINITIONS[roleId] : undefined;
  const isReadOnly = roleId === 'viewer' ? true : Boolean(input.isReadOnly);
  const permissions = sanitizeRolePermissions(roleId, input.permissions, isReadOnly);
  const now = new Date().toISOString();
  const actor = actedByEmail || auth.currentUser?.email || 'superadmin';

  const firestorePayload: Record<string, unknown> = {
    roleId,
    name: cleanName.slice(0, 80),
    description: String(input.description ?? fallbackDef?.description ?? '').trim().slice(0, 300),
    permissions,
    isSystem,
    isReadOnly,
    updatedAt: now,
    updatedBy: actor,
  };

  if (isUnauthenticatedDemoMode()) {
    const existing = getLocal<RoleDefinition[]>(STORAGE_KEYS.ROLES, []);
    const map = buildRolesMap(existing);
    const createdAt = map[roleId]?.createdAt || now;
    const saved: RoleDefinition = {
      id: roleId,
      roleId,
      name: firestorePayload.name as string,
      description: firestorePayload.description as string,
      permissions,
      isSystem,
      isReadOnly,
      createdAt,
      updatedAt: now,
      updatedBy: actor,
    };
    const nextList = getSortedRolesList({ ...map, [roleId]: saved });
    setLocal(STORAGE_KEYS.ROLES, nextList);
    await addAuditLog(
      'role_permissions_updated',
      `Updated role "${saved.name}" (${roleId}) permissions: ${permissions.join(', ') || 'none'}`,
      actor
    );
    return saved;
  }

  try {
    const ref = doc(db, 'roles', roleId);
    let createdAt = now;
    try {
      const existingSnap = await getDoc(ref);
      if (existingSnap.exists()) {
        const existingData = existingSnap.data() as Partial<RoleDefinition>;
        if (typeof existingData.createdAt === 'string' && existingData.createdAt) {
          createdAt = existingData.createdAt;
        }
      }
    } catch {
      // Proceed cleanly
    }

    const fullPayload: Record<string, unknown> = { ...firestorePayload, createdAt };
    await setDoc(ref, fullPayload, { merge: true });

    const saved: RoleDefinition = {
      id: roleId,
      roleId,
      name: firestorePayload.name as string,
      description: firestorePayload.description as string,
      permissions,
      isSystem,
      isReadOnly,
      createdAt,
      updatedAt: now,
      updatedBy: actor,
    };

    const existingLocal = getLocal<RoleDefinition[]>(STORAGE_KEYS.ROLES, []);
    const map = buildRolesMap(existingLocal);
    setLocal(STORAGE_KEYS.ROLES, getSortedRolesList({ ...map, [roleId]: saved }));

    await addAuditLog(
      'role_permissions_updated',
      `Updated role "${saved.name}" (${roleId}) permissions: ${permissions.join(', ') || 'none'}`,
      actor
    );
    return saved;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `roles/${roleId}`);
  }
}

export async function deleteRoleDefinition(roleIdInput: string, actedByEmail?: string): Promise<void> {
  const roleId = normalizeRoleId(roleIdInput);
  if (isSystemRoleId(roleId)) {
    throw new Error('Built-in system roles cannot be deleted.');
  }

  const actor = actedByEmail || auth.currentUser?.email || 'superadmin';

  if (isUnauthenticatedDemoMode()) {
    const existing = getLocal<RoleDefinition[]>(STORAGE_KEYS.ROLES, []);
    setLocal(
      STORAGE_KEYS.ROLES,
      existing.filter((r) => r.roleId !== roleId && r.id !== roleId)
    );
    await addAuditLog('role_deleted', `Deleted custom role (${roleId})`, actor);
    return;
  }

  try {
    const assignedSnap = await getDocs(
      query(collection(db, 'admins'), where('role', '==', roleId), limit(1))
    );
    if (!assignedSnap.empty) {
      throw new Error('Cannot delete this role while one or more admins are assigned to it. Reassign them first.');
    }

    await deleteDoc(doc(db, 'roles', roleId));
    const existing = getLocal<RoleDefinition[]>(STORAGE_KEYS.ROLES, []);
    setLocal(
      STORAGE_KEYS.ROLES,
      existing.filter((r) => r.roleId !== roleId && r.id !== roleId)
    );
    await addAuditLog('role_deleted', `Deleted custom role (${roleId})`, actor);
  } catch (error) {
    if (error instanceof Error && error.message.includes('Cannot delete this role')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.DELETE, `roles/${roleId}`);
  }
}

export async function updateAdminStatus(
  adminId: string,
  email: string,
  nextStatus: AdminStatus,
  actedByEmail?: string
): Promise<void> {
  const normalizedEmail = (email || adminId).toLowerCase().trim();
  if (!normalizedEmail) {
    throw new Error('Admin email is required.');
  }
  if (isBootstrapAdminEmail(normalizedEmail)) {
    throw new Error('Cannot disable the root Super Admin.');
  }

  const now = new Date().toISOString();
  const actor = actedByEmail || auth.currentUser?.email || 'superadmin';

  try {
    const canonicalRef = doc(db, 'admins', normalizedEmail);
    const payload: Record<string, unknown> = {
      email: normalizedEmail,
      status: nextStatus,
      updatedAt: now,
      updatedBy: actor,
      disabledAt: nextStatus === 'disabled' ? now : deleteField(),
    };
    await setDoc(canonicalRef, payload, { merge: true });

    if (adminId && adminId !== normalizedEmail) {
      await deleteDoc(doc(db, 'admins', adminId)).catch(() => {});
    }

    const local = getLocal<Admin[]>(STORAGE_KEYS.ADMINS, []);
    setLocal(
      STORAGE_KEYS.ADMINS,
      local.map((a) =>
        a.email.toLowerCase() === normalizedEmail
          ? { ...a, status: nextStatus, updatedAt: now, updatedBy: actor }
          : a
      )
    );

    await addAuditLog(
      nextStatus === 'disabled' ? 'admin_disabled' : 'admin_enabled',
      `${nextStatus === 'disabled' ? 'Disabled' : 'Re-enabled'} admin access for ${normalizedEmail}`,
      actor
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `admins/${normalizedEmail}`);
  }
}

export async function deleteAdmin(
  adminId: string,
  email?: string,
  actedByEmail?: string
): Promise<void> {
  const normalizedEmail = (email || adminId).toLowerCase().trim();
  if (isBootstrapAdminEmail(normalizedEmail)) {
    throw new Error('Cannot remove the root Super Admin.');
  }

  const actor = actedByEmail || auth.currentUser?.email || 'superadmin';

  try {
    const idsToDelete = new Set<string>();
    if (adminId) idsToDelete.add(adminId);
    if (normalizedEmail) {
      idsToDelete.add(normalizedEmail);
      idsToDelete.add(normalizedEmail.replace(/[^a-z0-9]/g, '_'));
    }

    for (const targetId of idsToDelete) {
      if (isBootstrapAdminEmail(targetId)) continue;
      await deleteDoc(doc(db, 'admins', targetId));
    }

    const local = getLocal<Admin[]>(STORAGE_KEYS.ADMINS, []);
    setLocal(
      STORAGE_KEYS.ADMINS,
      local.filter(a => a.id !== adminId && a.email.toLowerCase() !== normalizedEmail)
    );

    await addAuditLog(
      'admin_deleted',
      `Deleted admin ${normalizedEmail} from HR Admin allowlist`,
      actor
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `admins/${adminId}`);
  }
}

// ---------------------- AUDIT LOGS ----------------------

export async function addAuditLog(action: string, details: string, adminEmail: string): Promise<void> {
  const logId = `log_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const entry: AuditLog = {
    logId,
    adminEmail: adminEmail || 'system',
    action,
    details,
    timestamp: new Date().toISOString(),
  };

  try {
    await setDoc(doc(db, 'auditLogs', logId), entry);
    const current = getLocal<AuditLog[]>(STORAGE_KEYS.AUDIT, []);
    setLocal(STORAGE_KEYS.AUDIT, [entry, ...current].slice(0, 50));
  } catch (error) {
    console.warn('Audit log write warning:', error);
    if (!auth.currentUser) {
      const current = getLocal<AuditLog[]>(STORAGE_KEYS.AUDIT, []);
      setLocal(STORAGE_KEYS.AUDIT, [entry, ...current].slice(0, 50));
    }
  }
}

export async function getAuditLogs(maxCount: number = 20): Promise<AuditLog[]> {
  if (isUnauthenticatedDemoMode()) {
    return getLocal<AuditLog[]>(STORAGE_KEYS.AUDIT, []).slice(0, maxCount);
  }
  try {
    const q = query(collection(db, 'auditLogs'), orderBy('timestamp', 'desc'), limit(maxCount));
    const snapshot = await getDocs(q);
    const list: AuditLog[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...(docSnap.data() as Omit<AuditLog, 'id'>) });
    });
    setLocal(STORAGE_KEYS.AUDIT, list);
    return list;
  } catch (error) {
    console.warn('Audit logs fetch warning:', error);
    return getLocal<AuditLog[]>(STORAGE_KEYS.AUDIT, []).slice(0, maxCount);
  }
}

export function subscribeAuditLogs(
  maxCount: number,
  onData: (logs: AuditLog[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(collection(db, 'auditLogs'), orderBy('timestamp', 'desc'), limit(maxCount));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: AuditLog[] = [];
      snapshot.forEach((docSnap) => {
        list.push({ id: docSnap.id, ...(docSnap.data() as Omit<AuditLog, 'id'>) });
      });
      setLocal(STORAGE_KEYS.AUDIT, list);
      onData(list);
    },
    (error) => {
      console.warn('Audit logs subscription warning:', error);
      if (onError) onError(error);
    }
  );
}

// ---------------------- EMPLOYEES SERVICE ----------------------

export async function getEmployees(): Promise<Employee[]> {
  if (isUnauthenticatedDemoMode()) {
    const cached = getLocal<Employee[]>(STORAGE_KEYS.EMPLOYEES, []);
    const harmonized = cached.map(e => ({
      ...e,
      position: e.position || e.department || 'Staff',
      department: e.department || e.position || 'Staff',
    }));
    return harmonized.sort((a, b) => a.employeeId.localeCompare(b.employeeId));
  }

  try {
    const snapshot = await getDocs(collection(db, 'employees'));
    const list: Employee[] = [];
    snapshot.forEach(docSnap => {
      const data = docSnap.data();
      const pos = data.position || data.department || 'Staff';
      const dept = data.department || data.position || 'Staff';
      list.push({ id: docSnap.id, ...data, position: pos, department: dept } as Employee);
    });
    const sorted = list.sort((a, b) => a.employeeId.localeCompare(b.employeeId));
    setLocal(STORAGE_KEYS.EMPLOYEES, sorted);
    return sorted;
  } catch (error) {
    if (auth.currentUser) {
      handleFirestoreError(error, OperationType.LIST, 'employees');
    }
    const cached = getLocal<Employee[]>(STORAGE_KEYS.EMPLOYEES, []);
    const harmonized = cached.map(e => ({
      ...e,
      position: e.position || e.department || 'Staff',
      department: e.department || e.position || 'Staff',
    }));
    return harmonized.sort((a, b) => a.employeeId.localeCompare(b.employeeId));
  }
}

export function subscribeEmployees(
  onData: (employees: Employee[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'employees'),
    (snapshot) => {
      const list: Employee[] = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data();
        const pos = data.position || data.department || 'Staff';
        const dept = data.department || data.position || 'Staff';
        list.push({ id: docSnap.id, ...data, position: pos, department: dept } as Employee);
      });
      const sorted = list.sort((a, b) => a.employeeId.localeCompare(b.employeeId));
      setLocal(STORAGE_KEYS.EMPLOYEES, sorted);
      onData(sorted);
    },
    (error) => {
      if (onError) onError(error);
      if (auth.currentUser) {
        try {
          handleFirestoreError(error, OperationType.LIST, 'employees');
        } catch {
          // Reported via onError
        }
      }
    }
  );
}

export async function checkDuplicateEmployeeId(employeeId: string, currentDocId?: string): Promise<boolean> {
  const normId = employeeId.trim().toUpperCase();
  const emps = await getEmployees();
  return emps.some(e => e.employeeId.trim().toUpperCase() === normId && e.id !== currentDocId);
}

export async function checkDuplicateTelegramChatId(chatId: string, currentDocId?: string): Promise<boolean> {
  const normChatId = chatId.trim();
  if (!normChatId) return false;
  const emps = await getEmployees();
  return emps.some(e => e.telegramChatId.trim() === normChatId && e.id !== currentDocId);
}

function isUnauthenticatedDemoMode(): boolean {
  return (
    !auth.currentUser &&
    typeof window !== 'undefined' &&
    window.location.search.includes('demo_admin=1')
  );
}

export async function addEmployee(emp: Omit<Employee, 'id'>, adminEmail: string): Promise<string> {
  const docId = `emp_${emp.employeeId.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_')}`;
  const now = new Date().toISOString();
  const data = buildCleanEmployeeCreatePayload(
    {
      ...(emp as Record<string, unknown>),
      updatedBy: typeof adminEmail === 'string' ? adminEmail : undefined,
    },
    now,
    docId
  );

  if (isUnauthenticatedDemoMode()) {
    const current = getLocal<Employee[]>(STORAGE_KEYS.EMPLOYEES, []);
    const filtered = current.filter(e => e.id !== docId && e.employeeId !== data.employeeId);
    setLocal(STORAGE_KEYS.EMPLOYEES, [...filtered, data]);
    await addAuditLog('employee_created', `Added employee ${data.employeeName} (${data.employeeId})`, adminEmail);
    return docId;
  }

  try {
    const docRef = doc(db, 'employees', docId);
    await setDoc(docRef, data);
    const current = getLocal<Employee[]>(STORAGE_KEYS.EMPLOYEES, []);
    const filtered = current.filter(e => e.id !== docId && e.employeeId !== data.employeeId);
    setLocal(STORAGE_KEYS.EMPLOYEES, [...filtered, data]);
    await addAuditLog('employee_created', `Added employee ${data.employeeName} (${data.employeeId})`, adminEmail);
    return docId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `employees/${docId}`);
  }
}

export async function updateEmployee(
  id: string,
  emp: Partial<Employee>,
  adminEmail: string,
  options?: { clearFields?: OptionalEmployeeStringField[] }
): Promise<void> {
  try {
    const now = new Date().toISOString();
    const { firestorePayload, localMergePayload, clearedFields } = buildCleanEmployeeUpdatePayload(
      emp as Record<string, unknown>,
      now,
      {
        adminEmail: typeof adminEmail === 'string' ? adminEmail : undefined,
        clearFields: options?.clearFields,
        deleteFieldMarker: () => deleteField(),
      }
    );

    if (!isUnauthenticatedDemoMode()) {
      const docRef = doc(db, 'employees', id);
      await updateDoc(docRef, firestorePayload);
    }

    const current = getLocal<Employee[]>(STORAGE_KEYS.EMPLOYEES, []);
    const existingEmp = current.find(item => item.id === id);
    const applyMerge = (base: Partial<Employee>): Employee => {
      const next: Record<string, unknown> = { ...base, ...localMergePayload };
      for (const field of clearedFields) {
        delete next[field];
      }
      return next as unknown as Employee;
    };
    const mergedEmp: Partial<Employee> = applyMerge(existingEmp || {});
    const updated = current.map(item => (item.id === id ? applyMerge(item) : item));
    setLocal(STORAGE_KEYS.EMPLOYEES, updated);

    // Sync Read-Only Employee Profile fields (姓名, 证件号, 岗位, ABA账户, ABA名称, Telegram) to existing payroll records
    const targetEmpId = mergedEmp.employeeId;
    if (targetEmpId) {
      const bindingStatus =
        mergedEmp.telegramChatId !== undefined
          ? getTelegramBindingStatus(mergedEmp.telegramChatId)
          : undefined;

      // Sync local cache payroll records
      const allCachedRecords = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
      let localChanged = false;
      for (const mId of Object.keys(allCachedRecords)) {
        allCachedRecords[mId] = allCachedRecords[mId].map(rec => {
          if (rec.employeeId?.toUpperCase() === targetEmpId.toUpperCase()) {
            localChanged = true;
            return {
              ...rec,
              ...buildSyncedProfileUpdateForRecord(rec, mergedEmp, bindingStatus),
              updatedDate: now,
            };
          }
          return rec;
        });
      }
      if (localChanged) {
        setLocal(STORAGE_KEYS.RECORDS, allCachedRecords);
      }

      // Sync Firestore payrollRecords matching employeeId
      if (!isUnauthenticatedDemoMode()) {
        try {
          const recQuery = query(
            collection(db, 'payrollRecords'),
            where('employeeId', '==', targetEmpId)
          );
          const recSnap = await getDocs(recQuery);
          if (!recSnap.empty) {
            const batch = writeBatch(db);
            recSnap.forEach(recDoc => {
              const recData = recDoc.data() as PayrollRecord;
              const synced = buildSyncedProfileUpdateForRecord(recData, mergedEmp, bindingStatus);
              const cleanSync: Record<string, unknown> = { updatedDate: now };
              for (const [k, v] of Object.entries(synced)) {
                if (v !== undefined) cleanSync[k] = v;
              }
              batch.set(recDoc.ref, cleanSync, { merge: true });
            });
            await batch.commit();
          }
        } catch (syncErr) {
          console.warn('Non-blocking payroll profile sync warning:', syncErr);
        }
      }
    }

    await addAuditLog('employee_updated', `Updated employee ${localMergePayload.employeeName || existingEmp?.employeeName || id}`, adminEmail);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `employees/${id}`);
  }
}

export async function deleteEmployee(id: string, empName: string, adminEmail: string): Promise<void> {
  try {
    if (!isUnauthenticatedDemoMode()) {
      await deleteDoc(doc(db, 'employees', id));
    }
    const current = getLocal<Employee[]>(STORAGE_KEYS.EMPLOYEES, []);
    setLocal(STORAGE_KEYS.EMPLOYEES, current.filter(e => e.id !== id));
    await addAuditLog('employee_deleted', `Deleted employee ${empName} (doc: ${id})`, adminEmail);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `employees/${id}`);
  }
}

export async function seedDemoEmployees(adminEmail: string): Promise<number> {
  const nowIso = new Date().toISOString();
  const demoList: Omit<Employee, 'id'>[] = [
    {
      employeeId: 'EMP001',
      employeeName: 'Sokha Meng (សុខា)',
      idNumber: 'N012345678',
      department: 'Engineering',
      position: 'Senior Software Engineer',
      employmentStartDate: '2024-03-15',
      employeeGroup: 'Engineering',
      telegramUsername: '@sokha_dev',
      telegramChatId: '542109876',
      abaAccount: '001 234 567',
      abaAccountName: 'SOKHA MENG',
      status: 'active',
      createdDate: nowIso,
      updatedDate: nowIso,
      isDemo: true,
    },
    {
      employeeId: 'EMP002',
      employeeName: 'Li Wei (李伟)',
      idNumber: 'E87654321',
      department: 'Product & Design',
      position: 'Product Designer',
      employmentStartDate: '2024-06-01',
      employeeGroup: 'Product & Design',
      telegramUsername: '@liwei_design',
      telegramChatId: '681245789',
      abaAccount: '002 987 654',
      abaAccountName: 'LI WEI',
      status: 'active',
      createdDate: nowIso,
      updatedDate: nowIso,
      isDemo: true,
    },
    {
      employeeId: 'EMP003',
      employeeName: 'Channary Touch (ចាន់ណារី)',
      idNumber: 'N098765432',
      department: 'Finance & Accounting',
      position: 'Senior Accountant',
      employmentStartDate: '2024-09-10',
      employeeGroup: 'Finance',
      telegramUsername: '@channary_fin',
      telegramChatId: '772391045',
      abaAccount: '003 456 789',
      abaAccountName: 'CHANNARY TOUCH',
      status: 'active',
      createdDate: nowIso,
      updatedDate: nowIso,
      isDemo: true,
    },
    {
      employeeId: 'EMP004',
      employeeName: 'Zhang Min (张敏)',
      idNumber: 'G55443322',
      department: 'Operations',
      position: 'Operations Manager',
      employmentStartDate: '2025-01-15',
      employeeGroup: 'Operations',
      telegramUsername: '@zhangmin_ops',
      telegramChatId: '', // Unregistered employee (Not Registered)
      abaAccount: '004 888 123',
      abaAccountName: 'ZHANG MIN',
      status: 'active',
      createdDate: nowIso,
      updatedDate: nowIso,
      isDemo: true,
    },
    {
      employeeId: 'EMP005',
      employeeName: 'Vanna Rath (វណ្ណៈ)',
      idNumber: 'N055667788',
      department: 'Customer Support',
      position: 'Support Specialist',
      employmentStartDate: '2025-04-01',
      employeeGroup: 'Support',
      telegramUsername: '@vanna_care',
      telegramChatId: '-100912048571', // Invalid group chat ID (Invalid Chat ID)
      abaAccount: '005 321 654',
      abaAccountName: 'VANNA RATH',
      status: 'active',
      createdDate: nowIso,
      updatedDate: nowIso,
      isDemo: true,
    },
  ];

  let addedCount = 0;
  for (const emp of demoList) {
    const isDup = await checkDuplicateEmployeeId(emp.employeeId);
    if (!isDup) {
      await addEmployee(emp, adminEmail);
      addedCount++;
    }
  }

  return addedCount;
}

// ---------------------- PAYROLL MONTHS ----------------------

export async function getPayrollMonths(): Promise<PayrollMonth[]> {
  if (isUnauthenticatedDemoMode()) {
    const cached = getLocal<PayrollMonth[]>(STORAGE_KEYS.MONTHS, []);
    return cached.sort((a, b) => b.monthId.localeCompare(a.monthId));
  }
  try {
    const snapshot = await getDocs(collection(db, 'payrollMonths'));
    const list: PayrollMonth[] = [];
    snapshot.forEach(docSnap => {
      list.push({ id: docSnap.id, ...(docSnap.data() as Omit<PayrollMonth, 'id'>) });
    });
    const sorted = list.sort((a, b) => b.monthId.localeCompare(a.monthId));
    setLocal(STORAGE_KEYS.MONTHS, sorted);
    return sorted;
  } catch (error) {
    if (auth.currentUser) {
      handleFirestoreError(error, OperationType.LIST, 'payrollMonths');
    }
    const cached = getLocal<PayrollMonth[]>(STORAGE_KEYS.MONTHS, []);
    return cached.sort((a, b) => b.monthId.localeCompare(a.monthId));
  }
}

export function subscribePayrollMonths(
  onData: (months: PayrollMonth[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'payrollMonths'),
    (snapshot) => {
      const list: PayrollMonth[] = [];
      snapshot.forEach((docSnap) => {
        list.push({ id: docSnap.id, ...(docSnap.data() as Omit<PayrollMonth, 'id'>) });
      });
      const sorted = list.sort((a, b) => b.monthId.localeCompare(a.monthId));
      setLocal(STORAGE_KEYS.MONTHS, sorted);
      onData(sorted);
    },
    (error) => {
      if (onError) onError(error);
      if (auth.currentUser) {
        try {
          handleFirestoreError(error, OperationType.LIST, 'payrollMonths');
        } catch {
          // Reported via onError
        }
      }
    }
  );
}

export async function createPayrollMonth(
  data: Omit<PayrollMonth, 'id'>,
  adminEmail: string
): Promise<string> {
  const docId = data.monthId;
  const now = new Date().toISOString();
  const monthRecord: PayrollMonth = {
    ...data,
    id: docId,
    createdDate: data.createdDate || now,
    updatedDate: now,
  };

  try {
    if (!isUnauthenticatedDemoMode()) {
      await setDoc(doc(db, 'payrollMonths', docId), monthRecord);
    }
    const current = getLocal<PayrollMonth[]>(STORAGE_KEYS.MONTHS, []);
    const filtered = current.filter(m => m.monthId !== docId);
    setLocal(STORAGE_KEYS.MONTHS, [monthRecord, ...filtered]);
    await addAuditLog('payroll_month_created', `Created payroll cycle: ${data.title} (${data.monthId})`, adminEmail);
    return docId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `payrollMonths/${docId}`);
  }
}

export async function updatePayrollMonth(
  monthId: string,
  data: Partial<PayrollMonth>,
  adminEmail: string
): Promise<void> {
  const now = new Date().toISOString();
  try {
    await updateDoc(doc(db, 'payrollMonths', monthId), {
      ...data,
      updatedDate: now,
    });
    const current = getLocal<PayrollMonth[]>(STORAGE_KEYS.MONTHS, []);
    const updated = current.map(m => (m.monthId === monthId ? { ...m, ...data, updatedDate: now } : m));
    setLocal(STORAGE_KEYS.MONTHS, updated);
    await addAuditLog('payroll_month_updated', `Updated payroll cycle ${monthId}`, adminEmail);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `payrollMonths/${monthId}`);
  }
}

// ---------------------- PAYROLL RECORDS ----------------------

function toIsoTimestamp(val: unknown): string | undefined {
  if (!val) return undefined;
  if (typeof val === 'string') return val;
  if (typeof (val as { toDate?: () => Date })?.toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  return undefined;
}

export async function getPayrollRecords(monthId: string): Promise<PayrollRecord[]> {
  if (isUnauthenticatedDemoMode()) {
    const allCached = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
    const cached = allCached[monthId] || [];
    return cached
      .map((r) => ({
        ...r,
        position: r.position || r.department || 'Staff',
        department: r.department || r.position || 'Staff',
      }))
      .sort((a, b) => a.employeeId.localeCompare(b.employeeId));
  }
  try {
    const q = query(collection(db, 'payrollRecords'), where('payrollMonth', '==', monthId));
    const snapshot = await getDocs(q);
    const list: PayrollRecord[] = [];
    snapshot.forEach(docSnap => {
      const data = docSnap.data();
      const pos = data.position || data.department || 'Staff';
      const dept = data.department || data.position || 'Staff';
      list.push({
        id: docSnap.id,
        ...data,
        position: pos,
        department: dept,
        confirmedAt: toIsoTimestamp(data.confirmedAt),
        disputedAt: toIsoTimestamp(data.disputedAt),
        messageSentAt: toIsoTimestamp(data.messageSentAt),
        createdDate: toIsoTimestamp(data.createdDate) || '',
        updatedDate: toIsoTimestamp(data.updatedDate) || '',
      } as PayrollRecord);
    });
    const sorted = list.sort((a, b) => a.employeeId.localeCompare(b.employeeId));
    
    // Cache per month
    const allCached = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
    allCached[monthId] = sorted;
    setLocal(STORAGE_KEYS.RECORDS, allCached);
    
    return sorted;
  } catch (error) {
    if (auth.currentUser) {
      handleFirestoreError(error, OperationType.LIST, `payrollRecords/${monthId}`);
    }
    const allCached = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
    const cached = allCached[monthId] || [];
    return cached.map(r => ({
      ...r,
      position: r.position || r.department || 'Staff',
      department: r.department || r.position || 'Staff',
    })).sort((a, b) => a.employeeId.localeCompare(b.employeeId));
  }
}

export async function getAllPayrollRecords(): Promise<PayrollRecord[]> {
  if (!auth.currentUser) {
    const allCached = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
    return Object.values(allCached).flat();
  }
  try {
    const snapshot = await getDocs(collection(db, 'payrollRecords'));
    const list: PayrollRecord[] = [];
    snapshot.forEach((docSnap) => {
      const data = docSnap.data();
      const pos = data.position || data.department || 'Staff';
      const dept = data.department || data.position || 'Staff';
      list.push({
        id: docSnap.id,
        ...data,
        payrollRecordId: data.payrollRecordId || docSnap.id,
        position: pos,
        department: dept,
        confirmedAt: toIsoTimestamp(data.confirmedAt),
        disputedAt: toIsoTimestamp(data.disputedAt),
        messageSentAt: toIsoTimestamp(data.messageSentAt),
        createdDate: toIsoTimestamp(data.createdDate) || '',
        updatedDate: toIsoTimestamp(data.updatedDate) || '',
      } as PayrollRecord);
    });
    return list;
  } catch {
    const allCached = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
    return Object.values(allCached).flat();
  }
}

export function subscribePayrollRecords(
  monthId: string,
  onData: (records: PayrollRecord[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(collection(db, 'payrollRecords'), where('payrollMonth', '==', monthId));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: PayrollRecord[] = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data();
        const pos = data.position || data.department || 'Staff';
        const dept = data.department || data.position || 'Staff';
        list.push({
          id: docSnap.id,
          ...data,
          position: pos,
          department: dept,
          confirmedAt: toIsoTimestamp(data.confirmedAt),
          disputedAt: toIsoTimestamp(data.disputedAt),
          messageSentAt: toIsoTimestamp(data.messageSentAt),
          createdDate: toIsoTimestamp(data.createdDate) || '',
          updatedDate: toIsoTimestamp(data.updatedDate) || '',
        } as PayrollRecord);
      });
      const sorted = list.sort((a, b) => a.employeeId.localeCompare(b.employeeId));
      const allCached = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
      allCached[monthId] = sorted;
      setLocal(STORAGE_KEYS.RECORDS, allCached);
      onData(sorted);
    },
    (error) => {
      if (onError) onError(error);
      if (auth.currentUser) {
        try {
          handleFirestoreError(error, OperationType.LIST, `payrollRecords/${monthId}`);
        } catch {
          // Reported via onError
        }
      }
    }
  );
}

export async function batchSavePayrollRecords(
  monthId: string,
  records: Omit<PayrollRecord, 'id'>[],
  adminEmail: string
): Promise<void> {
  const now = new Date().toISOString();
  const incomingRecords: PayrollRecord[] = records.map(rec => {
    const docId = `${rec.payrollMonth}_${rec.employeeId}`;
    const pos = rec.position || rec.department || 'Staff';
    const dept = rec.department || rec.position || 'Staff';
    return {
      ...rec,
      position: pos,
      department: dept,
      id: docId,
      payrollRecordId: docId,
      updatedDate: now,
    };
  });

  // Load existing month records so confirmed/locked records are never overwritten by accidental import
  let existingRecords: PayrollRecord[] = [];
  const allCachedBefore = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
  if (Array.isArray(allCachedBefore[monthId])) {
    existingRecords = allCachedBefore[monthId];
  }
  if (!isUnauthenticatedDemoMode()) {
    try {
      const q = query(collection(db, 'payrollRecords'), where('payrollMonth', '==', monthId));
      const snap = await getDocs(q);
      if (!snap.empty) {
        existingRecords = snap.docs.map((d) => {
          const data = d.data() as Omit<PayrollRecord, 'id'>;
          return {
            ...data,
            id: d.id,
            payrollRecordId: data.payrollRecordId || d.id,
          };
        });
      }
    } catch {
      // Fall back to cached records if Firestore read is unavailable
    }
  }

  const { recordsToWrite, mergedRecords, skippedLockedIds } = mergeImportedPayrollRecords(
    existingRecords,
    incomingRecords
  );

  const totalPayout =
    Math.round(mergedRecords.reduce((acc, rec) => acc + (rec.netSalary || 0), 0) * 100) / 100;

  if (!isUnauthenticatedDemoMode()) {
    try {
      const batch = writeBatch(db);
      for (const rec of recordsToWrite) {
        const docRef = doc(db, 'payrollRecords', rec.payrollRecordId);
        const firestorePayload: Record<string, unknown> = { ...rec };
        if (rec.messageStatus !== 'sent') {
          firestorePayload.telegramMessageId = deleteField();
          firestorePayload.messageSentAt = deleteField();
          firestorePayload.messageError = deleteField();
        }
        batch.set(docRef, firestorePayload, { merge: true });
      }
      const monthRef = doc(db, 'payrollMonths', monthId);
      batch.set(
        monthRef,
        {
          monthId,
          totalEmployees: mergedRecords.length,
          totalAmount: totalPayout,
          status: 'imported',
          updatedDate: now,
        },
        { merge: true }
      );
      await batch.commit();
    } catch (error) {
      console.error('Firestore batch write failed for payroll records:', error);
      if (auth.currentUser) {
        handleFirestoreError(error, OperationType.WRITE, `payrollRecords/${monthId}`);
      }
    }
  }

  // Update local cache only after Firestore succeeds
  const allCached = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
  allCached[monthId] = mergedRecords;
  setLocal(STORAGE_KEYS.RECORDS, allCached);

  const months = getLocal<PayrollMonth[]>(STORAGE_KEYS.MONTHS, []);
  const updatedMonths = months.map(m => {
    if (m.monthId === monthId) {
      return {
        ...m,
        totalEmployees: mergedRecords.length,
        totalAmount: totalPayout,
        status: 'imported' as const,
        updatedDate: now,
      };
    }
    return m;
  });
  setLocal(STORAGE_KEYS.MONTHS, updatedMonths);

  const skippedNote =
    skippedLockedIds.length > 0
      ? ` | Preserved ${skippedLockedIds.length} confirmed/locked record(s): ${skippedLockedIds.join(', ')}`
      : '';
  await addAuditLog(
    'payroll_records_imported',
    `Imported ${recordsToWrite.length} salary records for ${monthId} (Total USD: $${totalPayout.toLocaleString()})${skippedNote}`,
    adminEmail
  );
}

export async function updatePayrollRecord(
  recordId: string,
  data: Partial<PayrollRecord>,
  adminEmail: string,
  auditDetails?: string
): Promise<void> {
  const now = new Date().toISOString();
  const sanitizedPayload: Record<string, unknown> = { updatedDate: now };
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) {
      sanitizedPayload[key] = value;
    } else if (
      key === 'telegramMessageId' ||
      key === 'messageSentAt' ||
      key === 'messageError' ||
      key === 'disputeRemark'
    ) {
      sanitizedPayload[key] = deleteField();
    }
  }

  try {
    const docRef = doc(db, 'payrollRecords', recordId);
    await setDoc(docRef, sanitizedPayload, { merge: true });
  } catch (error) {
    console.error('Firestore update failed for record:', recordId, error);
    if (auth.currentUser) {
      handleFirestoreError(error, OperationType.UPDATE, `payrollRecords/${recordId}`);
    }
  }

  // Update local storage cache after Firestore succeeds (or in server background fallback)
  const allCached = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
  const monthId = data.payrollMonth || (recordId.includes('_') ? recordId.split('_')[0] : '');

  if (monthId) {
    if (!allCached[monthId]) allCached[monthId] = [];
    const idx = allCached[monthId].findIndex(r => r.payrollRecordId === recordId || r.id === recordId);
    if (idx >= 0) {
      allCached[monthId][idx] = { ...allCached[monthId][idx], ...data, updatedDate: now };
    } else {
      allCached[monthId].push({
        id: recordId,
        payrollRecordId: recordId,
        employeeId: data.employeeId || '',
        payrollMonth: monthId,
        employeeName: data.employeeName || '',
        position: data.position || data.department || 'Staff',
        department: data.department || data.position || 'Staff',
        telegramChatId: data.telegramChatId || '',
        netSalary: data.netSalary || 0,
        salaryFields: data.salaryFields || {},
        confirmationStatus: data.confirmationStatus || 'pending',
        createdDate: now,
        updatedDate: now,
        ...data,
      } as PayrollRecord);
    }

    // Keep payrollMonth totalAmount synchronized when netSalary changes
    if (data.netSalary !== undefined && auth.currentUser) {
      try {
        const monthRecords = allCached[monthId] || [];
        const totalPayout = monthRecords.reduce((acc, r) => acc + (r.netSalary || 0), 0);
        await setDoc(
          doc(db, 'payrollMonths', monthId),
          {
            totalEmployees: monthRecords.length,
            totalAmount: Math.round(totalPayout * 100) / 100,
            updatedDate: now,
          },
          { merge: true }
        );
      } catch {
        // Non-blocking summary sync
      }
    }
  } else {
    for (const mId of Object.keys(allCached)) {
      allCached[mId] = allCached[mId].map(r => (r.payrollRecordId === recordId || r.id === recordId ? { ...r, ...data, updatedDate: now } : r));
    }
  }
  setLocal(STORAGE_KEYS.RECORDS, allCached);

  await addAuditLog(
    'payroll_record_updated',
    auditDetails || `Saved salary record ${recordId}`,
    adminEmail
  );
}

const clientInFlightPayrollCreates = new Set<string>();

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

async function postAuthorizedPayrollApi<T>(
  path: string,
  body: Record<string, unknown>
): Promise<T | null> {
  let idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
  if (!idToken) return null;

  let res: Response;
  try {
    res = await fetch(getApiUrl(path), {
      method: 'POST',
      headers: buildAdminAuthHeaders(idToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    });
    if (res.status === 401 && auth.currentUser) {
      const refreshed = await auth.currentUser.getIdToken(true).catch(() => undefined);
      if (refreshed) {
        idToken = refreshed;
        res = await fetch(getApiUrl(path), {
          method: 'POST',
          headers: buildAdminAuthHeaders(idToken, { 'Content-Type': 'application/json' }),
          body: JSON.stringify(body),
        });
      }
    }
  } catch {
    // Express API unreachable (e.g., static GitHub Pages without VITE_API_BASE_URL);
    // fall back to authorized Firestore Client SDK transaction/write.
    return null;
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (res.status === 404 || res.status === 405 || res.status === 501) {
      return null;
    }
    throw new Error(`Payroll request failed (${res.status}).`);
  }

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Payroll request failed (${res.status}).`);
  }
  return data as T;
}

async function syncPayrollMonthTotalsInClientFirestore(monthId: string, nowIso: string): Promise<void> {
  if (!monthId || isUnauthenticatedDemoMode()) return;
  try {
    const snap = await getDocs(
      query(collection(db, 'payrollRecords'), where('payrollMonth', '==', monthId))
    );
    let totalAmount = 0;
    snap.forEach((d) => {
      const data = d.data() as Partial<PayrollRecord>;
      totalAmount += Number(data.netSalary || 0);
    });
    await setDoc(
      doc(db, 'payrollMonths', monthId),
      {
        monthId,
        totalEmployees: snap.size,
        totalAmount: Math.round(totalAmount * 100) / 100,
        updatedDate: nowIso,
      },
      { merge: true }
    );
  } catch {
    // Non-blocking month summary sync
  }
}

/**
 * Creates one or more NEW salary records for `monthId` with strict duplicate prevention
 * on (Employee ID + Payroll Month) at both backend and database levels.
 * Rejects duplicates and never overwrites existing salary records.
 */
export async function createPayrollRecordsAuthoritatively(
  monthId: string,
  records: Omit<PayrollRecord, 'id'>[],
  adminEmail: string
): Promise<PayrollRecord[]> {
  const cleanMonth = String(monthId || '').trim();
  if (!cleanMonth) {
    throw new Error('Payroll month is required.');
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('Please select at least one employee to add.');
  }

  const nowIso = new Date().toISOString();
  const normalized: PayrollRecord[] = records.map((rec) => {
    const cleanEmpId = String(rec.employeeId || '').trim();
    const docId = `${cleanMonth}_${cleanEmpId}`;
    return {
      ...rec,
      id: docId,
      payrollRecordId: docId,
      employeeId: cleanEmpId,
      payrollMonth: cleanMonth,
      messageStatus: 'not_sent',
      confirmationStatus: 'pending',
      createdDate: rec.createdDate || nowIso,
      updatedDate: nowIso,
    };
  });

  // Client-side concurrency guard to block rapid duplicate submissions
  const acquiredKeys: string[] = [];
  for (const rec of normalized) {
    const lockKey = `${cleanMonth}__${rec.employeeId.toUpperCase()}`;
    if (clientInFlightPayrollCreates.has(lockKey)) {
      for (const k of acquiredKeys) clientInFlightPayrollCreates.delete(k);
      throw new Error(
        `Duplicate payroll record blocked: Employee ${rec.employeeId} is already being added to ${cleanMonth}.`
      );
    }
    clientInFlightPayrollCreates.add(lockKey);
    acquiredKeys.push(lockKey);
  }

  try {
    const apiRes = await postAuthorizedPayrollApi<{ records?: PayrollRecord[] }>(
      '/api/payroll/record/create',
      {
        monthId: cleanMonth,
        records: normalized,
      }
    );

    if (apiRes && Array.isArray(apiRes.records)) {
      const created = apiRes.records;
      const allCached = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
      const monthList = allCached[cleanMonth] || [];
      for (const rec of created) {
        const idx = monthList.findIndex(
          (r) => r.payrollRecordId === rec.payrollRecordId || r.id === rec.payrollRecordId
        );
        if (idx >= 0) monthList[idx] = rec;
        else monthList.push(rec);
      }
      allCached[cleanMonth] = monthList;
      setLocal(STORAGE_KEYS.RECORDS, allCached);
      return created;
    }

    // Static hosting (e.g. GitHub Pages) direct Firestore atomic transaction
    if (!isUnauthenticatedDemoMode()) {
      await runTransaction(db, async (tx) => {
        const duplicateIds: string[] = [];
        const targetRefs = normalized.map((rec) => ({
          rec,
          ref: doc(db, 'payrollRecords', rec.payrollRecordId),
        }));
        for (const item of targetRefs) {
          const snap = await tx.get(item.ref);
          if (snap.exists()) {
            duplicateIds.push(item.rec.employeeId);
          }
        }
        if (duplicateIds.length > 0) {
          throw new Error(
            `Duplicate payroll record rejected: Employee(s) ${duplicateIds.join(', ')} already have a salary record for ${cleanMonth}.`
          );
        }
        for (const item of targetRefs) {
          tx.set(item.ref, stripUndefinedDeep(item.rec));
        }
      });

      await syncPayrollMonthTotalsInClientFirestore(cleanMonth, nowIso);
    } else {
      // Offline / ?demo_admin=1 preview fallback with strict duplicate protection
      const allCachedCheck = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
      const monthListCheck = allCachedCheck[cleanMonth] || [];
      const existingIds = new Set(
        monthListCheck.map((r) => String(r.employeeId || '').trim().toUpperCase())
      );
      const duplicates = normalized
        .filter((r) => existingIds.has(r.employeeId.toUpperCase()))
        .map((r) => r.employeeId);

      if (duplicates.length > 0) {
        throw new Error(
          `Duplicate payroll record rejected: Employee(s) ${duplicates.join(', ')} already have a salary record for ${cleanMonth}.`
        );
      }
    }

    const allCached = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
    const monthList = allCached[cleanMonth] || [];
    const updatedMonthList = [...monthList, ...normalized];
    allCached[cleanMonth] = updatedMonthList;
    setLocal(STORAGE_KEYS.RECORDS, allCached);

    const totalPayout =
      Math.round(updatedMonthList.reduce((acc, r) => acc + (r.netSalary || 0), 0) * 100) / 100;
    const months = getLocal<PayrollMonth[]>(STORAGE_KEYS.MONTHS, []);
    setLocal(
      STORAGE_KEYS.MONTHS,
      months.map((m) =>
        m.monthId === cleanMonth
          ? {
              ...m,
              totalEmployees: updatedMonthList.length,
              totalAmount: totalPayout,
              updatedDate: nowIso,
            }
          : m
      )
    );

    await addAuditLog(
      'payroll_record_added',
      `Added ${normalized.length} salary record(s) for ${cleanMonth} (${normalized.map((r) => r.employeeId).join(', ')}) by ${adminEmail}`,
      adminEmail
    );

    return normalized;
  } finally {
    for (const k of acquiredKeys) {
      clientInFlightPayrollCreates.delete(k);
    }
  }
}

/**
 * Authoritative payroll save & server-side recalculation.
 * Calls POST /api/payroll/record/save when Express backend is available;
 * falls back to authorized Firestore SDK persistence on static hosting or ?demo_admin=1 preview.
 */
export async function savePayrollRecordAuthoritatively(
  recordId: string,
  payload: {
    payrollMonth?: string;
    employeeId?: string;
    salaryFields?: Record<string, string | number | null>;
    customAllowances?: PayrollRecord['customAllowances'];
    customDeductions?: PayrollRecord['customDeductions'];
    overtimeRecords?: PayrollRecord['overtimeRecords'];
    taxSnapshot?: PayrollTaxSnapshot;
    telegramUsername?: string;
    telegramChatId?: string;
    confirmationStatus?: PayrollRecord['confirmationStatus'];
    disputeRemark?: string;
    unlockForCorrection?: boolean;
    unlockReason?: string;
    baseRecord?: PayrollRecord;
  },
  adminEmail: string
): Promise<PayrollRecord> {
  const apiRes = await postAuthorizedPayrollApi<{ record?: PayrollRecord }>(
    '/api/payroll/record/save',
    {
      recordId,
      ...payload,
    }
  );
  if (apiRes?.record) {
    const saved = apiRes.record;
    const allCached = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
    const mId = saved.payrollMonth;
    if (mId) {
      const list = allCached[mId] || [];
      const idx = list.findIndex((r) => r.payrollRecordId === recordId || r.id === recordId);
      if (idx >= 0) list[idx] = saved;
      else list.push(saved);
      allCached[mId] = list;
      setLocal(STORAGE_KEYS.RECORDS, allCached);
    }
    return saved;
  }

  // Static hosting (GitHub Pages) / ?demo_admin=1 fallback
  const nowIso = new Date().toISOString();
  const allCached = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
  const monthId = payload.payrollMonth || payload.baseRecord?.payrollMonth || '';
  const monthList = monthId ? allCached[monthId] || [] : [];

  let existing: PayrollRecord | undefined =
    monthList.find((r) => r.payrollRecordId === recordId || r.id === recordId) || payload.baseRecord;

  if (!isUnauthenticatedDemoMode()) {
    try {
      const snap = await getDoc(doc(db, 'payrollRecords', recordId));
      if (snap.exists()) {
        const fsData = snap.data() as Omit<PayrollRecord, 'id'>;
        existing = {
          ...fsData,
          id: snap.id,
          payrollRecordId: fsData.payrollRecordId || snap.id,
        };
      }
    } catch {
      // Use cached/base record if read fails
    }
  }

  if (!existing) {
    throw new Error(`Payroll record '${recordId}' not found.`);
  }

  const isLocked = existing.confirmationStatus === 'confirmed' || existing.confirmationStatus === 'locked';
  if (isLocked && (!payload.unlockForCorrection || !payload.unlockReason?.trim())) {
    throw new Error('Payroll record is locked. Unlock with a reason before making edits.');
  }

  const cleanAllowances = sanitizeCustomSalaryItems(
    payload.customAllowances !== undefined ? payload.customAllowances : existing.customAllowances,
    { existingItems: existing.customAllowances, nowIso, strict: true }
  );
  const cleanDeductions = sanitizeCustomSalaryItems(
    payload.customDeductions !== undefined ? payload.customDeductions : existing.customDeductions,
    { existingItems: existing.customDeductions, nowIso, strict: true }
  );
  const cleanOvertime = sanitizeOvertimeRecords(
    payload.overtimeRecords !== undefined ? payload.overtimeRecords : existing.overtimeRecords,
    { existingItems: existing.overtimeRecords, nowIso, strict: true }
  );

  const calc = calculatePayrollBreakdown(payload.salaryFields ?? existing.salaryFields, {
    employee: {
      employeeName: existing.employeeName,
      position: existing.position,
      department: existing.department,
    },
    customAllowances: cleanAllowances,
    customDeductions: cleanDeductions,
    overtimeRecords: cleanOvertime,
    forceCalculateTotals: true,
  });

  if (calc.calculationBlocked) {
    throw new Error(
      calc.calculationBlockReason ||
        'Invalid attendance values. Please correct Expected Attendance and Actual Attendance.'
    );
  }

  const cleanChatId =
    payload.telegramChatId !== undefined ? payload.telegramChatId.trim() : existing.telegramChatId || '';
  const cleanTaxSnapshot =
    payload.taxSnapshot !== undefined
      ? sanitizePayrollTaxSnapshot(payload.taxSnapshot)
      : existing.taxSnapshot;
  const saved: PayrollRecord = {
    ...existing,
    payrollRecordId: recordId,
    netSalary: calc.netSalary,
    salaryFields: calc.salaryFields,
    customAllowances: calc.customAllowances,
    customDeductions: calc.customDeductions,
    overtimeRecords: calc.overtimeRecords,
    ...(existing.leaveSummary ? { leaveSummary: existing.leaveSummary } : {}),
    ...(cleanTaxSnapshot ? { taxSnapshot: cleanTaxSnapshot } : {}),
    telegramUsername:
      payload.telegramUsername !== undefined
        ? payload.telegramUsername.trim()
        : existing.telegramUsername || '',
    telegramChatId: cleanChatId,
    telegramBindingStatus: getTelegramBindingStatus(cleanChatId),
    confirmationStatus: payload.confirmationStatus || existing.confirmationStatus || 'pending',
    disputeRemark: payload.confirmationStatus === 'disputed' ? payload.disputeRemark : undefined,
    updatedDate: nowIso,
  };

  if (!isUnauthenticatedDemoMode()) {
    await setDoc(doc(db, 'payrollRecords', recordId), stripUndefinedDeep(saved));
    await syncPayrollMonthTotalsInClientFirestore(saved.payrollMonth || monthId, nowIso);
  }

  const targetMonthId = saved.payrollMonth || monthId;
  if (targetMonthId) {
    const targetList = allCached[targetMonthId] || [];
    const idx = targetList.findIndex((r) => r.payrollRecordId === recordId || r.id === recordId);
    if (idx >= 0) targetList[idx] = saved;
    else targetList.push(saved);
    allCached[targetMonthId] = targetList;
    setLocal(STORAGE_KEYS.RECORDS, allCached);
  }

  const auditDetails = buildPayrollAuditDiff(existing, saved, adminEmail, nowIso);
  await addAuditLog('payroll_record_updated', auditDetails, adminEmail);
  return saved;
}

/**
 * Unlocks a confirmed or locked payroll record for correction with an audit-logged reason.
 */
export async function unlockPayrollRecordAuthoritatively(
  recordId: string,
  reason: string,
  adminEmail: string,
  baseRecord?: PayrollRecord
): Promise<PayrollRecord> {
  const cleanReason = reason.trim();
  if (!cleanReason) {
    throw new Error('Unlock reason is required.');
  }

  const apiRes = await postAuthorizedPayrollApi<{ record?: PayrollRecord }>(
    '/api/payroll/record/unlock',
    { recordId, reason: cleanReason, baseRecord }
  );
  if (apiRes?.record) {
    const unlocked = apiRes.record;
    const allCached = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
    const mId = unlocked.payrollMonth;
    if (mId && allCached[mId]) {
      allCached[mId] = allCached[mId].map((r) =>
        r.payrollRecordId === recordId || r.id === recordId ? unlocked : r
      );
      setLocal(STORAGE_KEYS.RECORDS, allCached);
    }
    return unlocked;
  }

  // Static hosting (GitHub Pages) / ?demo_admin=1 fallback
  const nowIso = new Date().toISOString();
  const allCached = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
  let existing = baseRecord;
  let foundMonth = baseRecord?.payrollMonth || '';
  for (const mId of Object.keys(allCached)) {
    const match = allCached[mId].find((r) => r.payrollRecordId === recordId || r.id === recordId);
    if (match) {
      existing = match;
      foundMonth = mId;
      break;
    }
  }

  if (!isUnauthenticatedDemoMode()) {
    try {
      const snap = await getDoc(doc(db, 'payrollRecords', recordId));
      if (snap.exists()) {
        const fsData = snap.data() as Omit<PayrollRecord, 'id'>;
        existing = {
          ...fsData,
          id: snap.id,
          payrollRecordId: fsData.payrollRecordId || snap.id,
        };
        foundMonth = existing.payrollMonth || foundMonth;
      }
    } catch {
      // Use cached/base record if read fails
    }
  }

  if (!existing) {
    throw new Error(`Payroll record '${recordId}' not found.`);
  }

  const prevStatus = existing.confirmationStatus;
  const unlocked: PayrollRecord = {
    ...existing,
    payrollRecordId: recordId,
    confirmationStatus: 'pending',
    unlockedAt: nowIso,
    unlockedBy: adminEmail,
    unlockReason: cleanReason,
    updatedDate: nowIso,
  };

  if (!isUnauthenticatedDemoMode()) {
    await setDoc(doc(db, 'payrollRecords', recordId), stripUndefinedDeep(unlocked));
  }

  if (foundMonth) {
    allCached[foundMonth] = (allCached[foundMonth] || []).map((r) =>
      r.payrollRecordId === recordId || r.id === recordId ? unlocked : r
    );
    setLocal(STORAGE_KEYS.RECORDS, allCached);
  }

  await addAuditLog(
    'payroll_record_unlocked',
    `Unlocked payroll record ${existing.employeeId} (${existing.payrollMonth}) by ${adminEmail} at ${nowIso} | Previous status: ${prevStatus}${existing.confirmedAt ? ` (confirmedAt: ${existing.confirmedAt})` : ''} | Reason: ${cleanReason}`,
    adminEmail
  );
  return unlocked;
}

/**
 * Synchronizes locally cached payroll records for a month to Firestore.
 */
export async function syncLocalRecordsToFirestore(monthId: string): Promise<number> {
  const allCached = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
  const records = allCached[monthId] || [];
  if (records.length === 0 || !auth.currentUser) return 0;

  try {
    const batch = writeBatch(db);
    for (const rec of records) {
      const docId = rec.payrollRecordId || rec.id || `${monthId}_${rec.employeeId}`;
      const docRef = doc(db, 'payrollRecords', docId);
      batch.set(docRef, rec, { merge: true });
    }
    const monthRef = doc(db, 'payrollMonths', monthId);
    batch.set(
      monthRef,
      {
        monthId,
        totalEmployees: records.length,
        updatedDate: new Date().toISOString(),
      },
      { merge: true }
    );
    await batch.commit();
    return records.length;
  } catch (err) {
    console.error('Failed to sync local records to Firestore:', err);
    return 0;
  }
}

export async function deletePayrollRecord(
  recordId: string,
  monthId: string,
  adminEmail: string
): Promise<void> {
  try {
    await deleteDoc(doc(db, 'payrollRecords', recordId));
    const allCached = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
    if (allCached[monthId]) {
      allCached[monthId] = allCached[monthId].filter(r => r.payrollRecordId !== recordId && r.id !== recordId);
      setLocal(STORAGE_KEYS.RECORDS, allCached);
    }

    const remaining = await getPayrollRecords(monthId);
    const totalPayout = remaining.reduce((acc, r) => acc + (r.netSalary || 0), 0);
    await updateDoc(doc(db, 'payrollMonths', monthId), {
      totalEmployees: remaining.length,
      totalAmount: Math.round(totalPayout * 100) / 100,
      updatedDate: new Date().toISOString(),
    });
    await addAuditLog('payroll_record_deleted', `Deleted salary record ${recordId} from ${monthId}`, adminEmail);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `payrollRecords/${recordId}`);
  }
}

export async function copyPreviousMonthRecords(
  targetMonthId: string,
  sourceMonthId: string,
  adminEmail: string
): Promise<number> {
  const sourceRecords = await getPayrollRecords(sourceMonthId);
  if (sourceRecords.length === 0) return 0;

  const newRecords: Omit<PayrollRecord, 'id'>[] = sourceRecords.map(src => ({
    payrollRecordId: `${targetMonthId}_${src.employeeId}`,
    employeeId: src.employeeId,
    payrollMonth: targetMonthId,
    employeeName: src.employeeName,
    position: src.position || src.department || 'Staff',
    department: src.department || src.position || 'Staff',
    telegramUsername: src.telegramUsername || '',
    telegramChatId: src.telegramChatId,
    telegramBindingStatus: src.telegramBindingStatus || (src.telegramChatId ? 'registered' : 'not_registered'),
    netSalary: src.netSalary,
    salaryFields: { ...src.salaryFields },
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: new Date().toISOString(),
    updatedDate: new Date().toISOString(),
  }));

  await batchSavePayrollRecords(targetMonthId, newRecords, adminEmail);
  await addAuditLog(
    'payroll_copied',
    `Copied ${sourceRecords.length} records from ${sourceMonthId} to ${targetMonthId}`,
    adminEmail
  );
  return sourceRecords.length;
}

// ---------------------- TELEGRAM INTEGRATION ----------------------

export async function getTelegramSettings(): Promise<TelegramSettings> {
  try {
    const docRef = doc(db, 'telegramSettings', 'default');
    let snap;
    try {
      snap = await getDocFromServer(docRef);
    } catch {
      snap = await getDoc(docRef);
    }
    if (snap.exists()) {
      const data = snap.data() as TelegramSettings;
      setLocal(STORAGE_KEYS.TELEGRAM_SETTINGS, data);
      return data;
    }
  } catch (error) {
    console.warn('Could not read telegramSettings from Firestore:', error);
  }
  return getLocal<TelegramSettings>(STORAGE_KEYS.TELEGRAM_SETTINGS, {
    isActive: true,
    botUsername: '',
  });
}

export async function saveTelegramSettings(
  settings: Partial<TelegramSettings>,
  adminEmail: string
): Promise<void> {
  const current = await getTelegramSettings();
  const updated: TelegramSettings = {
    ...current,
    ...settings,
    id: 'default',
    updatedDate: new Date().toISOString(),
    updatedBy: adminEmail,
  };

  try {
    const docRef = doc(db, 'telegramSettings', 'default');
    await setDoc(docRef, updated, { merge: true });
    setLocal(STORAGE_KEYS.TELEGRAM_SETTINGS, updated);
    await addAuditLog(
      'telegram_settings_updated',
      `Updated Telegram Bot configuration (Bot: ${updated.botUsername || 'N/A'})`,
      adminEmail
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'telegramSettings/default');
  }
}

// ---------------------- PAYROLL TAX & EXCHANGE RATE SETTINGS ----------------------

const PAYROLL_TAX_SETTINGS_DOC_ID = 'payrollTaxSettings';

export async function getPayrollTaxSettings(): Promise<PayrollTaxSettings> {
  // Stored under telegramSettings/payrollTaxSettings (distinct from telegramSettings/default)
  // so existing production firestore.rules support it without modifying rules or Telegram bot config.
  if (auth.currentUser) {
    try {
      const docRef = doc(db, 'telegramSettings', PAYROLL_TAX_SETTINGS_DOC_ID);
      let snap;
      try {
        snap = await getDocFromServer(docRef);
      } catch {
        snap = await getDoc(docRef);
      }
      if (snap.exists()) {
        const normalized = normalizePayrollTaxSettings(snap.data() as Partial<PayrollTaxSettings>);
        setLocal(STORAGE_KEYS.PAYROLL_TAX_SETTINGS, normalized);
        return normalized;
      }
    } catch (error) {
      console.warn('Could not read payrollTaxSettings from Firestore:', error);
    }
  }
  const cached = getLocal<Partial<PayrollTaxSettings> | null>(
    STORAGE_KEYS.PAYROLL_TAX_SETTINGS,
    null
  );
  return normalizePayrollTaxSettings(cached || DEFAULT_PAYROLL_TAX_SETTINGS);
}

export async function savePayrollTaxSettings(
  settings: PayrollTaxSettings,
  adminEmail: string
): Promise<PayrollTaxSettings> {
  const normalized = normalizePayrollTaxSettings(settings);
  const validation = validatePayrollTaxSettings(normalized);
  if (!validation.valid) {
    throw new Error(validation.errors[0] || 'Invalid payroll tax settings.');
  }

  const nowIso = new Date().toISOString();
  const payload: PayrollTaxSettings = {
    ...normalized,
    id: PAYROLL_TAX_SETTINGS_DOC_ID,
    updatedDate: nowIso,
    updatedBy: adminEmail,
  };

  // Persist locally immediately for demo/offline mode
  setLocal(STORAGE_KEYS.PAYROLL_TAX_SETTINGS, payload);

  if (auth.currentUser) {
    let savedViaBackend = false;
    try {
      const idToken = await auth.currentUser.getIdToken();
      const apiRes = await fetch(getApiUrl('/api/tax-settings'), {
        method: 'POST',
        headers: buildAdminAuthHeaders(idToken, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      });
      if (apiRes.ok) {
        const apiData = await apiRes.json().catch(() => null);
        const serverSaved = apiData?.settings
          ? normalizePayrollTaxSettings(apiData.settings)
          : payload;
        setLocal(STORAGE_KEYS.PAYROLL_TAX_SETTINGS, serverSaved);
        return serverSaved;
      }
      if (apiRes.status === 400 || apiRes.status === 401 || apiRes.status === 403) {
        const errData = await apiRes.json().catch(() => null);
        throw new Error(errData?.error || 'You do not have permission to modify Tax & FX Settings.');
      }
    } catch (apiErr: any) {
      if (
        apiErr instanceof Error &&
        /(permission|forbidden|unauthorized|invalid payroll tax|exchange rate|bracket|social security)/i.test(
          apiErr.message
        )
      ) {
        throw apiErr;
      }
      // Static-only hosting without Express API: fall through to direct Firestore write guarded by firestore.rules
    }

    if (!savedViaBackend) {
      try {
        const docRef = doc(db, 'telegramSettings', PAYROLL_TAX_SETTINGS_DOC_ID);
        await setDoc(docRef, payload, { merge: true });
        await addAuditLog(
          'payroll_tax_settings_updated',
          `Updated Payroll Tax & Exchange Rate Settings (1 USD = ${payload.exchangeRateKhr.toLocaleString()} KHR, Tax ${payload.salaryTaxEnabled ? 'Enabled' : 'Disabled'}, Social Security ${payload.socialSecurity.enabled ? 'Enabled' : 'Disabled'})`,
          adminEmail
        );
      } catch (error) {
        handleFirestoreError(
          error,
          OperationType.WRITE,
          `telegramSettings/${PAYROLL_TAX_SETTINGS_DOC_ID}`
        );
      }
    }
  } else {
    await addAuditLog(
      'payroll_tax_settings_updated',
      `Updated Payroll Tax & Exchange Rate Settings (1 USD = ${payload.exchangeRateKhr.toLocaleString()} KHR, Tax ${payload.salaryTaxEnabled ? 'Enabled' : 'Disabled'}, Social Security ${payload.socialSecurity.enabled ? 'Enabled' : 'Disabled'})`,
      adminEmail
    );
  }

  return payload;
}

export async function recordConfirmation(
  recordId: string,
  monthId: string,
  employeeId: string,
  chatId: string,
  adminEmail = 'telegram_webhook'
): Promise<void> {
  const now = new Date().toISOString();
  const confId = `conf_${monthId}_${employeeId}_${Date.now()}`;
  const confirmation: ConfirmationRecord = {
    id: confId,
    confirmationId: confId,
    payrollRecordId: recordId,
    employeeId,
    telegramChatId: chatId,
    status: 'confirmed',
    confirmedAt: now,
  };

  // Cache confirmation
  const cachedConfs = getLocal<ConfirmationRecord[]>(STORAGE_KEYS.CONFIRMATIONS, []);
  setLocal(STORAGE_KEYS.CONFIRMATIONS, [confirmation, ...cachedConfs]);

  // Update payroll record in local cache and Firestore
  await updatePayrollRecord(
    recordId,
    {
      confirmationStatus: 'confirmed',
      confirmedAt: now,
      confirmedByChatId: chatId,
      payrollMonth: monthId,
    },
    adminEmail
  );

  await addAuditLog('salary_confirmed', `Salary confirmed by employee ${employeeId} via Telegram Chat ${chatId}`, adminEmail);

  try {
    await setDoc(doc(db, 'confirmationRecords', confId), confirmation);
  } catch (err) {
    console.warn('Firestore write failed for confirmationRecords, saved locally:', err);
  }
}

/**
 * Idempotently syncs a server-confirmed Telegram salary confirmation into Firestore
 * (/payrollRecords and deterministic /confirmationRecords/conf_{recordId}) without creating duplicates.
 */
export async function syncServerConfirmationToFirestore(params: {
  recordId: string;
  monthId: string;
  employeeId: string;
  chatId?: string;
  confirmedAt?: string;
  adminEmail?: string;
}): Promise<void> {
  const { recordId, monthId, employeeId, chatId, confirmedAt, adminEmail = 'telegram_sync' } = params;
  const effectiveConfirmedAt = confirmedAt || new Date().toISOString();
  const confId = `conf_${recordId}`;

  await updatePayrollRecord(
    recordId,
    {
      payrollMonth: monthId,
      confirmationStatus: 'confirmed',
      confirmedAt: effectiveConfirmedAt,
      confirmedByChatId: chatId,
    },
    adminEmail
  );

  const confirmation: ConfirmationRecord = {
    id: confId,
    confirmationId: confId,
    payrollRecordId: recordId,
    employeeId,
    telegramChatId: chatId,
    status: 'confirmed',
    confirmedAt: effectiveConfirmedAt,
  };

  const cachedConfs = getLocal<ConfirmationRecord[]>(STORAGE_KEYS.CONFIRMATIONS, []);
  const filteredConfs = cachedConfs.filter(c => c.confirmationId !== confId && c.payrollRecordId !== recordId);
  setLocal(STORAGE_KEYS.CONFIRMATIONS, [confirmation, ...filteredConfs]);

  try {
    await setDoc(doc(db, 'confirmationRecords', confId), confirmation, { merge: true });
  } catch (err) {
    console.warn('Firestore sync failed for confirmationRecords:', err);
  }
}

export async function recordDispute(
  recordId: string,
  monthId: string,
  employeeId: string,
  chatId: string,
  remark: string,
  adminEmail = 'telegram_webhook'
): Promise<void> {
  const now = new Date().toISOString();
  const confId = `disp_${monthId}_${employeeId}_${Date.now()}`;
  const record: ConfirmationRecord = {
    id: confId,
    confirmationId: confId,
    payrollRecordId: recordId,
    employeeId,
    telegramChatId: chatId,
    status: 'disputed',
    remark,
    confirmedAt: now,
  };

  const cachedConfs = getLocal<ConfirmationRecord[]>(STORAGE_KEYS.CONFIRMATIONS, []);
  setLocal(STORAGE_KEYS.CONFIRMATIONS, [record, ...cachedConfs]);

  await updatePayrollRecord(
    recordId,
    {
      confirmationStatus: 'disputed',
      disputeRemark: remark,
      disputedAt: now,
      payrollMonth: monthId,
    },
    adminEmail
  );

  await addAuditLog('salary_disputed', `Salary disputed by employee ${employeeId}: "${remark}"`, adminEmail);

  try {
    await setDoc(doc(db, 'confirmationRecords', confId), record);
  } catch (err) {
    console.warn('Firestore write failed for confirmationRecords, saved locally:', err);
  }
}

export async function updatePayrollRecordDeliveryStatus(
  recordId: string,
  monthId: string,
  employeeId: string,
  status: MessageStatus,
  chatId?: string,
  messageId?: number,
  error?: string
): Promise<void> {
  const now = new Date().toISOString();
  const logId = `msg_${monthId}_${employeeId}_${Date.now()}`;

  const messageLog: MessageLog = {
    id: logId,
    logId,
    payrollRecordId: recordId,
    employeeId,
    payrollMonth: monthId,
    telegramChatId: chatId,
    status,
    error,
    timestamp: now,
  };

  const cachedLogs = getLocal<MessageLog[]>(STORAGE_KEYS.MESSAGE_LOGS, []);
  setLocal(STORAGE_KEYS.MESSAGE_LOGS, [messageLog, ...cachedLogs]);

  const updateData: Partial<PayrollRecord> = {
    messageStatus: status,
    messageSentAt: status === 'sent' ? now : undefined,
    messageError: error,
    telegramMessageId: messageId,
    payrollMonth: monthId,
  };

  await updatePayrollRecord(recordId, updateData, 'telegram_service');

  try {
    await setDoc(doc(db, 'messageLogs', logId), messageLog);
  } catch (err) {
    console.warn('Firestore write failed for messageLogs, saved locally:', err);
  }
}

// In-memory set for zero-latency, thread-safe update_id deduplication
const inMemoryProcessedUpdateIds = new Set<string>();

/**
 * Checks whether the given Telegram update_id has already been processed,
 * and atomically claims it in Firestore using a transaction to prevent duplicate processing.
 * Returns true if this update was successfully claimed (first time seen),
 * or false if it was already processed.
 */
export async function claimTelegramUpdateId(
  updateId: number | string,
  meta?: { chatId?: string; command?: string; messageId?: number }
): Promise<boolean> {
  const updateIdStr = String(updateId).trim();
  if (!updateIdStr || updateIdStr === 'undefined' || updateIdStr === 'null' || updateIdStr === '0') {
    return true;
  }

  // 1. Immediate in-memory fast-path check
  if (inMemoryProcessedUpdateIds.has(updateIdStr)) {
    return false;
  }

  // 2. Local cache check
  const localUpdates = getLocal<Record<string, boolean>>(STORAGE_KEYS.TELEGRAM_UPDATES, {});
  if (localUpdates[updateIdStr]) {
    inMemoryProcessedUpdateIds.add(updateIdStr);
    return false;
  }

  // 3. Firestore transaction for true atomic deduplication across instances
  try {
    const docRef = doc(db, 'telegramUpdates', updateIdStr);
    const claimed = await runTransaction(db, async (transaction) => {
      const snap = await transaction.get(docRef);
      if (snap.exists()) {
        return false;
      }
      transaction.set(docRef, {
        updateId: Number(updateId) || updateIdStr,
        chatId: meta?.chatId ? String(meta.chatId) : null,
        command: meta?.command || null,
        messageId: meta?.messageId || null,
        processedAt: new Date().toISOString(),
      });
      return true;
    });

    if (claimed) {
      inMemoryProcessedUpdateIds.add(updateIdStr);
      localUpdates[updateIdStr] = true;
      setLocal(STORAGE_KEYS.TELEGRAM_UPDATES, localUpdates);
    } else {
      inMemoryProcessedUpdateIds.add(updateIdStr);
    }
    return claimed;
  } catch (err) {
    console.warn(`Firestore transaction check for update_id ${updateIdStr}:`, err);
    // If Firestore fails (e.g. offline/network), fallback to in-memory/local storage
    if (inMemoryProcessedUpdateIds.has(updateIdStr)) {
      return false;
    }
    inMemoryProcessedUpdateIds.add(updateIdStr);
    localUpdates[updateIdStr] = true;
    setLocal(STORAGE_KEYS.TELEGRAM_UPDATES, localUpdates);
    return true;
  }
}

/**
 * Checks whether an update ID has already been recorded as processed.
 */
export async function isTelegramUpdateProcessed(updateId: number | string): Promise<boolean> {
  const updateIdStr = String(updateId).trim();
  if (!updateIdStr) return false;
  if (inMemoryProcessedUpdateIds.has(updateIdStr)) return true;

  const localUpdates = getLocal<Record<string, boolean>>(STORAGE_KEYS.TELEGRAM_UPDATES, {});
  if (localUpdates[updateIdStr]) return true;

  try {
    const docRef = doc(db, 'telegramUpdates', updateIdStr);
    const snap = await getDoc(docRef);
    if (snap.exists()) {
      inMemoryProcessedUpdateIds.add(updateIdStr);
      return true;
    }
    return false;
  } catch {
    return inMemoryProcessedUpdateIds.has(updateIdStr);
  }
}

// ---------------------- LEAVE MANAGEMENT SERVICE ----------------------

export async function getLeavePolicies(): Promise<AnnualLeavePolicy[]> {
  if (isUnauthenticatedDemoMode()) {
    return getLocal<AnnualLeavePolicy[]>(STORAGE_KEYS.LEAVE_POLICIES, []);
  }
  try {
    const snap = await getDocs(collection(db, 'annualLeavePolicies'));
    const list: AnnualLeavePolicy[] = [];
    snap.forEach((d) => list.push({ id: d.id, ...(d.data() as Omit<AnnualLeavePolicy, 'id'>) }));
    const sorted = list.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    setLocal(STORAGE_KEYS.LEAVE_POLICIES, sorted);
    return sorted;
  } catch (error) {
    if (auth.currentUser) {
      throw new Error(extractUserFriendlyFirestoreError(error, 'Failed to load annual leave policies from Firestore.'));
    }
    return getLocal<AnnualLeavePolicy[]>(STORAGE_KEYS.LEAVE_POLICIES, []);
  }
}

export function subscribeLeavePolicies(
  onData: (items: AnnualLeavePolicy[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'annualLeavePolicies'),
    (snap) => {
      const list: AnnualLeavePolicy[] = [];
      snap.forEach((d) => list.push({ id: d.id, ...(d.data() as Omit<AnnualLeavePolicy, 'id'>) }));
      const sorted = list.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
      setLocal(STORAGE_KEYS.LEAVE_POLICIES, sorted);
      onData(sorted);
    },
    (error) => {
      if (onError) onError(error);
      if (auth.currentUser) {
        try {
          handleFirestoreError(error, OperationType.LIST, 'annualLeavePolicies');
        } catch {
          // Logged by handleFirestoreError and surfaced via onError
        }
      }
    }
  );
}

export async function getEmployeeLeaveBalances(): Promise<EmployeeLeaveBalance[]> {
  try {
    const snap = await getDocs(collection(db, 'employeeLeaveBalances'));
    const list: EmployeeLeaveBalance[] = [];
    snap.forEach((d) => list.push({ id: d.id, ...(d.data() as Omit<EmployeeLeaveBalance, 'id'>) }));
    const sorted = list.sort((a, b) => a.employeeId.localeCompare(b.employeeId));
    setLocal(STORAGE_KEYS.LEAVE_BALANCES, sorted);
    return sorted;
  } catch {
    return getLocal<EmployeeLeaveBalance[]>(STORAGE_KEYS.LEAVE_BALANCES, []);
  }
}

export function subscribeEmployeeLeaveBalances(
  onData: (items: EmployeeLeaveBalance[]) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'employeeLeaveBalances'),
    (snap) => {
      const list: EmployeeLeaveBalance[] = [];
      snap.forEach((d) => list.push({ id: d.id, ...(d.data() as Omit<EmployeeLeaveBalance, 'id'>) }));
      const sorted = list.sort((a, b) => a.employeeId.localeCompare(b.employeeId));
      setLocal(STORAGE_KEYS.LEAVE_BALANCES, sorted);
      onData(sorted);
    },
    () => {}
  );
}

export async function getLeavePolicyChangeLogs(): Promise<LeavePolicyChangeLog[]> {
  try {
    const snap = await getDocs(collection(db, 'leavePolicyChangeLogs'));
    const list: LeavePolicyChangeLog[] = [];
    snap.forEach((d) => list.push({ id: d.id, ...(d.data() as Omit<LeavePolicyChangeLog, 'id'>) }));
    const sorted = list.sort((a, b) => (b.changedAt || '').localeCompare(a.changedAt || ''));
    setLocal(STORAGE_KEYS.LEAVE_POLICY_LOGS, sorted);
    return sorted;
  } catch {
    return getLocal<LeavePolicyChangeLog[]>(STORAGE_KEYS.LEAVE_POLICY_LOGS, []);
  }
}

export function subscribeLeavePolicyChangeLogs(
  onData: (items: LeavePolicyChangeLog[]) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'leavePolicyChangeLogs'),
    (snap) => {
      const list: LeavePolicyChangeLog[] = [];
      snap.forEach((d) => list.push({ id: d.id, ...(d.data() as Omit<LeavePolicyChangeLog, 'id'>) }));
      const sorted = list.sort((a, b) => (b.changedAt || '').localeCompare(a.changedAt || ''));
      setLocal(STORAGE_KEYS.LEAVE_POLICY_LOGS, sorted);
      onData(sorted);
    },
    () => {}
  );
}

export async function getLeaveRequests(): Promise<LeaveRequest[]> {
  try {
    const snap = await getDocs(collection(db, 'leaveRequests'));
    const list: LeaveRequest[] = [];
    snap.forEach((d) => list.push({ id: d.id, ...(d.data() as Omit<LeaveRequest, 'id'>) }));
    const sorted = list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    setLocal(STORAGE_KEYS.LEAVE_REQUESTS, sorted);
    return sorted;
  } catch {
    return getLocal<LeaveRequest[]>(STORAGE_KEYS.LEAVE_REQUESTS, []);
  }
}

export function subscribeLeaveRequests(
  onData: (items: LeaveRequest[]) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'leaveRequests'),
    (snap) => {
      const list: LeaveRequest[] = [];
      snap.forEach((d) => list.push({ id: d.id, ...(d.data() as Omit<LeaveRequest, 'id'>) }));
      const sorted = list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      setLocal(STORAGE_KEYS.LEAVE_REQUESTS, sorted);
      onData(sorted);
    },
    () => {}
  );
}

export async function getLeaveBalanceTransactions(): Promise<LeaveBalanceTransaction[]> {
  try {
    const snap = await getDocs(collection(db, 'leaveBalanceTransactions'));
    const list: LeaveBalanceTransaction[] = [];
    snap.forEach((d) => list.push({ id: d.id, ...(d.data() as Omit<LeaveBalanceTransaction, 'id'>) }));
    const sorted = list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    setLocal(STORAGE_KEYS.LEAVE_TRANSACTIONS, sorted);
    return sorted;
  } catch {
    return getLocal<LeaveBalanceTransaction[]>(STORAGE_KEYS.LEAVE_TRANSACTIONS, []);
  }
}

export function subscribeLeaveBalanceTransactions(
  onData: (items: LeaveBalanceTransaction[]) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'leaveBalanceTransactions'),
    (snap) => {
      const list: LeaveBalanceTransaction[] = [];
      snap.forEach((d) => list.push({ id: d.id, ...(d.data() as Omit<LeaveBalanceTransaction, 'id'>) }));
      const sorted = list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      setLocal(STORAGE_KEYS.LEAVE_TRANSACTIONS, sorted);
      onData(sorted);
    },
    () => {}
  );
}

export async function getLeaveExpirationRuns(): Promise<LeaveExpirationRun[]> {
  try {
    const snap = await getDocs(collection(db, 'leaveExpirationRuns'));
    const list: LeaveExpirationRun[] = [];
    snap.forEach((d) => list.push({ id: d.id, ...(d.data() as Omit<LeaveExpirationRun, 'id'>) }));
    const sorted = list.sort((a, b) => (b.executedAt || '').localeCompare(a.executedAt || ''));
    setLocal(STORAGE_KEYS.LEAVE_EXPIRATION_RUNS, sorted);
    return sorted;
  } catch {
    return getLocal<LeaveExpirationRun[]>(STORAGE_KEYS.LEAVE_EXPIRATION_RUNS, []);
  }
}

export function subscribeLeaveExpirationRuns(
  onData: (items: LeaveExpirationRun[]) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'leaveExpirationRuns'),
    (snap) => {
      const list: LeaveExpirationRun[] = [];
      snap.forEach((d) => list.push({ id: d.id, ...(d.data() as Omit<LeaveExpirationRun, 'id'>) }));
      const sorted = list.sort((a, b) => (b.executedAt || '').localeCompare(a.executedAt || ''));
      setLocal(STORAGE_KEYS.LEAVE_EXPIRATION_RUNS, sorted);
      onData(sorted);
    },
    () => {}
  );
}

async function postAuthorizedLeaveApi<T>(path: string, body: Record<string, unknown>): Promise<T | null> {
  let idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
  if (!idToken) return null;

  let res: Response;
  try {
    res = await fetch(getApiUrl(path), {
      method: 'POST',
      headers: buildAdminAuthHeaders(idToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    });
    if (res.status === 401 && auth.currentUser) {
      const refreshed = await auth.currentUser.getIdToken(true).catch(() => undefined);
      if (refreshed) {
        idToken = refreshed;
        res = await fetch(getApiUrl(path), {
          method: 'POST',
          headers: buildAdminAuthHeaders(idToken, { 'Content-Type': 'application/json' }),
          body: JSON.stringify(body),
        });
      }
    }
  } catch {
    // Express API unreachable (e.g., static hosting); caller can perform authorized Firestore SDK write
    return null;
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (res.status === 404 || res.status === 405) {
      return null;
    }
    throw new Error(`Leave request failed (${res.status}).`);
  }

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Leave request failed (${res.status}).`);
  }
  return data as T;
}

export async function saveLeavePolicyAction(
  payload: Partial<AnnualLeavePolicy>,
  adminEmail: string
): Promise<AnnualLeavePolicy> {
  const apiRes = await postAuthorizedLeaveApi<{ policy: AnnualLeavePolicy }>('/api/leave/policies', payload as Record<string, unknown>);
  if (apiRes?.policy) {
    const cached = getLocal<AnnualLeavePolicy[]>(STORAGE_KEYS.LEAVE_POLICIES, []);
    setLocal(STORAGE_KEYS.LEAVE_POLICIES, [apiRes.policy, ...cached.filter((p) => p.policyId !== apiRes.policy.policyId)]);
    return apiRes.policy;
  }

  const nowIso = new Date().toISOString();
  const policies = getLocal<AnnualLeavePolicy[]>(STORAGE_KEYS.LEAVE_POLICIES, []);
  const policyId = payload.policyId || `pol_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const existing = policies.find((p) => p.policyId === policyId);
  const policy: AnnualLeavePolicy = {
    id: policyId,
    policyId,
    policyName: String(payload.policyName || '').trim(),
    description: payload.description?.trim() || undefined,
    annualEntitlementDays: roundToTwoDecimals(Number(payload.annualEntitlementDays) || 0),
    accrualMethod: payload.accrualMethod || 'monthly_accrual',
    accrualFrequency: payload.accrualFrequency || 'monthly',
    eligibilityStartRule: payload.eligibilityStartRule || 'after_waiting_period',
    waitingPeriodDays: Math.max(0, Number(payload.waitingPeriodDays) || 0),
    waitingPeriodMonths: Math.max(0, Number(payload.waitingPeriodMonths) || 0),
    tenureRules: Array.isArray(payload.tenureRules) ? payload.tenureRules : [],
    customSchedule: payload.customSchedule,
    leaveYearStartMonth: Math.min(12, Math.max(1, Number(payload.leaveYearStartMonth) || 1)),
    leaveYearStartDay: Math.min(31, Math.max(1, Number(payload.leaveYearStartDay) || 1)),
    prorationRule: payload.prorationRule || 'calendar_days',
    roundingRule: payload.roundingRule || 'nearest_half',
    maxAvailableBalance:
      payload.maxAvailableBalance !== undefined && payload.maxAvailableBalance !== null
        ? Math.max(0, Number(payload.maxAvailableBalance))
        : undefined,
    allowCarryForward: false,
    effectiveDate: payload.effectiveDate || nowIso.slice(0, 10),
    applicableGroups: payload.applicableGroups || [],
    status: payload.status === 'inactive' ? 'inactive' : 'active',
    createdAt: existing?.createdAt || nowIso,
    createdBy: existing?.createdBy || adminEmail,
    updatedAt: nowIso,
    updatedBy: adminEmail,
  };
  if (!policy.policyName) throw new Error('Policy Name is required.');

  // When signed in and API route wasn't available, write directly to Firestore via authorized client SDK
  if (auth.currentUser) {
    try {
      const firestorePolicy = sanitizeLeavePolicyForFirestore(policy);
      await setDoc(doc(db, 'annualLeavePolicies', policyId), firestorePolicy);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `annualLeavePolicies/${policyId}`);
    }
  }

  setLocal(STORAGE_KEYS.LEAVE_POLICIES, [policy, ...policies.filter((p) => p.policyId !== policyId)]);
  await addAuditLog(
    existing ? 'leave_policy_updated' : 'leave_policy_created',
    `${existing ? 'Updated' : 'Created'} policy "${policy.policyName}" (${policy.annualEntitlementDays}d/yr)`,
    adminEmail
  );
  return policy;
}

export async function assignEmployeeLeavePolicyAction(
  payload: {
    employeeId: string;
    policyId: string;
    effectiveDate: string;
    employmentStartDate?: string;
    reason?: string;
    asOfDate?: string;
  },
  adminEmail: string
): Promise<{ employee: Employee; balance: EmployeeLeaveBalance; changeLog: LeavePolicyChangeLog }> {
  const apiRes = await postAuthorizedLeaveApi<{
    employee: Employee;
    balance: EmployeeLeaveBalance;
    changeLog: LeavePolicyChangeLog;
  }>('/api/leave/assign-policy', payload);
  if (apiRes) {
    const emps = getLocal<Employee[]>(STORAGE_KEYS.EMPLOYEES, []);
    setLocal(STORAGE_KEYS.EMPLOYEES, emps.map((e) => (e.employeeId === apiRes.employee.employeeId ? apiRes.employee : e)));
    const bals = getLocal<EmployeeLeaveBalance[]>(STORAGE_KEYS.LEAVE_BALANCES, []);
    setLocal(STORAGE_KEYS.LEAVE_BALANCES, [apiRes.balance, ...bals.filter((b) => b.balanceId !== apiRes.balance.balanceId)]);
    const logs = getLocal<LeavePolicyChangeLog[]>(STORAGE_KEYS.LEAVE_POLICY_LOGS, []);
    setLocal(STORAGE_KEYS.LEAVE_POLICY_LOGS, [apiRes.changeLog, ...logs]);
    return apiRes;
  }

  // Authorized Firestore client fallback (or demo preview fallback)
  const nowIso = new Date().toISOString();
  const emps = auth.currentUser ? await getEmployees() : getLocal<Employee[]>(STORAGE_KEYS.EMPLOYEES, []);
  const policies = auth.currentUser ? await getLeavePolicies() : getLocal<AnnualLeavePolicy[]>(STORAGE_KEYS.LEAVE_POLICIES, []);
  const balances = auth.currentUser ? await getEmployeeLeaveBalances() : getLocal<EmployeeLeaveBalance[]>(STORAGE_KEYS.LEAVE_BALANCES, []);
  const logs = auth.currentUser ? await getLeavePolicyChangeLogs() : getLocal<LeavePolicyChangeLog[]>(STORAGE_KEYS.LEAVE_POLICY_LOGS, []);

  const emp = emps.find((e) => e.employeeId.toUpperCase() === payload.employeeId.toUpperCase());
  const policy = policies.find((p) => p.policyId === payload.policyId);
  if (!emp || !policy) throw new Error('Employee or Policy not found.');
  const startDate = payload.employmentStartDate?.trim() || emp.employmentStartDate || '';
  if (!parseIsoDateParts(startDate)) throw new Error('Valid Employment Start Date (YYYY-MM-DD) is required.');
  if (!parseIsoDateParts(payload.effectiveDate)) throw new Error('Valid Annual Leave Policy Effective Date (YYYY-MM-DD) is required.');

  const changeId = `polchg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const changeLog: LeavePolicyChangeLog = {
    id: changeId,
    changeId,
    employeeId: emp.employeeId,
    employeeName: emp.employeeName,
    ...(emp.annualLeavePolicyId ? { previousPolicyId: emp.annualLeavePolicyId } : {}),
    ...(emp.annualLeavePolicyName ? { previousPolicyName: emp.annualLeavePolicyName } : {}),
    newPolicyId: policy.policyId,
    newPolicyName: policy.policyName,
    effectiveDate: payload.effectiveDate,
    reason: payload.reason?.trim() || 'Policy updated by HR',
    changedBy: adminEmail,
    changedAt: nowIso,
  };
  const updatedEmp = buildCleanEmployeeCreatePayload(
    {
      ...(emp as unknown as Record<string, unknown>),
      employmentStartDate: startDate,
      annualLeavePolicyId: policy.policyId,
      annualLeavePolicyName: policy.policyName,
      leavePolicyEffectiveDate: payload.effectiveDate,
      leaveBalanceInitialized: true,
      updatedBy: adminEmail,
    },
    nowIso,
    emp.id || `emp_${emp.employeeId.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_')}`
  );
  const asOfDate = payload.asOfDate || nowIso.slice(0, 10);
  const period = resolveLeaveYearPeriod(asOfDate, policy.leaveYearStartMonth, policy.leaveYearStartDay);
  const existingBal = balances.find((b) => b.employeeId === emp.employeeId && b.leaveYear === period.leaveYear);
  const calc = calculateAnnualLeaveEntitlement({
    employee: updatedEmp,
    policy,
    asOfDate,
    existingBalance: existingBal,
    policyChangeLogs: [...logs, changeLog],
    allPolicies: policies,
  });
  const balId = `${emp.employeeId}_${period.leaveYear}`;
  const updatedBal: EmployeeLeaveBalance = existingBal?.isExpiredClosed
    ? existingBal
    : {
        id: balId,
        balanceId: balId,
        employeeId: emp.employeeId,
        employeeName: emp.employeeName,
        policyId: policy.policyId,
        policyName: policy.policyName,
        leaveYear: period.leaveYear,
        leaveYearStart: period.leaveYearStart,
        leaveYearEnd: period.leaveYearEnd,
        openingBalance: 0,
        earnedLeave: calc.earnedLeave,
        usedLeave: calc.usedLeave,
        approvedAdjustments: calc.approvedAdjustments,
        expiredLeave: calc.expiredLeave,
        remainingBalance: calc.remainingBalance,
        isExpiredClosed: false,
        lastCalculatedAt: nowIso,
        updatedAt: nowIso,
      };

  if (auth.currentUser) {
    try {
      const empDocId = updatedEmp.id || `emp_${emp.employeeId.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_')}`;
      await updateEmployee(empDocId, updatedEmp, adminEmail);
      await setDoc(doc(db, 'leavePolicyChangeLogs', changeId), changeLog);
      if (!existingBal?.isExpiredClosed) {
        await setDoc(doc(db, 'employeeLeaveBalances', balId), updatedBal);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `employees/${emp.employeeId}`);
    }
  }

  setLocal(STORAGE_KEYS.EMPLOYEES, emps.map((e) => (e.employeeId === emp.employeeId ? updatedEmp : e)));
  setLocal(STORAGE_KEYS.LEAVE_BALANCES, [updatedBal, ...balances.filter((b) => b.balanceId !== balId)]);
  setLocal(STORAGE_KEYS.LEAVE_POLICY_LOGS, [changeLog, ...logs]);
  await addAuditLog('employee_leave_policy_assigned', `Assigned "${policy.policyName}" to ${emp.employeeName} (${emp.employeeId}) effective ${payload.effectiveDate}`, adminEmail);
  return { employee: updatedEmp, balance: updatedBal, changeLog };
}

export async function applyLeaveMigrationAction(
  payload: { targetPolicyId?: string; asOfDate?: string; employeeIds?: string[] },
  adminEmail: string
): Promise<{ initializedCount: number; skippedCount: number }> {
  const apiRes = await postAuthorizedLeaveApi<{ initializedCount: number; skippedCount: number }>(
    '/api/leave/migration-apply',
    payload
  );
  if (apiRes) return apiRes;

  const nowIso = new Date().toISOString();
  const asOfDate = payload.asOfDate || nowIso.slice(0, 10);
  const emps = getLocal<Employee[]>(STORAGE_KEYS.EMPLOYEES, []);
  const policies = getLocal<AnnualLeavePolicy[]>(STORAGE_KEYS.LEAVE_POLICIES, []);
  const balances = getLocal<EmployeeLeaveBalance[]>(STORAGE_KEYS.LEAVE_BALANCES, []);
  const txs = getLocal<LeaveBalanceTransaction[]>(STORAGE_KEYS.LEAVE_TRANSACTIONS, []);

  const preview = buildLeaveMigrationPreview({
    employees: emps,
    policies,
    existingBalances: balances,
    asOfDate,
    targetPolicyId: payload.targetPolicyId,
  });

  let initializedCount = 0;
  let skippedCount = 0;
  const updatedEmps = [...emps];
  const updatedBals = [...balances];
  const addedTxs: LeaveBalanceTransaction[] = [];

  for (const item of preview) {
    if (item.status !== 'ready') {
      skippedCount++;
      continue;
    }
    const policy = policies.find((p) => p.policyId === item.assignedPolicyId);
    if (!policy) continue;
    const period = resolveLeaveYearPeriod(asOfDate, policy.leaveYearStartMonth, policy.leaveYearStartDay);
    const balId = `${item.employeeId}_${period.leaveYear}`;
    updatedBals.push({
      id: balId,
      balanceId: balId,
      employeeId: item.employeeId,
      employeeName: item.employeeName,
      policyId: policy.policyId,
      policyName: policy.policyName,
      leaveYear: period.leaveYear,
      leaveYearStart: period.leaveYearStart,
      leaveYearEnd: period.leaveYearEnd,
      openingBalance: 0,
      earnedLeave: item.earnedLeave,
      usedLeave: 0,
      approvedAdjustments: 0,
      expiredLeave: 0,
      remainingBalance: item.remainingBalance,
      isExpiredClosed: false,
      lastCalculatedAt: nowIso,
      updatedAt: nowIso,
    });
    const txId = `tx_mig_${item.employeeId}_${period.leaveYear}`;
    addedTxs.push({
      id: txId,
      transactionId: txId,
      employeeId: item.employeeId,
      employeeName: item.employeeName,
      leaveYear: period.leaveYear,
      transactionType: 'annual_accrual',
      daysDelta: item.earnedLeave,
      balanceBefore: 0,
      balanceAfter: item.remainingBalance,
      reason: `Migration initialization under "${policy.policyName}" (${asOfDate})`,
      createdBy: adminEmail,
      createdAt: nowIso,
      idempotencyKey: txId,
    });
    const eIdx = updatedEmps.findIndex((e) => e.employeeId === item.employeeId);
    if (eIdx >= 0) {
      updatedEmps[eIdx] = {
        ...updatedEmps[eIdx],
        annualLeavePolicyId: policy.policyId,
        annualLeavePolicyName: policy.policyName,
        leavePolicyEffectiveDate: updatedEmps[eIdx].leavePolicyEffectiveDate || period.leaveYearStart,
        leaveBalanceInitialized: true,
        updatedDate: nowIso,
      };
    }
    initializedCount++;
  }

  setLocal(STORAGE_KEYS.EMPLOYEES, updatedEmps);
  setLocal(STORAGE_KEYS.LEAVE_BALANCES, updatedBals);
  setLocal(STORAGE_KEYS.LEAVE_TRANSACTIONS, [...addedTxs, ...txs]);
  await addAuditLog('leave_migration_applied', `Migration initialized ${initializedCount} employees (${skippedCount} skipped)`, adminEmail);
  return { initializedCount, skippedCount };
}

export async function adjustLeaveBalanceAction(
  payload: { employeeId: string; leaveYear: string; days: number; reason: string },
  adminEmail: string
): Promise<{ balance: EmployeeLeaveBalance; transaction: LeaveBalanceTransaction }> {
  const apiRes = await postAuthorizedLeaveApi<{
    balance: EmployeeLeaveBalance;
    transaction: LeaveBalanceTransaction;
  }>('/api/leave/adjust', payload);
  if (apiRes) return apiRes;

  const balances = getLocal<EmployeeLeaveBalance[]>(STORAGE_KEYS.LEAVE_BALANCES, []);
  const bal = balances.find((b) => b.employeeId === payload.employeeId && b.leaveYear === payload.leaveYear);
  if (!bal) throw new Error('Leave balance record not found.');
  if (bal.isExpiredClosed) throw new Error('Closed year balances cannot be modified.');
  const days = roundToTwoDecimals(payload.days);
  if (!days || !payload.reason.trim()) throw new Error('Non-zero days and reason are required.');
  const before = bal.remainingBalance;
  const nextAdj = roundToTwoDecimals(bal.approvedAdjustments + days);
  const after = roundToTwoDecimals(bal.openingBalance + bal.earnedLeave + nextAdj - bal.usedLeave - bal.expiredLeave);
  if (after < 0) throw new Error(`Balance cannot become negative (${after} days).`);
  const nowIso = new Date().toISOString();
  const nextBal: EmployeeLeaveBalance = { ...bal, approvedAdjustments: nextAdj, remainingBalance: after, updatedAt: nowIso };
  const tx: LeaveBalanceTransaction = {
    id: `tx_adj_${Date.now()}`,
    transactionId: `tx_adj_${Date.now()}`,
    employeeId: bal.employeeId,
    employeeName: bal.employeeName,
    leaveYear: bal.leaveYear,
    transactionType: 'manual_adjustment',
    daysDelta: days,
    balanceBefore: before,
    balanceAfter: after,
    reason: payload.reason.trim(),
    createdBy: adminEmail,
    createdAt: nowIso,
  };
  setLocal(STORAGE_KEYS.LEAVE_BALANCES, balances.map((b) => (b.balanceId === bal.balanceId ? nextBal : b)));
  const txs = getLocal<LeaveBalanceTransaction[]>(STORAGE_KEYS.LEAVE_TRANSACTIONS, []);
  setLocal(STORAGE_KEYS.LEAVE_TRANSACTIONS, [tx, ...txs]);
  await addAuditLog('leave_balance_adjusted', `Adjusted ${bal.employeeId} (${bal.leaveYear}) by ${days}d: ${payload.reason}`, adminEmail);
  return { balance: nextBal, transaction: tx };
}

export async function submitLeaveRequestAction(
  payload: {
    employeeId: string;
    leaveType: LeaveType;
    startDate: string;
    endDate: string;
    totalDays?: number;
    reason?: string;
  },
  adminEmail: string
): Promise<LeaveRequest> {
  const apiRes = await postAuthorizedLeaveApi<{ request: LeaveRequest }>('/api/leave/requests', payload);
  if (apiRes?.request) {
    const reqs = getLocal<LeaveRequest[]>(STORAGE_KEYS.LEAVE_REQUESTS, []);
    setLocal(STORAGE_KEYS.LEAVE_REQUESTS, [apiRes.request, ...reqs]);
    return apiRes.request;
  }

  const emps = getLocal<Employee[]>(STORAGE_KEYS.EMPLOYEES, []);
  const policies = getLocal<AnnualLeavePolicy[]>(STORAGE_KEYS.LEAVE_POLICIES, []);
  const balances = getLocal<EmployeeLeaveBalance[]>(STORAGE_KEYS.LEAVE_BALANCES, []);
  const emp = emps.find((e) => e.employeeId === payload.employeeId);
  if (!emp) throw new Error('Employee not found.');
  if (payload.endDate < payload.startDate) throw new Error('End Date cannot be before Start Date.');
  const totalDays = payload.totalDays && payload.totalDays > 0
    ? roundToTwoDecimals(payload.totalDays)
    : daysBetweenInclusive(payload.startDate, payload.endDate);
  const policy = emp.annualLeavePolicyId ? policies.find((p) => p.policyId === emp.annualLeavePolicyId) : undefined;
  const period = resolveLeaveYearPeriod(payload.startDate, policy?.leaveYearStartMonth || 1, policy?.leaveYearStartDay || 1);
  const bal = balances.find((b) => b.employeeId === emp.employeeId && b.leaveYear === period.leaveYear);
  const evalRes = evaluateLeaveRequestBalance({
    leaveType: payload.leaveType,
    totalDays,
    availableBalance: bal ? bal.remainingBalance : 0,
    isConfiguredPolicy: payload.leaveType !== 'annual' || Boolean(emp.employmentStartDate && policy && bal),
  });
  const nowIso = new Date().toISOString();
  const reqId = `lreq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const rec: LeaveRequest = {
    id: reqId,
    requestId: reqId,
    employeeId: emp.employeeId,
    employeeName: emp.employeeName,
    leaveType: payload.leaveType,
    startDate: payload.startDate,
    endDate: payload.endDate,
    totalDays,
    isPaidLeave: payload.leaveType !== 'unpaid',
    leaveYear: period.leaveYear,
    affectedPayrollMonths: getAffectedPayrollMonths(payload.startDate, payload.endDate),
    reason: payload.reason?.trim() || undefined,
    status: 'pending',
    balanceShortageDays: evalRes.shortageDays > 0 ? evalRes.shortageDays : undefined,
    createdBy: adminEmail,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const reqs = getLocal<LeaveRequest[]>(STORAGE_KEYS.LEAVE_REQUESTS, []);
  setLocal(STORAGE_KEYS.LEAVE_REQUESTS, [rec, ...reqs]);
  await addAuditLog('leave_request_created', `Created ${payload.leaveType} leave request (${totalDays}d) for ${emp.employeeName}`, adminEmail);
  return rec;
}

export async function reviewLeaveRequestAction(
  payload: {
    requestId: string;
    action: 'approve' | 'reject' | 'cancel';
    reviewNotes?: string;
    splitPaidAnnualDays?: number;
    splitUnpaidDays?: number;
  },
  adminEmail: string
): Promise<{ request: LeaveRequest; skippedLockedMonths?: string[] }> {
  const apiRes = await postAuthorizedLeaveApi<{ request: LeaveRequest; skippedLockedMonths?: string[] }>(
    '/api/leave/requests/review',
    payload
  );
  if (apiRes?.request) return apiRes;

  // Demo fallback syncing balances, ledger & unlocked payroll records
  const nowIso = new Date().toISOString();
  const reqs = getLocal<LeaveRequest[]>(STORAGE_KEYS.LEAVE_REQUESTS, []);
  const reqItem = reqs.find((r) => r.requestId === payload.requestId);
  if (!reqItem) throw new Error('Leave request not found.');
  const balances = getLocal<EmployeeLeaveBalance[]>(STORAGE_KEYS.LEAVE_BALANCES, []);
  const txs = getLocal<LeaveBalanceTransaction[]>(STORAGE_KEYS.LEAVE_TRANSACTIONS, []);

  let updatedReq: LeaveRequest;
  if (payload.action === 'reject') {
    if (reqItem.status !== 'pending') throw new Error('Only pending requests can be rejected.');
    updatedReq = { ...reqItem, status: 'rejected', reviewedBy: adminEmail, reviewedAt: nowIso, reviewNotes: payload.reviewNotes, updatedAt: nowIso };
    setLocal(STORAGE_KEYS.LEAVE_REQUESTS, reqs.map((r) => (r.requestId === reqItem.requestId ? updatedReq : r)));
    return { request: updatedReq };
  }

  if (payload.action === 'cancel') {
    const wasApproved = reqItem.status === 'approved';
    const paidAnnualUsed = reqItem.approvedPaidAnnualDays ?? (reqItem.leaveType === 'annual' && reqItem.isPaidLeave ? reqItem.totalDays : 0);
    if (wasApproved && reqItem.leaveType === 'annual' && paidAnnualUsed > 0) {
      const bal = balances.find((b) => b.employeeId === reqItem.employeeId && b.leaveYear === reqItem.leaveYear);
      if (bal && !bal.isExpiredClosed) {
        const before = bal.remainingBalance;
        const nextUsed = Math.max(0, roundToTwoDecimals(bal.usedLeave - paidAnnualUsed));
        const after = roundToTwoDecimals(bal.openingBalance + bal.earnedLeave + bal.approvedAdjustments - nextUsed - bal.expiredLeave);
        setLocal(STORAGE_KEYS.LEAVE_BALANCES, balances.map((b) => (b.balanceId === bal.balanceId ? { ...bal, usedLeave: nextUsed, remainingBalance: after, updatedAt: nowIso } : b)));
        setLocal(STORAGE_KEYS.LEAVE_TRANSACTIONS, [
          {
            id: `tx_rev_${reqItem.requestId}`,
            transactionId: `tx_rev_${reqItem.requestId}`,
            employeeId: reqItem.employeeId,
            employeeName: reqItem.employeeName,
            leaveYear: reqItem.leaveYear,
            transactionType: 'reversal',
            daysDelta: paidAnnualUsed,
            balanceBefore: before,
            balanceAfter: after,
            relatedRequestId: reqItem.requestId,
            reason: `Reversed approved leave ${reqItem.requestId}`,
            createdBy: adminEmail,
            createdAt: nowIso,
          },
          ...txs,
        ]);
      }
    }
    updatedReq = { ...reqItem, status: 'cancelled', reviewedBy: adminEmail, reviewedAt: nowIso, reviewNotes: payload.reviewNotes, updatedAt: nowIso };
  } else {
    if (reqItem.status === 'approved') throw new Error('Duplicate Approval Blocked: Request already approved.');
    const bal = balances.find((b) => b.employeeId === reqItem.employeeId && b.leaveYear === reqItem.leaveYear);
    const evalRes = evaluateLeaveRequestBalance({
      leaveType: reqItem.leaveType,
      totalDays: reqItem.totalDays,
      availableBalance: bal ? bal.remainingBalance : 0,
      splitPaidAnnualDays: payload.splitPaidAnnualDays,
      splitUnpaidDays: payload.splitUnpaidDays,
      isConfiguredPolicy: reqItem.leaveType !== 'annual' || Boolean(bal),
    });
    if (!evalRes.canApprove) throw new Error(evalRes.error || 'Insufficient leave balance.');
    const paidAnnual = evalRes.suggestedPaidAnnualDays;
    const unpaid = evalRes.suggestedUnpaidDays;
    if (reqItem.leaveType === 'annual' && bal && paidAnnual > 0) {
      const before = bal.remainingBalance;
      const nextUsed = roundToTwoDecimals(bal.usedLeave + paidAnnual);
      const after = roundToTwoDecimals(bal.openingBalance + bal.earnedLeave + bal.approvedAdjustments - nextUsed - bal.expiredLeave);
      setLocal(STORAGE_KEYS.LEAVE_BALANCES, balances.map((b) => (b.balanceId === bal.balanceId ? { ...bal, usedLeave: nextUsed, remainingBalance: after, updatedAt: nowIso } : b)));
      setLocal(STORAGE_KEYS.LEAVE_TRANSACTIONS, [
        {
          id: `tx_app_${reqItem.requestId}`,
          transactionId: `tx_app_${reqItem.requestId}`,
          employeeId: reqItem.employeeId,
          employeeName: reqItem.employeeName,
          leaveYear: reqItem.leaveYear,
          transactionType: 'approved_leave',
          daysDelta: -paidAnnual,
          balanceBefore: before,
          balanceAfter: after,
          relatedRequestId: reqItem.requestId,
          reason: unpaid > 0 ? `Approved Split Leave (${paidAnnual}d Paid Annual + ${unpaid}d Unpaid)` : `Approved Paid Annual Leave (${paidAnnual}d)`,
          createdBy: adminEmail,
          createdAt: nowIso,
        },
        ...txs,
      ]);
    }
    updatedReq = {
      ...reqItem,
      status: 'approved',
      isPaidLeave: reqItem.leaveType !== 'unpaid' && (reqItem.leaveType !== 'annual' || paidAnnual > 0),
      approvedPaidAnnualDays: paidAnnual,
      approvedUnpaidDays: unpaid,
      reviewedBy: adminEmail,
      reviewedAt: nowIso,
      reviewNotes: payload.reviewNotes,
      updatedAt: nowIso,
    };
  }

  const nextReqs = reqs.map((r) => (r.requestId === reqItem.requestId ? updatedReq : r));
  setLocal(STORAGE_KEYS.LEAVE_REQUESTS, nextReqs);

  // Sync unlocked local payroll records in affected months
  const allRecs = getLocal<Record<string, PayrollRecord[]>>(STORAGE_KEYS.RECORDS, {});
  const skippedLockedMonths: string[] = [];
  for (const mId of updatedReq.affectedPayrollMonths || getAffectedPayrollMonths(updatedReq.startDate, updatedReq.endDate)) {
    const list = allRecs[mId] || [];
    allRecs[mId] = list.map((rec) => {
      if (rec.employeeId !== updatedReq.employeeId) return rec;
      if (rec.confirmationStatus === 'confirmed' || rec.confirmationStatus === 'locked') {
        skippedLockedMonths.push(mId);
        return rec;
      }
      const agg = aggregateEmployeeLeaveDaysForMonth(nextReqs, rec.employeeId, mId);
      const rawFields = { ...(rec.salaryFields || {}) };
      const exp = Number(rawFields['应出勤'] ?? 0);
      const curAct = Number(rawFields['实际出勤'] ?? exp);
      const prevSum = rec.leaveSummary;
      if (exp > 0) {
        const baseAbs = Math.max(0, roundToTwoDecimals(exp - curAct - (prevSum?.approvedPaidAnnualDays ?? 0) - (prevSum?.approvedOtherPaidDays ?? 0) - (prevSum?.approvedUnpaidDays ?? 0)));
        rawFields['实际出勤'] = Math.max(0, roundToTwoDecimals(exp - agg.approvedPaidAnnualDays - agg.approvedOtherPaidDays - agg.approvedUnpaidDays - baseAbs));
      }
      const calc = calculatePayrollBreakdown(rawFields, {
        customAllowances: rec.customAllowances,
        customDeductions: rec.customDeductions,
        overtimeRecords: rec.overtimeRecords,
        leaveIntegration: {
          enabled: true,
          approvedPaidAnnualDays: agg.approvedPaidAnnualDays,
          approvedOtherPaidDays: agg.approvedOtherPaidDays,
          approvedUnpaidDays: agg.approvedUnpaidDays,
          leaveAdjustedAt: nowIso,
        },
        forceCalculateTotals: true,
      });
      return { ...rec, netSalary: calc.netSalary, salaryFields: calc.salaryFields, leaveSummary: calc.leaveSummary, updatedDate: nowIso };
    });
  }
  setLocal(STORAGE_KEYS.RECORDS, allRecs);
  await addAuditLog(`leave_request_${payload.action}`, `${payload.action} leave ${reqItem.requestId} (${reqItem.employeeId})`, adminEmail);
  return { request: updatedReq, skippedLockedMonths };
}

export async function confirmYearEndExpirationAction(
  payload: { previousLeaveYear: string; employeeIds?: string[] },
  adminEmail: string
): Promise<{ expiredCount: number; totalExpiredDays: number }> {
  const apiRes = await postAuthorizedLeaveApi<{ expiredCount: number; totalExpiredDays: number }>(
    '/api/leave/expiration-confirm',
    payload
  );
  if (apiRes) return apiRes;

  const nowIso = new Date().toISOString();
  const emps = getLocal<Employee[]>(STORAGE_KEYS.EMPLOYEES, []);
  const policies = getLocal<AnnualLeavePolicy[]>(STORAGE_KEYS.LEAVE_POLICIES, []);
  const balances = getLocal<EmployeeLeaveBalance[]>(STORAGE_KEYS.LEAVE_BALANCES, []);
  const runs = getLocal<LeaveExpirationRun[]>(STORAGE_KEYS.LEAVE_EXPIRATION_RUNS, []);
  const txs = getLocal<LeaveBalanceTransaction[]>(STORAGE_KEYS.LEAVE_TRANSACTIONS, []);

  const preview = buildLeaveExpirationPreview({
    employees: emps,
    policies,
    balances,
    expirationRuns: runs,
    previousLeaveYear: payload.previousLeaveYear,
  });
  const eligible = preview.filter((p) => !p.alreadyExpired);
  if (eligible.length === 0) throw new Error(`Year ${payload.previousLeaveYear} has already been expired and closed.`);

  let nextBals = [...balances];
  const newRuns: LeaveExpirationRun[] = [];
  const newTxs: LeaveBalanceTransaction[] = [];
  let totalExpiredDays = 0;

  for (const item of eligible) {
    const prevBal = nextBals.find((b) => b.employeeId === item.employeeId && b.leaveYear === payload.previousLeaveYear);
    if (!prevBal) continue;
    const days = Math.max(0, roundToTwoDecimals(prevBal.remainingBalance));
    nextBals = nextBals.map((b) =>
      b.balanceId === prevBal.balanceId
        ? { ...b, expiredLeave: roundToTwoDecimals(b.expiredLeave + days), remainingBalance: 0, isExpiredClosed: true, closedAt: nowIso, updatedAt: nowIso }
        : b
    );
    const nextPeriod = getNextLeaveYearPeriod(payload.previousLeaveYear, 1, 1);
    const nextBalId = `${prevBal.employeeId}_${nextPeriod.leaveYear}`;
    if (!nextBals.some((b) => b.balanceId === nextBalId)) {
      nextBals.push({
        id: nextBalId,
        balanceId: nextBalId,
        employeeId: prevBal.employeeId,
        employeeName: prevBal.employeeName,
        policyId: prevBal.policyId,
        policyName: prevBal.policyName,
        leaveYear: nextPeriod.leaveYear,
        leaveYearStart: nextPeriod.leaveYearStart,
        leaveYearEnd: nextPeriod.leaveYearEnd,
        openingBalance: 0,
        earnedLeave: 0,
        usedLeave: 0,
        approvedAdjustments: 0,
        expiredLeave: 0,
        remainingBalance: 0,
        isExpiredClosed: false,
        lastCalculatedAt: nowIso,
        updatedAt: nowIso,
      });
    }
    newTxs.push({
      id: `tx_exp_${prevBal.employeeId}_${payload.previousLeaveYear}`,
      transactionId: `tx_exp_${prevBal.employeeId}_${payload.previousLeaveYear}`,
      employeeId: prevBal.employeeId,
      employeeName: prevBal.employeeName,
      leaveYear: payload.previousLeaveYear,
      transactionType: 'leave_expiration',
      daysDelta: -days,
      balanceBefore: days,
      balanceAfter: 0,
      reason: `Year-end unused leave expiration (${payload.previousLeaveYear} -> ${nextPeriod.leaveYear}, No Carry-Forward)`,
      createdBy: adminEmail,
      createdAt: nowIso,
    });
    newRuns.push({
      id: `exp_${payload.previousLeaveYear}_${prevBal.employeeId}`,
      runId: `exp_${payload.previousLeaveYear}_${prevBal.employeeId}`,
      employeeId: prevBal.employeeId,
      employeeName: prevBal.employeeName,
      previousLeaveYear: payload.previousLeaveYear,
      newLeaveYear: nextPeriod.leaveYear,
      expiredDays: days,
      newOpeningBalance: 0,
      executedBy: adminEmail,
      executedAt: nowIso,
      status: 'completed',
    });
    totalExpiredDays = roundToTwoDecimals(totalExpiredDays + days);
  }
  setLocal(STORAGE_KEYS.LEAVE_BALANCES, nextBals);
  setLocal(STORAGE_KEYS.LEAVE_TRANSACTIONS, [...newTxs, ...txs]);
  setLocal(STORAGE_KEYS.LEAVE_EXPIRATION_RUNS, [...newRuns, ...runs]);
  await addAuditLog('leave_year_expired', `Expired ${totalExpiredDays} unused days for ${payload.previousLeaveYear} (New Opening Balance = 0)`, adminEmail);
  return { expiredCount: newRuns.length, totalExpiredDays };
}


