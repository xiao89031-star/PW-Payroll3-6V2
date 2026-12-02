import { AnnualLeavePolicy, Employee, EmployeeStatus } from '../types';
import { parseIsoDateParts } from './leaveCalculator';

export const ALLOWED_EMPLOYEE_FIRESTORE_FIELDS = [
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
] as const;

export const OPTIONAL_EMPLOYEE_STRING_FIELDS = [
  'idNumber',
  'employmentStartDate',
  'employeeGroup',
  'annualLeavePolicyId',
  'annualLeavePolicyName',
  'leavePolicyEffectiveDate',
  'updatedBy',
] as const;

export type OptionalEmployeeStringField = (typeof OPTIONAL_EMPLOYEE_STRING_FIELDS)[number];

/**
 * Validates strict YYYY-MM-DD calendar date format (rejects invalid dates like 2026-02-30).
 */
export function isValidIsoCalendarDate(value: string | undefined | null): boolean {
  if (!value || typeof value !== 'string') return false;
  return parseIsoDateParts(value.trim()) !== null;
}

/**
 * Normalizes a candidate primitive string value; returns undefined for non-strings or objects (e.g. Firebase User).
 */
function safePrimitiveString(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  return val.trim();
}

function safeStatus(val: unknown): EmployeeStatus {
  return val === 'inactive' ? 'inactive' : 'active';
}

/**
 * Builds an explicit, Firestore-safe Employee document payload for creation (setDoc).
 * Never emits `undefined`, `null`, functions, Firebase Auth User objects, or `authInfo`.
 */
export function buildCleanEmployeeCreatePayload(
  input: Record<string, unknown>,
  nowIso: string = new Date().toISOString(),
  docId?: string
): Employee {
  const cleanEmpId = (safePrimitiveString(input.employeeId) || '').toUpperCase();
  const cleanName = safePrimitiveString(input.employeeName) || '';
  const cleanPos = safePrimitiveString(input.position) || safePrimitiveString(input.department) || 'Staff';
  const cleanDept = safePrimitiveString(input.department) || cleanPos;
  const cleanAbaName = (safePrimitiveString(input.abaAccountName) || '').toUpperCase();

  const payload: Employee = {
    ...(docId ? { id: docId } : {}),
    employeeId: cleanEmpId,
    employeeName: cleanName,
    position: cleanPos,
    department: cleanDept,
    telegramUsername: safePrimitiveString(input.telegramUsername) || '',
    telegramChatId: safePrimitiveString(input.telegramChatId) || '',
    abaAccount: safePrimitiveString(input.abaAccount) || '',
    abaAccountName: cleanAbaName,
    status: safeStatus(input.status),
    createdDate: safePrimitiveString(input.createdDate) || nowIso,
    updatedDate: nowIso,
  };

  const idNumber = safePrimitiveString(input.idNumber);
  if (idNumber) payload.idNumber = idNumber;

  const employmentStartDate = safePrimitiveString(input.employmentStartDate);
  if (employmentStartDate) payload.employmentStartDate = employmentStartDate;

  const employeeGroup = safePrimitiveString(input.employeeGroup);
  if (employeeGroup) payload.employeeGroup = employeeGroup;

  const annualLeavePolicyId = safePrimitiveString(input.annualLeavePolicyId);
  if (annualLeavePolicyId) payload.annualLeavePolicyId = annualLeavePolicyId;

  const annualLeavePolicyName = safePrimitiveString(input.annualLeavePolicyName);
  if (annualLeavePolicyName) payload.annualLeavePolicyName = annualLeavePolicyName;

  const leavePolicyEffectiveDate = safePrimitiveString(input.leavePolicyEffectiveDate);
  if (leavePolicyEffectiveDate) payload.leavePolicyEffectiveDate = leavePolicyEffectiveDate;

  const updatedBy = safePrimitiveString(input.updatedBy);
  if (updatedBy) payload.updatedBy = updatedBy;

  if (typeof input.leaveBalanceInitialized === 'boolean') {
    payload.leaveBalanceInitialized = input.leaveBalanceInitialized;
  }
  if (typeof input.isDemo === 'boolean') {
    payload.isDemo = input.isDemo;
  }

  return payload;
}

export interface EmployeeUpdatePayloads {
  /** Payload safe for Firestore `updateDoc()` (zero undefined values; cleared optional fields use `deleteFieldMarker` if supplied) */
  firestorePayload: Record<string, unknown>;
  /** Plain JSON-serializable object for localStorage/state updates (no FieldValue sentinels, no undefined) */
  localMergePayload: Partial<Employee>;
  /** Keys intentionally removed from the employee document */
  clearedFields: OptionalEmployeeStringField[];
}

/**
 * Builds explicit, allowlisted payloads for Firestore `updateDoc()` and local cache updates.
 * Guarantees no `undefined`, no `authInfo`, no Firebase `User` object, and no non-primitive objects are included.
 */
export function buildCleanEmployeeUpdatePayload(
  input: Record<string, unknown>,
  nowIso: string = new Date().toISOString(),
  options?: {
    adminEmail?: string;
    clearFields?: OptionalEmployeeStringField[];
    deleteFieldMarker?: () => unknown;
  }
): EmployeeUpdatePayloads {
  const firestorePayload: Record<string, unknown> = {
    updatedDate: nowIso,
  };
  const localMergePayload: Partial<Employee> = {
    updatedDate: nowIso,
  };
  const clearedFieldSet = new Set<OptionalEmployeeStringField>(options?.clearFields || []);

  if ('employeeId' in input) {
    const cleanId = safePrimitiveString(input.employeeId);
    if (cleanId) {
      const upper = cleanId.toUpperCase();
      firestorePayload.employeeId = upper;
      localMergePayload.employeeId = upper;
    }
  }

  if ('employeeName' in input) {
    const cleanName = safePrimitiveString(input.employeeName);
    if (cleanName !== undefined) {
      firestorePayload.employeeName = cleanName;
      localMergePayload.employeeName = cleanName;
    }
  }

  if ('position' in input) {
    const cleanPos = safePrimitiveString(input.position);
    if (cleanPos !== undefined) {
      firestorePayload.position = cleanPos;
      localMergePayload.position = cleanPos;
    }
  }

  if ('department' in input) {
    const cleanDept = safePrimitiveString(input.department);
    if (cleanDept !== undefined) {
      firestorePayload.department = cleanDept;
      localMergePayload.department = cleanDept;
    }
  }

  if ('telegramUsername' in input) {
    const cleanTg = safePrimitiveString(input.telegramUsername);
    if (cleanTg !== undefined) {
      firestorePayload.telegramUsername = cleanTg;
      localMergePayload.telegramUsername = cleanTg;
    }
  }

  if ('telegramChatId' in input) {
    const cleanChatId = safePrimitiveString(input.telegramChatId);
    if (cleanChatId !== undefined) {
      firestorePayload.telegramChatId = cleanChatId;
      localMergePayload.telegramChatId = cleanChatId;
    }
  }

  if ('abaAccount' in input) {
    const cleanAba = safePrimitiveString(input.abaAccount);
    if (cleanAba !== undefined) {
      firestorePayload.abaAccount = cleanAba;
      localMergePayload.abaAccount = cleanAba;
    }
  }

  if ('abaAccountName' in input) {
    const cleanAbaName = safePrimitiveString(input.abaAccountName);
    if (cleanAbaName !== undefined) {
      const upper = cleanAbaName.toUpperCase();
      firestorePayload.abaAccountName = upper;
      localMergePayload.abaAccountName = upper;
    }
  }

  if ('status' in input && (input.status === 'active' || input.status === 'inactive')) {
    firestorePayload.status = input.status;
    localMergePayload.status = input.status;
  }

  if (typeof input.leaveBalanceInitialized === 'boolean') {
    firestorePayload.leaveBalanceInitialized = input.leaveBalanceInitialized;
    localMergePayload.leaveBalanceInitialized = input.leaveBalanceInitialized;
  }

  if (typeof input.isDemo === 'boolean') {
    firestorePayload.isDemo = input.isDemo;
    localMergePayload.isDemo = input.isDemo;
  }

  for (const field of OPTIONAL_EMPLOYEE_STRING_FIELDS) {
    if (field === 'updatedBy') continue;
    if (clearedFieldSet.has(field)) {
      if (options?.deleteFieldMarker) {
        firestorePayload[field] = options.deleteFieldMarker();
      }
      continue;
    }
    if (field in input) {
      const val = safePrimitiveString(input[field]);
      if (val) {
        firestorePayload[field] = val;
        (localMergePayload as Record<string, unknown>)[field] = val;
      } else if (val === '' && options?.deleteFieldMarker && (field === 'idNumber')) {
        firestorePayload[field] = '';
        localMergePayload.idNumber = '';
      }
    }
  }

  const actor = safePrimitiveString(options?.adminEmail) || safePrimitiveString(input.updatedBy);
  if (actor) {
    firestorePayload.updatedBy = actor;
    localMergePayload.updatedBy = actor;
  }

  return {
    firestorePayload,
    localMergePayload,
    clearedFields: Array.from(clearedFieldSet),
  };
}

/**
 * Strips undefined values from an AnnualLeavePolicy payload before writing to Firestore.
 */
export function sanitizeLeavePolicyForFirestore(policy: AnnualLeavePolicy): Record<string, unknown> {
  const clean: Record<string, unknown> = {
    policyId: String(policy.policyId || '').trim(),
    policyName: String(policy.policyName || '').trim(),
    annualEntitlementDays: Number(policy.annualEntitlementDays) || 0,
    accrualMethod: policy.accrualMethod || 'monthly_accrual',
    accrualFrequency: policy.accrualFrequency || 'monthly',
    eligibilityStartRule: policy.eligibilityStartRule || 'after_waiting_period',
    waitingPeriodDays: Math.max(0, Number(policy.waitingPeriodDays) || 0),
    waitingPeriodMonths: Math.max(0, Number(policy.waitingPeriodMonths) || 0),
    tenureRules: Array.isArray(policy.tenureRules) ? policy.tenureRules : [],
    leaveYearStartMonth: Math.min(12, Math.max(1, Number(policy.leaveYearStartMonth) || 1)),
    leaveYearStartDay: Math.min(31, Math.max(1, Number(policy.leaveYearStartDay) || 1)),
    prorationRule: policy.prorationRule || 'calendar_days',
    roundingRule: policy.roundingRule || 'nearest_half',
    allowCarryForward: false,
    effectiveDate: String(policy.effectiveDate || new Date().toISOString().slice(0, 10)).trim(),
    applicableGroups: Array.isArray(policy.applicableGroups) ? policy.applicableGroups.filter(Boolean) : [],
    status: policy.status === 'inactive' ? 'inactive' : 'active',
    createdAt: policy.createdAt || new Date().toISOString(),
    createdBy: policy.createdBy || 'hr_admin',
    updatedAt: policy.updatedAt || new Date().toISOString(),
    updatedBy: policy.updatedBy || 'hr_admin',
  };

  if (typeof policy.description === 'string' && policy.description.trim()) {
    clean.description = policy.description.trim();
  }
  if (
    policy.maxAvailableBalance !== undefined &&
    policy.maxAvailableBalance !== null &&
    Number.isFinite(Number(policy.maxAvailableBalance))
  ) {
    clean.maxAvailableBalance = Math.max(0, Number(policy.maxAvailableBalance));
  }
  if (Array.isArray(policy.customSchedule) && policy.customSchedule.length > 0) {
    clean.customSchedule = policy.customSchedule;
  }

  return clean;
}

/**
 * Extracts a safe, user-facing error message without exposing internal JSON/authInfo payloads.
 */
export function extractUserFriendlyFirestoreError(
  err: unknown,
  fallback: string = 'An unexpected error occurred while saving.'
): string {
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
      ? err
      : fallback;

  if (!rawMessage) return fallback;

  let extracted = rawMessage;
  if (rawMessage.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(rawMessage) as { error?: unknown };
      if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
        extracted = parsed.error.trim();
      }
    } catch {
      // Not JSON, fall back to string handling
    }
  }

  const lower = extracted.toLowerCase();
  if (lower.includes('permission-denied') || lower.includes('missing or insufficient permissions')) {
    return 'You do not have permission to perform this action. Please verify your admin access and try again.';
  }
  if (lower.includes('unsupported field value') || lower.includes('invalid data')) {
    return 'Some employee fields contain unsupported or invalid values. Please check your entries and try again.';
  }
  if (lower.includes('the client is offline') || lower.includes('network')) {
    return 'Network connection error. Please check your internet connection and try again.';
  }

  // Never leak authInfo or raw credential JSON fragments into UI
  if (extracted.includes('"authInfo"') || extracted.includes('"providerInfo"')) {
    return fallback;
  }

  return extracted;
}
