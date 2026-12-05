import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import config from '../../firebase-applet-config.json' with { type: 'json' };
import {
  PayrollRecord,
  PayrollTaxSettings,
  Employee,
  TelegramSettings,
  HrContactSettings,
  Admin,
  AdminRoleValue,
  RoleDefinition,
  AuditLog,
  MessageLog,
  ConfirmationRecord,
  AnnualLeavePolicy,
  EmployeeLeaveBalance,
  LeavePolicyChangeLog,
  LeaveRequest,
  LeaveBalanceTransaction,
  LeaveExpirationRun,
} from '../types';
import {
  DEFAULT_PAYROLL_TAX_SETTINGS,
  normalizePayrollTaxSettings,
} from '../utils/payrollTaxEngine';
import {
  ALL_SUPERADMIN_PERMISSIONS,
  DEFAULT_HR_MANAGER_PERMISSIONS,
  DEFAULT_HR_STAFF_PERMISSIONS,
  DEFAULT_VIEWER_PERMISSIONS,
  buildRolesMap,
  getSortedRolesList,
  isSystemRoleId,
  normalizeRoleId,
  resolveEffectivePermissionsForRole,
  sanitizeRolePermissions,
} from '../utils/rbac';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Initialize Firebase Admin once
const adminApp = getApps().length === 0 ? initializeApp({ projectId: config.projectId }) : getApps()[0];
const adminAuth = getAuth(adminApp);

export const BOOTSTRAP_ADMIN_EMAIL = 'tttaaa220011@gmail.com';
export const BOOTSTRAP_ADMIN_EMAILS = ['tttaaa220011@gmail.com', 'xiao89031@gmail.com'];

// Server-side disk cache directory for offline resilience and Telegram callback access
const DATA_DIR = path.join(process.cwd(), '.data');
if (!fs.existsSync(DATA_DIR)) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch (err) {
    console.warn('[ServerFirestore] Could not create .data directory:', err);
  }
}
const RECORDS_CACHE_FILE = path.join(DATA_DIR, 'payroll_records_cache.json');
const EMPLOYEES_CACHE_FILE = path.join(DATA_DIR, 'employees_cache.json');
const CONFIRMATIONS_CACHE_FILE = path.join(DATA_DIR, 'confirmations_cache.json');
const LEAVE_POLICIES_CACHE_FILE = path.join(DATA_DIR, 'leave_policies_cache.json');
const LEAVE_BALANCES_CACHE_FILE = path.join(DATA_DIR, 'leave_balances_cache.json');
const LEAVE_POLICY_LOGS_CACHE_FILE = path.join(DATA_DIR, 'leave_policy_logs_cache.json');
const LEAVE_REQUESTS_CACHE_FILE = path.join(DATA_DIR, 'leave_requests_cache.json');
const LEAVE_TX_CACHE_FILE = path.join(DATA_DIR, 'leave_transactions_cache.json');
const LEAVE_EXP_RUNS_CACHE_FILE = path.join(DATA_DIR, 'leave_expiration_runs_cache.json');
const TAX_SETTINGS_CACHE_FILE = path.join(DATA_DIR, 'payroll_tax_settings_cache.json');

// In-process per-record mutex queue to prevent concurrent duplicate salary confirmations
const recordMutationLocks = new Map<string, Promise<unknown>>();

async function withRecordLock<T>(recordId: string, fn: () => Promise<T>): Promise<T> {
  const prev = recordMutationLocks.get(recordId) || Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = prev.then(() => next);
  recordMutationLocks.set(recordId, queued);
  try {
    await prev;
    return await fn();
  } finally {
    release();
    if (recordMutationLocks.get(recordId) === queued) {
      recordMutationLocks.delete(recordId);
    }
  }
}

/**
 * Reads server-cached payroll records from disk.
 */
export function readServerRecordsCache(): Record<string, PayrollRecord> {
  try {
    if (fs.existsSync(RECORDS_CACHE_FILE)) {
      const raw = fs.readFileSync(RECORDS_CACHE_FILE, 'utf-8');
      return JSON.parse(raw);
    }
  } catch (err) {
    console.warn('[ServerFirestore] Could not read records cache file:', err);
  }
  return {};
}

/**
 * Reads server-cached deterministic confirmation records from disk.
 */
export function readServerConfirmationsCache(): Record<string, ConfirmationRecord> {
  try {
    if (fs.existsSync(CONFIRMATIONS_CACHE_FILE)) {
      const raw = fs.readFileSync(CONFIRMATIONS_CACHE_FILE, 'utf-8');
      return JSON.parse(raw);
    }
  } catch (err) {
    console.warn('[ServerFirestore] Could not read confirmations cache file:', err);
  }
  return {};
}

/**
 * Writes payroll records to server disk cache while preserving existing confirmed state
 * so stale client payloads cannot downgrade an already-confirmed salary record.
 */
export function writeServerRecordsCache(records: PayrollRecord[], allowConfirmationDowngrade = false): void {
  try {
    const current = readServerRecordsCache();
    const confirmations = readServerConfirmationsCache();
    for (const r of records) {
      const docId = r.payrollRecordId || `${r.payrollMonth}_${r.employeeId}`;
      const existing = current[docId];
      const existingConf = confirmations[`conf_${docId}`];
      const merged: PayrollRecord = { ...r, payrollRecordId: docId };

      if (!allowConfirmationDowngrade) {
        if (existing?.confirmationStatus === 'confirmed' && merged.confirmationStatus !== 'confirmed') {
          merged.confirmationStatus = 'confirmed';
          merged.confirmedAt = existing.confirmedAt;
          merged.confirmedByChatId = existing.confirmedByChatId;
        } else if (existingConf?.status === 'confirmed' && merged.confirmationStatus !== 'confirmed') {
          merged.confirmationStatus = 'confirmed';
          merged.confirmedAt = existingConf.confirmedAt;
          merged.confirmedByChatId = existingConf.telegramChatId;
        }
      }

      current[docId] = merged;
    }
    fs.writeFileSync(RECORDS_CACHE_FILE, JSON.stringify(current, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[ServerFirestore] Could not write records cache file:', err);
  }
}

export interface AtomicConfirmResult {
  status: 'confirmed' | 'already_confirmed' | 'unauthorized' | 'not_found';
  record?: PayrollRecord;
  confirmation?: ConfirmationRecord;
}

/**
 * Atomically confirms a payroll record once under an in-process per-record lock.
 * Rejects unauthorized Chat IDs and guarantees duplicate callbacks cannot re-confirm,
 * overwrite confirmedAt, or create duplicate ConfirmationRecord entries.
 */
export async function confirmPayrollRecordAtomically(params: {
  recordId: string;
  chatId: string;
  fallbackRecord?: PayrollRecord | null;
}): Promise<AtomicConfirmResult> {
  const { recordId, chatId, fallbackRecord } = params;
  const cleanChatId = String(chatId || '').trim();

  return withRecordLock(recordId, async () => {
    const records = readServerRecordsCache();
    const confirmations = readServerConfirmationsCache();
    const current = records[recordId] || fallbackRecord || null;

    if (!current) {
      return { status: 'not_found' };
    }

    if (!current.telegramChatId || String(current.telegramChatId).trim() !== cleanChatId) {
      return { status: 'unauthorized' };
    }

    const confId = `conf_${recordId}`;
    const existingConf = confirmations[confId];

    if (current.confirmationStatus === 'confirmed' || existingConf?.status === 'confirmed') {
      const normalizedRecord: PayrollRecord = {
        ...current,
        payrollRecordId: recordId,
        confirmationStatus: 'confirmed',
        confirmedAt: current.confirmedAt || existingConf?.confirmedAt,
        confirmedByChatId: current.confirmedByChatId || existingConf?.telegramChatId,
      };
      return {
        status: 'already_confirmed',
        record: normalizedRecord,
        confirmation: existingConf,
      };
    }

    const now = new Date().toISOString();
    const updatedRecord: PayrollRecord = {
      ...current,
      payrollRecordId: recordId,
      confirmationStatus: 'confirmed',
      confirmedAt: now,
      confirmedByChatId: cleanChatId,
      updatedDate: now,
    };

    const confirmation: ConfirmationRecord = {
      id: confId,
      confirmationId: confId,
      payrollRecordId: recordId,
      employeeId: current.employeeId,
      telegramChatId: cleanChatId,
      status: 'confirmed',
      confirmedAt: now,
    };

    records[recordId] = updatedRecord;
    confirmations[confId] = confirmation;

    fs.writeFileSync(RECORDS_CACHE_FILE, JSON.stringify(records, null, 2), 'utf-8');
    fs.writeFileSync(CONFIRMATIONS_CACHE_FILE, JSON.stringify(confirmations, null, 2), 'utf-8');

    return {
      status: 'confirmed',
      record: updatedRecord,
      confirmation,
    };
  });
}

/**
 * Reads server-cached employees from disk.
 */
export function readServerEmployeesCache(): Employee[] {
  try {
    if (fs.existsSync(EMPLOYEES_CACHE_FILE)) {
      const raw = fs.readFileSync(EMPLOYEES_CACHE_FILE, 'utf-8');
      return JSON.parse(raw);
    }
  } catch (err) {
    console.warn('[ServerFirestore] Could not read employees cache file:', err);
  }
  return [];
}

/**
 * Writes employees to server disk cache.
 */
export function writeServerEmployeesCache(employees: Employee[]): void {
  try {
    const current = readServerEmployeesCache();
    const map = new Map<string, Employee>();
    for (const e of current) {
      map.set(e.employeeId.toUpperCase(), e);
    }
    for (const e of employees) {
      map.set(e.employeeId.toUpperCase(), e);
    }
    fs.writeFileSync(EMPLOYEES_CACHE_FILE, JSON.stringify(Array.from(map.values()), null, 2), 'utf-8');
  } catch (err) {
    console.warn('[ServerFirestore] Could not write employees cache file:', err);
  }
}

/**
 * Looks up an admin document in Firestore via REST API using the user's ID token.
 */
export async function getAdminFromFirestore(
  email: string,
  idToken: string,
  uid?: string
): Promise<Admin | null> {
  const normalized = email.toLowerCase().trim();
  if (!normalized) return null;

  // 1. Direct lookup by canonical email doc ID (/admins/{email})
  try {
    const directUrl = `${FIRESTORE_BASE_URL}/admins/${encodeURIComponent(normalized)}`;
    const directRes = await fetch(directUrl, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (directRes.ok) {
      const doc = await directRes.json();
      return parseFirestoreDoc<Admin>(doc);
    }
    if (directRes.status !== 404) {
      console.warn('[ServerFirestore] Direct admin lookup status:', directRes.status);
    }
  } catch (err) {
    console.warn('[ServerFirestore] Direct admin lookup warning:', err);
  }

  // 1b. Direct UID lookup fallback (permitted by firestore.rules allow get)
  if (uid) {
    try {
      const uidUrl = `${FIRESTORE_BASE_URL}/admins/${encodeURIComponent(uid)}`;
      const uidRes = await fetch(uidUrl, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (uidRes.ok) {
        const doc = await uidRes.json();
        return parseFirestoreDoc<Admin>(doc);
      }
    } catch (err) {
      console.warn('[ServerFirestore] UID admin lookup warning:', err);
    }
  }

  // 2. Fallback query for legacy underscore-keyed admin docs
  try {
    const queryUrl = `${FIRESTORE_BASE_URL}:runQuery`;
    const body = {
      structuredQuery: {
        from: [{ collectionId: 'admins' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'email' },
            op: 'EQUAL',
            value: { stringValue: normalized },
          },
        },
        limit: 1,
      },
    };
    const qRes = await fetch(queryUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(body),
    });
    if (qRes.ok) {
      const rows: any[] = await qRes.json();
      const firstDoc = rows.find((r) => r.document)?.document;
      if (firstDoc) {
        return parseFirestoreDoc<Admin>(firstDoc);
      }
    }
  } catch (err) {
    console.warn('[ServerFirestore] Admin query lookup warning:', err);
  }

  return null;
}

/**
 * Verifies a Firebase ID token and resolves permissions strictly from centralized RBAC role definitions.
 */
export {
  ALL_SUPERADMIN_PERMISSIONS,
  DEFAULT_HR_MANAGER_PERMISSIONS,
  DEFAULT_HR_STAFF_PERMISSIONS,
  DEFAULT_VIEWER_PERMISSIONS,
};

export async function getRoleDefinitionFromFirestore(
  roleId: string,
  idToken?: string
): Promise<RoleDefinition | null> {
  const normalizedRole = normalizeRoleId(roleId);
  if (!normalizedRole || !idToken) return null;
  const url = `${FIRESTORE_BASE_URL}/roles/${encodeURIComponent(normalizedRole)}`;
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (res.status === 404 || !res.ok) {
      return null;
    }
    const doc = await res.json();
    return parseFirestoreDoc<RoleDefinition>(doc);
  } catch (err) {
    console.warn(`[ServerFirestore] Error reading role '${normalizedRole}':`, err);
    return null;
  }
}

export async function getAllRolesFromFirestore(idToken: string): Promise<RoleDefinition[]> {
  const remote = await listCollectionFromFirestore<RoleDefinition>('roles', idToken);
  return getSortedRolesList(buildRolesMap(remote));
}

export async function saveRoleDefinitionToFirestore(
  roleDef: RoleDefinition,
  idToken: string
): Promise<RoleDefinition> {
  const roleId = normalizeRoleId(roleDef.roleId);
  const isReadOnly = roleId === 'viewer' ? true : roleId === 'superadmin' ? false : Boolean(roleDef.isReadOnly);
  const nowIso = new Date().toISOString();
  const cleanPayload: RoleDefinition = {
    roleId,
    name: (roleDef.name || roleId).trim().slice(0, 80),
    description: (roleDef.description || '').trim().slice(0, 300),
    permissions: sanitizeRolePermissions(roleId, roleDef.permissions, isReadOnly),
    isSystem: isSystemRoleId(roleId),
    isReadOnly,
    createdAt: roleDef.createdAt || nowIso,
    updatedAt: nowIso,
    ...(roleDef.updatedBy ? { updatedBy: roleDef.updatedBy.slice(0, 128) } : {}),
  };

  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(cleanPayload)) {
    if (v !== undefined) {
      fields[k] = toFirestoreValue(v);
    }
  }

  const url = `${FIRESTORE_BASE_URL}/roles/${encodeURIComponent(roleId)}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ fields }),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(
      `Firestore rejected Role update (HTTP ${res.status}): ${summarizeFirestoreHttpError(errBody)}`
    );
  }

  return { ...cleanPayload, id: roleId };
}

export async function deleteRoleDefinitionFromFirestore(
  roleId: string,
  idToken: string
): Promise<void> {
  const normalizedRole = normalizeRoleId(roleId);
  if (isSystemRoleId(normalizedRole)) {
    throw new Error(`System role '${normalizedRole}' cannot be deleted.`);
  }
  const url = `${FIRESTORE_BASE_URL}/roles/${encodeURIComponent(normalizedRole)}`;
  const res = await fetch(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok && res.status !== 404) {
    const errBody = await res.text();
    throw new Error(
      `Firestore rejected Role deletion (HTTP ${res.status}): ${summarizeFirestoreHttpError(errBody)}`
    );
  }
}

export function hasTaxSettingsPermission(authResult: {
  role?: AdminRoleValue | null;
  permissions?: string[];
  isAuthorized?: boolean;
  isReadOnly?: boolean;
}): boolean {
  if (!authResult?.isAuthorized) return false;
  if (authResult.role === 'superadmin') return true;
  if (!authResult.role || authResult.role === 'viewer' || authResult.isReadOnly) return false;
  return Array.isArray(authResult.permissions) && authResult.permissions.includes('tax_settings');
}

export async function evaluateVerifiedAdminIdentity(params: {
  uid: string;
  email: string;
  emailVerified: boolean;
  signInProvider?: string | null;
  idToken: string;
  lookupAdmin: (email: string, idToken: string, uid?: string) => Promise<Admin | null>;
  lookupRole?: (roleId: string, idToken: string) => Promise<RoleDefinition | null>;
}): Promise<{
  uid: string;
  email: string;
  role: AdminRoleValue;
  permissions: string[];
  isReadOnly: boolean;
  idToken: string;
  isAuthorized: boolean;
}> {
  const email = (params.email || '').toLowerCase().trim();
  const isPasswordProvider = params.signInProvider === 'password';

  if (!email) {
    throw new Error('Forbidden: A valid email address is required.');
  }

  const isBootstrap = BOOTSTRAP_ADMIN_EMAILS.includes(email);
  if (isBootstrap) {
    if (params.emailVerified) {
      return {
        uid: params.uid,
        email,
        role: 'superadmin',
        permissions: [...ALL_SUPERADMIN_PERMISSIONS],
        isReadOnly: false,
        idToken: params.idToken,
        isAuthorized: true,
      };
    }

    if (isPasswordProvider) {
      const bootstrapDoc = await params.lookupAdmin(email, params.idToken, params.uid);
      if (bootstrapDoc && bootstrapDoc.status !== 'disabled' && bootstrapDoc.skipEmailVerification === true) {
        return {
          uid: params.uid,
          email,
          role: 'superadmin',
          permissions: [...ALL_SUPERADMIN_PERMISSIONS],
          isReadOnly: false,
          idToken: params.idToken,
          isAuthorized: true,
        };
      }
    }

    throw new Error('Forbidden: A verified email address is required.');
  }

  if (!params.emailVerified && !isPasswordProvider) {
    throw new Error('Forbidden: A verified email address is required.');
  }

  const adminRecord = await params.lookupAdmin(email, params.idToken, params.uid);
  if (!adminRecord) {
    throw new Error(`Forbidden: User '${email}' is not an authorized HR administrator.`);
  }

  if (adminRecord.status === 'disabled') {
    throw new Error(`Forbidden: Administrator account '${email}' has been disabled.`);
  }

  if (!params.emailVerified && adminRecord.skipEmailVerification !== true) {
    throw new Error('Forbidden: A verified email address is required.');
  }

  const role = normalizeRoleId(adminRecord.role);
  if (role === 'superadmin') {
    return {
      uid: params.uid,
      email,
      role: 'superadmin',
      permissions: [...ALL_SUPERADMIN_PERMISSIONS],
      isReadOnly: false,
      idToken: params.idToken,
      isAuthorized: true,
    };
  }

  const roleDoc = params.lookupRole
    ? await params.lookupRole(role, params.idToken)
    : null;
  const rolesMap = buildRolesMap(roleDoc ? [roleDoc] : []);
  const resolved = resolveEffectivePermissionsForRole(role, rolesMap);

  return {
    uid: params.uid,
    email,
    role,
    permissions: resolved.permissions,
    isReadOnly: resolved.isReadOnly,
    idToken: params.idToken,
    isAuthorized: true,
  };
}

export async function verifyAdminToken(authHeaderOrToken?: string): Promise<{
  uid: string;
  email: string;
  role: AdminRoleValue;
  permissions: string[];
  isReadOnly: boolean;
  idToken: string;
  isAuthorized: boolean;
}> {
  const raw = typeof authHeaderOrToken === 'string' ? authHeaderOrToken.trim() : '';
  if (!raw) {
    throw new Error('Unauthorized: Missing authentication token.');
  }

  const token = raw.startsWith('Bearer ') ? raw.slice(7).trim() : raw;
  if (!token) {
    throw new Error('Unauthorized: Empty token provided.');
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    const signInProvider =
      typeof decoded?.firebase?.sign_in_provider === 'string'
        ? decoded.firebase.sign_in_provider
        : null;

    return await evaluateVerifiedAdminIdentity({
      uid: decoded.uid,
      email: decoded.email || '',
      emailVerified: decoded.email_verified === true,
      signInProvider,
      idToken: token,
      lookupAdmin: getAdminFromFirestore,
      lookupRole: getRoleDefinitionFromFirestore,
    });
  } catch (err: any) {
    console.error('[ServerFirestore] Token verification failed:', err?.message || err);
    throw new Error(`Authentication failed: ${err?.message || 'Invalid Firebase ID token'}`);
  }
}

// ---------------------- FIRESTORE REST API CONVERTERS ----------------------

export function toFirestoreValue(val: any): any {
  if (val === null || val === undefined) {
    return { nullValue: null };
  }
  if (typeof val === 'boolean') {
    return { booleanValue: val };
  }
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') {
    return { stringValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreValue) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function fromFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return val;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return parseInt(val.integerValue, 10);
  if ('doubleValue' in val) return val.doubleValue;
  if ('stringValue' in val) return val.stringValue;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) {
    return (val.arrayValue?.values || []).map(fromFirestoreValue);
  }
  if ('mapValue' in val) {
    const res: Record<string, any> = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      res[k] = fromFirestoreValue(v);
    }
    return res;
  }
  return val;
}

export function parseFirestoreDoc<T>(doc: any): T {
  const fields = doc.fields || {};
  const res: Record<string, any> = {};
  for (const [k, v] of Object.entries(fields)) {
    res[k] = fromFirestoreValue(v);
  }
  const nameParts = (doc.name || '').split('/');
  const docId = nameParts[nameParts.length - 1];

  // Backward compatibility: harmonize position and department
  if (res.position && !res.department) {
    res.department = res.position;
  } else if (res.department && !res.position) {
    res.position = res.department;
  }

  return { id: docId, ...res } as T;
}

// ---------------------- SERVER-SIDE FIRESTORE CLIENT ----------------------

const FIRESTORE_BASE_URL = `https://firestore.googleapis.com/v1/projects/${config.projectId}/databases/${config.firestoreDatabaseId}/documents`;

function summarizeFirestoreHttpError(rawBody: string): string {
  try {
    const parsed = JSON.parse(rawBody);
    const msg = parsed?.error?.message || parsed?.message;
    const status = parsed?.error?.status;
    if (msg) {
      return status ? `${status}: ${msg}` : String(msg);
    }
  } catch {
    // Not JSON
  }
  return String(rawBody || '').replace(/\s+/g, ' ').trim().slice(0, 240);
}

/**
 * Retrieves a single payroll record from Firestore by exact ID.
 * Requires a verified Firebase ID token because firestore.rules strictly
 * restricts /payrollRecords to authenticated HR admins.
 */
export async function getPayrollRecordFromFirestore(
  recordId: string,
  idToken?: string
): Promise<PayrollRecord | null> {
  if (!idToken) {
    const cached = readServerRecordsCache();
    return (
      cached[recordId] ||
      Object.values(cached).find((r) => r.payrollRecordId === recordId || r.id === recordId) ||
      null
    );
  }

  const url = `${FIRESTORE_BASE_URL}/payrollRecords/${encodeURIComponent(recordId)}`;
  try {
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    });

    if (res.status === 404) {
      return null;
    }

    if (!res.ok) {
      const errBody = await res.text();
      console.warn(
        `[ServerFirestore] Failed to get record ${recordId} (HTTP ${res.status}): ${summarizeFirestoreHttpError(errBody)}`
      );
      return null;
    }

    const doc = await res.json();
    const record = parseFirestoreDoc<PayrollRecord>(doc);
    // Cache on disk
    writeServerRecordsCache([record]);
    return record;
  } catch (err) {
    console.warn(`[ServerFirestore] Error fetching record ${recordId}:`, err);
    return null;
  }
}

/**
 * Retrieves all payroll records for a given month ID using Firestore runQuery.
 * Falls back to server cache when no verified admin ID token is provided.
 */
export async function getPayrollRecordsByMonthFromFirestore(
  monthId: string,
  idToken?: string
): Promise<PayrollRecord[]> {
  if (!idToken) {
    return Object.values(readServerRecordsCache()).filter((r) => r.payrollMonth === monthId);
  }

  const url = `${FIRESTORE_BASE_URL}:runQuery`;
  const body = {
    structuredQuery: {
      from: [{ collectionId: 'payrollRecords' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'payrollMonth' },
          op: 'EQUAL',
          value: { stringValue: monthId },
        },
      },
    },
  };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errBody = await res.text();
      console.warn(
        `[ServerFirestore] runQuery failed for month ${monthId} (HTTP ${res.status}): ${summarizeFirestoreHttpError(errBody)}`
      );
      return [];
    }

    const data: any[] = await res.json();
    const records: PayrollRecord[] = [];

    for (const item of data) {
      if (item.document) {
        records.push(parseFirestoreDoc<PayrollRecord>(item.document));
      }
    }

    // Cache to disk
    if (records.length > 0) {
      writeServerRecordsCache(records);
    }
    return records;
  } catch (err) {
    console.warn(`[ServerFirestore] Error running query for month ${monthId}:`, err);
    return [];
  }
}

/**
 * Lists all payroll records across all months from Firestore via POST :runQuery
 * using a verified admin ID token and merges them into the server disk cache.
 */
export async function getAllPayrollRecordsFromFirestore(
  idToken?: string
): Promise<PayrollRecord[]> {
  if (!idToken) {
    return Object.values(readServerRecordsCache());
  }

  const url = `${FIRESTORE_BASE_URL}:runQuery`;
  const body = {
    structuredQuery: {
      from: [{ collectionId: 'payrollRecords' }],
    },
  };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      return Object.values(readServerRecordsCache());
    }

    const data: any[] = await res.json();
    const records: PayrollRecord[] = [];
    for (const item of data) {
      if (item.document) {
        records.push(parseFirestoreDoc<PayrollRecord>(item.document));
      }
    }

    if (records.length > 0) {
      writeServerRecordsCache(records);
    }
    return records;
  } catch (err) {
    console.warn('[ServerFirestore] Error listing payrollRecords via runQuery:', err);
    return Object.values(readServerRecordsCache());
  }
}

/**
 * Saves or updates a payroll record in Firestore via REST API.
 */
export async function savePayrollRecordToFirestore(
  record: PayrollRecord,
  idToken?: string
): Promise<boolean> {
  const recordId = record.payrollRecordId || `${record.payrollMonth}_${record.employeeId}`;

  if (!idToken) {
    writeServerRecordsCache([{ ...record, payrollRecordId: recordId }]);
    return false;
  }

  const url = `${FIRESTORE_BASE_URL}/payrollRecords/${encodeURIComponent(recordId)}`;

  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(record)) {
    if (k !== 'id' && v !== undefined) {
      fields[k] = toFirestoreValue(v);
    }
  }

  try {
    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ fields }),
    });

    if (!res.ok) {
      const errBody = await res.text();
      console.warn(
        `[ServerFirestore] Failed to save record ${recordId} (HTTP ${res.status}): ${summarizeFirestoreHttpError(errBody)}`
      );
      return false;
    }

    // Write to disk cache
    writeServerRecordsCache([{ ...record, payrollRecordId: recordId }]);
    return true;
  } catch (err) {
    console.error(`[ServerFirestore] Exception saving record ${recordId}:`, err);
    return false;
  }
}

/**
 * Atomically creates a new PayrollRecord in Firestore ONLY if no document with the same
 * (payrollMonth + employeeId) recordId already exists (`currentDocument.exists=false`).
 * Prevents race conditions where two admins add the same employee simultaneously.
 */
export async function createPayrollRecordIfNotExistsInFirestore(
  record: PayrollRecord,
  idToken?: string
): Promise<{ ok: boolean; alreadyExists?: boolean; error?: string }> {
  const recordId = record.payrollRecordId || `${record.payrollMonth}_${record.employeeId}`;

  if (!idToken) {
    return { ok: false, error: 'Authentication token required to create payroll record.' };
  }

  const url = `${FIRESTORE_BASE_URL}/payrollRecords/${encodeURIComponent(recordId)}?currentDocument.exists=false`;
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(record)) {
    if (k !== 'id' && v !== undefined) {
      fields[k] = toFirestoreValue(v);
    }
  }

  try {
    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ fields }),
    });

    if (!res.ok) {
      const errBody = await res.text();
      const summary = summarizeFirestoreHttpError(errBody);
      const isConflict =
        res.status === 409 ||
        res.status === 412 ||
        (res.status === 400 && /ALREADY_EXISTS|FAILED_PRECONDITION|already exists/i.test(errBody));
      if (isConflict) {
        return {
          ok: false,
          alreadyExists: true,
          error: `Duplicate payroll record: Employee ${record.employeeId} already has a salary record for ${record.payrollMonth}.`,
        };
      }
      console.warn(
        `[ServerFirestore] Failed to create record ${recordId} (HTTP ${res.status}): ${summary}`
      );
      return { ok: false, error: summary || `HTTP ${res.status}` };
    }

    writeServerRecordsCache([{ ...record, payrollRecordId: recordId }]);
    return { ok: true };
  } catch (err: any) {
    console.error(`[ServerFirestore] Exception creating record ${recordId}:`, err);
    return { ok: false, error: err?.message || 'Network error while creating payroll record.' };
  }
}

/**
 * Updates payrollMonths/{monthId} totalEmployees and totalAmount after a record save.
 */
export async function syncPayrollMonthTotalsInFirestore(
  monthId: string,
  totalEmployees: number,
  totalAmount: number,
  idToken?: string
): Promise<boolean> {
  if (!idToken || !monthId) return false;
  const now = new Date().toISOString();
  const fieldPaths = ['totalEmployees', 'totalAmount', 'updatedDate'];
  const maskQuery = fieldPaths.map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join('&');
  const url = `${FIRESTORE_BASE_URL}/payrollMonths/${encodeURIComponent(monthId)}?${maskQuery}`;

  try {
    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        fields: {
          totalEmployees: toFirestoreValue(totalEmployees),
          totalAmount: toFirestoreValue(Math.round(totalAmount * 100) / 100),
          updatedDate: toFirestoreValue(now),
        },
      }),
    });
    return res.ok;
  } catch (err) {
    console.warn(`[ServerFirestore] Could not sync month totals for ${monthId}:`, err);
    return false;
  }
}

/**
 * Updates delivery status of a payroll record in Firestore.
 */
export async function updateDeliveryStatusInFirestore(
  recordId: string,
  status: 'sent' | 'failed' | 'sending' | 'not_sent',
  chatId?: string,
  messageId?: number,
  error?: string,
  idToken?: string
): Promise<void> {
  const now = new Date().toISOString();

  // Always update server disk cache
  const cached = readServerRecordsCache();
  if (cached[recordId]) {
    cached[recordId].messageStatus = status;
    if (chatId) cached[recordId].telegramChatId = chatId;
    if (status === 'sent') {
      if (messageId) cached[recordId].telegramMessageId = messageId;
      cached[recordId].messageSentAt = now;
      delete cached[recordId].messageError;
    } else {
      delete cached[recordId].telegramMessageId;
      delete cached[recordId].messageSentAt;
      if (error) {
        cached[recordId].messageError = error;
      } else {
        delete cached[recordId].messageError;
      }
    }
    cached[recordId].updatedDate = now;
    writeServerRecordsCache([cached[recordId]]);
  }

  if (!idToken) return;

  const url = `${FIRESTORE_BASE_URL}/payrollRecords/${encodeURIComponent(recordId)}?updateMask.fieldPaths=messageStatus&updateMask.fieldPaths=messageSentAt&updateMask.fieldPaths=telegramMessageId&updateMask.fieldPaths=messageError&updateMask.fieldPaths=telegramChatId&updateMask.fieldPaths=updatedDate`;

  const fields: Record<string, any> = {
    messageStatus: toFirestoreValue(status),
    telegramChatId: toFirestoreValue(chatId || ''),
    messageSentAt: status === 'sent' ? toFirestoreValue(now) : toFirestoreValue(null),
    telegramMessageId: messageId ? toFirestoreValue(messageId) : toFirestoreValue(null),
    messageError: error ? toFirestoreValue(error) : toFirestoreValue(null),
    updatedDate: toFirestoreValue(now),
  };

  try {
    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ fields }),
    });
    if (!res.ok) {
      const errBody = await res.text();
      console.warn(`[ServerFirestore] Could not update delivery status for ${recordId} (HTTP ${res.status}):`, errBody);
    }
  } catch (err) {
    console.warn(`[ServerFirestore] Could not update delivery status for ${recordId}:`, err);
  }
}

/**
 * Retrieves employees from Firestore via POST :runQuery or falls back to disk cache.
 * Requires a verified admin ID token for remote Firestore reads.
 */
export async function getEmployeesFromFirestore(idToken?: string): Promise<Employee[]> {
  if (!idToken) {
    return readServerEmployeesCache();
  }

  const url = `${FIRESTORE_BASE_URL}:runQuery`;
  const body = {
    structuredQuery: {
      from: [{ collectionId: 'employees' }],
    },
  };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      return readServerEmployeesCache();
    }

    const data: any[] = await res.json();
    const list: Employee[] = [];
    for (const item of data) {
      if (item.document) {
        list.push(parseFirestoreDoc<Employee>(item.document));
      }
    }

    if (list.length > 0) {
      writeServerEmployeesCache(list);
    }
    return list.length > 0 ? list : readServerEmployeesCache();
  } catch (err) {
    console.warn('[ServerFirestore] Error retrieving employees:', err);
    return readServerEmployeesCache();
  }
}

/**
 * Saves or updates an employee in Firestore via REST API.
 * Allowlists clean Employee fields only; never persists auth/User/undefined values.
 */
export async function saveEmployeeToFirestore(
  employee: Employee,
  idToken?: string
): Promise<boolean> {
  const docId = employee.id || `emp_${employee.employeeId.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_')}`;
  const url = `${FIRESTORE_BASE_URL}/employees/${encodeURIComponent(docId)}`;

  const allowedKeys = new Set([
    'employeeId',
    'employeeName',
    'idNumber',
    'position',
    'department',
    'telegramUsername',
    'telegramChatId',
    'abaAccount',
    'abaAccountName',
    'status',
    'employmentStartDate',
    'employeeGroup',
    'annualLeavePolicyId',
    'annualLeavePolicyName',
    'leavePolicyEffectiveDate',
    'leaveBalanceInitialized',
    'createdDate',
    'updatedDate',
    'updatedBy',
    'isDemo',
  ]);

  const fields: Record<string, any> = {};
  const cleanCached: Record<string, any> = { id: docId };
  for (const [k, v] of Object.entries(employee)) {
    if (!allowedKeys.has(k) || v === undefined || v === null) continue;
    if (typeof v !== 'string' && typeof v !== 'boolean') continue;
    if (typeof v === 'string' && v === '' && (k === 'employmentStartDate' || k === 'employeeGroup' || k === 'annualLeavePolicyId' || k === 'annualLeavePolicyName' || k === 'leavePolicyEffectiveDate' || k === 'updatedBy')) {
      continue;
    }
    fields[k] = toFirestoreValue(v);
    cleanCached[k] = v;
  }

  if (!idToken) {
    writeServerEmployeesCache([cleanCached as Employee]);
    return false;
  }

  try {
    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ fields }),
    });

    if (res.ok) {
      writeServerEmployeesCache([cleanCached as Employee]);
      return true;
    }
    return false;
  } catch (err) {
    console.warn('[ServerFirestore] Error saving employee:', err);
    return false;
  }
}

// ---------------------- TELEGRAM SETTINGS & DEDUPLICATION (FIRESTORE REST) ----------------------

/**
 * Reads TelegramSettings (/telegramSettings/default) directly from Firestore REST API.
 */
export async function getTelegramSettingsFromFirestore(
  idToken?: string
): Promise<TelegramSettings | null> {
  const url = `${FIRESTORE_BASE_URL}/telegramSettings/default`;
  try {
    const res = await fetch(url, {
      headers: {
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      },
    });

    if (res.status === 404) {
      return null;
    }

    if (!res.ok) {
      const errText = await res.text();
      console.warn(`[ServerFirestore] Failed to read telegramSettings (HTTP ${res.status}):`, errText);
      return null;
    }

    const doc = await res.json();
    return parseFirestoreDoc<TelegramSettings>(doc);
  } catch (err) {
    console.warn('[ServerFirestore] Error reading telegramSettings from Firestore:', err);
    return null;
  }
}

/**
 * Saves Bot Token & metadata to Firestore WITHOUT overwriting hrContact.
 * Throws if Firestore rejects the write.
 */
export async function saveBotTokenSettingsToFirestore(
  data: {
    botToken: string;
    botUsername: string;
    botName: string;
    isActive: boolean;
    updatedBy: string;
  },
  idToken: string
): Promise<void> {
  const fieldPaths = ['id', 'botToken', 'botUsername', 'botName', 'isActive', 'updatedDate', 'updatedBy'];
  const maskQuery = fieldPaths.map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join('&');
  const url = `${FIRESTORE_BASE_URL}/telegramSettings/default?${maskQuery}`;

  const now = new Date().toISOString();
  const fields: Record<string, any> = {
    id: toFirestoreValue('default'),
    botToken: toFirestoreValue(data.botToken),
    botUsername: toFirestoreValue(data.botUsername),
    botName: toFirestoreValue(data.botName),
    isActive: toFirestoreValue(data.isActive),
    updatedDate: toFirestoreValue(now),
    updatedBy: toFirestoreValue(data.updatedBy),
  };

  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ fields }),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Firestore rejected Telegram bot settings update (HTTP ${res.status}): ${errBody}`);
  }
}

/**
 * Saves shared HR/Admin Contact Settings to Firestore WITHOUT overwriting botToken or bot metadata.
 * Throws if Firestore rejects the write.
 */
export async function saveHrContactToFirestore(
  hrContact: HrContactSettings,
  updatedBy: string,
  idToken: string
): Promise<void> {
  const fieldPaths = ['id', 'hrContact', 'updatedDate', 'updatedBy'];
  const maskQuery = fieldPaths.map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join('&');
  const url = `${FIRESTORE_BASE_URL}/telegramSettings/default?${maskQuery}`;

  const now = new Date().toISOString();
  const fields: Record<string, any> = {
    id: toFirestoreValue('default'),
    hrContact: toFirestoreValue(hrContact),
    updatedDate: toFirestoreValue(now),
    updatedBy: toFirestoreValue(updatedBy),
  };

  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ fields }),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Firestore rejected HR Contact Settings update (HTTP ${res.status}): ${errBody}`);
  }
}

/**
 * Saves Super Admin-configured public CMS login origin to Firestore WITHOUT overwriting botToken or hrContact.
 */
export async function savePublicCmsUrlToFirestore(
  publicCmsUrl: string | null,
  updatedBy: string,
  idToken: string
): Promise<void> {
  const fieldPaths = ['id', 'publicCmsUrl', 'updatedDate', 'updatedBy'];
  const maskQuery = fieldPaths.map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join('&');
  const url = `${FIRESTORE_BASE_URL}/telegramSettings/default?${maskQuery}`;

  const now = new Date().toISOString();
  const fields: Record<string, any> = {
    id: toFirestoreValue('default'),
    publicCmsUrl: toFirestoreValue(publicCmsUrl || ''),
    updatedDate: toFirestoreValue(now),
    updatedBy: toFirestoreValue(updatedBy),
  };

  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ fields }),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Firestore rejected Public CMS URL update (HTTP ${res.status}): ${errBody}`);
  }
}

function readServerTaxSettingsCache(): PayrollTaxSettings {
  try {
    if (fs.existsSync(TAX_SETTINGS_CACHE_FILE)) {
      const raw = fs.readFileSync(TAX_SETTINGS_CACHE_FILE, 'utf-8');
      return normalizePayrollTaxSettings(JSON.parse(raw));
    }
  } catch (err) {
    console.warn('[ServerFirestore] Could not read tax settings cache:', err);
  }
  return normalizePayrollTaxSettings(DEFAULT_PAYROLL_TAX_SETTINGS);
}

function writeServerTaxSettingsCache(settings: PayrollTaxSettings): void {
  try {
    fs.writeFileSync(TAX_SETTINGS_CACHE_FILE, JSON.stringify(settings, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[ServerFirestore] Could not write tax settings cache:', err);
  }
}

export async function getPayrollTaxSettingsFromFirestore(
  idToken?: string
): Promise<PayrollTaxSettings> {
  if (!idToken) {
    return readServerTaxSettingsCache();
  }

  const url = `${FIRESTORE_BASE_URL}/telegramSettings/payrollTaxSettings`;
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (res.status === 404) {
      return readServerTaxSettingsCache();
    }
    if (!res.ok) {
      const errBody = await res.text();
      console.warn(
        `[ServerFirestore] Failed to read payrollTaxSettings (HTTP ${res.status}): ${summarizeFirestoreHttpError(errBody)}`
      );
      return readServerTaxSettingsCache();
    }
    const doc = await res.json();
    const normalized = normalizePayrollTaxSettings(parseFirestoreDoc<PayrollTaxSettings>(doc));
    writeServerTaxSettingsCache(normalized);
    return normalized;
  } catch (err) {
    console.warn('[ServerFirestore] Error reading payrollTaxSettings:', err);
    return readServerTaxSettingsCache();
  }
}

export async function savePayrollTaxSettingsToFirestore(
  settings: PayrollTaxSettings,
  idToken: string
): Promise<PayrollTaxSettings> {
  const normalized = normalizePayrollTaxSettings({
    ...settings,
    id: 'payrollTaxSettings',
  });
  const payload: PayrollTaxSettings = {
    ...normalized,
    id: 'payrollTaxSettings',
  };

  const url = `${FIRESTORE_BASE_URL}/telegramSettings/payrollTaxSettings`;
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (v !== undefined) {
      fields[k] = toFirestoreValue(v);
    }
  }

  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ fields }),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(
      `Firestore rejected Tax & FX Settings update (HTTP ${res.status}): ${summarizeFirestoreHttpError(errBody)}`
    );
  }

  writeServerTaxSettingsCache(payload);
  return payload;
}

/**
 * Checks Firestore /telegramUpdates/{updateId} to see if an update has already been processed.
 */
export async function isTelegramUpdateProcessedInFirestore(
  updateId: number | string
): Promise<boolean> {
  const updateIdStr = String(updateId).trim();
  if (!updateIdStr || updateIdStr === '0' || updateIdStr === 'undefined' || updateIdStr === 'null') {
    return false;
  }

  const url = `${FIRESTORE_BASE_URL}/telegramUpdates/${encodeURIComponent(updateIdStr)}`;
  try {
    const res = await fetch(url);
    return res.status === 200;
  } catch (err) {
    console.warn(`[ServerFirestore] Could not check telegramUpdates/${updateIdStr}:`, err);
    return false;
  }
}

/**
 * Atomically claims a Telegram update_id in Firestore via createDocument (POST ?documentId=...).
 * Strictly evaluates `allow create` in firestore.rules and atomically rejects duplicates with HTTP 409.
 * Returns true ONLY if this process won the atomic create; returns false if already claimed or failed.
 */
export async function claimTelegramUpdateIdInFirestore(
  updateId: number | string,
  meta?: { chatId?: string; command?: string; messageId?: number }
): Promise<boolean> {
  const updateIdStr = String(updateId).trim();
  if (!updateIdStr || updateIdStr === '0' || updateIdStr === 'undefined' || updateIdStr === 'null') {
    return true;
  }

  const url = `${FIRESTORE_BASE_URL}/telegramUpdates?documentId=${encodeURIComponent(updateIdStr)}`;
  const fields: Record<string, any> = {
    updateId: toFirestoreValue(Number(updateId) || updateIdStr),
    chatId: toFirestoreValue(meta?.chatId ? String(meta.chatId) : null),
    command: toFirestoreValue(meta?.command || null),
    messageId: toFirestoreValue(meta?.messageId || null),
    processedAt: toFirestoreValue(new Date().toISOString()),
  };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    });

    if (res.ok) {
      return true;
    }
    if (res.status === 409 || res.status === 412) {
      // Document already exists -> duplicate update_id
      return false;
    }
    const errText = await res.text();
    if (res.status === 400 && /ALREADY_EXISTS|FAILED_PRECONDITION/i.test(errText)) {
      return false;
    }
    console.warn(`[ServerFirestore] Unexpected status claiming telegramUpdates/${updateIdStr} (${res.status}):`, errText);
    return false;
  } catch (err) {
    console.warn(`[ServerFirestore] Exception claiming telegramUpdates/${updateIdStr}:`, err);
    return false;
  }
}

/**
 * Persists an AuditLog document to Firestore via REST API using a verified admin ID token.
 */
export async function saveAuditLogToFirestore(
  action: string,
  details: string,
  adminEmail: string,
  idToken?: string
): Promise<boolean> {
  if (!idToken) return false;
  const logId = `log_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const entry: Omit<AuditLog, 'id'> = {
    logId,
    adminEmail: adminEmail || 'system',
    action,
    details,
    timestamp: new Date().toISOString(),
  };

  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(entry)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }

  try {
    const url = `${FIRESTORE_BASE_URL}/auditLogs/${encodeURIComponent(logId)}`;
    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ fields }),
    });
    if (!res.ok) {
      const errBody = await res.text();
      console.warn(`[ServerFirestore] Audit log REST write warning (${res.status}):`, errBody);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[ServerFirestore] Audit log REST write error:', err);
    return false;
  }
}

/**
 * Persists a MessageLog document to Firestore via REST API using a verified admin ID token.
 */
export async function saveMessageLogToFirestore(
  messageLog: Omit<MessageLog, 'id'>,
  idToken?: string
): Promise<boolean> {
  if (!idToken) return false;
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(messageLog)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }

  try {
    const url = `${FIRESTORE_BASE_URL}/messageLogs/${encodeURIComponent(messageLog.logId)}`;
    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ fields }),
    });
    if (!res.ok) {
      const errBody = await res.text();
      console.warn(`[ServerFirestore] Message log REST write warning (${res.status}):`, errBody);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[ServerFirestore] Message log REST write error:', err);
    return false;
  }
}

// ---------------------- LEAVE MANAGEMENT (FIRESTORE REST + LOCKS + CACHE) ----------------------

export async function withLeaveLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
  return withRecordLock(`leave:${lockKey}`, fn);
}

function readJsonCacheMap<T>(filePath: string): Record<string, T> {
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf-8');
      return JSON.parse(raw);
    }
  } catch {
    // Ignore cache read error
  }
  return {};
}

function writeJsonCacheMap<T>(filePath: string, mapObj: Record<string, T>): void {
  try {
    fs.writeFileSync(filePath, JSON.stringify(mapObj, null, 2), 'utf-8');
  } catch (err) {
    console.warn(`[ServerFirestore] Could not write cache ${filePath}:`, err);
  }
}

async function listCollectionFromFirestore<T>(
  collectionName: string,
  idToken?: string
): Promise<T[]> {
  if (!idToken) return [];
  try {
    const url = `${FIRESTORE_BASE_URL}:runQuery`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: collectionName }],
        },
      }),
    });
    if (!res.ok) return [];
    const data: any[] = await res.json();
    const parsed: T[] = [];
    for (const item of data) {
      if (item.document) {
        const docItem = parseFirestoreDoc<T>(item.document);
        if (docItem) parsed.push(docItem);
      }
    }
    return parsed;
  } catch {
    return [];
  }
}

async function upsertDocInFirestore(
  collectionName: string,
  docId: string,
  payload: Record<string, any>,
  idToken?: string
): Promise<boolean> {
  if (!idToken) return true;
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (k === 'id' || v === undefined) continue;
    fields[k] = toFirestoreValue(v);
  }
  try {
    const url = `${FIRESTORE_BASE_URL}/${collectionName}/${encodeURIComponent(docId)}`;
    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ fields }),
    });
    if (!res.ok) {
      const txt = await res.text();
      console.warn(`[ServerFirestore] Upsert ${collectionName}/${docId} failed (${res.status}):`, txt);
      return false;
    }
    return true;
  } catch (err) {
    console.warn(`[ServerFirestore] Upsert ${collectionName}/${docId} exception:`, err);
    return false;
  }
}

export async function getLeavePoliciesFromServer(idToken?: string): Promise<AnnualLeavePolicy[]> {
  const cached = Object.values(readJsonCacheMap<AnnualLeavePolicy>(LEAVE_POLICIES_CACHE_FILE));
  if (!idToken) return cached;
  const remote = await listCollectionFromFirestore<AnnualLeavePolicy>('annualLeavePolicies', idToken);
  if (remote.length > 0) {
    const mapObj: Record<string, AnnualLeavePolicy> = {};
    for (const item of remote) {
      mapObj[item.policyId || item.id || ''] = item;
    }
    writeJsonCacheMap(LEAVE_POLICIES_CACHE_FILE, mapObj);
    return remote;
  }
  return cached;
}

export async function saveLeavePolicyToServer(
  policy: AnnualLeavePolicy,
  idToken?: string
): Promise<boolean> {
  const key = policy.policyId || policy.id || '';
  const cleanPolicy: Record<string, any> = {};
  for (const [k, v] of Object.entries(policy)) {
    if (k === 'id' || v === undefined || v === null) continue;
    cleanPolicy[k] = v;
  }
  cleanPolicy.policyId = key;
  cleanPolicy.allowCarryForward = false;

  const ok = await upsertDocInFirestore('annualLeavePolicies', key, cleanPolicy, idToken);
  if (ok) {
    const current = readJsonCacheMap<AnnualLeavePolicy>(LEAVE_POLICIES_CACHE_FILE);
    current[key] = { ...cleanPolicy, id: key, policyId: key } as AnnualLeavePolicy;
    writeJsonCacheMap(LEAVE_POLICIES_CACHE_FILE, current);
  }
  return ok;
}

export async function getLeaveBalancesFromServer(idToken?: string): Promise<EmployeeLeaveBalance[]> {
  const cached = Object.values(readJsonCacheMap<EmployeeLeaveBalance>(LEAVE_BALANCES_CACHE_FILE));
  if (!idToken) return cached;
  const remote = await listCollectionFromFirestore<EmployeeLeaveBalance>('employeeLeaveBalances', idToken);
  if (remote.length > 0) {
    const mapObj: Record<string, EmployeeLeaveBalance> = {};
    for (const item of remote) {
      mapObj[item.balanceId || item.id || ''] = item;
    }
    writeJsonCacheMap(LEAVE_BALANCES_CACHE_FILE, mapObj);
    return remote;
  }
  return cached;
}

export async function saveLeaveBalanceToServer(
  balance: EmployeeLeaveBalance,
  idToken?: string
): Promise<boolean> {
  const key = balance.balanceId || balance.id || `${balance.employeeId}_${balance.leaveYear}`;
  const current = readJsonCacheMap<EmployeeLeaveBalance>(LEAVE_BALANCES_CACHE_FILE);
  current[key] = { ...balance, id: key, balanceId: key };
  writeJsonCacheMap(LEAVE_BALANCES_CACHE_FILE, current);
  return upsertDocInFirestore('employeeLeaveBalances', key, current[key], idToken);
}

export async function getLeavePolicyChangeLogsFromServer(
  idToken?: string
): Promise<LeavePolicyChangeLog[]> {
  const cached = Object.values(readJsonCacheMap<LeavePolicyChangeLog>(LEAVE_POLICY_LOGS_CACHE_FILE));
  if (!idToken) return cached;
  const remote = await listCollectionFromFirestore<LeavePolicyChangeLog>('leavePolicyChangeLogs', idToken);
  if (remote.length > 0) {
    const mapObj: Record<string, LeavePolicyChangeLog> = {};
    for (const item of remote) {
      mapObj[item.changeId || item.id || ''] = item;
    }
    writeJsonCacheMap(LEAVE_POLICY_LOGS_CACHE_FILE, mapObj);
    return remote;
  }
  return cached;
}

export async function saveLeavePolicyChangeLogToServer(
  log: LeavePolicyChangeLog,
  idToken?: string
): Promise<boolean> {
  const key = log.changeId;
  const current = readJsonCacheMap<LeavePolicyChangeLog>(LEAVE_POLICY_LOGS_CACHE_FILE);
  current[key] = { ...log, id: key };
  writeJsonCacheMap(LEAVE_POLICY_LOGS_CACHE_FILE, current);
  return upsertDocInFirestore('leavePolicyChangeLogs', key, current[key], idToken);
}

export async function getLeaveRequestsFromServer(idToken?: string): Promise<LeaveRequest[]> {
  const cached = Object.values(readJsonCacheMap<LeaveRequest>(LEAVE_REQUESTS_CACHE_FILE));
  if (!idToken) return cached;
  const remote = await listCollectionFromFirestore<LeaveRequest>('leaveRequests', idToken);
  if (remote.length > 0) {
    const mapObj: Record<string, LeaveRequest> = {};
    for (const item of remote) {
      mapObj[item.requestId || item.id || ''] = item;
    }
    writeJsonCacheMap(LEAVE_REQUESTS_CACHE_FILE, mapObj);
    return remote;
  }
  return cached;
}

export async function saveLeaveRequestToServer(
  reqItem: LeaveRequest,
  idToken?: string
): Promise<boolean> {
  const key = reqItem.requestId || reqItem.id || '';
  const current = readJsonCacheMap<LeaveRequest>(LEAVE_REQUESTS_CACHE_FILE);
  current[key] = { ...reqItem, id: key, requestId: key };
  writeJsonCacheMap(LEAVE_REQUESTS_CACHE_FILE, current);
  return upsertDocInFirestore('leaveRequests', key, current[key], idToken);
}

export async function getLeaveTransactionsFromServer(
  idToken?: string
): Promise<LeaveBalanceTransaction[]> {
  const cached = Object.values(readJsonCacheMap<LeaveBalanceTransaction>(LEAVE_TX_CACHE_FILE));
  if (!idToken) return cached;
  const remote = await listCollectionFromFirestore<LeaveBalanceTransaction>(
    'leaveBalanceTransactions',
    idToken
  );
  if (remote.length > 0) {
    const mapObj: Record<string, LeaveBalanceTransaction> = {};
    for (const item of remote) {
      mapObj[item.transactionId || item.id || ''] = item;
    }
    writeJsonCacheMap(LEAVE_TX_CACHE_FILE, mapObj);
    return remote;
  }
  return cached;
}

export async function saveLeaveTransactionToServer(
  tx: LeaveBalanceTransaction,
  idToken?: string
): Promise<boolean> {
  const key = tx.transactionId;
  const current = readJsonCacheMap<LeaveBalanceTransaction>(LEAVE_TX_CACHE_FILE);
  current[key] = { ...tx, id: key };
  writeJsonCacheMap(LEAVE_TX_CACHE_FILE, current);
  return upsertDocInFirestore('leaveBalanceTransactions', key, current[key], idToken);
}

export async function getLeaveExpirationRunsFromServer(
  idToken?: string
): Promise<LeaveExpirationRun[]> {
  const cached = Object.values(readJsonCacheMap<LeaveExpirationRun>(LEAVE_EXP_RUNS_CACHE_FILE));
  if (!idToken) return cached;
  const remote = await listCollectionFromFirestore<LeaveExpirationRun>('leaveExpirationRuns', idToken);
  if (remote.length > 0) {
    const mapObj: Record<string, LeaveExpirationRun> = {};
    for (const item of remote) {
      mapObj[item.runId || item.id || ''] = item;
    }
    writeJsonCacheMap(LEAVE_EXP_RUNS_CACHE_FILE, mapObj);
    return remote;
  }
  return cached;
}

export async function saveLeaveExpirationRunToServer(
  run: LeaveExpirationRun,
  idToken?: string
): Promise<boolean> {
  const key = run.runId;
  const current = readJsonCacheMap<LeaveExpirationRun>(LEAVE_EXP_RUNS_CACHE_FILE);
  current[key] = { ...run, id: key };
  writeJsonCacheMap(LEAVE_EXP_RUNS_CACHE_FILE, current);
  return upsertDocInFirestore('leaveExpirationRuns', key, current[key], idToken);
}

